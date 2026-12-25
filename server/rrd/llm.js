// The topic analysis model, with the credentials of the report's creator (rrd/keys.js credsFor):
// Gemini with their Gemini key, or an OpenAI-compatible chat API (DeepSeek by default) with their
// own key for it. Either way: one JSON object back.
const { request, ServiceError } = require("./http");
const gemini = require("./gemini");

const parse = (content, service) => {
  try {
    return JSON.parse(String(content || "").trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    throw new ServiceError(`${service} did not return valid JSON.`, { transient: true, detail: String(content || "").slice(0, 2000) });
  }
};

// `analysis` is credsFor(...).analysis: { provider, key, model, baseUrl? }.
async function chatJson(messages, analysis, { maxTokens = 4096 } = {}) {
  if (analysis.provider === "gemini") {
    const { text, usage } = await gemini.generateJson(messages, { key: analysis.key, model: analysis.model, maxTokens: Math.max(maxTokens, 16384) });
    return { json: parse(text, "Gemini"), raw: text, usage };
  }
  if (!analysis.key) throw new ServiceError("No analysis API key was given for this report.");
  const res = await request("The analysis AI", `${analysis.baseUrl}/chat/completions`, {
    method: "POST",
    timeoutMs: 10 * 60 * 1000,
    headers: { Authorization: `Bearer ${analysis.key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: analysis.model,
      messages,
      temperature: 0,
      max_tokens: maxTokens,
      response_format: { type: "json_object" },
    }),
  });
  const content = res.choices && res.choices[0] && res.choices[0].message && res.choices[0].message.content;
  return { json: parse(content, "The analysis AI"), raw: content, usage: res.usage || {} };
}

module.exports = { chatJson };
