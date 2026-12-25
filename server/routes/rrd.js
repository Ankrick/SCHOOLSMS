const express = require("express");
const fs = require("fs");
const path = require("path");
const router = express.Router();
const Batch = require("../models/Batch");
const Teacher = require("../models/Teacher");
const RrdBatchConfig = require("../models/RrdBatchConfig");
const RrdReport = require("../models/RrdReport");
const RrdAccess = require("../models/RrdAccess");
const { usernamesOf } = require("../controllers/authController");
const { requireRole } = require("../middleware/roleGuard");
const { parseSheetLink } = require("../rrd/sheetLink");
const { config, setupStatus } = require("../rrd/config");
const sheets = require("../rrd/sheets");
const keys = require("../rrd/keys");
const serviceAccountStore = require("../rrd/serviceAccountStore");
const { today } = require("../utils/billing");

// Lesson reports (RRD) are made by the owner and the student admins (operator logins). A
// student admin sees and works on only the reports they created.
const RRD_STAFF = requireRole("owner", "operator");
const isOwner = (req) => req.user.role === "owner";
// Managers: student admins the owner picked. They see everyone's reports and can undo.
const managerNames = async () => ((await RrdAccess.findOne()) || { managers: [] }).managers;
const isManager = async (req) => req.user.role === "operator" && (await managerNames()).includes(req.user.username);
const canManage = async (req) => isOwner(req) || (await isManager(req));
const EXTENSIONS = [".mp4", ".m4a", ".mp3", ".wav", ".webm", ".ogg", ".aac", ".flac"];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const sheetOf = (batch, cfg) => ({
  batchId: batch.id,
  batchName: batch.name,
  sheetUrl: cfg ? cfg.sheetUrl : "",
  sheetId: cfg ? cfg.sheetId : "",
  sheetGid: cfg ? cfg.sheetGid : "",
  updatedBy: cfg ? cfg.updatedBy : "",
  updatedAt: cfg ? cfg.updatedAt : "",
});

const addDays = (iso, n) => { const [y, m, d] = iso.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };

// A report as the screens get it. Owner-only fields are left out for student admins, and so is
// what was taught: admins confirm the batch, date and recording, not the curriculum.
function reportJSON(r, req) {
  const json = r.toJSON();
  delete json._id;
  delete json.__v;
  delete json.transcript;
  delete json.analysisRaw;
  delete json.topicIndex;
  json.chunks = (json.chunks || []).map(({ index, start, end, done }) => ({ index, start, end, done }));
  if (json.upload) delete json.upload.tmpPath;
  json.parts = (json.parts || []).map(({ tmpPath, ...part }) => part);
  if (!isOwner(req)) {
    delete json.errorDetail;
    delete json.promptVersion;
    delete json.usage;
    delete json.topics;
    delete json.unlisted;
    delete json.warnings;
    delete json.analysisModel;
    if (json.logged) json.logged = { at: json.logged.at, by: json.logged.by, date: json.logged.date, cells: (json.logged.writes || []).filter((w) => w.cell).length };
  }
  return json;
}

// The report, if this user may work on it.
async function loadReport(req, res, select = "") {
  const r = await RrdReport.findById(req.params.id).select(select).catch(() => null);
  if (!r || r.deleted) {
    res.status(404).json({ message: "Report not found" });
    return null;
  }
  if (!isOwner(req) && r.createdBy !== req.user.username && !(await isManager(req))) {
    res.status(403).json({ message: "This report belongs to another admin." });
    return null;
  }
  return r;
}

const isServiceError = (err) => err && err.constructor && err.constructor.name === "ServiceError";

// What is wrong with a recording before any of it is uploaded, or "".
function checkRecording(fileName, size) {
  const ext = path.extname(String(fileName)).toLowerCase();
  if (!EXTENSIONS.includes(ext)) return `Upload the recording as ${EXTENSIONS.join(" ")}.`;
  const bytes = Number(size);
  if (!(bytes > 0)) return "That file is empty.";
  if (bytes > config.maxUploadMb() * 1024 * 1024) return `The file is over ${config.maxUploadMb()} MB. Upload the audio-only recording (M4A) instead.`;
  return "";
}

