const mongoose = require("mongoose");

// RRD (lesson report) settings for one batch, kept apart from Batch so billing's model is
// untouched. For now: the batch's RRD Google Sheet, where class dates are logged per topic.
const rrdBatchConfigSchema = new mongoose.Schema(
  {
    batchId: { type: String, required: true, unique: true },
    // As pasted by staff, so the link opens exactly what they meant.
    sheetUrl: { type: String, default: "" },
    // Parsed from the link: the spreadsheet, and the tab (gid) when the link names one.
    sheetId: { type: String, default: "" },
    sheetGid: { type: String, default: "" },
    updatedBy: { type: String, default: "" },
    updatedAt: { type: String, default: "" },
  },
  { toJSON: { virtuals: true }, toObject: { virtuals: true } }
);

module.exports = mongoose.model("RrdBatchConfig", rrdBatchConfigSchema);
