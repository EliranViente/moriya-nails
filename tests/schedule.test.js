// js/schedule.js – how a work day is sliced into bookable start times. The
// same file drives the booking page, Moriya's day view and the waitlist email.
require('./helpers/sandbox');
const test   = require('node:test');
const assert = require('node:assert/strict');
const S      = require('../js/schedule.js');

const at = hhmm => S.toMin(hhmm);
const FRIDAY_SUMMER = '2027-06-04';  // band 1
const FRIDAY_WINTER = '2027-01-08';  // band 4
const SUNDAY        = '2027-01-10';

test('toMin and fromMin are inverses', () => {
  assert.equal(S.toMin('09:30'), 570);
  assert.equal(S.toMin('09:30:00'), 570);
  assert.equal(S.fromMin(570), '09:30');
  assert.equal(S.fromMin(S.toMin('17:05')), '17:05');
});

test('every day of the year falls in exactly one Friday band', () => {
  for (let d = new Date(Date.UTC(2028, 0, 1)); d.getUTCFullYear() === 2028; d.setUTCDate(d.getUTCDate() + 1)) {
    const md = (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
    const hits = S.FRIDAY_BANDS.filter(b => b.ranges.some(([lo, hi]) => md >= lo && md <= hi));
    assert.equal(hits.length, 1, `${d.toISOString().slice(0, 10)} is in ${hits.length} bands`);
  }
});

test('a default Friday always ends by 17:15, and by 15:00 in deep winter', () => {
  S.FRIDAY_BANDS.forEach(b => b.open.forEach(w => assert.ok(w.end <= at('17:15'))));
  assert.equal(S.openWindows(FRIDAY_WINTER, S.readRows([]))[0].end, at('15:00'));
});

test('a weekday with no availability rows is closed', () => {
  assert.deepEqual(S.availableStarts(90, SUNDAY, S.readRows([]), []), []);
});

test('a closed row shuts a default Friday', () => {
  const day = S.readRows([{ kind: 'closed', start_time: '00:00', end_time: '00:00' }]);
  assert.deepEqual(S.availableStarts(60, FRIDAY_SUMMER, day, []), []);
});

test('an open window is sliced on the 90-minute grid', () => {
  const day = S.readRows([{ id: 1, kind: 'open', start_time: '09:00', end_time: '15:00' }]);
  assert.deepEqual(S.availableStarts(90, SUNDAY, day, []).map(S.fromMin), ['09:00', '10:30', '12:00', '13:30']);
});

test('a treatment must finish by the end of the window', () => {
  const day = S.readRows([{ id: 1, kind: 'open', start_time: '09:00', end_time: '12:00' }]);
  assert.deepEqual(S.availableStarts(120, SUNDAY, day, []).map(S.fromMin), ['09:00']);
});

test('a booking pushes the grid forward by its real length', () => {
  const day = S.readRows([{ id: 1, kind: 'open', start_time: '09:00', end_time: '15:00' }]);
  const busy = [{ start: at('09:00'), end: at('10:15') }];
  assert.deepEqual(S.availableStarts(90, SUNDAY, day, busy).map(S.fromMin), ['10:15', '11:45', '13:15']);
});

test('no start overlaps a booking or a block', () => {
  const day = S.readRows([
    { id: 1, kind: 'open',  start_time: '09:00', end_time: '17:00' },
    { id: 2, kind: 'block', start_time: '12:00', end_time: '13:00' },
  ]);
  const busy = [{ start: at('14:00'), end: at('15:30') }];
  const taken = [...busy, { start: at('12:00'), end: at('13:00') }];
  for (const dur of [30, 60, 90, 120, 150]) {
    S.availableStarts(dur, SUNDAY, day, busy).forEach(s => {
      taken.forEach(b => assert.ok(s + dur <= b.start || s >= b.end,
        `${dur} min at ${S.fromMin(s)} overlaps ${S.fromMin(b.start)}–${S.fromMin(b.end)}`));
    });
  }
});

test('nothing starts inside the summer Friday big break, or runs across it', () => {
  const day = S.readRows([]);
  const brk = S.dayBreaks(FRIDAY_SUMMER, day).big;
  assert.ok(brk, 'summer Friday should have a big break');
  for (const dur of [60, 90, 120]) {
    S.availableStarts(dur, FRIDAY_SUMMER, day, []).forEach(s => {
      assert.ok(!(s >= brk.start && s < brk.end), `starts inside the break at ${S.fromMin(s)}`);
      assert.ok(!(s < brk.start && s + dur > brk.end), `crosses the break at ${S.fromMin(s)}`);
    });
  }
});

test('starts that have already passed today are dropped', () => {
  const day = S.readRows([{ id: 1, kind: 'open', start_time: '09:00', end_time: '15:00' }]);
  assert.deepEqual(S.availableStarts(90, SUNDAY, day, [], at('11:00')).map(S.fromMin), ['12:00', '13:30']);
});

test('longestFit finds the longest treatment that still fits', () => {
  const day = S.readRows([{ id: 1, kind: 'open', start_time: '09:00', end_time: '10:00' }]);
  assert.equal(S.longestFit(90, 30, SUNDAY, day, []), 60);
  assert.equal(S.longestFit(90, 70, SUNDAY, day, []), 0);
});

test('the day view never hides an appointment booked outside working hours', () => {
  const day = S.readRows([{ id: 1, kind: 'open', start_time: '09:00', end_time: '12:00' }]);
  const busy = [{ key: 'a1', start: at('18:00'), end: at('19:00') }];
  const row = S.dayTimeline(SUNDAY, day, busy).find(i => i.key === 'a1');
  assert.ok(row && row.outside);
});
