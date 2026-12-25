const mongoose = require("mongoose");

// One class's lesson report, from upload to the dates logged in the class's RRD sheet.
//
//   (confirmed by the uploader) uploading → uploaded → transcribing → analyzing → logging → logged
//   failures: failed_prepare | failed_transcribe | failed_analysis | failed_logging
//   ready_for_review: reports made before logging was automatic; "Log now" sends them on.
//
// The person uploading confirms the batch, date and recording; the topics are found and logged
// without a human check (admins do not know the curriculum). A wrong one is undone: its dates
// come back out of the sheet and the report is hidden (deleted, with `undone` saying why).
//
// The worker (rrd/worker.js) moves a report along one step at a time and can pick any step up
// again after a restart. Fields marked "owner only" are never sent to student admins.
const evidenceSchema = new mongoose.Schema({ timestamp: String, quote: String, found: Boolean }, { _id: false });
const topicSchema = new mongoose.Schema(
  {
    topicId: String, // the sheet row, e.g. "r14"
    row: Number,
    chapter: String,
    name: String, // exactly as in the sheet
    status: { type: String, enum: ["Introduction", "Teaching", "Revising"] },
    evidence: [evidenceSchema],
    confidence: Number,
    priorDates: [String],
    source: { type: String, enum: ["ai", "manual"], default: "ai" },
  },
  { _id: false }
);
// start/end are seconds into the whole class; `part` is which recording file the chunk is cut
// from and `localStart` where in that file it starts (older reports: one file, so start).
const chunkSchema = new mongoose.Schema(
  { index: Number, part: Number, start: Number, end: Number, localStart: Number, fileName: String, fileUri: String, mime: String, text: String, done: Boolean },
  { _id: false }
);
// One file of the class recording. A class whose recording was cut off (Zoom dropped, the
// teacher restarted it) has several, in the order they were recorded.
const partSchema = new mongoose.Schema(
  { originalName: String, size: Number, mime: String, received: { type: Number, default: 0 }, tmpPath: String },
  { _id: false }
);

const rrdReportSchema = new mongoose.Schema(
  {
    batchId: { type: String, required: true },
    batchName: String,
    classDate: { type: String, required: true }, // YYYY-MM-DD, the day of the class
    teacherName: { type: String, default: "" },
    createdBy: String,
    createdRole: String,
    // The uploader's own check that this is the right batch, date and recording.
    confirmed: { by: String, at: Date },
    status: { type: String, default: "uploading" },
    step: { type: String, default: "" }, // what is happening now, in words
    error: { type: String, default: "" }, // safe to show an admin
    errorDetail: { type: String, default: "" }, // owner only
    attempts: { type: Number, default: 0 },
    nextAttemptAt: Date,
    lockedUntil: Date,

    // A summary of the recording for lists (name, total size, total received). The files
    // themselves are `parts`; reports from before parts keep their one file here, with tmpPath.
    upload: {
      originalName: String,
      size: Number,
      mime: String,
      received: { type: Number, default: 0 },
      tmpPath: String,
    },
    parts: { type: [partSchema], default: [] },
    durationSec: Number,
    chunks: [chunkSchema],
    transcript: { type: String, select: false },
    transcriptChars: Number,
    transcriptEndsAtSec: Number,
    transcriptionModel: String,

    analysisModel: String,
    promptVersion: Number, // owner only
    analysisRaw: { type: String, select: false }, // owner only
    usage: { geminiTokens: Number, analysisInputTokens: Number, analysisOutputTokens: Number },
    topics: [topicSchema],
    unlisted: [{ _id: false, description: String, timestamp: String }],
    warnings: [String],
    // The class's topics as read from its sheet at analysis time, for adding a missed one.
    topicIndex: { type: [{ _id: false, topicId: String, row: Number, chapter: String, name: String, dates: [String] }], select: false },

    sheet: { sheetId: String, gid: String, tab: String },
    flags: [{ _id: false, note: String, by: String, at: Date }],
    logged: {
      at: Date,
      by: String,
      date: String, // as written, D.M.YYYY
      writes: [{ _id: false, topicId: String, name: String, cell: String, skip: String }],
    },
    // Each time the recording was swapped for another (Replace recording), oldest first.
    replacements: [
      {
        _id: false,
        at: Date,
        by: String,
        from: String, // the file name that was replaced
        fromStatus: String,
        clearedCells: [String], // dates taken back out of the RRD sheet, when it had been logged
      },
    ],
    undone: { at: Date, by: String, clearedCells: [String] },
    deleted: { type: Boolean, default: false },
  },
  {
    timestamps: true,
    // A save fails (VersionError) if the report changed since it was read. That is what stops
    // the worker writing an old recording's results over a report whose recording was replaced.
    optimisticConcurrency: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

rrdReportSchema.index({ status: 1, lockedUntil: 1 });
// One report per class per day.
rrdReportSchema.index({ batchId: 1, classDate: 1 }, { unique: true, partialFilterExpression: { deleted: false } });

module.exports = mongoose.model("RrdReport", rrdReportSchema);
