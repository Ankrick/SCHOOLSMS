// The class's RRD Google Sheet: topics are in column A (a "Chapter N (Name)" row starts each
// chapter), and the dates a topic was taught go in the cells to its right, from column B on.
// Read and written as the service account, which each sheet must be shared with as Editor.
const { JWT } = require("google-auth-library");
const { serviceAccount } = require("./config");
const { request, ServiceError } = require("./http");

// RRD_SHEETS_API_BASE exists only so tests can point this at a local fake (which needs no token).
const TEST_BASE = process.env.RRD_SHEETS_API_BASE;
const API = `${TEST_BASE || "https://sheets.googleapis.com"}/v4/spreadsheets`;
const CHAPTER = /^\s*Chapter\s*(\d+)\s*\(?(.*?)\)?\s*$/i;
const LAST_COL = 26; // dates are looked for and written in B..Z

async function token() {
  if (TEST_BASE) return "test";
  const sa = serviceAccount();
  if (!sa) throw new ServiceError("Google Sheets access is not set up (GOOGLE_SERVICE_ACCOUNT_JSON_B64).");
  const client = new JWT({ email: sa.client_email, key: sa.private_key, scopes: ["https://www.googleapis.com/auth/spreadsheets"] });
  const { token: t } = await client.getAccessToken();
  return t;
}

async function call(url, opts = {}) {
  const t = await token();
  try {
    return await request("Google Sheets", url, { ...opts, headers: { Authorization: `Bearer ${t}`, "Content-Type": "application/json", ...(opts.headers || {}) } });
  } catch (err) {
    if (err.status === 403 || err.status === 404) {
      const sa = serviceAccount();
      err.message = `The RRD sheet could not be opened. Share it with ${sa ? sa.client_email : "the service account"} as Editor, and check the link.`;
    }
    throw err;
  }
}

const colName = (n) => { let s = ""; for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
const quoteTab = (title) => `'${title.replace(/'/g, "''")}'`;

// The tab the link pointed at (its gid), or the first tab.
async function tabOf(sheetId, gid) {
  const meta = await call(`${API}/${sheetId}?fields=sheets.properties(sheetId,title)`);
  const tabs = (meta.sheets || []).map((s) => s.properties);
  const tab = (gid && tabs.find((t) => String(t.sheetId) === String(gid))) || tabs[0];
  if (!tab) throw new ServiceError("The RRD sheet has no tabs.");
  return tab.title;
}

// Every topic row: { topicId, row, chapterIndex, chapter, name, dates[] }. topicId is the row,
// which is what a write goes back to; the name is re-checked before writing.
async function readTopics(sheetId, gid) {
  const tab = await tabOf(sheetId, gid);
  const range = encodeURIComponent(`${quoteTab(tab)}!A1:${colName(LAST_COL)}1000`);
  const data = await call(`${API}/${sheetId}/values/${range}?majorDimension=ROWS`);
  const rows = data.values || [];
  const topics = [];
  let chapterIndex = 0;
  let chapter = "";
  rows.forEach((cells, i) => {
    const a = String(cells[0] || "").trim();
    if (!a) return;
    const ch = a.match(CHAPTER);
    if (ch) {
      chapterIndex = +ch[1];
      chapter = `Ch ${ch[1]} · ${ch[2].trim()}`;
      return;
    }
    const dates = cells.slice(1).map((c) => String(c || "").trim());
    topics.push({ topicId: `r${i + 1}`, row: i + 1, chapterIndex, chapter, name: a, cells: dates, dates: dates.filter(Boolean) });
  });
  return { tab, topics };
}

// Where each date would go: the first empty cell to the right of the topic, unless that date
// is already in the row. Returns [{ topicId, name, cell, skip }].
function planWrites(topics, wanted, date) {
  return wanted.map((w) => {
    const t = topics.find((x) => x.topicId === w.topicId && x.name === w.name) || topics.find((x) => x.name === w.name);
    if (!t) return { ...w, cell: "", skip: "This topic is no longer in the sheet." };
    if (t.dates.includes(date)) return { ...w, topicId: t.topicId, cell: "", skip: `${date} is already logged for this topic.` };
    const free = t.cells.findIndex((c) => !c);
    const col = (free === -1 ? t.cells.length : free) + 2;
    if (col > LAST_COL) return { ...w, topicId: t.topicId, cell: "", skip: "This topic's row has no empty cell left (B–Z)." };
    return { ...w, topicId: t.topicId, cell: `${colName(col)}${t.row}`, skip: "" };
  });
}

async function writeDates(sheetId, tab, writes, date) {
  const data = writes.filter((w) => w.cell).map((w) => ({ range: `${quoteTab(tab)}!${w.cell}`, values: [[date]] }));
  if (data.length === 0) return 0;
  // RAW keeps "26.9.2026" as written, rather than letting the sheet's locale turn it into a date.
  await call(`${API}/${sheetId}/values:batchUpdate`, { method: "POST", body: JSON.stringify({ valueInputOption: "RAW", data }) });
  return data.length;
}

// Takes a logged date back out: each cell is cleared only if it still holds exactly `date`, so
// anything typed there since is left alone. Returns the cells cleared.
async function clearDates(sheetId, gid, cells, date) {
  const wanted = cells.filter(Boolean);
  if (wanted.length === 0) return [];
  const tab = await tabOf(sheetId, gid);
  const qs = wanted.map((c) => `ranges=${encodeURIComponent(`${quoteTab(tab)}!${c}`)}`).join("&");
  const got = await call(`${API}/${sheetId}/values:batchGet?${qs}`);
  const clear = wanted.filter((c, i) => {
    const v = (((got.valueRanges || [])[i] || {}).values || [[]])[0] || [];
    return String(v[0] || "").trim() === date;
  });
  if (clear.length) {
    await call(`${API}/${sheetId}/values:batchClear`, { method: "POST", body: JSON.stringify({ ranges: clear.map((c) => `${quoteTab(tab)}!${c}`) }) });
  }
  return clear;
}

module.exports = { readTopics, planWrites, writeDates, clearDates, colName };
