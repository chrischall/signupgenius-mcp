import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { RateLimitError, withCallSignal } from '@chrischall/mcp-utils';
import { backoffFetch, configurePacing, MIN_REQUEST_INTERVAL_MS, timedFetch, REQUEST_TIMEOUT_MS, writeFetch } from '../src/http.js';
import { SignUpGeniusClient, isLegacyRead } from '../src/client.js';
import type { KeyAccount, SessionAccount } from '../src/config.js';

// fleet-audit#701: no upstream fetch may hang a tool call indefinitely. Each
// one is bounded by a timeout and follows the MCP request's cancellation.

afterEach(() => vi.restoreAllMocks());

const okJson = () =>
  new Response(JSON.stringify({ data: 1, message: [], success: true }), { status: 200 });

describe('timedFetch', () => {
  it('attaches a timeout signal of REQUEST_TIMEOUT_MS', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(okJson());
    await timedFetch('https://x.test/', { method: 'GET' });
    expect(timeout).toHaveBeenCalledWith(REQUEST_TIMEOUT_MS);
    expect((spy.mock.calls[0]![1] as RequestInit).signal).toBeInstanceOf(AbortSignal);
    expect((spy.mock.calls[0]![1] as RequestInit).method).toBe('GET');
  });

  it('works with no init at all', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(okJson());
    await timedFetch('https://x.test/');
    expect((spy.mock.calls[0]![1] as RequestInit).signal).toBeInstanceOf(AbortSignal);
  });

  it('keeps a caller-supplied signal', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(okJson());
    const own = new AbortController().signal;
    await timedFetch('https://x.test/', { signal: own });
    expect((spy.mock.calls[0]![1] as RequestInit).signal).toBe(own);
  });

  it('aborts when the MCP request is cancelled', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(okJson());
    const call = new AbortController();
    await withCallSignal(call.signal, () => timedFetch('https://x.test/'));
    const signal = (spy.mock.calls[0]![1] as RequestInit).signal!;
    expect(signal.aborted).toBe(false);
    call.abort(new Error('cancelled'));
    expect(signal.aborted).toBe(true);
  });
});

describe('SignUpGeniusClient — every upstream call is bounded', () => {
  const key: KeyAccount = { mode: 'key', name: 'k', baseUrl: 'https://api.signupgenius.com/v2/k', userKey: 'K' };
  const session: SessionAccount = {
    mode: 'session',
    name: 'me',
    baseUrl: 'https://api.signupgenius.com/v3',
    legacyBaseUrl: 'https://www.signupgenius.com',
    loginBaseUrl: 'https://www.signupgenius.com',
    email: 'me@x.com',
    password: 'pw',
  };
  const login = async () => ({ accessToken: 'jwt', cookieHeader: 'a=b' });
  const signalOf = (spy: ReturnType<typeof vi.spyOn>) =>
    (spy.mock.calls[0]![1] as RequestInit).signal;

  it('key-mode requests', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(okJson());
    await new SignUpGeniusClient(key).request('/user/profile');
    expect(signalOf(spy)).toBeInstanceOf(AbortSignal);
  });

  it('session-mode requests', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(okJson());
    await new SignUpGeniusClient(session, { sessionLogin: login }).request('/member/profile');
    expect(signalOf(spy)).toBeInstanceOf(AbortSignal);
  });

  it('PreProcessSignup', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 302 }));
    await new SignUpGeniusClient(session, { sessionLogin: login }).preProcessSignUp('ABC');
    expect(signalOf(spy)).toBeInstanceOf(AbortSignal);
  });

  it('DeletePerson', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 302 }));
    await new SignUpGeniusClient(session, { sessionLogin: login }).deletePerson(1, 2, 3);
    expect(signalOf(spy)).toBeInstanceOf(AbortSignal);
  });
});

describe('request pacing', () => {
  afterEach(() => {
    vi.useRealTimers();
    configurePacing({ minIntervalMs: 0 });
  });

  it('starts upstream requests at least 250 ms apart by default', async () => {
    vi.useFakeTimers();
    configurePacing({ minIntervalMs: MIN_REQUEST_INTERVAL_MS });
    expect(MIN_REQUEST_INTERVAL_MS).toBe(250);
    const starts: number[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      starts.push(Date.now());
      return okJson();
    });
    const all = Promise.all([timedFetch('https://x.test/a'), timedFetch('https://x.test/b'), backoffFetch('https://x.test/c')]);
    await vi.runAllTimersAsync();
    await all;
    expect(starts).toHaveLength(3);
    expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(250);
    expect(starts[2]! - starts[1]!).toBeGreaterThanOrEqual(250);
  });

  it('paces the client requests too', async () => {
    vi.useFakeTimers();
    configurePacing({ minIntervalMs: 300 });
    const starts: number[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      starts.push(Date.now());
      return okJson();
    });
    const acct: KeyAccount = { mode: 'key', name: 'k', baseUrl: 'https://api.test/v2/k', userKey: 'K' };
    const client = new SignUpGeniusClient(acct);
    const all = Promise.all([client.request('/a'), client.request('/b')]);
    await vi.runAllTimersAsync();
    await all;
    expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(300);
  });
});

