const mongoose = require("mongoose");

// School-wide secrets for lesson reports that the owner sets in the app: for now, the Google
// service-account key that reads and writes the RRD sheets. Stored encrypted (rrd/keys.js);
// only harmless details such as the account's email are kept in clear.
const rrdSecretSchema = new mongoose.Schema({
  name: { type: String, required: true, unique: true },
  enc: String,
  clientEmail: String,
  updatedBy: String,
  updatedAt: Date,
});

module.exports = mongoose.model("RrdSecret", rrdSecretSchema);
