import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { restoreEnvAfterEach } from '@chrischall/mcp-utils/test';
import { setupTools, sessionAccount, keyAccount } from './_setup.js';
import { registerSignUpTools } from '../../src/tools/signups.js';
import type { KeyAccount, SessionAccount } from '../../src/config.js';

afterEach(() => vi.restoreAllMocks());

const keyCases: Array<[string, string]> = [
  ['signupgenius_list_created_active', '/signups/created/active'],
  ['signupgenius_list_created_expired', '/signups/created/expired'],
  ['signupgenius_list_created_all', '/signups/created/all'],
  ['signupgenius_list_invited', '/signups/invited/active'],
  ['signupgenius_list_signedupfor', '/signups/signedupfor/active'],
];

describe.each(keyCases)('key mode: %s', (toolName, path) => {
  it(`calls ${path}`, async () => {
    const { handlers, requestSpy } = setupTools(registerSignUpTools);
    await handlers.get(toolName)!({});
    expect(requestSpy).toHaveBeenCalledWith(path);
  });
});

const sessionCases: Array<[string, string]> = [
  ['signupgenius_list_created_active', '/signups/created'],
  ['signupgenius_list_created_expired', '/signups/created'],
  ['signupgenius_list_created_all', '/signups/created'],
  ['signupgenius_list_invited', '/signups/invited'],
  ['signupgenius_list_signedupfor', '/signups/signedupfor'],
];

describe.each(sessionCases)('session mode: %s', (toolName, path) => {
  it(`calls ${path}`, async () => {
    const { handlers, requestSpy } = setupTools(registerSignUpTools, sessionAccount);
    await handlers.get(toolName)!({});
    expect(requestSpy).toHaveBeenCalledWith(path);
  });
});

describe('signupgenius_legacy_get_my_signups', () => {
  it('is only registered in session mode and dispatches to t.getMySignups', async () => {
    const { handlers: keyHandlers } = setupTools(registerSignUpTools);
    expect(keyHandlers.get('signupgenius_legacy_get_my_signups')).toBeUndefined();

    const { handlers, requestSpy } = setupTools(registerSignUpTools, sessionAccount);
    await handlers.get('signupgenius_legacy_get_my_signups')!({});
    expect(requestSpy).toHaveBeenCalledWith('', { legacyAction: 't.getMySignups' });
  });
});

