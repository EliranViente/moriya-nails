// netlify.toml and the home-screen manifest point at things that exist.
const { ROOT, read } = require('./helpers/sandbox');
const test   = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('fs');
const path   = require('path');

const toml = read('netlify.toml');
const exists = rel => fs.existsSync(path.join(ROOT, rel));

test('every /api route leads to a function that exists', () => {
  const targets = [...toml.matchAll(/to\s*=\s*"\/\.netlify\/functions\/([\w-]+)"/g)].map(m => m[1]);
  assert.ok(targets.length >= 5, 'expected the /api redirects in netlify.toml');
  targets.forEach(name => assert.ok(exists(`netlify/functions/${name}.js`), `missing function ${name}`));
});

test('every scheduled function exists and has a valid schedule', () => {
  const blocks = [...toml.matchAll(/\[functions\."([\w-]+)"\]\s*\n\s*schedule\s*=\s*"([^"]+)"/g)];
  assert.ok(blocks.length >= 3, 'expected the scheduled functions in netlify.toml');
  blocks.forEach(([, name, cron]) => {
    assert.ok(exists(`netlify/functions/${name}.js`), `missing scheduled function ${name}`);
    assert.equal(cron.trim().split(/\s+/).length, 5, `bad cron for ${name}: ${cron}`);
  });
});

test('the build runs the tests before publishing', () => {
  assert.match(toml, /\[build\][^[]*command\s*=\s*"npm test"/);
});

test('site.webmanifest is valid JSON and its icons exist', () => {
  const m = JSON.parse(read('site.webmanifest'));
  assert.ok(m.name || m.short_name, 'manifest has no name');
  (m.icons || []).forEach(icon => {
    const rel = icon.src.replace(/^\//, '').split('?')[0];
    assert.ok(exists(rel), `manifest icon missing: ${icon.src}`);
  });
});
