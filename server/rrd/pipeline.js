// The steps a lesson report goes through after upload. Each step saves its progress on the
// report as it goes, so after a restart the worker carries on from where it stopped.
const fs = require("fs");
const path = require("path");
const RrdReport = require("../models/RrdReport");
const { config } = require("./config");
const { probe, windows, cutChunk, hms } = require("./media");
const gemini = require("./gemini");
const { chatJson } = require("./llm");
const sheets = require("./sheets");
const { activePrompts, fill, OUTPUT_FORMAT } = require("./prompts");
const { ServiceError } = require("./http");

const STAMP = /^\s*\[(\d{1,2}):(\d{2}):(\d{2})\]/;
const END = /\[END OF AUDIO\s+(\d{1,2}):(\d{2}):(\d{2})\]/i;
const toSec = (m) => +m[1] * 3600 + +m[2] * 60 + +m[3];
const STATUSES = ["Introduction", "Teaching", "Revising"];
// "2026-09-26" → "26.9.2026", the way the RRD sheets write dates.
const sheetDate = (iso) => { const [y, m, d] = iso.split("-").map(Number); return `${d}.${m}.${y}`; };

// The recording's files, in order: `parts`, or the one file of a report from before parts.
const partsOf = (r) => (r.parts && r.parts.length ? r.parts : [r.upload]);

async function save(report, fields) {
  Object.assign(report, fields);
  report.lockedUntil = new Date(Date.now() + 20 * 60 * 1000); // still working
  await report.save();
}

// ─── 1. PREPARE: duration, chunks, upload to Gemini ─────────────────
// Several files (a recording that was cut off) are laid end to end: each is cut into chunks on
// its own, with times counted from the start of the class, so the transcript runs on as one.
async function prepare(report, { creds }) {
  const parts = partsOf(report);
  const pending = (report.chunks || []).filter((c) => !c.fileUri);
  if (report.chunks.length && pending.length === 0) return save(report, { status: "transcribing", step: "Transcribing" });
  for (const p of parts) {
    if (!p.tmpPath || !fs.existsSync(p.tmpPath)) {
      throw new ServiceError("The recording was lost when the server restarted. Upload it again.", { detail: `missing ${p.tmpPath}` });
    }
  }

  await save(report, { step: "Reading the recording" });
  const probed = [];
  for (const [i, p] of parts.entries()) {
    const info = await probe(p.tmpPath);
    if (!info.audioCodec) throw new ServiceError(`${parts.length > 1 ? p.originalName : "This file"} has no sound in it. Upload the class recording.`);
    probed.push(info);
  }
  const durationSec = probed.reduce((sum, p) => sum + p.durationSec, 0);
  if (durationSec < 5 * 60) throw new ServiceError(`The recording is only ${Math.round(durationSec / 60)} minutes long. Upload the whole class.`);
  if (durationSec > 5 * 3600) throw new ServiceError("The recording is over 5 hours long. Upload one class at a time.");

  if (!report.chunks.length) {
    const chunks = [];
    let offset = 0;
    probed.forEach((p, part) => {
      for (const w of windows(p.durationSec, config.chunkMinutes())) {
        chunks.push({ index: chunks.length, part, start: offset + w.start, end: offset + w.end, localStart: w.start, done: false });
      }
      offset += p.durationSec;
    });
    report.chunks = chunks;
  }
  await save(report, { durationSec, step: "Sending audio for transcription" });

  for (const chunk of report.chunks) {
    if (chunk.fileUri) continue;
    const part = chunk.part || 0;
    const source = parts[part].tmpPath;
    const from = chunk.localStart != null ? chunk.localStart : chunk.start;
    const { file, mime } = await cutChunk(source, probed[part].audioCodec, { start: from, end: from + (chunk.end - chunk.start) }, path.join(path.dirname(source), `${report.id}-chunk${chunk.index}`));
    try {
      const uploaded = await gemini.uploadFile(creds.geminiKey, file, mime, `${report.batchName} ${report.classDate} part ${chunk.index + 1}`);
      chunk.fileName = uploaded.name;
      chunk.fileUri = uploaded.uri;
      chunk.mime = uploaded.mimeType || mime;
    } finally {
      fs.rmSync(file, { force: true });
    }
    report.markModified("chunks");
    await save(report, { step: `Sending audio for transcription (${chunk.index + 1} of ${report.chunks.length})` });
  }
  // Everything is with Gemini now; the local copies are not needed.
  for (const p of parts) fs.rmSync(p.tmpPath, { force: true });
  await save(report, { status: "transcribing", step: "Transcribing" });
}

