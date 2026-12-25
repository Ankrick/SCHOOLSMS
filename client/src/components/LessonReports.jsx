// Lesson reports (RRD) — shared by the owner's console and the student admins' (operator)
// shell, the same arrangement as StudentsBatches.jsx.
//
// A staff member chooses a class recording and confirms it is the right batch, date and file;
// the server transcribes it (Gemini), finds the topics taught from the class's own RRD Google
// Sheet, and logs the class date against them in the sheet. A wrong one is undone. Each class's sheet is linked once, under RRD Sheets. Every staff member saves
// their own AI key under My API key; their reports run on it. A wrong recording can be swapped
// with Replace recording.
//
// Nothing secret reaches this page: prompts and the full topic list stay on the server; a
// report only ever carries its own topics, and adding a missed one is a search of up to 8.

import { useState, useEffect, useRef, useId } from "react";
import * as api from "../api";

const BRAND = {
  crimson: "#8B1A1A",
  gold: "#C9A961",
  cream: "#FAF6F0",
  charcoal: "#1A1A1A",
  white: "#FFFFFF",
  green: "#2D7A3A",
  greenLight: "#E8F5E9",
  orange: "#D4781A",
  orangeLight: "#FFF3E0",
  red: "#C62828",
  redLight: "#FFEBEE",
  blue: "#1565C0",
  blueLight: "#E3F2FD",
  grey: "#9E9E9E",
  greyLight: "#F5F5F5",
  border: "#E8E0D4",
};

const S = {
  pageTitle: { fontSize: 28, fontWeight: 700, color: BRAND.crimson, marginBottom: 4 },
  pageDesc: { fontSize: 14, color: BRAND.grey, marginBottom: 24 },
  card: { background: BRAND.white, borderRadius: 10, border: `1px solid ${BRAND.border}`, padding: 24, marginBottom: 20 },
  cardTitle: { fontSize: 16, fontWeight: 700, marginBottom: 4, color: BRAND.charcoal },
  label: { display: "block", fontSize: 12, fontWeight: 600, color: BRAND.grey, marginBottom: 6, textTransform: "uppercase", letterSpacing: "0.5px" },
  input: { width: "100%", padding: "8px 12px", borderRadius: 6, border: `1px solid ${BRAND.border}`, fontSize: 14, fontFamily: "inherit", background: BRAND.white, boxSizing: "border-box" },
  btn: (variant = "primary") => ({
    padding: "8px 14px", borderRadius: 6, border: "none", cursor: "pointer", fontSize: 13, fontWeight: 600,
    fontFamily: "inherit", display: "inline-flex", alignItems: "center", gap: 6, whiteSpace: "nowrap", textDecoration: "none",
    ...(variant === "primary" ? { background: BRAND.crimson, color: BRAND.white } : {}),
    ...(variant === "success" ? { background: BRAND.green, color: BRAND.white } : {}),
    ...(variant === "secondary" ? { background: BRAND.cream, color: BRAND.charcoal, border: `1px solid ${BRAND.border}` } : {}),
    ...(variant === "ghost" ? { background: "transparent", color: BRAND.red, padding: "8px 10px" } : {}),
  }),
  note: (tone) => ({
    padding: "10px 12px", borderRadius: 8, fontSize: 13, lineHeight: 1.45, marginTop: 10,
    ...(tone === "error" ? { background: BRAND.redLight, color: BRAND.red } : {}),
    ...(tone === "warn" ? { background: BRAND.orangeLight, color: BRAND.orange } : {}),
    ...(tone === "info" ? { background: BRAND.blueLight, color: BRAND.blue } : {}),
    ...(tone === "ok" ? { background: BRAND.greenLight, color: BRAND.green } : {}),
  }),
  overlay: { position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: 16 },
  panel: { background: BRAND.white, borderRadius: 12, padding: 28, maxWidth: 860, width: "100%", maxHeight: "90vh", overflow: "auto" },
};

const fmtDay = (d) =>
  d ? new Date(d.slice(0, 10) + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "";
const fmtMB = (n) => `${(n / 1024 / 1024).toFixed(n > 100 * 1024 * 1024 ? 0 : 1)} MB`;
const hms = (s) => [Math.floor(s / 3600), Math.floor((s % 3600) / 60), Math.floor(s % 60)].map((n) => String(n).padStart(2, "0")).join(":");
const addDays = (iso, n) => { const [y, m, d] = iso.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Where a report is, as the step list shows it. The uploader confirms the batch, date and
// recording first; the topics are then found and logged without a review, since admins are not
// expected to know the curriculum. A wrong one is undone.
const STEPS = ["Confirm", "Upload", "Transcribe", "Find topics", "Logged"];
const STEP_OF = {
  uploading: 1, uploaded: 2, failed_prepare: 2, transcribing: 2, failed_transcribe: 2,
  analyzing: 3, failed_analysis: 3, ready_for_review: 4, logging: 4, failed_logging: 4, logged: 5,
};
const WORKING = ["uploaded", "transcribing", "analyzing", "logging"];
const STATUS_BADGE = {
  uploading: ["Uploading", BRAND.blue, BRAND.blueLight],
  uploaded: ["Working", BRAND.blue, BRAND.blueLight],
  transcribing: ["Transcribing", BRAND.blue, BRAND.blueLight],
  analyzing: ["Finding topics", BRAND.blue, BRAND.blueLight],
  logging: ["Logging", BRAND.blue, BRAND.blueLight],
  ready_for_review: ["Waiting to log", BRAND.orange, BRAND.orangeLight],
  logged: ["Logged", BRAND.green, BRAND.greenLight],
};
function StatusBadge({ status }) {
  const [label, color, bg] = STATUS_BADGE[status] || ["Failed", BRAND.red, BRAND.redLight];
  return <span style={{ display: "inline-block", padding: "3px 10px", borderRadius: 20, fontSize: 11, fontWeight: 600, color, background: bg, whiteSpace: "nowrap" }}>{label}</span>;
}

const fmtWhen = (d) => (d ? new Date(d).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
const weekday = (iso) => new Date(iso + "T12:00:00").toLocaleDateString("en-GB", { weekday: "long" });
const fmtLongDay = (iso) => (iso ? `${weekday(iso)}, ${fmtDay(iso)}` : "");
const localIso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const minutes = (s) => `${Math.max(1, Math.round(s / 60))} min`;

// The page's animations, added once.
function RrdStyles() {
  return <style>{`@keyframes rrd-spin { to { transform: rotate(360deg); } } @keyframes rrd-fade { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }`}</style>;
}

// ─── UPLOADING ──────────────────────────────────────────────────────
// 3.75 MiB pieces: under the hosting's request-size limit, sent same-origin. The server says
// how much of each file it already has, so a dropped connection or a reload carries on from
// there. `files[i]` is recording part i; a part already complete, or with no file given (when
// carrying on), is skipped. onProgress gets the total bytes received so far. True once all are in.
const PIECE = 3932160;
async function uploadRecording(reportId, files, onProgress, stopped) {
  const fetchParts = async () => (await api.getRrdUploadOffset(reportId)).parts;
  let parts = await fetchParts();
  const total = () => parts.reduce((sum, p) => sum + p.received, 0);
  onProgress(total());
  for (let i = 0; i < parts.length; i++) {
    const file = files[i];
    if (!file) continue;
    let failures = 0;
    while (parts[i].received < parts[i].size) {
      if (stopped()) return false;
      try {
        const from = parts[i].received;
        const res = await api.putRrdUploadPiece(reportId, i, from, file.slice(from, Math.min(file.size, from + PIECE)));
        parts[i].received = res.received;
        failures = 0;
        onProgress(total());
      } catch (err) {
        if (++failures > 4) throw err;
        await sleep(2000 * failures);
        parts = await fetchParts();
      }
    }
  }
  return parts.every((p) => p.received >= p.size);
}

// A circular progress ring. With `pct` it fills to that point; without one it spins.
function Ring({ pct = null, size = 132, stroke = 10, children }) {
  const id = useId().replace(/:/g, "");
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const known = pct != null;
  const dash = known ? c * Math.min(1, Math.max(0, pct / 100)) : c * 0.3;
  return (
    <div style={{ position: "relative", width: size, height: size, flexShrink: 0 }}>
      <svg width={size} height={size} style={{ display: "block", transform: "rotate(-90deg)" }}>
        <defs>
          <linearGradient id={`g${id}`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={BRAND.crimson} />
            <stop offset="100%" stopColor={BRAND.gold} />
          </linearGradient>
        </defs>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={BRAND.greyLight} strokeWidth={stroke} />
        <g style={known ? undefined : { transformOrigin: "50% 50%", animation: "rrd-spin 1.1s linear infinite" }}>
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={`url(#g${id})`} strokeWidth={stroke} strokeLinecap="round"
            strokeDasharray={`${dash} ${c}`} style={{ transition: "stroke-dasharray 0.4s ease" }} />
        </g>
      </svg>
      <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", textAlign: "center", padding: stroke * 2 }}>
        {children}
      </div>
    </div>
  );
}

// Upload progress: percentage in the ring, then size and time left underneath.
function UploadProgress({ value, total, title = "Uploading" }) {
  const start = useRef({ t: Date.now(), v: value });
  const pct = total ? Math.min(100, Math.floor((value / total) * 100)) : 0;
  const elapsed = (Date.now() - start.current.t) / 1000;
  const speed = elapsed > 3 ? (value - start.current.v) / elapsed : 0;
  const left = speed > 0 ? (total - value) / speed : null;
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 12, padding: "8px 0", animation: "rrd-fade 0.2s ease" }}>
      <Ring pct={pct}>
        <div style={{ fontSize: 30, fontWeight: 700, color: BRAND.crimson, lineHeight: 1 }}>{pct}%</div>
        <div style={{ fontSize: 11, color: BRAND.grey, marginTop: 4 }}>{title}</div>
      </Ring>
      <div style={{ fontSize: 13, color: BRAND.charcoal }}>{fmtMB(value)} of {fmtMB(total)}{left != null && value < total ? ` · about ${minutes(left)} left` : ""}</div>
      <div style={{ fontSize: 12, color: BRAND.grey }}>Keep this page open until it reaches 100%.</div>
    </div>
  );
}

// Working on the server: a spinning ring and what is happening now.
function Working({ step }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 18, padding: 16, background: BRAND.cream, borderRadius: 12, marginTop: 12, flexWrap: "wrap" }}>
      <Ring size={64} stroke={7}><span style={{ fontSize: 18 }}>⏳</span></Ring>
      <div style={{ minWidth: 200, flex: 1 }}>
        <div style={{ fontWeight: 700 }}>{step || "Working"}…</div>
        <div style={{ fontSize: 12, color: BRAND.grey, marginTop: 2 }}>Often 10 to 30 minutes. You can close this window.</div>
      </div>
    </div>
  );
}

// ─── CHOOSING THE RECORDING ─────────────────────────────────────────
const ACCEPT = ".mp4,.m4a,.mp3,.wav,.webm,.ogg,.aac,.flac,audio/*,video/mp4";

