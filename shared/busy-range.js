/**
 * Busy intervals for a range of dates, grouped by Israel calendar day.
 * Shared by netlify/functions/busy-slots.js and the local dev server so both
 * answer /api/busy-slots identically.
 *
 * One request can now cover the whole booking window (`from`..`to`) instead of
 * one request per Friday: the calendar used to wait on 4–5 serverless calls
 * (each its own Google round trip) before it could draw a single day.
 *
 * The caller supplies `queryFreebusy(timeMin, timeMax)` → [{start, end}] (ISO
 * strings, as Google's freeBusy returns them), so this module stays free of
 * any Google client library.
 */
const TZ             = 'Asia/Jerusalem';
const DATE_RE        = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MIN        = 24 * 60;
const MAX_RANGE_DAYS = 100; // the client window is ~2 months; cap abuse
const CHUNK_DAYS     = 30;  // keep each freeBusy query well inside Google's limit

function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function daysBetween(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

// hourCycle h23 so midnight is 00, never "24" (which hour12:false can produce).
const localFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

// ISO instant → { date: 'YYYY-MM-DD', min: minutes since Israel midnight }
function toLocal(iso) {
  const p = {};
  localFmt.formatToParts(new Date(iso)).forEach(x => { p[x.type] = x.value; });
  return { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
}

// Reads ?date=YYYY-MM-DD (single day) or ?from=…&to=… (range).
// Returns { from, to, single } or { error }.
function parseRangeQuery(q) {
  q = q || {};
  if (q.date) {
    if (!DATE_RE.test(q.date)) return { error: 'Invalid date (YYYY-MM-DD)' };
    return { from: q.date, to: q.date, single: true };
  }
  if (!q.from || !q.to || !DATE_RE.test(q.from) || !DATE_RE.test(q.to)) {
    return { error: 'Missing or invalid date (YYYY-MM-DD), or from/to range' };
  }
  const span = daysBetween(q.from, q.to);
  if (span < 0)               return { error: '`to` is before `from`' };
  if (span > MAX_RANGE_DAYS)  return { error: `Range longer than ${MAX_RANGE_DAYS} days` };
  return { from: q.from, to: q.to, single: false };
}

function mergeIntervals(list) {
  const sorted = list.slice().sort((a, b) => a.start - b.start);
  const out = [];
  sorted.forEach(iv => {
    const last = out[out.length - 1];
    if (last && iv.start <= last.end) last.end = Math.max(last.end, iv.end);
    else out.push({ start: iv.start, end: iv.end });
  });
  return out;
}

/**
 * → { 'YYYY-MM-DD': [{start, end}] } for every date in from..to (empty array
 * when the day is free). Minutes are Israel wall-clock; an interval that runs
 * past midnight is split across the days it touches.
 */
async function busyByDate(from, to, queryFreebusy) {
  // Pad a day each side in UTC so the Israel day (UTC+2/+3) is fully covered
  // whatever the DST state; anything outside from..to is dropped below.
  const start = addDays(from, -1);
  const end   = addDays(to, 2);

  const chunks = [];
  for (let s = start; s < end; s = addDays(s, CHUNK_DAYS)) {
    const e = addDays(s, CHUNK_DAYS) < end ? addDays(s, CHUNK_DAYS) : end;
    chunks.push([`${s}T00:00:00Z`, `${e}T00:00:00Z`]);
  }
  const results = await Promise.all(chunks.map(([tMin, tMax]) => queryFreebusy(tMin, tMax)));

  const byDate = {};
  for (let d = from; d <= to; d = addDays(d, 1)) byDate[d] = [];
  const push = (date, s, e) => { if (byDate[date] && e > s) byDate[date].push({ start: s, end: e }); };

  results.flat().forEach(b => {
    const s = toLocal(b.start);
    const e = toLocal(b.end);
    if (s.date === e.date) { push(s.date, s.min, e.min); return; }
    push(s.date, s.min, DAY_MIN);
    for (let d = addDays(s.date, 1); d < e.date; d = addDays(d, 1)) push(d, 0, DAY_MIN);
    push(e.date, 0, e.min);
  });

  // Chunk edges can cut one Google interval in two — merge them back.
  Object.keys(byDate).forEach(d => { byDate[d] = mergeIntervals(byDate[d]); });
  return byDate;
}

/**
 * The busy interval a booking of `startMin`..`endMin` on `date` (Israel wall
 * clock) would overlap, or null when the time is still free. Same overlap rule
 * as the slot picker (js/schedule.js availableStarts), so any time the site
 * offered from a fresh read passes; it only trips when the calendar changed
 * after the client loaded her slots — someone else took the time meanwhile.
 * `ignore` ({date, start, end}) frees an appointment's own current slot when
 * it is being moved, like carveOwnAppointment() does in the browser.
 */
async function findConflict({ date, startMin, endMin, queryFreebusy, ignore }) {
  const byDate = await busyByDate(date, date, queryFreebusy);
  let busy = byDate[date] || [];
  if (ignore && ignore.date === date) {
    const out = [];
    busy.forEach(b => {
      if (ignore.end <= b.start || ignore.start >= b.end) { out.push(b); return; }
      if (ignore.start > b.start) out.push({ start: b.start, end: ignore.start });
      if (ignore.end < b.end)     out.push({ start: ignore.end, end: b.end });
    });
    busy = out;
  }
  return busy.find(b => startMin < b.end && endMin > b.start) || null;
}

// "HH:MM" (or "HH:MM:SS") → minutes.
function hhmmToMin(t) {
  const [h, m] = String(t).split(':').map(Number);
  return h * 60 + m;
}

// Israel wall-clock date + time → the exact instant (ms since epoch), with the
// real offset for that day (+02:00 in winter, +03:00 in summer). Guess the
// instant as if Israel were UTC, read what Israel's clock shows then, and
// shift by the difference; a second pass settles the guess across a DST change.
function israelToEpochMs(date, time) {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi]    = String(time).split(':').map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  let ms = wall;
  for (let i = 0; i < 2; i++) {
    const l = toLocal(new Date(ms).toISOString());
    const [ly, lmo, ld] = l.date.split('-').map(Number);
    const shown = Date.UTC(ly, lmo - 1, ld, 0, l.min);
    ms += wall - shown;
  }
  return ms;
}

// After inserting an event, did another booking for an overlapping time land
// first? The pre-insert check and the insert are two separate calls, so two
// clients submitting the same slot within a second can both pass the check;
// this second look lets exactly one of them keep it. `listEvents(timeMin,
// timeMax)` returns Google event objects overlapping that range. Our event
// loses to any overlapping busy event created before it (ties: lower id wins),
// so of two racing bookings the earlier one always survives.
async function lostSlotRace({ ours, date, startMin, endMin, listEvents }) {
  const pad = n => String(n).padStart(2, '0');
  const at  = m => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
  const timeMin = new Date(israelToEpochMs(date, at(startMin))).toISOString();
  const timeMax = new Date(israelToEpochMs(date, at(endMin))).toISOString();
  const events  = await listEvents(timeMin, timeMax);
  const ourCreated = Date.parse(ours.created || '') || Date.now();
  return events.some(e => {
    if (!e || e.id === ours.id || e.status === 'cancelled') return false;
    if (e.transparency === 'transparent') return false;       // "free" — not blocking
    if (!(e.start && e.start.dateTime && e.end && e.end.dateTime)) return false;
    const s = Date.parse(e.start.dateTime), en = Date.parse(e.end.dateTime);
    if (!(s < Date.parse(timeMax) && en > Date.parse(timeMin))) return false;
    const created = Date.parse(e.created || '') || 0;
    return created < ourCreated || (created === ourCreated && String(e.id) < String(ours.id));
  });
}

module.exports = { TZ, toLocal, parseRangeQuery, busyByDate, findConflict, hhmmToMin, israelToEpochMs, lostSlotRace };
