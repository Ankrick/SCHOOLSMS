// Lesson reports (RRD): the pure logic, then the whole flow end to end — the real server, a
// throwaway in-memory MongoDB, a real 45-minute recording made with ffmpeg, and a local fake
// standing in for Gemini, the analysis AI and Google Sheets. Run with `npm test` from server/.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, spawnSync } = require("child_process");

const { parseSheetLink } = require("../rrd/sheetLink");
const { planWrites } = require("../rrd/sheets");
const { stitch, validate, quoteFound, parts, norm, tokens } = require("../rrd/pipeline");
const { windows } = require("../rrd/media");

// ─── Pure logic ─────────────────────────────────────────────────────
test("sheet links: Google Sheets only, with the tab when given", () => {
  const ok = parseSheetLink("https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012/edit#gid=42");
  assert.equal(ok.sheetId, "1AbCdEfGhIjKlMnOpQrStUvWxYz012");
  assert.equal(ok.sheetGid, "42");
  assert.ok(parseSheetLink("https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUv/edit").error);
  assert.ok(parseSheetLink("https://evil.example/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz").error);
  assert.deepEqual(parseSheetLink(""), { sheetId: "", sheetGid: "", url: "" });
});

test("a date goes in the first empty cell right of the topic, never twice", () => {
  const topics = [
    { topicId: "r2", row: 2, name: "Binary to Denary conversion", cells: ["31.8.2026", "", "5.9.2026"], dates: ["31.8.2026", "5.9.2026"] },
    { topicId: "r3", row: 3, name: "Binary to Hex conversion", cells: [], dates: [] },
  ];
  const plan = planWrites(topics, [{ topicId: "r2", name: "Binary to Denary conversion" }, { topicId: "r3", name: "Binary to Hex conversion" }], "26.9.2026");
  assert.deepEqual(plan.map((w) => w.cell), ["C2", "B3"]);
  assert.match(planWrites(topics, [{ topicId: "r2", name: "Binary to Denary conversion" }], "31.8.2026")[0].skip, /already logged/);
  // A row that moved is found again by its name.
  assert.equal(planWrites(topics, [{ topicId: "r9", name: "Binary to Hex conversion" }], "26.9.2026")[0].cell, "B3");
});

test("chunks overlap by 15 s and stitch without repeating lines", () => {
  assert.deepEqual(windows(2700, 20).map((w) => [w.start, w.end]), [[0, 1200], [1185, 2400], [2385, 2700]]);
  const { text, endsAtSec } = stitch([
    { text: "[00:00:00] a\n[00:19:30] b\n[00:19:50] c\n[END OF AUDIO 00:20:00]" },
    { text: "[00:19:45] c-again\n[00:19:50] c-dup\n[00:20:10] d\n[END OF AUDIO 00:45:00]" },
  ]);
  assert.equal(text, "[00:00:00] a\n[00:19:30] b\n[00:19:50] c\n[00:20:10] d");
  assert.equal(endsAtSec, 2700);
});

test("answers naming topics outside the list, or quoting what was not said, are rejected", () => {
  const transcript = "[00:01:00] today we do binary to denary conversion, 1011 is eleven";
  const topicById = new Map([["r2", { topicId: "r2", row: 2, chapter: "Ch 1 · Data", name: "Binary to Denary conversion", dates: [] }]]);
  const t = { norm: norm(transcript), tokens: new Set(tokens(transcript)) };
  const { topics, errors } = validate({
    topics: [
      { topicId: "r2", topicName: "Binary to Denary conversion", status: "Teaching", evidence: [{ timestamp: "00:01:00", quote: "Binary to denary  conversion, 1011 is eleven" }] },
      { topicId: "r99", topicName: "Invented", status: "Teaching", evidence: [] },
      { topicId: "r2", topicName: "dup", status: "Teaching", evidence: [] },
    ],
  }, topicById, t.norm, t.tokens);
  assert.equal(topics.length, 1);
  assert.equal(topics[0].evidence[0].found, true);
  assert.match(errors[0], /r99/);
  assert.equal(quoteFound("a sentence nobody ever said in class", t.norm, t.tokens), false);
  assert.equal(validate({ topics: [{ topicId: "r2", status: "Taught", evidence: [] }] }, topicById, t.norm, t.tokens).errors.length, 1);
});

