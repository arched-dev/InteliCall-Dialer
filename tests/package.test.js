import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

test('a missing icon cannot produce a successful release', (t) => {
  const root = mkdtempSync(join(import.meta.dirname, 'package-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const name of ['scripts', 'manifest.json', 'background.js', 'css', 'js', 'html']) {
    cpSync(name, join(root, name), { recursive: true });
  }
  mkdirSync(join(root, 'images'));
  for (const size of [16, 32, 48]) {
    const icon = `images/icon-${size}.png`;
    cpSync(icon, join(root, icon));
  }
  const result = spawnSync('sh', ['scripts/package.sh'], { cwd: root });
  assert.notEqual(result.status, 0);
});