// A class's recording can be several files when it was cut off. The request names them in the
// order they were recorded: { files: [{ fileName, size, mime }] }, or one { fileName, size, mime }.
const MAX_PARTS = 8;
function readFiles(body = {}) {
  const list = Array.isArray(body.files) ? body.files : [{ fileName: body.fileName, size: body.size, mime: body.mime }];
  if (list.length === 0) return { error: "Choose the recording." };
  if (list.length > MAX_PARTS) return { error: `Up to ${MAX_PARTS} recording files per class.` };
  for (const f of list) {
    const bad = checkRecording(f && f.fileName, f && f.size);
    if (bad) return { error: list.length > 1 ? `${path.basename(String(f && f.fileName))}: ${bad}` : bad };
  }
  return {
    files: list.map((f) => ({
      originalName: path.basename(String(f.fileName)).slice(0, 200),
      size: Number(f.size),
      mime: String(f.mime || "").slice(0, 100),
      ext: path.extname(String(f.fileName)).toLowerCase(),
    })),
  };
}

// The recording's files, in order: `parts`, or the one file of a report from before parts.
const partsOf = (r) => (r.parts && r.parts.length ? r.parts : [r.upload]);

// The summary lists show: the first file's name (+ how many more), total size and received.
function summarize(r) {
  if (!r.parts || !r.parts.length) return;
  const parts = r.parts;
  r.upload = {
    originalName: parts.length > 1 ? `${parts[0].originalName} + ${parts.length - 1} more` : parts[0].originalName,
    size: parts.reduce((sum, p) => sum + p.size, 0),
    mime: parts[0].mime,
    received: parts.reduce((sum, p) => sum + (p.received || 0), 0),
  };
}
// Gives the report these files to upload.
function setParts(r, files, tag = "") {
  r.parts = files.map((f, i) => ({
    originalName: f.originalName, size: f.size, mime: f.mime, received: 0,
    tmpPath: path.join(config.tmpDir(), `${r.id}${tag}-p${i + 1}${f.ext}`),
  }));
  summarize(r);
}
const removeFiles = (r) => partsOf(r).forEach((p) => p && p.tmpPath && fs.rmSync(p.tmpPath, { force: true }));

// ─── SETUP ───────────────────────────────────────────────────────────
// GET /api/rrd/setup — whether reports can run, and the address RRD sheets are shared with.
// `hasKey`: whether this login has saved its own Gemini key, which every report needs.
router.get("/setup", RRD_STAFF, async (req, res, next) => {
  try {
    const s = setupStatus();
    const hasKey = await keys.hasGeminiKey(req.user.username, req.user.role);
    const manager = await isManager(req);
    res.json(isOwner(req) ? { ...s, hasKey } : { ready: s.ready, serviceAccountEmail: s.serviceAccountEmail, hasKey, manager });
  } catch (err) {
    next(err);
  }
});

// ─── GOOGLE SHEETS ACCESS (owner only) ───────────────────────────────
// PUT /api/rrd/service-account  { json }: the text of the service-account key file. Used ahead
// of GOOGLE_SERVICE_ACCOUNT_JSON_B64. The key itself is never sent back.
router.put("/service-account", requireRole("owner"), async (req, res, next) => {
  try {
    await serviceAccountStore.save(req.body && req.body.json, req.user.username);
    res.json(setupStatus());
  } catch (err) {
    if (isServiceError(err)) return res.status(400).json({ message: err.message });
    next(err);
  }
});

router.delete("/service-account", requireRole("owner"), async (req, res, next) => {
  try {
    await serviceAccountStore.remove();
    res.json(setupStatus());
  } catch (err) {
    next(err);
  }
});