describe('backoffFetch (rate-limit back-off)', () => {
  const tooMany = (retryAfter?: string) =>
    new Response('slow down', { status: 429, headers: retryAfter === undefined ? {} : { 'retry-after': retryAfter } });
  let sleeps: number[];
  beforeEach(() => {
    sleeps = [];
    configurePacing({ minIntervalMs: 0, sleep: async (ms) => void sleeps.push(ms) });
  });
  afterEach(() => {
    vi.useRealTimers();
    configurePacing({ minIntervalMs: 0 });
  });

  it('waits out Retry-After on a 429 and then succeeds', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(tooMany('3')).mockResolvedValueOnce(okJson());
    const res = await backoffFetch('https://x.test/', { method: 'POST', body: '{}' });
    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(sleeps).toEqual([3000]);
  });

  it('uses a short default wait when the 429 names none', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(tooMany()).mockResolvedValueOnce(okJson());
    await backoffFetch('https://x.test/');
    expect(sleeps).toEqual([2000]);
  });

  it('gives up after two retries with a rate-limit error', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => tooMany('1'));
    const err = await backoffFetch('https://x.test/').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RateLimitError);
    expect((err as RateLimitError).retryAfterSeconds).toBe(1);
    expect(spy).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([1000, 1000]);
  });

  it('does not wait at all when Retry-After is longer than a call can afford', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => tooMany('120'));
    const err = await backoffFetch('https://x.test/').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RateLimitError);
    expect((err as RateLimitError).retryAfterSeconds).toBe(120);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(sleeps).toEqual([]);
  });

  it.each([401, 403])('never retries a %i', async (status) => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('no', { status }));
    const res = await backoffFetch('https://x.test/');
    expect(res.status).toBe(status);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(sleeps).toEqual([]);
  });

  it('timedFetch itself (the login path) never retries a 429', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(tooMany('1'));
    const res = await timedFetch('https://x.test/login', { method: 'POST', body: 'password=x' });
    expect(res.status).toBe(429);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(sleeps).toEqual([]);
  });

  it('the client data path backs off on a 429', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(tooMany('2')).mockResolvedValueOnce(okJson());
    const acct: KeyAccount = { mode: 'key', name: 'k', baseUrl: 'https://api.test/v2/k', userKey: 'K' };
    const out = await new SignUpGeniusClient(acct).request('/user/profile');
    expect(out.data).toBe(1);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(sleeps).toEqual([2000]);
  });

  it('writeFetch never re-sends a write refused with a 429', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => tooMany('1'));
    const err = await writeFetch('https://x.test/', { method: 'POST', body: '{}' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RateLimitError);
    expect((err as RateLimitError).retryAfterSeconds).toBe(1);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(sleeps).toEqual([]);
  });

  it('writeFetch returns every other status as it came', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('no', { status: 403 }));
    expect((await writeFetch('https://x.test/', { method: 'POST' })).status).toBe(403);
  });

  it('a client write (non-GET API request) refused with a 429 is sent once', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => tooMany('1'));
    const acct: KeyAccount = { mode: 'key', name: 'k', baseUrl: 'https://api.test/v2/k', userKey: 'K' };
    const err = await new SignUpGeniusClient(acct)
      .request('/groups/1/members/create', { method: 'POST', body: { a: 1 } })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RateLimitError);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(sleeps).toEqual([]);
  });

  it('classifies legacy actions: get* reads, everything else a write', () => {
    expect(isLegacyRead('s.getSignupInfo')).toBe(true);
    expect(isLegacyRead('t.getMySignups')).toBe(true);
    expect(isLegacyRead('s.getSignUpFormItems')).toBe(true);
    expect(isLegacyRead('s.processSignUpFormHandler')).toBe(false);
    expect(isLegacyRead('s.deleteItemMember')).toBe(false);
  });

  it('really waits when no sleep is configured', async () => {
    vi.useFakeTimers();
    configurePacing({ minIntervalMs: 0, sleep: undefined });
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(tooMany('2')).mockResolvedValueOnce(okJson());
    const run = backoffFetch('https://x.test/');
    await vi.advanceTimersByTimeAsync(1999);
    expect(spy).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect((await run).status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(2);
  });
});