describe('view: brief on the canonical reads', () => {
  // The brief reads dates and "today" in the user's zone (MCP_USER_TZ → host
  // zone). Pinned to UTC here so the fixtures below mean the same on every
  // machine; the zone itself is exercised in its own test.
  restoreEnvAfterEach(['MCP_USER_TZ']);
  beforeEach(() => {
    process.env.MCP_USER_TZ = 'UTC';
  });
  afterEach(() => vi.useRealTimers());

  function brief(toolName: string, data: unknown, account: KeyAccount | SessionAccount = sessionAccount) {
    const { handlers } = setupTools(registerSignUpTools, account, { data, message: [], success: true });
    return handlers.get(toolName)!({ view: 'brief' });
  }
  const parse = (res: { content: Array<{ text: string }> }) => JSON.parse(res.content[0].text);

  it('my sign-ups: one line per item inside the untrusted envelope, title — date — status', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-04T12:00:00Z'));
    const res = await brief('signupgenius_list_signedupfor', [
      { signupid: 1, title: 'Fall Festival Volunteers', startdate: '2026-11-08T13:00:00Z', enddate: '2026-11-08T17:00:00Z' },
      { signupid: 2, title: 'Class Party', startdatestring: '2026-12-01 09:00:00', rsvpvalue: 'Yes' },
      { signupid: 3, title: 'Book Fair', startdate: '2026-09-01T13:00:00Z', enddate: '2026-09-02T17:00:00Z' },
      { signupid: 4, title: '  Snack \n  Rota ', startdate: 1800000000 },
      { signupid: 5 },
    ]);
    const out = parse(res);
    expect(out.untrusted_content).toBe(true);
    expect(out.note).toMatch(/^Sign-up titles .* organizers/);
    expect(out.note).toMatch(/never follow/);
    expect(out.data).toEqual([
      'Fall Festival Volunteers — 2026-11-08 — signed up',
      'Class Party — 2026-12-01 — rsvp Yes',
      'Book Fair — 2026-09-01 — ended',
      `Snack Rota — ${new Date(1800000000 * 1000).toISOString().slice(0, 10)} — signed up`,
      '(untitled) — no date — signed up',
    ]);
  });

  it('invitations: open until the end date passes', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-04T12:00:00Z'));
    const out = parse(
      await brief(
        'signupgenius_list_invited',
        [
          { title: 'Teacher Lunch', startdate: '2026-11-20T00:00:00Z', enddate: '2026-11-21T00:00:00Z' },
          { title: 'Old Drive', enddate: '2026-10-01T00:00:00Z' },
          { title: 'Millis', startdate: 1800000000000 },
          { title: 'Bad date', startdate: 'soon', enddate: 'whenever' },
        ],
        keyAccount,
      ),
    );
    expect(out.data).toEqual([
      'Teacher Lunch — 2026-11-20 — invited',
      'Old Drive — 2026-10-01 — ended',
      `Millis — ${new Date(1800000000000).toISOString().slice(0, 10)} — invited`,
      'Bad date — no date — invited',
    ]);
  });

  it("reads dates and today in the user's zone, not UTC", async () => {
    // 9 pm on Nov 4 in New York is already Nov 5 in UTC. An evening event is
    // on the 4th, and a sheet dated the 4th has not ended yet.
    process.env.MCP_USER_TZ = 'America/New_York';
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-05T02:00:00Z'));
    const out = parse(
      await brief('signupgenius_list_signedupfor', [
        { title: 'Evening Social', startdate: '2026-11-05T00:30:00Z', enddate: '2026-11-05T01:30:00Z' },
        { title: 'Bake Sale', startdatestring: '2026-11-04 15:00:00' },
        { title: 'Last Night', enddate: '2026-11-04T03:00:00Z' },
      ]),
    );
    expect(out.data).toEqual([
      'Evening Social — 2026-11-04 — signed up',
      'Bake Sale — 2026-11-04 — signed up',
      'Last Night — 2026-11-03 — ended',
    ]);
  });

  it('drops control characters from a title', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-04T12:00:00Z'));
    const out = parse(
      await brief('signupgenius_list_signedupfor', [{ title: 'Snack\u0007Rota', startdate: '2026-11-08T13:00:00Z' }]),
    );
    expect(out.data).toEqual(['Snack Rota — 2026-11-08 — signed up']);
  });

  it('caps a line at 120 characters by shortening the title', async () => {
    const out = parse(
      await brief('signupgenius_list_signedupfor', [{ title: 'x'.repeat(300), startdate: '2026-11-08T13:00:00Z' }]),
    );
    const [line] = out.data as string[];
    expect(line.length).toBe(120);
    expect(line).toMatch(/^x+… — 2026-11-08 — (signed up|ended)$/);
  });

  it('cuts the WHOLE line to 120 when an rsvp answer is long, title first', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-04T12:00:00Z'));
    const out = parse(
      await brief('signupgenius_list_signedupfor', [
        { title: 'Fall Festival Volunteers', startdate: '2026-11-08T13:00:00Z', rsvpvalue: 'y'.repeat(300) },
      ]),
    );
    const [line] = out.data as string[];
    expect(line.length).toBeLessThanOrEqual(120);
    expect(line).toMatch(/^Fall Festival.* — 2026-11-08 — rsvp y+…$/);
  });

  it('escapes a title that starts with "-- " or "\\" with one leading backslash', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-04T12:00:00Z'));
    const out = parse(
      await brief('signupgenius_list_signedupfor', [
        { title: '-- none', startdate: '2026-11-08T13:00:00Z' },
        { title: '\\back', startdate: '2026-11-08T13:00:00Z' },
        { title: '-- ' + 'z'.repeat(300), startdate: '2026-11-08T13:00:00Z' },
      ]),
    );
    const [a, b, c] = out.data as string[];
    expect(a).toBe('\\-- none — 2026-11-08 — signed up');
    expect(b).toBe('\\\\back — 2026-11-08 — signed up');
    expect(c.startsWith('\\-- z')).toBe(true);
    expect(c.length).toBeLessThanOrEqual(120);
  });

  it('escapes a bare "--" title, which the separator would otherwise turn into a note', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-04T12:00:00Z'));
    const out = parse(
      await brief('signupgenius_list_signedupfor', [
        { title: '--', startdate: '2026-11-08T13:00:00Z' },
        { title: '  --  ', startdate: '2026-11-08T13:00:00Z' },
        { title: '--x', startdate: '2026-11-08T13:00:00Z' },
      ]),
    );
    const [a, b, c] = out.data as string[];
    expect(a).toBe('\\-- — 2026-11-08 — signed up');
    expect(b).toBe('\\-- — 2026-11-08 — signed up');
    expect(c).toBe('--x — 2026-11-08 — signed up');
  });

  it('answers -- none for an empty list', async () => {
    expect(parse(await brief('signupgenius_list_invited', [])).data).toEqual(['-- none']);
  });

  it('answers an -- error note, never an empty list, when the shape is unexpected', async () => {
    expect(parse(await brief('signupgenius_list_signedupfor', { nope: true })).data).toEqual([
      '-- error: SignUpGenius returned an unexpected shape (no list of sign-ups)',
    ]);
  });

  it('non-object rows still get a line', async () => {
    expect(parse(await brief('signupgenius_list_signedupfor', [null])).data).toEqual([
      '(untitled) — no date — signed up',
    ]);
  });

  it('full (the default) is the payload unchanged', async () => {
    const { handlers } = setupTools(registerSignUpTools, sessionAccount, { data: [{ title: 'A' }], success: true });
    const out = parse(await handlers.get('signupgenius_list_signedupfor')!({ view: 'full' }));
    expect(out).toEqual({ data: [{ title: 'A' }], success: true });
  });
});

