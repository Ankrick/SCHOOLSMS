const mongoose = require("mongoose");

// Each login's own AI keys for lesson reports, so every report runs on (and is billed to) the
// key of whoever uploaded it. Logins live in env vars, so a login is its role + username.
// Keys are stored encrypted (rrd/keys.js) and never sent back to any screen — only the last 4.
const rrdUserKeySchema = new mongoose.Schema(
  {
    username: { type: String, required: true },
    role: { type: String, required: true },
    // model: the Gemini model this key uses, chosen when it was saved (rrd/models.js).
    gemini: { enc: String, last4: String, model: String },
    // Optional: a DeepSeek/OpenAI key for topic analysis. Without one, Gemini does the analysis.
    analysis: { enc: String, last4: String },
    updatedAt: Date,
  },
  { toJSON: { virtuals: true }, toObject: { virtuals: true } }
);

rrdUserKeySchema.index({ role: 1, username: 1 }, { unique: true });

module.exports = mongoose.model("RrdUserKey", rrdUserKeySchema);