// ─── 2. TRANSCRIBE: each chunk, then stitched ───────────────────────
async function transcribeChunk(chunk, prompts, key, model) {
  const base = { chunkStart: hms(chunk.start), chunkEnd: hms(chunk.end) };
  await gemini.waitActive(key, chunk.fileName);
  let { text, finishReason } = await gemini.transcribe(key, model, chunk.fileUri, chunk.mime, fill(prompts.transcribePrompt, base));
  // Stopped before its end marker (output limit): ask for the rest, up to twice.
  for (let i = 0; i < 2 && !END.test(text) && finishReason === "MAX_TOKENS"; i++) {
    const stamps = text.split("\n").map((l) => l.match(STAMP)).filter(Boolean);
    const lastTimestamp = stamps.length ? hms(toSec(stamps[stamps.length - 1])) : base.chunkStart;
    // Each request is new, so say where the earlier answer stopped whatever the prompt says.
    const where = `\n\nYour transcript of this audio stopped at ${lastTimestamp}. Continue from ${lastTimestamp}; this part starts at ${base.chunkStart} into the class.`;
    const more = await gemini.transcribe(key, model, chunk.fileUri, chunk.mime, fill(prompts.continuePrompt, { ...base, lastTimestamp }) + where);
    text = `${text}\n${more.text}`;
    finishReason = more.finishReason;
  }
  return text;
}

// Joins the chunks in order. A chunk starts 15 s before the previous one ended, so lines at or
// before the last kept timestamp are the overlap and are dropped.
function stitch(chunks) {
  const out = [];
  let last = -1;
  let endsAt = 0;
  for (const chunk of chunks) {
    let keep = last < 0;
    for (const line of String(chunk.text || "").split("\n")) {
      const end = line.match(END);
      if (end) { endsAt = Math.max(endsAt, toSec(end)); continue; }
      const stamp = line.match(STAMP);
      if (stamp) {
        const t = toSec(stamp);
        keep = t > last;
        if (keep) last = t;
      }
      if (keep && line.trim()) out.push(line.trimEnd());
    }
  }
  return { text: out.join("\n"), endsAtSec: Math.max(endsAt, last) };
}

async function transcribe(report, { creds }) {
  const prompts = await activePrompts();
  for (const chunk of report.chunks) {
    if (chunk.done) continue;
    await save(report, { step: `Transcribing part ${chunk.index + 1} of ${report.chunks.length}` });
    chunk.text = await transcribeChunk(chunk, prompts, creds.geminiKey, creds.geminiModel);
    chunk.done = true;
    report.markModified("chunks");
    await save(report, {});
  }
  // The transcript is all that is kept: the audio is removed from Gemini straight away.
  for (const chunk of report.chunks) if (chunk.fileName) await gemini.deleteFile(creds.geminiKey, chunk.fileName);
  const { text, endsAtSec } = stitch(report.chunks);
  if (!text.trim()) throw new ServiceError("The transcript came back empty. Check the recording has the class audio.");
  const header = [
    `Class: ${report.batchName}`,
    `Date: ${report.classDate}`,
    `Teacher: ${report.teacherName || "-"}`,
    `Recording: ${hms(report.durationSec || 0)}${partsOf(report).length > 1 ? ` in ${partsOf(report).length} files` : ""}`,
    `Transcribed by: ${creds.geminiModel}`,
    "",
  ].join("\n");
  const warnings = [];
  if (report.durationSec && endsAtSec < report.durationSec - 120) {
    warnings.push(`The transcript ends at ${hms(endsAtSec)} but the recording is ${hms(report.durationSec)} long. Part of the class may be missing.`);
  }
  await save(report, {
    transcript: `${header}\n${text}\n`,
    transcriptChars: text.length,
    transcriptEndsAtSec: endsAtSec,
    transcriptionModel: creds.geminiModel,
    warnings,
    status: "analyzing",
    step: "Finding the topics taught",
  });
}

