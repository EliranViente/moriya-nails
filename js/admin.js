/* ═══════════════════════════════════════════
   MORIYA NAILS – Admin Dashboard
   Stats, charts, availability & appointment management.
   Access is restricted to admin emails (see auth.js).
═══════════════════════════════════════════ */

const API_BASE = window.location.hostname === 'localhost'
  ? 'http://localhost:3001'
  : '';

// Each open working window is sliced into bookable appointments of this length.
const SLOT_LEN = 90; // minutes (1.5h)

// ─── Small helpers ────────────────────────────────────────────────────────────
const pad = n => String(n).padStart(2, '0');
const toMin = hhmm => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
const fromMin = m => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;

function todayStr() {
  const n = new Date();
  return `${n.getFullYear()}-${pad(n.getMonth() + 1)}-${pad(n.getDate())}`;
}
function dateStrOffset(days) {
  const n = new Date(); n.setDate(n.getDate() + days);
  return `${n.getFullYear()}-${pad(n.getMonth() + 1)}-${pad(n.getDate())}`;
}
function fmtDate(dateStr) {
  const [Y, M, D] = dateStr.split('-');
  return `${D}/${M}/${Y}`;
}
const HE_DOW = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
function dowLabel(dateStr) {
  const d = new Date(`${dateStr}T00:00:00`);
  return HE_DOW[d.getDay()];
}
function ils(n) { return Math.round(n).toLocaleString('he-IL') + ' ₪'; }

// Hebrew labels for the appointment statuses stored in the database.
const STATUS_HE = {
  booked: 'מאושר', done: 'בוצע', cancelled: 'בוטל', no_show: 'לא הגיעה',
  pending_urgent_approval: 'ממתין לאישור דחוף', rejected: 'נדחה',
};

// ─── WhatsApp reminders ───────────────────────────────────────────────────────
// Venue details echoed inside the reminder message.
// The studio's own address; VENUE_MAPS points to where to park.
const STUDIO_ADDR = 'גורדון 3 יהוד';
const VENUE_MAPS = 'https://www.google.com/maps/search/?api=1&query=%D7%99%D7%A2%D7%A7%D7%91%20%D7%91%D7%A8%20%D7%A1%D7%99%D7%9E%D7%A0%D7%98%D7%95%D7%91%2018%20%D7%99%D7%94%D7%95%D7%93';

// Normalize an Israeli phone (e.g. "050-123 4567") to WhatsApp's intl form "9725…".
function waPhone(raw) {
  const d = String(raw || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.startsWith('972')) return d;
  if (d.startsWith('0')) return '972' + d.slice(1);
  return '972' + d;
}

// Emojis are written as ASCII-only \u{…} escapes (not raw characters) so no
// editor, deploy tool, or proxy in the chain can re-encode and corrupt them —
// they were showing up as “�” in the delivered WhatsApp reminder. The runtime
// string is byte-for-byte identical to the literal emoji.
const EMO = {
  heart:    '\u{1F495}',                          // 💕
  polish:   '\u{1F485}\u{2728}',                  // 💅✨
  calendar: '\u{1F4C5}',                          // 📅
  clock:    '\u{23F0}',                           // ⏰
  facial:   '\u{1F486}\u{200D}\u{2640}\u{FE0F}',  // 💆‍♀️
  hourglass:'\u{23F3}',                           // ⏳
  money:    '\u{1F4B0}',                          // 💰
  pin:      '\u{1F4CD}',                          // 📍
  parking:  '\u{1F17F}\u{FE0F}',                  // 🅿️
  sparkH:   '\u{1F497}',                          // 💗
  star:     '\u{2B50}',                           // ⭐
};

// Opens the site's reviews section and its write/edit modal directly –
// see js/reviews.js's deep-link handling.
const SITE_URL = 'https://moriya-nails.netlify.app';
const REVIEW_LINK = `${SITE_URL}/?review=1#reviews`;

// What she pays at this appointment — including a no-show fee it carries.
function paymentLine(appt) {
  const fee = noShowFeeOn(appt);
  const own = Number(appt.total_price || 0);
  return fee
    ? `${EMO.money} לתשלום: ${ils(own + fee)} (כולל ${ils(fee)} על תור שלא התקיים)`
    : `${EMO.money} לתשלום: ${ils(own)}`;
}

// A warm, on-brand reminder message carrying the appointment's details.
function reminderText(appt) {
  const svc = (appt.services || []).map(s => s.name).join(' · ') || "מניקור לק ג'ל";
  const time = (appt.start_time || '').slice(0, 5);
  return [
    `שלום ${appt.client_name} ${EMO.heart}`,
    ``,
    `רק תזכורת קטנה לתור שלך ב-Moriya Nails ${EMO.polish}`,
    ``,
    `${EMO.calendar} ${dowLabel(appt.date)} · ${fmtDate(appt.date)}`,
    `${EMO.clock} ${time}`,
    `${EMO.facial} ${svc}`,
    `${EMO.hourglass} משך משוער: ${appt.duration_min} דק׳`,
    paymentLine(appt),
    ``,
    `${EMO.pin} כתובת: ${STUDIO_ADDR}`,
    `${EMO.parking} הגעה וחניה: ${VENUE_MAPS}`,
    ``,
    `${EMO.star} רוצה להשאיר חוות דעת על הטיפול שקיבלת? כרגע אפשר: ${REVIEW_LINK}`,
    ``,
    `מחכה לראות אותך ${EMO.sparkH}`,
  ].join('\n');
}

// Click-to-chat link that opens the admin's own WhatsApp with the message ready.
function waReminderLink(appt) {
  const phone = waPhone(appt.client_phone);
  if (!phone) return '';
  return `https://wa.me/${phone}?text=${encodeURIComponent(reminderText(appt))}`;
}

function sendReminder(id) {
  const appt = dash.appointments.find(a => String(a.id) === String(id));
  if (!appt) return;
  const url = waReminderLink(appt);
  if (!url) { alert('אין מספר טלפון תקין ללקוחה זו 🙈'); return; }
  window.open(url, '_blank', 'noopener');
}

// ─── "I changed your appointment" notices ─────────────────────────────────────
// Appointments Moriya moved, cancelled or declined during this session. Those
// are changes a client can't see coming, so they — and only they — offer a
// WhatsApp notice alongside the usual reminder, until the dashboard is reloaded.
const movedAppts     = new Set();
const cancelledAppts = new Set();
const rejectedAppts  = new Set();

function moveText(appt) {
  const svc = (appt.services || []).map(s => s.name).join(' · ') || "מניקור לק ג'ל";
  const time = (appt.start_time || '').slice(0, 5);
  return `${appt.client_name} אהובה, הזזתי את התור שלך ל${svc} ל-${fmtDate(appt.date)} בשעה ${time} ${EMO.heart}`;
}

function cancelNoticeText(appt) {
  const svc = (appt.services || []).map(s => s.name).join(' · ') || "מניקור לק ג'ל";
  const time = (appt.start_time || '').slice(0, 5);
  return `${appt.client_name} אהובה, ביטלתי את התור שלך ל${svc} ב-${fmtDate(appt.date)} בשעה ${time} ${EMO.heart}`;
}

// A request Moriya declined, or one that lost the auto-reject race to a
// competing request for the same slot (see adminApprove()).
function declineText(appt) {
  const time = (appt.start_time || '').slice(0, 5);
  return `${appt.client_name}, לצערי לא התאפשר לי לאשר את הבקשה שלך לתור ב-${fmtDate(appt.date)} בשעה ${time}. אשמח לראותך במועד אחר, תוכלי לבחור תור חדש באתר בכל עת ${EMO.heart}`;
}

// An urgent (<48h) request Moriya just approved — same shape as reminderText()
// (same details, venue, closing line), with only the opening line swapped to
// announce the approval instead of the usual "just a reminder" framing.
function approvedText(appt) {
  const svc = (appt.services || []).map(s => s.name).join(' · ') || "מניקור לק ג'ל";
  const time = (appt.start_time || '').slice(0, 5);
  return [
    `שלום ${appt.client_name} ${EMO.heart}`,
    ``,
    `התור שלך אושר ב-Moriya Nails ${EMO.polish}`,
    ``,
    `${EMO.calendar} ${dowLabel(appt.date)} · ${fmtDate(appt.date)}`,
    `${EMO.clock} ${time}`,
    `${EMO.facial} ${svc}`,
    `${EMO.hourglass} משך משוער: ${appt.duration_min} דק׳`,
    paymentLine(appt),
    ``,
    `${EMO.pin} כתובת: ${STUDIO_ADDR}`,
    `${EMO.parking} הגעה וחניה: ${VENUE_MAPS}`,
    ``,
    `מחכה לראות אותך ${EMO.sparkH}`,
  ].join('\n');
}

function waLink(appt, text) {
  const phone = waPhone(appt.client_phone);
  if (!phone) return '';
  return `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
}

function openNotice(id, build) {
  const appt = dash.appointments.find(a => String(a.id) === String(id));
  if (!appt) return;
  const url = waLink(appt, build(appt));
  if (!url) { alert('אין מספר טלפון תקין ללקוחה זו 🙈'); return; }
  window.open(url, '_blank', 'noopener');
}

const sendMoveNotice     = id => openNotice(id, moveText);
const sendCancelNotice   = id => openNotice(id, cancelNoticeText);
const sendDeclineNotice  = id => openNotice(id, declineText);
const sendApprovedNotice = id => openNotice(id, approvedText);

// ─── Waitlist (Phase 1) ────────────────────────────────────────────────────
// No slot is held for anyone — the message just tells her to hurry, since
// whoever books first through the normal flow gets it.
function waitlistNoticeText(w) {
  return [
    `שלום ${w.client_name} ${EMO.heart}`,
    ``,
    `התפנה תור ביום ${dowLabel(w.date)} ${fmtDate(w.date)} ב-Moriya Nails ${EMO.polish}`,
    ``,
    `כדאי למהר ולקבוע כדי להספיק את השעה הנוחה לך`,
    ``,
    SITE_URL,
  ].join('\n');
}

function sendWaitlistNotice(id) {
  const w = dash.waitlist.find(x => String(x.id) === String(id));
  if (!w) return;
  const url = waLink(w, waitlistNoticeText(w));
  if (!url) { alert('אין מספר טלפון תקין ללקוחה זו 🙈'); return; }
  window.open(url, '_blank', 'noopener');
}

// Offered the moment the cancellation goes through, while Moriya is still on it.
async function offerCancelNotice(appt) {
  if (!waPhone(appt.client_phone)) return;
  const send = await confirmDialog({
    icon:        '💬',
    title:       'להודיע ללקוחה?',
    message:     cancelNoticeText(appt),
    confirmText: 'שלחי בוואטסאפ',
    cancelText:  'לא עכשיו',
    tone:        'safe',
  });
  if (send) sendCancelNotice(appt.id);
}

// Offered right after an urgent request is declined (directly or via the
// auto-reject race in adminApprove()), while Moriya is still looking at it.
async function offerDeclineNotice(appt) {
  if (!waPhone(appt.client_phone)) return;
  const send = await confirmDialog({
    icon:        '💬',
    title:       'להודיע ללקוחה?',
    message:     declineText(appt),
    confirmText: 'שלחי בוואטסאפ',
    cancelText:  'לא עכשיו',
    tone:        'safe',
  });
  if (send) sendDeclineNotice(appt.id);
}

// Offered right after an urgent request is approved, while Moriya is still
// looking at it — mirrors offerDeclineNotice()/offerCancelNotice().
async function offerApprovedNotice(appt) {
  if (!waPhone(appt.client_phone)) return;
  const send = await confirmDialog({
    icon:        '💬',
    title:       'להודיע ללקוחה?',
    message:     approvedText(appt),
    confirmText: 'שלחי בוואטסאפ',
    cancelText:  'לא עכשיו',
    tone:        'safe',
  });
  if (send) sendApprovedNotice(appt.id);
}

async function getAccessToken() {
  try {
    const { data } = await MoriyaAuth.sb.auth.getSession();
    return (data && data.session && data.session.access_token) || null;
  } catch { return null; }
}

// ─── Auth gate ────────────────────────────────────────────────────────────────
function waitForAuth() {
  return new Promise(resolve => {
    if (window.MoriyaAuth && MoriyaAuth.ready) return resolve();
    const t = setInterval(() => {
      if (window.MoriyaAuth && MoriyaAuth.ready) { clearInterval(t); resolve(); }
    }, 60);
  });
}

async function bootstrap() {
  await waitForAuth();
  const gate = document.getElementById('admin-gate');
  const msg = document.getElementById('gate-msg');
  const actions = document.getElementById('gate-actions');

  if (!MoriyaAuth.isLoggedIn()) {
    msg.textContent = 'יש להתחבר כדי לגשת ללוח הניהול';
    actions.style.display = 'flex';
    actions.innerHTML = '<button class="admin-btn primary" id="gate-login">התחברות עם Google</button>';
    document.getElementById('gate-login').addEventListener('click', () => MoriyaAuth.signIn());
    return;
  }
  if (!MoriyaAuth.isAdmin()) {
    msg.textContent = 'אין לך הרשאת גישה ללוח הניהול 🔒';
    actions.style.display = 'flex';
    actions.innerHTML = '<a class="admin-btn ghost" href="index.html">← חזרה לאתר</a>';
    return;
  }

  // Authorized — reveal the dashboard.
  gate.style.display = 'none';
  document.getElementById('admin-app').style.display = 'block';
  document.getElementById('admin-who').textContent = `שלום ${MoriyaAuth.firstName() || ''} 👋`;
  document.getElementById('admin-logout').addEventListener('click', () => MoriyaAuth.signOut());

  initDashboard();
}

const HE_MONTHS = ['ינואר','פברואר','מרץ','אפריל','מאי','יוני','יולי','אוגוסט','ספטמבר','אוקטובר','נובמבר','דצמבר'];
const HE_DAY_NAMES = ["א'","ב'","ג'","ד'","ה'","ו'","ש'"];

// ─── Dashboard state ──────────────────────────────────────────────────────────
const dash = {
  appointments: [],   // all appointments (admin sees everything via RLS)
  clients: [],        // all client profiles (admin sees everything via RLS)
  clientsCount: 0,
  clientsQuery: '',   // live search filter for the clients table
  clientsEditing: false,  // edit mode: permissions and removal are live only while on
  treatments: [],      // raw rows from the `treatments` table (admin overrides/additions)
  tcEditing: false,    // treatment catalogue edit mode
  reviews: [],         // raw rows from the `reviews` table (client reviews, newest edit first)
  waitlist: [],        // active ('waiting') rows from the `waitlist` table
  chartMonth: null,  // 'YYYY-MM' shown in the charts section; null → this month
  apptFilter: 'upcoming',   // 'upcoming' | 'pending' | 'done' | 'all' | 'cancelled'
  apptWindow: 'all',        // upcoming time window: 'all' | '24h' | 'week' | 'month'
  charts: {},         // Chart.js instances
};

// Availability calendar state
let adminSelDate  = null;
let adminCalYear  = new Date().getFullYear();
let adminCalMonth = new Date().getMonth();
let dashDayRows   = [];   // raw availability rows for the selected day
let dashDay       = {};   // the selected day, as read by the shared schedule model

// Activates an appointment filter tab programmatically (not from a direct tab
// click) — shared by the ?pending=1 email-link handler below and the pending
// KPI tile's click handler in wireControls().
function activateApptFilter(filter) {
  dash.apptFilter = filter;
  document.querySelectorAll('#appt-filters .range-tab').forEach(t =>
    t.classList.toggle('active', t.dataset.filter === filter));
  const subfilters = document.getElementById('appt-subfilters');
  if (subfilters) subfilters.style.display = filter === 'upcoming' ? '' : 'none';
}

async function initDashboard() {
  // A link from the urgent-approval email (?pending=1) opens straight to the
  // pending-approvals list, so Moriya lands on it right after logging in.
  if (new URLSearchParams(location.search).get('pending') === '1') {
    activateApptFilter('pending');
  }
  // Same idea for the waitlist-match email (?waitlist=1) — jump straight to
  // the waitlist section, a standalone block rather than a filter tab.
  const jumpToWaitlist = new URLSearchParams(location.search).get('waitlist') === '1';

  await Promise.all([loadAppointments(), loadClients(), loadTreatments(), loadReviews(), loadWaitlist()]);
  renderKPIs();
  renderCharts();
  renderAppointments();
  renderClients();
  renderReviewsAdmin();
  renderTreatmentsEditor();
  renderWaitlist();
  if (jumpToWaitlist) document.getElementById('admin-waitlist')?.scrollIntoView();
  populateTimeSelects();
  wireAvailabilityEditor();
  wireControls();
  wireClientsControls();
  wireTreatmentsEditor();

  // Open on the day Moriya is most likely to be looking for: today when she is
  // working, otherwise the next day she has hours for.
  adminSelDate = await nextWorkDay(todayStr());
  const [y, m] = adminSelDate.split('-').map(Number);
  adminCalYear = y; adminCalMonth = m - 1;
  setEditorTime('start', '09:00');
  setEditorTime('end', '18:00');
  await renderAdminCalendar();
  selectAdminDate(adminSelDate);
}

function nextFridayStr() {
  const d = new Date();
  d.setDate(d.getDate() + ((5 - d.getDay() + 7) % 7 || 7));
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// The first day from `startStr` onwards with working hours — a Friday by
// default, or any day Moriya opened. A month's availability is read once and
// reused, so this costs one query in the ordinary case. If she has nothing on
// the books for months, fall back to the coming Friday.
async function nextWorkDay(startStr) {
  const d = new Date(`${startStr}T00:00:00`);
  const months = new Map();
  for (let i = 0; i < 120; i++) {
    const key = `${d.getFullYear()}-${d.getMonth()}`;
    if (!months.has(key)) months.set(key, await getMonthDayStates(d.getFullYear(), d.getMonth()));
    const dateStr = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    if (effectiveOpen(dateStr, months.get(key).get(dateStr)).length) return dateStr;
    d.setDate(d.getDate() + 1);
  }
  return nextFridayStr();
}

// ─── Availability calendar ────────────────────────────────────────────────────
// The per-day model itself lives in js/schedule.js, shared with the public site,
// so the day Moriya sees here is sliced exactly the way clients are offered it:
// Fridays open by default per FRIDAY_BANDS (hours, breaks and client count
// shift through the year so the day still ends well before Shabbat in winter),
// slots sit on a 90-min grid that real appointment lengths push forward, a
// fixed break that a long appointment may bite into, and (most of the year) a
// floating break that gets pushed later instead.
const isFridayStr = MoriyaSchedule.isFriday;

// The effective open windows for a day, applying the Friday default.
const effectiveOpen = MoriyaSchedule.openWindows;

// Group a month's availability rows by date → the shared day shape.
async function getMonthDayStates(year, month /* 0-based */) {
  const first   = `${year}-${pad(month + 1)}-01`;
  const lastNum = new Date(year, month + 1, 0).getDate();
  const last    = `${year}-${pad(month + 1)}-${pad(lastNum)}`;
  const byDate = new Map();
  try {
    const { data } = await MoriyaAuth.sb
      .from('availability').select('id,date,start_time,end_time,kind').gte('date', first).lte('date', last);
    const rowsByDate = new Map();
    (data || []).forEach(r => {
      if (!rowsByDate.has(r.date)) rowsByDate.set(r.date, []);
      rowsByDate.get(r.date).push(r);
    });
    rowsByDate.forEach((rows, date) => byDate.set(date, MoriyaSchedule.readRows(rows)));
  } catch (e) { /* defaults still apply */ }
  return byDate;
}

async function renderAdminCalendar() {
  const box   = document.getElementById('admin-cal-box');
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const states = await getMonthDayStates(adminCalYear, adminCalMonth);

  const firstDow    = new Date(adminCalYear, adminCalMonth, 1).getDay();
  const daysInMonth = new Date(adminCalYear, adminCalMonth + 1, 0).getDate();

  let html = `
    <div class="cal-header">
      <button class="cal-nav" id="admin-cal-prev">›</button>
      <h4>${HE_MONTHS[adminCalMonth]} ${adminCalYear}</h4>
      <button class="cal-nav" id="admin-cal-next">‹</button>
    </div>
    <div class="cal-grid">
      ${HE_DAY_NAMES.map(d => `<div class="cal-day-name">${d}</div>`).join('')}`;
  for (let i = 0; i < firstDow; i++) html += '<div class="cal-day empty"></div>';
  // The admin calendar itself is unlimited; days past the clients' rolling
  // window are still fully editable, just flagged as not-yet-offered.
  const horizonStr = MoriyaBooking.horizonStr();

  for (let day = 1; day <= daysInMonth; day++) {
    const d = new Date(adminCalYear, adminCalMonth, day);
    const dateStr = `${adminCalYear}-${pad(adminCalMonth + 1)}-${pad(day)}`;
    const isPast = d < today;
    const info = states.get(dateStr);
    let cls = 'cal-day';
    if (isPast) cls += ' past';
    else cls += ' friday-avail';                 // any non-past day is selectable
    if (dateStr === adminSelDate) cls += ' selected';
    if (info && info.closed) cls += ' is-closed';
    else if (effectiveOpen(dateStr, info).length) cls += ' has-windows';
    let title = '';
    if (!isPast && dateStr > horizonStr) {
      cls += ' beyond-horizon';
      title = ` title="ייפתח ללקוחות ב-${fmtDate(MoriyaBooking.visibleFrom(dateStr))}"`;
    }
    html += `<div class="${cls}" ${isPast ? '' : `data-date="${dateStr}"`}${title}>${day}</div>`;
  }
  html += '</div>';
  box.innerHTML = html;

  document.getElementById('admin-cal-prev').addEventListener('click', () => {
    adminCalMonth--; if (adminCalMonth < 0) { adminCalMonth = 11; adminCalYear--; } renderAdminCalendar();
  });
  document.getElementById('admin-cal-next').addEventListener('click', () => {
    adminCalMonth++; if (adminCalMonth > 11) { adminCalMonth = 0; adminCalYear++; } renderAdminCalendar();
  });
  box.querySelectorAll('.cal-day[data-date]').forEach(c =>
    c.addEventListener('click', () => selectAdminDate(c.dataset.date)));
}

function selectAdminDate(dateStr) {
  adminSelDate = dateStr;
  const sel = document.getElementById('avail-selected');
  if (sel) sel.textContent = `📅 ${dowLabel(dateStr)} · ${fmtDate(dateStr)}`;
  document.querySelectorAll('#admin-cal-box .cal-day').forEach(c => c.classList.remove('selected'));
  const cell = document.querySelector(`#admin-cal-box .cal-day[data-date="${dateStr}"]`);
  if (cell) cell.classList.add('selected');
  updateAvailPreview();
  loadDayWindows(dateStr);
}

