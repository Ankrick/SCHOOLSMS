// Lesson-report (RRD) settings, all from env vars set on Render — never in code or the client.
// The AI keys themselves are each staff member's own (rrd/keys.js); GEMINI_API_KEY and
// RRD_ANALYSIS_API_KEY are only read by scripts/check-rrd-keys.js now.
const fs = require("fs");
const os = require("os");
const path = require("path");

const int = (v, d) => (Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : d);

const config = {
  geminiKey: () => process.env.GEMINI_API_KEY || "",
  // Leave GEMINI_MODEL unset: each key is given the newest Gemini Flash model it can use
  // (rrd/models.js), since Google retires models and new keys lose the old ones. Set it only to
  // pin one model for everyone.
  geminiModelOverride: () => process.env.GEMINI_MODEL || "",
  // Only for scripts/check-rrd-keys.js, which tests a key by hand.
  geminiModel: () => process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
  geminiMaxOutputTokens: () => int(process.env.GEMINI_MAX_OUTPUT_TOKENS, 32768),
  // Topic analysis: "gemini" (the same key as transcription), or any OpenAI-compatible chat
  // API — DeepSeek by default, OpenAI by changing the base URL, model and key.
  analysisProvider: () => ((process.env.RRD_ANALYSIS_PROVIDER || "").toLowerCase() === "gemini" ? "gemini" : "openai"),
  analysisBaseUrl: () => (process.env.RRD_ANALYSIS_BASE_URL || "https://api.deepseek.com").replace(/\/+$/, ""),
  analysisKey: () => process.env.RRD_ANALYSIS_API_KEY || "",
  // On Gemini, "" means the same model as transcription.
  analysisModel: () =>
    process.env.RRD_ANALYSIS_MODEL || (config.analysisProvider() === "gemini" ? "" : "deepseek-chat"),
  // A transcript longer than this is analysed in parts, then merged.
  analysisMaxChars: () => int(process.env.RRD_ANALYSIS_MAX_CHARS, 40000),
  serviceAccountB64: () => process.env.GOOGLE_SERVICE_ACCOUNT_JSON_B64 || "",
  maxUploadMb: () => int(process.env.RRD_MAX_UPLOAD_MB, 1500),
  chunkMinutes: () => int(process.env.RRD_CHUNK_MINUTES, 20),
  tmpDir: () => process.env.RRD_TMP_DIR || path.join(os.tmpdir(), "titan-rrd"),
  workerEnabled: () => process.env.RRD_WORKER_ENABLED !== "false",
};

// The service-account key: the one the owner uploaded in the app (rrd/serviceAccountStore.js
// keeps it here once loaded), else GOOGLE_SERVICE_ACCOUNT_JSON_B64 (base64, or the JSON as it
// is). Student admins never see or set it.
let uploaded = null;
const setUploadedServiceAccount = (json) => { uploaded = json || null; };

function parseServiceAccount(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;
  for (const candidate of [raw, Buffer.from(raw, "base64").toString("utf8")]) {
    try {
      const json = JSON.parse(candidate);
      if (json && json.client_email && json.private_key) return json;
    } catch {}
  }
  return null;
}

function serviceAccount() {
  return uploaded || parseServiceAccount(config.serviceAccountB64());
}

function ffmpegPath() {
  try {
    const p = require("ffmpeg-static");
    if (p && fs.existsSync(p)) return p;
  } catch {}
  return "ffmpeg"; // whatever is on PATH, e.g. a Docker image with apt ffmpeg
}

// What is missing on the server before reports can run, in words the owner can act on. Each
// staff member's own API key is checked separately (rrd/keys.js).
function setupStatus() {
  const missing = [];
  const account = serviceAccount();
  // Shown to the owner only, who fixes it under Google Sheets access.
  if (!account) {
    missing.push(config.serviceAccountB64()
      ? "The Google Sheets key on the server is not a service-account key file. Upload the key file here instead."
      : "Not connected yet. Reports need it to log dates in the RRD sheets.");
  }
  return {
    ready: missing.length === 0,
    missing,
    serviceAccountEmail: account ? account.client_email : "",
    serviceAccountSource: uploaded ? "app" : account ? "env" : "",
    transcriptionModel: config.geminiModelOverride() || "newest Gemini Flash for each key",
    analysisProvider: config.analysisProvider(),
    analysisModel: config.analysisModel() || "same as transcription",
  };
}

module.exports = { config, serviceAccount, parseServiceAccount, setUploadedServiceAccount, ffmpegPath, setupStatus };
