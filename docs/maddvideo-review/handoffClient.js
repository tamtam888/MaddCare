// REVIEW ONLY. Browser helpers for a future coordinated integration.
const codeFragment = /^#code=([A-Za-z0-9_-]{43})$/;
const patientPattern = /^[A-Za-z0-9_-]{1,128}$/;
const tokenPattern = /^[A-Za-z0-9_.-]{20,8192}$/;
const modes = ["intake", "progress", "exercise"];
const languages = ["he", "en"];
const validContext = value => typeof value?.patientId === "string" && patientPattern.test(value.patientId) &&
  modes.includes(value.mode) && languages.includes(value.lang);
const fail = () => new Error("HANDOFF_RETRY_REQUIRED");
function strictOrigin(value) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && value === url.origin) return url.origin;
  } catch { /* fail closed */ }
  throw fail();
}

async function post(operation, body, {
  apiOrigin, getSession, getIdentity, getEpoch, fetchImpl = globalThis.fetch, signal,
}) {
  const origin = strictOrigin(apiOrigin);
  const actor = getIdentity()?.userId, epoch = getEpoch();
  if (typeof actor !== "string" || !actor || epoch === undefined || epoch === null) throw fail();
  const current = () => {
    if (signal?.aborted || getEpoch() !== epoch || getIdentity()?.userId !== actor) throw fail();
  };
  current();
  const { data, error } = await getSession();
  const session = data?.session;
  current();
  if (error || session?.user?.id !== actor || typeof session.access_token !== "string" ||
      !tokenPattern.test(session.access_token) || !Number.isFinite(session.expires_at) ||
      session.expires_at * 1000 <= Date.now()) throw fail();
  const response = await fetchImpl(origin + "/api/handoff/" + operation, {
    method: "POST", credentials: "omit", redirect: "error", cache: "no-store",
    referrerPolicy: "no-referrer", signal, headers: {
      "Content-Type": "application/json", Authorization: "Bearer " + session.access_token,
    }, body: JSON.stringify(body),
  });
  current();
  if (!response.ok) throw fail();
  const result = await response.json();
  current();
  return result;
}

// The UI can use the validated return URL to launch the receiver. No fallback
// to the old query-string integration on an error. Do not store the URL.
export async function issueVideoHandoff(context, options) {
  try {
    if (!validContext(context)) throw fail();
    const receiver = strictOrigin(options.mediaOrigin);
    const { patientId, mode, lang } = context;
    const result = await post("issue", { patientId, mode, lang }, options);
    const url = new URL(result.url);
    if (url.origin !== receiver || url.pathname !== "/handoff" || url.search ||
        url.username || url.password || !codeFragment.test(url.hash) ||
        !Number.isFinite(result.expiresAt) || result.expiresAt <= Date.now()) throw fail();
    return url.href;
  } catch { throw fail(); }
}

// Call synchronously at the earliest receiver bootstrap, BEFORE third-party
// code or analytics executes. Replace history even if a fragment is invalid.
// The code lives only in this closure, is removed before the first await,
// and is discarded on the first redemption attempt (including failure).
export function prepareVideoHandoffReceiver({ href, replace, mediaOrigin } = {}) {
  try {
    const receiver = strictOrigin(mediaOrigin);
    const url = new URL(href);
    if (url.origin !== receiver || url.pathname !== "/handoff" || url.username || url.password ||
        typeof replace !== "function") throw fail();
    let code = !url.search ? codeFragment.exec(url.hash)?.[1] : undefined;
    replace(url.pathname);
    let activeController;
    return {
      discard() {
        code = undefined;
        activeController?.abort();
      },
      async redeem(options = {}) {
        const value = code;
        code = undefined;
        // A second redemption must not replace or cancel the first attempt.
        if (!value) throw fail();
        const controller = new AbortController();
        activeController = controller;
        const callerSignal = options.signal;
        const forwardAbort = () => controller.abort();
        try {
          if (callerSignal?.aborted) forwardAbort();
          else callerSignal?.addEventListener("abort", forwardAbort, { once: true });
          const result = await post("redeem", { code: value }, { ...options, signal: controller.signal });
          // Recheck at the caller boundary too, even if the transport ignores
          // abort or a discard happened after post's last identity check.
          if (controller.signal.aborted || !validContext(result)) throw fail();
          return { patientId: result.patientId, mode: result.mode, lang: result.lang };
        } catch { throw fail(); }
        finally {
          callerSignal?.removeEventListener("abort", forwardAbort);
          if (activeController === controller) activeController = undefined;
        }
      },
    };
  } catch { throw fail(); }
}
