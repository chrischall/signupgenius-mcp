// Suite-wide guard: no test may touch the developer's real session cache.
//
// Two independent guards, deliberately belt-and-braces:
//   1. The cache is OFF before every test, and its path is pinned into a temp
//      dir, so even a test that turns the cache ON cannot reach $HOME.
//   2. The home tripwire asserts the OUTCOME: a client handed an injected env
//      bypasses every process.env guard and falls back to os.homedir(), so the
//      suite fails if ~/.signupgenius-mcp is created or written (and removes a
//      dir the suite created, so the next run does not trip on the debris).
import { isolateStateDir, installHomeLeakGuard } from '@chrischall/mcp-utils/test';

const { realHome } = isolateStateDir({
  prefix: 'sug-test-cache-',
  env: {
    SIGNUPGENIUS_SESSION_CACHE: 'false',
    SIGNUPGENIUS_SESSION_FILE: (dir) => `${dir}/session.json`,
  },
});
installHomeLeakGuard({ home: realHome, stateDirs: ['.signupgenius-mcp'], removeCreated: true });

// Requests are scripted in every suite, so the 250 ms spacing between them is
// switched off here; tests/http.test.ts turns it back on to pin it.
import { configurePacing } from '../src/http.js';

configurePacing({ minIntervalMs: 0 });
