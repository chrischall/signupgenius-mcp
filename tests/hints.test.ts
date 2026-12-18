import { describe, it, expect, beforeAll } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/server';
import {
  expectCanonicalReadContract,
  expectMintHintContract,
  listRegisteredTools,
  mintHintReport,
  type ListedTool,
} from '@chrischall/mcp-utils/test';
import { SignUpGeniusClient } from '../src/client.js';
import { registerUserTools } from '../src/tools/user.js';
import { registerHealthcheckTools } from '../src/tools/healthcheck.js';
import { registerGroupTools } from '../src/tools/groups.js';
import { registerSignUpTools } from '../src/tools/signups.js';
import { registerReportTools } from '../src/tools/reports.js';
import { registerPublicSignUpTool } from '../src/tools/public-signup.js';
import { registerSlotTools } from '../src/tools/slots.js';
import { registerRsvpTool } from '../src/tools/rsvp.js';
import { registerSlotWriteTools } from '../src/tools/slot-write.js';
import { sessionAccount } from './tools/_setup.js';

/**
 * Context-group hints (`_meta.mint`, mcp-host spec 2026-11-03 D4) as a host
 * sees them on tools/list. The host-contract rules are the shared kit's
 * (`expectMintHintContract`); the intent table below is this server's decision.
 * Session mode is the superset (rsvp, claim/release and the legacy listing
 * register only there).
 */
let tools: ListedTool[];
beforeAll(async () => {
  const client = new SignUpGeniusClient(sessionAccount);
  tools = await listRegisteredTools([
    (server: McpServer) => registerHealthcheckTools(server, client),
    (server: McpServer) => registerUserTools(server, client),
    (server: McpServer) => registerGroupTools(server, client),
    (server: McpServer) => registerSignUpTools(server, client),
    (server: McpServer) => registerReportTools(server, client),
    (server: McpServer) => registerPublicSignUpTool(server),
    (server: McpServer) => registerSlotTools(server),
    (server: McpServer) => registerRsvpTool(server, client),
    (server: McpServer) => registerSlotWriteTools(server, client),
  ]);
});

const mintOf = (name: string) =>
  (tools.find((t) => t.name === name)?._meta as { mint?: Record<string, unknown> } | undefined)?.mint;

/** The intent every tool declares — this table is the assertion. */
const EXPECTED_BY_INTENT: Record<string, string[]> = {
  lookup: [
    'signupgenius_get_group_member',
    'signupgenius_get_profile',
    'signupgenius_get_public_signup',
    'signupgenius_legacy_get_my_signups',
    'signupgenius_list_created_active',
    'signupgenius_list_created_all',
    'signupgenius_list_created_expired',
    'signupgenius_list_group_members',
    'signupgenius_list_groups',
    'signupgenius_list_slots',
    'signupgenius_report_all',
    'signupgenius_report_available',
    'signupgenius_report_filled',
  ],
  change: ['signupgenius_add_group_member', 'signupgenius_claim_slot', 'signupgenius_release_slot'],
  send: ['signupgenius_rsvp'],
  'whats-new': ['signupgenius_list_invited'],
  'whats-on': ['signupgenius_list_signedupfor'],
};

describe('_meta.mint', () => {
  it('meets the host contract: school domain, a hint on every tool but the healthcheck', () => {
    expectMintHintContract(tools, { prefix: 'signupgenius', domain: 'school' });
  });

  it('declares the intended intent on every tool', () => {
    const byIntent = mintHintReport(tools, { prefix: 'signupgenius' }).byIntent;
    const sorted = Object.fromEntries(Object.entries(byIntent).map(([k, v]) => [k, [...v].sort()]));
    expect(sorted).toEqual(EXPECTED_BY_INTENT);
  });

  it('the healthcheck joins no group', () => {
    expect(mintOf('signupgenius_healthcheck')).toBeUndefined();
  });

  it('at most one canonical read per intent: invitations for whats-new, my sign-ups for whats-on', () => {
    expect(mintHintReport(tools, { prefix: 'signupgenius' }).canonical.sort()).toEqual([
      'signupgenius_list_invited',
      'signupgenius_list_signedupfor',
    ]);
  });

  it('every canonical read has a recorded range decision', () => {
    expectCanonicalReadContract(tools, {
      // My sign-ups happen on days, so "this week" is a question about them.
      signupgenius_list_signedupfor: 'ranged',
      // Invitations are "what is new": the latest list, whatever the window.
      signupgenius_list_invited: 'standing',
    });
  });

  it('my sign-ups takes an optional start/end range; invitations takes none', () => {
    const inputs = (name: string) =>
      tools.find((t) => t.name === name)!.inputSchema as { properties: Record<string, unknown>; required?: string[] };
    expect(mintOf('signupgenius_list_signedupfor')?.when).toEqual({ start: 'start', end: 'end' });
    expect(Object.keys(inputs('signupgenius_list_signedupfor').properties).sort()).toEqual(['end', 'start', 'view']);
    expect(inputs('signupgenius_list_signedupfor').required ?? []).toEqual([]);
    expect(Object.keys(inputs('signupgenius_list_invited').properties)).toEqual(['view']);
  });

  it('a canonical read names no subject (the signed-in account is the person)', () => {
    for (const name of ['signupgenius_list_invited', 'signupgenius_list_signedupfor']) {
      expect(mintOf(name), name).not.toHaveProperty('subject');
    }
  });

  it('the canonical reads carry the words a person says', () => {
    expect(mintOf('signupgenius_list_signedupfor')?.aliases).toEqual(
      expect.arrayContaining(['signed up', 'volunteering']),
    );
    expect(mintOf('signupgenius_list_invited')?.aliases).toEqual(expect.arrayContaining(['invitations']));
  });
});
