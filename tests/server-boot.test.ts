import { join } from 'node:path';
import { defineServerBootSuite } from '@chrischall/mcp-utils/test';

// The npm bin boots with node_modules, and the .mcpb bundle boots alone
// without them — with no credentials, because config errors are deferred to
// tool-call time so a host's install-time tools/list succeeds.
defineServerBootSuite({
  root: join(import.meta.dirname, '..'),
  minTools: 15,
  mustInclude: ['signupgenius_healthcheck', 'signupgenius_get_public_signup', 'signupgenius_list_signedupfor'],
  blankEnv: ['SIGNUPGENIUS_USER_KEY', 'SIGNUPGENIUS_EMAIL', 'SIGNUPGENIUS_PASSWORD'],
});