// ─── Time selects (hour on the left, minutes on the right) ─────────────────────
function populateTimeSelects() {
  const hours = [];
  for (let h = 6; h <= 23; h++) hours.push(pad(h));
  const mins = ['00', '15', '30', '45'];
  // Moving a single appointment or a break is finer work than setting the day's
  // hours, so those pickers step by five minutes.
  const mins5 = [];
  for (let m = 0; m < 60; m += 5) mins5.push(pad(m));

  document.querySelectorAll('.ts-hour').forEach(sel => {
    sel.innerHTML = hours.map(h => `<option value="${h}">${h}</option>`).join('');
  });
  document.querySelectorAll('.ts-min').forEach(sel => {
    sel.innerHTML = mins.map(m => `<option value="${m}">${m}</option>`).join('');
  });
  document.querySelectorAll('.ts-min5').forEach(sel => {
    sel.innerHTML = mins5.map(m => `<option value="${m}">${m}</option>`).join('');
  });
}

// ─── Shared time-picker modal ─────────────────────────────────────────────────
// Used wherever the day view needs one time (moving a free slot) or a range
// (changing a break). `onSave` returns an error message to show, or null when
// it saved and the modal should close.
let tmSave = null;

function openTimeModal({ title, sub, hint, startLabel, endLabel, start, end, withEnd, onSave }) {
  const modal = document.getElementById('tm-modal');
  document.getElementById('tm-title').textContent = title;
  document.getElementById('tm-sub').innerHTML =
    `${sub || ''}${hint ? `<br/><span class="tm-hint">${hint}</span>` : ''}`;
  document.getElementById('tm-start-label').textContent = startLabel || 'משעה';
  document.getElementById('tm-end-label').textContent   = endLabel   || 'עד שעה';
  document.getElementById('tm-end-field').style.display = withEnd ? '' : 'none';

  setTimeSelect('tm-start', start);
  setTimeSelect('tm-end', typeof end === 'number' ? end : start + 15);

  const fb = document.getElementById('tm-feedback');
  fb.textContent = ''; fb.className = 'avail-feedback';

  tmSave = async () => {
    const s = readTimeSelect('tm-start');
    const e = withEnd ? readTimeSelect('tm-end') : null;
    const btn = document.getElementById('tm-save');
    btn.disabled = true; btn.textContent = 'שומרת…';
    const err = await onSave(s, e);
    btn.disabled = false; btn.textContent = 'שמירה';

    if (err === null) { closeTimeModal(); return; }
    fb.textContent = err || '';
    fb.className = err ? 'avail-feedback err' : 'avail-feedback';
  };

  modal.style.display = 'flex';
}

function closeTimeModal() {
  document.getElementById('tm-modal').style.display = 'none';
  tmSave = null;
}

function setTimeSelect(prefix, minutes) {
  // The hour list starts at 06:00 — keep the value inside what it offers.
  const m = Math.max(6 * 60, Math.min(23 * 60 + 55, Math.round(minutes / 5) * 5));
  document.getElementById(`${prefix}-h`).value = pad(Math.floor(m / 60));
  document.getElementById(`${prefix}-m`).value = pad(m % 60);
}

function readTimeSelect(prefix) {
  return toMin(`${document.getElementById(`${prefix}-h`).value}:${document.getElementById(`${prefix}-m`).value}`);
}
function getEditorTime(which) {
  return `${document.getElementById(`${which}-h`).value}:${document.getElementById(`${which}-m`).value}`;
}
function setEditorTime(which, hhmm) {
  const [h, m] = hhmm.split(':');
  const hs = document.getElementById(`${which}-h`);
  const ms = document.getElementById(`${which}-m`);
  if (hs) hs.value = h;
  if (ms) ms.value = m;
}

// ─── Data loading ─────────────────────────────────────────────────────────────
async function loadAppointments() {
  const { data, error } = await MoriyaAuth.sb
    .from('appointments')
    .select('*')
    .order('date', { ascending: true })
    .order('start_time', { ascending: true });
  if (error) { console.warn('loadAppointments:', error.message); dash.appointments = []; return; }
  dash.appointments = data || [];
}

// The admin's own overrides/additions on top of MoriyaTreatments.DEFAULTS – see
// js/treatments.js for how the client-facing site merges the same table in.
// Loaded as raw rows (not through MoriyaTreatments) because, unlike the booking
// page, this editor also needs to show a treatment Moriya has hidden.
async function loadTreatments() {
  const { data, error } = await MoriyaAuth.sb.from('treatments').select('*');
  if (error) { console.warn('loadTreatments:', error.message); dash.treatments = []; return; }
  dash.treatments = data || [];
}

// ═══════════════════════════════════════════════════════════════════════════
//  TREATMENT CATALOGUE EDITOR
//  What a client sees in step 1/1B of the booking page and in the קישוט
//  picker, editable here. js/treatments.js merges the same `treatments` rows
//  into MoriyaTreatments.DEFAULTS on the booking page itself – this builds the
//  same merge, except a hidden entry is kept (not dropped) so it can still be
//  shown, restored or permanently deleted.
// ═══════════════════════════════════════════════════════════════════════════

// One list per category (base / hand / feet / deco), each entry carrying its
// current effective emoji/name/desc/time/price/active plus `seeded` (built
// into the code vs added by Moriya) and the id/kind/section a save writes back to.
function catalogSections() {
  const D = MoriyaTreatments.DEFAULTS;
  const rows = dash.treatments || [];
  const overrideRow = id => rows.find(r => r.kind !== 'deco_option' && r.id === id);
  const decoRow     = id => rows.find(r => r.kind === 'deco_option' && r.id === id);

  function seededEntry(entry, row, kind, section) {
    return {
      id: entry.id, kind, section, seeded: true,
      emoji: (row && row.emoji != null) ? row.emoji : entry.emoji,
      name:  (row && row.name  != null) ? row.name  : entry.name,
      desc:  (row && row.desc  != null) ? row.desc  : (entry.desc || ''),
      time:  (row && row.time_min != null) ? Number(row.time_min) : entry.time,
      price: (row && row.price    != null) ? Number(row.price)    : entry.price,
      active: !row || row.active !== false,
    };
  }
  function customEntry(row, kind, section) {
    return {
      id: row.id, kind, section, seeded: false,
      emoji: row.emoji || '✨', name: row.name || '', desc: row.desc || '',
      time: Number(row.time_min) || 0, price: Number(row.price) || 0,
      active: row.active !== false,
    };
  }
  function plainSection(defaults, section) {
    const used = new Set(defaults.map(e => e.id));
    const seeded = defaults.map(e => seededEntry(e, overrideRow(e.id), 'override', section));
    const added  = rows
      .filter(r => r.kind === 'custom' && r.section === section && !used.has(r.id))
      .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
      .map(r => customEntry(r, 'custom', section));
    return [...seeded, ...added];
  }

  const decoUsed = new Set(D.decoOptions.map(o => o.id));
  const decoItems = [
    ...D.decoOptions.map(o => seededEntry(o, decoRow(o.id), 'deco_option', null)),
    ...rows.filter(r => r.kind === 'deco_option' && !decoUsed.has(r.id))
      .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
      .map(r => customEntry(r, 'deco_option', null)),
  ];

  return [
    { key: 'base', title: 'הטיפול הבסיסי',   addLabel: null,            items: plainSection(D.BASES, 'base') },
    { key: 'hand', title: 'תוספות לידיים',    addLabel: 'טיפול לידיים',  items: plainSection(D.HAND_EXTRAS, 'hand') },
    { key: 'feet', title: 'טיפולי רגליים',    addLabel: 'טיפול לרגליים', items: plainSection(D.FEET, 'feet') },
    { key: 'deco', title: 'אפשרויות קישוט',   addLabel: 'אפשרות קישוט',  items: decoItems },
  ];
}

function findTcEntry(id) {
  return catalogSections().flatMap(c => c.items).find(x => x.id === id);
}

function renderTreatmentsEditor() {
  const box = document.getElementById('tc-catalog');
  if (!box) return;
  const cats = catalogSections();
  const editing = dash.tcEditing;

  const sectionsHtml = cats.map(cat => {
    const visible = cat.items.filter(x => x.active);
    return `
      <div class="tc-section">
        <h3 class="tc-section-title">${cat.title}</h3>
        <div class="tc-list" data-cat="${cat.key}">${visible.map(x => tcCardHtml(x, editing)).join('')}</div>
        ${editing && cat.addLabel ? `<button type="button" class="tc-add-btn" data-cat="${cat.key}">+ הוספת ${cat.addLabel}</button>` : ''}
      </div>`;
  }).join('');

  const hidden = cats.flatMap(cat => cat.items.filter(x => !x.active));
  const hiddenHtml = hidden.length ? `
    <div class="tc-hidden-wrap" id="tc-hidden-wrap">
      <button type="button" class="tc-hidden-toggle" id="tc-hidden-toggle">טיפולים מוסתרים (${hidden.length}) ▾</button>
      <div class="tc-list tc-hidden-list" id="tc-hidden-list" hidden>${hidden.map(x => tcCardHtml(x, editing, true)).join('')}</div>
    </div>` : '';

  box.innerHTML = sectionsHtml + hiddenHtml;
  wireTreatmentCards(box);
}

// Deco's 6 built-in styles keep their name/emoji/desc fixed – see the
// decision this mirrors in js/treatments.js's mergeDecoOptions().
function tcCardHtml(entry, editing, isHidden = false) {
  const lockedText = entry.kind === 'deco_option' && entry.seeded;
  const attrs = `data-id="${escAttr(entry.id)}" data-kind="${entry.kind}" data-section="${entry.section || ''}"`;
  const numsView = `<span class="rx-nums"><span class="rx-time">${entry.time} דק'</span><span class="rx-price">${entry.price} ₪</span></span>`;

  if (!editing) {
    return `
      <div class="rx-row tc-card${isHidden ? ' is-hidden' : ''}" ${attrs}>
        <span class="rx-emoji">${escAttr(entry.emoji)}</span>
        <div class="rx-detail"><span class="rx-name">${escAttr(entry.name)}</span><span class="rx-desc">${escAttr(entry.desc || '')}</span></div>
        ${numsView}
      </div>`;
  }

  if (isHidden) {
    // A seeded (built-in) treatment lives in the code, not the database – its
    // row here only ever carries active:false, so there's nothing further a
    // "permanent delete" could remove. Only a treatment Moriya added herself
    // can be erased outright.
    return `
      <div class="rx-row tc-card is-hidden" ${attrs}>
        <span class="rx-emoji">${escAttr(entry.emoji)}</span>
        <div class="rx-detail"><span class="rx-name">${escAttr(entry.name)}</span><span class="rx-desc">${escAttr(entry.desc || '')}</span></div>
        ${numsView}
        <div class="tc-actions">
          <button type="button" class="tc-restore-btn" title="שחזור">↩️</button>
          ${!entry.seeded ? `<button type="button" class="tc-del-btn" title="מחיקה לצמיתות">🗑</button>` : ''}
        </div>
      </div>`;
  }

  return `
    <div class="rx-row tc-card" ${attrs}>
      <input class="tc-input tc-emoji-input" value="${escAttr(entry.emoji)}" maxlength="4" ${lockedText ? 'disabled' : ''} />
      <div class="rx-detail tc-detail-edit">
        <input class="tc-input tc-name-input" value="${escAttr(entry.name)}" placeholder="שם הטיפול" ${lockedText ? 'disabled' : ''} />
        <input class="tc-input tc-desc-input" value="${escAttr(entry.desc || '')}" placeholder="תיאור קצר (רשות)" ${lockedText ? 'disabled' : ''} />
      </div>
      <div class="tc-nums-edit">
        <label>דק' <input type="number" class="tc-input tc-time-input" value="${entry.time}" min="0" /></label>
        <label>₪ <input type="number" class="tc-input tc-price-input" value="${entry.price}" min="0" /></label>
      </div>
      <div class="tc-actions">
        <button type="button" class="tc-hide-btn" title="הסתרה">🙈</button>
        <button type="button" class="tc-del-btn" title="מחיקה לצמיתות">🗑</button>
      </div>
    </div>`;
}

function wireTreatmentsEditor() {
  document.getElementById('tc-edit-toggle')?.addEventListener('click', () => setTcEditing(!dash.tcEditing));
  document.getElementById('tc-edit-done')?.addEventListener('click', () => setTcEditing(false));
}

function setTcEditing(on) {
  dash.tcEditing = !!on;
  const banner = document.getElementById('tc-edit-banner');
  const label  = document.getElementById('tc-edit-label');
  if (banner) banner.hidden = !dash.tcEditing;
  if (label)  label.textContent = dash.tcEditing ? 'סיום עריכה' : 'עריכת הטיפולים';
  renderTreatmentsEditor();
}

// Re-wired on every render, exactly like the per-appointment service editor.
function wireTreatmentCards(box) {
  document.getElementById('tc-hidden-toggle')?.addEventListener('click', () => {
    const list = document.getElementById('tc-hidden-list');
    const btn  = document.getElementById('tc-hidden-toggle');
    if (!list || !btn) return;
    list.hidden = !list.hidden;
    btn.textContent = btn.textContent.replace(/[▾▴]$/, list.hidden ? '▾' : '▴');
  });

  box.querySelectorAll('.tc-add-btn').forEach(btn => {
    btn.addEventListener('click', () => openTcAddForm(btn.dataset.cat));
  });

  box.querySelectorAll('.tc-card').forEach(card => {
    const id      = card.dataset.id;
    const kind    = card.dataset.kind;
    const section = card.dataset.section || null;

    card.querySelectorAll('.tc-input').forEach(input => {
      input.addEventListener('blur', () => saveTcField(id, kind, section, tcFieldFromInput(input), input));
      if (input.type === 'number') input.addEventListener('keydown', e => { if (e.key === 'Enter') input.blur(); });
    });
    card.querySelector('.tc-hide-btn')?.addEventListener('click', () => hideTreatment(id, kind, section));
    card.querySelector('.tc-restore-btn')?.addEventListener('click', () => restoreTreatment(id, kind, section));
    card.querySelector('.tc-del-btn')?.addEventListener('click', () => deleteTreatmentPermanently(id));
  });
}

function tcFieldFromInput(input) {
  if (input.classList.contains('tc-emoji-input')) return 'emoji';
  if (input.classList.contains('tc-name-input'))  return 'name';
  if (input.classList.contains('tc-desc-input'))  return 'desc';
  if (input.classList.contains('tc-time-input'))  return 'time_min';
  if (input.classList.contains('tc-price-input')) return 'price';
  return null;
}

// Writes one changed field straight to its row. Supabase's upsert only touches
// the columns it's given, so this never clobbers whatever else the row already
// carries – no need to resend the rest of the entry just to change one field.
async function saveTcField(id, kind, section, field, input) {
  if (!field) return;
  let value = input.value;
  if (field === 'time_min' || field === 'price') {
    value = Math.max(0, Number(value) || 0);
    input.value = value;
  } else {
    value = value.trim();
  }
  const patch = { id, kind, [field]: value };
  if (kind === 'custom' && section) patch.section = section;
  const { error } = await MoriyaAuth.sb.from('treatments').upsert(patch);
  if (error) { alert('שגיאה בשמירה: ' + error.message); return; }
  await loadTreatments();
}

async function setTcActive(id, kind, section, active) {
  const patch = { id, kind, active };
  if (kind === 'custom' && section) patch.section = section;
  const { error } = await MoriyaAuth.sb.from('treatments').upsert(patch);
  if (error) { alert('שגיאה בשמירה: ' + error.message); return false; }
  // The caller re-renders right after this resolves – without reloading here
  // first, that render would still be reading the pre-hide/restore snapshot
  // and the card would look unchanged even though the write went through.
  await loadTreatments();
  return true;
}

// Future, still-occupying appointments whose services list this treatment's
// current name – the same {name,separate} match matchServices() elsewhere
// uses to map a saved service back onto a catalogue entry.
function futureBookingsFor(entry) {
  const today = todayStr();
  const isFeet = entry.section === 'feet';
  return dash.appointments.filter(a =>
    a.date >= today && occupiesSlot(a) &&
    (a.services || []).some(s => s.name === entry.name && !!s.separate === isFeet));
}

function confirmTreatmentConflict(appts, action) {
  const items = appts
    .map(a => `<li>👤 ${escAttr(a.client_name)} — ${a.date} בשעה ${a.start_time.slice(0, 5)}</li>`)
    .join('');
  return confirmDialog({
    icon:        '⚠️',
    title:       'שימי לב — יש כבר תורים עם הטיפול הזה',
    message:     'ללקוחות הבאות כבר נקבע תור שכולל את הטיפול הזה. התורים עצמם לא ישתנו או יבוטלו.',
    html:        `<ul>${items}</ul>`,
    confirmText: `${action} בכל זאת`,
    cancelText:  'חזרה',
    tone:        'danger',
  });
}

async function hideTreatment(id, kind, section) {
  const entry = findTcEntry(id);
  if (!entry) return;
  const conflicts = futureBookingsFor(entry);
  const ok = conflicts.length
    ? await confirmTreatmentConflict(conflicts, 'להסתיר')
    : await confirmDialog({
        icon: '🙈', title: 'להסתיר את הטיפול?',
        message: 'הטיפול ייעלם מהאתר ללקוחות חדשות. אפשר לשחזר אותו בכל שלב מ"טיפולים מוסתרים" למטה.',
        confirmText: 'כן, הסתירי', cancelText: 'חזרה', tone: 'danger',
      });
  if (!ok) return;
  if (await setTcActive(id, kind, section, false)) renderTreatmentsEditor();
}

async function restoreTreatment(id, kind, section) {
  if (await setTcActive(id, kind, section, true)) renderTreatmentsEditor();
}

async function deleteTreatmentPermanently(id) {
  const entry = findTcEntry(id);
  if (!entry) return;
  const conflicts = futureBookingsFor(entry);
  const ok = conflicts.length
    ? await confirmTreatmentConflict(conflicts, 'למחוק')
    : await confirmDialog({
        icon: '🗑️', title: 'למחוק את הטיפול לצמיתות?',
        message: 'לא ניתן לשחזר אחרי מחיקה. תורים שכבר נקבעו עם הטיפול הזה לא יושפעו.',
        confirmText: 'כן, מחקי', cancelText: 'חזרה', tone: 'danger',
      });
  if (!ok) return;
  const { error } = await MoriyaAuth.sb.from('treatments').delete().eq('id', id);
  if (error) { alert('שגיאה במחיקה: ' + error.message); return; }
  await loadTreatments();
  renderTreatmentsEditor();
}

function openTcAddForm(catKey) {
  const list = document.querySelector(`.tc-list[data-cat="${catKey}"]`);
  if (!list || list.querySelector('.tc-new-card')) return;
  const section = catKey === 'deco' ? null : catKey;
  const kind    = catKey === 'deco' ? 'deco_option' : 'custom';

  const card = document.createElement('div');
  card.className = 'rx-row tc-card tc-new-card';
  card.innerHTML = `
    <input class="tc-input tc-emoji-input" placeholder="🙂" maxlength="4" />
    <div class="rx-detail tc-detail-edit">
      <input class="tc-input tc-name-input" placeholder="שם הטיפול" />
      <input class="tc-input tc-desc-input" placeholder="תיאור קצר (רשות)" />
    </div>
    <div class="tc-nums-edit">
      <label>דק' <input type="number" class="tc-input tc-time-input" value="0" min="0" /></label>
      <label>₪ <input type="number" class="tc-input tc-price-input" value="0" min="0" /></label>
    </div>
    <button type="button" class="admin-btn primary tc-save-new-btn">הוספה</button>`;
  list.appendChild(card);
  card.querySelector('.tc-name-input')?.focus();
  card.querySelector('.tc-save-new-btn').addEventListener('click', () => saveNewTreatment(card, kind, section));
}

async function saveNewTreatment(card, kind, section) {
  const nameInput = card.querySelector('.tc-name-input');
  const name = nameInput.value.trim();
  if (!name) { nameInput.focus(); return; }
  const row = {
    id: window.crypto?.randomUUID ? crypto.randomUUID() : `custom-${Date.now()}`,
    kind, section,
    emoji: card.querySelector('.tc-emoji-input').value.trim() || '✨',
    name,
    desc: card.querySelector('.tc-desc-input').value.trim(),
    time_min: Math.max(0, Number(card.querySelector('.tc-time-input').value) || 0),
    price: Math.max(0, Number(card.querySelector('.tc-price-input').value) || 0),
    active: true,
    // One past whatever else already sits in this list, so a new treatment
    // appends at the end. sort_order is a plain int column – Date.now() (a
    // millisecond timestamp) overflows it, unlike this small counter.
    sort_order: 1 + Math.max(0, ...dash.treatments
      .filter(r => r.kind === kind && (kind !== 'custom' || r.section === section))
      .map(r => r.sort_order || 0)),
  };
  const { error } = await MoriyaAuth.sb.from('treatments').insert(row);
  if (error) { alert('שגיאה בהוספה: ' + error.message); return; }
  await loadTreatments();
  renderTreatmentsEditor();
}

