/**
 * @jest-environment node
 */
import { spawnSync } from 'node:child_process';

// Vercel's function loader cannot require() ES modules, although plain Node can.
// jsdom is not bundled by Next.js, so an ESM-only dependency of it (such as
// parse5 8) builds and passes everywhere else, then fails there on every request.
it('loads isomorphic-dompurify without require(esm) support', () => {
  const { status, stderr } = spawnSync(
    process.execPath,
    ['--no-experimental-require-module', '-e', "require('isomorphic-dompurify')"],
    { cwd: process.cwd(), encoding: 'utf8' },
  );

  expect(stderr).not.toContain('ERR_REQUIRE_ESM');
  expect(status).toBe(0);
});
