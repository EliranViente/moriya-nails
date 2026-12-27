// Who may do what. Supabase is replaced by a fake that answers "who is behind
// this token" from a fixed list; nothing real is called.
const { call, fakeFetch, FAKE_SUPABASE } = require('./helpers/sandbox');
process.env.SUPABASE_URL = FAKE_SUPABASE;
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only-key';

const test   = require('node:test');
const assert = require('node:assert/strict');

const book          = require('../netlify/functions/book').handler;
const manageBooking = require('../netlify/functions/manage-booking').handler;
const deleteClient  = require('../netlify/functions/delete-client').handler;

const CLIENT = { id: 'client-1', email: 'client@example.com' };
const ADMIN  = { id: 'admin-1',  email: 'moriya681@gmail.com' };
const as = user => fakeFetch({ '/auth/v1/user': user ? { status: 200, json: user } : { status: 401, json: {} } });

const isoDate = ms => new Date(ms).toISOString().slice(0, 10);
const booking = date => JSON.stringify({
  date, time: '10:00', duration: 90, clientName: 'בדיקה', clientPhone: '0500000000', accessToken: 'tok',
});

test('book: a request with no valid session is refused', async () => {
  as(null);
  const res = await call(book, { body: booking(isoDate(Date.now() + 30 * 864e5)) });
  assert.equal(res.status, 401);
});

test('book: a client cannot book inside the 48-hour window directly', async () => {
  as(CLIENT);
  const res = await call(book, { body: booking(isoDate(Date.now() + 864e5)) });
  assert.equal(res.status, 403);
  assert.equal(res.body.error, 'too_soon_needs_approval');
});

test('manage-booking: the urgent-request email needs a logged-in client', async () => {
  as(null);
  const res = await call(manageBooking, { body: JSON.stringify({ action: 'notify-urgent', accessToken: 'bad' }) });
  assert.equal(res.status, 401);
});

test('manage-booking: rolling back an event needs a valid session', async () => {
  as(null);
  const res = await call(manageBooking, { body: JSON.stringify({ action: 'rollback', eventId: 'e1', accessToken: 'bad' }) });
  assert.equal(res.status, 403);
});

test('delete-client: only Moriya or Eliran may delete a client', async () => {
  as(CLIENT);
  const res = await call(deleteClient, { body: JSON.stringify({ clientId: 'someone', accessToken: 'tok' }) });
  assert.equal(res.status, 403);
});

test('delete-client: an admin cannot delete their own account', async () => {
  as(ADMIN);
  const res = await call(deleteClient, { body: JSON.stringify({ clientId: ADMIN.id, accessToken: 'tok' }) });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'cannot_delete_self');
});