// ─── MANAGERS (owner only) ───────────────────────────────────────────
// GET: the student-admin logins and which of them manage lesson reports.
router.get("/managers", requireRole("owner"), async (req, res, next) => {
  try {
    const admins = usernamesOf("operator");
    res.json({ admins, managers: (await managerNames()).filter((m) => admins.includes(m)) });
  } catch (err) {
    next(err);
  }
});

// PUT { managers: [username] }
router.put("/managers", requireRole("owner"), async (req, res, next) => {
  try {
    const admins = usernamesOf("operator");
    const managers = [...new Set((Array.isArray(req.body && req.body.managers) ? req.body.managers : []).map(String))].filter((m) => admins.includes(m));
    await RrdAccess.findOneAndUpdate({}, { managers, updatedBy: req.user.username, updatedAt: new Date() }, { upsert: true });
    res.json({ admins, managers });
  } catch (err) {
    next(err);
  }
});

// ─── MY API KEY ──────────────────────────────────────────────────────
// Each login uses its own AI key; reports it uploads run on (and are billed to) that key. The
// key is never sent back — only whether it is set and its last 4 characters.
router.get("/my-key", RRD_STAFF, async (req, res, next) => {
  try {
    res.json(await keys.summary(req.user.username, req.user.role));
  } catch (err) {
    next(err);
  }
});

// PUT /api/rrd/my-key  { geminiKey?, analysisKey? } — a key saves it ("" removes it); a field
// left out is kept. A Gemini key is tried against Gemini before it is saved.
router.put("/my-key", RRD_STAFF, async (req, res, next) => {
  try {
    const body = req.body || {};
    await keys.save(req.user.username, req.user.role, { gemini: body.geminiKey, analysis: body.analysisKey });
    res.json(await keys.summary(req.user.username, req.user.role));
  } catch (err) {
    if (isServiceError(err)) return res.status(400).json({ message: err.message });
    next(err);
  }
});

router.delete("/my-key", RRD_STAFF, async (req, res, next) => {
  try {
    await keys.remove(req.user.username, req.user.role);
    res.json(await keys.summary(req.user.username, req.user.role));
  } catch (err) {
    next(err);
  }
});

// GET /api/rrd/sheets — every class with its RRD Google Sheet link (blank when not set yet).
// Linking sheets is for managers and the owner; other admins only pick from linked batches.
async function managersOnly(req, res, next) {
  try {
    if (await canManage(req)) return next();
    res.status(403).json({ message: "Only a manager or Tristan can link RRD sheets." });
  } catch (err) {
    next(err);
  }
}

router.get("/sheets", RRD_STAFF, managersOnly, async (req, res, next) => {
  try {
    const [batches, configs] = await Promise.all([Batch.find().sort({ name: 1 }), RrdBatchConfig.find()]);
    const byBatch = Object.fromEntries(configs.map((c) => [c.batchId, c]));
    res.json(batches.map((b) => sheetOf(b, byBatch[b.id])));
  } catch (err) {
    next(err);
  }
});

// PUT /api/rrd/sheets/:batchId  { sheetUrl } — set, change or (with "") remove a class's link.
router.put("/sheets/:batchId", RRD_STAFF, managersOnly, async (req, res, next) => {
  try {
    const batch = await Batch.findById(req.params.batchId).catch(() => null);
    if (!batch) return res.status(404).json({ message: "Class not found" });
    const link = parseSheetLink(req.body && req.body.sheetUrl);
    if (link.error) return res.status(400).json({ message: link.error });
    const cfg = await RrdBatchConfig.findOneAndUpdate(
      { batchId: batch.id },
      { sheetUrl: link.url, sheetId: link.sheetId, sheetGid: link.sheetGid, updatedBy: req.user.username, updatedAt: today() },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );
    res.json(sheetOf(batch, cfg));
  } catch (err) {
    next(err);
  }
});