test("a long transcript is analysed in parts split at line breaks", () => {
  const text = Array.from({ length: 10 }, (_, i) => `[00:0${i}:00] line ${i} ${"x".repeat(40)}`).join("\n");
  const p = parts(text, 200);
  assert.ok(p.length > 1);
  assert.equal(p.join("").replace(/\n/g, ""), text.replace(/\n/g, ""));
});

// ─── End to end ─────────────────────────────────────────────────────
const { fakeServices, SHEET_ID } = require("./support/rrdFakes");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The whole flow, with topic analysis on DeepSeek-style chat or on Gemini.
async function fullFlow(t, provider) {
  const { MongoMemoryServer } = require("mongodb-memory-server");
  const mongoose = require("mongoose");
  const fake = await fakeServices();
  const mem = await MongoMemoryServer.create();
  const uri = mem.getUri("rrd");
  const conn = await mongoose.createConnection(uri).asPromise();
  const batch = (await conn.db.collection("batches").insertOne({ name: "CIE Premium Batch 6", syllabus: "CIE", fee: 150000 })).insertedId.toString();
  await conn.db.collection("teachers").insertOne({ name: "Felix", status: "Active", monthlySalary: 1 });

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rrd-test-"));
  // The DeepSeek run uploads the class as one file; the Gemini run as two, as if Zoom cut out
  // half way, which must come out the same: one 45-minute class.
  const record = (name, sec) => {
    const file = path.join(tmp, name);
    spawnSync(require("ffmpeg-static"), ["-y", "-f", "lavfi", "-i", `sine=frequency=330:duration=${sec}`, "-ac", "1", "-c:a", "aac", "-b:a", "24k", file]);
    return { fileName: name, bytes: fs.readFileSync(file) };
  };
  const split = provider === "gemini";
  const recording = split ? [record("GMT20261207-120000_Recording.m4a", 1350), record("GMT20261207-123000_Recording.m4a", 1350)] : [record("class.m4a", 2700)];
  const bytes = recording[0].bytes;

  const PORT = provider === "gemini" ? 5421 : 5420;
  const server = spawn("node", ["server.js"], {
    cwd: path.join(__dirname, ".."),
    env: {
      ...process.env, PORT: String(PORT), MONGO_URI: uri, JWT_SECRET: "t",
      OWNER_USERNAME: "owner", OWNER_PASSWORD: "pw", OPERATOR_ACCOUNTS: "ella:pw,redi:pw", FINANCE_ACCOUNTS: "fin:pw",
      // No shared AI keys: every login brings its own.
      GEMINI_API_KEY: "", RRD_ANALYSIS_API_KEY: "", RRD_ANALYSIS_BASE_URL: fake.base,
      ...(provider === "gemini" ? { RRD_ANALYSIS_PROVIDER: "gemini" } : {}),
      // Not on the server: the owner uploads the key file in the app.
      GOOGLE_SERVICE_ACCOUNT_JSON_B64: "",
      RRD_GEMINI_API_BASE: fake.base, RRD_SHEETS_API_BASE: fake.base, RRD_TMP_DIR: path.join(tmp, "work"),
    },
    stdio: "ignore",
  });
  t.after(async () => { server.kill(); fake.server.close(); await conn.close(); await mem.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });
  for (let i = 0; i < 80; i++) { try { if ((await fetch(`http://localhost:${PORT}/health`)).ok) break; } catch {} await sleep(250); }

  const as = async (username) => {
    const { token } = await (await fetch(`http://localhost:${PORT}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, password: "pw" }) })).json();
    return async (method, url, body, raw) => {
      const r = await fetch(`http://localhost:${PORT}/api/rrd${url}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": raw ? "application/octet-stream" : "application/json" },
        body: raw ? body : body && JSON.stringify(body),
      });
      const text = await r.text();
      let json; try { json = JSON.parse(text); } catch { json = text; }
      return { status: r.status, body: json, headers: r.headers };
    };
  };
  const ella = await as("ella"), redi = await as("redi"), owner = await as("owner"), fin = await as("fin");

  // Setup and access.
  assert.equal((await fin("GET", "/setup")).status, 403);
  assert.equal((await owner("GET", "/setup")).body.ready, false);
  assert.equal((await ella("GET", "/setup")).body.missing, undefined, "admins are not told about Sheets access");
  const keyFile = JSON.stringify({ type: "service_account", client_email: "rrd@test.iam.gserviceaccount.com", private_key: "x" });
  assert.equal((await ella("PUT", "/service-account", { json: keyFile })).status, 403, "only the owner sets Sheets access");
  assert.equal((await owner("PUT", "/service-account", { json: '{"client_email":"me@gmail.com"}' })).status, 400);
  const uploaded = await owner("PUT", "/service-account", { json: keyFile });
  assert.equal(uploaded.status, 200, JSON.stringify(uploaded.body));
  assert.equal(uploaded.body.serviceAccountSource, "app");
  const setup = (await ella("GET", "/setup")).body;
  assert.equal(setup.ready, true);
  assert.equal(setup.serviceAccountEmail, "rrd@test.iam.gserviceaccount.com");
  const sheetUrl = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit#gid=0`;
  assert.equal((await ella("PUT", `/sheets/${batch}`, { sheetUrl })).status, 403, "only managers and the owner link sheets");
  assert.equal((await ella("GET", "/sheets")).status, 403);
  assert.equal((await owner("PUT", `/sheets/${batch}`, { sheetUrl })).status, 200);
  const options = (await ella("GET", "/options")).body;
  assert.deepEqual(options.teachers, ["Felix"]);
  assert.equal(options.batches[0].linked, true);

  // Own API keys: none yet, so no report; a bad key is refused; the key is never sent back.
  assert.equal(setup.hasKey, false);
  assert.equal((await ella("POST", "/reports", { batchId: batch, classDate: options.today, fileName: "class.m4a", size: 10 })).status, 400);
  assert.match((await ella("PUT", "/my-key", { geminiKey: "bad-key-0000000000000000000" })).body.message, /did not accept/);
  const ELLA_GEMINI = "ella-gemini-key-AIzaSy0000000001";
  const ELLA_DEEPSEEK = "sk-ella-deepseek-0000000000002";
  const saved = await ella("PUT", "/my-key", { geminiKey: ELLA_GEMINI, ...(provider === "openai" ? { analysisKey: ELLA_DEEPSEEK } : {}) });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.gemini.last4, "0001");
  assert.equal(saved.body.gemini.model, "gemini-3.5-flash", "the newest Flash this key can really use, not a retired or refusing one");
  assert.ok(!JSON.stringify(saved.body).includes(ELLA_GEMINI), "the key itself is never sent back");
  assert.equal((await ella("GET", "/setup")).body.hasKey, true);
  assert.equal((await redi("GET", "/setup")).body.hasKey, false, "keys are per login");

  // Create, refuse a duplicate, upload in pieces with a break in the middle.
  const today = options.today;
  const fresh = { batchId: batch, classDate: today, teacherName: "Felix", files: recording.map((r) => ({ fileName: r.fileName, size: r.bytes.length, mime: "audio/mp4" })), confirmed: true };
  assert.match((await ella("POST", "/reports", { ...fresh, confirmed: undefined })).body.message, /Confirm the batch, date and recording/);
  const created = await ella("POST", "/reports", fresh);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.id;
  assert.equal((await ella("POST", "/reports", { batchId: batch, classDate: today, fileName: "x.m4a", size: 10, confirmed: true })).status, 409);
  assert.equal((await ella("POST", "/reports", { batchId: batch, classDate: "2099-01-01", fileName: "x.m4a", size: 10, confirmed: true })).status, 400);
  assert.equal((await ella("POST", "/reports", { batchId: batch, classDate: today, fileName: "notes.pdf", size: 10, confirmed: true })).status, 400);
  const PIECE = 3932160;
  let offset = 0;
  const first = await ella("PUT", `/reports/${id}/upload?offset=0`, bytes.subarray(0, PIECE), true);
  assert.equal(first.body.received, Math.min(PIECE, bytes.length));
  // "Connection dropped": ask the server where to carry on from.
  offset = (await ella("GET", `/reports/${id}/upload`)).body.received;
  assert.equal(offset, Math.min(PIECE, bytes.length));
  assert.equal((await ella("PUT", `/reports/${id}/upload?offset=${offset + 10}`, bytes.subarray(0, 10), true)).status, 409);
  while (offset < bytes.length) {
    const r = await ella("PUT", `/reports/${id}/upload?offset=${offset}`, bytes.subarray(offset, offset + PIECE), true);
    offset = r.body.received;
  }
  if (split) {
    assert.equal((await ella("GET", `/reports/${id}`)).body.status, "uploading", "waits for every part");
    const second = recording[1].bytes;
    for (let at = 0; at < second.length;) at = (await ella("PUT", `/reports/${id}/upload?part=1&offset=${at}`, second.subarray(at, at + PIECE), true)).body.received;
    const progress = (await ella("GET", `/reports/${id}/upload`)).body;
    assert.deepEqual(progress.parts.map((x) => x.originalName), recording.map((x) => x.fileName));
  }
  assert.equal((await ella("GET", `/reports/${id}`)).body.status, "uploaded");
  assert.equal((await redi("GET", `/reports/${id}`)).status, 403);

  // The worker takes it from here, all the way to the date in the sheet: nobody checks topics.
  const waitFor = async (want) => {
    let r;
    for (let i = 0; i < 60; i++) {
      r = (await ella("GET", `/reports/${id}`)).body;
      if (r.status === want || r.status.startsWith("failed")) break;
      await sleep(2000);
    }
    assert.equal(r.status, want, `${r.status}: ${r.error}`);
    return r;
  };
  let report = await waitFor("logged");
  assert.equal(report.durationSec, 2700);
  assert.equal(report.chunks.length, split ? 4 : 3, "each part is cut on its own");
  assert.equal(fake.state.deletedFiles, report.chunks.length, "the audio is removed from Gemini once transcribed");
  assert.equal(report.parts.length, recording.length);
  assert.ok(report.parts.every((x) => x.tmpPath === undefined), "server paths are not sent");
  assert.match(report.upload.originalName, split ? /\+ 1 more$/ : /^class\.m4a$/);
  assert.equal(report.confirmed.by, "ella");
  assert.ok(fake.state.transcribeCalls >= 4, "the part that ran out of room was continued");
  const analysisCalls = provider === "gemini" ? fake.state.geminiAnalysisCalls : fake.state.chatCalls;
  assert.equal(analysisCalls, 2, "one repair request for the invented topic");
  assert.equal(provider === "gemini" ? fake.state.chatCalls : fake.state.geminiAnalysisCalls, 0, "only the chosen provider is used");
  assert.deepEqual([...fake.state.geminiKeys].filter((k) => !k.startsWith("bad")), [ELLA_GEMINI], "Gemini only ever saw the uploader's own key");
  assert.equal(report.transcriptionModel, "gemini-3.5-flash");
  assert.deepEqual([...fake.state.modelsUsed].sort(), ["gemini-3.5-flash", "gemini-4.0-flash"], "4.0 was tried once when the key was saved, then only 3.5 Flash");
  if (provider === "openai") assert.deepEqual([...fake.state.chatKeys], [ELLA_DEEPSEEK]);

  // Admins see that it is logged, not what was taught; the owner sees the topics.
  assert.equal(report.topics, undefined);
  assert.equal(report.warnings, undefined);
  assert.equal(report.logged.writes, undefined);
  assert.equal(report.logged.cells, 2);
  assert.equal(report.analysisRaw, undefined);
  assert.equal(report.errorDetail, undefined);
  assert.equal(report.usage, undefined, "token use is the owner's");
  const ownerView = (await owner("GET", `/reports/${id}`)).body;
  assert.deepEqual(ownerView.topics.map((x) => [x.name, x.status, x.priorDates.join()]), [
    ["Binary to Denary conversion", "Teaching", "31.8.2026"],
    ["Binary to Hex conversion", "Introduction", ""],
  ]);
  assert.ok(ownerView.topics.every((x) => x.evidence.every((e) => e.found)));
  assert.equal(ownerView.unlisted.length, 1);
  assert.ok(ownerView.usage.analysisInputTokens > 0);
  assert.ok(!fs.existsSync(path.join(tmp, "work", `${id}.m4a`)), "the local copy is deleted once it is with Gemini");

  const [y, m, d] = today.split("-").map(Number);
  const date = `${d}.${m}.${y}`;
  assert.deepEqual(fake.state.sheetWrites, [{
    valueInputOption: "RAW",
    data: [{ range: "'Batch 6 RRD'!C2", values: [[date]] }, { range: "'Batch 6 RRD'!B3", values: [[date]] }],
  }]);

  const txt = await ella("GET", `/reports/${id}/transcript`);
  assert.match(txt.headers.get("content-disposition"), /CIE Premium Batch 6_.*_transcript\.txt/);
  assert.match(txt.body, /^Class: CIE Premium Batch 6/);
  assert.match(txt.body, split ? /Recording: 00:45:00 in 2 files/ : /Recording: 00:45:00\n/);
  assert.ok(!/\[00:19:4\d\].*\n.*\[00:19:4\d\]/.test(txt.body), "the overlap is not repeated");

  // Lists: an admin sees their own; the owner sees everyone's.
  assert.equal((await redi("GET", "/reports")).body.length, 0);
  assert.equal((await ella("GET", "/reports")).body.length, 1);
  assert.equal((await owner("GET", "/reports")).body.length, 1);
  assert.equal((await ella("DELETE", `/reports/${id}`)).status, 400, "a logged report is undone, not deleted");
  assert.equal((await ella("POST", `/reports/${id}/undo`)).status, 403, "the uploader cannot undo");
  assert.equal((await redi("POST", `/reports/${id}/undo`)).status, 403);
  assert.equal((await ella("POST", `/reports/${id}/replace`, { fileName: "x.m4a", size: 10, confirmed: true })).status, 403, "nor replace a logged one");
  // The owner makes Redi a manager: she sees everyone's reports and can undo.
  assert.equal((await redi("PUT", "/managers", { managers: ["redi"] })).status, 403);
  assert.deepEqual((await owner("PUT", "/managers", { managers: ["redi", "nobody"] })).body, { admins: ["ella", "redi"], managers: ["redi"] });
  assert.equal((await redi("GET", "/setup")).body.manager, true);
  assert.equal((await redi("GET", "/reports")).body.length, 1);
  assert.equal((await redi("GET", `/reports/${id}`)).body.topics, undefined, "a manager does not see topics either");

  if (provider === "openai") {
    // A wrong recording was logged: replacing it takes the dates back out of the sheet (leaving
    // a cell someone has changed since) and runs the report again.
    const swap = { fileName: "right-class.m4a", size: bytes.length, mime: "audio/mp4", confirmed: true };
    assert.equal((await redi("POST", `/reports/${id}/replace`, { ...swap, confirmed: undefined })).status, 400, "the new recording is confirmed too");
    fake.state.cells["'Batch 6 RRD'!B3"] = "typed by hand";
    const replaced = await redi("POST", `/reports/${id}/replace`, swap);
    assert.equal(replaced.status, 200, JSON.stringify(replaced.body));
    assert.equal(replaced.body.status, "uploading");
    assert.equal(replaced.body.logged, undefined);
    assert.deepEqual(replaced.body.replacements.map((x) => [x.by, x.from, x.fromStatus, x.clearedCells.join()]), [["redi", "class.m4a", "logged", "C2"]]);
    assert.deepEqual(fake.state.sheetClears, [["'Batch 6 RRD'!C2"]]);
    assert.equal((await ella("GET", `/reports/${id}/transcript`)).status, 404, "the old transcript is gone");
    for (offset = 0; offset < bytes.length;) offset = (await ella("PUT", `/reports/${id}/upload?offset=${offset}`, bytes.subarray(offset, offset + PIECE), true)).body.received;
    report = await waitFor("logged");
    assert.equal(report.upload.originalName, "right-class.m4a");
    fake.state.sheetClears.length = 0;
  }

  // Undo: the dates this report wrote come back out of the sheet and it leaves the history.
  const writtenNow = fake.state.sheetWrites[fake.state.sheetWrites.length - 1].data.map((x) => x.range);
  const undone = await redi("POST", `/reports/${id}/undo`);
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  assert.deepEqual(fake.state.sheetClears, [writtenNow]);
  assert.equal((await ella("GET", `/reports/${id}`)).status, 404);
  assert.equal((await ella("GET", "/reports")).body.length, 0);
  assert.equal((await owner("GET", "/reports")).body.length, 0);
  // The class and date are free again for the right recording.
  assert.equal((await ella("POST", "/reports", fresh)).status, 201);
  const latestNow = (await ella("GET", "/options")).body.batches[0].lastClassDate;
  assert.equal(latestNow, today, "each batch shows the last class date uploaded");
  // Any past class date is fine, however old; the history keeps every upload, a page at a time.
  assert.equal((await ella("POST", "/reports", { ...fresh, classDate: "2024-01-08" })).status, 201);
  const page1 = (await owner("GET", "/reports?limit=1")).body;
  assert.equal(page1.length, 1);
  const page2 = (await owner("GET", `/reports?limit=1&before=${encodeURIComponent(page1[0].createdAt)}`)).body;
  assert.equal(page2.length, 1);
  assert.notEqual(page2[0].id, page1[0].id);
}

test("upload → transcript → topics → review → dates logged in the class's RRD sheet (DeepSeek analysis)", { timeout: 240000 }, (t) => fullFlow(t, "openai"));
test("the same flow with Gemini doing the analysis, and no DeepSeek key", { timeout: 240000 }, (t) => fullFlow(t, "gemini"));
