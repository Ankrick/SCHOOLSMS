const mongoose = require("mongoose");

// Who manages lesson reports: student-admin (operator) logins the owner picks. A manager sees
// everyone's reports (for the weekly random review) and can undo a logged one. One document.
const rrdAccessSchema = new mongoose.Schema({
  managers: { type: [String], default: [] },
  updatedBy: String,
  updatedAt: Date,
});

module.exports = mongoose.model("RrdAccess", rrdAccessSchema);
