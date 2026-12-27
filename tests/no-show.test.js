// js/no-show.js – which later appointment carries a no-show's fee.
const { loadBrowserScripts } = require('./helpers/sandbox');
const test   = require('node:test');
const assert = require('node:assert/strict');

const N = loadBrowserScripts(['js/no-show.js']).MoriyaNoShow;
const NOW = new Date('2027-01-15T12:00:00').getTime();
const appt = (id, date, status, extra = {}) => ({
  id, date, start_time: '10:00', duration_min: 90, status, total_price: 160, user_id: 'client-1', ...extra,
});

test('the next appointment after a no-show carries its fee', () => {
  const ns   = appt('ns', '2027-01-05', 'no_show', { no_show_at: '2027-01-05T13:00:00' });
  const next = appt('next', '2027-01-20', 'booked');
  const { carrierOf, unassigned } = N.allocate([ns, next], NOW);
  assert.equal(carrierOf.get('ns').id, 'next');
  assert.equal(unassigned.length, 0);
});

test('a cancelled appointment does not carry the fee; the one after it does', () => {
  const ns  = appt('ns', '2027-01-05', 'no_show', { no_show_at: '2027-01-05T13:00:00' });
  const c   = appt('c',  '2027-01-18', 'cancelled');
  const b   = appt('b',  '2027-01-25', 'booked');
  assert.equal(N.allocate([ns, c, b], NOW).carrierOf.get('ns').id, 'b');
});

test('with no later appointment the fee waits for the next booking', () => {
  const ns = appt('ns', '2027-01-05', 'no_show', { no_show_at: '2027-01-05T13:00:00' });
  assert.equal(N.allocate([ns], NOW).unassigned.length, 1);
});

test('an appointment held before Moriya marked the no-show does not swallow it', () => {
  const ns     = appt('ns',     '2027-01-05', 'no_show', { no_show_at: '2027-01-10T09:00:00' });
  const before = appt('before', '2027-01-08', 'done');
  const after  = appt('after',  '2027-01-20', 'booked');
  assert.equal(N.allocate([ns, before, after], NOW).carrierOf.get('ns').id, 'after');
});

test('fees of different clients never mix', () => {
  const ns    = appt('ns', '2027-01-05', 'no_show', { no_show_at: '2027-01-05T13:00:00' });
  const other = appt('o',  '2027-01-20', 'booked', { user_id: 'client-2' });
  assert.equal(N.allocate([ns, other], NOW).unassigned.length, 1);
});

test('a client without an account is matched by phone, in either format', () => {
  const ns   = appt('ns', '2027-01-05', 'no_show', { user_id: null, client_phone: '+972-52-1234567', no_show_at: '2027-01-05T13:00:00' });
  const next = appt('n',  '2027-01-20', 'booked',  { user_id: null, client_phone: '052-1234567' });
  assert.equal(N.allocate([ns, next], NOW).carrierOf.get('ns').id, 'n');
});

test('sumFees adds up the full prices', () => {
  assert.equal(N.sumFees([{ total_price: 160 }, { total_price: '140' }, {}]), 300);
});
