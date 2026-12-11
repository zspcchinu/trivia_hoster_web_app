'use strict';

// Guards license compatibility: this project is PolyForm Noncommercial, and every
// dependency must be under a license that allows that (see THIRD-PARTY-NOTICES.md).

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

// Permissive licenses: fine to use from a project under any license.
const PERMISSIVE = new Set(['MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'Apache-2.0']);
// Weak copyleft, allowed only for specific packages (libvips binaries used via sharp).
const LGPL_ALLOWED_PREFIX = '@img/sharp-';
// Packages whose package.json has no license field; verified by reading their LICENSE file.
const VERIFIED_MANUALLY = { 'xmlhttprequest-ssl': 'MIT' };

function packageName(lockPath) {
  return lockPath.slice(lockPath.lastIndexOf('node_modules/') + 'node_modules/'.length);
}

test('every dependency in package-lock.json has a compatible license', () => {
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  const problems = [];
  for (const [lockPath, info] of Object.entries(lock.packages)) {
    if (lockPath === '') continue;
    const name = packageName(lockPath);
    const expr = info.license || VERIFIED_MANUALLY[name];
    if (!expr) {
      problems.push(`${name}: no license recorded. Check its LICENSE file and add to VERIFIED_MANUALLY`);
      continue;
    }
    const parts = expr.replace(/[()]/g, '').split(/\s+AND\s+/);
    for (const id of parts) {
      if (PERMISSIVE.has(id)) continue;
      if (/^LGPL-3\.0(-or-later|-only)?$/.test(id) && name.startsWith(LGPL_ALLOWED_PREFIX)) continue;
      problems.push(`${name}: license "${id}" is not on the allowlist`);
    }
  }
  assert.deepStrictEqual(problems, [], 'Review these licenses:\n' + problems.join('\n'));
});

test('project license metadata is consistent', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.strictEqual(pkg.license, 'PolyForm-Noncommercial-1.0.0');
  const license = fs.readFileSync(path.join(ROOT, 'LICENSE.md'), 'utf8');
  assert.match(license, /# PolyForm Noncommercial License 1\.0\.0/);
  const notice = license.split('\n').find((l) => l.startsWith('Required Notice:'));
  assert.ok(notice, 'LICENSE.md needs a "Required Notice:" line');
  assert.doesNotMatch(notice, /<YOUR NAME>/, 'Fill in the copyright holder in LICENSE.md');
});