function DropZone({ onFiles, disabled, title = "Drop the class recording here", hint = "M4A, MP4, MP3 or WAV · Zoom cut out? Drop every file together" }) {
  const [over, setOver] = useState(false);
  const input = useRef(null);
  const browse = () => { if (!disabled && input.current) input.current.click(); };
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={browse}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); browse(); } }}
      onDragOver={(e) => { e.preventDefault(); if (!disabled) setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); if (!disabled && e.dataTransfer.files.length) onFiles([...e.dataTransfer.files]); }}
      style={{
        border: `2px dashed ${over ? BRAND.crimson : BRAND.gold}`, background: over ? BRAND.cream : "#FFFDF9",
        borderRadius: 14, padding: "30px 20px", textAlign: "center", cursor: disabled ? "not-allowed" : "pointer",
        transition: "background 0.15s, border-color 0.15s, transform 0.15s", transform: over ? "scale(1.01)" : "none", opacity: disabled ? 0.6 : 1,
      }}
    >
      <input ref={input} type="file" multiple accept={ACCEPT} style={{ display: "none" }} onChange={(e) => { const list = [...e.target.files]; e.target.value = ""; if (list.length) onFiles(list); }} />
      <div style={{ width: 56, height: 56, margin: "0 auto 10px", borderRadius: 28, background: BRAND.crimson, color: BRAND.white, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 24, boxShadow: "0 4px 12px rgba(139,26,26,0.25)" }}>⬆</div>
      <div style={{ fontWeight: 700, fontSize: 15 }}>{title}</div>
      <div style={{ fontSize: 13, color: BRAND.grey, marginTop: 4 }}>or <span style={{ color: BRAND.crimson, fontWeight: 600, textDecoration: "underline" }}>browse your computer</span></div>
      <div style={{ fontSize: 11, color: BRAND.grey, marginTop: 10 }}>{hint}</div>
    </div>
  );
}

// Zoom names recordings "GMT20261207-144226_Recording…": the start time, in GMT.
function zoomDate(name) {
  const m = String(name).match(/GMT(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/);
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6])) : null;
}

const isVideo = (f) => (f.type || "").startsWith("video") || /\.(mp4|webm|mov)$/i.test(f.name || f.originalName || "");

// Adds files to the recording: no file twice, and in recording order when Zoom's names say it
// (otherwise in the order they were added).
function addParts(prev, incoming) {
  const key = (f) => `${f.name}|${f.size}`;
  const list = [...prev];
  for (const f of incoming) if (!list.some((x) => key(x) === key(f))) list.push(f);
  return list.every((f) => zoomDate(f.name)) ? list.sort((a, b) => zoomDate(a.name) - zoomDate(b.name)) : list;
}

// What the browser can tell about each chosen file without uploading it: a link to play it,
// how long it is, and when Zoom recorded it.
function useRecordings(files) {
  const [infos, setInfos] = useState([]);
  useEffect(() => {
    const players = [];
    const list = files.map((file) => {
      const url = URL.createObjectURL(file);
      const el = document.createElement(isVideo(file) ? "video" : "audio");
      el.preload = "metadata";
      el.onloadedmetadata = () => setInfos((prev) => prev.map((x) => (x.url === url ? { ...x, duration: Number.isFinite(el.duration) ? el.duration : null } : x)));
      el.src = url;
      players.push(el);
      return { url, duration: null, recordedAt: zoomDate(file.name) };
    });
    setInfos(list);
    return () => { players.forEach((el) => el.removeAttribute("src")); list.forEach((x) => URL.revokeObjectURL(x.url)); };
  }, [files]);
  return infos;
}

function FileCard({ label, name, size, duration, video, status, onRemove, disabled }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 14, padding: 14, border: `1px solid ${BRAND.border}`, borderRadius: 12, background: BRAND.white }}>
      <div style={{ width: 46, height: 46, borderRadius: 10, background: BRAND.cream, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 22, flexShrink: 0 }}>{video ? "🎬" : "🎧"}</div>
      <div style={{ minWidth: 0, flex: 1 }}>
        {label && <div style={{ fontSize: 11, fontWeight: 700, color: BRAND.crimson, textTransform: "uppercase", letterSpacing: "0.5px" }}>{label}</div>}
        <div style={{ fontWeight: 700, fontSize: 14, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={name}>{name}</div>
        <div style={{ fontSize: 12, color: BRAND.grey }}>{size ? fmtMB(size) : ""}{duration ? ` · ${hms(duration)} long` : ""}</div>
      </div>
      {status}
      {onRemove && <button style={S.btn("ghost")} onClick={onRemove} disabled={disabled} aria-label="Remove" title="Remove">✕</button>}
    </div>
  );
}

// Warnings the uploader should look at before confirming, each tied to the part it is about
// (date, batch or file) so it shows on that tile. Nothing here blocks the upload.
function recordingChecks({ batch, classDate, infos }) {
  const out = [];
  const days = [...new Set(infos.filter((x) => x.recordedAt).map((x) => localIso(x.recordedAt)))];
  const other = days.find((d) => d !== classDate);
  if (days.length) {
    out.push(other
      ? { area: "date", ok: false, text: `Zoom recorded ${infos.length > 1 ? "a part" : "it"} on ${fmtLongDay(other)}` }
      : { area: "date", ok: true, text: "Zoom recorded it on this day" });
  }
  if (batch && batch.days && classDate) {
    const day = weekday(classDate);
    out.push(batch.days.toLowerCase().includes(day.slice(0, 3).toLowerCase())
      ? { area: "batch", ok: true, text: `Meets on ${batch.days}` }
      : { area: "batch", ok: false, text: `Meets on ${batch.days}, not ${day}` });
  }
  if (infos.length && infos.every((x) => x.duration)) {
    const total = infos.reduce((sum, x) => sum + x.duration, 0);
    const parts = infos.length > 1 ? `${infos.length} files, ` : "";
    if (total < 45 * 60) out.push({ area: "file", ok: false, text: `${parts}only ${minutes(total)} in all. A class is usually 1.5 hours.${infos.length === 1 ? " If Zoom cut out, add the other files too." : ""}` });
    else if (total > 3 * 3600) out.push({ area: "file", ok: false, text: `${parts}${hms(total)} in all. Check it is one class only.` });
    else out.push({ area: "file", ok: true, text: `${parts}${hms(total)} in all` });
  }
  return out;
}

const Mark = ({ ok }) => (
  <span style={{ position: "absolute", top: 10, right: 10, width: 22, height: 22, borderRadius: 11, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 700,
    background: ok ? BRAND.green : BRAND.orange, color: BRAND.white }}>{ok ? "✓" : "!"}</span>
);
const CheckLines = ({ items }) => items.map((c, i) => (
  <div key={i} style={{ fontSize: 12, marginTop: 6, color: c.ok ? BRAND.green : BRAND.orange, fontWeight: c.ok ? 500 : 700 }}>{c.ok ? "✓" : "⚠️"} {c.text}</div>
));

// One card of the confirm screen. Its corner shows a tick, or "!" when something looks off.
function Tile({ icon, label, checks = [], children }) {
  const warn = checks.some((c) => !c.ok);
  return (
    <div style={{ position: "relative", padding: 16, borderRadius: 14, background: BRAND.white, border: `1.5px solid ${warn ? BRAND.orange : BRAND.border}`, boxShadow: "0 1px 4px rgba(0,0,0,0.04)", minWidth: 0 }}>
      {checks.length > 0 && <Mark ok={!warn} />}
      <div style={{ fontSize: 11, fontWeight: 700, color: BRAND.grey, textTransform: "uppercase", letterSpacing: "0.6px", marginBottom: 8 }}>{icon} {label}</div>
      {children}
      <CheckLines items={checks} />
    </div>
  );
}

// The class date as a calendar page.
function CalendarPage({ iso }) {
  const d = new Date(iso + "T12:00:00");
  return (
    <div style={{ width: 92, borderRadius: 12, overflow: "hidden", border: `1px solid ${BRAND.border}`, textAlign: "center", background: BRAND.white, flexShrink: 0 }}>
      <div style={{ background: BRAND.crimson, color: BRAND.white, fontSize: 11, fontWeight: 700, padding: "4px 0", textTransform: "uppercase", letterSpacing: "1px" }}>
        {d.toLocaleDateString("en-GB", { month: "short", year: "numeric" })}
      </div>
      <div style={{ fontSize: 38, fontWeight: 800, lineHeight: 1.15, color: BRAND.charcoal, paddingTop: 4 }}>{d.getDate()}</div>
      <div style={{ fontSize: 12, color: BRAND.grey, paddingBottom: 6 }}>{weekday(iso)}</div>
    </div>
  );
}

// What the uploader plays to check it is the right class: the video itself when they chose a
// video, otherwise a player for the audio.
function Preview({ files, infos }) {
  const [at, setAt] = useState(0);
  const i = Math.min(at, files.length - 1);
  const file = files[i];
  const info = infos[i];
  if (!file || !info || !info.url) return null;
  const video = isVideo(file);
  return (
    <div>
      {files.length > 1 && (
        <div style={{ display: "flex", gap: 6, marginBottom: 8, flexWrap: "wrap" }}>
          {files.map((f, n) => (
            <button key={n} type="button" onClick={() => setAt(n)}
              style={{ padding: "5px 12px", borderRadius: 14, fontSize: 12, fontWeight: 700, cursor: "pointer", fontFamily: "inherit",
                border: `1.5px solid ${n === i ? BRAND.crimson : BRAND.border}`, background: n === i ? BRAND.crimson : BRAND.white, color: n === i ? BRAND.white : BRAND.charcoal }}>
              <span style={{ display: "inline-block", maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", verticalAlign: "bottom" }}>{f.name}</span>{infos[n] && infos[n].duration ? ` · ${hms(infos[n].duration)}` : ""}
            </button>
          ))}
        </div>
      )}
    <div key={info.url} style={{ borderRadius: 14, overflow: "hidden", background: video ? "#000" : `linear-gradient(135deg, ${BRAND.crimson}, #5a0f0f)`, minHeight: 200, display: "flex", flexDirection: "column" }}>
      {video ? (
        <video controls preload="metadata" src={info.url} style={{ width: "100%", maxHeight: 340, display: "block", background: "#000" }} />
      ) : (
        <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 14, padding: 20, color: BRAND.white }}>
          <div style={{ display: "flex", alignItems: "flex-end", gap: 4, height: 44 }} aria-hidden>
            {[18, 32, 24, 40, 28, 16, 36, 22, 30, 14, 26, 38, 20].map((h, i) => (
              <span key={i} style={{ width: 5, height: h, borderRadius: 3, background: "rgba(255,255,255,0.75)" }} />
            ))}
          </div>
          <audio controls preload="metadata" src={info.url} style={{ width: "100%", maxWidth: 360 }} />
        </div>
      )}
      <div style={{ padding: "10px 14px", background: video ? "#111" : "rgba(0,0,0,0.2)", color: BRAND.white, fontSize: 12 }}>
        ▶ Play a few seconds: is this the right class?
      </div>
    </div>
    </div>
  );
}