// GET /api/rrd/options — what the new-report form offers: classes with a linked sheet, and
// teacher names (names only — /api/teachers carries salaries). Only staff in a teaching role,
// plus older records with no role set.
router.get("/options", RRD_STAFF, async (req, res, next) => {
  try {
    const [batches, configs, teachers, latest] = await Promise.all([
      Batch.find().sort({ name: 1 }),
      RrdBatchConfig.find({ sheetId: { $ne: "" } }),
      Teacher.find({ status: { $ne: "Inactive" }, role: { $in: ["", null, ...Teacher.TEACHING_ROLES] } }).select("name").sort({ name: 1 }),
      // The latest class date each batch has a recording for, by anyone: where to pick up from.
      RrdReport.aggregate([{ $match: { deleted: false } }, { $group: { _id: "$batchId", classDate: { $max: "$classDate" } } }]),
    ]);
    const linked = new Set(configs.map((c) => c.batchId));
    const lastClass = Object.fromEntries(latest.map((x) => [x._id, x.classDate]));
    res.json({
      // `days` (e.g. "Sat & Mon") lets the confirm screen warn when the date is not a class day.
      batches: batches.map((b) => ({ id: b.id, name: b.name, days: b.days || "", linked: linked.has(b.id), lastClassDate: lastClass[b.id] || "" })),
      teachers: teachers.map((t) => t.name),
      maxUploadMb: config.maxUploadMb(),
      today: today(),
    });
  } catch (err) {
    next(err);
  }
});

// ─── REPORTS ─────────────────────────────────────────────────────────
// GET /api/rrd/reports?before=&limit= — the upload history: everyone's for the owner and
// managers, their own for any other admin.
router.get("/reports", RRD_STAFF, async (req, res, next) => {
  try {
    // Every upload is kept; the list comes a page at a time, newest upload first.
    // ?before=<createdAt of the last one shown> gives the next page.
    const filter = { deleted: false };
    if (!(await canManage(req))) filter.createdBy = req.user.username;
    const before = new Date(String(req.query.before || ""));
    if (req.query.before && !Number.isNaN(before.getTime())) filter.createdAt = { $lt: before };
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 50));
    const list = await RrdReport.find(filter).select("-chunks").sort({ createdAt: -1, _id: -1 }).limit(limit);
    res.json(list.map((r) => reportJSON(r, req)));
  } catch (err) {
    next(err);
  }
});

// POST /api/rrd/reports  { batchId, classDate, teacherName, files: [{ fileName, size, mime }], confirmed }
router.post("/reports", RRD_STAFF, async (req, res, next) => {
  try {
    const setup = setupStatus();
    if (!setup.ready) {
      return res.status(503).json({ message: isOwner(req) ? `Lesson reports are not set up yet. Missing: ${setup.missing.join("; ")}.` : "Lesson reports are not set up yet. Ask Tristan." });
    }
    if (!(await keys.hasGeminiKey(req.user.username, req.user.role))) {
      return res.status(400).json({ message: "Add your Gemini API key first (My API key, above). Your reports run on your own key." });
    }
    const { batchId, classDate, teacherName = "", confirmed } = req.body || {};
    if (confirmed !== true) return res.status(400).json({ message: "Confirm the batch, date and recording first." });
    const batch = await Batch.findById(batchId).catch(() => null);
    if (!batch) return res.status(400).json({ message: "Choose the class." });
    const cfg = await RrdBatchConfig.findOne({ batchId: batch.id });
    if (!cfg || !cfg.sheetId) return res.status(400).json({ message: `${batch.name} has no RRD sheet linked yet. Ask your manager to link it.` });
    const now = today();
    if (!DATE.test(String(classDate)) || classDate > now) return res.status(400).json({ message: "The class date cannot be in the future." });
    const { files, error: badFiles } = readFiles(req.body);
    if (badFiles) return res.status(400).json({ message: badFiles });

    const existing = await RrdReport.findOne({ batchId: batch.id, classDate, deleted: false });
    if (existing) return res.status(409).json({ message: `There is already a report for ${batch.name} on ${classDate}.`, reportId: existing.id });

    fs.mkdirSync(config.tmpDir(), { recursive: true });
    const report = new RrdReport({
      batchId: batch.id,
      batchName: batch.name,
      classDate,
      teacherName: String(teacherName).slice(0, 80),
      createdBy: req.user.username,
      createdRole: req.user.role,
      confirmed: { by: req.user.username, at: new Date() },
      status: "uploading",
      step: "Uploading",
    });
    setParts(report, files);
    await report.save();
    res.status(201).json(reportJSON(report, req));
  } catch (err) {
    if (err && err.code === 11000) return res.status(409).json({ message: "There is already a report for that class on that day." });
    next(err);
  }
});

