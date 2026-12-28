// Обращение к Google Gemini напрямую из браузера, для версии на GitHub Pages.
// Бесплатный ключ: aistudio.google.com. Названия моделей берутся из списка, который доступен ключу.
const API = "https://generativelanguage.googleapis.com/v1beta/";
let models = null, modelsKey = "";

async function call(apiKey, path, body, signal) {
  let res;
  try {
    res = await fetch(API + path, { method: body ? "POST" : "GET", signal, headers: { "x-goog-api-key": apiKey, ...(body && { "content-type": "application/json" }) }, body: body && JSON.stringify(body) });
  } catch (e) { throw { code: e.name === "AbortError" ? "cancelled" : "offline" }; }
  if (res.ok) return res;
  const text = await res.text().catch(() => "");
  if (/location is not supported/i.test(text)) throw { code: "region" };
  if (res.status === 401 || /API_KEY_INVALID|API key not valid|API key expired/i.test(text)) throw { code: "bad_key" };
  if (res.status === 403) throw { code: "forbidden" };
  if (res.status === 429) throw { code: /PerDay/i.test(text) ? "day_limit" : "rate_limited" };
  if (res.status === 404) throw { code: "no_model" };
  console.error("Gemini", res.status, text.slice(0, 500));
  throw { code: res.status >= 500 ? "overloaded" : "upstream_error" };
}

// lite: быстрая модель с большим дневным лимитом, flash: сильнее, но лимит меньше
async function pickModels(apiKey, signal) {
  if (models && modelsKey === apiKey) return models;
  const names = [];
  let page = "";
  do {
    const j = await (await call(apiKey, "models?pageSize=1000" + (page && "&pageToken=" + encodeURIComponent(page)), null, signal)).json();
    for (const m of j.models || []) if ((m.supportedGenerationMethods || []).includes("generateContent")) names.push(m.name.replace("models/", ""));
    page = j.nextPageToken || "";
  } while (page);
  const find = kind => {
    if (names.includes(`gemini-${kind}-latest`)) return `gemini-${kind}-latest`;
    const re = new RegExp(`^gemini-([\\d.]+)-${kind}$`);
    return names.filter(n => re.test(n)).sort((a, b) => parseFloat(b.match(re)[1]) - parseFloat(a.match(re)[1]))[0];
  };
  const found = { lite: find("flash-lite"), flash: find("flash") };
  if (!found.lite && !found.flash) throw { code: "no_model" };
  modelsKey = apiKey;
  return models = found;
}

function parseJson(text) {
  const from = text.search(/[{[]/), to = Math.max(text.lastIndexOf("}"), text.lastIndexOf("]"));
  try { return JSON.parse(text.slice(from, to + 1)); } catch { throw { code: "invalid_json" }; }
}

async function generate(apiKey, model, body, opts) {
  const res = await call(apiKey, `models/${model}:streamGenerateContent?alt=sse`, body, opts.signal);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "", text = "", finish = "";
  const line = l => {
    if (!l.startsWith("data:")) return;
    let j; try { j = JSON.parse(l.slice(5)); } catch { return; }
    if (j.error) throw { code: "overloaded" };
    if (j.promptFeedback && j.promptFeedback.blockReason) throw { code: "refused" };
    const c = (j.candidates || [])[0]; if (!c) return;
    const add = ((c.content && c.content.parts) || []).filter(p => p.text && !p.thought).map(p => p.text).join("");
    if (c.finishReason) finish = c.finishReason;
    if (add) { text += add; if (opts.onText) opts.onText({ text }); }
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buf += value || "";
      const lines = buf.split(/\r?\n/); buf = lines.pop();
      lines.forEach(line);
      if (done) { line(buf); break; }
    }
  } catch (e) { throw e.code && !(e instanceof Error) ? e : { code: opts.signal && opts.signal.aborted ? "cancelled" : "offline" }; }
  if (/SAFETY|PROHIBITED|BLOCKLIST|RECITATION/.test(finish)) throw { code: "refused" };
  if (!text.trim()) throw { code: "overloaded" };
  return { text: text.trim(), truncated: finish === "MAX_TOKENS" };
}

// input: строка или список реплик; opts: { signal, onText, effort }
export async function ask(apiKey, input, opts = {}, json = false) {
  const contents = [];
  for (const m of typeof input === "string" ? [{ role: "user", content: input }] : input) {
    const role = m.role === "assistant" ? "model" : "user", last = contents[contents.length - 1];
    if (last && last.role === role) last.parts.push({ text: "\n\n" + m.content });
    else contents.push({ role, parts: [{ text: m.content }] });
  }
  const body = {
    contents,
    generationConfig: json ? { responseMimeType: "application/json" } : {},
    // темы терапии (горе, травма, злость) не должны обрываться на среднем пороге фильтра
    safetySettings: ["HARASSMENT", "HATE_SPEECH", "SEXUALLY_EXPLICIT", "DANGEROUS_CONTENT"].map(c => ({ category: "HARM_CATEGORY_" + c, threshold: "BLOCK_ONLY_HIGH" })),
  };
  const m = await pickModels(apiKey, opts.signal);
  const order = (opts.effort === "strong" ? [m.flash, m.lite] : [m.lite, m.flash]).filter(Boolean);
  for (let i = 0; ; i++) {
    try {
      const r = await generate(apiKey, order[i], body, opts);
      return json ? parseJson(r.text) : r;
    } catch (e) {
      // одна попытка на второй модели, если у первой кончился лимит или она перегружена
      if (i + 1 >= order.length || !["day_limit", "rate_limited", "overloaded", "no_model", "invalid_json"].includes(e.code)) throw e;
    }
  }
}
