// Process-local defense in depth. A distributed gateway limiter is still required.
// Clinical identity is supplied only after the live Auth/profile checks.
export function createAiRateLimiter({
  limit = 30, windowMs = 60_000, maxAccounts = 2048,
  now = () => performance.now(),
} = {}) {
  if (![limit, windowMs, maxAccounts].every(x => Number.isSafeInteger(x) && x > 0) ||
      typeof now !== "function") throw new TypeError("Invalid limiter configuration");
  const accounts = new Map();
  return function check(userId) {
    if (typeof userId !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(userId)) {
      return { status: 503 };
    }
    const time = now();
    if (!Number.isFinite(time)) return { status: 503 };
    const cutoff = time - windowMs;
    // Bound state without eviction of an active account's quota. No patient
    // data, token, IP, request content or clinical role is stored here.
    for (const [key, requests] of accounts) {
      while (requests.length && requests[0] <= cutoff) requests.shift();
      if (!requests.length) accounts.delete(key);
    }
    let requests = accounts.get(userId);
    if (!requests) {
      if (accounts.size >= maxAccounts) return { status: 503 };
      requests = [];
      accounts.set(userId, requests);
    }
    if (requests.length >= limit) {
      return { status: 429, retryAfter: Math.max(1, Math.ceil((requests[0] + windowMs - time) / 1000)) };
    }
    requests.push(time);
    return { status: 200 };
  };
}
