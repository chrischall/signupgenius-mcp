import { defineFleetConfig } from '@chrischall/mcp-utils/test/vitest';

// tests/_setup.ts forces the session cache off and pins its path into a temp
// dir, so no test can reach the developer's real ~/.signupgenius-mcp.
export default defineFleetConfig({
  setupFiles: ['./tests/_setup.ts'],
  coverage100: true,
});
