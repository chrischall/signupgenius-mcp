import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  buildClaimPayload,
  lowerCaseKeys,
  registerSlotWriteTools,
  type FormItem,
} from '../../src/tools/slot-write.js';
import { parseSignUpUrl } from '../../src/tools/public-signup.js';
import {
  setupTools,
  sessionAccount,
  keyAccount,
  ACCEPT_CTX,
  DECLINE_CTX,
  ELICIT_CTX,
  TOKEN_CTX,
  confirmViaToken,
  parseText,
} from './_setup.js';

afterEach(() => vi.restoreAllMocks());

const PARTS = parseSignUpUrl('10C0849AAAA2EA4FD0-62393618-20262027');
const INFO = { id: 62393618, owner: 15465560, title: 'Chaperones', useRSVP: 0 };

/** A verbatim row from the live s.getSignUpFormItems response. */
const ITEM: FormItem = {
  ITEM: 'Chaperone',
  QTY: 4,
  AVAILABLEQTY: 1,
  ENDTIME: 'September, 11 2026 22:00:00',
  STARTTIME: 'September, 11 2026 18:00:00',
  SLOTID: 801652087,
  SLOTITEMID: 1762735186,
  LOCATION: 'Football Home vs. Mallard Creek',
};

const CLAIM = {
  url: '10C0849AAAA2EA4FD0-62393618-20262027',
  slotitemid: 1762735186,
  firstname: 'Pat',
  lastname: 'Rivera',
  email: 'pat@example.com',
};

/** The signed-in account's profile (synthetic). CLAIM matches it. */
const PROFILE = { id: 4262737, firstname: 'Pat', lastname: 'Rivera', email: 'pat@example.com' };

describe('lowerCaseKeys', () => {
  it('lower-cases every top-level key, matching the wizard helper', () => {
    expect(lowerCaseKeys({ AB: 1, cD: 2 })).toEqual({ ab: 1, cd: 2 });
  });
});

describe('buildClaimPayload', () => {
  const payload = buildClaimPayload(PARTS, INFO, [ITEM], {
    slotitemid: 1762735186,
    quantity: 2,
    comment: 'bringing a friend',
    firstname: 'Chris',
    lastname: 'Hall',
    email: 'chris@example.com',
    customFields: [{ fieldtype: 'Phone', fieldname: 'Phone', myvalue: '704-555-0100' }],
  });

  it('marks the submission as a slot claim, not an RSVP', () => {
    expect(payload.type).toBe('standard');
    expect(payload.source).toBe('main');
  });

  it('sends siid as an ARRAY of slot-item ids', () => {
    // Captured from the live objForm: siid is an array even for one slot.
    expect(payload.siid).toEqual(['1762735186']);
  });

  it('preserves SignUpGenius’s own misspelling of changemembermame', () => {
    expect(payload).toHaveProperty('changemembermame', false);
    expect(payload).not.toHaveProperty('changemembername');
  });

  it('merges the chosen quantity and comment into lower-cased item rows', () => {
    expect(payload.items).toHaveLength(1);
    expect(payload.items[0]).toMatchObject({
      slotitemid: 1762735186,
      item: 'Chaperone',
      myqty: 2,
      mycomment: 'bringing a friend',
    });
    // Upper-case wire keys must not survive alongside the lower-cased ones.
    expect(payload.items[0]).not.toHaveProperty('SLOTITEMID');
  });

  it('mirrors the identity into the display fields', () => {
    expect(payload.displayfirstname).toBe('Chris');
    expect(payload.displaylastname).toBe('Hall');
    expect(payload.usealternatename).toBe(false);
    expect(payload.isLoggedin).toBe(true);
    expect(payload.payLater).toBe(false);
  });

  it('carries the custom-field answers through', () => {
    expect(payload.customFields).toEqual([
      { fieldtype: 'Phone', fieldname: 'Phone', myvalue: '704-555-0100' },
    ]);
  });

  it('defaults the comment to an empty string', () => {
    const p = buildClaimPayload(PARTS, INFO, [ITEM], {
      slotitemid: 1,
      quantity: 1,
      firstname: 'A',
      lastname: 'B',
      email: 'a@b.c',
      customFields: [],
    });
    expect(p.items[0]).toMatchObject({ mycomment: '' });
  });
});

