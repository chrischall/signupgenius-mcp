import {
  createEnvSessionCache,
  credentialBinding,
  reportCacheWriteFailure as cacheWriteReporter,
  type PersistedCookieSession,
  type SyncStatePersistence,
} from '@chrischall/mcp-utils/session';
import { readEnvVar } from '@chrischall/mcp-utils';

/** The cookie session this server persists: the JWT plus its cookie header. */
export interface SugSessionRecord {
  accessToken: string;
  cookieHeader: string;
}

/** Guard the stored envelope: a session with both halves, and a login time. */
function isRecord(raw: unknown): raw is PersistedCookieSession<SugSessionRecord> {
  if (raw === null || typeof raw !== 'object') return false;
  const r = raw as Partial<PersistedCookieSession<SugSessionRecord>>;
  if (typeof r.sessionAt !== 'number') return false;
  const s = r.session as Partial<SugSessionRecord> | undefined;
  if (s === null || typeof s !== 'object') return false;
  return (
    typeof s.accessToken === 'string' &&
    s.accessToken !== '' &&
    typeof s.cookieHeader === 'string' &&
    s.cookieHeader !== ''
  );
}

/** Options for {@link createSessionCache}. */
export interface SessionCacheOptions {
  env?: NodeJS.ProcessEnv;
  /**
   * True when the client was given a `refreshSession` function — the fetchproxy
   * path, which re-reads a signed-in browser tab on every expiry.
   */
  browserBacked?: boolean;
}

/**
 * The session cache, or `null` when it must not be used.
 *
 * The SignUpGenius JWT lives about 30 minutes. A hosted child idles out after
 * ten, so caching it makes those restarts free; a session that HAS expired
 * costs exactly what it did before, because `isExpired` still catches it.
 *
 * The file is `SIGNUPGENIUS_SESSION_FILE`, else
 * `<MCP_DATA_DIR|HOME>/.signupgenius-mcp/session.json` (0600). It comes back
 * `null` when:
 *
 *  - `SIGNUPGENIUS_SESSION_CACHE=false` — the operator opted out;
 *  - **the fetchproxy path** — its session comes from a signed-in browser tab
 *    rather than a stored secret, so there is nothing stable to bind a record to;
 *  - **no email/password** — key mode mints no session at all.
 *
 * The record is bound (salted digest only) to the credentials that minted it,
 * so rotating either discards it.
 */
export function createSessionCache(
  opts: SessionCacheOptions = {},
): SyncStatePersistence<PersistedCookieSession<SugSessionRecord>> | null {
  if (opts.browserBacked === true) return null;
  const env = opts.env ?? process.env;
  return createEnvSessionCache<PersistedCookieSession<SugSessionRecord>>({
    env,
    envPrefix: 'SIGNUPGENIUS',
    subdir: '.signupgenius-mcp',
    boundTo: credentialBinding(
      'password',
      readEnvVar('SIGNUPGENIUS_EMAIL', { env }),
      readEnvVar('SIGNUPGENIUS_PASSWORD', { env }),
    ),
    validate: (raw) => (isRecord(raw) ? raw : null),
  });
}

/**
 * Report a cache write that failed (stderr only). Not fatal: the session is
 * re-mintable from the credentials, so a lost write costs the next start a login.
 */
export const reportCacheWriteFailure = cacheWriteReporter('signupgenius-mcp', { consequence: 'log in again' });