async function loadClients() {
  const cols = 'id, full_name, phone, email, last_appointment, last_login, created_at, feet_gel_allowed';
  // Newest sign-ups on top, the longest-standing clients at the bottom.
  const query = select => MoriyaAuth.sb.from('profiles').select(select)
    .order('created_at', { ascending: false, nullsFirst: false });
  let { data, error } = await query(cols + ', policy_accepted_at');
  // policy_accepted_at isn't in the database until schema.sql is re-run:
  // show the list without it rather than an empty one.
  if (error && error.code === '42703') ({ data, error } = await query(cols));
  if (error) { console.warn('loadClients:', error.message); dash.clients = []; }
  else dash.clients = data || [];
  dash.clientsCount = dash.clients.length;
}

// ═══════════════════════════════════════════════════════════════════════════
//  REVIEWS MODERATION
//  General reviews clients leave about the salon/treatment (not tied to a
//  specific appointment – see the `reviews` table in supabase/schema.sql).
//  Hiding sets status='hidden' (reversible); delete removes the row for good.
// ═══════════════════════════════════════════════════════════════════════════

async function loadReviews() {
  const { data, error } = await MoriyaAuth.sb
    .from('reviews')
    .select('id, client_name, rating, body, status, updated_at')
    .order('updated_at', { ascending: false });
  if (error) { console.warn('loadReviews:', error.message); dash.reviews = []; return; }
  dash.reviews = data || [];
}

async function loadWaitlist() {
  const { data, error } = await MoriyaAuth.sb
    .from('waitlist')
    .select('*')
    .eq('status', 'waiting')
    .order('date', { ascending: true })
    .order('created_at', { ascending: true });
  if (error) { console.warn('loadWaitlist:', error.message); dash.waitlist = []; return; }
  dash.waitlist = data || [];
}

// The shortest treatment on the booking menu (the base manicure) — any
// opening at least this long counts as "a slot is free" for the date.
const WL_BASE_MIN = 75;

// Where a waiter stands against the day: her treatment fits (and from when),
// or how many minutes short the best opening is. Empty when nothing is open,
// or for a row saved before the waitlist recorded what she asked for.
function waiterFitNote(w, date, day, busy) {
  const need = Number(w.duration_min);
  if (!need) return '';
  const fits = MoriyaSchedule.availableStarts(need, date, day, busy);
  const first = (w.client_name || '').trim().split(/\s+/)[0] || 'הלקוחה';
  if (fits.length) {
    return `<span class="wl-fit ok">✅ יש מספיק זמן לתור ש${first} ביקשה (${fits.map(fromMin).join(', ')})</span>`;
  }
  const best = MoriyaSchedule.longestFit(need, WL_BASE_MIN, date, day, busy);
  if (!best) return '';
  return `<span class="wl-fit short">⏳ חסרות ${need - best} דק׳ לתור ש${first} ביקשה</span>`;
}

// Every edit to a day's hours ends in loadDayWindows(), so this is the one
// hook for "Moriya just made room": extending hours or removing a break can
// fit a waiter's treatment as surely as a cancellation. Only dates with
// someone not yet emailed ask the server; it re-checks and emails at most once.
function checkWaitlistFor(date) {
  const waiting = dash.waitlist.some(w => w.date === date && !w.notified_at && w.duration_min);
  if (!waiting) return;
  fetch(`${API_BASE}/api/waitlist-notify`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date })
  }).catch(() => {});
  renderWaitlist();
}

// One group per waitlisted date, each showing whether a slot is open right
// now (recomputed live from dash.appointments + that date's availability
// rows — cheap here since this is a manually-viewed page, not a hot path —
// rather than trusting a stored flag that could drift) and the ordered
// (FIFO by signup) list of waiting clients. "Open" means a base manicure
// fits; each client also gets a note on whether the treatment *she* asked
// for fits, or how many minutes it's short. Her WhatsApp button is enabled
// whenever the date has any opening, so Moriya can still offer a shorter one.
async function renderWaitlist() {
  const box = document.getElementById('admin-waitlist');
  if (!box) return;

  if (!dash.waitlist.length) {
    box.innerHTML = '<p class="avail-empty">אין כרגע אף אחת ברשימת ההמתנה.</p>';
    return;
  }

  const dates = [...new Set(dash.waitlist.map(w => w.date))];
  const openByDate = {};
  const dayByDate  = {};
  await Promise.all(dates.map(async date => {
    const { data: rows } = await MoriyaAuth.sb.from('availability').select('*').eq('date', date);
    const day  = MoriyaSchedule.readRows(rows || []);
    const busy = dash.appointments
      .filter(a => a.date === date && occupiesSlot(a))
      .map(a => {
        const s = toMin((a.start_time || '00:00').slice(0, 5));
        return { start: s, end: s + (Number(a.duration_min) || 0) };
      });
    dayByDate[date]  = { day, busy };
    openByDate[date] = MoriyaSchedule.availableStarts(WL_BASE_MIN, date, day, busy);
  }));

  box.innerHTML = dates.map(date => {
    const open = openByDate[date] || [];
    const openLabel = open.length
      ? `🔔 יש תור פנוי! (${open.map(fromMin).join(', ')})`
      : 'אין כרגע תור פנוי';
    const { day, busy } = dayByDate[date];
    const rows = dash.waitlist.filter(w => w.date === date).map(w => `
      <div class="wl-row">
        <span class="wl-name">${w.client_name}</span>
        <span class="wl-phone">${w.client_phone || ''}</span>
        <span class="wl-since">נרשמה ב-${fmtDate((w.created_at || '').slice(0, 10))}</span>
        <span class="wl-wants">${w.duration_min
          ? `ביקשה: ${w.services ? `${w.services} · ` : ''}${w.duration_min} דק׳`
          : 'לא ידוע איזה טיפול ביקשה (נרשמה לפני שזה נשמר)'}</span>
        ${open.length ? waiterFitNote(w, date, day, busy) : ''}
        <button class="appt-btn" data-wl-id="${w.id}" ${open.length ? '' : 'disabled'}>💬 הודיעי ללקוחה</button>
      </div>`).join('');
    return `
      <div class="wl-date-group">
        <h4>${dowLabel(date)} · ${fmtDate(date)} — <span class="${open.length ? 'wl-open' : 'wl-closed'}">${openLabel}</span></h4>
        ${rows}
      </div>`;
  }).join('');

  box.querySelectorAll('[data-wl-id]').forEach(b =>
    b.addEventListener('click', () => sendWaitlistNotice(b.dataset.wlId)));
}

function reviewStarsMarkup(rating) {
  let out = '';
  for (let i = 1; i <= 5; i++) out += `<span class="star${i <= rating ? ' filled' : ''}">★</span>`;
  return out;
}

function renderReviewsAdmin() {
  const box = document.getElementById('admin-reviews-list');
  if (!box) return;

  if (!dash.reviews.length) {
    box.innerHTML = '<p class="clients-loading">עדיין אין חוות דעת</p>';
    return;
  }

  box.innerHTML = dash.reviews.map(r => {
    const hidden = r.status === 'hidden';
    return `
      <div class="admin-review-row${hidden ? ' is-hidden' : ''}" data-id="${escAttr(r.id)}">
        <div class="admin-review-main">
          <div class="admin-review-head">
            <span class="admin-review-name">${escAttr(r.client_name)}</span>
            <span class="admin-review-date">${fmtDate(r.updated_at.slice(0, 10))}</span>
            <span class="stars">${reviewStarsMarkup(r.rating)}</span>
            <span class="admin-review-status${hidden ? ' hidden' : ''}">${hidden ? 'מוסתרת' : 'גלויה'}</span>
          </div>
          ${r.body ? `<p class="admin-review-body">${escAttr(r.body)}</p>` : ''}
        </div>
        <div class="tc-actions">
          ${hidden
            ? `<button type="button" class="tc-restore-btn" title="הצגה">↩️</button>`
            : `<button type="button" class="tc-hide-btn" title="הסתרה">🙈</button>`}
          <button type="button" class="tc-del-btn" title="מחיקה לצמיתות">🗑</button>
        </div>
      </div>`;
  }).join('');

  box.querySelectorAll('.admin-review-row').forEach(row => {
    const id = row.dataset.id;
    row.querySelector('.tc-hide-btn')?.addEventListener('click', () => setReviewStatus(id, 'hidden'));
    row.querySelector('.tc-restore-btn')?.addEventListener('click', () => setReviewStatus(id, 'visible'));
    row.querySelector('.tc-del-btn')?.addEventListener('click', () => deleteReview(id));
  });
}

async function setReviewStatus(id, status) {
  const { error } = await MoriyaAuth.sb.from('reviews').update({ status }).eq('id', id);
  if (error) { alert('שגיאה בעדכון: ' + error.message); return; }
  await loadReviews();
  renderReviewsAdmin();
}

async function deleteReview(id) {
  const ok = await confirmDialog({
    icon: '🗑️', title: 'למחוק את חוות הדעת לצמיתות?',
    message: 'לא ניתן לשחזר אחרי מחיקה.',
    confirmText: 'כן, מחקי', cancelText: 'חזרה', tone: 'danger',
  });
  if (!ok) return;
  const { error } = await MoriyaAuth.sb.from('reviews').delete().eq('id', id);
  if (error) { alert('שגיאה במחיקה: ' + error.message); return; }
  await loadReviews();
  renderReviewsAdmin();
}

// ─── Calendar-month revenue ───────────────────────────────────────────────────
// Every revenue figure on the dashboard (the KPI card, the month summary, the
// charts, the Excel export) is counted per calendar month — from the 1st to
// the month's last day — and includes the appointments still ahead in it.
// "Done" is money from appointments whose time has already gone by; "future"
// is money from booked appointments still to come, so the month's total moves
// as clients book, cancel or reschedule.
const monthKey = dateStr => dateStr.slice(0, 7);                 // 'YYYY-MM'
const currentMonthKey = () => monthKey(todayStr());
function shiftMonth(key, delta) {
  const [y, m] = key.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}
function daysInMonth(key) {
  const [y, m] = key.split('-').map(Number);
  return new Date(y, m, 0).getDate();
}
function monthLabel(key) {
  const [y, m] = key.split('-').map(Number);
  return `${HE_MONTHS[m - 1]} ${y}`;
}
function monthShortLabel(key) {
  const [y, m] = key.split('-').map(Number);
  return `${HE_MONTHS[m - 1]} ${String(y).slice(2)}'`;
}

// Totals of one calendar month, split into done and still-to-come.
function monthStats(key) {
  const appts = dash.appointments.filter(a => isRevenueAppt(a) && monthKey(a.date) === key);
  const fees = noShowFeesByCarrier();
  let done = 0, future = 0;
  appts.forEach(a => {
    const price = revenueOf(a, fees);
    if (isPastAppt(a)) done += price; else future += price;
  });
  const days = new Set(appts.map(a => a.date)).size;
  const total = done + future;
  return {
    key, appts: appts.length, days, done, future, total,
    avgPerDay: days ? total / days : 0,
    avgPerAppt: appts.length ? total / appts.length : 0,
  };
}

// First and last month holding any counted appointment (null when none).
function dataMonthBounds() {
  const keys = dash.appointments.filter(isRevenueAppt).map(a => monthKey(a.date)).sort();
  return keys.length ? { first: keys[0], last: keys[keys.length - 1] } : null;
}

// The month picker may go from the first month with data up to the later of
// this month and the last month with bookings already in it.
function monthNavBounds() {
  const cur = currentMonthKey();
  const b = dataMonthBounds();
  if (!b) return { min: cur, max: cur };
  return { min: b.first < cur ? b.first : cur, max: b.last > cur ? b.last : cur };
}

// ─── KPI cards ────────────────────────────────────────────────────────────────
function renderKPIs() {
  const today = todayStr();
  const active = dash.appointments.filter(isCountedAppt);

  const upcoming = active.filter(a => a.date >= today).length;
  const month = monthStats(currentMonthKey());
  const pending = dash.appointments.filter(a => a.status === 'pending_urgent_approval' && !isPastAppt(a)).length;

  document.getElementById('kpi-clients').textContent = dash.clientsCount;
  document.getElementById('kpi-upcoming').textContent = upcoming;
  document.getElementById('kpi-revenue').textContent = ils(month.total);
  document.getElementById('kpi-revenue-label').textContent = `הכנסות ${monthLabel(month.key)}`;
  document.getElementById('kpi-revenue-sub').textContent = month.future ? `מתוכן ${ils(month.future)} צפויות` : '';
  document.getElementById('kpi-avg').textContent = ils(month.avgPerDay);
  document.getElementById('kpi-pending').textContent = pending;
}

// ─── Charts ───────────────────────────────────────────────────────────────────
// One entry per day of the month (1st → last day), split into done / future.
function aggregateMonthByDay(key) {
  const n = daysInMonth(key);
  const done = Array(n).fill(0), future = Array(n).fill(0);
  const doneClients = Array(n).fill(0), futureClients = Array(n).fill(0);
  const fees = noShowFeesByCarrier();
  dash.appointments
    .filter(a => isRevenueAppt(a) && monthKey(a.date) === key)
    .forEach(a => {
      const i = Number(a.date.slice(8, 10)) - 1;
      const price = revenueOf(a, fees);
      if (isPastAppt(a)) { done[i] += price; doneClients[i] += 1; }
      else { future[i] += price; futureClients[i] += 1; }
    });
  return {
    dates: Array.from({ length: n }, (_, i) => `${key}-${pad(i + 1)}`),
    labels: Array.from({ length: n }, (_, i) => String(i + 1)),
    done, future, doneClients, futureClients,
    empty: done.every(v => !v) && future.every(v => !v) && doneClients.every(v => !v) && futureClients.every(v => !v),
  };
}

// The months shown in the monthly chart: a year back from the latest month
// with data (or this month), stretched back further if an older month is picked.
function monthlyChartKeys() {
  const { max } = monthNavBounds();
  let start = shiftMonth(max, -11);
  if (dash.chartMonth < start) start = dash.chartMonth;
  const keys = [];
  for (let k = start; k <= max; k = shiftMonth(k, 1)) keys.push(k);
  return keys;
}

function renderMonthNav() {
  const { min, max } = monthNavBounds();
  document.getElementById('month-label').textContent = monthLabel(dash.chartMonth);
  document.getElementById('month-prev').disabled = dash.chartMonth <= min;
  document.getElementById('month-next').disabled = dash.chartMonth >= max;
  document.getElementById('month-today').classList.toggle('active', dash.chartMonth === currentMonthKey());
}

function renderMonthSummary(s) {
  document.getElementById('ms-total').textContent = ils(s.total);
  document.getElementById('ms-done').textContent = ils(s.done);
  document.getElementById('ms-future').textContent = ils(s.future);
  document.getElementById('ms-appts').textContent = s.appts;
  document.getElementById('ms-avg').textContent = ils(s.avgPerDay);
}

function setChartMonth(key) {
  const { min, max } = monthNavBounds();
  dash.chartMonth = key < min ? min : key > max ? max : key;
  renderCharts();
}

function renderCharts() {
  const { min, max } = monthNavBounds();
  if (!dash.chartMonth) dash.chartMonth = currentMonthKey();
  if (dash.chartMonth < min) dash.chartMonth = min;
  if (dash.chartMonth > max) dash.chartMonth = max;

  renderMonthNav();
  renderMonthSummary(monthStats(dash.chartMonth));

  const agg = aggregateMonthByDay(dash.chartMonth);
  const pink = '#e85880', pinkSoft = 'rgba(232,88,128,0.55)', pinkFuture = 'rgba(232,88,128,0.16)';
  const gold = '#c9966c', goldSoft = 'rgba(201,150,108,0.55)', goldFuture = 'rgba(201,150,108,0.16)';

  const tooltip = {
    backgroundColor: '#fff', titleColor: '#333', bodyColor: '#555',
    borderColor: pink, borderWidth: 1, padding: 10,
    titleFont: { family: 'Heebo' }, bodyFont: { family: 'Heebo' },
  };
  const baseOpts = {
    responsive: true, maintainAspectRatio: false,
    plugins: {
      legend: { display: true, position: 'bottom', labels: { font: { family: 'Heebo', size: 12 }, color: '#757575', boxWidth: 12, usePointStyle: true } },
      tooltip,
    },
    scales: {
      x: { stacked: true, grid: { display: false }, ticks: { font: { family: 'Heebo', size: 11 }, color: '#9e9e9e', autoSkip: false, maxRotation: 0 } },
      y: { stacked: true, beginAtZero: true, grid: { color: 'rgba(0,0,0,0.05)' }, ticks: { font: { family: 'Heebo' }, color: '#9e9e9e', precision: 0 } },
    },
  };
  // Day-of-month axis: show every day when there is room, otherwise every other one.
  const dayTicks = { ...baseOpts.scales.x.ticks, callback: (v, i) => (window.innerWidth < 700 && i % 2 ? '' : agg.labels[i]) };
  const dayTitle = items => { const d = agg.dates[items[0].dataIndex]; return `${dowLabel(d)} ${fmtDate(d)}`; };
  const bar = { borderWidth: 1.5, borderRadius: 6, maxBarThickness: 26 };

  drawChart('chart-revenue', {
    type: 'bar',
    data: { labels: agg.labels, datasets: [
      { label: 'בוצע', data: agg.done, backgroundColor: pinkSoft, borderColor: pink, ...bar },
      { label: 'צפוי', data: agg.future, backgroundColor: pinkFuture, borderColor: pink, borderDash: [4, 3], ...bar },
    ] },
    options: { ...baseOpts,
      scales: { ...baseOpts.scales, x: { ...baseOpts.scales.x, ticks: dayTicks } },
      plugins: { ...baseOpts.plugins, tooltip: { ...tooltip, filter: c => c.parsed.y > 0, callbacks: { title: dayTitle, label: c => ` ${c.dataset.label}: ${ils(c.parsed.y)}` } } } },
  }, agg.empty);

  drawChart('chart-clients', {
    type: 'bar',
    data: { labels: agg.labels, datasets: [
      { label: 'בוצע', data: agg.doneClients, backgroundColor: goldSoft, borderColor: gold, ...bar },
      { label: 'צפוי', data: agg.futureClients, backgroundColor: goldFuture, borderColor: gold, ...bar },
    ] },
    options: { ...baseOpts,
      scales: { ...baseOpts.scales, x: { ...baseOpts.scales.x, ticks: dayTicks } },
      plugins: { ...baseOpts.plugins, tooltip: { ...tooltip, borderColor: gold, filter: c => c.parsed.y > 0, callbacks: { title: dayTitle, label: c => ` ${c.dataset.label}: ${c.parsed.y} לקוחות` } } } },
  }, agg.empty);

  // Month by month — the selected month's bars are drawn stronger.
  const keys = monthlyChartKeys();
  const stats = keys.map(monthStats);
  const sel = keys.indexOf(dash.chartMonth);
  const shade = (strong, faint) => keys.map((_, i) => (i === sel ? strong : faint));
  drawChart('chart-monthly', {
    type: 'bar',
    data: { labels: keys.map(monthShortLabel), datasets: [
      { label: 'בוצע', data: stats.map(s => s.done), backgroundColor: shade(pink, pinkSoft), borderColor: pink, ...bar, maxBarThickness: 44 },
      { label: 'צפוי', data: stats.map(s => s.future), backgroundColor: shade('rgba(232,88,128,0.35)', pinkFuture), borderColor: pink, ...bar, maxBarThickness: 44 },
    ] },
    options: { ...baseOpts,
      scales: { ...baseOpts.scales, x: { ...baseOpts.scales.x, ticks: { ...baseOpts.scales.x.ticks, autoSkip: true } } },
      onClick: (_, els) => { if (els.length) setChartMonth(keys[els[0].index]); },
      onHover: (e, els) => { e.native.target.style.cursor = els.length ? 'pointer' : 'default'; },
      plugins: { ...baseOpts.plugins, tooltip: { ...tooltip, callbacks: {
        title: items => monthLabel(keys[items[0].dataIndex]),
        label: c => ` ${c.dataset.label}: ${ils(c.parsed.y)}`,
        footer: items => `סה״כ: ${ils(stats[items[0].dataIndex].total)}`,
      } } } },
  }, stats.every(s => !s.total));
}

function drawChart(canvasId, config, empty) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return;
  if (dash.charts[canvasId]) { dash.charts[canvasId].destroy(); dash.charts[canvasId] = null; }
  const wrap = canvas.parentElement;
  let emptyEl = wrap.querySelector('.chart-empty');
  if (empty) {
    canvas.style.display = 'none';
    if (!emptyEl) {
      emptyEl = document.createElement('div');
      emptyEl.className = 'chart-empty';
      emptyEl.textContent = 'אין עדיין נתונים לתקופה זו';
      wrap.appendChild(emptyEl);
    }
    return;
  }
  if (emptyEl) emptyEl.remove();
  canvas.style.display = 'block';
  dash.charts[canvasId] = new Chart(canvas.getContext('2d'), config);
}