// The bytes of one file really on disk — after a server restart that can be less than
// recorded, or none.
function received(part) {
  try {
    return Math.min(fs.statSync(part.tmpPath).size, part.size);
  } catch {
    return 0;
  }
}

// GET /api/rrd/reports/:id/upload — how much of each file has arrived, so an upload can carry on.
router.get("/reports/:id/upload", RRD_STAFF, async (req, res, next) => {
  try {
    const r = await loadReport(req, res);
    if (!r) return;
    const uploading = r.status === "uploading";
    const parts = partsOf(r).map((p) => ({ originalName: p.originalName, size: p.size, received: uploading ? received(p) : p.size }));
    res.json({ parts, received: parts.reduce((sum, p) => sum + p.received, 0), size: parts.reduce((sum, p) => sum + p.size, 0), status: r.status });
  } catch (err) {
    next(err);
  }
});

// PUT /api/rrd/reports/:id/upload?part=P&offset=N — one piece of file P (raw bytes, ≤ 5 MB: under
// the hosting's request limit). Pieces must arrive in order; a repeated piece is fine. The
// report moves on once every file has fully arrived.
router.put("/reports/:id/upload", RRD_STAFF, express.raw({ type: "application/octet-stream", limit: "5mb" }), async (req, res, next) => {
  try {
    const r = await loadReport(req, res);
    if (!r) return;
    const parts = partsOf(r);
    const part = parts[Number(req.query.part || 0)];
    if (!part) return res.status(400).json({ message: "No such recording file." });
    if (r.status !== "uploading") return res.json({ received: part.size, status: r.status });
    const offset = Number(req.query.offset);
    const have = received(part);
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) return res.status(400).json({ message: "Empty upload piece." });
    if (!(offset >= 0) || offset > have) return res.status(409).json({ message: "Out of order.", received: have });
    if (offset + req.body.length > part.size) return res.status(400).json({ message: "More data than the file size." });

    fs.mkdirSync(path.dirname(part.tmpPath), { recursive: true });
    const fd = fs.openSync(part.tmpPath, fs.existsSync(part.tmpPath) ? "r+" : "w");
    try {
      fs.ftruncateSync(fd, offset);
      fs.writeSync(fd, req.body, 0, req.body.length, offset);
    } finally {
      fs.closeSync(fd);
    }
    const now = received(part);
    part.received = now;
    if (r.parts && r.parts.length) { r.markModified("parts"); summarize(r); }
    if (parts.every((p) => received(p) >= p.size)) {
      r.status = "uploaded";
      r.step = "Waiting to start";
    }
    await r.save();
    res.json({ received: now, status: r.status });
  } catch (err) {
    next(err);
  }
});

// POST /api/rrd/reports/:id/reupload — start the upload over (the copy on the server was lost).
router.post("/reports/:id/reupload", RRD_STAFF, async (req, res, next) => {
  try {
    const r = await loadReport(req, res);
    if (!r) return;
    if (!["uploading", "failed_prepare"].includes(r.status)) return res.status(400).json({ message: "This recording is already being worked on." });
    removeFiles(r);
    Object.assign(r, { status: "uploading", step: "Uploading", error: "", errorDetail: "", attempts: 0, chunks: [] });
    partsOf(r).forEach((p) => { p.received = 0; });
    if (r.parts && r.parts.length) { r.markModified("parts"); summarize(r); }
    await r.save();
    res.json(reportJSON(r, req));
  } catch (err) {
    next(err);
  }
});