describe('registration gating', () => {
  it('does not register the write tools outside session mode', () => {
    const { handlers } = setupTools(registerSlotWriteTools, keyAccount);
    expect(handlers.size).toBe(0);
  });

  it('defaults to the real global fetch for the public checks', async () => {
    // index.ts registers without a fetcher, so the default arm is the
    // production path — exercise it rather than leaving it untested.
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ SUCCESS: true, MESSAGE: [], DATA: { participants: [] } }),
    } as never);
    const { handlers } = setupTools(registerSlotWriteTools, sessionAccount, () => ({
      success: true,
      message: [],
      data: { id: 1 },
    }));
    await expect(
      handlers.get('signupgenius_release_slot')!({
        url: PARTS.urlid,
        itemMemberId: 1,
        slotitemid: 2,
      }),
    ).rejects.toThrow(/No sign-up entry/);
    expect(spy).toHaveBeenCalled();
    // fleet-audit#701: the default fetcher bounds every call with a timeout.
    expect((spy.mock.calls[0]![1] as RequestInit).signal).toBeInstanceOf(AbortSignal);
  });

  it('registers both tools in session mode', () => {
    const { handlers } = setupTools(registerSlotWriteTools, sessionAccount);
    expect([...handlers.keys()].sort()).toEqual([
      'signupgenius_claim_slot',
      'signupgenius_release_slot',
    ]);
  });
});

/** Route the legacy actions the claim flow walks. */
function claimSetup(over: Record<string, unknown> = {}) {
  const seen: Array<{ action: string; body: unknown }> = [];
  // Public participants endpoint, used for the ownership + read-back checks.
  // Default: the entry under test belongs to the signed-in member (4262737).
  const pages: unknown[] = Array.isArray(over.participantPages)
    ? (over.participantPages as unknown[])
    : [
        [{ firstname: 'Chris', lastname: 'Hall', myqty: 1, itemmemberid: 2000004, memberid: 4262737 }],
      ];
  let pageIdx = 0;
  let fetchCalls = 0;
  const publicFetcher = async () => {
    if (over.participantsThrow) throw new Error('participants unavailable');
    if (over.participantsThrowRaw) throw 'participants down';
    fetchCalls++;
    // Fail only the post-delete read-back, not the ownership lookup.
    if (typeof over.participantsThrowAfter === 'number' && fetchCalls > over.participantsThrowAfter) {
      throw new Error('network');
    }
    const rows = pages[Math.min(pageIdx, pages.length - 1)] ?? [];
    pageIdx++;
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ SUCCESS: true, MESSAGE: [], DATA: { participants: rows } }),
    };
  };
  const { client, handlers } = setupTools(
    (server, c) => registerSlotWriteTools(server, c, publicFetcher as never),
    sessionAccount,
    (path: string, opts: unknown) => {
      const o = (opts ?? {}) as { legacyAction?: string; body?: unknown };
      if (!o.legacyAction) {
        // client.request('/member/profile') — identity for the ownership check.
        seen.push({ action: `GET ${path}`, body: undefined });
        if ('profile' in over) {
          const p = over.profile as { throws?: boolean; data?: unknown };
          if (p?.throws) throw new Error('profile unavailable');
          if ((p as { throwsRaw?: boolean })?.throwsRaw) throw 'profile down';
          return { success: true, message: [], data: p?.data };
        }
        return { success: true, message: [], data: PROFILE };
      }
      seen.push({ action: o.legacyAction, body: o.body });
      if (o.legacyAction === 's.getSignupInfo') {
        return { success: true, message: [], data: 'info' in over ? over.info : INFO };
      }
      if (o.legacyAction === 's.getSignUpFormItems') {
        return { success: true, message: [], data: 'items' in over ? over.items : [ITEM] };
      }
      if ('submitThrowsRaw' in over) throw 'plain-string failure';
      if ('submitThrows' in over) throw new Error(over.submitThrows as string);
      return { success: true, message: [], data: { ok: 1 } };
    },
  );
  const pre = vi.spyOn(client, 'preProcessSignUp').mockResolvedValue(undefined);
  const del = vi.spyOn(client, 'deletePerson').mockResolvedValue(undefined);
  return { handlers, seen, pre, del };
}

/** claimSetup for the claim tests: the slot starts EMPTY unless a test says otherwise. */
function claimOnly(over: Record<string, unknown> = {}) {
  return claimSetup({ participantPages: [[]], ...over });
}