// Bookings made by clients don't pass through this page, so the figures are
// re-read when Moriya comes back to the tab and every couple of minutes while
// it is open — a new, cancelled or moved booking shows up in the month's total.
const STATS_REFRESH_MS = 2 * 60 * 1000;
let statsRefreshing = false;
async function refreshStats() {
  if (statsRefreshing || document.hidden) return;
  statsRefreshing = true;
  try {
    await loadAppointments();
    renderKPIs();
    renderCharts();
  } finally {
    statsRefreshing = false;
  }
}
function wireStatsRefresh() {
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshStats(); });
  setInterval(refreshStats, STATS_REFRESH_MS);
}

// ─── Excel export ─────────────────────────────────────────────────────────────
// The workbook mirrors the dashboard: the KPI cards, the month-by-month totals
// behind the charts, every working day, and every appointment. Like the
// dashboard it counts by calendar month and includes appointments still to
// come, each split into done / expected so the two never get mixed up.

// Every month from the first with data to the last (this month at least).
function exportMonthKeys() {
  const { min, max } = monthNavBounds();
  const keys = [];
  for (let k = min; k <= max; k = shiftMonth(k, 1)) keys.push(k);
  return keys;
}

// Sheet 1, top block – the KPI cards, computed exactly like renderKPIs().
function exportKpiRows() {
  const today = todayStr();
  const active = dash.appointments.filter(isCountedAppt);
  const month = monthStats(currentMonthKey());
  return [
    { 'מדד': 'לקוחות רשומות', 'ערך': dash.clientsCount },
    { 'מדד': 'תורים עתידיים', 'ערך': active.filter(a => a.date >= today).length },
    { 'מדד': `הכנסות ${monthLabel(month.key)} (כולל צפויות) ₪`, 'ערך': month.total },
    { 'מדד': `מתוכן צפויות ₪`, 'ערך': month.future },
    { 'מדד': 'ממוצע ליום עבודה (החודש) ₪', 'ערך': Math.round(month.avgPerDay) },
  ];
}

// Sheet 1, bottom block – one row per calendar month, newest first.
function exportMonthRows() {
  return exportMonthKeys().reverse().map(monthStats).map(s => ({
    'חודש': monthLabel(s.key),
    'ימי עבודה': s.days,
    'תורים': s.appts,
    'סה"כ הכנסות ₪': s.total,
    'בוצע ₪': s.done,
    'צפוי ₪': s.future,
    'ממוצע ליום עבודה ₪': Math.round(s.avgPerDay),
    'ממוצע לתור ₪': Math.round(s.avgPerAppt),
  }));
}

// Sheet 2 – one row per working day, the numbers plotted in the daily charts.
function exportDayRows() {
  const map = new Map(); // date -> { done, future, clients }
  const fees = noShowFeesByCarrier();
  dash.appointments
    .filter(isRevenueAppt)
    .forEach(a => {
      const e = map.get(a.date) || { done: 0, future: 0, clients: 0 };
      const price = revenueOf(a, fees);
      if (isPastAppt(a)) e.done += price; else e.future += price;
      e.clients += 1;
      map.set(a.date, e);
    });
  return [...map.keys()].sort().map(d => {
    const e = map.get(d);
    return {
      'חודש': monthLabel(monthKey(d)),
      'תאריך': fmtDate(d),
      'יום בשבוע': dowLabel(d),
      'לקוחות': e.clients,
      'הכנסות ₪': e.done + e.future,
      'בוצע ₪': e.done,
      'צפוי ₪': e.future,
    };
  });
}

// Sheet 3 – every appointment on record, cancelled ones included and marked,
// so nothing is lost even though the aggregates above leave them out.
function exportApptRows() {
  const fees = noShowFeesByCarrier();
  return dash.appointments
    .slice()
    .sort((a, b) => (a.date + a.start_time).localeCompare(b.date + b.start_time))
    .map(a => ({
      'חודש': monthLabel(monthKey(a.date)),
      'תאריך': fmtDate(a.date),
      'יום בשבוע': dowLabel(a.date),
      'שעה': (a.start_time || '').slice(0, 5),
      'שם הלקוחה': a.client_name || '',
      'טלפון': a.client_phone || '',
      'טיפולים': (a.services || []).map(s => s.name).join(' · '),
      'משך (דק׳)': Number(a.duration_min || 0),
      'מחיר ₪': Number(a.total_price || 0),
      'חוב תור שלא התקיים ₪': noShowFeeOn(a, fees) || '',
      'סטטוס': STATUS_HE[effectiveStatus(a)] || a.status,
      'הערות': a.notes || '',
      'נקבע בתאריך': a.created_at ? fmtDate(String(a.created_at).slice(0, 10)) : '',
    }));
}

function colWidths(widths) { return widths.map(wch => ({ wch })); }

function exportToExcel() {
  if (typeof XLSX === 'undefined') {
    alert('לא הצלחתי לטעון את מנוע האקסל. בדקי את החיבור לאינטרנט ונסי שוב 🙈');
    return;
  }
  if (!dash.appointments.length) {
    alert('אין עדיין נתונים לייצוא 🌸');
    return;
  }

  const wb = XLSX.utils.book_new();
  // Open the workbook right-to-left, like the dashboard itself.
  wb.Workbook = { Views: [{ RTL: true }] };

  // ── Sheet 1: summary ──
  const summary = XLSX.utils.aoa_to_sheet([
    ['Moriya Nails · דוח הכנסות ותורים'],
    [`הופק בתאריך: ${fmtDate(todayStr())}`],
    ['ההכנסות מחושבות לפי חודש קלנדרי (מה-1 ועד סוף החודש) וכוללות תורים עתידיים שכבר נקבעו ("צפוי").'],
    ['תורים שבוטלו ותורים שהלקוחה לא הגיעה אליהם אינם נספרים בסיכומים, ומופיעים בגיליון "פירוט תורים" עם הסטטוס שלהם.'],
    [''],
    ['מדדים ראשיים (כמו בראש מסך הניהול)'],
  ]);
  XLSX.utils.sheet_add_json(summary, exportKpiRows(), { origin: -1 });
  XLSX.utils.sheet_add_aoa(summary, [[''], ['לפי חודש (כמו בגרפים)']], { origin: -1 });
  XLSX.utils.sheet_add_json(summary, exportMonthRows(), { origin: -1 });
  summary['!cols'] = colWidths([34, 12, 10, 16, 12, 12, 20, 14]);
  XLSX.utils.book_append_sheet(wb, summary, 'סיכום');

  // ── Sheet 2: per working day (the chart data) ──
  const days = XLSX.utils.json_to_sheet(exportDayRows());
  days['!cols'] = colWidths([14, 14, 12, 10, 14, 12, 12]);
  XLSX.utils.book_append_sheet(wb, days, 'לפי יום עבודה');

  // ── Sheet 3: appointment by appointment ──
  const appts = XLSX.utils.json_to_sheet(exportApptRows());
  appts['!cols'] = colWidths([14, 14, 12, 8, 20, 15, 34, 12, 12, 18, 12, 28, 14]);
  XLSX.utils.book_append_sheet(wb, appts, 'פירוט תורים');

  XLSX.writeFile(wb, `moriya-nails-report-${todayStr()}.xlsx`);
}

// ─── Availability editor ──────────────────────────────────────────────────────
let editorKind = 'open';

function wireAvailabilityEditor() {
  document.querySelectorAll('#kind-toggle .kind-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#kind-toggle .kind-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      editorKind = btn.dataset.kind;
      updateAvailPreview();
    });
  });

  ['start-h', 'start-m', 'end-h', 'end-m'].forEach(id =>
    document.getElementById(id).addEventListener('change', updateAvailPreview));
  document.getElementById('avail-add').addEventListener('click', addAvailability);

  updateAvailPreview();
}

function updateAvailPreview() {
  const preview = document.getElementById('avail-preview');
  const start = toMin(getEditorTime('start'));
  const end = toMin(getEditorTime('end'));
  if (end <= start) { preview.textContent = '⚠ שעת הסיום חייבת להיות אחרי שעת ההתחלה'; preview.className = 'avail-preview warn'; return; }

  if (editorKind === 'block') {
    preview.className = 'avail-preview';
    preview.textContent = `⛔ ייחסם הזמן ${fromMin(start)}–${fromMin(end)} (לא יוצעו בו תורים).`;
    return;
  }

  // Account for the breaks already defined on the selected day.
  const slots = sliceSlots(start, end);
  preview.className = 'avail-preview';
  if (slots.length === 0) {
    preview.textContent = 'החלון קצר מ-90 דקות — לא ייווצר אף תור.';
    return;
  }
  // Base-90 estimate; real start times shift with each appointment's length.
  const brk = MoriyaSchedule.dayBreaks(adminSelDate || '', dashDay);
  let txt = `🟢 עד ${slots.length} תורים (הערכה לפי 90 דק'): ${slots.map(fromMin).join(' · ')}`;
  if (brk.big || brk.float || (dashDay.block || []).length) {
    txt += ' — מתחשב בהפסקות; הזמנים בפועל זזים לפי אורך כל תור';
  }
  preview.textContent = txt;
}

// Base-90 start times inside [start, end) on the selected day, sliced by the
// same rules clients get — so the estimate here can't drift from the real day.
function sliceSlots(start, end) {
  const brk = MoriyaSchedule.dayBreaks(adminSelDate || '', dashDay);
  return MoriyaSchedule.anchors({ start, end }, brk.big, brk.float, dashDay.block || [])
    .filter(m => m + SLOT_LEN <= end);
}

async function addAvailability() {
  const date = adminSelDate;
  const start = getEditorTime('start');
  const end = getEditorTime('end');
  const fb = document.getElementById('avail-feedback');

  if (!date) { fb.textContent = 'בחרי תאריך מהלוח'; fb.className = 'avail-feedback err'; return; }
  if (toMin(end) <= toMin(start)) { fb.textContent = 'שעת הסיום חייבת להיות אחרי ההתחלה'; fb.className = 'avail-feedback err'; return; }

  const btn = document.getElementById('avail-add');
  btn.disabled = true; btn.textContent = 'מוסיפה…';

  // Opening hours on a day that was marked closed should re-open it first. A
  // window of her own also takes a Friday off the default schedule, so the
  // day's breaks are written out first and survive the change.
  if (editorKind === 'open') {
    await materializeBreaks(date);
    await MoriyaAuth.sb.from('availability').delete().eq('date', date).eq('kind', 'closed');
  }
  const { error } = await MoriyaAuth.sb.from('availability').insert({
    date, start_time: start, end_time: end, kind: editorKind,
  });

  btn.disabled = false; btn.textContent = 'הוספה ליום';
  if (error) { fb.textContent = 'שגיאה: ' + error.message; fb.className = 'avail-feedback err'; return; }
  fb.textContent = '✓ נוסף בהצלחה'; fb.className = 'avail-feedback ok';
  loadDayWindows(date);
  renderAdminCalendar();   // refresh the day markers
}

async function loadDayWindows(date) {
  const title = document.getElementById('avail-day-title');
  const list  = document.getElementById('avail-windows');
  const delDayBtn = document.getElementById('avail-del-day');
  if (!date) { title.textContent = 'בחרי תאריך לצפייה'; list.innerHTML = ''; delDayBtn.style.display = 'none'; return; }
  title.textContent = `${dowLabel(date)} · ${fmtDate(date)}`;
  list.innerHTML = '<div class="slots-loading"><div class="spinner"></div></div>';

  const { data, error } = await MoriyaAuth.sb
    .from('availability')
    .select('*')
    .eq('date', date)
    .order('start_time', { ascending: true });

  if (error) { list.innerHTML = '<p class="avail-empty">שגיאה בטעינה</p>'; delDayBtn.style.display = 'none'; return; }

  dashDayRows = data || [];
  dashDay     = MoriyaSchedule.readRows(dashDayRows);
  updateAvailPreview();   // the preview now reflects this day's breaks
  checkWaitlistFor(date);

  // Everything set here is saved right away; it just isn't offered to clients
  // until the rolling two-month window reaches this date.
  const note = MoriyaBooking.isWithin(date) ? '' :
    `<div class="day-horizon-note">👀 היום הזה עדיין לא מוצג ללקוחות — הוא ייפתח לקביעת תורים ב-${fmtDate(MoriyaBooking.visibleFrom(date))},
     חודשיים לפני המועד. השעות שתגדירי כאן יישמרו ויופיעו אוטומטית באותו יום.</div>`;

  // Day explicitly marked closed.
  if (dashDay.closed) {
    list.innerHTML = `${note}
      <div class="day-closed">🚫 היום הזה סגור — לא מוצעים בו תורים.</div>
      <button class="admin-btn ghost full" id="reopen-day">↩ החזירי שעות עבודה</button>`;
    document.getElementById('reopen-day').onclick = () => reopenDay(date);
    delDayBtn.style.display = 'none';
    return;
  }

  const wins = MoriyaSchedule.openWindows(date, dashDay);
  if (!wins.length && !dashDay.block.length) {
    list.innerHTML = `${note}<p class="avail-empty">אין שעות עבודה ליום זה.<br/>הוסיפי חלון עבודה כדי לפתוח תורים.</p>`;
    delDayBtn.style.display = 'none';
    return;
  }

  const items = buildDayItems(date);
  list.innerHTML = note + renderDaySummary(date, wins, items) + renderDayTimeline(date, items, wins);
  delDayBtn.style.display = wins.length ? '' : 'none';
  delDayBtn.onclick = () => deleteDay(date);
  wireDayActions(list, date);
}

// The headline: the hours Moriya is actually booked for, and what's still open.
function renderDaySummary(date, wins, items) {
  if (!wins.length) return '';   // a day with breaks but no working hours
  const booked = items.filter(i => i.kind === 'appt');
  const open   = items.filter(i => i.kind === 'free' && !isPastMin(date, i.start));
  const free   = open.filter(i => i.full);
  // The shortest treatment on the menu is an hour (the feet gel polish), so a
  // leftover that long is still worth something even if no full slot fits in it.
  const gaps   = open.filter(i => !i.full && i.end - i.start >= 60);

  const hours = booked.length
    ? `<strong dir="ltr">${fromMin(Math.min(...booked.map(b => b.start)))}–${fromMin(Math.max(...booked.map(b => b.end)))}</strong>`
    : '<strong class="win-none">טרם נקבעו תורים</strong>';
  const left = free.length === 1 ? 'נותר תור פנוי אחד'
             : free.length ? `נותרו ${free.length} תורים פנויים`
             : 'לא נותרו תורים פנויים';
  const shortTxt = gaps.length === 1 ? 'רווח לטיפול קצר'
                 : gaps.length ? `${gaps.length} רווחים לטיפול קצר` : '';

  // Windows Moriya added herself can be removed one by one; the Friday default
  // has no row of its own, and goes through "בטלי יום".
  const chips = wins.filter(w => w.id).map(w =>
    `<button class="win-del" data-id="${w.id}"><span dir="ltr">${fromMin(w.start)}–${fromMin(w.end)}</span> ✕</button>`).join('');

  return `<div class="avail-win open">
    <div class="win-head"><span class="win-badge open">🟢 עבודה</span>${hours}</div>
    <span class="win-slots">${left}${shortTxt ? ` · <span class="win-short">${shortTxt}</span>` : ''}</span>
    ${chips ? `<div class="win-chips">${chips}</div>` : ''}
  </div>`;
}

// ─── The day, hour by hour ────────────────────────────────────────────────────
// One row per stretch of the day, in order: every booked appointment, every slot
// still waiting for a client, and every break — each with the two things Moriya
// can do to it, cancel and move.

// Has this point in the day already gone by?
function isPastMin(date, minutes) {
  const today = todayStr();
  if (date < today) return true;
  if (date > today) return false;
  const now = new Date();
  return minutes <= now.getHours() * 60 + now.getMinutes();
}

// The selected day as an ordered list of stretches. Cancelled appointments free
// their time up, so they leave no row behind.
function buildDayItems(date) {
  const appts = dash.appointments
    .filter(a => a.date === date && occupiesSlot(a))
    .map(a => {
      const start = toMin((a.start_time || '00:00').slice(0, 5));
      return { key: `appt-${a.id}`, kind: 'appt', start, end: start + (Number(a.duration_min) || 0), appt: a };
    });
  return MoriyaSchedule.dayTimeline(date, dashDay, appts);
}

function renderDayTimeline(date, items, wins) {
  const rows = items.map(item => timelineRow(date, item, wins)).filter(Boolean);

  if (!rows.length) return '<p class="avail-empty">אין תורים או הפסקות ביום זה.</p>';
  return `<div class="day-timeline">
    <h4 class="dt-head">מהלך היום</h4>
    ${rows.join('')}
  </div>`;
}

// Every row is built the same way: the hours, a short label beside them, the
// buttons pinned to the far edge, and any long detail flowing onto its own line.
function dtRow(cls, item, label, actions, detail) {
  return `<div class="dt-row ${cls}">
    <span class="dt-time" dir="ltr">${fromMin(item.start)}–${fromMin(item.end)}</span>
    <span class="dt-label">${label}</span>
    <div class="dt-actions">${actions}</div>
    ${detail ? `<span class="dt-meta">${detail}</span>` : ''}
  </div>`;
}

function timelineRow(date, item, wins) {
  // A free slot is gone the moment its start passes — nobody can book it any
  // more. An appointment or a break is still live until it ends.
  const past = item.kind === 'free'
    ? isPastMin(date, item.start)
    : isPastMin(date, item.end);

  if (item.kind === 'appt') return apptTimelineRow(item);

  if (item.kind === 'free') {
    // Leftovers too short for a standard appointment are shown for context but
    // aren't slots anyone can take, so they carry no actions.
    if (!item.full) {
      const gap = item.end - item.start;
      return gap < 15 ? '' : dtRow('is-gap', item, `😴 הפסקה מזדמנת · ${gap} דק׳`, '');
    }
    const win     = item.win || wins[0] || { end: item.end };
    const actions = past ? '' : `
      <button class="dt-btn move" data-act="free-move"
              data-start="${item.start}" data-end="${item.end}" data-win-end="${win.end}">הזזה</button>
      <button class="dt-btn del" title="ביטול התור — השעה לא תוצע יותר ללקוחות" aria-label="ביטול התור"
              data-act="free-block" data-start="${item.start}" data-end="${item.end}">✕</button>`;
    return dtRow(`is-free${past ? ' is-past' : ''}`, item,
      '<span class="is-open">לא הוזמן עדיין</span>', actions);
  }

  return breakTimelineRow(item, past);
}

// A booked appointment is locked once it is over — done is done.
function apptTimelineRow(item) {
  const a       = item.appt;
  const svc     = (a.services || []).map(s => s.name).join(' · ') || "מניקור לק ג'ל";
  const locked  = isPastAppt(a);
  const outside = item.outside ? '<span class="dt-flag">מחוץ לשעות העבודה</span>' : '';
  // The notice button appears only for an appointment Moriya actually moved.
  const notify  = movedAppts.has(String(a.id)) && a.client_phone && !locked
    ? `<button class="dt-btn notify" data-act="appt-notify" data-id="${a.id}">💬</button>` : '';
  const actions = locked ? '' : `${notify}
    <button class="dt-btn move" data-act="appt-move" data-id="${a.id}">הזזה</button>
    <button class="dt-btn del" title="ביטול התור" aria-label="ביטול התור של ${escAttr(a.client_name)}"
            data-act="appt-cancel" data-id="${a.id}">✕</button>`;

  return dtRow(`is-appt${locked ? ' is-past' : ''}`, item,
    `<span class="dt-who">${escAttr(a.client_name)}</span>${outside}`, actions,
    `${escAttr(svc)} · ${a.duration_min} דק׳ · ${ils(Number(a.total_price || 0))}`);
}

function breakTimelineRow(item, past) {
  // A plain break is one of the day's scheduled pair from the Friday band (fixed
  // or floating); a fixed break is one Moriya put there herself.
  const label = item.kind === 'block' ? '⛔ הפסקה קבועה' : '☕ הפסקה';
  // A break the day inherits from the Friday default has no row of its own yet;
  // editing or removing one writes this date's own rows (see materializeBreaks).
  const id      = (item.ref && item.ref.id) || item.id || '';
  const actions = past ? '' : `
    <button class="dt-btn move" data-act="brk-edit" data-brk="${item.kind}" data-id="${id}"
            data-start="${item.start}" data-end="${item.end}">שינוי</button>
    <button class="dt-btn del" title="ביטול ההפסקה" aria-label="ביטול ההפסקה"
            data-act="brk-del" data-brk="${item.kind}" data-id="${id}">✕</button>`;

  return dtRow(`is-break${past ? ' is-past' : ''}`, item, label, actions);
}

function wireDayActions(list, date) {
  list.querySelectorAll('.win-del').forEach(b =>
    b.addEventListener('click', () => deleteWindow(b.dataset.id, date)));

  list.querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', () => {
    const d = b.dataset;
    switch (d.act) {
      case 'appt-cancel': return adminCancel(d.id);
      case 'appt-move':   return openReschedule(d.id, true);
      case 'appt-notify': return sendMoveNotice(d.id);
      case 'free-block':  return cancelFreeSlot(date, Number(d.start), Number(d.end));
      case 'free-move':   return moveFreeSlot(date, Number(d.start), Number(d.end), Number(d.winEnd));
      case 'brk-del':     return deleteBreak(date, d.brk, d.id);
      case 'brk-edit':    return editBreak(date, d.brk, d.id, Number(d.start), Number(d.end));
    }
  }));
}

// Re-read the selected day and repaint it along with the calendar markers.
async function refreshDayView() {
  if (adminSelDate) await loadDayWindows(adminSelDate);
  renderAdminCalendar();
}

