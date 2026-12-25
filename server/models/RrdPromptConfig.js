const mongoose = require("mongoose");

// TITAN's own RRD prompts. Kept in the database, never in git (the repo is public) and never
// sent to a browser. Loaded with scripts/seed-rrd-prompts.js; each new load is a new version
// and becomes the active one. Without one, rrd/prompts.js falls back to generic prompts.
const rrdPromptConfigSchema = new mongoose.Schema({
  version: { type: Number, required: true },
  transcribePrompt: { type: String, default: "" },
  continuePrompt: { type: String, default: "" },
  reportSystemPrompt: { type: String, default: "" },
  reportUserTemplate: { type: String, default: "" },
  repairTemplate: { type: String, default: "" },
  statusDefinitions: { type: String, default: "" },
  active: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now },
});

module.exports = mongoose.model("RrdPromptConfig", rrdPromptConfigSchema);
