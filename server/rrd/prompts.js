// Prompts for transcription and topic analysis. TITAN's own (RrdPromptConfig, loaded from a
// private file) are used when present; otherwise these generic ones. The output format the
// server parses is always appended, so either set works with the validator.
const RrdPromptConfig = require("../models/RrdPromptConfig");

const DEFAULTS = {
  version: 0,
  transcribePrompt: `Transcribe this classroom audio recording verbatim and in full. It is one part of a longer class; this part starts at {{chunkStart}} into the class.
- Write Burmese in Burmese script. Write every English word, technical term, number and code in English (Latin) spelling — never transliterate English into Burmese script.
- Start a new paragraph about every 30 seconds, or when the speaker or idea changes, beginning with a timestamp [HH:MM:SS] counted from the start of the class (add {{chunkStart}} to the position in this audio).
- Do not summarise, translate, correct or skip anything. Mark unclear speech as [inaudible].
- When the audio ends, write a final line: [END OF AUDIO HH:MM:SS].`,
  continuePrompt: `Your transcript of this audio stopped at {{lastTimestamp}}, before the end. Continue it from {{lastTimestamp}} in exactly the same format until the end of the audio, then write [END OF AUDIO HH:MM:SS]. Do not repeat what you already wrote. This part starts at {{chunkStart}} into the class.`,
  reportSystemPrompt: `You record which syllabus topics were taught in a class at TITAN Learning Center, from the class's transcript. Choose topics only from the given topic list, using their topicId and their exact name. Include a topic only if the transcript shows it being taught or worked on in this class — not just mentioned in passing — and back each one with short verbatim quotes from the transcript.`,
  reportUserTemplate: `Class date: {{classDate}}
Class: {{batchDisplayName}}
Subject: {{subjectDisplayName}}
Teacher: {{teacherDisplayName}}

Topic list (choose only from these):
{{topicListJson}}

Dates each topic was taught before, from the class's RRD sheet:
{{priorHistoryJson}}

Transcript:
{{transcriptText}}`,
  repairTemplate: `Your previous answer had these problems:
{{validationErrors}}
Return the corrected JSON object only.`,
  statusDefinitions: `- Introduction: the topic is introduced for the first time.
- Teaching: the topic is taught or practised as new material in this class.
- Revising: going back over a topic taught in an earlier class.`,
};

// Always appended: the shape the server reads. Not secret.
const OUTPUT_FORMAT = `
Status, exactly one per topic:
{{statusDefinitions}}

Answer with one JSON object, and nothing else, in this shape:
{"classDate":"YYYY-MM-DD","topics":[{"topicId":"r14","topicName":"exact name from the list","status":"Introduction|Teaching|Revising","evidence":[{"timestamp":"HH:MM:SS","quote":"verbatim words from the transcript"}],"confidence":0.0}],"coverage":[{"lead":"short phrase","detail":"one sentence","topicId":"optional"}],"unlistedContent":[{"description":"taught but not in the list","timestamp":"HH:MM:SS"}],"transcriptEndsAt":"HH:MM:SS","notes":""}
Give 1 to 3 evidence quotes per topic, copied exactly from the transcript.`;

const fill = (template, values) => String(template || "").replace(/\{\{(\w+)\}\}/g, (m, k) => (values[k] !== undefined ? String(values[k]) : m));

async function activePrompts() {
  const own = await RrdPromptConfig.findOne({ active: true }).sort({ version: -1 }).lean();
  if (!own) return DEFAULTS;
  // A blank field in TITAN's config falls back to the generic one.
  return Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, own[k] || DEFAULTS[k]]).concat([["version", own.version]]));
}

module.exports = { activePrompts, fill, OUTPUT_FORMAT, DEFAULTS };