// ─── Free slots: cancel and move ──────────────────────────────────────────────
// A slot nobody has booked is not an entity of its own — it is simply time the
// grid left open. So cancelling one blocks that time, and moving one blocks the
// stretch in front of it, which slides that slot (and everything after it) to
// the hour Moriya picked.

async function cancelFreeSlot(date, start, end) {
  const ok = await confirmDialog({
    icon:        '🚫',
    title:       'לבטל את התור הפנוי?',
    message:     `הזמן ${fromMin(start)}–${fromMin(end)} ייחסם ולא יוצע יותר ללקוחות. אפשר להחזיר אותו בכל רגע ממחיקת ההפסקה.`,
    confirmText: 'כן, בטלי את התור',
    cancelText:  'חזרה',
    tone:        'danger',
  });
  if (!ok) return;

  const { error } = await MoriyaAuth.sb.from('availability')
    .insert({ date, start_time: fromMin(start), end_time: fromMin(end), kind: 'block' });
  if (error) { alert('הביטול נכשל: ' + error.message); return; }
  refreshDayView();
}

function moveFreeSlot(date, start, end, winEnd) {
  openTimeModal({
    title:      'הזזת תור פנוי',
    sub:        `כרגע <span dir="ltr">${fromMin(start)}–${fromMin(end)}</span> · התור עוד לא הוזמן`,
    hint:       'קדימה בלבד. הזמן שלפני השעה החדשה ייחסם, והתורים הפנויים שאחריו יזוזו איתו.',
    startLabel: 'לשעה',
    start,
    onSave: async (newStart) => {
      if (newStart <= start) return 'אפשר להזיז תור פנוי רק לשעה מאוחרת יותר. כדי להקדים את תחילת היום שני את שעות העבודה.';
      if (newStart >= winEnd) return 'השעה שנבחרה מחוץ לשעות העבודה של היום.';

      // Try the change on paper first: with the gap blocked, is there still room
      // for a full appointment at that hour? If not, say so and let her decide.
      const probe = {
        ...dashDay,
        block: [...(dashDay.block || []), { start, end: newStart }],
      };
      const fits = MoriyaSchedule.availableStarts(SLOT_LEN, date, probe, apptIntervals(date)).includes(newStart);
      if (!fits) {
        const ok = await confirmDialog({
          icon:        '⚠️',
          title:       'לא נשאר מקום לתור מלא',
          message:     `בשעה ${fromMin(newStart)} אין ${SLOT_LEN} דקות פנויות עד ההפסקה או עד סוף היום, ולכן התור לא יוצע ללקוחות בשעה הזו.`,
          confirmText: 'בכל זאת, הזיזי',
          cancelText:  'חזרה',
          tone:        'danger',
        });
        if (!ok) return '';
      }

      const { error } = await MoriyaAuth.sb.from('availability')
        .insert({ date, start_time: fromMin(start), end_time: fromMin(newStart), kind: 'block' });
      if (error) return 'ההזזה נכשלה: ' + error.message;
      refreshDayView();
      return null;
    },
  });
}

// The day's booked time, as plain intervals.
function apptIntervals(date) {
  return dash.appointments
    .filter(a => a.date === date && occupiesSlot(a))
    .map(a => {
      const s = toMin((a.start_time || '00:00').slice(0, 5));
      return { start: s, end: s + (Number(a.duration_min) || 0) };
    });
}

// ─── Breaks: cancel and change ────────────────────────────────────────────────
// A break Moriya added is a row she can edit outright. The Friday defaults have
// no row until she touches them — the first change freezes that date's breaks
// into rows of its own, so every other Friday keeps the standard schedule.

async function materializeBreaks(date) {
  if (!MoriyaSchedule.usesDefaults(date, dashDay)) return true;

  const brk  = MoriyaSchedule.dayBreaks(date, dashDay);
  const rows = [{ date, start_time: '00:00', end_time: '00:00', kind: 'nodefault' }];
  if (brk.big) {
    rows.push({ date, start_time: fromMin(brk.big.start), end_time: fromMin(brk.big.end), kind: 'bigbreak' });
  }
  if (brk.float) {
    rows.push({
      date, kind: 'float',
      start_time: fromMin(brk.float.notBefore),
      end_time:   fromMin(brk.float.notBefore + brk.float.len),
    });
  }

  const { error } = await MoriyaAuth.sb.from('availability').insert(rows);
  if (error) { alert('שגיאה בשמירת ההפסקות ליום זה: ' + error.message); return false; }

  // Work from the rows that now exist, so the change lands on a real row.
  const { data } = await MoriyaAuth.sb.from('availability').select('*').eq('date', date);
  dashDayRows = data || [];
  dashDay     = MoriyaSchedule.readRows(dashDayRows);
  return true;
}

// The row behind a break in the timeline, materialising this date's own rows first.
async function breakRowId(date, brkKind, id) {
  if (id) return id;
  if (!(await materializeBreaks(date))) return null;
  const kindOf = { big: 'bigbreak', float: 'float', block: 'block' }[brkKind];
  const row = dashDayRows.find(r => r.kind === kindOf);
  return row ? row.id : null;
}

async function deleteBreak(date, brkKind, id) {
  const what = { float: 'ההפסקה הצפה', block: 'ההפסקה הקבועה' }[brkKind] || 'ההפסקה';
  const ok = await confirmDialog({
    icon:        '🗑️',
    title:       `לבטל את ${what} ביום זה?`,
    message:     brkKind === 'block'
      ? 'החסימה תוסר והזמן יחזור להיות פנוי לתורים.'
      : `${what} תבוטל בתאריך הזה בלבד — כל שאר הימים ימשיכו כרגיל.`,
    confirmText: 'כן, בטלי',
    cancelText:  'חזרה',
    tone:        'danger',
  });
  if (!ok) return;

  const rowId = await breakRowId(date, brkKind, id);
  if (!rowId) { refreshDayView(); return; }
  const { error } = await MoriyaAuth.sb.from('availability').delete().eq('id', rowId);
  if (error) { alert('הביטול נכשל: ' + error.message); return; }
  refreshDayView();
}

function editBreak(date, brkKind, id, start, end) {
  const isFloat = brkKind === 'float';
  openTimeModal({
    title:      isFloat ? 'שינוי ההפסקה הצפה' : brkKind === 'block' ? 'שינוי ההפסקה הקבועה' : 'שינוי ההפסקה',
    sub:        `כרגע <span dir="ltr">${fromMin(start)}–${fromMin(end)}</span>`,
    hint:       isFloat
      ? 'נלקחת אחרי התור הראשון שמסתיים משעת ההתחלה, ואורכה לפי הטווח כאן.'
      : brkKind === 'block'
        ? 'חסומה לגמרי בשעות שתגדירי — לא יוצעו בה תורים.'
        : 'קבועה בשעות שתגדירי. תור ארוך יכול לנגוס בה, אך לא לחצות אותה.',
    start, end, withEnd: true,
    onSave: async (newStart, newEnd) => {
      if (newEnd <= newStart) return 'שעת הסיום חייבת להיות אחרי שעת ההתחלה';

      const rowId = await breakRowId(date, brkKind, id);
      if (!rowId) return 'לא הצלחתי לשמור את ההפסקה ליום זה';
      const { error } = await MoriyaAuth.sb.from('availability')
        .update({ start_time: fromMin(newStart), end_time: fromMin(newEnd) }).eq('id', rowId);
      if (error) return 'השמירה נכשלה: ' + error.message;
      refreshDayView();
      return null;
    },
  });
}

// Appointments (non-cancelled, non-rejected) on `date` overlapping [sMin, eMin)
// minutes. A rejected urgent request never held the slot, same as cancelled.
function apptsInRange(date, sMin, eMin) {
  return dash.appointments.filter(a => {
    if (a.status === 'cancelled' || a.status === 'rejected' || a.date !== date) return false;
    const st = toMin(a.start_time.slice(0, 5));
    const en = st + (a.duration_min || 0);
    return st < eMin && en > sMin;
  });
}

// Warn the admin before removing availability that already has bookings.
function confirmConflict(conflicts, action) {
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const items = conflicts
    .map(a => `<li>👤 ${esc(a.client_name)} — ${a.start_time.slice(0, 5)} (${a.duration_min} דק')</li>`)
    .join('');
  return confirmDialog({
    icon:        '⚠️',
    title:       'שימי לב — יש כבר תורים',
    message:     `ללקוחות הבאות כבר נקבע תור בשעות אלו. התורים עצמם לא יבוטלו אוטומטית.`,
    html:        `<ul>${items}</ul>`,
    confirmText: `${action} בכל זאת`,
    cancelText:  'חזרה',
    tone:        'danger',
  });
}

function confirmDeleteWindow() {
  return confirmDialog({
    icon:        '🗑️',
    title:       'למחוק חלון זה?',
    message:     'החלון יוסר מהיום. אפשר תמיד להוסיף חלון חדש מאוחר יותר.',
    confirmText: 'כן, מחקי',
    cancelText:  'חזרה',
    tone:        'danger',
  });
}

async function deleteWindow(id, date) {
  const row = dashDayRows.find(r => String(r.id) === String(id));
  if (row && row.kind !== 'block') {
    const s = toMin(row.start_time.slice(0, 5)), e = toMin(row.end_time.slice(0, 5));
    const conflicts = apptsInRange(date, s, e);
    if (conflicts.length) {
      if (!(await confirmConflict(conflicts, 'למחוק את חלון העבודה'))) return;
    } else if (!(await confirmDeleteWindow())) return;
  } else if (!(await confirmDeleteWindow())) return;

  const { error } = await MoriyaAuth.sb.from('availability').delete().eq('id', id);
  if (error) { alert('שגיאה במחיקה: ' + error.message); return; }
  loadDayWindows(date);
  renderAdminCalendar();   // refresh the configured-day markers
}

async function deleteDay(date) {
  const conflicts = apptsInRange(date, 0, 24 * 60);
  if (conflicts.length) {
    if (!(await confirmConflict(conflicts, 'לבטל את כל יום העבודה'))) return;
  } else {
    const ok = await confirmDialog({
      icon:        '📅',
      title:       'ביטול יום עבודה',
      message:     `כל שעות העבודה בתאריך ${fmtDate(date)} יבוטלו, ולקוחות לא יוכלו לקבוע תור ביום זה.`,
      confirmText: 'כן, בטלי את היום',
      cancelText:  'חזרה',
      tone:        'danger',
    });
    if (!ok) return;
  }

  // Remove any existing windows/breaks for the day.
  const { error: delErr } = await MoriyaAuth.sb.from('availability').delete().eq('date', date);
  if (delErr) { alert('שגיאה בביטול היום: ' + delErr.message); return; }

  // Fridays are open by default — record a 'closed' marker so they stay off.
  if (isFridayStr(date)) {
    const { error: insErr } = await MoriyaAuth.sb.from('availability')
      .insert({ date, start_time: '00:00', end_time: '23:59', kind: 'closed' });
    if (insErr) { alert('שגיאה: ' + insErr.message); return; }
  }
  loadDayWindows(date);
  renderAdminCalendar();
}

async function reopenDay(date) {
  const { error } = await MoriyaAuth.sb.from('availability').delete().eq('date', date).eq('kind', 'closed');
  if (error) { alert('שגיאה: ' + error.message); return; }
  loadDayWindows(date);
  renderAdminCalendar();
}

// ─── Appointments management ──────────────────────────────────────────────────
// Full Date of an appointment's start, for time-precise window filtering.
function apptStart(a) {
  return new Date(`${a.date}T${(a.start_time || '00:00').slice(0, 5)}:00`);
}

// An appointment is "past" once its end time has gone by. Past appointments
// are treated as completed: they can no longer be rescheduled or cancelled.
function isPastAppt(a) {
  const end = apptStart(a).getTime() + (Number(a.duration_min) || 0) * 60 * 1000;
  return end < Date.now();
}

// The status to show and to count by. Nothing marks an appointment 'done' in the
// database when its hour passes, so an appointment that has already happened
// still reads 'booked' there — which is why the status is derived from the clock
// everywhere it is used (the cards, the client's chart, the Excel export) rather
// than in one place. A status that was set deliberately is never overridden.
// An urgent request Moriya never decided on before its own slot time passed is
// treated as cancelled everywhere (dashboard, stats, exports) — it never held
// the slot and never reached the calendar, same as if she'd cancelled it
// herself. js/app.js's "My Appointments" hides it from the client outright.
function effectiveStatus(a) {
  if (!a) return '';
  if (a.status === 'pending_urgent_approval') return isPastAppt(a) ? 'cancelled' : 'pending_urgent_approval';
  if (['cancelled', 'done', 'no_show', 'rejected'].includes(a.status)) return a.status;
  return isPastAppt(a) ? 'done' : a.status;
}
const isDoneAppt = a => effectiveStatus(a) === 'done';

// When a cancelled-like appointment actually became cancelled, for display and
// for sorting the cancelled tab newest-first. An explicit cancellation carries
// its own cancelled_at (stamped by the DB trigger); an urgent request nobody
// decided on before its own slot passed was never actively cancelled, so the
// moment it expired — its own start time — stands in for it.
function cancelTimestamp(a) {
  if (a.cancelled_at) return new Date(a.cancelled_at);
  if (a.status === 'pending_urgent_approval') return apptStart(a);
  return null;
}
function fmtDateTime(d) {
  return `${fmtDate(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`)} · ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// Who cancelled it — the actual Google-account name of whoever was logged in
// at the time (same name the clients table shows), stamped server-side by the
// DB trigger from the request's own auth (see schema.sql), so it can't be
// spoofed from the client. An expired, never-decided urgent request was never
// actively cancelled by anyone, so it gets its own label instead.
function cancelledByLabel(a) {
  if (a.status === 'pending_urgent_approval') return 'פג תוקף אוטומטית';
  return a.cancelled_by || null;
}

// The admin appointments list only shows what's still recent — past that, a
// row stays in the database (reports and the Excel export are unaffected) but
// drops off this screen so the list doesn't keep growing forever.
const APPT_DISPLAY_CUTOFF_DAYS = 45;
function withinDisplayWindow(a) {
  return a.date >= dateStrOffset(-APPT_DISPLAY_CUTOFF_DAYS);
}

// Still holds its time slot: not cancelled, and not a declined urgent request
// (a rejected one never got the slot, or gave it up — same as cancelled). An
// unresolved pending_urgent_approval still counts, so Moriya's own scheduling
// views don't let her double-book over a request she hasn't decided on yet.
const occupiesSlot = a => a.status !== 'cancelled' && a.status !== 'rejected';

// A real, counted appointment for revenue/KPI/stat purposes — also excludes
// an urgent request that isn't (or wasn't) actually approved.
const isCountedAppt = a => occupiesSlot(a) && a.status !== 'pending_urgent_approval';

// Brings in money: a counted appointment the client actually came to. A
// no-show is left out of every revenue figure (and the clients-per-day chart).
const isRevenueAppt = a => isCountedAppt(a) && a.status !== 'no_show';

// No-show fees by the appointment that carries them (carrier id → ₪), see
// js/no-show.js. A no-show brings in nothing itself; its fee is revenue of the
// appointment it is collected at — "done" once that one has taken place,
// "future" while it is still ahead — so it lands in that appointment's month.
function noShowFeesByCarrier() {
  const fees = new Map();
  MoriyaNoShow.allocate(dash.appointments).carriedBy.forEach((list, id) =>
    fees.set(id, MoriyaNoShow.sumFees(list)));
  return fees;
}
const noShowFeeOn = (a, fees = noShowFeesByCarrier()) => fees.get(String(a.id)) || 0;
// What an appointment brings in: its own price plus any no-show fee it carries.
const revenueOf = (a, fees) => Number(a.total_price || 0) + noShowFeeOn(a, fees);

// Do two appointments occupy overlapping time on the same day? Used to find
// which other pending urgent requests lose the slot when one is approved.
function overlaps(a, b) {
  if (a.date !== b.date) return false;
  const toMinutes = t => { const [h, m] = t.slice(0, 5).split(':').map(Number); return h * 60 + m; };
  const aStart = toMinutes(a.start_time), aEnd = aStart + (Number(a.duration_min) || 0);
  const bStart = toMinutes(b.start_time), bEnd = bStart + (Number(b.duration_min) || 0);
  return aStart < bEnd && bStart < aEnd;
}

// Narrow upcoming appointments to a relative time window from now.
// Windows are cumulative: 24h = next 24 hours, week = next 7 days,
// month = next 30 days. "all" returns the full upcoming list.
function applyWindowFilter(list) {
  if (dash.apptWindow === 'all') return list;
  const DAY = 24 * 60 * 60 * 1000;
  const now = Date.now();
  const span = dash.apptWindow === '24h' ? DAY
             : dash.apptWindow === 'week' ? 7 * DAY
             : dash.apptWindow === 'month' ? 30 * DAY
             : Infinity;
  return list.filter(a => {
    const t = apptStart(a).getTime();
    return t >= now && t <= now + span;
  });
}

// Each tab has its own fixed order: upcoming and pending read soonest-first,
// done and cancelled read most-recent-first, and 'all' stays chronological
// (oldest to farthest-future) since it spans both directions.
function sortAppointments(list) {
  if (dash.apptFilter === 'cancelled') {
    // Older rows cancelled before cancelled_at existed have no timestamp to
    // sort by, so they fall to the bottom rather than break the order.
    list.sort((a, b) => (cancelTimestamp(b)?.getTime() || 0) - (cancelTimestamp(a)?.getTime() || 0));
  } else {
    list.sort((a, b) => (a.date + a.start_time).localeCompare(b.date + b.start_time));
    // Completed appointments read newest first: the one Moriya just finished
    // — and is most likely here to correct — is at the top.
    if (dash.apptFilter === 'done') list.reverse();
  }
  return list;
}

function renderAppointments() {
  const box = document.getElementById('admin-appts');
  const today = todayStr();
  let list = dash.appointments.slice();
  if (dash.apptFilter === 'upcoming') {
    // Not yet actually booked, so they don't belong among confirmed upcoming
    // appointments — they live in their own 'pending' tab instead.
    list = list.filter(a =>
      a.date >= today && !isPastAppt(a) &&
      !['cancelled', 'pending_urgent_approval', 'rejected'].includes(a.status));
    list = applyWindowFilter(list);
  } else if (dash.apptFilter === 'pending') {
    // An expired, still-undecided request moves to the cancelled tab instead.
    list = list.filter(a => a.status === 'pending_urgent_approval' && !isPastAppt(a));
  } else if (dash.apptFilter === 'cancelled') {
    list = list.filter(a => effectiveStatus(a) === 'cancelled');
  } else if (dash.apptFilter === 'done') {
    // A no-show stays among the past appointments, so the card Moriya just
    // marked doesn't vanish from under her and she can undo it right there.
    list = list.filter(a => isDoneAppt(a) || a.status === 'no_show');
  }
  // Old rows stay in the database for the reports and the Excel export, but
  // fall off the admin screen once they're no longer recent.
  list = list.filter(withinDisplayWindow);
  sortAppointments(list);

  if (!list.length) {
    box.innerHTML = '<p class="avail-empty">אין תורים להצגה.</p>';
    return;
  }

  // Which appointment carries which no-show fee — worked out over every
  // appointment, not just the ones on screen (see js/no-show.js).
  const noShowAlloc = MoriyaNoShow.allocate(dash.appointments);

  box.innerHTML = list.map(a => {
    const time = (a.start_time || '').slice(0, 5);
    const svc = (a.services || []).map(s => s.name).join(', ') || "מניקור לק ג'ל";
    const statusKey   = effectiveStatus(a);
    const statusLabel = STATUS_HE[statusKey] || statusKey;
    // "Cancelled-like" covers both a real cancellation and an urgent request
    // that expired without a decision — effectiveStatus() reads both as
    // 'cancelled', so they share the same card treatment below.
    const cancelledLike = statusKey === 'cancelled';
    // A past appointment is shown as completed; its date and hour are locked,
    // but the treatments on it stay editable (see openServiceEditor).
    const past = !cancelledLike && isPastAppt(a);
    // Reminder only makes sense for an upcoming appointment that has a phone.
    const canRemind = !cancelledLike && !past && a.client_phone;
    const remindBtn = canRemind ? `<button class="appt-btn remind" data-id="${a.id}">💬 שלחי תזכורת</button>` : '';
    // An appointment Moriya moved gets its own notice, so the client hears about
    // the new time from her rather than discovering it.
    const movedBtn = canRemind && movedAppts.has(String(a.id))
      ? `<button class="appt-btn moved" data-id="${a.id}">💬 הודעה על ההזזה</button>` : '';
    // A cancelled appointment keeps one action: telling the client it's off.
    // An auto-expired pending request was never actively cancelled by Moriya,
    // so cancelledAppts never has its id and this stays empty for it — no
    // separate branch needed.
    const cancelledBtn = cancelledLike && cancelledAppts.has(String(a.id)) && a.client_phone
      ? `<button class="appt-btn moved" data-act="cancel-notice" data-id="${a.id}">💬 הודעה על הביטול</button>` : '';
    // A declined urgent request keeps the same kind of one-off notice.
    const rejectedBtn = statusKey === 'rejected' && rejectedAppts.has(String(a.id)) && a.client_phone
      ? `<button class="appt-btn moved" data-act="decline-notice" data-id="${a.id}">💬 הודעה על הדחייה</button>` : '';
    // What was actually done at the appointment is only known once it is over —
    // clients add treatments on the spot — so a completed appointment keeps one
    // action: correcting its treatment list.
    const servicesBtn = `<button class="appt-btn services" data-id="${a.id}">💅 עריכת טיפולים</button>`;
    // A past appointment the client neither came to nor cancelled in time.
    // Marking it charges her its full price at her next appointment.
    const noShowBtn = a.status === 'no_show'
      ? `<button class="appt-btn noshow-undo" data-id="${a.id}">↩️ ביטול סימון "לא התקיים"</button>`
      : `<button class="appt-btn noshow" data-id="${a.id}">🚫 תור שלא התקיים</button>`;
    const pendingBtns = `
      <button class="appt-btn approve" data-id="${a.id}">✅ אישור</button>
      <button class="appt-btn reject" data-id="${a.id}">❌ דחייה</button>`;
    const actions = statusKey === 'pending_urgent_approval' ? pendingBtns
      : statusKey === 'rejected' ? rejectedBtn
      : cancelledLike ? cancelledBtn : past ? `${servicesBtn}${noShowBtn}` : `
      ${movedBtn}
      ${remindBtn}
      <button class="appt-btn edit" data-id="${a.id}">הזזה</button>
      <button class="appt-btn cancel" data-id="${a.id}">ביטול</button>`;
    const cancelTs = cancelledLike ? cancelTimestamp(a) : null;
    const cancelBy = cancelledLike ? cancelledByLabel(a) : null;
    const cancelledAt = cancelTs
      ? `<div class="aac-cancelled-at">🚫 בוטל ב-${fmtDateTime(cancelTs)}${cancelBy ? ` ע"י ${cancelBy}` : ''}</div>` : '';
    const noShowLine = noShowFeeLine(a, noShowAlloc);
    return `<div class="admin-appt-card ${cancelledLike ? 'is-cancelled' : ''}${past ? ' is-past' : ''}">
      <div class="aac-main">
        <div class="aac-when"><strong>📅 ${fmtDate(a.date)}</strong> · ⏰ ${time} <span class="aac-dow">(${dowLabel(a.date)})</span></div>
        <div class="aac-client">👤 ${a.client_name} · 📞 ${a.client_phone || '—'}</div>
        <div class="aac-svc">${svc}</div>
        ${cancelledAt}
        ${noShowLine}
      </div>
      <div class="aac-side">
        <span class="aac-price">${ils(Number(a.total_price || 0))}</span>
        <span class="aac-dur">${a.duration_min} דק'</span>
        <span class="aac-status st-${statusKey}">${statusLabel}</span>
      </div>
      <div class="aac-actions">${actions}</div>
    </div>`;
  }).join('');

  box.querySelectorAll('.appt-btn.remind').forEach(b =>
    b.addEventListener('click', () => sendReminder(b.dataset.id)));
  box.querySelectorAll('.appt-btn.moved').forEach(b => b.addEventListener('click', () => {
    const fn = b.dataset.act === 'cancel-notice' ? sendCancelNotice
             : b.dataset.act === 'decline-notice' ? sendDeclineNotice
             : sendMoveNotice;
    fn(b.dataset.id);
  }));
  box.querySelectorAll('.appt-btn.edit').forEach(b =>
    b.addEventListener('click', () => openReschedule(b.dataset.id)));
  box.querySelectorAll('.appt-btn.services').forEach(b =>
    b.addEventListener('click', () => openServiceEditor(b.dataset.id)));
  box.querySelectorAll('.appt-btn.noshow').forEach(b =>
    b.addEventListener('click', () => markNoShow(b.dataset.id)));
  box.querySelectorAll('.appt-btn.noshow-undo').forEach(b =>
    b.addEventListener('click', () => undoNoShow(b.dataset.id)));
  box.querySelectorAll('.appt-btn.cancel').forEach(b =>
    b.addEventListener('click', () => adminCancel(b.dataset.id)));
  box.querySelectorAll('.appt-btn.approve').forEach(b =>
    b.addEventListener('click', () => adminApprove(b.dataset.id)));
  box.querySelectorAll('.appt-btn.reject').forEach(b =>
    b.addEventListener('click', () => adminReject(b.dataset.id)));
}