// The confirm screen: is this the right batch, the right date and the right recording?
function RecordingCheck({ batch, classDate, teacherName, files, infos, checked, onCheck }) {
  const checks = recordingChecks({ batch, classDate, infos });
  const of = (area) => checks.filter((c) => c.area === area);
  const warnings = checks.filter((c) => !c.ok).length;
  return (
    <div style={{ animation: "rrd-fade 0.2s ease" }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: 16, alignItems: "start" }}>
        <div>
          <Preview files={files} infos={infos} />
          <CheckLines items={of("file").filter((c) => !c.ok)} />
        </div>

        <div style={{ display: "grid", gap: 12 }}>
          <Tile icon="📅" label="Class date" checks={of("date")}>
            <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
              <CalendarPage iso={classDate} />
              <div style={{ fontSize: 15, fontWeight: 700 }}>{fmtLongDay(classDate)}</div>
            </div>
          </Tile>
          <Tile icon="📚" label="Batch" checks={of("batch")}>
            <div style={{ fontSize: 20, fontWeight: 800, color: BRAND.crimson, lineHeight: 1.2 }}>{batch ? batch.name : ""}</div>
          </Tile>
          {teacherName && (
            <Tile icon="👩‍🏫" label="Teacher">
              <div style={{ fontSize: 16, fontWeight: 700 }}>{teacherName}</div>
            </Tile>
          )}
        </div>
      </div>

      {warnings > 0 && (
        <div style={{ ...S.note("warn"), marginTop: 16 }}>⚠️ {warnings === 1 ? "One thing looks" : `${warnings} things look`} off (marked “!”). Check before confirming.</div>
      )}

      <button
        type="button"
        onClick={() => onCheck(!checked)}
        style={{ width: "100%", marginTop: 16, display: "flex", alignItems: "center", gap: 14, padding: "16px 18px", borderRadius: 14, cursor: "pointer", textAlign: "left", fontFamily: "inherit", fontSize: 15,
          border: `2px solid ${checked ? BRAND.green : BRAND.border}`, background: checked ? BRAND.greenLight : BRAND.white, transition: "all 0.15s" }}
      >
        <span style={{ width: 28, height: 28, borderRadius: 8, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 800,
          border: `2px solid ${checked ? BRAND.green : BRAND.grey}`, background: checked ? BRAND.green : BRAND.white, color: BRAND.white }}>{checked ? "✓" : ""}</span>
        <span>Yes, this is the recording of <strong>{batch ? batch.name : ""}</strong> on <strong>{fmtLongDay(classDate)}</strong>.</span>
      </button>
    </div>
  );
}

// ─── MY API KEY ─────────────────────────────────────────────────────
// The key is write-only: the server only ever says whether it is set and its last 4 characters.
// Someone with no key yet is asked straight away, in a window that shows how to get one.

// A tiny browser window, drawn with CSS, for the how-to pictures.
function MiniScreen({ url, children }) {
  return (
    <div style={{ border: `1px solid ${BRAND.border}`, borderRadius: 8, overflow: "hidden", background: BRAND.white, boxShadow: "0 1px 3px rgba(0,0,0,0.06)" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 4, padding: "5px 7px", background: BRAND.greyLight, borderBottom: `1px solid ${BRAND.border}` }}>
        {["#E57373", "#FFB74D", "#81C784"].map((c) => <span key={c} style={{ width: 6, height: 6, borderRadius: 3, background: c }} />)}
        <span style={{ marginLeft: 6, flex: 1, fontSize: 9, color: BRAND.grey, background: BRAND.white, borderRadius: 4, padding: "1px 6px", overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" }}>{url}</span>
      </div>
      <div style={{ padding: 10, minHeight: 74, display: "flex", flexDirection: "column", justifyContent: "center", alignItems: "center", gap: 6, fontSize: 11 }}>{children}</div>
    </div>
  );
}
const FakeButton = ({ children, color = BRAND.blue }) => (
  <span style={{ position: "relative", display: "inline-block", padding: "4px 10px", borderRadius: 14, background: color, color: BRAND.white, fontWeight: 700, fontSize: 10 }}>
    {children}
    <span style={{ position: "absolute", right: -10, bottom: -12, fontSize: 16 }} aria-hidden>👆</span>
  </span>
);
const FakeKey = ({ text }) => (
  <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontFamily: "monospace", fontSize: 10, padding: "3px 6px", border: `1px dashed ${BRAND.grey}`, borderRadius: 4, background: BRAND.cream }}>
    {text} <span style={{ fontFamily: "inherit", fontSize: 11 }}>📋</span>
  </span>
);

// Numbered steps, left to right (wrapping on a phone), each with its picture.
function StepGuide({ steps }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12 }}>
      {steps.map((s, i) => (
        <div key={i} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ flexShrink: 0, width: 22, height: 22, borderRadius: 11, background: BRAND.crimson, color: BRAND.white, fontSize: 12, fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "center" }}>{i + 1}</span>
            <span style={{ fontSize: 13, fontWeight: 700 }}>{s.title}</span>
            {i < steps.length - 1 && <span style={{ marginLeft: "auto", color: BRAND.gold, fontWeight: 700 }} aria-hidden>→</span>}
          </div>
          {s.picture}
          <div style={{ fontSize: 12, color: BRAND.grey, lineHeight: 1.4 }}>{s.text}</div>
        </div>
      ))}
    </div>
  );
}

// How to get a Gemini key, as real screenshots of Google AI Studio (client/public/rrd-guide).
const GEMINI_STEPS = [
  {
    title: "Open Google AI Studio",
    text: <>Open <a href="https://aistudio.google.com" target="_blank" rel="noopener noreferrer">aistudio.google.com</a> and sign in with <strong>your own</strong> Google account. Click <strong>Dashboard</strong> in the left menu, or the key icon at the bottom.</>,
    img: `${import.meta.env.BASE_URL}rrd-guide/gemini-key-1.jpg`,
  },
  {
    title: "Create API key",
    text: <>On the API Keys page, click <strong>Create API key</strong> at the top right.</>,
    img: `${import.meta.env.BASE_URL}rrd-guide/gemini-key-2.jpg`,
  },
  {
    title: "Name it and choose a project",
    text: <>Give the key a name (e.g. “Titan reports”). First time? Open the project list and choose <strong>Create project</strong>.</>,
    img: `${import.meta.env.BASE_URL}rrd-guide/gemini-key-3.jpg`,
  },
  {
    title: "Create the key",
    text: <>With your project picked, click <strong>Create key</strong>.</>,
    img: `${import.meta.env.BASE_URL}rrd-guide/gemini-key-4.jpg`,
  },
  {
    title: "Copy your key",
    text: <>Click the copy icon next to your new key (or click the key to see it). Then paste it in the box below and press <strong>Save key</strong>.</>,
    img: `${import.meta.env.BASE_URL}rrd-guide/gemini-key-5.jpg`,
  },
];

// A guide of screenshots, one step at a time, with Back / Next and dots to jump.
function ScreenshotGuide({ steps }) {
  const [at, setAt] = useState(0);
  const step = steps[at];
  const last = at === steps.length - 1;
  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
        <span style={{ flexShrink: 0, width: 26, height: 26, borderRadius: 13, background: BRAND.crimson, color: BRAND.white, fontSize: 13, fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "center" }}>{at + 1}</span>
        <span style={{ fontSize: 15, fontWeight: 700 }}>{step.title}</span>
        <span style={{ marginLeft: "auto", fontSize: 12, color: BRAND.grey }}>Step {at + 1} of {steps.length}</span>
      </div>
      <a href={step.img} target="_blank" rel="noopener noreferrer" title="Open full size" style={{ display: "block", borderRadius: 10, overflow: "hidden", border: `1px solid ${BRAND.border}`, background: "#1b1b1b" }}>
        <img key={step.img} src={step.img} alt={step.title} style={{ display: "block", width: "100%", height: "auto", animation: "rrd-fade 0.2s ease" }} />
      </a>
      <div style={{ fontSize: 13, lineHeight: 1.5, marginTop: 10, minHeight: 40 }}>{step.text}</div>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginTop: 8 }}>
        <button style={{ ...S.btn("secondary"), visibility: at === 0 ? "hidden" : "visible" }} onClick={() => setAt(at - 1)}>← Back</button>
        <div style={{ display: "flex", gap: 6 }}>
          {steps.map((_, i) => (
            <button key={i} aria-label={`Step ${i + 1}`} onClick={() => setAt(i)}
              style={{ width: i === at ? 22 : 8, height: 8, borderRadius: 4, border: "none", padding: 0, cursor: "pointer", background: i === at ? BRAND.crimson : BRAND.border, transition: "width 0.2s" }} />
          ))}
        </div>
        <button style={{ ...S.btn(last ? "secondary" : "primary"), visibility: last ? "hidden" : "visible" }} onClick={() => setAt(at + 1)}>Next →</button>
      </div>
    </div>
  );
}

const ANALYSIS_STEPS = [
  {
    title: "Sign up",
    picture: <MiniScreen url="platform.deepseek.com"><span style={{ fontSize: 20 }}>🐋</span><span style={{ fontWeight: 700 }}>Sign up / Log in</span></MiniScreen>,
    text: <>Open <a href="https://platform.deepseek.com" target="_blank" rel="noopener noreferrer">platform.deepseek.com</a> and make an account.</>,
  },
  {
    title: "Top up",
    picture: <MiniScreen url="platform.deepseek.com/top_up"><span style={{ color: BRAND.grey }}>Balance $0.00</span><FakeButton color={BRAND.green}>Top up</FakeButton></MiniScreen>,
    text: "Add a small balance. A key only works once there is credit on the account.",
  },
  {
    title: "Create the key",
    picture: <MiniScreen url="platform.deepseek.com/api_keys"><span style={{ color: BRAND.grey }}>API keys</span><FakeButton>Create new API key</FakeButton></MiniScreen>,
    text: "Open “API keys”, create one and copy it. It starts with “sk-”.",
  },
];

