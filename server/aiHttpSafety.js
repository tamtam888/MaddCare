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
    // Both clinical routes use one system instruction and one reviewed text
    // message. Never forward optional metadata, user IDs or storage flags.
    const { model, messages, temperature, max_tokens } = payload ?? {};
    if (typeof model !== "string" || !model ||
        !Number.isFinite(temperature) || !Number.isSafeInteger(max_tokens) || max_tokens <= 0 ||
        !Array.isArray(messages) || messages.length !== 2 ||
        messages[0]?.role !== "system" || messages[1]?.role !== "user" ||
        !messages.every(message => typeof message.content === "string")) {
      throw new Error("Invalid clinical provider payload");
    }
    const providerPayload = {
      model,
      messages: messages.map(({ role, content }) => ({ role, content })),
      temperature,
      max_tokens,
      store: false,
    };
    const response = await fetchImpl("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(providerPayload),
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
    // A partial, filtered or refused completion must never be offered as
    // a clinical draft. Reject unexpected response shapes as well.
    const choice = Array.isArray(json?.choices) && json.choices.length === 1 ? json.choices[0] : null;
    const message = choice?.message;
    if (choice?.finish_reason !== "stop" || message?.role !== "assistant" ||
        message.refusal != null || message.function_call != null ||
        (message.tool_calls != null && (!Array.isArray(message.tool_calls) || message.tool_calls.length !== 0)) ||
        typeof message.content !== "string" || !message.content.trim()) {
      throw new Error("Invalid or incomplete clinical provider response");
    }
    return message.content.trim();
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

/**
 * Explicit operator commissioning gate, not evidence of provider compliance.
 * Missing configuration is deliberately fail-closed before clinical JSON
 * parsing, including in development. No caller header or body can enable it.
 */
export function requireAiProviderApproval(approval) {
  const enabled = approval === "approved";
  return (_req, res, next) => {
    if (enabled) return next();
    res.setHeader("Cache-Control", "no-store");
    return res.status(503).json({ error: "AI_SERVICE_UNAVAILABLE" });
  };
}
