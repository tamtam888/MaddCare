// The proxy must not echo clinical input or parser diagnostics to the caller
// or default Express error logger. Keep authorization before JSON parsing.
export const AI_JSON_LIMIT = "1mb";

export function handleSafeHttpError(error, _req, res, _next) {
  // Express identifies error middleware by its four-argument signature.
  void _next;
  if (res.headersSent) {
    res.end();
    return;
  }
  const status = [400, 413, 415].includes(error?.status) ? error.status : 500;
  const messages = {
    400: "INVALID_REQUEST",
    413: "REQUEST_TOO_LARGE",
    415: "UNSUPPORTED_REQUEST",
    500: "REQUEST_FAILED",
  };
  res.setHeader("Cache-Control", "no-store");
  return res.status(status).json({ error: messages[status] });
}

// No redirects with clinical content or API credentials. The deadline also
// covers consuming the response body, not just receiving response headers.
export async function callOpenAI({ apiKey, payload, timeoutMs = 20_000, fetchImpl = globalThis.fetch }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      redirect: "error",
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) {
      // Do not consume error bodies: the upstream response may echo input.
      throw new Error(`OpenAI returned ${response.status}`);
    }
    const json = await response.json();
    if (controller.signal.aborted) throw new Error("Deadline exceeded");
    const content = String(json?.choices?.[0]?.message?.content || "").trim();
    if (!content) throw new Error("OpenAI returned an empty response");
    return content;
  } catch (error) {
    if (controller.signal.aborted || error?.name === "AbortError") {
      throw new Error("OpenAI request timed out");
    }
    // No upstream exception or body is exposed to route-level logging.
    throw new Error("OpenAI request failed");
  } finally {
    clearTimeout(timer);
  }
}