// ─── 3. ANALYSE: topics from the class's own sheet ──────────────────
const norm = (s) => String(s || "").toLowerCase().replace(/[\s​]+/g, " ").trim();
const tokens = (s) => norm(s).split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean);

// Is a quote really in the transcript? Exact (ignoring spacing and case), or most of its words.
function quoteFound(quote, transcriptNorm, transcriptTokens) {
  const q = norm(quote);
  if (!q) return false;
  if (transcriptNorm.includes(q)) return true;
  const words = tokens(q);
  return words.length >= 3 && words.filter((w) => transcriptTokens.has(w)).length / words.length >= 0.85;
}

function validate(json, topicById, transcriptNorm, transcriptTokens) {
  const errors = [];
  const topics = [];
  const seen = new Set();
  for (const t of Array.isArray(json.topics) ? json.topics : []) {
    const known = topicById.get(String(t.topicId)) || [...topicById.values()].find((x) => norm(x.name) === norm(t.topicName));
    if (!known) { errors.push(`topicId "${t.topicId}" ("${t.topicName}") is not in the topic list.`); continue; }
    if (seen.has(known.topicId)) continue;
    if (!STATUSES.includes(t.status)) { errors.push(`${known.topicId}: status "${t.status}" must be one of ${STATUSES.join(", ")}.`); continue; }
    const evidence = (Array.isArray(t.evidence) ? t.evidence : []).slice(0, 3).map((e) => ({
      timestamp: String(e.timestamp || ""),
      quote: String(e.quote || "").slice(0, 400),
      found: quoteFound(e.quote, transcriptNorm, transcriptTokens),
    }));
    if (!evidence.some((e) => e.found)) { errors.push(`${known.topicId}: none of its quotes appear in the transcript; quote the transcript exactly.`); continue; }
    seen.add(known.topicId);
    topics.push({
      topicId: known.topicId, row: known.row, chapter: known.chapter, name: known.name,
      status: t.status, evidence, confidence: Number(t.confidence) || 0, priorDates: known.dates, source: "ai",
    });
  }
  return { topics, errors, unlisted: Array.isArray(json.unlistedContent) ? json.unlistedContent.slice(0, 20) : [] };
}

