// Audio handling with ffmpeg: how long a recording is, and cutting it into overlapping chunks
// for transcription. Audio is copied, not re-encoded, whenever Gemini can read the codec — that
// is fast even on a small server. An MP4's video is dropped, so only sound is sent on.
const { spawn } = require("child_process");
const { ffmpegPath } = require("./config");

function run(args, { timeoutMs = 20 * 60 * 1000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath(), args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (d) => { err = (err + d).slice(-20000); });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, stderr: err }); });
  });
}

// Duration in seconds and the first audio stream's codec, read from ffmpeg's own report.
async function probe(file) {
  const { stderr } = await run(["-hide_banner", "-i", file], { timeoutMs: 60000 });
  const d = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const a = stderr.match(/Stream #\S+.*?Audio:\s*([a-z0-9_]+)/i);
  return {
    durationSec: d ? Math.round(+d[1] * 3600 + +d[2] * 60 + +d[3]) : 0,
    audioCodec: a ? a[1].toLowerCase() : "",
  };
}

// The container each codec can be copied into, and the type Gemini knows it by.
const COPY = {
  aac: { ext: "aac", format: "adts", mime: "audio/aac" },
  mp3: { ext: "mp3", format: "mp3", mime: "audio/mp3" },
  opus: { ext: "ogg", format: "ogg", mime: "audio/ogg" },
  vorbis: { ext: "ogg", format: "ogg", mime: "audio/ogg" },
  flac: { ext: "flac", format: "flac", mime: "audio/flac" },
};
const REENCODE = { ext: "mp3", format: "mp3", mime: "audio/mp3", args: ["-ac", "1", "-ar", "16000", "-c:a", "libmp3lame", "-b:a", "32k"] };

const hms = (sec) => {
  const s = Math.max(0, Math.round(sec));
  return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((n) => String(n).padStart(2, "0")).join(":");
};

// Chunk windows: `minutes` long, each starting `overlapSec` before the previous one ends.
function windows(durationSec, minutes, overlapSec = 15) {
  const size = minutes * 60;
  const out = [];
  for (let start = 0; start < durationSec; start += size) {
    const from = Math.max(0, start - (start ? overlapSec : 0));
    out.push({ start: from, end: Math.min(durationSec, start + size) });
  }
  return out;
}

// Writes one chunk of `source` to `outBase` + extension. Returns { file, mime }.
async function cutChunk(source, audioCodec, { start, end }, outBase) {
  const copy = COPY[audioCodec];
  const plan = copy || REENCODE;
  const file = `${outBase}.${plan.ext}`;
  const args = ["-hide_banner", "-y", "-ss", String(start), "-t", String(end - start), "-i", source, "-vn", "-map", "0:a:0"];
  args.push(...(copy ? ["-c:a", "copy"] : REENCODE.args), "-f", plan.format, file);
  const { code, stderr } = await run(args);
  if (code !== 0) throw new Error(`ffmpeg could not cut the audio: ${stderr.split("\n").slice(-3).join(" ")}`);
  return { file, mime: plan.mime };
}

module.exports = { probe, windows, cutChunk, hms };
