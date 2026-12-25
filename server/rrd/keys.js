// Each staff member's own AI keys for lesson reports: encrypted at rest, looked up by who made
// the report, and turned into the credentials one pipeline run uses.
const crypto = require("crypto");
const RrdUserKey = require("../models/RrdUserKey");
const { config } = require("./config");
const { ServiceError } = require("./http");
const { pickModel } = require("./models");

// AES-256-GCM. The secret is RRD_KEY_SECRET, or JWT_SECRET when that is not set; changing it
// makes the saved keys unreadable, and everyone enters theirs again.
const secret = () => crypto.createHash("sha256").update(process.env.RRD_KEY_SECRET || process.env.JWT_SECRET || "").digest();

function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", secret(), iv);
  const data = Buffer.concat([cipher.update(String(text), "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((b) => b.toString("base64")).join(".");
}

function decrypt(enc) {
  if (!enc) return "";
  try {
    const [iv, tag, data] = enc.split(".").map((s) => Buffer.from(s, "base64"));
    const decipher = crypto.createDecipheriv("aes-256-gcm", secret(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch {
    return ""; // the secret changed: treated as no key
  }
}

const last4 = (key) => String(key).slice(-4);
const find = (username, role) => RrdUserKey.findOne({ username, role });

// What a screen may know about someone's keys: whether they are set, and the last 4 characters.
async function summary(username, role) {
  const doc = await find(username, role);
  const usable = (part) => !!(doc && doc[part] && decrypt(doc[part].enc));
  return {
    gemini: { set: usable("gemini"), last4: usable("gemini") ? doc.gemini.last4 : "", model: usable("gemini") ? doc.gemini.model || "" : "" },
    analysis: { set: usable("analysis"), last4: usable("analysis") ? doc.analysis.last4 : "" },
    updatedAt: doc ? doc.updatedAt : null,
    // A DeepSeek/OpenAI key is only offered when the server is set to use that provider.
    analysisKeyOffered: config.analysisProvider() !== "gemini",
    analysisBaseUrl: config.analysisProvider() !== "gemini" ? config.analysisBaseUrl() : "",
  };
}

// { gemini?, analysis? }: a string saves that key, "" removes it, leaving it out keeps it.
async function save(username, role, { gemini, analysis }) {
  const doc = (await find(username, role)) || new RrdUserKey({ username, role });
  for (const [part, value] of [["gemini", gemini], ["analysis", analysis]]) {
    if (value === undefined) continue;
    const key = String(value).trim();
    if (!key) { doc[part] = undefined; continue; }
    if (key.length < 20 || key.length > 300 || /\s/.test(key)) throw new ServiceError("That does not look like an API key.");
    // A Gemini key is checked by finding the model it will use (rrd/models.js).
    doc[part] = { enc: encrypt(key), last4: last4(key), ...(part === "gemini" ? { model: await pickModel(key) } : {}) };
  }
  doc.updatedAt = new Date();
  await doc.save();
}

async function remove(username, role) {
  await RrdUserKey.deleteOne({ username, role });
}

// The credentials one report's pipeline runs with: always its creator's keys. Analysis uses the
// creator's DeepSeek/OpenAI key when the server is set up for that provider and they gave one;
// otherwise Gemini, with their Gemini key.
async function credsFor(username, role) {
  const doc = await find(username, role);
  const geminiKey = doc && doc.gemini ? decrypt(doc.gemini.enc) : "";
  if (!geminiKey) {
    throw new ServiceError(`${username} has no Gemini API key saved. ${username} adds it under Lesson Reports → My API key, then presses Retry.`);
  }
  // Keys saved before models were chosen per key, or whose model was retired, get one now.
  let geminiModel = config.geminiModelOverride() || doc.gemini.model;
  if (!geminiModel) {
    geminiModel = await pickModel(geminiKey);
    doc.gemini.model = geminiModel;
    doc.markModified("gemini");
    await doc.save();
  }
  const analysisKey = doc && doc.analysis ? decrypt(doc.analysis.enc) : "";
  const useOpenAi = config.analysisProvider() !== "gemini" && !!analysisKey;
  return {
    geminiKey,
    geminiModel,
    analysis: useOpenAi
      ? { provider: "openai", key: analysisKey, baseUrl: config.analysisBaseUrl(), model: config.analysisModel() }
      : { provider: "gemini", key: geminiKey, model: (config.analysisProvider() === "gemini" && config.analysisModel()) || geminiModel },
  };
}

// The model stored with a key stopped working (Google retired it): the next run picks again.
async function forgetModel(username, role) {
  await RrdUserKey.updateOne({ username, role }, { $unset: { "gemini.model": 1 } });
}

async function hasGeminiKey(username, role) {
  return (await summary(username, role)).gemini.set;
}

module.exports = { summary, save, remove, credsFor, forgetModel, hasGeminiKey, encrypt, decrypt };
