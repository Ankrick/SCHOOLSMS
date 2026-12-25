// Reads a Google Sheets link as pasted from the browser's address bar or the Share dialog:
//   https://docs.google.com/spreadsheets/d/<id>/edit#gid=<gid>
//   https://docs.google.com/spreadsheets/d/<id>/edit?usp=sharing
// Returns { sheetId, sheetGid, url } or { error }.
function parseSheetLink(raw) {
  const url = String(raw || "").trim();
  if (!url) return { sheetId: "", sheetGid: "", url: "" };
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { error: "That is not a link. Copy the address of the Google Sheet and paste it here." };
  }
  if (parsed.protocol !== "https:" || parsed.hostname !== "docs.google.com") {
    return { error: "The link must be a Google Sheets link (docs.google.com/spreadsheets/…)." };
  }
  const match = parsed.pathname.match(/^\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/);
  if (!match) return { error: "That Google link is not a spreadsheet. Open the RRD sheet and copy its address." };
  const gid = (parsed.hash.match(/gid=(\d+)/) || parsed.search.match(/[?&]gid=(\d+)/) || [])[1] || "";
  return { sheetId: match[1], sheetGid: gid, url };
}

module.exports = { parseSheetLink };
