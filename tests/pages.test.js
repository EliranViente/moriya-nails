// The two pages (booking site and Moriya's dashboard) only point at files that
// exist, have no duplicate element ids, and the base-treatment prices written
// in index.html match the catalogue in js/treatments.js.
const { ROOT, read, loadBrowserScripts } = require('./helpers/sandbox');
const test   = require('node:test');
const assert = require('node:assert/strict');
const fs     = require('fs');
const path   = require('path');

const PAGES = ['index.html', 'admin.html'];
const isLocal = ref => ref && !/^(https?:|\/\/|#|mailto:|tel:|data:|javascript:)/i.test(ref);

for (const page of PAGES) {
  const html = read(page);

  test(`${page}: every local file it loads exists`, () => {
    const refs = [...html.matchAll(/\s(?:src|href)="([^"]*)"/g)].map(m => m[1]).filter(isLocal);
    assert.ok(refs.length > 3, `expected local files in ${page}`);
    const missing = refs
      .map(r => r.split(/[?#]/)[0].replace(/^\//, ''))
      .filter(r => r && !fs.existsSync(path.join(ROOT, r)));
    assert.deepEqual(missing, []);
  });

  test(`${page}: no element id is used twice`, () => {
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]);
    const dupes = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
    assert.deepEqual(dupes, []);
  });

  test(`${page}: loads the shared scripts before the page's own`, () => {
    const order = [...html.matchAll(/<script src="(js\/[\w-]+\.js|shared\/[\w-]+\.js)"/g)].map(m => m[1]);
    const main = page === 'index.html' ? 'js/app.js' : 'js/admin.js';
    ['js/auth.js', 'js/schedule.js', 'js/treatments.js', 'js/no-show.js'].forEach(dep => {
      assert.ok(order.includes(dep), `${page} does not load ${dep}`);
      assert.ok(order.indexOf(dep) < order.indexOf(main), `${dep} must load before ${main}`);
    });
  });
}

test('base-treatment prices and times in index.html match js/treatments.js', () => {
  const win = loadBrowserScripts(['js/treatments.js'], {
    MoriyaAuth: { sb: { from: () => ({ select: async () => ({ data: [], error: null }) }) } },
  });
  const html = read('index.html');
  const rows = [...html.matchAll(/class="base-treatment-row[^"]*"\s+data-id="([\w-]+)"\s+data-time="(\d+)"\s+data-price="(\d+)"/g)];
  assert.ok(rows.length >= 2, 'expected the base-treatment rows in index.html');
  rows.forEach(([, id, time, price]) => {
    const base = win.MoriyaTreatments.DEFAULTS.BASES.find(b => b.id === id);
    assert.ok(base, `index.html has base ${id} that js/treatments.js doesn't`);
    assert.equal(Number(time), base.time, `time of ${id} differs`);
    assert.equal(Number(price), base.price, `price of ${id} differs`);
  });
});
