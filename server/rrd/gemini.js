// Gemini, for transcription: upload an audio chunk with the Files API, wait until it is ready,
// then ask for the transcript. Every call takes the API key of the staff member whose report it
// is (rrd/keys.js). The key travels in a header, never in a logged URL.
const fs = require("fs");
const { config } = require("./config");
const { request, ServiceError } = require("./http");

// RRD_GEMINI_API_BASE exists only so tests can point this at a local fake.
const base = () => process.env.RRD_GEMINI_API_BASE || "https://generativelanguage.googleapis.com";
const keyHeader = (key) => {
  if (!key) throw new ServiceError("No Gemini API key was given for this report.");
  return { "x-goog-api-key": key };
};

async function uploadFile(key, file, mime, displayName) {
  const size = fs.statSync(file).size;
  const start = await request("Gemini", `${base()}/upload/v1beta/files`, {
    method: "POST",
    raw: true,
    headers: {
      ...keyHeader(key),
      "X-Goog-Upload-Protocol": "resumable",
      "X-Goog-Upload-Command": "start",
      "X-Goog-Upload-Header-Content-Length": String(size),
      "X-Goog-Upload-Header-Content-Type": mime,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ file: { display_name: displayName } }),
  });
  const uploadUrl = start.headers.get("x-goog-upload-url");
  if (!uploadUrl) throw new ServiceError("Gemini did not start the upload.", { transient: true });
  const done = await request("Gemini", uploadUrl, {
    method: "POST",
    timeoutMs: 10 * 60 * 1000,
    headers: { "Content-Length": String(size), "X-Goog-Upload-Offset": "0", "X-Goog-Upload-Command": "upload, finalize" },
    body: fs.readFileSync(file),
  });
  return done.file; // { name, uri, mimeType, state }
}

async function waitActive(key, name, timeoutMs = 5 * 60 * 1000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    let f;
    try {
      f = await request("Gemini", `${base()}/v1beta/${name}`, { headers: keyHeader(key) });
    } catch (err) {
      // Gemini keeps uploaded audio for 48 hours, and only for the key that uploaded it.
      if (err.status === 403 || err.status === 404) {
        throw new ServiceError("The audio sent for transcription is no longer there (it expires after 48 hours, or the API key changed). Use Replace recording to upload it again.", { detail: err.detail });
      }
      throw err;
    }
    if (f.state === "ACTIVE") return f;
    if (f.state === "FAILED") throw new ServiceError("Gemini could not read this audio.", { detail: JSON.stringify(f.error || {}) });
    if (Date.now() > until) throw new ServiceError("Gemini took too long to accept the audio.", { transient: true });
    await new Promise((r) => setTimeout(r, 3000));
  }
}

// One transcription request. Returns { text, finishReason, usage }.
// A 404 from generateContent means Google retired the model: say so, and mark the error so the
// worker clears the stored model and the next Retry picks a current one.
async function generate(model, opts) {
  try {
    return await request("Gemini", `${base()}/v1beta/models/${encodeURIComponent(model)}:generateContent`, opts);
  } catch (err) {
    if (err.status === 404) {
      throw Object.assign(new ServiceError(`Google no longer offers ${model} to this key. Press Retry to switch to a newer model.`, { detail: err.detail }), { modelGone: true });
    }
    throw err;
  }
}

async function transcribe(key, model, fileUri, mimeType, prompt) {
  const res = await generate(model, {
    method: "POST",
    timeoutMs: 5 * 60 * 1000,
    headers: { ...keyHeader(key), "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ fileData: { mimeType, fileUri } }, { text: prompt }] }],
      generationConfig: { temperature: 0, maxOutputTokens: config.geminiMaxOutputTokens() },
    }),
  });
  const cand = (res.candidates || [])[0];
  if (!cand) throw new ServiceError("Gemini returned no transcript.", { transient: true, detail: JSON.stringify(res.promptFeedback || {}) });
  return {
    text: (cand.content && cand.content.parts ? cand.content.parts.map((p) => p.text || "").join("") : "").trim(),
    finishReason: cand.finishReason || "",
    usage: res.usageMetadata || {},
  };
}

// Topic analysis on Gemini: chat-style messages in, one JSON object out. Returns the reply text
// and token counts in the same shape as the OpenAI-compatible route.
async function generateJson(messages, { key, model, maxTokens = 16384 }) {
  const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
  const contents = messages
    .filter((m) => m.role !== "system")
    .map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] }));
  const res = await generate(model, {
    method: "POST",
    timeoutMs: 10 * 60 * 1000,
    headers: { ...keyHeader(key), "Content-Type": "application/json" },
    body: JSON.stringify({
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      contents,
      // Room for the model's thinking as well as the answer.
      generationConfig: { temperature: 0, maxOutputTokens: maxTokens, responseMimeType: "application/json" },
    }),
  });
  const cand = (res.candidates || [])[0];
  const text = cand && cand.content && cand.content.parts ? cand.content.parts.map((p) => p.text || "").join("") : "";
  const u = res.usageMetadata || {};
  return {
    text,
    finishReason: cand ? cand.finishReason : "",
    usage: { prompt_tokens: u.promptTokenCount || 0, completion_tokens: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0) },
  };
}

// Removes uploaded audio from Gemini (it would otherwise stay up to 48 hours). Best effort.
async function deleteFile(key, name) {
  try {
    await request("Gemini", `${base()}/v1beta/${name}`, { method: "DELETE", headers: keyHeader(key), timeoutMs: 30000, raw: true });
  } catch {}
}

module.exports = { uploadFile, waitActive, transcribe, generateJson, deleteFile };
