import { describe, it, expect, beforeAll } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/server';
import { annotationProblems, listRegisteredTools, type ListedTool } from '@chrischall/mcp-utils/test';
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
 * Annotations as served on tools/list. Session mode is the superset: rsvp,
 * claim/release and the legacy listing register only there. The generic rules
 * (explicit booleans, every write declares destructiveHint, no destructive
 * read, open-world declared) are the shared kit's `annotationProblems`.
 */
let tools: ListedTool[];
beforeAll(async () => {
  const client = new SignUpGeniusClient(sessionAccount);
  tools = await listRegisteredTools([
    (server: McpServer) => registerUserTools(server, client),
    (server: McpServer) => registerHealthcheckTools(server, client),
    (server: McpServer) => registerGroupTools(server, client),
    (server: McpServer) => registerSignUpTools(server, client),
    (server: McpServer) => registerReportTools(server, client),
    (server: McpServer) => registerPublicSignUpTool(server),
    (server: McpServer) => registerSlotTools(server),
    (server: McpServer) => registerRsvpTool(server, client),
    (server: McpServer) => registerSlotWriteTools(server, client),
  ]);
});

describe('every tool is annotated truthfully', () => {
  it('registers the full surface (guards against a registrar being dropped here)', () => {
    expect(tools).toHaveLength(20);
  });

  it('meets the fleet annotation rules', () => {
    expect(annotationProblems(tools)).toEqual([]);
  });

  it('marks every tool open-world (each one calls signupgenius.com)', () => {
    expect(tools.filter((t) => t.annotations?.openWorldHint !== true).map((t) => t.name)).toEqual([]);
  });

  it('marks every write destructive — each reaches another person or has no inverse here', () => {
    // add_group_member puts a third party on the group's invitation list and
    // nothing here removes a member; rsvp and claim_slot write data the
    // organizer sees (and rsvp cannot be changed or withdrawn from here);
    // release_slot removes a real sign-up.
    const destructive = tools
      .filter((t) => t.annotations?.readOnlyHint === false && t.annotations?.destructiveHint === true)
      .map((t) => t.name)
      .sort();
    expect(destructive).toEqual([
      'signupgenius_add_group_member',
      'signupgenius_claim_slot',
      'signupgenius_release_slot',
      'signupgenius_rsvp',
    ]);
  });
});
