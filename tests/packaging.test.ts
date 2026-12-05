import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { checkManifestRoster, checkPackaging, checkReleaseFiles, listBundleTools } from '@chrischall/mcp-utils/test';

const root = join(import.meta.dirname, '..');

describe('packaging', () => {
  it('package.json, plugin, .mcp.json, server.json and manifest.json pass the fleet publish checks', () => {
    expect(checkPackaging({ root })).toEqual([]);
  });

  it('every version-bearing file matches package.json and is registered with release-please', () => {
    expect(checkReleaseFiles({ root, versionFiles: ['src/index.ts'] })).toEqual([]);
  });

  it('manifest.json#tools names exactly the served tools', async () => {
    const registered = await listBundleTools({ root });
    expect(checkManifestRoster({ root, registered })).toEqual([]);
  }, 60_000);
});
