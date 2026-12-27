// js/treatments.js – the catalogue of treatments, times and prices that the
// booking page and the dashboard share. Loaded as the browser loads it, with
// the database overrides stubbed out (an empty list, or a fixed one).
const { loadBrowserScripts } = require('./helpers/sandbox');
const test   = require('node:test');
const assert = require('node:assert/strict');

const plain = x => JSON.parse(JSON.stringify(x));
function load(rows = []) {
  const win = loadBrowserScripts(['js/treatments.js'], {
    MoriyaAuth: { sb: { from: () => ({ select: async () => ({ data: rows, error: null }) }) } },
  });
  return win.MoriyaTreatments;
}

test('every treatment has a unique id, a name and a sane time and price', () => {
  const T = load();
  const ids = T.all().map(t => t.id);
  assert.equal(new Set(ids).size, ids.length, 'duplicate treatment id');
  T.all().forEach(t => {
    assert.ok(t.name, `${t.id} has no name`);
    assert.ok(Number.isFinite(t.time) && t.time >= 0 && t.time <= 240, `${t.id} time ${t.time}`);
    assert.ok(Number.isFinite(t.price) && t.price >= 0 && t.price <= 1000, `${t.id} price ${t.price}`);
  });
});

test('every foot treatment is booked as a separate treatment', () => {
  load().FEET.forEach(t => assert.equal(t.separate, true, t.id));
});

test('a quantity add-on multiplies time and price', () => {
  const T = load();
  const polygel = T.all().find(t => t.type === 'quantity');
  const s = T.toService(polygel, { count: 3 });
  assert.equal(s.time, polygel.time * 3);
  assert.equal(s.price, polygel.price * 3);
  assert.match(s.name, /\(×3\)$/);
});

test('services written to an appointment are matched back to the catalogue', () => {
  const T = load();
  const base = T.BASES[0];
  const qty  = T.all().find(t => t.type === 'quantity');
  const feet = T.FEET[0];
  const services = [T.toService(base), T.toService(qty, { count: 2 }), T.toService(feet), { name: 'משהו ידני' }];
  const m = T.matchServices(services);
  assert.equal(m.picked[base.id], true);
  assert.equal(m.qty[qty.id], 2);
  assert.equal(m.picked[feet.id], true);
  assert.deepEqual(plain(m.unmatched), [{ name: 'משהו ידני' }]);
});

test('a price set in the dashboard overrides the built-in price', async () => {
  const T = load([{ id: 'base-plain', kind: 'override', price: 150, time_min: 80 }]);
  await T.ready;
  const plainBase = T.BASES.find(b => b.id === 'base-plain');
  assert.equal(plainBase.price, 150);
  assert.equal(plainBase.time, 80);
  assert.equal(T.DEFAULTS.BASES.find(b => b.id === 'base-plain').price, 140, 'defaults stay untouched');
});

test('a treatment switched off in the dashboard disappears from the list', async () => {
  const T = load([{ id: 'toolkit', kind: 'override', active: false }]);
  await T.ready;
  assert.equal(T.all().some(t => t.id === 'toolkit'), false);
});

test('when the database is unreachable the built-in catalogue still loads', async () => {
  const win = loadBrowserScripts(['js/treatments.js'], {
    MoriyaAuth: { sb: { from: () => ({ select: async () => { throw new Error('offline'); } }) } },
    console: { ...console, warn: () => {} },
  });
  await win.MoriyaTreatments.ready;
  assert.ok(win.MoriyaTreatments.all().length > 5);
});
