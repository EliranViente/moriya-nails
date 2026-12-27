// shared/busy-range.js – turns Google Calendar busy times into Israel-clock
// minutes per day, and guards a booking against a slot taken meanwhile.
// Google is replaced by a plain function returning fixed busy intervals.
require('./helpers/sandbox');
const test   = require('node:test');
const assert = require('node:assert/strict');
const B      = require('../shared/busy-range');

const plain = x => JSON.parse(JSON.stringify(x));
const freebusy = list => async () => list;

test('parseRangeQuery accepts a day or a range and rejects bad input', () => {
  assert.deepEqual(B.parseRangeQuery({ date: '2027-01-10' }), { from: '2027-01-10', to: '2027-01-10', single: true });
  assert.deepEqual(B.parseRangeQuery({ from: '2027-01-01', to: '2027-02-01' }), { from: '2027-01-01', to: '2027-02-01', single: false });
  assert.ok(B.parseRangeQuery({ date: '10/01/2027' }).error);
  assert.ok(B.parseRangeQuery({}).error);
  assert.ok(B.parseRangeQuery({ from: '2027-02-01', to: '2027-01-01' }).error, 'to before from');
  assert.ok(B.parseRangeQuery({ from: '2027-01-01', to: '2027-06-01' }).error, 'range too long');
});

test('Israel offsets: +02:00 in winter, +03:00 in summer', () => {
  assert.equal(new Date(B.israelToEpochMs('2027-01-10', '10:00')).toISOString(), '2027-01-10T08:00:00.000Z');
  assert.equal(new Date(B.israelToEpochMs('2027-07-10', '10:00')).toISOString(), '2027-07-10T07:00:00.000Z');
});

test('busy times land on the right Israel day and minute', async () => {
  const byDate = await B.busyByDate('2027-01-10', '2027-01-11', freebusy([
    { start: '2027-01-10T08:00:00Z', end: '2027-01-10T09:30:00Z' },   // 10:00–11:30 Israel
  ]));
  assert.deepEqual(plain(byDate), {
    '2027-01-10': [{ start: 600, end: 690 }],
    '2027-01-11': [],
  });
});

test('an interval past midnight is split across both days', async () => {
  const byDate = await B.busyByDate('2027-01-10', '2027-01-11', freebusy([
    { start: '2027-01-10T21:00:00Z', end: '2027-01-10T23:00:00Z' },   // 23:00–01:00 Israel
  ]));
  assert.deepEqual(plain(byDate['2027-01-10']), [{ start: 1380, end: 1440 }]);
  assert.deepEqual(plain(byDate['2027-01-11']), [{ start: 0, end: 60 }]);
});

test('overlapping busy times are merged', async () => {
  const byDate = await B.busyByDate('2027-01-10', '2027-01-10', freebusy([
    { start: '2027-01-10T08:00:00Z', end: '2027-01-10T09:00:00Z' },
    { start: '2027-01-10T08:30:00Z', end: '2027-01-10T10:00:00Z' },
  ]));
  assert.deepEqual(plain(byDate['2027-01-10']), [{ start: 600, end: 720 }]);
});

test('findConflict catches an overlap and allows a free slot', async () => {
  const qf = freebusy([{ start: '2027-01-10T08:00:00Z', end: '2027-01-10T09:30:00Z' }]);  // 10:00–11:30
  assert.ok(await B.findConflict({ date: '2027-01-10', startMin: 660, endMin: 750, queryFreebusy: qf }));
  assert.equal(await B.findConflict({ date: '2027-01-10', startMin: 690, endMin: 780, queryFreebusy: qf }), null);
});

test('findConflict ignores the appointment\'s own slot when it is being moved', async () => {
  const qf = freebusy([{ start: '2027-01-10T08:00:00Z', end: '2027-01-10T09:30:00Z' }]);
  const ignore = { date: '2027-01-10', start: 600, end: 690 };
  assert.equal(await B.findConflict({ date: '2027-01-10', startMin: 630, endMin: 720, queryFreebusy: qf, ignore }), null);
});

test('of two bookings racing for one slot, the earlier one keeps it', async () => {
  const ev = (id, created) => ({
    id, created, start: { dateTime: '2027-01-10T10:00:00+02:00' }, end: { dateTime: '2027-01-10T11:30:00+02:00' },
  });
  const a = ev('a', '2027-01-01T10:00:00Z');
  const b = ev('b', '2027-01-01T10:00:01Z');
  const listEvents = async () => [a, b];
  const args = { date: '2027-01-10', startMin: 600, endMin: 690, listEvents };
  assert.equal(await B.lostSlotRace({ ...args, ours: a }), false);
  assert.equal(await B.lostSlotRace({ ...args, ours: b }), true);
});

test('a cancelled or "free" event does not win a race', async () => {
  const ours  = { id: 'b', created: '2027-01-01T10:00:01Z' };
  const other = extra => ({ id: 'a', created: '2027-01-01T10:00:00Z',
    start: { dateTime: '2027-01-10T10:00:00+02:00' }, end: { dateTime: '2027-01-10T11:30:00+02:00' }, ...extra });
  const args = { ours, date: '2027-01-10', startMin: 600, endMin: 690 };
  assert.equal(await B.lostSlotRace({ ...args, listEvents: async () => [other({ status: 'cancelled' })] }), false);
  assert.equal(await B.lostSlotRace({ ...args, listEvents: async () => [other({ transparency: 'transparent' })] }), false);
});
