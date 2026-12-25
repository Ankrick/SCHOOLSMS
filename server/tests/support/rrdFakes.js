// A local stand-in for Gemini, the analysis AI and Google Sheets, so the lesson-report flow
// can be tested end to end without keys or network. Used by tests/rrd.test.js.
const http = require("http");

const SHEET_ID = "1FakeRrdSheetForTestingOnly000000";

// One local server playing Gemini, the analysis AI and Google Sheets.
function fakeServices() {
  const state = { sheetWrites: [], sheetClears: [], cells: {}, chatCalls: 0, geminiAnalysisCalls: 0, transcribeCalls: 0, uploads: 0, geminiKeys: new Set(), chatKeys: new Set(), modelsUsed: new Set() };
  // The analysis answer, from either provider: the first invents a topic, the repair is clean.
  const analysis = (repairing) => {
    const topics = [
      { topicId: "r2", topicName: "Binary to Denary conversion", status: "Teaching", evidence: [{ timestamp: "00:01:00", quote: "today we learn binary to denary conversion so 1011 is eleven" }] },
      { topicId: "r3", topicName: "Binary to Hex conversion", status: "Introduction", evidence: [{ timestamp: "00:21:00", quote: "now binary to hex conversion where 1111 is F" }] },
    ];
    if (!repairing) topics.push({ topicId: "r77", topicName: "Quantum computing", status: "Teaching", evidence: [] });
    return JSON.stringify({ classDate: "x", topics, unlistedContent: [{ description: "Homework talk", timestamp: "00:41:00" }], transcriptEndsAt: "00:45:00" });
  };
  const rows = [
    ["Chapter 1(Data representation)"],
    ["Binary to Denary conversion", "31.8.2026"],
    ["Binary to Hex conversion"],
    ["Chapter 2 (Data Transmission)"],
    ["Packet switching"],
  ];
  const line = (sec, words) => `[${new Date(sec * 1000).toISOString().slice(11, 19)}] ${words}`;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => { if (body.length < 2e6) body += d; });
    req.on("end", () => {
      const json = (code, obj, headers = {}) => { res.writeHead(code, { "Content-Type": "application/json", ...headers }); res.end(JSON.stringify(obj)); };
      const url = new URL(req.url, "http://x");
      if (req.headers["x-goog-api-key"]) state.geminiKeys.add(req.headers["x-goog-api-key"]);
      // Gemini's model list, as a new key sees it: 2.5 Flash is retired, and 4.0 Flash is listed
      // but refuses this key. Keys starting "bad" are refused.
      if (String(req.headers["x-goog-api-key"] || "").startsWith("bad")) return json(400, { error: { message: "API key not valid" } });
      if (req.method === "GET" && url.pathname === "/v1beta/models") {
        const gen = ["generateContent", "countTokens"];
        return json(200, { models: [
          { name: "models/gemini-2.5-flash", supportedGenerationMethods: gen },
          { name: "models/gemini-3.5-flash-lite", supportedGenerationMethods: gen },
          { name: "models/gemini-3.5-flash", supportedGenerationMethods: gen },
          { name: "models/gemini-3.5-flash-preview-09-2026", supportedGenerationMethods: gen },
          { name: "models/gemini-3.5-flash-image", supportedGenerationMethods: gen },
          { name: "models/gemini-4.0-flash", supportedGenerationMethods: gen },
          { name: "models/text-embedding-005", supportedGenerationMethods: ["embedContent"] },
        ] });
      }
      const model = (url.pathname.match(/^\/v1beta\/models\/([^:]+):generateContent$/) || [])[1];
      if (model) state.modelsUsed.add(model);
      if (model === "gemini-2.5-flash" || model === "gemini-4.0-flash") {
        return json(404, { error: { code: 404, message: `This model models/${model} is no longer available to new users.`, status: "NOT_FOUND" } });
      }
      // The one-line check that a key can use a model.
      if (model && !JSON.parse(body).systemInstruction && JSON.parse(body).contents[0].parts.length === 1) {
        return json(200, { candidates: [{ content: { parts: [{ text: "OK" }] }, finishReason: "STOP" }] });
      }
      // Gemini Files API
      if (url.pathname === "/upload/v1beta/files") return json(200, {}, { "x-goog-upload-url": `http://${req.headers.host}/session/${++state.uploads}` });
      if (url.pathname.startsWith("/session/")) {
        const n = url.pathname.split("/")[2];
        return json(200, { file: { name: `files/${n}`, uri: `http://fake/files/${n}`, mimeType: "audio/aac", state: "PROCESSING" } });
      }
      if (url.pathname.startsWith("/v1beta/files/") && req.method === "DELETE") { state.deletedFiles = (state.deletedFiles || 0) + 1; return json(200, {}); }
      if (url.pathname.startsWith("/v1beta/files/")) return json(200, { state: "ACTIVE" });
      if (url.pathname.includes(":generateContent") && JSON.parse(body).systemInstruction) {
        state.geminiAnalysisCalls++;
        const req2 = JSON.parse(body);
        return json(200, {
          candidates: [{ content: { parts: [{ text: analysis(req2.contents.length > 1) }] }, finishReason: "STOP" }],
          usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 150, thoughtsTokenCount: 50 },
        });
      }
      if (url.pathname.includes(":generateContent")) {
        state.transcribeCalls++;
        const prompt = JSON.parse(body).contents[0].parts[1].text;
        const start = (prompt.match(/starts at (\d\d):(\d\d):(\d\d)/) || []).slice(1).map(Number);
        const s0 = start.length ? start[0] * 3600 + start[1] * 60 + start[2] : 0;
        const out = [];
        const say = (s) => (s < 1200 ? "today we learn binary to denary conversion so 1011 is eleven" : s < 2400 ? "now binary to hex conversion where 1111 is F" : "a quick word on the homework");
        const continuing = /stopped at/.test(prompt);
        // The first part runs out of room once, so the server has to ask for the rest.
        const from = continuing ? s0 + 600 : s0;
        const to = s0 === 0 && !continuing ? s0 + 540 : Math.min(s0 + 1215, 2700);
        for (let s = from; s < to; s += 60) out.push(line(s, say(s)));
        const finished = !(s0 === 0 && !continuing);
        if (finished) out.push(`[END OF AUDIO ${new Date(Math.min(s0 + 1215, 2700) * 1000).toISOString().slice(11, 19)}]`);
        return json(200, { candidates: [{ content: { parts: [{ text: out.join("\n") }] }, finishReason: finished ? "STOP" : "MAX_TOKENS" }], usageMetadata: {} });
      }
      // The analysis AI: first answer invents a topic, the repair answer is clean.
      if (url.pathname === "/chat/completions") {
        state.chatCalls++;
        state.chatKeys.add(String(req.headers.authorization || "").replace(/^Bearer /, ""));
        const messages = JSON.parse(body).messages;
        return json(200, { choices: [{ message: { content: analysis(messages.length > 2) } }], usage: { prompt_tokens: 1000, completion_tokens: 200 } });
      }
      // Google Sheets
      if (url.pathname === `/v4/spreadsheets/${SHEET_ID}`) return json(200, { sheets: [{ properties: { sheetId: 0, title: "Batch 6 RRD" } }] });
      if (url.pathname.startsWith(`/v4/spreadsheets/${SHEET_ID}/values/`) && req.method === "GET") return json(200, { values: rows });
      if (url.pathname === `/v4/spreadsheets/${SHEET_ID}/values:batchGet`) {
        return json(200, { valueRanges: url.searchParams.getAll("ranges").map((r) => ({ range: r, ...(state.cells[r] ? { values: [[state.cells[r]]] } : {}) })) });
      }
      if (url.pathname === `/v4/spreadsheets/${SHEET_ID}/values:batchClear`) {
        const { ranges } = JSON.parse(body);
        for (const r of ranges) delete state.cells[r];
        state.sheetClears.push(ranges);
        return json(200, { clearedRanges: ranges });
      }
      if (url.pathname === `/v4/spreadsheets/${SHEET_ID}/values:batchUpdate`) {
        const { data, valueInputOption } = JSON.parse(body);
        state.sheetWrites.push({ valueInputOption, data });
        for (const d of data) state.cells[d.range] = d.values[0][0];
        return json(200, { totalUpdatedCells: data.length });
      }
      json(404, { error: `fake has no ${req.method} ${url.pathname}` });
    });
  });
  return new Promise((resolve) => server.listen(0, () => resolve({ server, state, base: `http://localhost:${server.address().port}` })));
}

module.exports = { fakeServices, SHEET_ID };
