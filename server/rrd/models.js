// Which Gemini model a key uses. Google retires models (a new key gets a 404 for one an older key
// still has), so instead of one fixed name each key is given the newest stable Gemini Flash model
// it can actually run, found when the key is saved and kept with it. GEMINI_MODEL pins one model.
const { config } = require("./config");
const { request, ServiceError } = require("./http");

const base = () => process.env.RRD_GEMINI_API_BASE || "https://generativelanguage.googleapis.com";
// Stable names only, e.g. "models/gemini-3.5-flash" or "models/gemini-3.5-flash-lite": no
// previews, dated snapshots, or image/audio-output variants.
const STABLE_FLASH = /^models\/(gemini-(\d+(?:\.\d+)?)-flash(-lite)?)$/;

// Newest version first; at the same version the full Flash before Flash-Lite (better transcripts).
function rank(models) {
  return models
    .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
    .map((m) => String(m.name || "").match(STABLE_FLASH))
    .filter(Boolean)
    .map((m) => ({ name: m[1], version: parseFloat(m[2]), lite: !!m[3] }))
    .sort((a, b) => b.version - a.version || a.lite - b.lite)
    .map((m) => m.name);
}

const badKey = (err) => [400, 401, 403].includes(err.status);
const gone = (err) => err.status === 404;

// One tiny request: does this key really get answers from this model? (Listed is not enough:
// a retired model can still be listed but refuse new keys.)
async function canUse(key, model) {
  await request("Gemini", `${base()}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST",
    timeoutMs: 30000,
    headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
    body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "Reply with OK." }] }], generationConfig: { maxOutputTokens: 16 } }),
  });
}

// The model this key should use. Also how a key is checked before it is saved.
async function pickModel(key) {
  const tryModels = async (names) => {
    for (const name of names) {
      try {
        await canUse(key, name);
        return name;
      } catch (err) {
        if (gone(err)) continue;
        throw err;
      }
    }
    return "";
  };
  try {
    const pinned = config.geminiModelOverride();
    if (pinned) {
      if (await tryModels([pinned])) return pinned;
      throw new ServiceError(`This key cannot use ${pinned} (GEMINI_MODEL on the server). Remove GEMINI_MODEL to let the app choose.`);
    }
    const list = await request("Gemini", `${base()}/v1beta/models?pageSize=1000`, { headers: { "x-goog-api-key": key }, timeoutMs: 30000 });
    const model = await tryModels(rank(list.models || []).slice(0, 4));
    if (!model) throw new ServiceError("This key has no Gemini Flash model it can use. Make a new key at aistudio.google.com/apikey.");
    return model;
  } catch (err) {
    if (err instanceof ServiceError && !err.status) throw err;
    if (err.transient) throw new ServiceError("Gemini could not be reached to check the key. Try again in a minute.");
    if (badKey(err)) throw new ServiceError("Gemini did not accept that key. Copy it again from aistudio.google.com/apikey.");
    throw err;
  }
}

module.exports = { pickModel, rank };