describe('signupgenius_claim_slot', () => {
  it('previews without writing on the first call, returning a confirmToken', async () => {
    const { handlers, seen, pre } = claimOnly();
    const out = parseText(await handlers.get('signupgenius_claim_slot')!(CLAIM, TOKEN_CTX));

    expect(out.status).toBe('confirmation-required');
    expect(out.dispatched).toBe(false);
    expect(typeof out.confirmToken).toBe('string');
    // The preview names the human-readable target, not only numeric ids.
    expect(out.preview.title).toBe('Chaperones');
    expect(out.preview.slot).toMatchObject({ label: 'Chaperone', availableBefore: 1 });
    expect(out.preview.signingUpAs).toBe('Pat Rivera <pat@example.com>');
    // Nothing that mutates state was called.
    expect(pre).not.toHaveBeenCalled();
    expect(seen.map((s) => s.action)).toEqual([
      's.getSignupInfo',
      's.getSignUpFormItems',
      'GET /member/profile',
    ]);
  });

  it('submits on the token round-trip, after PreProcessSignup', async () => {
    const { handlers, seen, pre } = claimOnly();
    const out = parseText(await confirmViaToken(handlers.get('signupgenius_claim_slot')!, CLAIM));

    expect(out.submitted).toBe(true);
    expect(pre).toHaveBeenCalledWith(PARTS.urlid);
    const submits = seen.filter((s) => s.action === 's.processSignUpFormHandler');
    expect(submits).toHaveLength(1);
    expect(submits[0].body).toMatchObject({ type: 'standard', siid: ['1762735186'] });
  });

  it('submits in one call when an elicitation-capable caller accepted the prompt', async () => {
    const { handlers, seen, pre } = claimOnly();
    const out = parseText(await handlers.get('signupgenius_claim_slot')!(CLAIM, ACCEPT_CTX));
    expect(out.submitted).toBe(true);
    expect(pre).toHaveBeenCalledWith(PARTS.urlid);
    expect(seen.some((s) => s.action === 's.processSignUpFormHandler')).toBe(true);
  });

  describe('confirmation gate (SEC-1)', () => {
    it('ignores a model-supplied confirm:true on the first call — nothing is submitted', async () => {
      // The old gate trusted `confirm: true`, so an over-eager or injected
      // model could claim a slot in one shot without any preview.
      const { handlers, seen, pre } = claimOnly();
      const out = parseText(
        await handlers.get('signupgenius_claim_slot')!({ ...CLAIM, confirm: true }, TOKEN_CTX),
      );
      expect(out.status).toBe('confirmation-required');
      expect(pre).not.toHaveBeenCalled();
      expect(seen.some((s) => s.action === 's.processSignUpFormHandler')).toBe(false);
    });

    it('asks an elicitation-capable caller instead of writing', async () => {
      const { handlers, seen, pre } = claimOnly();
      const res = (await handlers.get('signupgenius_claim_slot')!(CLAIM, ELICIT_CTX)) as unknown as {
        resultType?: string;
        inputRequests?: Record<string, unknown>;
      };
      expect(res.inputRequests).toHaveProperty('confirmation');
      expect(pre).not.toHaveBeenCalled();
      expect(seen.some((s) => s.action === 's.processSignUpFormHandler')).toBe(false);
    });

    it('writes nothing when the prompt is declined', async () => {
      const { handlers, seen, pre } = claimOnly();
      const out = parseText(await handlers.get('signupgenius_claim_slot')!(CLAIM, DECLINE_CTX));
      expect(out.cancelled).toBe(true);
      expect(pre).not.toHaveBeenCalled();
      expect(seen.some((s) => s.action === 's.processSignUpFormHandler')).toBe(false);
    });

    it('rejects a token replayed against different arguments (bound to the payload)', async () => {
      const { handlers, seen, pre } = claimOnly();
      const h = handlers.get('signupgenius_claim_slot')!;
      const phase1 = parseText(await h(CLAIM, TOKEN_CTX));
      const out = parseText(
        await h({ ...CLAIM, comment: 'something else', confirmToken: phase1.confirmToken }, TOKEN_CTX),
      );
      expect(out.error).toBe('DRAFT_CHANGED');
      expect(pre).not.toHaveBeenCalled();
      expect(seen.some((s) => s.action === 's.processSignUpFormHandler')).toBe(false);
    });

    it('rejects a token for a different slot', async () => {
      const { handlers, seen } = claimOnly();
      const h = handlers.get('signupgenius_claim_slot')!;
      const phase1 = parseText(await h(CLAIM, TOKEN_CTX));
      const out = parseText(
        await h({ ...CLAIM, slotitemid: 1762735187, confirmToken: phase1.confirmToken }, TOKEN_CTX),
      );
      // A different target is not "the same draft, edited" — it is refused outright.
      expect(out.error).toBe('TOKEN_INVALID');
      expect(seen.some((s) => s.action === 's.processSignUpFormHandler')).toBe(false);
    });

    it('refuses to reuse a spent token', async () => {
      const { handlers, seen } = claimOnly();
      const h = handlers.get('signupgenius_claim_slot')!;
      const phase1 = parseText(await h(CLAIM, TOKEN_CTX));
      await h({ ...CLAIM, confirmToken: phase1.confirmToken }, TOKEN_CTX);
      const again = parseText(await h({ ...CLAIM, confirmToken: phase1.confirmToken }, TOKEN_CTX));
      expect(again.error).toBe('TOKEN_REUSED');
      expect(seen.filter((s) => s.action === 's.processSignUpFormHandler')).toHaveLength(1);
    });

    it('refuses a token minted by another tool', async () => {
      const { handlers, seen } = claimOnly();
      const out = parseText(
        await handlers.get('signupgenius_claim_slot')!({ ...CLAIM, confirmToken: 'forged' }, TOKEN_CTX),
      );
      expect(out.error).toBe('TOKEN_INVALID');
      expect(seen.some((s) => s.action === 's.processSignUpFormHandler')).toBe(false);
    });
  });

  it('queries form items with a real slot-item id, not an empty selection', async () => {
    const { handlers, seen } = claimOnly();
    await handlers.get('signupgenius_claim_slot')!(CLAIM);
    const items = seen.find((s) => s.action === 's.getSignUpFormItems')!;
    // siid: 0 / "" / [] all mean "nothing selected" and return no rows.
    expect(items.body).toMatchObject({ listid: 62393618, siid: ['1762735186'] });
  });

  it('refuses an RSVP-style sheet and points at the right tool', async () => {
    const { handlers } = claimOnly({ info: { ...INFO, useRSVP: 1 } });
    await expect(handlers.get('signupgenius_claim_slot')!(CLAIM)).rejects.toThrow(
      /RSVP-style .* Use signupgenius_rsvp/s,
    );
  });

  it('refuses when the slot id no longer resolves', async () => {
    const { handlers } = claimOnly({ items: [] });
    await expect(handlers.get('signupgenius_claim_slot')!(CLAIM)).rejects.toThrow(
      /was not found/,
    );
  });

  it('refuses to overbook a slot', async () => {
    const { handlers } = claimOnly();
    await expect(
      handlers.get('signupgenius_claim_slot')!({ ...CLAIM, quantity: 3 }),
    ).rejects.toThrow(/only 1 spot\(s\) left but 3/);
  });

  it('allows a slot whose availability is unreported (unlimited rows)', async () => {
    // Coercing a missing AVAILABLEQTY to 0 made unlimited slots permanently
    // unclaimable, with an error that said the opposite of the truth.
    const { handlers } = claimOnly({ items: [{ ...ITEM, AVAILABLEQTY: undefined }] });
    const out = parseText(await handlers.get('signupgenius_claim_slot')!(CLAIM));
    expect(out.dispatched).toBe(false);
    expect(out.preview.slot.availableBefore).toBe('unlimited/unreported');
  });

  it('refuses when one slotitemid resolves to several form rows', async () => {
    const { handlers } = claimOnly({ items: [ITEM, { ...ITEM, SLOTITEMID: 999 }] });
    await expect(handlers.get('signupgenius_claim_slot')!(CLAIM)).rejects.toThrow(
      /resolved to 2 form rows/,
    );
  });

  it('treats a non-array items payload as "not found"', async () => {
    const { handlers } = claimOnly({ items: null });
    await expect(handlers.get('signupgenius_claim_slot')!(CLAIM)).rejects.toThrow(/was not found/);
  });

  it('handles a non-Error rejection value', async () => {
    const { handlers } = claimOnly({ submitThrowsRaw: true });
    await expect(
      handlers.get('signupgenius_claim_slot')!(CLAIM, ACCEPT_CTX),
    ).rejects.toThrow(/Slot claim failed: plain-string failure/);
  });

  it('attaches the custom-field hint to a THROWN server rejection', async () => {
    // The real client throws on a success:false envelope, so a
    // `if (!result.success)` check would be dead code and this guidance —
    // the most likely rejection — would never reach the caller.
    const { handlers } = claimOnly({
      submit: undefined,
      submitThrows: 'SignUpGenius error: key [PHONE] doesn’t exist',
    });
    await expect(
      handlers.get('signupgenius_claim_slot')!(CLAIM, ACCEPT_CTX),
    ).rejects.toThrow(/Slot claim failed.*PHONE.*customFields/s);
  });

  describe('sign-up identity (#706)', () => {
    const { firstname: _f, lastname: _l, email: _e, ...NO_IDENTITY } = CLAIM;
    const submitted = (seen: Array<{ action: string; body: unknown }>) =>
      seen.find((s) => s.action === 's.processSignUpFormHandler')!.body as Record<string, unknown>;

    it('defaults an omitted identity to the signed-in account', async () => {
      const { handlers, seen } = claimOnly();
      const h = handlers.get('signupgenius_claim_slot')!;
      const out = parseText(await h(NO_IDENTITY, TOKEN_CTX)).preview;
      expect(out.signingUpAs).toBe('Pat Rivera <pat@example.com>');
      expect(out.identity).toMatchObject({ source: 'account', account: 'Pat Rivera <pat@example.com>' });
      expect(out).not.toHaveProperty('identityDiffersFromAccount');
      // The identity is read once, shared with the duplicate check.
      expect(seen.filter((s) => s.action === 'GET /member/profile')).toHaveLength(1);

      await confirmViaToken(h, NO_IDENTITY);
      expect(submitted(seen)).toMatchObject({
        firstname: 'Pat',
        lastname: 'Rivera',
        email: 'pat@example.com',
        displayfirstname: 'Pat',
        displaylastname: 'Rivera',
      });
    });

    it('marks a supplied identity matching the account as supplied, without a warning', async () => {
      const { handlers } = claimOnly();
      const out = parseText(
        await handlers.get('signupgenius_claim_slot')!({ ...CLAIM, email: 'PAT@example.com' }),
      ).preview;
      expect(out.identity.source).toBe('supplied');
      expect(out).not.toHaveProperty('identityDiffersFromAccount');
    });

    it('flags — but does not block — a different identity, naming both', async () => {
      const { handlers, seen } = claimOnly();
      const h = handlers.get('signupgenius_claim_slot')!;
      const other = { ...NO_IDENTITY, firstname: 'Sam', email: 'sam@example.com' };
      const out = parseText(await h(other, TOKEN_CTX)).preview;
      expect(out.identityDiffersFromAccount).toBe(true);
      expect(out.identityNote).toMatch(/Sam Rivera <sam@example\.com>.*Pat Rivera <pat@example\.com>/s);
      expect(out.identity).toMatchObject({ source: 'mixed', supplied: ['firstname', 'email'] });

      const done = parseText(await confirmViaToken(h, other));
      expect(done.submitted).toBe(true);
      expect(submitted(seen)).toMatchObject({ firstname: 'Sam', email: 'sam@example.com' });
    });

    it('binds the token to the resolved identity — a preview for the account cannot submit another', async () => {
      const { handlers, seen, pre } = claimOnly();
      const h = handlers.get('signupgenius_claim_slot')!;
      const phase1 = parseText(await h(NO_IDENTITY, TOKEN_CTX));
      const out = parseText(
        await h({ ...NO_IDENTITY, email: 'sam@example.com', confirmToken: phase1.confirmToken }, TOKEN_CTX),
      );
      expect(out.error).toBe('DRAFT_CHANGED');
      expect(pre).not.toHaveBeenCalled();
      expect(seen.some((s) => s.action === 's.processSignUpFormHandler')).toBe(false);
    });

    it('refuses to default the identity when the profile cannot be read', async () => {
      const { handlers, pre } = claimOnly({ profile: { throws: true } });
      await expect(handlers.get('signupgenius_claim_slot')!(NO_IDENTITY)).rejects.toThrow(
        /Could not read firstname, lastname, email from your SignUpGenius profile/,
      );
      expect(pre).not.toHaveBeenCalled();
    });

    it('still accepts a fully supplied identity when the profile cannot be read, saying so', async () => {
      const { handlers } = claimOnly({ profile: { throws: true } });
      const out = parseText(await handlers.get('signupgenius_claim_slot')!(CLAIM)).preview;
      expect(out.identity.accountCheck).toMatch(/could not compare/);
      expect(out).not.toHaveProperty('identityDiffersFromAccount');
    });

    it('puts the mismatch in the elicitation prompt text', async () => {
      const { handlers } = claimOnly();
      const res = (await handlers.get('signupgenius_claim_slot')!(
        { ...CLAIM, firstname: 'Sam' },
        ELICIT_CTX,
      )) as unknown as { inputRequests: Record<string, { params?: { message?: string } }> };
      expect(JSON.stringify(res.inputRequests)).toMatch(/NOT the signed-in account/);
    });
  });

  describe('duplicate-entry guard (#234)', () => {
    const MINE_ROW = { firstname: 'Chris', lastname: 'Hall', myqty: 1, itemmemberid: 2000004, memberid: 4262737 };
    const OTHER_ROW = { firstname: 'Someone', lastname: 'Else', myqty: 1, itemmemberid: 2000005, memberid: 987654 };

    it('refuses to preview a claim the signed-in member already holds', async () => {
      const { handlers, pre } = claimOnly({ participantPages: [[OTHER_ROW, MINE_ROW]] });
      await expect(handlers.get('signupgenius_claim_slot')!(CLAIM)).rejects.toThrow(
        /already signed up.*item_member_id 2000004/s,
      );
      expect(pre).not.toHaveBeenCalled();
    });

    it('refuses a confirmed claim the member already holds, without submitting', async () => {
      const { handlers, pre, seen } = claimOnly({ participantPages: [[MINE_ROW]] });
      await expect(
        handlers.get('signupgenius_claim_slot')!(CLAIM, ACCEPT_CTX),
      ).rejects.toThrow(/already signed up/);
      expect(pre).not.toHaveBeenCalled();
      expect(seen.some((s) => s.action === 's.processSignUpFormHandler')).toBe(false);
    });

    it('is not tripped by other people on the slot', async () => {
      const { handlers } = claimOnly({ participantPages: [[OTHER_ROW]] });
      const out = parseText(await handlers.get('signupgenius_claim_slot')!(CLAIM)).preview;
      expect(out.duplicateCheck).toBe('no existing entry for the signed-in member on this slot');
    });

    it('proceeds but says so when the check cannot run (participants unavailable)', async () => {
      const { handlers } = claimOnly({ participantsThrow: true });
      const out = parseText(await handlers.get('signupgenius_claim_slot')!(CLAIM)).preview;
      expect(out.duplicateCheck).toMatch(/could not check/);
    });

    it('proceeds but says so when the member id cannot be resolved', async () => {
      const { handlers } = claimOnly({ profile: { data: {} } });
      const out = parseText(await handlers.get('signupgenius_claim_slot')!(CLAIM)).preview;
      expect(out.duplicateCheck).toMatch(/could not check/);
    });

    it('proceeds but says so when the profile lookup throws', async () => {
      const { handlers } = claimOnly({ profile: { throws: true } });
      const out = parseText(await handlers.get('signupgenius_claim_slot')!(CLAIM)).preview;
      expect(out.duplicateCheck).toMatch(/could not check/);
    });

    it('reports a non-Error participant failure verbatim', async () => {
      const { handlers } = claimOnly({ participantsThrowRaw: true });
      const out = parseText(await handlers.get('signupgenius_claim_slot')!(CLAIM)).preview;
      expect(out.duplicateCheck).toMatch(/participant lookup failed: participants down/);
    });

    it('reports a non-Error lookup failure verbatim', async () => {
      const { handlers } = claimOnly({ profile: { throwsRaw: true } });
      const out = parseText(await handlers.get('signupgenius_claim_slot')!(CLAIM)).preview;
      expect(out.duplicateCheck).toMatch(/profile lookup failed: profile down/);
    });

    it('after an ambiguous submit failure, reports a claim that DID land and says not to resend', async () => {
      // Server committed, but the response was lost: the re-read finds our entry.
      const { handlers } = claimOnly({
        participantPages: [[], [MINE_ROW]],
        submitThrows: 'SignUpGenius returned a non-JSON body',
      });
      const err = await handlers
        .get('signupgenius_claim_slot')!(CLAIM, ACCEPT_CTX)
        .then(() => new Error('expected a rejection'), (e: Error) => e);
      expect(err.message).toMatch(/IS now listed on the slot/);
      expect(err.message).toMatch(/do NOT resend/i);
      expect(err.message).not.toMatch(/resend with every required answer/);
    });

    it('after a failure it cannot re-check, warns to verify before resending', async () => {
      const { handlers } = claimOnly({
        participantsThrowAfter: 1,
        submitThrows: 'network reset',
      });
      const err = await handlers
        .get('signupgenius_claim_slot')!(CLAIM, ACCEPT_CTX)
        .then(() => new Error('expected a rejection'), (e: Error) => e);
      expect(err.message).toMatch(/Slot claim failed: network reset/);
      expect(err.message).toMatch(/could not confirm whether .* recorded/);
      expect(err.message).toMatch(/signupgenius_list_slots/);
    });

    it('after a clear field rejection it cannot re-check, still points at customFields', async () => {
      // A plain success:false rejection (e.g. a missing required answer) also
      // lands in the unknown branch when the re-read fails; the custom-fields
      // advice must survive alongside the verify-before-resend warning.
      const { handlers } = claimOnly({
        participantsThrowAfter: 1,
        submitThrows: "key [PHONE] doesn't exist",
      });
      const err = await handlers
        .get('signupgenius_claim_slot')!(CLAIM, ACCEPT_CTX)
        .then(() => new Error('expected a rejection'), (e: Error) => e);
      expect(err.message).toMatch(/could not confirm whether .* recorded/);
      expect(err.message).toMatch(/signupgenius_get_public_signup\.customFields/);
    });
  });
});