// A transcript too long for one request is analysed in parts, split at line breaks.
function parts(text, maxChars) {
  if (text.length <= maxChars) return [text];
  const out = [];
  let cur = "";
  for (const line of text.split("\n")) {
    if (cur.length + line.length > maxChars && cur) { out.push(cur); cur = ""; }
    cur += `${line}\n`;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

async function analyze(report, { batchConfig, creds }) {
  if (!batchConfig || !batchConfig.sheetId) {
    throw new ServiceError(`No RRD sheet is linked for ${report.batchName}. Add its link under Lesson Reports → RRD Sheets, then press Retry.`);
  }
  await save(report, { step: "Reading the class's RRD sheet" });
  const { tab, topics: sheetTopics } = await sheets.readTopics(batchConfig.sheetId, batchConfig.sheetGid);
  if (sheetTopics.length === 0) throw new ServiceError("The RRD sheet has no topics in column A.");
  const topicById = new Map(sheetTopics.map((t) => [t.topicId, t]));

  const full = await RrdReport.findById(report.id).select("+transcript");
  const transcript = full.transcript || "";
  const transcriptNorm = norm(transcript);
  const transcriptTokens = new Set(tokens(transcript));
  const prompts = await activePrompts();
  const system = `${prompts.reportSystemPrompt}\n${fill(OUTPUT_FORMAT, { statusDefinitions: prompts.statusDefinitions })}`;
  const values = {
    classDate: report.classDate,
    batchDisplayName: report.batchName,
    subjectDisplayName: tab,
    teacherDisplayName: report.teacherName || "",
    topicListJson: JSON.stringify(sheetTopics.map(({ topicId, chapter, name }) => ({ topicId, chapter, name }))),
    priorHistoryJson: JSON.stringify(sheetTopics.filter((t) => t.dates.length).map(({ topicId, dates }) => ({ topicId, dates }))),
  };

  const usage = { input: 0, output: 0 };
  const found = new Map();
  const unlisted = [];
  const warnings = [...(report.warnings || [])];
  const raws = [];
  const segments = parts(transcript, config.analysisMaxChars());
  for (const [i, segment] of segments.entries()) {
    await save(report, { step: segments.length > 1 ? `Finding the topics taught (part ${i + 1} of ${segments.length})` : "Finding the topics taught" });
    const messages = [
      { role: "system", content: system },
      { role: "user", content: fill(prompts.reportUserTemplate, { ...values, transcriptText: segment }) },
    ];
    let { json, raw, usage: u } = await chatJson(messages, creds.analysis);
    usage.input += u.prompt_tokens || 0;
    usage.output += u.completion_tokens || 0;
    let result = validate(json, topicById, transcriptNorm, transcriptTokens);
    // One repair request when the answer breaks the rules; whatever is still wrong is dropped.
    if (result.errors.length) {
      messages.push({ role: "assistant", content: raw }, { role: "user", content: fill(prompts.repairTemplate, { validationErrors: result.errors.join("\n") }) });
      ({ json, raw, usage: u } = await chatJson(messages, creds.analysis));
      usage.input += u.prompt_tokens || 0;
      usage.output += u.completion_tokens || 0;
      result = validate(json, topicById, transcriptNorm, transcriptTokens);
      if (result.errors.length) warnings.push(`Left out after checking: ${result.errors.join(" ")}`);
    }
    raws.push(raw);
    unlisted.push(...result.unlisted);
    // Across parts, a topic keeps its first status and gathers its quotes.
    for (const t of result.topics) {
      const had = found.get(t.topicId);
      if (had) had.evidence = [...had.evidence, ...t.evidence].slice(0, 3);
      else found.set(t.topicId, t);
    }
  }

  const topics = [...found.values()].sort((a, b) => a.row - b.row);
  if (topics.length === 0) throw new ServiceError("No topics recognised. Check the recording, then press Retry.");
  for (const t of topics) {
    if (t.status === "Revising" && t.priorDates.length === 0) warnings.push(`"${t.name}" is marked Revising but has no earlier date in the sheet.`);
  }

  await save(report, {
    topics,
    unlisted: unlisted.map((u) => ({ description: String(u.description || "").slice(0, 300), timestamp: String(u.timestamp || "") })),
    warnings,
    topicIndex: sheetTopics.map(({ topicId, row, chapter, name, dates }) => ({ topicId, row, chapter, name, dates })),
    sheet: { sheetId: batchConfig.sheetId, gid: batchConfig.sheetGid, tab },
    analysisModel: creds.analysis.model,
    promptVersion: prompts.version,
    analysisRaw: raws.join("\n---\n"),
    usage: { ...(report.usage || {}), analysisInputTokens: usage.input, analysisOutputTokens: usage.output },
    status: "logging",
    step: "Writing the date in the RRD sheet",
  });
}

// ─── 4. LOG: the class date next to each topic, in the class's RRD sheet ──
// Read fresh, so a date already in a row is not written twice (also after a restart mid-way).
async function log(report) {
  await save(report, { step: "Writing the date in the RRD sheet" });
  const { tab, topics } = await sheets.readTopics(report.sheet.sheetId, report.sheet.gid);
  const date = sheetDate(report.classDate);
  const writes = sheets.planWrites(topics, report.topics.map(({ topicId, name }) => ({ topicId, name })), date);
  await sheets.writeDates(report.sheet.sheetId, tab, writes, date);
  await save(report, { status: "logged", step: "Logged in the RRD sheet", logged: { at: new Date(), by: report.createdBy, date, writes } });
}

module.exports = { prepare, transcribe, analyze, log, sheetDate, stitch, validate, quoteFound, parts, tokens, norm };
