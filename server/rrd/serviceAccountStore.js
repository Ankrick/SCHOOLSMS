// The Google service-account key the owner uploads under Lesson Reports → Google Sheets access,
// kept encrypted in the database and held in memory (rrd/config.js) once loaded.
const { JWT } = require("google-auth-library");
const RrdSecret = require("../models/RrdSecret");
const { setUploadedServiceAccount, parseServiceAccount } = require("./config");
const { encrypt, decrypt } = require("./keys");
const { ServiceError } = require("./http");

const NAME = "googleServiceAccount";

// At startup (queries wait for the database connection).
async function load() {
  try {
    const doc = await RrdSecret.findOne({ name: NAME });
    setUploadedServiceAccount(doc ? parseServiceAccount(decrypt(doc.enc)) : null);
  } catch (err) {
    console.error("[rrd] could not load the Google Sheets access key:", err.message);
  }
}

// The text of the .json file Google downloads. Checked by signing in with it before it is kept.
async function save(text, by) {
  let json;
  try {
    json = JSON.parse(String(text || ""));
  } catch {
    throw new ServiceError("That is not the key file. Choose the .json file Google downloaded when you made the key.");
  }
  if (json.type !== "service_account" || !json.client_email || !json.private_key) {
    throw new ServiceError("That .json file is not a service-account key. In Google Cloud, open the service account, then Keys, Add key, JSON, and upload the file that downloads.");
  }
  if (!process.env.RRD_SHEETS_API_BASE) {
    try {
      await new JWT({ email: json.client_email, key: json.private_key, scopes: ["https://www.googleapis.com/auth/spreadsheets"] }).getAccessToken();
    } catch (err) {
      throw new ServiceError(`Google did not accept this key (${String(err.message).slice(0, 120)}). Make a new key for the service account and upload that file.`);
    }
  }
  await RrdSecret.findOneAndUpdate(
    { name: NAME },
    { enc: encrypt(JSON.stringify(json)), clientEmail: json.client_email, updatedBy: by, updatedAt: new Date() },
    { upsert: true }
  );
  setUploadedServiceAccount(json);
}

async function remove() {
  await RrdSecret.deleteOne({ name: NAME });
  setUploadedServiceAccount(null);
}

module.exports = { load, save, remove };
