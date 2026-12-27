// Every script parses, and every Netlify function loads and exports a handler.
// Catches the typo or half-finished edit that would break the live site.
const { ROOT } = require('./helpers/sandbox');
const test   = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('fs');
const path   = require('path');
const { spawnSync } = require('child_process');

const DIRS = ['js', 'shared', 'netlify/functions', 'server'];
const files = DIRS.flatMap(d => fs.readdirSync(path.join(ROOT, d))
  .filter(f => f.endsWith('.js'))
  .map(f => path.join(d, f)));

test('there are scripts to check', () => {
  assert.ok(files.length > 20, `only found ${files.length} scripts`);
});

for (const f of files) {
  test(`parses: ${f}`, () => {
    const r = spawnSync(process.execPath, ['--check', path.join(ROOT, f)], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  });
}

const functionsDir = path.join(ROOT, 'netlify/functions');
for (const f of fs.readdirSync(functionsDir).filter(n => n.endsWith('.js'))) {
  test(`loads and exports a handler: netlify/functions/${f}`, () => {
    const mod = require(path.join(functionsDir, f));
    assert.equal(typeof mod.handler, 'function');
  });
}