// POST /api/rrd/reports/:id/replace  { files, confirmed } — the wrong recording was uploaded:
// throw away everything made from it (transcript, topics, review) and start over with another
// file, which the client then uploads like a new one. The class, date and teacher stay.
// Once logged, only the owner can do this, and the dates that report wrote are first taken
// back out of the RRD sheet (each cell only if it still holds that date).
router.post("/reports/:id/replace", RRD_STAFF, async (req, res, next) => {
  try {
    const r = await loadReport(req, res);
    if (!r) return;
    if (r.status === "logged" && !(await canManage(req))) {
      return res.status(403).json({ message: "This report is logged in the RRD sheet. Ask your manager to replace or undo it." });
    }
    if ((req.body || {}).confirmed !== true) return res.status(400).json({ message: "Confirm the batch, date and recording first." });
    if (!(await keys.hasGeminiKey(r.createdBy, r.createdRole))) {
      return res.status(400).json({ message: `${r.createdBy} has no Gemini API key saved, so the new recording could not be transcribed. Add it under My API key first.` });
    }
    const { files, error: badFiles } = readFiles(req.body);
    if (badFiles) return res.status(400).json({ message: badFiles });

    let clearedCells = [];
    if (r.status === "logged" && r.logged && r.sheet && r.sheet.sheetId) {
      const cells = (r.logged.writes || []).map((w) => w.cell);
      clearedCells = await sheets.clearDates(r.sheet.sheetId, r.sheet.gid, cells, r.logged.date);
    }

    removeFiles(r);
    r.replacements.push({ at: new Date(), by: req.user.username, from: r.upload ? r.upload.originalName : "", fromStatus: r.status, clearedCells });
    r.confirmed = { by: req.user.username, at: new Date() };
    Object.assign(r, {
      status: "uploading", step: "Uploading", error: "", errorDetail: "",
      attempts: 0, nextAttemptAt: null, lockedUntil: null,
      durationSec: undefined, chunks: [],
      transcript: undefined, transcriptChars: undefined, transcriptEndsAtSec: undefined, transcriptionModel: undefined,
      analysisModel: undefined, promptVersion: undefined, analysisRaw: undefined, usage: undefined,
      topics: [], unlisted: [], warnings: [], topicIndex: undefined, logged: undefined,
    });
    setParts(r, files, `-r${r.replacements.length}`);
    fs.mkdirSync(config.tmpDir(), { recursive: true });
    await r.save();
    res.json(reportJSON(r, req));
  } catch (err) {
    if (err && err.name === "VersionError") return res.status(409).json({ message: "The report changed just now. Open it again and retry." });
    if (isServiceError(err)) return res.status(502).json({ message: `The old dates could not be taken out of the RRD sheet, so nothing was changed. ${err.message}` });
    next(err);
  }
});

// GET /api/rrd/reports/:id
router.get("/reports/:id", RRD_STAFF, async (req, res, next) => {
  try {
    const r = await loadReport(req, res);
    if (r) res.json(reportJSON(r, req));
  } catch (err) {
    next(err);
  }
});

