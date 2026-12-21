import {
  createThrottle,
  parseRetryAfterMs,
  RateLimitError,
  withAmbientCancellation,
  type Throttle,
} from '@chrischall/mcp-utils';

/**
 * Upper bound on any single upstream SignUpGenius request. The ColdFusion
 * dispatcher can stall; without a bound one stalled call hangs the whole tool
 * call until the MCP host gives up (fleet-audit#701). Generous enough for the
 * slow legacy endpoints, short enough that a write's "did it land?" re-check
 * still runs inside a host's tool-call budget.
 */
export const REQUEST_TIMEOUT_MS = 30_000;

/** Minimum spacing between the starts of two upstream requests, process-wide. */
export const MIN_REQUEST_INTERVAL_MS = 250;
/** How many times {@link backoffFetch} sends a rate-limited (429) read again. Writes never are. */
export const MAX_RATE_LIMIT_RETRIES = 2;
/** The wait before a retry when a 429 names none. */
export const DEFAULT_RATE_LIMIT_WAIT_MS = 2_000;
/**
 * The longest single wait a 429 may ask for and still be retried. Two of these
 * keep a rate-limited call inside about 25 s; a longer Retry-After is reported
 * at once rather than slept through.
 */
export const MAX_RATE_LIMIT_WAIT_MS = 10_000;

const realSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One throttle for every upstream request this process makes — logins,
 * refreshes, API reads and writes, the public sign-up reads — so concurrent
 * tool calls line up instead of bursting at SignUpGenius.
 */
const pacing: { throttle: Throttle; sleep: (ms: number) => Promise<void> } = {
  throttle: createThrottle({ minIntervalMs: MIN_REQUEST_INTERVAL_MS }),
  sleep: realSleep,
};

/**
 * Test seam: replace the throttle's spacing and the wait used between
 * rate-limit retries. `sleep: undefined` restores the real timer.
 */
export function configurePacing(opts: { minIntervalMs: number; sleep?: (ms: number) => Promise<void> }): void {
  pacing.throttle = createThrottle({ minIntervalMs: opts.minIntervalMs });
  pacing.sleep = opts.sleep ?? realSleep;
}

/**
 * `fetch` bounded by {@link REQUEST_TIMEOUT_MS} and by the cancellation of the
 * MCP request currently being served (whichever fires first), and paced by the
 * process-wide throttle. A caller that passes its own `signal` keeps it
 * unchanged. Never retries: the login and token-refresh POSTs use this
 * directly, so a credential is never re-sent because of a 429.
 */
export const timedFetch: typeof fetch = (input, init) =>
  pacing.throttle(() =>
    fetch(input, {
      ...init,
      // Built when the request starts, so time spent queued behind the
      // throttle does not eat into this request's own deadline.
      signal: init?.signal ?? withAmbientCancellation(AbortSignal.timeout(REQUEST_TIMEOUT_MS)),
    }),
  );

/**
 * {@link timedFetch} for READS: a 429 — SignUpGenius declining the request
 * unprocessed — is sent again at most {@link MAX_RATE_LIMIT_RETRIES} times,
 * after the Retry-After it names. A wait longer than
 * {@link MAX_RATE_LIMIT_WAIT_MS}, or a third 429, throws `RateLimitError`.
 * Every other status, 401 and 403 included, is returned as it came. Never use
 * it for a write: that is {@link writeFetch}.
 */
export const backoffFetch: typeof fetch = (input, init) => rateLimitedFetch(input, init, MAX_RATE_LIMIT_RETRIES);

/**
 * {@link timedFetch} for WRITES (anything that signs up, claims, releases,
 * adds or otherwise changes state): a 429 throws `RateLimitError` at once and
 * the request is never re-sent. Every other status is returned as it came.
 */
export const writeFetch: typeof fetch = (input, init) => rateLimitedFetch(input, init, 0);

async function rateLimitedFetch(
  input: Parameters<typeof fetch>[0],
  init: Parameters<typeof fetch>[1],
  retries: number,
): Promise<Response> {
  for (let attempt = 0; ; attempt += 1) {
    const res = await timedFetch(input, init);
    if (res.status !== 429) return res;
    const header = res.headers.get('retry-after');
    const seconds = header === null ? NaN : Number(header.trim());
    const asked = Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
    // The 429's body is never read; release it before waiting.
    await res.body?.cancel();
    if (attempt >= retries || (asked !== undefined && asked * 1000 > MAX_RATE_LIMIT_WAIT_MS)) {
      throw new RateLimitError('SignUpGenius', asked);
    }
    await pacing.sleep(parseRetryAfterMs(header, { defaultMs: DEFAULT_RATE_LIMIT_WAIT_MS, capMs: MAX_RATE_LIMIT_WAIT_MS }));
  }
}
