// shared/calendar-text.js – how treatments read on Moriya's calendar event,
// and the HTML escaping that keeps client text out of her email's markup.
require('./helpers/sandbox');
const test   = require('node:test');
const assert = require('node:assert/strict');
const C      = require('../shared/calendar-text');

test('add-on options sharing a prefix are listed under it once', () => {
  assert.equal(
    C.joinServiceNames(['מניקור', 'קישוט – פרנץ׳', 'קישוט – אומברה']),
    'מניקור, קישוט – פרנץ׳, אומברה'
  );
});

test('separately booked treatments come last, after "בנוסף,"', () => {
  const title = C.serviceTitle([
    { name: 'לק ג\'ל ברגליים', separate: true },
    { name: 'מניקור' },
  ]);
  assert.equal(title, 'מניקור, בנוסף, לק ג\'ל ברגליים');
});

test('only separate treatments are listed without "בנוסף,"', () => {
  assert.equal(C.serviceTitle([{ name: 'לק ג\'ל ברגליים', separate: true }]), 'לק ג\'ל ברגליים');
});

test('detail lines carry the separate treatment\'s time and price', () => {
  const lines = C.serviceDetailLines([
    { name: 'מניקור' },
    { name: 'לק ג\'ל ברגליים', separate: true, time: 60, price: 160 },
  ]);
  assert.deepEqual(lines, ['מניקור', 'בנוסף, לק ג\'ל ברגליים (60 דק\' · 160 ₪)']);
});

test('escHtml neutralises markup from client text', () => {
  assert.equal(C.escHtml('<script>"x" & \'y\''), '&lt;script&gt;&quot;x&quot; &amp; &#39;y&#39;');
  assert.equal(C.escHtml(null), '');
});