describe('signupgenius_release_slot', () => {
  const REL = { url: PARTS.urlid, itemMemberId: 2000004, slotitemid: 1762735194 };
  const MINE = { firstname: 'Chris', lastname: 'Hall', myqty: 1, itemmemberid: 2000004, memberid: 4262737 };

  it('previews without removing anything, naming who is being withdrawn', async () => {
    const { handlers, del } = claimSetup();
    const out = parseText(await handlers.get('signupgenius_release_slot')!(REL));
    expect(out.status).toBe('confirmation-required');
    expect(typeof out.confirmToken).toBe('string');
    expect(out.preview.withdrawing).toEqual({ name: 'Chris Hall', spots: 1 });
    expect(del).not.toHaveBeenCalled();
  });

  it('ignores a model-supplied confirm:true on the first call (SEC-1)', async () => {
    const { handlers, del } = claimSetup();
    const out = parseText(
      await handlers.get('signupgenius_release_slot')!({ ...REL, confirm: true }, TOKEN_CTX),
    );
    expect(out.status).toBe('confirmation-required');
    expect(del).not.toHaveBeenCalled();
  });

  it('withdraws on the token round-trip (SEC-1)', async () => {
    const { handlers, del } = claimSetup({ participantPages: [[MINE], [MINE], []] });
    const out = parseText(await confirmViaToken(handlers.get('signupgenius_release_slot')!, REL));
    expect(del).toHaveBeenCalledTimes(1);
    expect(del).toHaveBeenCalledWith(62393618, 2000004, 4262737);
    expect(out.submitted).toBe(true);
  });

  it('rejects a token replayed against a different entry (SEC-1)', async () => {
    const OTHER_MINE = { ...MINE, itemmemberid: 2000009 };
    const { handlers, del } = claimSetup({ participantPages: [[MINE, OTHER_MINE]] });
    const h = handlers.get('signupgenius_release_slot')!;
    const phase1 = parseText(await h(REL, TOKEN_CTX));
    const out = parseText(
      await h({ ...REL, itemMemberId: 2000009, confirmToken: phase1.confirmToken }, TOKEN_CTX),
    );
    expect(out.error).toBe('TOKEN_INVALID');
    expect(del).not.toHaveBeenCalled();
  });

  it('refuses an entry belonging to another participant, with NO memberId given', async () => {
    // The default path: memberId is optional, so resolving only OUR id left
    // itemMemberId completely unverified. list_slots publishes every
    // participant's item_member_id, so a mis-picked row must not delete a
    // stranger's sign-up.
    const { handlers, del } = claimSetup({
      participantPages: [
        [{ firstname: 'Someone', lastname: 'Else', myqty: 1, itemmemberid: 2000004, memberid: 987654 }],
      ],
    });
    await expect(handlers.get('signupgenius_release_slot')!(REL, ACCEPT_CTX)).rejects.toThrow(
      /belongs to another member, not the signed-in member/,
    );
    expect(del).not.toHaveBeenCalled();
    // …without echoing the stranger's stable member id back (PRIV-1).
    const err = await handlers.get('signupgenius_release_slot')!(REL).then(() => new Error('expected a rejection'), (e: Error) => e);
    expect(err.message).not.toMatch(/987654/);
  });

  it('refuses a guest entry that is not tied to a member account', async () => {
    const { handlers, del } = claimSetup({
      participantPages: [[{ nonmembername: 'Guest', myqty: 1, itemmemberid: 2000004, memberid: 0 }]],
    });
    await expect(handlers.get('signupgenius_release_slot')!(REL)).rejects.toThrow(
      /not tied to a member account/,
    );
    expect(del).not.toHaveBeenCalled();
  });

  it('refuses when the entry is not on that slot at all', async () => {
    const { handlers, del } = claimSetup({ participantPages: [[]] });
    await expect(handlers.get('signupgenius_release_slot')!(REL)).rejects.toThrow(
      /No sign-up entry 2000004 is listed on slot 1762735194/,
    );
    expect(del).not.toHaveBeenCalled();
  });

  it('still rejects an explicitly mismatched memberId before any lookup', async () => {
    const { handlers, del } = claimSetup();
    await expect(
      handlers.get('signupgenius_release_slot')!({ ...REL, memberId: 999999 }, ACCEPT_CTX),
    ).rejects.toThrow(/not the signed-in member/);
    expect(del).not.toHaveBeenCalled();
  });

  it('refuses when the signed-in member id cannot be determined', async () => {
    const { handlers, del } = claimSetup({ profile: { data: {} } });
    await expect(handlers.get('signupgenius_release_slot')!(REL)).rejects.toThrow(
      /cannot be verified/,
    );
    expect(del).not.toHaveBeenCalled();
  });

  it('accepts a profile that reports memberid instead of id', async () => {
    const { handlers } = claimSetup({ profile: { data: { memberid: 4262737 } } });
    const out = parseText(await handlers.get('signupgenius_release_slot')!(REL));
    expect(out.preview.memberId).toBe(4262737);
  });

  it('removes and verifies the entry disappeared', async () => {
    const { handlers, del } = claimSetup({ participantPages: [[MINE], []] });
    const out = JSON.parse(
      (await handlers.get('signupgenius_release_slot')!(REL, ACCEPT_CTX)).content[0].text,
    );
    expect(del).toHaveBeenCalledWith(62393618, 2000004, 4262737);
    expect(out.submitted).toBe(true);
    expect(out.verified).toMatch(/no longer listed/);
  });

  it('reports a still-listed entry without claiming nothing was removed', async () => {
    const { handlers } = claimSetup({ participantPages: [[MINE], [MINE]] });
    const err = await handlers
      .get('signupgenius_release_slot')!(REL, ACCEPT_CTX)
      .then(() => new Error('expected a rejection'), (e: Error) => e);
    expect(err.message).toMatch(/still listed on the slot/);
    // The delete reported success and the read-back may be stale, so the
    // message must not assert that nothing happened.
    expect(err.message).not.toMatch(/Nothing was removed/);
  });

  it('reports an unverifiable removal without failing it', async () => {
    const { handlers, del } = claimSetup({ participantsThrowAfter: 1 });
    const out = JSON.parse(
      (await handlers.get('signupgenius_release_slot')!(REL, ACCEPT_CTX)).content[0].text,
    );
    expect(del).toHaveBeenCalled();
    expect(out.submitted).toBe(true);
    expect(out.verified).toMatch(/could not re-check/);
  });

  it('surfaces a failed ownership lookup rather than deleting blind', async () => {
    const { handlers, del } = claimSetup({ participantsThrow: true });
    await expect(handlers.get('signupgenius_release_slot')!(REL)).rejects.toThrow(
      /participants unavailable/,
    );
    expect(del).not.toHaveBeenCalled();
  });
});
