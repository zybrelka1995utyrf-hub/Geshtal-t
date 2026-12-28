// Обращение к Claude напрямую из браузера, для версии на GitHub Pages.
// Сборка: npm install && npm run build  ->  docs/claude.js
import Anthropic from "@anthropic-ai/sdk";

const MODEL = "claude-opus-5-6";

function parseJson(text) {
  const from = text.search(/[{[]/), to = Math.max(text.lastIndexOf("}"), text.lastIndexOf("]"));
  try { return JSON.parse(text.slice(from, to + 1)); } catch { throw { code: "invalid_json" }; }
}

function toCode(e) {
  if (e && e.code && !(e instanceof Error)) return e;
  if (e instanceof Anthropic.APIUserAbortError) return { code: "cancelled" };
  if (e instanceof Anthropic.AuthenticationError) return { code: "bad_key" };
  if (e instanceof Anthropic.PermissionDeniedError) return { code: "forbidden" };
  if (e instanceof Anthropic.RateLimitError) return { code: "rate_limited" };
  if (e instanceof Anthropic.APIConnectionError) return { code: "offline" };
  if (e instanceof Anthropic.APIError && /credit balance|billing|usage limit/i.test(e.message)) return { code: "no_money" };
  console.error(e);
  return { code: "upstream_error" };
}

// input: строка или список реплик; opts: { signal, onText, effort }
export async function ask(apiKey, input, opts = {}, json = false) {
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 2 });
  try {
    const stream = client.beta.messages.stream({
      model: MODEL,
      max_tokens: 32000,
      output_config: { effort: opts.effort === "strong" ? "high" : opts.effort || "low" },
      cache_control: { type: "ephemeral" },
      messages: typeof input === "string" ? [{ role: "user", content: input }] : input,
      // если модель откажется отвечать, запрос выполнит резервная
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    }, { signal: opts.signal });
    if (opts.onText) stream.on("text", (_, text) => opts.onText({ text }));
    const msg = await stream.finalMessage();
    if (msg.stop_reason === "refusal") throw { code: "refused" };
    const text = msg.content.map(b => (b.type === "text" ? b.text : "")).join("").trim();
    if (!text) throw { code: "upstream_error" };
    return json ? parseJson(text) : { text, truncated: msg.stop_reason === "max_tokens" };
  } catch (e) { throw toCode(e); }
}
