# Lesson reports (RRD): setup

The Lesson Reports tab works once the owner has connected Google Sheets (step 3). Until then
the owner sees a card to do it; student admins only see that reports are not switched on yet.

## 1. Each staff member's own API key

There is no shared AI key on the server. Everyone who uploads recordings (the owner and each
student admin) saves their own key under **Lesson Reports → My API key**, and every report runs
on — and is billed to — the key of whoever uploaded it, including retries and replaced
recordings. Without a key the upload button stays off.

1. Each person goes to https://aistudio.google.com/apikey, signed in to their own Google
   account, and creates an API key.
2. They paste it under My API key. It is checked with Gemini before it is saved, stored
   encrypted, and never shown again — only its last 4 characters.

Keys are encrypted with `RRD_KEY_SECRET` (any long random string), or `JWT_SECRET` when that is
not set. Changing that secret makes the saved keys unreadable; everyone then enters theirs again.

Model: nothing to set. Google retires Gemini models, and new keys lose old ones, so when a key
is saved the app asks Google which models it can use and picks the newest stable Gemini Flash
(full Flash before Flash-Lite), checks it answers, and stores that choice with the key. If Google
later retires it, the report says so and Retry picks a newer one. Set `GEMINI_MODEL` on the
server only to pin one model for everyone.

## 2. Topic analysis: Gemini or DeepSeek

**Gemini (the simplest):** set `RRD_ANALYSIS_PROVIDER=gemini` on Render. Topics are found with
each person's Gemini key; nobody needs a second key. `RRD_ANALYSIS_MODEL` picks a different
Gemini model for this (it defaults to `GEMINI_MODEL`).

**DeepSeek (when `RRD_ANALYSIS_PROVIDER` is not set):** My API key also offers an optional
analysis key. A person who adds a DeepSeek key (https://platform.deepseek.com) has topics found
with DeepSeek; anyone without one has them found with Gemini on their Gemini key. For OpenAI
instead: `RRD_ANALYSIS_BASE_URL=https://api.openai.com/v1` and `RRD_ANALYSIS_MODEL=gpt-4o-mini`
(or another current model) on Render, and each person adds an OpenAI key.

DeepSeek processes data on servers in China. Transcripts contain what was said in class.

`GEMINI_API_KEY` and `RRD_ANALYSIS_API_KEY` in env are no longer used by reports; only
`scripts/check-rrd-keys.js` reads them, to test a key by hand.

## 3. Google Sheets access (owner, once; free)

Student admins never see or set this. The owner sets it in the app: Lesson Reports → **Google
Sheets access → Connect Google Sheets**, which shows the steps below as pictures and takes the
downloaded key file (checked with Google, stored encrypted, never shown again).

It is free: Google charges nothing for the Sheets API and no billing account is needed. It is
limited only by request quotas (about 300 reads and 300 writes a minute per project), far above
what lesson reports use.

1. https://console.cloud.google.com, signed in with any Google account. Create a project
   (e.g. "titan-rrd"). If it offers a free trial or billing, skip it.
2. APIs & Services → Library → **Google Sheets API** → Enable.
3. IAM & Admin → Service Accounts → Create service account (e.g. `titan-rrd`). Skip the roles.
4. Open it → Keys → Add key → Create new key → JSON. A `.json` file downloads. Keep it private.
5. Upload that file in the Connect Google Sheets window, then delete the downloaded copy.
6. Share every class's RRD sheet with the service account's email (shown in the app, and as
   `client_email` in the file) as **Editor**.

**Server fallback (developer):** instead of step 5, set `GOOGLE_SERVICE_ACCOUNT_JSON_B64` on
Render and in `server/.env` to the key file as one line of base64
(`base64 -i ~/Downloads/<the-file>.json | tr -d '\n' | pbcopy`). It is used only when no key
was uploaded in the app. It is the key file's contents, not a Gmail address. Check it with
`node scripts/check-rrd-keys.js "<an RRD sheet link>"` from `server/`.

## 4. Your own prompts (optional, recommended)

Without them the app uses generic prompts. To load TITAN's private prompts into the database
(they never go into git), from `server/` with `MONGO_URI` pointing at the production database:

    node scripts/seed-rrd-prompts.js ../docs/rrd-assets/RRD_PROMPTS_PRIVATE.md

Each run becomes a new active version. The server always adds the output format it needs.

## How the RRD sheet is read and written

- Topics are read from column A of the tab the link points to (the `gid` in the link, or the
  first tab). A row like `Chapter 1 (Data representation)` starts a chapter; every other
  non-empty row is a topic.
- On **Confirm & log**, the class date (e.g. `26.9.2026`, written as text) goes into the first
  empty cell from column B to the right of each confirmed topic. A date already in that row is
  not written again. The review screen shows exactly which cells before anything is written.

## Render notes

- Recordings are uploaded in 3.75 MB pieces through the Vercel rewrite, stored briefly on the
  server's disk, cut into 20-minute audio parts with ffmpeg and sent to Gemini; the local copy
  is deleted once Gemini has it. Uploading Zoom's audio-only M4A is much faster than the MP4.
- The worker runs inside the API server. A restart resumes from the last finished step; if the
  restart happens before the audio reached Gemini, the report asks for the file again.
- `ffmpeg-static` downloads its binary during `npm install`. If install scripts are blocked
  on the build, the server falls back to an `ffmpeg` on the PATH; without either, reports fail
  at "Prepare audio" with an ffmpeg error.

## How a report runs

1. The staff member presses **New report**, drops the recording, picks the batch, date and teacher,
   then **confirms** on a check screen: the video (or a player for audio) to watch a few seconds,
   a calendar card for the date, the batch, and the file,
   and warnings when Zoom's recording date in the file name is not the class date, the date is
   not one of the batch's class days, or the recording is unusually short or long.
2. It uploads, is transcribed, the topics are found, and the date is **logged in the RRD sheet
   automatically**. Admins never see or check topics; the owner can see them in the report.
3. Upload history keeps every upload, with no time limit (older ones load as you scroll): batch,
   class date, who uploaded it, and the transcript to download. Each person sees their own; the
   owner and managers see everyone's. Any past class date can be chosen.

**Recordings are not kept.** A recording is on the server only between upload and being sent for
transcription, then deleted; Gemini's copy of the audio is deleted as soon as it is transcribed.
Files left behind by an abandoned or failed upload are removed after two days. What stays is the
transcript and the report's details.

**Managers:** the owner picks which student-admin logins manage lesson reports (Lesson Reports →
Report managers). Managers see everyone's reports for the weekly random review and can undo or
replace a logged report, and they link each batch's RRD sheet (RRD Sheets). They do not see
topics; only the owner does. Other admins only pick from batches that already have a sheet.

**A class recorded in several files** (Zoom cut out, the recording was restarted): drop all the
files together. Their order does not matter: the transcript is only used to find what was taught.
They are uploaded as one report, transcribed together, and logged once. Up to 8 files.

## Fixing a wrong recording

- **Undo** (in the history or the report): the date the report wrote is taken back out of the RRD
  sheet (each cell only if it still holds that date) and the report leaves the history. The
  class and date are then free to upload the right recording. Only a manager or the owner can undo.
- **Replace recording**: the same, but keeps the report and processes a new file after the same
  confirm screen. Before logging, the uploader can do it; once logged, a manager or the owner.
- A report not logged yet is simply deleted.
- If the sheet cannot be reached, nothing changes.
