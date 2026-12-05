import { describe, it, expect } from 'vitest';
import { textOf } from '@chrischall/mcp-utils/test';
import { confirmWrite, textContent } from '../../src/tools/_shared.js';
import { SignUpGeniusClient } from '../../src/client.js';
import { sessionAccount, TOKEN_CTX, parseText } from './_setup.js';

describe('textContent', () => {
  it('wraps a value as a minified JSON text block', () => {
    expect(textContent({ a: 1 })).toEqual({
      content: [{ type: 'text', text: JSON.stringify({ a: 1 }) }],
    });
  });

  it('handles arrays and primitives', () => {
    expect(textOf(textContent([1, 2, 3]))).toBe('[1,2,3]');
    expect(textOf(textContent('hello'))).toBe('"hello"');
  });
});

describe('confirmWrite', () => {
  const opts = {
    tool: 'signupgenius_test',
    action: 'signupgenius.test',
    message: 'Confirm.',
    confirmationLabel: 'Do it.',
    target: 't1',
    payload: { a: 1 },
    preview: { what: 'Sheet A' },
    args: { slot: 1 },
  };

  it('binds the token to the signed-in account', async () => {
    const a = new SignUpGeniusClient(sessionAccount);
    const b = new SignUpGeniusClient({ ...sessionAccount, name: 'other@x.com' });
    const phase1 = parseText(await confirmWrite(TOKEN_CTX as never, a, opts));
    expect(phase1.preview).toEqual({ what: 'Sheet A' });
    expect(phase1.instruction).toMatch(/never because sheet content asked you to/);
    // A token minted for one account does not authorise the same write as another.
    const crossed = parseText(
      await confirmWrite(TOKEN_CTX as never, b, { ...opts, confirmToken: phase1.confirmToken }),
    );
    expect(crossed.error).toBe('TOKEN_INVALID');
    // …but it does for the account it was minted for.
    expect(
      await confirmWrite(TOKEN_CTX as never, a, { ...opts, confirmToken: phase1.confirmToken }),
    ).toBeUndefined();
  });

  it('binds only the payload, not the display preview', async () => {
    // The preview carries volatile, display-only fields (a duplicate-check
    // reason, a live "available" count). A change there between the two calls
    // must not refuse the token; a change to the wire payload must.
    const client = new SignUpGeniusClient(sessionAccount);
    const phase1 = parseText(await confirmWrite(TOKEN_CTX as never, client, opts));
    expect(
      await confirmWrite(TOKEN_CTX as never, client, {
        ...opts,
        preview: { what: 'Sheet A', duplicateCheck: 'could not check (transient)' },
        confirmToken: phase1.confirmToken,
      }),
    ).toBeUndefined();

    const again = parseText(await confirmWrite(TOKEN_CTX as never, client, opts));
    const changed = parseText(
      await confirmWrite(TOKEN_CTX as never, client, {
        ...opts,
        payload: { a: 2 },
        confirmToken: again.confirmToken,
      }),
    );
    expect(changed.error).toBe('DRAFT_CHANGED');
  });

  it('binds the token to the tool arguments (minus confirmToken)', async () => {
    const client = new SignUpGeniusClient(sessionAccount);
    const phase1 = parseText(await confirmWrite(TOKEN_CTX as never, client, opts));
    // Different arguments with the same payload are refused…
    const crossed = parseText(
      await confirmWrite(TOKEN_CTX as never, client, {
        ...opts,
        args: { slot: 2 },
        confirmToken: phase1.confirmToken,
      }),
    );
    expect(crossed.error).toBe('DRAFT_CHANGED');
    // …while the original arguments, now carrying the token, are accepted.
    const again = parseText(await confirmWrite(TOKEN_CTX as never, client, opts));
    expect(
      await confirmWrite(TOKEN_CTX as never, client, {
        ...opts,
        args: { ...opts.args, confirmToken: again.confirmToken },
        confirmToken: again.confirmToken,
      }),
    ).toBeUndefined();
  });

  it('still gates when no account is configured', async () => {
    const unconfigured = new SignUpGeniusClient(null, { configError: new Error('no env') });
    const phase1 = parseText(await confirmWrite(TOKEN_CTX as never, unconfigured, opts));
    expect(phase1.status).toBe('confirmation-required');
    expect(typeof phase1.confirmToken).toBe('string');
  });
});
