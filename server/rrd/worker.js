// Moves lesson reports through the pipeline in the background, in this server process. Every
// 10 s it claims one report that is waiting (claiming is atomic, so a report is never worked
// on twice) and runs its next step. A server restart only loses the lock, which expires, and
// the step picks up from what it saved.
const RrdReport = require("../models/RrdReport");
const RrdBatchConfig = require("../models/RrdBatchConfig");
const pipeline = require("./pipeline");
const { config } = require("./config");
const keys = require("./keys");

// The AI steps run with the API keys of whoever uploaded the report; logging needs none.
const STEPS = {
  uploaded: { ai: true, run: (r, creds) => pipeline.prepare(r, { creds }), failed: "failed_prepare", message: "Preparing the recording failed." },
  transcribing: { ai: true, run: (r, creds) => pipeline.transcribe(r, { creds }), failed: "failed_transcribe", message: "Transcription failed." },
  analyzing: {
    ai: true,
    run: async (r, creds) => pipeline.analyze(r, { creds, batchConfig: await RrdBatchConfig.findOne({ batchId: r.batchId }) }),
    failed: "failed_analysis",
    message: "Finding the topics failed.",
  },
  logging: { run: (r) => pipeline.log(r), failed: "failed_logging", message: "Writing the date in the RRD sheet failed." },
};
const BACKOFF_MS = [30 * 1000, 2 * 60 * 1000, 8 * 60 * 1000];

async function claim() {
  const now = new Date();
  return RrdReport.findOneAndUpdate(
    {
      deleted: false,
      status: { $in: Object.keys(STEPS) },
      $and: [
        { $or: [{ lockedUntil: null }, { lockedUntil: { $lt: now } }] },
        { $or: [{ nextAttemptAt: null }, { nextAttemptAt: { $lte: now } }] },
      ],
    },
    { lockedUntil: new Date(Date.now() + 20 * 60 * 1000) },
    { sort: { updatedAt: 1 }, new: true }
  );
}

async function runOne() {
  const report = await claim();
  if (!report) return false;
  const step = STEPS[report.status];
  const label = `[rrd] ${report.id} ${report.status}`;
  try {
    console.log(`${label} started`);
    await step.run(report, step.ai ? await keys.credsFor(report.createdBy, report.createdRole) : null);
    report.attempts = 0;
    report.error = "";
    report.nextAttemptAt = null;
    report.lockedUntil = null;
    await report.save();
    console.log(`${label} done → ${report.status}`);
  } catch (err) {
    // The report was changed while this step ran (its recording replaced, or it was deleted):
    // what this step did belongs to the old version, so it is dropped, not saved.
    if (err.name === "VersionError") {
      console.log(`${label} dropped: the report changed while it ran`);
      return true;
    }
    // Google retired the model this key was using: forget it, so the next try picks a newer one.
    if (err.modelGone) await keys.forgetModel(report.createdBy, report.createdRole).catch(() => {});
    // Plain words for the admin; the provider's own message is for the owner only.
    const detail = `${err.message}${err.detail ? `\n${err.detail}` : ""}`.slice(0, 4000);
    report.errorDetail = detail;
    report.lockedUntil = null;
    if (err.transient && report.attempts < BACKOFF_MS.length) {
      report.nextAttemptAt = new Date(Date.now() + BACKOFF_MS[report.attempts]);
      report.attempts += 1;
      report.step = `${report.step || "Working"} (trying again shortly)`;
      console.log(`${label} will retry (${report.attempts}): ${err.message}`);
    } else {
      const known = err.constructor && err.constructor.name === "ServiceError";
      report.status = step.failed;
      report.error = known && !err.transient ? err.message : `${step.message} Press Retry, and tell Tristan today if it fails again.`;
      report.step = "";
      console.log(`${label} failed: ${err.message}`);
    }
    await report.save();
  }
  return true;
}

// Recordings are never kept: a file is on the server only between upload and being sent for
// transcription, then deleted. This sweeps up any left behind (an upload abandoned half way, a
// report that failed and was never retried) once it is two days old.
const fs = require("fs");
const path = require("path");
function sweepFiles(maxAgeMs = 48 * 3600 * 1000) {
  const dir = config.tmpDir();
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return 0; }
  let removed = 0;
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      const st = fs.statSync(file);
      if (st.isFile() && Date.now() - st.mtimeMs > maxAgeMs) { fs.rmSync(file, { force: true }); removed++; }
    } catch {}
  }
  if (removed) console.log(`[rrd] removed ${removed} old recording file(s)`);
  return removed;
}

let timer = null;
let busy = false;
function start() {
  if (timer || !config.workerEnabled()) return;
  console.log("[rrd] lesson-report worker started");
  sweepFiles();
  setInterval(() => sweepFiles(), 3600 * 1000);
  timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      while (await runOne()) { /* keep going while there is work */ }
    } catch (err) {
      console.error("[rrd] worker error:", err.message);
    } finally {
      busy = false;
    }
  }, 10 * 1000);
}

module.exports = { start, runOne, sweepFiles };