function KeySetupWindow({ info, onSaved, onClose }) {
  const [gemini, setGemini] = useState("");
  const [analysis, setAnalysis] = useState("");
  const [showAnalysis, setShowAnalysis] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const first = !info.gemini.set;
  const canSave = !busy && (first ? gemini.trim() : gemini.trim() || analysis.trim());

  async function save() {
    setBusy(true);
    setError(null);
    try {
      onSaved(await api.saveRrdMyKey({ ...(gemini.trim() ? { geminiKey: gemini.trim() } : {}), ...(analysis.trim() ? { analysisKey: analysis.trim() } : {}) }));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={S.overlay} onClick={busy ? undefined : onClose}>
      <div style={{ ...S.panel, maxWidth: 920 }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
          <div>
            <div style={{ fontSize: 20, fontWeight: 700, color: BRAND.crimson }}>{first ? "👋 Add your API key to start" : "Change your API key"}</div>
            <div style={{ fontSize: 13, color: BRAND.grey, marginTop: 4, lineHeight: 1.45 }}>
              Your reports run on your <strong>own</strong> Gemini key. Takes about 2 minutes, once.
            </div>
          </div>
          <button style={S.btn("ghost")} onClick={onClose} disabled={busy} aria-label="Close">✕</button>
        </div>

        <div style={{ marginTop: 18, padding: 16, background: BRAND.cream, borderRadius: 10 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: BRAND.grey, textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: 12 }}>How to get a Gemini key</div>
          <ScreenshotGuide steps={GEMINI_STEPS} />
        </div>

        <div style={{ marginTop: 18 }}>
          <label style={S.label}>Gemini API key {first ? "*" : "(leave empty to keep …" + info.gemini.last4 + ")"}</label>
          <input style={S.input} type="password" autoComplete="off" autoFocus value={gemini} onChange={(e) => { setError(null); setGemini(e.target.value); }}
            onKeyDown={(e) => { if (e.key === "Enter" && canSave) save(); }} placeholder="AIza…" disabled={busy} />
          <div style={{ fontSize: 12, color: BRAND.grey, marginTop: 6 }}>🔒 Stored encrypted. Only the last 4 characters are ever shown.</div>
        </div>

        {info.analysisKeyOffered && (
          <div style={{ marginTop: 16 }}>
            <button style={{ ...S.btn("secondary"), fontWeight: 500 }} onClick={() => setShowAnalysis((v) => !v)}>
              {showAnalysis ? "▾" : "▸"} Optional: a DeepSeek key for finding topics {info.analysis.set ? `(saved …${info.analysis.last4})` : ""}
            </button>
            {showAnalysis && (
              <div style={{ marginTop: 12 }}>
                <div style={{ fontSize: 12, color: BRAND.grey, marginBottom: 12 }}>Optional. Without it, Gemini finds the topics.</div>
                <div style={{ padding: 16, background: BRAND.cream, borderRadius: 10, marginBottom: 12 }}><StepGuide steps={ANALYSIS_STEPS} /></div>
                <label style={S.label}>DeepSeek API key</label>
                <input style={S.input} type="password" autoComplete="off" value={analysis} onChange={(e) => { setError(null); setAnalysis(e.target.value); }}
                  placeholder={info.analysis.set ? `Saved …${info.analysis.last4}` : "sk-…"} disabled={busy} />
              </div>
            )}
          </div>
        )}

        {error && <div style={S.note("error")}>⚠️ {error}</div>}

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginTop: 20, flexWrap: "wrap" }}>
          <span />
          <div style={{ display: "flex", gap: 8 }}>
            <button style={S.btn("secondary")} onClick={onClose} disabled={busy}>{first ? "Later" : "Cancel"}</button>
            <button style={{ ...S.btn("primary"), opacity: canSave ? 1 : 0.5 }} onClick={save} disabled={!canSave}>{busy ? "Checking the key…" : "Save key"}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

// Asked once per browser session; "Later" closes it until the page is opened again.
const PROMPTED = "rrd-key-prompted";

function MyKey({ onChange }) {
  const [info, setInfo] = useState(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const loaded = (s) => { setInfo(s); onChange(s.gemini.set); };
  useEffect(() => {
    api.getRrdMyKey().then((s) => {
      loaded(s);
      if (!s.gemini.set && !sessionStorage.getItem(PROMPTED)) setOpen(true);
    }).catch((e) => setError(e.message));
  }, []);

  function close() {
    sessionStorage.setItem(PROMPTED, "1");
    setOpen(false);
  }

  async function remove() {
    if (!confirm("Remove your API keys? You will not be able to upload recordings until you add one again.")) return;
    setBusy(true);
    setError(null);
    try { loaded(await api.deleteRrdMyKey()); } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  if (!info) return error ? <div style={S.note("error")}>⚠️ {error}</div> : null;
  const set = info.gemini.set;

  return (
    <div style={{ ...S.card, ...(set ? {} : { borderColor: BRAND.orange, background: BRAND.orangeLight }) }} className="card">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div>
          <div style={S.cardTitle}>🔑 My API key</div>
          <div style={{ fontSize: 13, color: set ? BRAND.grey : BRAND.charcoal }}>
            {set ? (
              <>Gemini key ending <strong style={{ color: BRAND.charcoal }}>…{info.gemini.last4}</strong>
                {info.gemini.model && <> · {info.gemini.model}</>}
                {info.analysisKeyOffered && info.analysis.set && <> · DeepSeek key ending <strong style={{ color: BRAND.charcoal }}>…{info.analysis.last4}</strong></>}
</>
            ) : "Add your API key to upload recordings."}
          </div>
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          {set ? (
            <>
              <button style={S.btn("secondary")} onClick={() => setOpen(true)}>✏️ Change</button>
              <button style={S.btn("ghost")} disabled={busy} onClick={remove}>Remove</button>
            </>
          ) : (
            <button style={S.btn("primary")} onClick={() => setOpen(true)}>➕ Add my key</button>
          )}
        </div>
      </div>
      {error && <div style={S.note("error")}>⚠️ {error}</div>}
      {open && <KeySetupWindow info={info} onClose={close} onSaved={(s) => { loaded(s); setOpen(false); }} />}
    </div>
  );
}

// ─── GOOGLE SHEETS ACCESS (owner) ───────────────────────────────────
// The school-wide Google "robot" account that reads and writes the RRD sheets. The owner makes
// it once in Google Cloud and uploads its key file here; the file never comes back to the page.
// Student admins never see this.
const SHEETS_STEPS = [
  {
    title: "Make a project",
    picture: (
      <MiniScreen url="console.cloud.google.com">
        <span style={{ color: BRAND.grey }}>Select a project ▾</span>
        <FakeButton>New project</FakeButton>
      </MiniScreen>
    ),
    text: <>Open <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noopener noreferrer">Google Cloud</a> and make a project (e.g. “titan-rrd”). Skip any billing or free-trial offer.</>,
  },
  {
    title: "Turn on Sheets",
    picture: (
      <MiniScreen url="…/apis/library/sheets.googleapis.com">
        <span style={{ fontWeight: 700 }}>📗 Google Sheets API</span>
        <FakeButton>Enable</FakeButton>
      </MiniScreen>
    ),
    text: <>Open the <a href="https://console.cloud.google.com/apis/library/sheets.googleapis.com" target="_blank" rel="noopener noreferrer">Google Sheets API</a> page and press Enable.</>,
  },
  {
    title: "Make a service account",
    picture: (
      <MiniScreen url="…/iam-admin/serviceaccounts">
        <span style={{ fontSize: 18 }}>🤖</span>
        <FakeButton>+ Create service account</FakeButton>
      </MiniScreen>
    ),
    text: <>In <a href="https://console.cloud.google.com/iam-admin/serviceaccounts" target="_blank" rel="noopener noreferrer">Service accounts</a>, create one (e.g. “titan-rrd”). Skip the optional roles and press Done.</>,
  },
  {
    title: "Download its key",
    picture: (
      <MiniScreen url="…/serviceaccounts/details › Keys">
        <span style={{ color: BRAND.grey }}>Add key ▾ → Create new key</span>
        <span style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <span style={{ fontSize: 10 }}>◉ JSON</span>
          <FakeButton>Create</FakeButton>
        </span>
      </MiniScreen>
    ),
    text: "Open the account → Keys → Add key → Create new key → JSON → Create. A .json file downloads.",
  },
  {
    title: "Upload it here",
    picture: (
      <MiniScreen url="Titan SMS · Lesson Reports">
        <span style={{ fontSize: 20 }}>📄</span>
        <span style={{ fontFamily: "monospace", fontSize: 10 }}>titan-rrd-1a2b3c.json</span>
        <FakeButton color={BRAND.crimson}>Upload key file</FakeButton>
      </MiniScreen>
    ),
    text: "Upload the file below, then delete it from Downloads.",
  },
];

function SheetsAccessWindow({ setup, onSaved, onClose }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const input = useRef(null);

  async function upload(file) {
    if (input.current) input.current.value = "";
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      if (file.size > 32 * 1024) throw new Error("That file is too big to be a key file. Choose the .json file Google downloaded.");
      onSaved(await api.saveRrdServiceAccount(await file.text()));
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={S.overlay} onClick={busy ? undefined : onClose}>
      <div style={{ ...S.panel, maxWidth: 1000 }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
          <div>
            <div style={{ fontSize: 20, fontWeight: 700, color: BRAND.crimson }}>📗 Connect Google Sheets</div>
            <div style={{ fontSize: 13, color: BRAND.grey, marginTop: 4, lineHeight: 1.45 }}>
              A robot Google account that writes class dates into the RRD sheets. Set it up once (about 5 minutes). Free: no billing needed.
            </div>
          </div>
          <button style={S.btn("ghost")} onClick={onClose} disabled={busy} aria-label="Close">✕</button>
        </div>

        <div style={{ marginTop: 18, padding: 16, background: BRAND.cream, borderRadius: 10 }}>
          <StepGuide steps={SHEETS_STEPS} />
        </div>

        <div style={S.note("info")}>
          ℹ️ This is a <strong>.json file</strong>, not your Gmail address. Then share each RRD sheet with the robot's email as <strong>Editor</strong>.
        </div>

        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => { e.preventDefault(); upload(e.dataTransfer.files[0]); }}
          style={{ marginTop: 16, padding: 20, border: `2px dashed ${BRAND.gold}`, borderRadius: 10, textAlign: "center", background: BRAND.white }}
        >
          <input ref={input} type="file" accept=".json,application/json" style={{ display: "none" }} onChange={(e) => upload(e.target.files[0])} />
          <div style={{ fontSize: 13, color: BRAND.grey, marginBottom: 10 }}>Drop the .json key file here, or</div>
          <button style={S.btn("primary")} onClick={() => input.current && input.current.click()} disabled={busy}>
            {busy ? "Checking with Google…" : "📄 Choose the key file"}
          </button>
          {setup.serviceAccountSource === "app" && <div style={{ fontSize: 12, color: BRAND.grey, marginTop: 10 }}>Uploading a new file replaces the current one ({setup.serviceAccountEmail}).</div>}
        </div>

        {error && <div style={S.note("error")}>⚠️ {error}</div>}

        <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 20 }}>
          <button style={S.btn("secondary")} onClick={onClose} disabled={busy}>Close</button>
        </div>
      </div>
    </div>
  );
}

function SheetsAccess({ setup, onChange }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const connected = !!setup.serviceAccountEmail;

  async function remove() {
    if (!confirm("Disconnect Google Sheets? Reports cannot log dates until a key file is uploaded again.")) return;
    setBusy(true);
    setError(null);
    try { onChange(await api.deleteRrdServiceAccount()); } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  return (
    <div style={{ ...S.card, ...(connected ? {} : { borderColor: BRAND.orange, background: BRAND.orangeLight }) }} className="card">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div>
          <div style={S.cardTitle}>📗 Google Sheets access <span style={{ fontSize: 11, fontWeight: 400, color: BRAND.grey }}>· owner only</span></div>
          <div style={{ fontSize: 13, color: connected ? BRAND.grey : BRAND.charcoal }}>
            {connected
              ? <>Connected as <strong style={{ color: BRAND.charcoal }}>{setup.serviceAccountEmail}</strong>{setup.serviceAccountSource === "env" ? " (from the server's settings)" : ""}.</>
              : (setup.missing || []).join(" ")}
          </div>
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          <button style={S.btn(connected ? "secondary" : "primary")} onClick={() => setOpen(true)}>{connected ? "✏️ Change" : "🔗 Connect Google Sheets"}</button>
          {setup.serviceAccountSource === "app" && <button style={S.btn("ghost")} onClick={remove} disabled={busy}>Disconnect</button>}
        </div>
      </div>
      {error && <div style={S.note("error")}>⚠️ {error}</div>}
      {open && <SheetsAccessWindow setup={setup} onClose={() => setOpen(false)} onSaved={(s) => { onChange(s); setOpen(false); }} />}
    </div>
  );
}

// The chosen files, in order, each removable. Once several are chosen (a recording Zoom cut into
// pieces), one more can be added; a single file shows no add button.
function PartList({ files, infos, onChange, disabled }) {
  const input = useRef(null);
  const several = files.length > 1;
  return (
    <div style={{ display: "grid", gap: 8 }}>
      {files.map((f, i) => (
        <FileCard key={`${f.name}|${f.size}`} name={f.name} size={f.size} duration={infos[i] && infos[i].duration} video={isVideo(f)}
          onRemove={() => onChange(files.filter((_, n) => n !== i))} disabled={disabled} />
      ))}
      {several && (
        <button type="button" disabled={disabled} onClick={() => input.current && input.current.click()}
          style={{ padding: "10px 14px", borderRadius: 12, border: `1.5px dashed ${BRAND.gold}`, background: "#FFFDF9", cursor: "pointer", fontFamily: "inherit", fontSize: 13, color: BRAND.charcoal, textAlign: "left" }}>
          <strong style={{ color: BRAND.crimson }}>＋ Add another file</strong>
        </button>
      )}
      <input ref={input} type="file" multiple accept={ACCEPT} style={{ display: "none" }}
        onChange={(e) => { const list = [...e.target.files]; e.target.value = ""; if (list.length) onChange(addParts(files, list)); }} />
    </div>
  );
}

// ─── NEW REPORT ─────────────────────────────────────────────────────
// A pop-up: choose the recording and the class → confirm it is the right one → upload. The
// topics are then found and logged by the server.
const STAGES = [["details", "Recording"], ["confirm", "Confirm"], ["uploading", "Upload"]];

function NewReportWindow({ options, needsKey, ready, onCreated, onClose }) {
  const [stage, setStage] = useState("details"); // details | confirm | uploading
  const [form, setForm] = useState({ batchId: "", classDate: options.today, teacherName: "" });
  const [files, setFiles] = useState([]);
  const [checked, setChecked] = useState(false);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);
  const infos = useRecordings(files);
  const stop = useRef(false);
  // Stop uploading if the window goes away. Reset on mount: React mounts twice in development.
  useEffect(() => { stop.current = false; return () => { stop.current = true; }; }, []);

  const set = (k, v) => { setError(null); setChecked(false); setForm((p) => ({ ...p, [k]: v })); };
  const batch = options.batches.find((b) => b.id === form.batchId);
  const tooBig = files.find((f) => f.size > options.maxUploadMb * 1024 * 1024);
  const total = files.reduce((sum, f) => sum + f.size, 0);
  const canNext = ready && form.batchId && form.classDate && files.length > 0 && files.length <= 8 && !tooBig;
  const pick = (list) => { setError(null); setChecked(false); setFiles(list); };
  const uploading = stage === "uploading";
  const at = STAGES.findIndex(([k]) => k === stage);

  async function upload() {
    setStage("uploading");
    setError(null);
    let report = null;
    try {
      report = await api.createRrdReport({ ...form, files: files.map((f) => ({ fileName: f.name, size: f.size, mime: f.type })), confirmed: true });
      setProgress({ value: 0, total });
      const done = await uploadRecording(report.id, files, (value) => setProgress({ value, total }), () => stop.current);
      if (done) onCreated(report.id);
    } catch (err) {
      if (report) {
        onCreated(report.id, { error: `${err.message} Drop the same files in the report to carry on.` });
      } else {
        setError(err.message);
        setStage("confirm");
      }
    }
  }

  return (
    <div style={S.overlay} onClick={uploading ? undefined : onClose}>
      <div style={{ ...S.panel, maxWidth: 980, padding: 0 }} onClick={(e) => e.stopPropagation()}>
        <div style={{ padding: "20px 28px", borderBottom: `1px solid ${BRAND.border}`, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <div style={{ fontSize: 20, fontWeight: 700, color: BRAND.crimson }}>New lesson report</div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            {STAGES.map(([k, label], i) => (
              <div key={k} style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span style={{ width: 24, height: 24, borderRadius: 12, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 700,
                  background: i < at ? BRAND.green : i === at ? BRAND.crimson : BRAND.greyLight, color: i <= at ? BRAND.white : BRAND.grey }}>{i < at ? "✓" : i + 1}</span>
                <span style={{ fontSize: 13, fontWeight: i === at ? 700 : 500, color: i === at ? BRAND.charcoal : BRAND.grey }}>{label}</span>
                {i < STAGES.length - 1 && <span style={{ width: 18, height: 2, background: i < at ? BRAND.green : BRAND.border, margin: "0 2px" }} />}
              </div>
            ))}
            {!uploading && <button style={{ ...S.btn("ghost"), marginLeft: 8 }} onClick={onClose} aria-label="Close">✕</button>}
          </div>
        </div>

        <div style={{ padding: 28 }}>
          {stage === "details" && (
            <div style={{ animation: "rrd-fade 0.2s ease" }}>
              {files.length ? (
                <PartList files={files} infos={infos} onChange={pick} />
              ) : (
                <DropZone onFiles={(list) => pick(addParts([], list))} disabled={!ready} />
              )}
              <div style={{ display: "flex", gap: 10, alignItems: "flex-start", marginTop: 12, padding: "10px 14px", borderRadius: 10, background: BRAND.blueLight, color: BRAND.charcoal, fontSize: 13, lineHeight: 1.5 }}>
                <span style={{ fontSize: 16 }}>💡</span>
                <div lang="my">
                  <strong>Zoom လိုင်းပြတ်သွားလို့ ဒါမှမဟုတ် Recording ကို ပြန်စခဲ့လို့ ဖိုင်တွေ ခွဲနေရင်:</strong>
                  <ol style={{ margin: "6px 0 0 18px", padding: 0 }}>
                    <li>ဖိုင်အားလုံးကို <strong>တစ်ခါတည်း</strong> ရွေးပါ။ ဒါမှမဟုတ် ဖိုင်အားလုံးကို အပေါ်က အကွက်ထဲ တစ်ခါတည်း ဆွဲထည့်ပါ။</li>
                    <li>ဖိုင်တစ်ခုတည်း ရွေးမိသွားရင် ✕ နဲ့ ဖျက်ပြီး အားလုံးကို ပြန်ရွေးပါ။</li>
                    <li><strong>ဒီအတန်း၊ ဒီနေ့ရက်</strong> ရဲ့ ဖိုင်တွေကိုပဲ ထည့်ပါ။</li>
                  </ol>
                </div>
              </div>
              {tooBig && <div style={S.note("error")}>{tooBig.name} is over {options.maxUploadMb} MB. Upload the audio-only recording (M4A) instead.</div>}
              {files.length > 8 && <div style={S.note("error")}>Up to 8 files per class.</div>}

              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 16, marginTop: 20 }}>
                <div>
                  <label style={S.label}>Batch *</label>
                  <select style={S.input} value={form.batchId} onChange={(e) => set("batchId", e.target.value)}>
                    <option value="">Choose…</option>
                    {/* Only batches with an RRD sheet linked can be reported on. */}
                    {options.batches.filter((b) => b.linked).map((b) => (
                      <option key={b.id} value={b.id}>{b.name}{b.lastClassDate ? ` · last: ${fmtDay(b.lastClassDate)}` : " · nothing yet"}</option>
                    ))}
                  </select>
                  {batch && (
                    <div style={{ fontSize: 12, marginTop: 6, color: batch.lastClassDate ? BRAND.charcoal : BRAND.grey }}>
                      {batch.lastClassDate ? <>📌 Last recording uploaded: <strong>{fmtLongDay(batch.lastClassDate)}</strong></> : "No recording uploaded for this batch yet."}
                    </div>
                  )}
                  {!options.batches.some((b) => b.linked) && (
                    <div style={{ fontSize: 12, color: BRAND.orange, marginTop: 6 }}>No batch has an RRD sheet linked yet. Ask your manager to link one.</div>
                  )}
                </div>
                <div>
                  <label style={S.label}>Class date *</label>
                  <input style={S.input} type="date" value={form.classDate} max={options.today} onChange={(e) => set("classDate", e.target.value)} />
                </div>
                <div>
                  <label style={S.label}>Teacher</label>
                  <input style={S.input} list="rrd-teachers" value={form.teacherName} onChange={(e) => set("teacherName", e.target.value)} placeholder="Who taught" />
                  <datalist id="rrd-teachers">{options.teachers.map((t) => <option key={t} value={t} />)}</datalist>
                </div>
              </div>

              {error && <div style={S.note("error")}>⚠️ {error}</div>}
              <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 12, marginTop: 22, flexWrap: "wrap" }}>
                {needsKey && <span style={{ fontSize: 12, color: BRAND.orange }}>🔑 Add your API key first.</span>}
                <button style={S.btn("secondary")} onClick={onClose}>Cancel</button>
                <button style={{ ...S.btn("primary"), opacity: canNext ? 1 : 0.5 }} disabled={!canNext} onClick={() => { setError(null); setStage("confirm"); }}>Next: confirm →</button>
              </div>
            </div>
          )}

          {stage === "confirm" && (
            <div>
              <RecordingCheck batch={batch} classDate={form.classDate} teacherName={form.teacherName} files={files} infos={infos} checked={checked} onCheck={setChecked} />
              {error && <div style={S.note("error")}>⚠️ {error}</div>}
              <div style={{ display: "flex", justifyContent: "space-between", gap: 12, marginTop: 20 }}>
                <button style={S.btn("secondary")} onClick={() => setStage("details")}>← Back</button>
                <button style={{ ...S.btn("primary"), opacity: checked ? 1 : 0.5, padding: "10px 18px" }} disabled={!checked} onClick={upload}>✓ Confirm & upload</button>
              </div>
            </div>
          )}

          {uploading && (
            <div style={{ padding: "10px 0 6px" }}>
              <div style={{ textAlign: "center", fontSize: 15, fontWeight: 700, marginBottom: 4 }}>{batch ? batch.name : ""}</div>
              <div style={{ textAlign: "center", fontSize: 13, color: BRAND.grey, marginBottom: 10 }}>{fmtLongDay(form.classDate)} · {files.length > 1 ? `${files.length} files` : files[0].name}</div>
              {progress ? <UploadProgress value={progress.value} total={progress.total} /> : (
                <div style={{ display: "flex", justifyContent: "center", padding: 12 }}><Ring size={96} stroke={8}><span style={{ fontSize: 12, color: BRAND.grey }}>Starting</span></Ring></div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// The page's call to action; the flow itself is in the pop-up.
function NewReport({ options, ready, needsKey, onCreated, onOpen }) {
  const [open, setOpen] = useState(false);
  return (
    <div style={{ ...S.card, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, flexWrap: "wrap", background: `linear-gradient(120deg, ${BRAND.white} 60%, ${BRAND.cream})` }} className="card">
      <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
        <span style={{ width: 48, height: 48, borderRadius: 24, background: BRAND.crimson, color: BRAND.white, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 22, flexShrink: 0 }}>🎙️</span>
        <div>
          <div style={S.cardTitle}>Upload a class recording</div>
          <div style={{ fontSize: 13, color: BRAND.grey }}>{needsKey ? "Add your API key first." : "Drop it in, confirm it is the right class, done."}</div>
        </div>
      </div>
      <button style={{ ...S.btn("primary"), padding: "12px 20px", fontSize: 14, opacity: ready ? 1 : 0.5 }} disabled={!ready} onClick={() => { setOpen(true); if (onOpen) onOpen(); }}>＋ New report</button>
      {open && (
        <NewReportWindow
          options={options}
          ready={ready}
          needsKey={needsKey}
          onClose={() => setOpen(false)}
          onCreated={(id, extra) => { setOpen(false); onCreated(id, extra); }}
        />
      )}
    </div>
  );
}

// ─── MANAGERS (owner) ───────────────────────────────────────────────
// Which student admins manage lesson reports: they see everyone's reports for the weekly random
// review, and can undo a logged one.
function Managers() {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => { api.getRrdManagers().then(setData).catch((e) => setError(e.message)); }, []);
  if (!data) return error ? <div style={S.note("error")}>⚠️ {error}</div> : null;

  async function toggle(name) {
    const managers = data.managers.includes(name) ? data.managers.filter((m) => m !== name) : [...data.managers, name];
    setBusy(true);
    setError(null);
    try { setData(await api.saveRrdManagers(managers)); } catch (e) { setError(e.message); } finally { setBusy(false); }
  }

  return (
    <div style={S.card} className="card">
      <div style={S.cardTitle}>🛡️ Report managers <span style={{ fontSize: 11, fontWeight: 400, color: BRAND.grey }}>· owner only</span></div>
      <div style={{ fontSize: 13, color: BRAND.grey, marginBottom: 12 }}>See everyone's reports for the weekly review, and undo a wrong one.</div>
      {data.admins.length === 0 ? (
        <div style={{ fontSize: 13, color: BRAND.grey }}>No student admin logins yet.</div>
      ) : (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          {data.admins.map((name) => {
            const on = data.managers.includes(name);
            return (
              <button key={name} type="button" disabled={busy} onClick={() => toggle(name)}
                style={{ padding: "8px 14px", borderRadius: 18, fontSize: 13, cursor: "pointer", fontFamily: "inherit", fontWeight: 600,
                  border: `1.5px solid ${on ? BRAND.crimson : BRAND.border}`, background: on ? BRAND.crimson : BRAND.white, color: on ? BRAND.white : BRAND.charcoal }}>
                {on ? "🛡️ " : ""}{name}
              </button>
            );
          })}
        </div>
      )}
      {error && <div style={S.note("error")}>⚠️ {error}</div>}
    </div>
  );
}

// ─── ONE REPORT ─────────────────────────────────────────────────────
function Steps({ report }) {
  const at = STEP_OF[report.status] ?? 1;
  const failed = report.status.startsWith("failed_");
  const logged = report.status === "logged";
  return (
    <div style={{ display: "flex", alignItems: "center", margin: "16px 0", overflowX: "auto" }}>
      {STEPS.map((label, i) => {
        const done = i < at || logged;
        const now = i === at && !logged;
        const color = now && failed ? BRAND.red : done ? BRAND.green : now ? BRAND.crimson : BRAND.grey;
        return (
          <div key={label} style={{ display: "flex", alignItems: "center", flex: i < STEPS.length - 1 ? 1 : "none", minWidth: 0 }}>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4, minWidth: 64 }}>
              <span style={{ width: 26, height: 26, borderRadius: 13, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 700,
                background: done ? BRAND.green : now ? (failed ? BRAND.red : BRAND.crimson) : BRAND.greyLight, color: done || now ? BRAND.white : BRAND.grey }}>
                {done ? "✓" : now && failed ? "!" : i + 1}
              </span>
              <span style={{ fontSize: 11, color, fontWeight: now ? 700 : 500, whiteSpace: "nowrap" }}>{label}</span>
            </div>
            {i < STEPS.length - 1 && <div style={{ flex: 1, height: 2, background: done ? BRAND.green : BRAND.border, margin: "0 4px 16px", minWidth: 12 }} />}
          </div>
        );
      })}
    </div>
  );
}

// What was taught, for the owner only. Admins confirm the recording, not the curriculum.
function TopicsTaught({ report }) {
  const [open, setOpen] = useState(false);
  if (!report.topics || report.topics.length === 0) return null;
  return (
    <div style={{ marginTop: 16, border: `1px solid ${BRAND.border}`, borderRadius: 10 }}>
      <button style={{ ...S.btn("secondary"), width: "100%", justifyContent: "space-between", border: "none", borderRadius: 10 }} onClick={() => setOpen((v) => !v)}>
        <span>📚 Topics logged ({report.topics.length}) · owner only</span><span>{open ? "▾" : "▸"}</span>
      </button>
      {open && (
        <div style={{ padding: "4px 14px 12px" }}>
          {report.topics.map((t) => (
            <div key={t.topicId} style={{ padding: "8px 0", borderTop: `1px solid ${BRAND.border}` }}>
              <div style={{ fontSize: 11, color: BRAND.grey }}>{t.chapter}</div>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                <strong style={{ fontSize: 13 }}>{t.name}</strong><span style={{ fontSize: 12 }}>{t.status}</span>
              </div>
              {(t.evidence || []).slice(0, 1).map((e, i) => (
                <div key={i} style={{ fontSize: 12, color: BRAND.grey, marginTop: 2 }}>[{e.timestamp}] “{e.quote}”</div>
              ))}
            </div>
          ))}
          {(report.unlisted || []).length > 0 && (
            <div style={S.note("warn")}>
              Not in the topic list:
              <ul style={{ margin: "6px 0 0 18px", padding: 0 }}>{report.unlisted.map((u, i) => <li key={i}>[{u.timestamp}] {u.description}</li>)}</ul>
            </div>
          )}
          {(report.warnings || []).map((w, i) => <div key={i} style={S.note("warn")}>⚠️ {w}</div>)}
        </div>
      )}
    </div>
  );
}

// Undo a logged report: its date comes back out of the RRD sheet and it leaves the history.
async function undoReport(r) {
  const msg = `Undo the report for ${r.batchName} on ${fmtDay(r.classDate)}?\n\nThe date ${r.logged ? r.logged.date : ""} is taken back out of the RRD sheet and the report is removed from the history. Upload the right recording afterwards.`;
  if (!confirm(msg)) return false;
  await api.undoRrdReport(r.id);
  return true;
}

function ReportView({ id, owner, canManage, batches, onClose, onChanged }) {
  const [report, setReport] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [flag, setFlag] = useState("");
  const [upload, setUpload] = useState(null); // { value, total } while sending a file
  const [swapFiles, setSwapFiles] = useState([]); // a replacement recording, waiting to be confirmed
  const [swapChecked, setSwapChecked] = useState(false);
  const swapInfos = useRecordings(swapFiles);
  const stop = useRef(false);

  const load = () => api.getRrdReport(id).then((r) => { setReport(r); onChanged(r); }).catch((e) => setError(e.message));
  useEffect(() => { stop.current = false; load(); return () => { stop.current = true; }; }, [id]);
  // Live progress while the server works on it.
  useEffect(() => {
    if (!report || !WORKING.includes(report.status)) return undefined;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [report && report.status]);

  async function act(fn) {
    setBusy(true);
    setError(null);
    try {
      const r = await fn();
      if (r && r.id) { setReport(r); onChanged(r); }
      return r || true;
    } catch (err) {
      setError(err.message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  // `files[i]` is part i (missing entries are parts already uploaded).
  async function send(files, total) {
    setUpload({ value: 0, total });
    try {
      await uploadRecording(id, files, (value) => setUpload({ value, total }), () => stop.current);
      setUpload(null);
      load();
    } catch (err) {
      setUpload(null);
      setError(`${err.message} Drop the same files again to carry on.`);
      load();
    }
  }

  // Carrying on after a break: each dropped file is matched to its part by name and size.
  async function continueUpload(dropped) {
    const parts = report.parts && report.parts.length ? report.parts : [report.upload];
    const files = parts.map((p) => dropped.find((f) => f.size === p.size && (f.name === p.originalName || parts.length === 1)));
    const missing = parts.filter((p, i) => !files[i] && (p.received || 0) < p.size);
    if (files.every((f) => !f)) return setError(`Those are not the files of this report. Drop ${parts.map((p) => p.originalName).join(", ")}.`);
    setError(missing.length ? `Still needed: ${missing.map((p) => p.originalName).join(", ")}.` : null);
    send(files, report.upload.size);
  }

  async function replace() {
    const r = await act(() => api.replaceRrdRecording(id, { files: swapFiles.map((f) => ({ fileName: f.name, size: f.size, mime: f.type })), confirmed: true }));
    if (!r) return;
    const files = swapFiles;
    setSwapFiles([]);
    setSwapChecked(false);
    send(files, files.reduce((sum, f) => sum + f.size, 0));
  }

  async function download() {
    const blob = await act(() => api.downloadRrdTranscript(id));
    if (!blob || blob === true) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${report.batchName}_${report.classDate}_transcript.txt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  if (!report) {
    return (
      <div style={S.overlay} onClick={onClose}>
        <div style={{ ...S.panel, display: "flex", justifyContent: "center" }} onClick={(e) => e.stopPropagation()}>
          {error ? <div style={S.note("error")}>{error}</div> : <Ring size={64} stroke={7} />}
        </div>
      </div>
    );
  }
  const r = report;
  const logged = r.status === "logged";
  const batch = batches.find((b) => b.id === r.batchId);
  const locked = busy || !!upload;

  // Choosing a replacement: the same confirm screen as a new report.
  if (swapFiles.length) {
    return (
      <div style={S.overlay}>
        <div style={S.panel} onClick={(e) => e.stopPropagation()}>
          <div style={{ fontSize: 20, fontWeight: 700, color: BRAND.crimson }}>🔁 Replace the recording</div>
          <div style={{ fontSize: 13, color: BRAND.grey, margin: "4px 0 14px" }}>
            {logged ? `The date ${r.logged.date} comes back out of the RRD sheet, then the new recording is processed and logged.` : "The new recording is processed instead of the old one."}
          </div>
          <div style={{ marginBottom: 16 }}><PartList files={swapFiles} infos={swapInfos} onChange={(list) => { setSwapChecked(false); setSwapFiles(list); }} disabled={busy} /></div>
          <RecordingCheck batch={batch || { name: r.batchName }} classDate={r.classDate} teacherName={r.teacherName} files={swapFiles} infos={swapInfos} checked={swapChecked} onCheck={setSwapChecked} />
          {error && <div style={S.note("error")}>⚠️ {error}</div>}
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12, marginTop: 18 }}>
            <button style={S.btn("secondary")} onClick={() => { setSwapFiles([]); setSwapChecked(false); setError(null); }} disabled={busy}>Cancel</button>
            <button style={{ ...S.btn("primary"), opacity: swapChecked ? 1 : 0.5 }} disabled={!swapChecked || busy} onClick={replace}>{busy ? "Replacing…" : "✓ Confirm & upload"}</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div style={S.overlay} onClick={locked ? undefined : onClose}>
      <div style={S.panel} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
          <div>
            <div style={{ fontSize: 20, fontWeight: 700, color: BRAND.crimson }}>{r.batchName}</div>
            <div style={{ fontSize: 13, color: BRAND.grey }}>{fmtLongDay(r.classDate)}{r.teacherName ? ` · ${r.teacherName}` : ""}</div>
          </div>
          <button style={S.btn("ghost")} onClick={onClose} disabled={locked} aria-label="Close">✕</button>
        </div>
        <Steps report={r} />

        {upload && <UploadProgress value={upload.value} total={upload.total} />}
        {!upload && WORKING.includes(r.status) && <Working step={r.step} />}

        {!upload && r.status === "uploading" && (
          <div>
            <div style={{ ...S.note("warn"), marginBottom: 12 }}>The upload stopped at {fmtMB(r.upload.received || 0)} of {fmtMB(r.upload.size)}. Drop the same {r.parts && r.parts.length > 1 ? "files" : "file"} to carry on from there.</div>
            <DropZone onFiles={continueUpload} title="Drop the same recording to carry on" hint={(r.parts && r.parts.length ? r.parts : [r.upload]).map((p) => p.originalName).join(" · ")} />
          </div>
        )}

        {r.status.startsWith("failed_") && (
          <div>
            <div style={S.note("error")}>⚠️ {r.error}</div>
            {owner && r.errorDetail && <pre style={{ fontSize: 11, color: BRAND.grey, whiteSpace: "pre-wrap", marginTop: 8 }}>{r.errorDetail}</pre>}
            <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
              <button style={S.btn("primary")} onClick={() => act(() => api.retryRrdReport(id))} disabled={busy}>↻ Retry</button>
              {r.status === "failed_prepare" && <button style={S.btn("secondary")} onClick={() => act(() => api.restartRrdUpload(id))} disabled={busy}>Upload the file again</button>}
            </div>
          </div>
        )}

        {r.status === "ready_for_review" && (
          <div style={{ ...S.note("warn"), display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <span>Made before logging was automatic. Log it now if the recording is right.</span>
            <button style={S.btn("primary")} onClick={() => act(() => api.confirmRrdReport(id))} disabled={busy}>Log now</button>
          </div>
        )}

        {logged && r.logged && (
          <div style={{ display: "flex", alignItems: "center", gap: 14, padding: 16, background: BRAND.greenLight, borderRadius: 12, marginTop: 4 }}>
            <span style={{ width: 40, height: 40, borderRadius: 20, background: BRAND.green, color: BRAND.white, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 20, flexShrink: 0 }}>✓</span>
            <div>
              <div style={{ fontWeight: 700, color: BRAND.green }}>Logged {r.logged.date} in the RRD sheet</div>
              <div style={{ fontSize: 12, color: BRAND.grey }}>
                {fmtWhen(r.logged.at)}
                {r.logged.cells != null ? ` · ${r.logged.cells} topic${r.logged.cells === 1 ? "" : "s"}` : r.logged.writes ? ` · ${r.logged.writes.filter((w) => w.cell).length} topics` : ""}
              </div>
            </div>
          </div>
        )}

        {owner && <TopicsTaught report={r} />}

        <div style={{ marginTop: 18 }}>
          <div style={{ ...S.label, marginBottom: 8 }}>Recording</div>
          <div style={{ display: "grid", gap: 8 }}>
            {(r.parts && r.parts.length ? r.parts : [r.upload]).filter(Boolean).map((p, i, all) => (
              <FileCard key={i} name={p.originalName} size={p.size} duration={all.length === 1 ? r.durationSec : null} video={isVideo(p)}
                status={r.status === "uploading" ? <span style={{ fontSize: 12, color: (p.received || 0) >= p.size ? BRAND.green : BRAND.orange, fontWeight: 600 }}>{(p.received || 0) >= p.size ? "✓ uploaded" : `${fmtMB(p.received || 0)} of ${fmtMB(p.size)}`}</span> : null} />
            ))}
          </div>
          {r.parts && r.parts.length > 1 && r.durationSec ? <div style={{ fontSize: 12, color: BRAND.grey, marginTop: 6 }}>{r.parts.length} files · {hms(r.durationSec)} in all</div> : null}
          <div style={{ fontSize: 12, color: BRAND.grey, marginTop: 8 }}>
            Uploaded {fmtWhen(r.createdAt)} by {r.createdBy}
            {r.confirmed && r.confirmed.by ? ` · confirmed by ${r.confirmed.by}` : ""}
          </div>
          {(r.replacements || []).length > 0 && (
            <div style={{ marginTop: 8, maxHeight: 120, overflowY: "auto" }}>
              {r.replacements.slice().reverse().map((x, i) => (
                <div key={i} style={{ fontSize: 12, color: BRAND.grey, padding: "3px 0" }}>
                  🔁 {fmtWhen(x.at)}: {x.by} replaced {x.from || "the recording"}{x.clearedCells && x.clearedCells.length ? ` (cleared ${x.clearedCells.join(", ")})` : ""}
                </div>
              ))}
            </div>
          )}
          {r.transcriptChars > 0 && (
            <button style={{ ...S.btn("secondary"), marginTop: 10 }} onClick={download} disabled={busy}>⬇️ Transcript (TXT)</button>
          )}
        </div>

        <div style={{ marginTop: 16, display: "flex", gap: 8 }}>
          <input style={S.input} value={flag} onChange={(e) => setFlag(e.target.value)} placeholder="Something wrong? Leave a note for Tristan" />
          <button style={S.btn("secondary")} disabled={busy || !flag.trim()} onClick={async () => { if (await act(() => api.flagRrdReport(id, flag))) setFlag(""); }}>Send</button>
        </div>
        {(r.flags || []).map((f, i) => <div key={i} style={{ fontSize: 12, color: BRAND.grey, marginTop: 4 }}>🚩 {f.by}: {f.note}</div>)}

        {error && <div style={S.note("error")}>⚠️ {error}</div>}

        <div style={{ display: "flex", justifyContent: "space-between", marginTop: 20, gap: 8, flexWrap: "wrap" }}>
          {logged && !canManage ? (
            <span style={{ fontSize: 12, color: BRAND.grey, alignSelf: "center" }}>Wrong recording? Ask your manager to undo it.</span>
          ) : logged ? (
            <button style={S.btn("ghost")} disabled={locked} onClick={async () => {
              setError(null);
              try {
                setBusy(true);
                if (await undoReport(r)) { onChanged({ id, deleted: true }); onClose(); }
              } catch (e) { setError(e.message); } finally { setBusy(false); }
            }}>↶ Undo RRD log</button>
          ) : (
            <button style={S.btn("ghost")} disabled={locked} onClick={async () => {
              if (!confirm("Delete this report?")) return;
              if (await act(() => api.deleteRrdReport(id))) { onChanged({ id, deleted: true }); onClose(); }
            }}>🗑️ Delete</button>
          )}
          <div style={{ display: "flex", gap: 8 }}>
            {r.status !== "uploading" && (!logged || canManage) && (
              <label style={{ ...S.btn("secondary"), opacity: locked ? 0.5 : 1, pointerEvents: locked ? "none" : "auto" }} title="Uploaded the wrong recording? Swap it for the right one.">
                🔁 Replace recording
                <input type="file" multiple accept={ACCEPT} style={{ display: "none" }} onChange={(e) => { const list = [...e.target.files]; e.target.value = ""; if (list.length) { setError(null); setSwapFiles(addParts([], list)); } }} />
              </label>
            )}
            <button style={S.btn("secondary")} onClick={onClose} disabled={locked}>Close</button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── UPLOAD HISTORY ─────────────────────────────────────────────────
// Every upload ever made, newest first, in a scrolling list that loads older ones as it reaches
// the bottom. What is kept is the transcript, batch, date and who uploaded it; the recording
// itself is never stored. A logged one can be undone from here; it then leaves the list.
function UploadHistory({ reports, hasMore, loadingMore, onLoadMore, canManage, onOpen, onUndone }) {
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);

  async function transcript(e, r) {
    e.stopPropagation();
    setError(null);
    try {
      const blob = await api.downloadRrdTranscript(r.id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${r.batchName}_${r.classDate}_transcript.txt`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err) {
      setError(err.message);
    }
  }

  async function undo(e, r) {
    e.stopPropagation();
    setError(null);
    setBusy(r.id);
    try {
      if (await undoReport(r)) onUndone(r.id);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div style={S.card} className="card">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 12 }}>
        <div style={S.cardTitle}>Upload history</div>
        <div style={{ fontSize: 12, color: BRAND.grey }}>{reports ? `${reports.length}${hasMore ? "+" : ""} upload${reports.length === 1 ? "" : "s"}` : ""}</div>
      </div>
      {error && <div style={S.note("error")}>⚠️ {error}</div>}
      {!reports ? (
        <div style={{ display: "flex", justifyContent: "center", padding: 20 }}><Ring size={48} stroke={6} /></div>
      ) : reports.length === 0 ? (
        <div style={{ color: BRAND.grey, fontSize: 14, padding: "16px 0" }}>No recordings uploaded yet.</div>
      ) : (
        <div style={{ maxHeight: 520, overflowY: "auto", marginTop: 10, marginRight: -8, paddingRight: 8 }}
          onScroll={(e) => { const el = e.currentTarget; if (hasMore && !loadingMore && el.scrollTop + el.clientHeight > el.scrollHeight - 120) onLoadMore(); }}>
          {reports.map((r, i) => {
            const failed = r.status.startsWith("failed_");
            const icon = r.status === "logged" ? ["✓", BRAND.green, BRAND.greenLight] : failed ? ["!", BRAND.red, BRAND.redLight] : WORKING.includes(r.status) || r.status === "uploading" ? ["…", BRAND.blue, BRAND.blueLight] : ["•", BRAND.orange, BRAND.orangeLight];
            return (
              <div key={r.id} onClick={() => onOpen(r.id)}
                onMouseEnter={(e) => (e.currentTarget.style.background = BRAND.cream)} onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
                style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 8px", borderTop: i ? `1px solid ${BRAND.border}` : "none", cursor: "pointer", borderRadius: 8 }}>
                <span style={{ width: 34, height: 34, borderRadius: 17, background: icon[2], color: icon[1], display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 700, flexShrink: 0 }}>{icon[0]}</span>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <strong>{r.batchName}</strong>
                    <span style={{ fontSize: 13 }}>{fmtLongDay(r.classDate)}</span>
                  </div>
                  <div style={{ fontSize: 12, color: BRAND.grey, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    🎧 {r.upload ? r.upload.originalName : ""}{r.upload && r.upload.size ? ` · ${fmtMB(r.upload.size)}` : ""}
                  </div>
                  <div style={{ fontSize: 11, color: BRAND.grey }}>
                    {fmtWhen(r.createdAt)}{canManage ? ` · ${r.createdBy}` : ""}
                    {WORKING.includes(r.status) && r.step ? ` · ${r.step}` : ""}
                  </div>
                </div>
                <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 6, flexShrink: 0 }}>
                  <StatusBadge status={r.status} />
                  {r.transcriptChars > 0 && (
                    <button style={{ ...S.btn("secondary"), padding: "2px 8px", fontSize: 11 }} onClick={(e) => transcript(e, r)} title="Download the transcript">⬇ Transcript</button>
                  )}
                  {r.status === "logged" && canManage && (
                    <button style={{ ...S.btn("ghost"), padding: "2px 6px", fontSize: 12 }} disabled={busy === r.id} onClick={(e) => undo(e, r)} title="Wrong recording? Take the date back out of the RRD sheet.">
                      {busy === r.id ? "Undoing…" : "↶ Undo"}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
          {hasMore && (
            <div style={{ display: "flex", justifyContent: "center", padding: 12 }}>
              {loadingMore ? <Ring size={36} stroke={5} /> : <button style={S.btn("secondary")} onClick={onLoadMore}>Show older uploads</button>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ─── RRD SHEET LINKS ────────────────────────────────────────────────
function SheetRow({ row, first, onSaved }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(row.sheetUrl);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  async function save(url) {
    setSaving(true);
    setError(null);
    try {
      const saved = await api.saveRrdSheet(row.batchId, url);
      onSaved(saved);
      setValue(saved.sheetUrl);
      setEditing(false);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  function remove() {
    if (!confirm(`Remove the RRD sheet link for ${row.batchName}?`)) return;
    save("");
  }

  return (
    <div style={{ padding: "14px 0", borderTop: first ? "none" : `1px solid ${BRAND.border}` }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div style={{ minWidth: 0, flex: "1 1 240px" }}>
          <div style={{ fontWeight: 700, fontSize: 15 }}>{row.batchName}</div>
          {!editing && (
            row.sheetUrl ? (
              <div style={{ fontSize: 12, color: BRAND.grey, marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={row.sheetUrl}>
                ✓ Linked{row.updatedBy ? ` by ${row.updatedBy}` : ""}{row.updatedAt ? ` · ${fmtDay(row.updatedAt)}` : ""}
              </div>
            ) : (
              <div style={{ fontSize: 12, color: BRAND.red, marginTop: 2 }}>No RRD sheet linked yet</div>
            )
          )}
        </div>
        {!editing && (
          <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
            {row.sheetUrl && (
              <a style={S.btn("secondary")} href={row.sheetUrl} target="_blank" rel="noopener noreferrer">Open ↗</a>
            )}
            <button style={S.btn(row.sheetUrl ? "secondary" : "primary")} onClick={() => { setValue(row.sheetUrl); setEditing(true); }}>
              {row.sheetUrl ? "✏️ Edit" : "➕ Add link"}
            </button>
            {row.sheetUrl && <button style={S.btn("ghost")} onClick={remove} disabled={saving} title="Remove the link">🗑️</button>}
          </div>
        )}
      </div>

      {editing && (
        <div style={{ marginTop: 10 }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <input
              style={{ ...S.input, flex: "1 1 320px" }}
              value={value}
              onChange={(e) => { setError(null); setValue(e.target.value); }}
              onKeyDown={(e) => { if (e.key === "Enter") save(value); if (e.key === "Escape") setEditing(false); }}
              placeholder="https://docs.google.com/spreadsheets/d/…"
              autoFocus
              disabled={saving}
            />
            <button style={S.btn("primary")} onClick={() => save(value)} disabled={saving || !value.trim()}>{saving ? "Saving…" : "Save"}</button>
            <button style={S.btn("secondary")} onClick={() => { setEditing(false); setError(null); }} disabled={saving}>Cancel</button>
          </div>
          <div style={{ fontSize: 12, color: BRAND.grey, marginTop: 6 }}>
            Open the class's RRD sheet in Google Sheets and copy the address from the browser.
          </div>
        </div>
      )}
      {error && <div style={{ marginTop: 8, padding: "8px 12px", borderRadius: 6, background: BRAND.redLight, color: BRAND.red, fontSize: 13 }}>⚠️ {error}</div>}
    </div>
  );
}

// ─── THE PAGE ───────────────────────────────────────────────────────
const PAGE = 50; // uploads per page of history, as the server sends them
export function LessonReportsPage({ owner = false }) {
  const [setup, setSetup] = useState(null);
  const [options, setOptions] = useState(null);
  const [reports, setReports] = useState(null);
  const [rows, setRows] = useState(null);
  const [open, setOpen] = useState(null);
  const [error, setError] = useState(null);
  const [hasKey, setHasKey] = useState(null); // null until known
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  const loadOptions = () => api.getRrdOptions().then(setOptions).catch((e) => setError(e.message));
  useEffect(() => {
    api.getRrdSetup().then(setSetup).catch((e) => setError(e.message));
    loadOptions();
    api.getRrdReports().then((list) => { setReports(list); setHasMore(list.length === PAGE); }).catch((e) => setError(e.message));
  }, []);
  async function loadMore() {
    if (!reports || !reports.length || loadingMore) return;
    setLoadingMore(true);
    try {
      const older = await api.getRrdReports({ before: reports[reports.length - 1].createdAt });
      setReports((prev) => [...prev, ...older.filter((x) => !prev.some((p) => p.id === x.id))]);
      setHasMore(older.length === PAGE);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoadingMore(false);
    }
  }
  // The newest uploads keep up while any is still being worked on; older pages stay loaded.
  useEffect(() => {
    if (!reports || !reports.some((r) => WORKING.includes(r.status) || r.status === "uploading")) return undefined;
    const t = setInterval(() => api.getRrdReports().then((fresh) => setReports((prev) => {
      const byId = new Map(fresh.map((x) => [x.id, x]));
      const kept = (prev || []).map((x) => byId.get(x.id) || x);
      return [...fresh.filter((x) => !kept.some((k) => k.id === x.id)), ...kept];
    })).catch(() => {}), 10000);
    return () => clearInterval(t);
  }, [reports]);

  // Any new, undone or deleted report can move a batch's last class date.
  function changed(r) {
    loadOptions();
    setReports((prev) => {
      const list = prev || [];
      if (r.deleted) return list.filter((x) => x.id !== r.id);
      return list.some((x) => x.id === r.id) ? list.map((x) => (x.id === r.id ? r : x)) : [r, ...list];
    });
  }
  async function created(id, { error: problem } = {}) {
    const r = await api.getRrdReport(id).catch(() => null);
    if (r) changed(r);
    if (problem) setError(problem);
    setOpen(id);
  }
  const canManage = owner || !!(setup && setup.manager);
  // Sheet links are for managers and the owner only.
  useEffect(() => {
    if (canManage) api.getRrdSheets().then(setRows).catch((e) => setError(e.message));
  }, [canManage]);

  const linked = rows ? rows.filter((r) => r.sheetUrl).length : 0;

  return (
    <div>
      <div style={S.pageTitle} className="page-title">Lesson Reports</div>
      <RrdStyles />
      <div style={S.pageDesc}>Upload a class recording, confirm it is the right one, and the lesson is logged in the RRD sheet. Recordings are not kept; only the transcript is.</div>

      {error && <div style={S.note("error")}>⚠️ {error}</div>}
      {setup && !setup.ready && !owner && (
        <div style={{ ...S.note("warn"), marginBottom: 20 }}>
          <strong>Lesson reports are not switched on yet.</strong> You can add your API key in the meantime.
        </div>
      )}

      {setup && owner && <SheetsAccess setup={setup} onChange={(s) => setSetup((p) => ({ ...p, ...s }))} />}
      {setup && owner && <Managers />}
      {setup && <MyKey onChange={setHasKey} />}
      {options && <NewReport options={options} ready={!!(setup && setup.ready) && hasKey === true} needsKey={!!(setup && setup.ready) && hasKey === false} onCreated={created} onOpen={loadOptions} />}

      <UploadHistory reports={reports} hasMore={hasMore} loadingMore={loadingMore} onLoadMore={loadMore} canManage={canManage} onOpen={setOpen} onUndone={(id) => changed({ id, deleted: true })} />

      {canManage && <div style={S.card} className="card">
        <div style={S.cardTitle}>RRD Sheets <span style={{ fontSize: 11, fontWeight: 400, color: BRAND.grey }}>· managers and owner</span></div>
        <div style={{ fontSize: 13, color: BRAND.grey, marginBottom: 8 }}>
          One Google Sheet per class.{rows ? ` ${linked} of ${rows.length} classes linked.` : ""}
          {setup && setup.serviceAccountEmail && (
            <> Share each sheet with <strong style={{ color: BRAND.charcoal }}>{setup.serviceAccountEmail}</strong> as Editor so dates can be logged.</>
          )}
        </div>
        {!rows ? (
          <div style={{ color: BRAND.grey, fontSize: 14 }}>Loading…</div>
        ) : rows.length === 0 ? (
          <div style={{ color: BRAND.grey, fontSize: 14 }}>No classes yet. Add batches under Students first.</div>
        ) : (
          rows.map((row, i) => (
            <SheetRow
              key={row.batchId}
              row={row}
              first={i === 0}
              onSaved={(saved) => { setRows((prev) => prev.map((r) => (r.batchId === saved.batchId ? saved : r))); loadOptions(); }}
            />
          ))
        )}
      </div>}

      {open && <ReportView id={open} owner={owner} canManage={canManage} batches={options ? options.batches : []} onClose={() => setOpen(null)} onChanged={changed} />}
    </div>
  );
}
