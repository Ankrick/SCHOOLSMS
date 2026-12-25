// Loads TITAN's private RRD prompts into the database as a new active version. The prompt text
// lives only in the private file and the database — never in git (the repository is public).
//
//   node scripts/seed-rrd-prompts.js [path/to/RRD_PROMPTS_PRIVATE.md]
//
// Reads the sections "## T1" (first code block: transcription, second: continue), "## R1",
// "## R2", "## R3" (their code block) and "## Status definitions" (the text). Prints only the
// lengths of what it loaded.

require("dotenv").config({ path: require("path").resolve(__dirname, "../.env") });
require("dns").setServers(["8.8.8.8", "1.1.1.1"]);
const fs = require("fs");
const path = require("path");
const mongoose = require("mongoose");
const RrdPromptConfig = require("../models/RrdPromptConfig");

const file = process.argv[2] || path.resolve(__dirname, "../../docs/rrd-assets/RRD_PROMPTS_PRIVATE.md");

function sections(md) {
  const out = {};
  let current = null;
  for (const line of md.split("\n")) {
    const h = line.match(/^##\s+(.*)$/);
    if (h) { current = h[1].trim(); out[current] = []; continue; }
    if (current) out[current].push(line);
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.join("\n")]));
}
const blocks = (text) => [...String(text || "").matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((m) => m[1].trim());
const find = (all, prefix) => Object.entries(all).find(([k]) => k.toLowerCase().startsWith(prefix.toLowerCase()))?.[1] || "";

async function run() {
  const all = sections(fs.readFileSync(file, "utf8"));
  const [transcribePrompt = "", continuePrompt = ""] = blocks(find(all, "T1"));
  const fields = {
    transcribePrompt,
    continuePrompt,
    reportSystemPrompt: blocks(find(all, "R1"))[0] || "",
    reportUserTemplate: blocks(find(all, "R2"))[0] || "",
    repairTemplate: blocks(find(all, "R3"))[0] || "",
    statusDefinitions: find(all, "Status definitions").trim(),
  };
  for (const [k, v] of Object.entries(fields)) console.log(`${k.padEnd(20)} ${v.length} chars${v ? "" : "  (missing — the generic one will be used)"}`);

  await mongoose.connect(process.env.MONGO_URI);
  const last = await RrdPromptConfig.findOne().sort({ version: -1 });
  const version = (last ? last.version : 0) + 1;
  await RrdPromptConfig.updateMany({}, { active: false });
  await RrdPromptConfig.create({ ...fields, version, active: true });
  console.log(`Loaded as version ${version} (active).`);
}

run().catch((e) => { console.error(e.message); process.exitCode = 1; }).finally(() => mongoose.disconnect());