// ─── Clients table ──────────────────────────────────────────────────────────────
const MUTED = '<span class="cl-muted">—</span>';

// Format a timestamptz as DD/MM/YYYY, optionally with HH:MM. Empty → em dash.
function fmtStamp(ts, withTime) {
  if (!ts) return MUTED;
  const d = new Date(ts);
  if (isNaN(d.getTime())) return MUTED;
  const date = `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
  return withTime ? `${date} ${pad(d.getHours())}:${pad(d.getMinutes())}` : date;
}

function renderClients() {
  const tbody = document.getElementById('clients-tbody');
  if (!tbody) return;

  const q = dash.clientsQuery.trim().toLowerCase();
  let list = dash.clients;
  if (q) {
    list = list.filter(c =>
      (c.full_name || '').toLowerCase().includes(q) ||
      (c.phone || '').toLowerCase().includes(q) ||
      (c.email || '').toLowerCase().includes(q));
  }

  if (!list.length) {
    const msg = q ? 'לא נמצאו לקוחות תואמות' : 'אין עדיין לקוחות';
    tbody.innerHTML = `<tr><td colspan="9" class="clients-empty">${msg}</td></tr>`;
    return;
  }

  // Out of edit mode the permission checkbox is disabled outright, so the column
  // can still be read but not changed by a stray tap. The remove button is only
  // rendered while editing; CSS hides its column too, so the table keeps its
  // shape. The name likewise turns into a text box only while editing — outside
  // it, it stays the plain handle that opens the client's details card.
  const editing = dash.clientsEditing;
  tbody.innerHTML = list.map(c => `
    <tr class="client-row" data-client-id="${c.id}">
      <td class="cl-name">${editing
        ? `<input type="text" class="cl-name-input" data-client-id="${c.id}"
                  value="${escAttr(c.full_name || '')}" placeholder="שם הלקוחה"
                  autocomplete="off" spellcheck="false"
                  aria-label="שם הלקוחה — ניתן לעריכה" />`
        : (c.full_name || MUTED)}</td>
      <td dir="ltr" style="text-align:right;">${c.phone || MUTED}</td>
      <td dir="ltr" style="text-align:right;">${c.email || MUTED}</td>
      <td>${fmtStamp(c.last_appointment, true)}</td>
      <td>${fmtStamp(c.last_login, true)}</td>
      <td>${fmtStamp(c.created_at, false)}</td>
      <td>${fmtStamp(c.policy_accepted_at, true)}</td>
      <td class="cl-fg">
        <label class="fg-toggle" title="הרשאה לקביעת תור ללק ג'ל ברגליים">
          <input type="checkbox" class="fg-check" data-client-id="${c.id}"
                 ${c.feet_gel_allowed ? 'checked' : ''} ${editing ? '' : 'disabled'} />
          <span class="fg-box"></span>
        </label>
      </td>
      <td class="cl-del">
        ${editing ? `<button type="button" class="cl-del-btn" data-client-id="${c.id}"
                       title="הסרת הלקוחה" aria-label="הסרת ${escAttr(c.full_name || c.email || 'הלקוחה')}">🗑</button>` : ''}
      </td>
    </tr>`).join('');

  settleClientsScroll();
}

// After the rows are (re)drawn, nudge the scroller by a pixel and back: iOS
// Safari otherwise leaves the pinned name column unpainted until a manual swipe.
// Only the first draw also brings the table to its right-hand start (the names);
// later redraws — each search keystroke, an edit — stay wherever she scrolled.
let clientsScrollSettled = false;
function settleClientsScroll() {
  const wrap = document.querySelector('.clients-table-wrap');
  if (!wrap) return;
  const target = clientsScrollSettled ? wrap.scrollLeft : 0;
  clientsScrollSettled = true;
  requestAnimationFrame(() => {
    // In RTL the start (right edge) is scrollLeft 0; scrolled-left is negative.
    wrap.scrollLeft = target === 0 ? -1 : target + 1;
    requestAnimationFrame(() => { wrap.scrollLeft = target; });
  });
}

// Escape a value going into a double-quoted HTML attribute.
function escAttr(s) {
  return String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Turn the clients list's edit mode on or off and re-render to match. Leaving
// edit mode is always allowed; entering it is a deliberate choice from the ⋮ menu.
function setClientsEditing(on) {
  // Leaving edit mode straight from a name box must not lose what she just typed.
  // Safari doesn't focus a button on click, so the box may never blur on its own
  // before the table is redrawn without it — flush it here, while edit mode is
  // still on, since the save refuses to run once the flag is off.
  const focused = document.activeElement;
  if (dash.clientsEditing && focused && focused.classList.contains('cl-name-input')) {
    saveClientName(focused);
  }

  dash.clientsEditing = !!on;

  const table  = document.getElementById('clients-table');
  const banner = document.getElementById('clients-edit-banner');
  const label  = document.getElementById('clients-edit-label');
  if (table)  table.classList.toggle('is-editing', dash.clientsEditing);
  if (banner) banner.hidden = !dash.clientsEditing;
  if (label)  label.textContent = dash.clientsEditing ? 'סיום עריכה' : 'עריכת הרשימה';

  // The details card is pinned to a row that is about to be redrawn, and while
  // editing the name is a text box rather than the handle that opens it — so
  // close it either way instead of leaving it stranded on a stale client.
  document.getElementById('client-panel')?.classList.remove('is-open');

  renderClients();
}

// Rename a client straight from the table. The name on the profile is the one
// she is greeted by on the site and the one her booking form starts prefilled
// with, so this is where a Google name in English becomes the Hebrew name Moriya
// actually calls her by — and it sticks, including after she logs out and back
// in with Google.
//
// Saved when the box loses focus or on Enter; Escape puts the old name back. An
// empty box is not a rename — it is restored rather than saved, so no client can
// be left nameless. Past appointments keep the name they were booked under.
async function saveClientName(input) {
  const id     = input.dataset.clientId;
  const client = dash.clients.find(c => String(c.id) === String(id));
  if (!client || !dash.clientsEditing) return;

  // Blur and the flush in setClientsEditing can both land on the same box; the
  // second one must not fire a duplicate write or a duplicate redraw.
  if (input.dataset.saving === '1') return;

  const prev = client.full_name || '';
  const name = input.value.trim();
  // Nothing worth a round trip: an emptied box, or the same name back again
  // (assigning it also tidies away any stray spaces she typed).
  if (!name || name === prev) { input.value = prev; return; }

  input.dataset.saving = '1';
  input.disabled = true;
  const { error } = await MoriyaAuth.sb
    .from('profiles').update({ full_name: name }).eq('id', id);
  input.disabled = false;
  delete input.dataset.saving;

  if (error) {
    // Put the stored name back, so the table never shows a rename that isn't in
    // the database.
    input.value = prev;
    flashClientName(input, 'is-error');
    alert('שגיאה בשמירת השם: ' + error.message);
    return;
  }

  client.full_name = name;

  // The row can be redrawn mid-save — leaving the box for the search field saves
  // it and then re-renders the table on the very next keystroke, while this call
  // is still in flight. That render drew the old name, so redraw it now that the
  // new one is stored; the box she typed in is gone, so there is nothing to flash.
  if (!input.isConnected) { renderClients(); return; }

  // Otherwise the local copy above is enough: re-rendering here would tear the
  // box out from under her while she is still working down the list.
  input.value = name;
  flashClientName(input, 'is-saved');
}

// Briefly tint a name box green (saved) or red (failed). Any previous flash is
// cleared first so quick successive edits don't leave a stale colour behind.
const nameFlashTimers = new Map();
function flashClientName(input, cls) {
  const id = input.dataset.clientId;
  clearTimeout(nameFlashTimers.get(id));
  input.classList.remove('is-saved', 'is-error');
  input.classList.add(cls);
  nameFlashTimers.set(id, setTimeout(() => input.classList.remove(cls), 1500));
}

// Grant or revoke a client's access to the feet gel-polish treatment. Every
// change is confirmed first, and the checkbox is put back the way it was if the
// admin cancels or the save fails — so the column always shows what is actually
// in the database. Clients can't set this themselves: the schema's
// guard_feet_gel_allowed() trigger rejects the change for anyone but an admin.
async function toggleFeetGel(cb) {
  const id     = cb.dataset.clientId;
  const client = dash.clients.find(c => String(c.id) === String(id));
  if (!client) return;

  // Belt and braces: the checkbox is rendered disabled outside edit mode, so this
  // should be unreachable — but the permission must never turn on a UI detail.
  if (!dash.clientsEditing) { cb.checked = !!client.feet_gel_allowed; return; }

  const grant = cb.checked;
  const name  = client.full_name || client.email || 'הלקוחה';
  const ok = await confirmDialog({
    icon:  grant ? '🦶' : '🚫',
    title: grant ? "להוסיף הרשאה ללק ג'ל ברגליים?" : "להסיר את ההרשאה ללק ג'ל ברגליים?",
    message: grant
      ? `${name} תראה את הטיפול ותוכל לקבוע אותו (60 דק' · 160 ₪), לבד או יחד עם מניקור.`
      : `${name} לא תראה יותר את הטיפול ולא תוכל לקבוע אותו. תורים שכבר נקבעו לא ישתנו.`,
    confirmText: grant ? 'כן, הוסיפי הרשאה' : 'כן, הסירי הרשאה',
    cancelText:  'ביטול',
    tone:        grant ? 'safe' : 'danger',
  });
  if (!ok) { cb.checked = !grant; return; }

  cb.disabled = true;
  const { error } = await MoriyaAuth.sb
    .from('profiles').update({ feet_gel_allowed: grant }).eq('id', id);
  cb.disabled = false;

  if (error) {
    cb.checked = !grant;
    alert('שגיאה בעדכון ההרשאה: ' + error.message);
    return;
  }
  client.feet_gel_allowed = grant;
}

// Remove a client from the salon. Only reachable from edit mode, and always
// confirmed first — spelling out what survives, because "delete" reads like it
// might take the appointment history with it, and it doesn't.
//
// The actual deletion runs server-side (/api/delete-client): it removes the
// Google identity itself, not just the profile row, so a deleted client cannot
// linger as a signed-in user with no profile. Her past appointments stay on the
// books under her name, so revenue and the charts are unaffected.
async function deleteClient(btn) {
  const id     = btn.dataset.clientId;
  const client = dash.clients.find(c => String(c.id) === String(id));
  if (!client || !dash.clientsEditing) return;

  const name  = client.full_name || client.email || 'הלקוחה';
  const today = todayStr();
  // Appointments she has coming up: those stay in the calendar and in the
  // dashboard, but she loses the ability to see or change them herself.
  const upcoming = dash.appointments.filter(a =>
    a.user_id === client.id && a.status === 'booked' && a.date >= today).length;

  const ok = await confirmDialog({
    icon:  '🗑',
    title: `להסיר את ${name} מרשימת הלקוחות?`,
    message: upcoming
      ? `ל${name} יש ${upcoming === 1 ? 'תור עתידי אחד' : `${upcoming} תורים עתידיים`}. התורים יישארו ביומן ובלוח הבקרה, אבל היא לא תוכל לראות או לשנות אותם יותר. כדאי לבטל אותם קודם אם אינך מעוניינת בהם.`
      : `${name} תוסר מהרשימה ותנותק מהאתר. היסטוריית התורים וההכנסות שלה תישמר.`,
    html: `<p style="margin:0;color:#8a8a8a;font-size:0.85rem;">אם היא תתחבר שוב עם Google בעתיד, היא תיווצר כלקוחה חדשה — בלי ההרשאות שהיו לה.</p>`,
    confirmText: 'כן, הסירי אותה',
    cancelText:  'ביטול',
    tone:        'danger',
  });
  if (!ok) return;

  btn.disabled = true;
  let res, payload;
  try {
    const accessToken = await getAccessToken();
    res = await fetch(`${API_BASE}/api/delete-client`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: id, accessToken }),
    });
    payload = await res.json().catch(() => ({}));
  } catch (e) {
    btn.disabled = false;
    alert('ההסרה נכשלה: ' + e.message);
    return;
  }

  if (!res.ok || !payload.success) {
    btn.disabled = false;
    const reasons = {
      not_configured:     'ההסרה לא מוגדרת בשרת (חסר מפתח service role).',
      not_authorized:     'אין הרשאה לבצע את הפעולה.',
      cannot_delete_self: 'אי אפשר להסיר את המשתמשת שאיתה את מחוברת.',
      cannot_delete_admin:'אי אפשר להסיר משתמשת ניהול.',
    };
    alert('ההסרה נכשלה: ' + (reasons[payload.error] || payload.error || `שגיאת שרת (${res.status})`));
    return;
  }

  // Drop her locally rather than reloading the whole dashboard, and detach the
  // appointments that were hers so the details popover can't be opened on a
  // client who no longer exists.
  dash.clients = dash.clients.filter(c => String(c.id) !== String(id));
  dash.clientsCount = dash.clients.length;
  dash.appointments.forEach(a => { if (a.user_id === client.id) a.user_id = null; });

  renderKPIs();
  renderClients();
  document.getElementById('client-panel')?.classList.remove('is-open');
}

// Tally a client's appointments by status (matched on user_id). Counted by the
// effective status, so an appointment that has already happened shows up as
// completed rather than still-upcoming, and an urgent request that expired
// without a decision counts as cancelled (see effectiveStatus()). A still-open
// request or a declined one never became a real appointment, so those alone
// are excluded — same as staying out of every bucket in the pie chart below.
function clientStats(clientId) {
  const appts = dash.appointments.filter(a =>
    a.user_id === clientId && !['pending_urgent_approval', 'rejected'].includes(effectiveStatus(a)));
  const by = s => appts.filter(a => effectiveStatus(a) === s).length;
  return {
    total:     appts.length,
    done:      by('done'),
    booked:    by('booked'),
    cancelled: by('cancelled'),
    noShow:    by('no_show'),
  };
}

// Fill the details popover with a client's stats and draw the chart.
function showClientPanel(client) {
  const st = clientStats(client.id);
  document.getElementById('cp-name').textContent = client.full_name || 'לקוחה ללא שם';
  document.getElementById('cp-sub').textContent  = client.phone || client.email || '';
  document.getElementById('cstat-total').textContent     = st.total;
  document.getElementById('cstat-done').textContent      = st.done;
  document.getElementById('cstat-cancelled').textContent = st.cancelled;
  renderClientPie(st);
}

