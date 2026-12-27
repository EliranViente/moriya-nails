// The Netlify functions turn away malformed requests before touching Google,
// Supabase or email. No service is configured here, and none is reachable.
const { call } = require('./helpers/sandbox');
const test   = require('node:test');
const assert = require('node:assert/strict');

const book          = require('../netlify/functions/book').handler;
const busySlots     = require('../netlify/functions/busy-slots').handler;
const manageBooking = require('../netlify/functions/manage-booking').handler;
const deleteClient  = require('../netlify/functions/delete-client').handler;
const waitlist      = require('../netlify/functions/waitlist-notify').handler;

for (const [name, handler] of [['book', book], ['manage-booking', manageBooking], ['delete-client', deleteClient]]) {
  test(`${name}: only POST is accepted`, async () => {
    assert.equal((await call(handler, { httpMethod: 'GET' })).status, 405);
  });
  test(`${name}: broken JSON is refused`, async () => {
    assert.equal((await call(handler, { body: '{not json' })).status, 400);
  });
}

test('book: a booking without name, phone, date, time or duration is refused', async () => {
  const full = { date: '2030-01-10', time: '10:00', duration: 90, clientName: 'בדיקה', clientPhone: '0500000000' };
  for (const field of Object.keys(full)) {
    const body = { ...full };
    delete body[field];
    const res = await call(book, { body: JSON.stringify(body) });
    assert.equal(res.status, 400, `missing ${field}`);
  }
});

test('busy-slots: a bad date or range is refused', async () => {
  for (const q of [{}, { date: 'tomorrow' }, { from: '2027-02-01', to: '2027-01-01' }]) {
    const res = await call(busySlots, { httpMethod: 'GET', queryStringParameters: q });
    assert.equal(res.status, 400, JSON.stringify(q));
  }
});

test('manage-booking: an action is required, and an eventId for changes', async () => {
  assert.equal((await call(manageBooking, { body: '{}' })).status, 400);
  assert.equal((await call(manageBooking, { body: JSON.stringify({ action: 'cancel' }) })).status, 400);
});

test('delete-client: refuses outright without the service key', async () => {
  const res = await call(deleteClient, { body: JSON.stringify({ clientId: 'x' }) });
  assert.equal(res.status, 503);
});

test('waitlist-notify: never errors its caller', async () => {
  assert.equal((await call(waitlist, { httpMethod: 'GET' })).status, 200);
  assert.equal((await call(waitlist, { body: '{bad' })).status, 200);
  assert.equal((await call(waitlist, { body: JSON.stringify({ date: '2027-01-10' }) })).status, 200);
});
