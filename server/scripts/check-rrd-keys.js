// Checks the lesson-report keys in server/.env, one service at a time, without touching the
// database or writing anything:
//   · Gemini: the key works and the model exists
//   · the analysis AI (DeepSeek/OpenAI): one tiny JSON request
//   · Google: the service-account key signs in; with a sheet link, its topics can be read
//
//   node scripts/check-rrd-keys.js
//   node scripts/check-rrd-keys.js "https://docs.google.com/spreadsheets/d/…/edit#gid=0"

require("dotenv").config({ path: require("path").resolve(__dirname, "../.env") });
const { config, setupStatus, serviceAccount } = require("../rrd/config");
const { chatJson } = require("../rrd/llm");
const sheets = require("../rrd/sheets");
const { parseSheetLink } = require("../rrd/sheetLink");

const ok = (m) => console.log(`  ✔ ${m}`);
const bad = (m, err) => console.log(`  ✖ ${m}${err ? `: ${err.message}${err.detail ? ` — ${String(err.detail).slice(0, 300)}` : ""}` : ""}`);

async function run() {
  const status = setupStatus();
  console.log(status.ready ? "All three keys are set." : `Missing: ${status.missing.join("; ")}`);

  console.log(`\nGemini (${config.geminiModel()})`);
  if (!config.geminiKey()) bad("GEMINI_API_KEY is not set");
  else {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.geminiModel())}`, {
        headers: { "x-goog-api-key": config.geminiKey() },
        signal: AbortSignal.timeout(30000),
      });
      const body = await res.json();
      if (res.ok) ok(`key works; model "${body.displayName || body.name}" is available`);
      else bad(`Gemini said ${res.status}`, { message: (body.error && body.error.message) || "" });
    } catch (err) { bad("could not reach Gemini", err); }
  }

  const viaGemini = config.analysisProvider() === "gemini";
  console.log(`\nAnalysis AI (${config.analysisModel()} ${viaGemini ? "on Gemini" : `at ${config.analysisBaseUrl()}`})`);
  if (viaGemini ? !config.geminiKey() : !config.analysisKey()) bad(viaGemini ? "GEMINI_API_KEY is not set" : "RRD_ANALYSIS_API_KEY is not set");
  else {
    try {
      const { json, usage } = await chatJson([{ role: "user", content: 'Reply with the JSON object {"ok": true} and nothing else.' }], { maxTokens: 20 });
      ok(`key works; answered ${JSON.stringify(json)} (${usage.total_tokens || "?"} tokens)`);
    } catch (err) { bad("request failed", err); }
  }

  console.log("\nGoogle service account");
  const sa = serviceAccount();
  if (!sa) bad("GOOGLE_SERVICE_ACCOUNT_JSON_B64 is not set or is not a base64 service-account key");
  else {
    ok(`key reads as ${sa.client_email} — share each RRD sheet with this address as Editor`);
    const link = process.argv[2] && parseSheetLink(process.argv[2]);
    if (!link) console.log("  · Add an RRD sheet link to the command to check it can be read.");
    else if (link.error) bad(link.error);
    else {
      try {
        const { tab, topics } = await sheets.readTopics(link.sheetId, link.sheetGid);
        const chapters = new Set(topics.map((t) => t.chapter)).size;
        ok(`read tab "${tab}": ${topics.length} topics in ${chapters} chapters; ${topics.filter((t) => t.dates.length).length} already have dates`);
        for (const t of topics.slice(0, 3)) console.log(`      row ${t.row}: ${t.name}${t.dates.length ? ` — ${t.dates.join(", ")}` : ""}`);
      } catch (err) { bad("could not read the sheet", err); }
    }
  }
}

run().catch((e) => { console.error(e); process.exitCode = 1; });