// On-brand doughnut of the client's appointment mix. Empty statuses are dropped.
function renderClientPie(st) {
  const canvas = document.getElementById('client-pie');
  const empty  = document.getElementById('client-chart-empty');
  if (dash.charts.clientPie) { dash.charts.clientPie.destroy(); dash.charts.clientPie = null; }

  const segs = [
    { label: 'בוצעו',    value: st.done,      color: '#e85880' },
    { label: 'עתידיים',  value: st.booked,    color: '#ff9ab5' },
    { label: 'בוטלו',    value: st.cancelled, color: '#cfcfcf' },
    { label: 'לא הגיעה', value: st.noShow,    color: '#c9966c' },
  ].filter(s => s.value > 0);

  if (!segs.length) {
    canvas.style.display = 'none';
    empty.style.display  = 'flex';
    return;
  }
  canvas.style.display = 'block';
  empty.style.display  = 'none';

  const heebo = "'Heebo', sans-serif";
  dash.charts.clientPie = new Chart(canvas, {
    type: 'doughnut',
    data: {
      labels: segs.map(s => s.label),
      datasets: [{
        data: segs.map(s => s.value),
        backgroundColor: segs.map(s => s.color),
        borderColor: '#ffffff',
        borderWidth: 2,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '58%',
      plugins: {
        legend: {
          position: 'bottom',
          labels: { font: { family: heebo, size: 12 }, color: '#4a4a4a', padding: 12,
                    usePointStyle: true, pointStyle: 'circle' },
        },
        tooltip: { bodyFont: { family: heebo }, titleFont: { family: heebo } },
      },
    },
  });
}

function wireClientsControls() {
  const search = document.getElementById('clients-search');
  if (search) search.addEventListener('input', e => {
    dash.clientsQuery = e.target.value;
    renderClients();
  });

  wireClientsMenu();

  const tbody = document.getElementById('clients-tbody');
  const panel = document.getElementById('client-panel');
  if (!tbody || !panel) return;

  const canHover = window.matchMedia('(hover: hover)').matches;
  let activeId = null;
  const clearActive = () =>
    tbody.querySelectorAll('.client-row.is-active').forEach(r => r.classList.remove('is-active'));

  // Open the popover for a row. Guarded on the client id so moving the pointer
  // within a row doesn't redraw the chart repeatedly.
  const open = row => {
    if (row.dataset.clientId !== activeId) {
      activeId = row.dataset.clientId;
      clearActive();
      row.classList.add('is-active');
      const client = dash.clients.find(c => String(c.id) === row.dataset.clientId);
      if (client) showClientPanel(client);
    }
    panel.classList.add('is-open');
  };
  const close = () => { panel.classList.remove('is-open'); activeId = null; clearActive(); };

  // Feet gel-polish access, toggled per client straight from the table.
  // Only live in edit mode — outside it the checkbox is rendered disabled.
  tbody.addEventListener('change', e => {
    const cb = e.target.closest('.fg-check');
    if (cb) toggleFeetGel(cb);
  });

  // Removing a client. The button only exists while editing.
  tbody.addEventListener('click', e => {
    const btn = e.target.closest('.cl-del-btn');
    if (btn) { e.stopPropagation(); deleteClient(btn); }
  });

  // Renaming a client. The text box only exists in edit mode. Leaving it saves,
  // and so does Enter (by leaving it); Escape restores the stored name first, so
  // the save that follows finds nothing changed and does nothing.
  tbody.addEventListener('focusout', e => {
    const input = e.target.closest('.cl-name-input');
    if (input) saveClientName(input);
  });
  tbody.addEventListener('keydown', e => {
    const input = e.target.closest('.cl-name-input');
    if (!input) return;
    if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
    if (e.key === 'Escape') {
      // Swallowed, so abandoning an edit doesn't also close the ⋮ menu.
      e.stopPropagation();
      const client = dash.clients.find(c => String(c.id) === String(input.dataset.clientId));
      input.value = (client && client.full_name) || '';
      input.blur();
    }
  });

  // The client's name is the handle for the details card — tapped on a phone,
  // hovered on a desktop. The rest of the row is inert, so reading the table (or
  // reaching the permission toggle at its end) never pops the chart open unasked.
  // While editing, the cell holds a text box instead and stops being a handle
  // altogether — on a phone the card opens as a modal, which would land on top
  // of the very name she is trying to type.
  const nameCellOf = e => (dash.clientsEditing ? null : e.target.closest('.cl-name'));

  // Tap/click opens on every device (the only trigger on touch).
  tbody.addEventListener('click', e => {
    const cell = nameCellOf(e);
    if (cell) open(cell.closest('.client-row'));
  });

  if (canHover) {
    // Desktop: moving between names updates the left-pinned popover live, and
    // moving off them hides it again; so does leaving the table altogether.
    tbody.addEventListener('mouseover', e => {
      const cell = nameCellOf(e);
      if (cell) open(cell.closest('.client-row'));
      else      close();
    });
    const wrap = document.querySelector('.clients-table-wrap');
    if (wrap) wrap.addEventListener('mouseleave', close);
  } else {
    // Touch: close the modal via the ✕ button or a tap on the backdrop.
    const closeBtn = document.getElementById('cp-close');
    if (closeBtn) closeBtn.addEventListener('click', close);
    panel.addEventListener('click', e => { if (e.target === panel) close(); });
  }
}

// The ⋮ menu above the clients table. It holds a single entry today — edit mode
// on/off — but is the place any future list-wide action belongs.
function wireClientsMenu() {
  const btn    = document.getElementById('clients-menu-btn');
  const menu   = document.getElementById('clients-menu');
  const toggle = document.getElementById('clients-edit-toggle');
  const done   = document.getElementById('clients-edit-done');
  if (!btn || !menu || !toggle) return;

  const closeMenu = () => {
    menu.hidden = true;
    btn.classList.remove('is-open');
    btn.setAttribute('aria-expanded', 'false');
  };
  const openMenu = () => {
    menu.hidden = false;
    btn.classList.add('is-open');
    btn.setAttribute('aria-expanded', 'true');
  };

  btn.addEventListener('click', e => {
    e.stopPropagation();
    menu.hidden ? openMenu() : closeMenu();
  });

  toggle.addEventListener('click', () => {
    setClientsEditing(!dash.clientsEditing);
    closeMenu();
  });

  // "סיום עריכה" on the banner – the way out without reopening the menu.
  if (done) done.addEventListener('click', () => setClientsEditing(false));

  // Click-away and Escape close the menu (they never leave edit mode: that is
  // its own deliberate choice, so an accidental click can't silently re-lock
  // the table mid-edit).
  document.addEventListener('click', e => {
    if (!menu.hidden && !menu.contains(e.target) && e.target !== btn) closeMenu();
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !menu.hidden) { closeMenu(); btn.focus(); }
  });
}

async function adminCancel(id) {
  const appt = dash.appointments.find(a => String(a.id) === String(id));
  if (!appt || appt.status === 'cancelled' || isPastAppt(appt)) return;
  const ok = await confirmDialog({
    icon:        '🗓️',
    title:       'ביטול תור',
    message:     `התור של ${appt.client_name} בתאריך ${fmtDate(appt.date)} יבוטל ויוסר מהיומן.`,
    confirmText: 'כן, בטלי את התור',
    cancelText:  'חזרה',
    tone:        'danger',
  });
  if (!ok) return;

  // Best-effort calendar sync (works for past appointments too).
  let calOk = true;
  try {
    if (appt.google_event_id) {
      const accessToken = await getAccessToken();
      const r = await fetch(`${API_BASE}/api/manage-booking`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel', eventId: appt.google_event_id, accessToken }),
      });
      calOk = r.ok;
    }
  } catch (e) { calOk = false; console.warn('calendar cancel failed:', e.message); }

  // Source of truth: mark cancelled in Supabase.
  const { error } = await MoriyaAuth.sb.from('appointments').update({ status: 'cancelled' }).eq('id', id);
  if (error) { alert('הביטול נכשל: ' + error.message); return; }
  appt.status = 'cancelled';
  if (!calOk) alert('התור בוטל במערכת, אך ייתכן שלא הוסר מיומן Google — כדאי לבדוק ידנית.');

  // Someone may be waiting for this exact date — best-effort, never blocks.
  fetch(`${API_BASE}/api/waitlist-notify`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date: appt.date })
  }).catch(() => {});

  cancelledAppts.add(String(appt.id));
  renderKPIs(); renderCharts(); renderAppointments(); refreshDayView(); renderWaitlist();
  offerCancelNotice(appt);
}

// Approve an urgent (<48h) request: create the calendar event now (reusing
// /api/book, the same endpoint the normal booking flow uses — her own
// accessToken is what lets it through the server-side 48h gate in
// netlify/functions/book.js), then mark it booked. Any other pending request
// still queued for the same slot automatically loses and is offered a decline
// notice right after — see the "two clients, same slot" race in the plan.
async function adminApprove(id) {
  const appt = dash.appointments.find(a => String(a.id) === String(id));
  if (!appt || appt.status !== 'pending_urgent_approval') return;
  const ok = await confirmDialog({
    icon:        '✅',
    title:       'אישור בקשה דחופה',
    message:     `הבקשה של ${appt.client_name} ל-${fmtDate(appt.date)} בשעה ${appt.start_time.slice(0, 5)} תאושר ותיווסף ליומן.`,
    confirmText: 'כן, אשרי',
    cancelText:  'חזרה',
    tone:        'safe',
  });
  if (!ok) return;

  const accessToken = await getAccessToken();
  let eventId = null;
  // /api/book refuses a time something else on the calendar already overlaps
  // (409). That's her call to make, not a hard stop: she's warned, and only if
  // she confirms is the request resent with `force`, which the server honours
  // for an admin token alone.
  const send = force => fetch(`${API_BASE}/api/book`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      date: appt.date, time: appt.start_time.slice(0, 5), duration: appt.duration_min,
      clientName: appt.client_name, clientPhone: appt.client_phone, notes: appt.notes,
      services: appt.services, totalPrice: appt.total_price, userId: appt.user_id, accessToken,
      ...(force ? { force: true } : {}),
    }),
  });
  try {
    let r = await send(false);
    if (r.status === 409) {
      const goAhead = await confirmDialog({
        icon:        '⚠️',
        title:       'השעה כבר תפוסה ביומן',
        message:     `ביומן כבר יש אירוע שחופף ל-${fmtDate(appt.date)} בשעה ${appt.start_time.slice(0, 5)}. לאשר את הבקשה בכל זאת?`,
        confirmText: 'כן, אשרי בכל זאת',
        cancelText:  'חזרה',
        tone:        'danger',
      });
      if (!goAhead) return;
      r = await send(true);
    }
    if (r.ok) { const data = await r.json().catch(() => ({})); eventId = data.eventId || null; }
  } catch (e) { console.warn('urgent approve calendar create failed:', e.message); }

  if (!eventId) { alert('יצירת האירוע ביומן נכשלה — נסי שוב.'); return; }

  const { error } = await MoriyaAuth.sb.from('appointments')
    .update({ status: 'booked', google_event_id: eventId }).eq('id', id);
  if (error) { alert('האישור נכשל: ' + error.message); return; }
  appt.status = 'booked';
  appt.google_event_id = eventId;

  const losers = dash.appointments.filter(a =>
    a.status === 'pending_urgent_approval' && String(a.id) !== String(id) && overlaps(a, appt));
  for (const loser of losers) {
    const { error: loserErr } = await MoriyaAuth.sb.from('appointments')
      .update({ status: 'rejected' }).eq('id', loser.id);
    if (loserErr) { console.warn('auto-reject failed:', loserErr.message); continue; }
    loser.status = 'rejected';
    rejectedAppts.add(String(loser.id));
  }

  renderKPIs(); renderCharts(); renderAppointments(); refreshDayView();
  await offerApprovedNotice(appt);
  for (const loser of losers) await offerDeclineNotice(loser);
}

// Decline an urgent request. It never reached the calendar, so nothing to
// undo there — just mark it and offer to tell the client.
async function adminReject(id) {
  const appt = dash.appointments.find(a => String(a.id) === String(id));
  if (!appt || appt.status !== 'pending_urgent_approval') return;
  const ok = await confirmDialog({
    icon:        '❌',
    title:       'דחיית בקשה',
    message:     `הבקשה של ${appt.client_name} ל-${fmtDate(appt.date)} בשעה ${appt.start_time.slice(0, 5)} תידחה. היא לא נמצאת ביומן ולא תתווסף אליו.`,
    confirmText: 'כן, דחי את הבקשה',
    cancelText:  'חזרה',
    tone:        'danger',
  });
  if (!ok) return;

  const { error } = await MoriyaAuth.sb.from('appointments').update({ status: 'rejected' }).eq('id', id);
  if (error) { alert('הדחייה נכשלה: ' + error.message); return; }
  appt.status = 'rejected';

  rejectedAppts.add(String(appt.id));
  renderKPIs(); renderAppointments();
  offerDeclineNotice(appt);
}

// ── Reschedule modal ──
let reschedTarget = null;
let reschedSelDate = null;
let reschedSelTime = null;
let reschedDay = {};           // the shown day, as read by the schedule model
let reschedShut = false;       // the shown day has no working hours (yet)
let reschedCalYear = new Date().getFullYear();
let reschedCalMonth = new Date().getMonth();

// `sameDay` opens the modal on the hour alone — the day view's default, since a
// move there is almost always a shift within the day being looked at. The date
// is one button away.
function openReschedule(id, sameDay) {
  const appt = dash.appointments.find(a => String(a.id) === String(id));
  if (!appt || appt.status === 'cancelled' || isPastAppt(appt)) return;
  reschedTarget  = appt;
  reschedSelDate = appt.date;
  reschedSelTime = (appt.start_time || '').slice(0, 5);
  const [Y, M] = appt.date.split('-').map(Number);
  reschedCalYear  = Y;
  reschedCalMonth = M - 1;

  const svc = (appt.services || []).map(s => s.name).join(' · ') || "מניקור לק ג'ל";
  document.getElementById('resched-sub').textContent = appt.client_name;
  document.getElementById('resched-current').innerHTML = `
    <span class="rc-label">המועד הנוכחי</span>
    <span class="rc-when">📅 ${dowLabel(appt.date)} · ${fmtDate(appt.date)} · ⏰ ${appt.start_time.slice(0, 5)}</span>
    <span class="rc-svc">${svc} · ${appt.duration_min} דק'</span>`;
  document.getElementById('resched-feedback').textContent = '';
  document.getElementById('resched-feedback').className = 'avail-feedback';

  // Back to the picker: the "done" panel belongs to the move just before it.
  document.getElementById('resched-done').style.display = 'none';
  document.getElementById('resched-picker').style.display = '';
  document.getElementById('resched-current').style.display = '';
  document.getElementById('resched-save').style.display = '';

  showReschedDate(!sameDay);
  document.getElementById('resched-title').textContent =
    sameDay ? 'הזזת שעה' : 'הזזת תור';

  renderReschedCalendar().then(() => loadReschedSlots(reschedSelDate));
  document.getElementById('resched-modal').style.display = 'flex';
}

// Show the calendar, or fold it away behind the "another date" button.
function showReschedDate(open) {
  document.getElementById('resched-cal-box').style.display   = open ? '' : 'none';
  document.getElementById('resched-other-date').style.display = open ? 'none' : '';
}

async function renderReschedCalendar() {
  const box   = document.getElementById('resched-cal-box');
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const states = await getMonthDayStates(reschedCalYear, reschedCalMonth);

  const firstDow    = new Date(reschedCalYear, reschedCalMonth, 1).getDay();
  const daysInMonth = new Date(reschedCalYear, reschedCalMonth + 1, 0).getDate();

  let html = `
    <div class="cal-header">
      <button class="cal-nav" id="resched-cal-prev">›</button>
      <h4>${HE_MONTHS[reschedCalMonth]} ${reschedCalYear}</h4>
      <button class="cal-nav" id="resched-cal-next">‹</button>
    </div>
    <div class="cal-grid">
      ${HE_DAY_NAMES.map(d => `<div class="cal-day-name">${d}</div>`).join('')}`;
  for (let i = 0; i < firstDow; i++) html += '<div class="cal-day empty"></div>';
  for (let day = 1; day <= daysInMonth; day++) {
    const d = new Date(reschedCalYear, reschedCalMonth, day);
    const dateStr = `${reschedCalYear}-${pad(reschedCalMonth + 1)}-${pad(day)}`;
    const isPast  = d < today;
    const info    = states.get(dateStr);
    const isOpen  = !isPast && effectiveOpen(dateStr, info).length > 0;
    // Any day ahead can take the appointment: one without working hours is
    // opened for exactly the appointment's hours when the move is saved.
    let cls = 'cal-day';
    if (isPast) cls += ' past';
    else if (isOpen) cls += ' has-windows friday-avail';
    else cls += ' resched-shut';
    if (info && info.closed) cls += ' is-closed';
    if (dateStr === reschedSelDate) cls += ' selected';
    html += `<div class="${cls}" ${isPast ? '' : `data-date="${dateStr}"`}>${day}</div>`;
  }
  html += '</div>';
  box.innerHTML = html;

  document.getElementById('resched-cal-prev').addEventListener('click', () => {
    reschedCalMonth--; if (reschedCalMonth < 0) { reschedCalMonth = 11; reschedCalYear--; } renderReschedCalendar();
  });
  document.getElementById('resched-cal-next').addEventListener('click', () => {
    reschedCalMonth++; if (reschedCalMonth > 11) { reschedCalMonth = 0; reschedCalYear++; } renderReschedCalendar();
  });
  box.querySelectorAll('.cal-day[data-date]').forEach(c =>
    c.addEventListener('click', () => selectReschedDate(c.dataset.date)));
}

function selectReschedDate(dateStr) {
  reschedSelDate = dateStr;
  reschedSelTime = null;
  document.querySelectorAll('#resched-cal-box .cal-day').forEach(c => c.classList.remove('selected'));
  document.querySelector(`#resched-cal-box .cal-day[data-date="${dateStr}"]`)?.classList.add('selected');
  loadReschedSlots(dateStr);
}

// What a move to `start` would actually disturb, or null when it disturbs
// nothing. The grid offers the tidy slots on the 90-minute rhythm; here only
// real clashes count, because an hour off the rhythm is still a perfectly good
// hour when the day has room for it.
function reschedConflict(dateStr, day, start) {
  const end  = start + (Number(reschedTarget.duration_min) || 0);
  const wins = MoriyaSchedule.openWindows(dateStr, day);
  // A day with no hours at all is opened around the appointment on save.
  if (wins.length && !wins.some(w => start >= w.start && end <= w.end)) return 'מחוץ לשעות העבודה';

  // Another client would have to move for this one. A rejected urgent request
  // never held the slot, same as cancelled.
  const clash = dash.appointments.find(a => {
    if (a.date !== dateStr || a.status === 'cancelled' || a.status === 'rejected' ||
        String(a.id) === String(reschedTarget.id)) return false;
    const s = toMin((a.start_time || '00:00').slice(0, 5));
    return start < s + (Number(a.duration_min) || 0) && end > s;
  });
  if (clash) return `מתנגשת בתור של ${clash.client_name}`;

  const brk = MoriyaSchedule.dayBreaks(dateStr, day);
  // The fixed break is meant to be bitten into: an appointment may run into it
  // and stop at its end. Starting inside it, or running past it, is not biting.
  if (brk.big && ((start >= brk.big.start && start < brk.big.end) ||
                  (start < brk.big.start && end > brk.big.end))) return 'נופלת בהפסקה';
  if ((day.block || []).some(b => start < b.end && end > b.start)) return 'נופלת בהפסקה קבועה';
  // The floating break isn't bitten, it's pushed — worth saying out loud.
  if (brk.float && end > brk.float.notBefore && start < brk.float.notBefore + brk.float.len) {
    return 'תדחה את ההפסקה';
  }
  return null;
}

// Times the day genuinely has room for, sliced by the same rules clients get —
// breaks included, so a move never lands on top of one by accident.
async function reschedFreeStarts(dateStr) {
  const [Y, M] = dateStr.split('-').map(Number);
  const states = await getMonthDayStates(Y, M - 1);
  const day    = states.get(dateStr) || {};
  reschedDay   = day;
  const today  = todayStr();
  const notBefore = dateStr === today ? new Date().getHours() * 60 + new Date().getMinutes() : undefined;

  // The appointment being moved doesn't block itself.
  const busy = dash.appointments
    .filter(a => a.date === dateStr && occupiesSlot(a) && String(a.id) !== String(reschedTarget.id))
    .map(a => {
      const s = toMin((a.start_time || '00:00').slice(0, 5));
      return { start: s, end: s + (Number(a.duration_min) || 0) };
    });

  return MoriyaSchedule.availableStarts(reschedTarget.duration_min, dateStr, day, busy, notBefore);
}

async function loadReschedSlots(dateStr) {
  const box  = document.getElementById('resched-slots-box');
  const grid = document.getElementById('resched-slots-grid');
  const lbl  = document.getElementById('resched-date-label');
  box.style.display = 'block';
  lbl.textContent = `${dowLabel(dateStr)} · ${fmtDate(dateStr)}`;
  grid.innerHTML = '<div class="slots-loading"><div class="spinner"></div><span>טוענת שעות…</span></div>';
  refreshReschedSave();

  const starts = await reschedFreeStarts(dateStr);
  reschedShut  = !MoriyaSchedule.openWindows(dateStr, reschedDay).length;

  // No working hours that day: there is no grid to offer, only the hour she
  // picks — the appointment's current hour to begin with, the usual case.
  if (reschedShut) {
    if (!reschedSelTime) reschedSelTime = (reschedTarget.start_time || '09:00').slice(0, 5);
    setTimeSelect('resched', toMin(reschedSelTime));
    grid.innerHTML = '<div class="no-slots">היום הזה לא פתוח לעבודה.<br/>בחרי שעה למטה — בשמירה הוא ייפתח רק לשעות התור.</div>';
    pickManualReschedTime();
    return;
  }

  setTimeSelect('resched', reschedSelTime ? toMin(reschedSelTime) : (starts[0] ?? 9 * 60));
  document.getElementById('resched-manual-note').textContent = '';

  grid.innerHTML = starts.length
    ? starts.map(m => {
        const label = fromMin(m);
        return `<div class="time-slot ${label === reschedSelTime ? 'selected' : ''}" data-time="${label}">${label}</div>`;
      }).join('')
    : '<div class="no-slots">אין שעות פנויות ביום זה 😔<br/>אפשר לבחור יום אחר, או להזין שעה ידנית למטה</div>';

  grid.querySelectorAll('.time-slot[data-time]').forEach(c =>
    c.addEventListener('click', () => selectReschedSlot(c.dataset.time)));
}

function selectReschedSlot(time) {
  reschedSelTime = time;
  document.querySelectorAll('#resched-slots-grid .time-slot').forEach(c => c.classList.remove('selected'));
  document.querySelector(`#resched-slots-grid .time-slot[data-time="${time}"]`)?.classList.add('selected');
  document.getElementById('resched-manual-note').textContent = '';
  refreshReschedSave();
}

// Any hour Moriya types in is allowed. She is only warned when the hour would
// actually displace something — another client, or a break that gets pushed
// rather than bitten into.
function pickManualReschedTime() {
  const min  = readTimeSelect('resched');
  const time = fromMin(min);
  reschedSelTime = time;
  document.querySelectorAll('#resched-slots-grid .time-slot').forEach(c =>
    c.classList.toggle('selected', c.dataset.time === time));

  const note = document.getElementById('resched-manual-note');
  const why  = reschedConflict(reschedSelDate, reschedDay, min);
  const end  = fromMin(min + (Number(reschedTarget.duration_min) || 0));
  if (why) {
    note.innerHTML = `⚠ <span dir="ltr">${time}–${end}</span> ${why}. אפשר לשמור בכל זאת.`;
    note.className = 'mt-note warn';
  } else if (reschedShut) {
    note.innerHTML = `🔓 <span dir="ltr">${time}–${end}</span> · היום ייפתח לשעות האלה בלבד`;
    note.className = 'mt-note ok';
  } else {
    note.innerHTML = `✓ <span dir="ltr">${time}–${end}</span> פנוי`;
    note.className = 'mt-note ok';
  }
  refreshReschedSave();
}

function refreshReschedSave() {
  const btn = document.getElementById('resched-save');
  if (btn) btn.disabled = !(reschedSelDate && reschedSelTime);
}