// GET /api/rrd/reports/:id/transcript — the full transcript as a .txt download.
router.get("/reports/:id/transcript", RRD_STAFF, async (req, res, next) => {
  try {
    const r = await loadReport(req, res, "+transcript");
    if (!r) return;
    if (!r.transcript) return res.status(404).json({ message: "The transcript is not ready yet." });
    const name = `${r.batchName}_${r.classDate}_transcript.txt`.replace(/[^\p{L}\p{N}._ -]+/gu, "_");
    res.set("Content-Type", "text/plain; charset=utf-8");
    res.set("Content-Disposition", `attachment; filename="${name.replace(/"/g, "")}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    res.send(r.transcript);
  } catch (err) {
    next(err);
  }
});

// POST /api/rrd/reports/:id/flags  { note } — something for Tristan to look at.
router.post("/reports/:id/flags", RRD_STAFF, async (req, res, next) => {
  try {
    const r = await loadReport(req, res);
    if (!r) return;
    const note = String((req.body && req.body.note) || "").trim().slice(0, 500);
    if (!note) return res.status(400).json({ message: "Write the note first." });
    r.flags.push({ note, by: req.user.username, at: new Date() });
    await r.save();
    res.json(reportJSON(r, req));
  } catch (err) {
    next(err);
  }
});

// POST /api/rrd/reports/:id/confirm — for a report made before logging was automatic (waiting in
// ready_for_review): send it on to be logged.
router.post("/reports/:id/confirm", RRD_STAFF, async (req, res, next) => {
  try {
    const r = await loadReport(req, res);
    if (!r) return;
    if (r.status !== "ready_for_review") return res.status(400).json({ message: "This report is not waiting to be logged." });
    if (r.topics.length === 0) return res.status(400).json({ message: "There are no topics to log." });
    Object.assign(r, { status: "logging", step: "Waiting to start", error: "", attempts: 0, nextAttemptAt: null, lockedUntil: null });
    await r.save();
    res.json(reportJSON(r, req));
  } catch (err) {
    next(err);
  }
});

// POST /api/rrd/reports/:id/undo — the recording was wrong: take the date this report wrote back
// out of the RRD sheet (each cell only if it still holds that date), then remove the report from
// the history. Managers and the owner only. Kept in the database, hidden, with who undid it.
router.post("/reports/:id/undo", RRD_STAFF, async (req, res, next) => {
  try {
    if (!(await canManage(req))) return res.status(403).json({ message: "Only a manager or Tristan can undo a logged report." });
    const r = await loadReport(req, res);
    if (!r) return;
    if (r.status !== "logged") return res.status(400).json({ message: "Only a logged report can be undone. Delete it instead." });
    const cells = ((r.logged && r.logged.writes) || []).map((w) => w.cell);
    const clearedCells = await sheets.clearDates(r.sheet.sheetId, r.sheet.gid, cells, r.logged.date);
    removeFiles(r);
    r.undone = { at: new Date(), by: req.user.username, clearedCells };
    r.deleted = true;
    await r.save();
    res.json({ undone: true, clearedCells });
  } catch (err) {
    if (err && err.name === "VersionError") return res.status(409).json({ message: "The report changed just now. Try again." });
    if (isServiceError(err)) return res.status(502).json({ message: `Nothing was changed. ${err.message}` });
    next(err);
  }
});

// POST /api/rrd/reports/:id/retry — carry on from the step that failed.
const RESUME = { failed_prepare: "uploaded", failed_transcribe: "transcribing", failed_analysis: "analyzing", failed_logging: "logging" };
router.post("/reports/:id/retry", RRD_STAFF, async (req, res, next) => {
  try {
    const r = await loadReport(req, res);
    if (!r) return;
    const to = RESUME[r.status];
    if (!to) return res.status(400).json({ message: "Nothing to retry." });
    if (to === "uploaded" && !partsOf(r).every((p) => received(p) >= p.size) && !(r.chunks || []).length) {
      return res.status(400).json({ message: "The recording was lost on the server. Choose the file again to re-upload it." });
    }
    Object.assign(r, { status: to, error: "", attempts: 0, nextAttemptAt: null, lockedUntil: null, step: "Waiting to start" });
    await r.save();
    res.json(reportJSON(r, req));
  } catch (err) {
    next(err);
  }
});

// DELETE /api/rrd/reports/:id — a report not logged yet. A logged one is undone instead, so its
// dates come back out of the sheet.
router.delete("/reports/:id", RRD_STAFF, async (req, res, next) => {
  try {
    const r = await loadReport(req, res);
    if (!r) return;
    if (r.status === "logged") return res.status(400).json({ message: "This report is logged in the RRD sheet. Use Undo instead." });
    removeFiles(r);
    r.deleted = true;
    await r.save();
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