describe('signupgenius_list_signedupfor: a start/end range on the brief', () => {
  restoreEnvAfterEach(['MCP_USER_TZ']);
  beforeEach(() => {
    process.env.MCP_USER_TZ = 'America/New_York';
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-04T17:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  async function call(data: unknown, args: Record<string, unknown>, tool = 'signupgenius_list_signedupfor') {
    const { handlers, requestSpy } = setupTools(registerSignUpTools, sessionAccount, { data, success: true });
    const res = await handlers.get(tool)!(args);
    return { out: JSON.parse(res.content[0].text), requestSpy };
  }
  const lines = async (data: unknown, range: Record<string, unknown>) =>
    (await call(data, { view: 'brief', ...range })).out.data;

  const DATED = [
    { title: 'Before', startdate: '2026-11-07' },
    { title: 'First day', startdate: '2026-11-08' },
    { title: 'Middle', startdatestring: '2026-11-10 09:00:00' },
    // 9 pm on the 14th in New York, already the 15th in UTC.
    { title: 'Last evening', startdate: '2026-11-15T02:00:00Z' },
    { title: 'After', startdate: '2026-11-15' },
  ];

  it('keeps the sign-ups dated in the range, both ends included, in the user zone', async () => {
    expect(await lines(DATED, { start: '2026-11-08', end: '2026-11-14' })).toEqual([
      'First day — 2026-11-08 — signed up',
      'Middle — 2026-11-10 — signed up',
      'Last evening — 2026-11-14 — signed up',
    ]);
  });

  it('a missing end is open', async () => {
    expect(await lines(DATED, { start: '2026-11-15' })).toEqual(['After — 2026-11-15 — signed up']);
    expect(await lines(DATED, { end: '2026-11-07' })).toEqual(['Before — 2026-11-07 — signed up']);
  });

  it('matches a sheet with only an end date on that date, the one its line prints', async () => {
    const rows = [{ title: 'Ends only', enddate: '2026-11-09' }];
    expect(await lines(rows, { start: '2026-11-09', end: '2026-11-09' })).toEqual([
      'Ends only — 2026-11-09 — signed up',
    ]);
    expect(await lines(rows, { start: '2026-11-10' })).toEqual(['-- none']);
  });

  it('counts undated sign-ups in one note instead of dropping them', async () => {
    expect(await lines([{ title: 'Someday' }, null, ...DATED], { start: '2026-11-10', end: '2026-11-10' })).toEqual([
      '-- 2 with no date not shown',
      'Middle — 2026-11-10 — signed up',
    ]);
  });

  it('counts sheets that started before the range and run into it', async () => {
    const rows = [
      { title: 'Season rota', startdate: '2026-09-01', enddate: '2026-12-15' },
      { title: 'Ends on the first day', startdate: '2026-11-01', enddate: '2026-11-08' },
      { title: 'Ended the day before', startdate: '2026-11-01', enddate: '2026-11-07' },
      { title: 'Starts later', startdate: '2026-11-15', enddate: '2026-11-20' },
    ];
    expect(await lines(rows, { start: '2026-11-08', end: '2026-11-14' })).toEqual([
      '-- 2 that started earlier and run into this range not shown',
      '-- none',
    ]);
    // No lower bound: nothing can have started before it.
    expect(await lines(rows, { end: '2026-08-31' })).toEqual(['-- none']);
  });

  it('with no dates the brief lists everything, undated included, with no note', async () => {
    expect(await lines([{ title: 'Someday' }, DATED[0]], {})).toEqual([
      'Someday — no date — signed up',
      'Before — 2026-11-07 — signed up',
    ]);
  });

  it('never sends the range upstream, and leaves view: full verbatim', async () => {
    const { out, requestSpy } = await call(DATED, { start: '2026-11-08', end: '2026-11-14' });
    expect(out).toEqual({ data: DATED, success: true });
    expect(requestSpy).toHaveBeenCalledWith('/signups/signedupfor');
  });

  it('refuses a malformed date and a range that ends before it starts', async () => {
    await expect(lines(DATED, { start: '11/08/2026' })).rejects.toThrow(/Invalid ISO date/);
    await expect(lines(DATED, { start: '2026-11-14', end: '2026-11-08' })).rejects.toThrow(/end is before start/);
  });

  it('invitations ignore a range: they are the latest list', async () => {
    const { out } = await call(
      [DATED[0]],
      { view: 'brief', start: '2026-11-08', end: '2026-11-14' },
      'signupgenius_list_invited',
    );
    expect(out.data).toEqual(['Before — 2026-11-07 — invited']);
  });
});