async function saveReschedule() {
  if (!reschedTarget) return;
  const date = reschedSelDate;
  const time = reschedSelTime;
  const fb = document.getElementById('resched-feedback');
  if (!date || !time) { fb.textContent = 'יש לבחור תאריך ושעה'; fb.className = 'avail-feedback err'; return; }

  // An hour with room for the appointment is simply taken. Only one that would
  // displace something is worth stopping for.
  const why = reschedConflict(date, reschedDay, toMin(time));
  if (why) {
    const ok = await confirmDialog({
      icon:        '⚠️',
      title:       'שימי לב',
      message:     `השעה ${time} בתאריך ${fmtDate(date)} ${why}. להזיז לשם בכל זאת?`,
      confirmText: 'כן, הזיזי לשם',
      cancelText:  'חזרה',
      tone:        'danger',
    });
    if (!ok) return;
  }

  const btn = document.getElementById('resched-save');
  btn.disabled = true; btn.textContent = 'מעדכנת…';

  // The client's appointment lives on Moriya's Google Calendar too, so the move
  // is pushed there before the database is touched.
  let calOk = true;
  try {
    if (reschedTarget.google_event_id) {
      const accessToken = await getAccessToken();
      const r = await fetch(`${API_BASE}/api/manage-booking`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update', eventId: reschedTarget.google_event_id,
          date, time, duration: reschedTarget.duration_min, accessToken,
        }),
      });
      calOk = r.ok;
    }
  } catch (e) { calOk = false; console.warn('calendar update failed:', e.message); }

  const oldDate = reschedTarget.date;
  const { error } = await MoriyaAuth.sb.from('appointments')
    .update({ date, start_time: time }).eq('id', reschedTarget.id);

  btn.disabled = false; btn.textContent = 'שמירה ועדכון יומן';
  if (error) { fb.textContent = 'העדכון נכשל: ' + error.message; fb.className = 'avail-feedback err'; return; }
  reschedTarget.date = date; reschedTarget.start_time = time;

  // A day that wasn't open is opened now — for the appointment's hours only, so
  // it takes this client and offers nothing else. Done after the move, never
  // before: a day opened for a move that then failed would sit open for booking.
  let openOk = true;
  if (reschedShut) {
    const endTime = fromMin(toMin(time) + (Number(reschedTarget.duration_min) || 0));
    const { error: clErr } = await MoriyaAuth.sb.from('availability')
      .delete().eq('date', date).eq('kind', 'closed');
    const { error: opErr } = clErr ? { error: clErr } : await MoriyaAuth.sb.from('availability')
      .insert({ date, start_time: time, end_time: endTime, kind: 'open' });
    openOk = !opErr;
  }

  // The vacated old date may have opened a slot someone's waiting for.
  if (oldDate !== date) {
    fetch(`${API_BASE}/api/waitlist-notify`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: oldDate })
    }).catch(() => {});
  }

  if (!calOk) alert('התור עודכן במערכת, אך ייתכן שלא עודכן ביומן Google — כדאי לבדוק ידנית.');
  if (!openOk) alert('התור הוזז, אך היום לא נפתח לשעות התור — אפשר לפתוח אותו ידנית מלוח הזמנים.');
  movedAppts.add(String(reschedTarget.id));
  showReschedDone(reschedTarget);
  renderKPIs(); renderCharts(); renderAppointments(); refreshDayView(); renderWaitlist();
}

// The move is saved; now offer the one thing only Moriya can do — tell her.
function showReschedDone(appt) {
  const done = document.getElementById('resched-done');
  document.getElementById('resched-picker').style.display  = 'none';
  document.getElementById('resched-current').style.display = 'none';
  document.getElementById('resched-save').style.display    = 'none';

  const notify = document.getElementById('resched-notify');
  const hasPhone = !!waPhone(appt.client_phone);
  notify.style.display = hasPhone ? '' : 'none';
  document.getElementById('resched-done-msg').textContent = hasPhone
    ? moveText(appt)
    : `${appt.client_name} — אין מספר טלפון שמור, אז אי אפשר לשלוח הודעה מכאן.`;

  done.style.display = 'block';
  notify.onclick = () => sendMoveNotice(appt.id);
}

// ─── Treatments on a completed appointment ────────────────────────────────────
// What a client books and what she ends up having done are not always the same:
// treatments get added at the appointment itself, and until that is recorded the
// reports are short. This editor is where Moriya puts it right, after the fact:
// the treatment list, the length and the price. Nothing is sent anywhere — the
// appointment is over, so the correction only has to reach the record.
let svcTarget = null;
// Services on the appointment with no entry of their own in the catalogue (an
// older name, or something no longer offered). They are shown, can be dropped,
// and otherwise ride along untouched — an edit never quietly loses a treatment.
let svcKept = [];

function svcRowHtml(x) {
  // A base manicure and a foot treatment carry their own time and price; a hand
  // add-on is written as what it adds — exactly as the booking page reads.
  const plus  = (!x.exclusive && !x.separate) ? '+' : '';
  const time  = `${plus}${x.time} דק'`;
  const price = x.priceLabel
    // A decoration priced at the appointment: now that it has happened, the
    // price is known, so this is where it is actually filled in.
    ? `<span class="svc-price-field"><input type="number" class="svc-price-input" data-id="${x.id}"
             min="0" step="5" value="0" aria-label="מחיר שנגבה בפועל" /><span>₪</span></span>`
    : `<span class="rx-price">${plus}${x.price} ₪</span>`;

  if (x.type === 'quantity') {
    return `
      <div class="rx-row" data-id="${x.id}">
        <span class="rx-emoji">${x.emoji}</span>
        <span class="rx-detail"><span class="rx-name">${x.name}</span><span class="rx-desc">${x.desc || ''}</span></span>
        <span class="rx-qty">
          <button type="button" class="rx-qty-btn minus" data-id="${x.id}">−</button>
          <input type="number" class="rx-qty-input svc-qty-input" data-id="${x.id}" value="0" min="0" max="10" />
          <button type="button" class="rx-qty-btn plus" data-id="${x.id}">+</button>
        </span>
      </div>`;
  }
  return `
    <label class="rx-row" data-id="${x.id}">
      <input type="checkbox" class="rx-check svc-check" data-id="${x.id}" />
      <span class="rx-box"></span>
      <span class="rx-emoji">${x.emoji}</span>
      <span class="rx-detail"><span class="rx-name">${x.name}</span><span class="rx-desc">${x.desc || ''}</span></span>
      <span class="rx-nums"><span class="rx-time">${time}</span>${price}</span>
    </label>`;
}

function renderServiceEditor(match) {
  const box = document.getElementById('svc-list');
  box.innerHTML = MoriyaTreatments.sections().map(sec => `
    <div class="svc-sec">
      <h4 class="svc-sec-title">${sec.title}${sec.hint ? `<span class="svc-sec-hint">${sec.hint}</span>` : ''}</h4>
      <div class="rx-list">${sec.items.map(svcRowHtml).join('')}</div>
    </div>`).join('') + `<div class="svc-kept" id="svc-kept"></div>`;

  // Pre-fill from what is on the appointment.
  Object.keys(match.picked).forEach(id => {
    const cb = box.querySelector(`.svc-check[data-id="${id}"]`);
    if (cb) cb.checked = true;
  });
  Object.entries(match.qty).forEach(([id, n]) => {
    const inp = box.querySelector(`.svc-qty-input[data-id="${id}"]`);
    if (inp) inp.value = Math.max(0, Math.min(parseInt(inp.max) || 10, n));
  });
  Object.entries(match.price).forEach(([id, p]) => {
    const inp = box.querySelector(`.svc-price-input[data-id="${id}"]`);
    if (inp) inp.value = p;
  });

  box.querySelectorAll('.svc-check').forEach(cb => cb.addEventListener('change', () => {
    // The two base manicures are alternatives, exactly as on the booking page.
    const entry = MoriyaTreatments.all().find(x => x.id === cb.dataset.id);
    if (entry && entry.exclusive && cb.checked) {
      box.querySelectorAll('.svc-check').forEach(other => {
        if (other === cb) return;
        const oe = MoriyaTreatments.all().find(x => x.id === other.dataset.id);
        if (oe && oe.exclusive === entry.exclusive) other.checked = false;
      });
    }
    recalcServiceEdit();
  }));
  box.querySelectorAll('.svc-price-input').forEach(inp => {
    inp.addEventListener('input', recalcServiceEdit);
    // The input sits inside the row's <label>; without this a tap on it would
    // also toggle the treatment off.
    inp.addEventListener('click', e => e.stopPropagation());
  });
  box.querySelectorAll('.svc-qty-input').forEach(inp => inp.addEventListener('input', () => {
    let v = parseInt(inp.value) || 0;
    const max = parseInt(inp.max) || 10;
    inp.value = Math.max(0, Math.min(max, v));
    recalcServiceEdit();
  }));
  box.querySelectorAll('.rx-qty-btn').forEach(btn => btn.addEventListener('click', () => {
    const inp = box.querySelector(`.svc-qty-input[data-id="${btn.dataset.id}"]`);
    if (!inp) return;
    let v = parseInt(inp.value) || 0;
    const max = parseInt(inp.max) || 10;
    if (btn.classList.contains('plus')  && v < max) v++;
    if (btn.classList.contains('minus') && v > 0)   v--;
    inp.value = v;
    recalcServiceEdit();
  }));

  renderServiceKept();
  recalcServiceEdit();
}

// The services that have no control of their own, listed so they are visible in
// the total and removable if they don't belong.
function renderServiceKept() {
  const box = document.getElementById('svc-kept');
  if (!box) return;
  if (!svcKept.length) { box.innerHTML = ''; return; }
  box.innerHTML = `
    <h4 class="svc-sec-title">טיפולים אחרים ששמורים בתור</h4>
    <div class="rx-list">${svcKept.map((s, i) => `
      <div class="rx-row checked">
        <span class="rx-emoji">📌</span>
        <span class="rx-detail"><span class="rx-name">${s.name}</span></span>
        <span class="rx-nums"><span class="rx-time">${s.time || 0} דק'</span><span class="rx-price">${Number(s.price) || 0} ₪</span></span>
        <button type="button" class="svc-drop" data-i="${i}" aria-label="הסרת הטיפול">✕</button>
      </div>`).join('')}</div>`;
  box.querySelectorAll('.svc-drop').forEach(b => b.addEventListener('click', () => {
    svcKept.splice(Number(b.dataset.i), 1);
    renderServiceKept();
    recalcServiceEdit();
  }));
}

// Everything currently ticked, in the {name,time,price} shape the appointment
// stores — the same shape the booking flow writes.
function collectServiceEdit() {
  const box = document.getElementById('svc-list');
  const picked = [];
  MoriyaTreatments.all().forEach(x => {
    if (x.type === 'quantity') {
      const inp = box.querySelector(`.svc-qty-input[data-id="${x.id}"]`);
      const n = Math.max(0, parseInt(inp && inp.value) || 0);
      if (n > 0) picked.push(MoriyaTreatments.toService(x, { count: n }));
      return;
    }
    const cb = box.querySelector(`.svc-check[data-id="${x.id}"]`);
    if (!cb || !cb.checked) return;
    const priceInput = box.querySelector(`.svc-price-input[data-id="${x.id}"]`);
    picked.push(MoriyaTreatments.toService(x, {
      overridePrice: priceInput ? Math.max(0, Number(priceInput.value) || 0) : null,
    }));
  });
  return picked.concat(svcKept);
}

function recalcServiceEdit() {
  const box = document.getElementById('svc-list');
  if (!box || !svcTarget) return;

  // The feet add-ons only apply on top of the polish itself — the same rule the
  // booking page follows, shown the same way: still listed, but not selectable.
  const feetGelOn = !!box.querySelector('.svc-check[data-id="feetgel"]')?.checked;
  MoriyaTreatments.all().forEach(x => {
    if (!x.requiresGel) return;
    const cb = box.querySelector(`.svc-check[data-id="${x.id}"]`);
    if (!cb) return;
    if (!feetGelOn && cb.checked) cb.checked = false;
    cb.disabled = !feetGelOn;
    cb.closest('.rx-row')?.classList.toggle('locked', !feetGelOn);
  });

  box.querySelectorAll('.rx-row[data-id]').forEach(row => {
    const cb  = row.querySelector('.svc-check');
    const qty = row.querySelector('.svc-qty-input');
    const on  = cb ? cb.checked : (parseInt(qty && qty.value) || 0) > 0;
    row.classList.toggle('checked', on);
  });

  const services = collectServiceEdit();
  const duration = services.reduce((s, x) => s + (Number(x.time)  || 0), 0);
  const price    = services.reduce((s, x) => s + (Number(x.price) || 0), 0);
  const wasDur   = Number(svcTarget.duration_min) || 0;
  const wasPrice = Number(svcTarget.total_price)  || 0;
  const delta = p => {
    const d = Math.round(p);
    return d === 0 ? '' : ` <span class="svc-delta ${d > 0 ? 'up' : 'down'}">(${d > 0 ? '+' : '−'}${Math.abs(d)})</span>`;
  };

  const sum = document.getElementById('svc-summary');
  sum.innerHTML = `
    <span class="rx-sum-label">סה״כ מעודכן</span>
    <span class="rx-sum-vals">
      <strong>${duration} דק'</strong>${delta(duration - wasDur)} ·
      <strong>${ils(price)}</strong>${delta(price - wasPrice)}
    </span>`;

  const save = document.getElementById('svc-save');
  if (save) save.disabled = !services.length;
  const fb = document.getElementById('svc-feedback');
  if (fb && !services.length) {
    fb.textContent = 'צריך להישאר לפחות טיפול אחד בתור. לביטול התור כולו יש להשתמש בכפתור הביטול.';
    fb.className = 'avail-feedback err';
  } else if (fb) {
    fb.textContent = '';
    fb.className = 'avail-feedback';
  }
}

// ─── No-show fees ─────────────────────────────────────────────────────────────
// The fee line on a card: on an appointment that carries a missed one's fee,
// what to collect; on the missed one itself, where its fee stands.
function noShowFeeLine(a, alloc) {
  const shortDate = d => d.split('-').reverse().slice(0, 2).join('/');
  const carried = alloc.carriedBy.get(String(a.id));
  if (carried && carried.length) {
    const fee   = MoriyaNoShow.sumFees(carried);
    const dates = carried.map(n => shortDate(n.date)).join(', ');
    return `<div class="aac-noshow">⚠️ +${ils(fee)} על תור שלא התקיים (${dates}) · סה"כ לגבייה ${ils(Number(a.total_price || 0) + fee)}</div>`;
  }
  if (a.status !== 'no_show' || !MoriyaNoShow.fee(a)) return '';
  const carrier = alloc.carrierOf.get(String(a.id));
  const text = !carrier ? 'החוב ייגבה בתור הבא שהלקוחה תקבע'
    : MoriyaNoShow.isPast(carrier) ? `החוב נגבה בתור מ-${shortDate(carrier.date)}`
    : `החוב ייגבה בתור ב-${shortDate(carrier.date)}`;
  return `<div class="aac-noshow">💸 ${text}</div>`;
}

async function markNoShow(id) {
  const appt = dash.appointments.find(a => String(a.id) === String(id));
  if (!appt || !isPastAppt(appt) || ['cancelled', 'rejected', 'no_show'].includes(appt.status)) return;
  const ok = await confirmDialog({
    icon: '🚫', title: 'לסמן כתור שלא התקיים?',
    message: `${appt.client_name} לא הגיעה ולא ביטלה בזמן. בקביעת התור הבא היא תקבל הודעה, ומלוא מחיר התור (${ils(Number(appt.total_price || 0))}) יתווסף לתשלום.`,
    confirmText: 'כן, לא התקיים', cancelText: 'חזרה'
  });
  if (!ok) return;
  const patch = { status: 'no_show', no_show_at: new Date().toISOString() };
  const { error } = await MoriyaAuth.sb.from('appointments').update(patch).eq('id', appt.id);
  if (error) { alert('שגיאה בעדכון: ' + error.message); return; }
  Object.assign(appt, patch);
  renderKPIs(); renderCharts(); renderAppointments(); refreshDayView();
}

// A mistaken mark: the appointment is back to a completed one and the fee is gone.
async function undoNoShow(id) {
  const appt = dash.appointments.find(a => String(a.id) === String(id));
  if (!appt || appt.status !== 'no_show') return;
  const ok = await confirmDialog({
    icon: '↩️', title: 'לבטל את הסימון?',
    message: 'התור יחזור להיות תור שבוצע, והלקוחה לא תחויב עליו.',
    confirmText: 'כן, לבטל סימון', cancelText: 'חזרה', tone: 'default'
  });
  if (!ok) return;
  const patch = { status: 'done', no_show_at: null };
  const { error } = await MoriyaAuth.sb.from('appointments').update(patch).eq('id', appt.id);
  if (error) { alert('שגיאה בעדכון: ' + error.message); return; }
  Object.assign(appt, patch);
  renderKPIs(); renderCharts(); renderAppointments(); refreshDayView();
}

function openServiceEditor(id) {
  const appt = dash.appointments.find(a => String(a.id) === String(id));
  if (!appt || appt.status === 'cancelled') return;
  svcTarget = appt;

  const match = MoriyaTreatments.matchServices(appt.services);
  svcKept = match.unmatched.slice();

  document.getElementById('svc-sub').textContent = appt.client_name || '';
  document.getElementById('svc-current').innerHTML = `
    <span class="rc-label">התור שבוצע</span>
    <span class="rc-when">📅 ${dowLabel(appt.date)} · ${fmtDate(appt.date)} · ⏰ ${(appt.start_time || '').slice(0, 5)}</span>
    <span class="rc-svc">${(appt.services || []).map(s => s.name).join(' · ') || "מניקור לק ג'ל"} · ${appt.duration_min} דק' · ${ils(Number(appt.total_price || 0))}</span>`;
  document.getElementById('svc-feedback').textContent = '';
  document.getElementById('svc-feedback').className = 'avail-feedback';
  const save = document.getElementById('svc-save');
  save.disabled = false; save.textContent = 'שמירה';

  renderServiceEditor(match);
  document.getElementById('svc-modal').style.display = 'flex';
}

async function saveServiceEdit() {
  if (!svcTarget) return;
  const services = collectServiceEdit();
  const fb = document.getElementById('svc-feedback');
  if (!services.length) return;

  const duration = services.reduce((s, x) => s + (Number(x.time)  || 0), 0);
  const price    = services.reduce((s, x) => s + (Number(x.price) || 0), 0);

  const btn = document.getElementById('svc-save');
  btn.disabled = true; btn.textContent = 'שומרת…';

  // The calendar is deliberately left alone: the appointment has already
  // happened, so its event has nothing left to tell Moriya or the client. This
  // correction is for the record — the reports, the charts and the totals.
  //
  // An appointment Moriya has just gone over is one she has confirmed happened,
  // so it is written down as completed instead of staying an old 'booked' row.
  const patch = { services, duration_min: duration, total_price: price };
  if (svcTarget.status !== 'no_show' && isPastAppt(svcTarget)) patch.status = 'done';

  const { error } = await MoriyaAuth.sb.from('appointments').update(patch).eq('id', svcTarget.id);
  btn.disabled = false; btn.textContent = 'שמירה';
  if (error) { fb.textContent = 'השמירה נכשלה: ' + error.message; fb.className = 'avail-feedback err'; return; }

  Object.assign(svcTarget, patch);
  document.getElementById('svc-modal').style.display = 'none';
  svcTarget = null;
  renderKPIs(); renderCharts(); renderAppointments(); refreshDayView();
}

// ─── Controls (range tabs, filters, modal) ────────────────────────────────────
function wireControls() {
  document.getElementById('month-prev').addEventListener('click', () => setChartMonth(shiftMonth(dash.chartMonth, -1)));
  document.getElementById('month-next').addEventListener('click', () => setChartMonth(shiftMonth(dash.chartMonth, 1)));
  document.getElementById('month-today').addEventListener('click', () => setChartMonth(currentMonthKey()));
  wireStatsRefresh();

  const exportBtn = document.getElementById('export-xlsx');
  if (exportBtn) exportBtn.addEventListener('click', exportToExcel);

  document.querySelectorAll('#appt-filters .range-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      activateApptFilter(tab.dataset.filter);
      renderAppointments();
    });
  });

  // The pending-approvals KPI tile doubles as a shortcut into that filter.
  const pendingCard = document.getElementById('kpi-pending-card');
  if (pendingCard) {
    const goToPending = () => {
      activateApptFilter('pending');
      renderAppointments();
      document.getElementById('admin-appts')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    pendingCard.addEventListener('click', goToPending);
    pendingCard.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); goToPending(); }
    });
  }

  document.querySelectorAll('#appt-subfilters .range-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('#appt-subfilters .range-tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      dash.apptWindow = tab.dataset.window;
      renderAppointments();
    });
  });

  const closeResched = () => document.getElementById('resched-modal').style.display = 'none';
  document.getElementById('resched-close').addEventListener('click', closeResched);
  document.getElementById('resched-done-close').addEventListener('click', closeResched);
  document.getElementById('resched-modal').addEventListener('click', e => {
    if (e.target.id === 'resched-modal') e.target.style.display = 'none';
  });
  document.getElementById('resched-save').addEventListener('click', saveReschedule);
  // Turning the dials picks the hour straight away, so what the note says and
  // what the save button would write are never out of step.
  document.getElementById('resched-manual').addEventListener('click', pickManualReschedTime);
  ['resched-h', 'resched-m'].forEach(id =>
    document.getElementById(id).addEventListener('change', pickManualReschedTime));
  document.getElementById('resched-other-date').addEventListener('click', () => {
    showReschedDate(true);
    document.getElementById('resched-title').textContent = 'הזזת תור';
  });

  const closeSvc = () => {
    document.getElementById('svc-modal').style.display = 'none';
    svcTarget = null;
  };
  document.getElementById('svc-close').addEventListener('click', closeSvc);
  document.getElementById('svc-modal').addEventListener('click', e => {
    if (e.target.id === 'svc-modal') closeSvc();
  });
  document.getElementById('svc-save').addEventListener('click', saveServiceEdit);

  document.getElementById('tm-close').addEventListener('click', closeTimeModal);
  document.getElementById('tm-modal').addEventListener('click', e => {
    if (e.target.id === 'tm-modal') closeTimeModal();
  });
  document.getElementById('tm-save').addEventListener('click', () => { if (tmSave) tmSave(); });
}

// Go.
bootstrap();
