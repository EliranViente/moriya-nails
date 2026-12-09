/* ═══════════════════════════════════════════
   MORIYA NAILS – Frontend Application
   Booking logic, calendar, API integration
═══════════════════════════════════════════ */

// Backend URL – update this after deploying the server
const API_BASE = window.location.hostname === 'localhost'
  ? 'http://localhost:3001'
  : ''; // Set to your deployed backend URL

// ─── Booking state ───────────────────────────────────────────────────────────
const state = {
  // Services – base treatment defaults to gel polish with anatomic structure.
  baseName:  "מניקור לק ג'ל עם מבנה אנטומי",
  baseTime:  90,
  basePrice: 160,
  addons:    [],   // { name, time, price }
  totalTime: 90,
  totalPrice: 160,

  // Date & time
  selectedDate: null,   // 'YYYY-MM-DD'
  selectedTime: null,   // 'HH:MM'

  // Personal
  clientName:  '',
  clientPhone: '',
  clientNotes: '',

  // Past appointments she neither came to nor cancelled in time, whose full
  // price is owed with this booking (see js/no-show.js). Filled on the way
  // into step 3; it is never part of totalPrice, which stays this booking's own.
  noShows:   [],
  noShowFee: 0,
};

// When set, the booking date/time step reschedules this existing appointment
// instead of creating a new one.
let editingAppointment = null;

// ─── Add-on option pickers ───────────────────────────────────────────────────
// The picker configs themselves live in js/treatments.js, shared with the admin
// dashboard. Everything below drives the modal they open: the client ticks the
// add-on, picks as many options as she likes, watches the time and price they
// add at the top, and confirms with "הוסיפי לתור". Each chosen option then joins
// the appointment as a service of its own ("קישוט – ציורי גלים").
//
// Another add-on that works this way needs an entry in MoriyaTreatments.PICKERS
// and an .addon-row[data-type="picker"] row pointing at it by key – no new
// markup or handlers of its own.
const ADDON_PICKERS = MoriyaTreatments.PICKERS;

// The name a chosen option carries as a service, e.g. "קישוט – ציורי גלים".
const pickerServiceName = MoriyaTreatments.pickerServiceName;

// What the client has chosen in each picker, by picker key → option ids.
const pickerChoice = {};
// The last set she confirmed, kept when the add-on is dropped for a reason of
// its own rather than by her – dropping the base manicure clears every add-on
// that only makes sense on top of it – so putting it back reopens the picker on
// what she had rather than a blank sheet. Taking the add-on off deliberately
// forgets it, and booking reloads the page, which is what ends its life.
const pickerLastChoice = {};
Object.keys(ADDON_PICKERS).forEach(key => {
  pickerChoice[key]     = [];
  pickerLastChoice[key] = [];
});

// The options currently chosen in a picker, in the order they are offered.
function pickerChosenOptions(key) {
  const cfg = ADDON_PICKERS[key];
  if (!cfg) return [];
  const ids = pickerChoice[key] || [];
  return cfg.options.filter(o => ids.includes(o.id));
}

// Those same options as services, in the {name,time,price} shape every other
// treatment uses, ready to join state.addons.
function pickerServices(key) {
  const cfg = ADDON_PICKERS[key];
  if (!cfg) return [];
  return pickerChosenOptions(key).map(o => {
    const s = { name: pickerServiceName(cfg, o), time: o.time, price: o.price };
    if (o.priceLabel) s.priceLabel = o.priceLabel;
    return s;
  });
}

// The notes that apply to a set of chosen options: an option's own note when it
// brings one, plus the picker's shared note as soon as something is picked that
// neither brings a note of its own nor opts out of the shared one.
function pickerNotes(cfg, opts) {
  const notes = opts.filter(o => o.note).map(o => o.note);
  const shared = opts.some(o => !o.note && o.sharedNote !== false);
  if (cfg.note && shared) notes.unshift(cfg.note);
  return notes;
}

// What a set of chosen options adds to the price, as text: the fixed part, and a
// range of its own for anything priced in person ("+15 ₪ +5–40 ₪").
function pickerPriceText(opts) {
  const ranges = opts.filter(o => o.priceShort).map(o => `+${o.priceShort}`);
  const fixed  = opts.reduce((s, o) => s + o.price, 0);
  const parts  = (fixed > 0 || !ranges.length) ? [`+${fixed} ₪`] : [];
  return parts.concat(ranges).join(' ');
}

// Escapes text going into an HTML template string. Most of the catalogue is
// fixed copy written into this file, but a treatment Moriya adds or renames
// from the admin dashboard becomes live text on this page for every visitor –
// this keeps a stray "<" or "&" in what she typed from breaking the markup.
function escHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function noteBoxesHtml(notes) {
  return notes.map(n => `
    <div class="note-box${n.tone ? ' ' + n.tone : ''}">
      <span class="note-icon">${n.emoji}</span>
      <p>${n.text}</p>
    </div>`).join('');
}

// Add-ons a client may add to / remove from an existing appointment while
// rescheduling, and the feet treatments of step 1B – both from the shared
// catalogue (js/treatments.js), so what she can add here, what step 1 offers and
// what Moriya can put on a finished appointment are one list at one price.
// Only the base treatment (gel polish / anatomic structure) stays locked on a
// reschedule – every add-on is editable, and the changes sync to Moriya's
// calendar on update.
const RESCHEDULE_EXTRAS = MoriyaTreatments.RESCHEDULE_EXTRAS;
const FEET_TREATMENTS   = MoriyaTreatments.FEET;

function canBookFeetGel() {
  return !!(window.MoriyaAuth && MoriyaAuth.canBookFeetGel());
}

// The feet treatments selected on step 1B, in the same {name,time,price} shape as
// every other service. Also keeps the page itself in order: the add-ons that need
// the polish are hidden and cleared without it, exactly as step 1 handles the
// add-ons that need the base manicure.
function collectFeetSelection() {
  const allowed = canBookFeetGel();
  const gelOn   = allowed && !!document.getElementById('chk-feet-gel')?.checked;
  const picked  = [];
  let anyLocked = false;

  FEET_TREATMENTS.forEach(t => {
    const cb = document.getElementById(t.checkId);
    if (!cb) return;
    if (!allowed) { cb.checked = false; return; }

    // Add-ons that need the polish stay on the page but can't be ticked without
    // it, so the client always sees everything on offer. The greyed-out styling
    // of an unticked row is handled by the .base-treatment-row loop in
    // recalculate(); `locked` is what marks it as unavailable.
    if (t.requiresGel) {
      if (!gelOn && cb.checked) cb.checked = false;
      cb.disabled = !gelOn;
      cb.closest('.base-treatment-row')?.classList.toggle('locked', !gelOn);
      if (!gelOn) anyLocked = true;
    }
    if (cb.checked) picked.push({ name: t.name, time: t.time, price: t.price, separate: true });
  });

  const hint = document.getElementById('feet-locked-hint');
  if (hint) hint.style.display = anyLocked ? 'block' : 'none';
  return picked;
}

// The extras a client may edit while rescheduling. The feet treatments are only
// on the list for a client allowed to book them — which also means that if her
// access is revoked while she has one booked, splitReschedule() leaves it in the
// locked part of the appointment instead of silently dropping it.
function rescheduleExtrasList() {
  return canBookFeetGel() ? [...RESCHEDULE_EXTRAS, ...FEET_TREATMENTS] : RESCHEDULE_EXTRAS;
}

// Extras chosen for the current reschedule, in the same {name,time,price} shape
// as the booking flow so they can be merged straight back onto the appointment.
let rescheduleExtras = [];

// The locked part of the appointment being rescheduled (the base manicure plus
// any service that doesn't map to an editable add-on). Its time/price form the
// floor that the editable extras are added on top of.
let rescheduleBase = { services: [], time: 0, price: 0 };

// Pre-fill state for the extras controls, derived from the appointment's current
// add-ons: { [extraId]: true } for checkboxes, { [extraId]: qty } for quantities.
let reschedulePrefill = {};

// ─── Navbar scroll effect ─────────────────────────────────────────────────────
const navbar = document.getElementById('navbar');
window.addEventListener('scroll', () => {
  navbar.classList.toggle('scrolled', window.scrollY > 40);
});

// ─── Mobile hamburger ─────────────────────────────────────────────────────────
document.getElementById('hamburger').addEventListener('click', () => {
  document.getElementById('nav-links').classList.toggle('open');
});
document.querySelectorAll('.nav-link').forEach(link => {
  link.addEventListener('click', () => {
    document.getElementById('nav-links').classList.remove('open');
  });
});
// ─── Time-of-day hero greeting ────────────────────────────────────────────────
// Swap the "היי" opener for a greeting matching the current hour in Israel.
// Reading the hour via the Asia/Jerusalem timezone means it's correct for any
// visitor regardless of their device timezone, and DST (IST⇄IDT) is handled
// automatically by the browser. If anything fails, the "היי" fallback stays.
(function setHeroGreeting() {
  const el = document.getElementById('hero-greeting');
  if (!el) return;
  try {
    const hour = +new Date().toLocaleString('en-US', {
      timeZone: 'Asia/Jerusalem', hour: 'numeric', hourCycle: 'h23'
    });
    const greeting =
      hour >= 5  && hour < 12 ? 'בוקר טוב'    :
      hour >= 12 && hour < 17 ? 'צהריים טובים' :
      hour >= 17 && hour < 21 ? 'ערב טוב'     :
                                'לילה טוב';
    el.textContent = greeting;
  } catch (_) { /* keep the "היי" fallback */ }
})();

// ─── Scroll reveal ────────────────────────────────────────────────────────────
const revealObserver = new IntersectionObserver(entries => {
  entries.forEach(e => { if (e.isIntersecting) e.target.classList.add('visible'); });
}, { threshold: 0.15 });

document.querySelectorAll('.about-card, .contact-card')
  .forEach(el => { el.classList.add('reveal'); revealObserver.observe(el); });

// ─── Polish teaser: scroll-driven floating hand ──────────────────────────────
// A small transparent hand fixed to the bottom-right corner. As the page is
// scrolled, its nails fill with gel polish: scroll progress 0→1 is written into
// --p and CSS derives the fill. Non-blocking (only reads scrollY). The whole
// widget is an <a> to #booking, so clicking navigates there.
(function initPolishTeaser() {
  const widget = document.querySelector('.polish-teaser');
  if (!widget) return;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  widget.classList.add('ready');
  if (reduce) return;                        // CSS shows the finished hand

  let ticking = false;

  function update() {
    ticking = false;
    const max = document.documentElement.scrollHeight - window.innerHeight;
    const p = max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0;
    widget.style.setProperty('--p', p.toFixed(4));
  }

  function onScroll() {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(update);
  }

  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll, { passive: true });
  update();
})();

// ═══════════════════════════════════════════════════════════════════════════════
//  BOOKING GATE – a Google session is required to book
// ═══════════════════════════════════════════════════════════════════════════════
// An appointment always belongs to a client profile: that is what lets her see,
// reschedule and cancel it later, and what puts it on Moriya's dashboard. So the
// wizard itself is hidden behind the sign-in prompt rather than merely skipping
// the database write for guests.

function canBook() {
  return !!(window.MoriyaAuth && MoriyaAuth.isLoggedIn());
}

function syncBookingGate() {
  const card = document.getElementById('booking-card');
  if (!card) return;
  const unlocked = canBook();
  card.classList.toggle('is-locked', !unlocked);
  if (!unlocked) {
    // Never leave one client's details on screen for the next person to submit.
    ['f-name', 'f-phone', 'f-notes'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.value = '';
    });
  }
}

document.getElementById('gate-google-login')?.addEventListener('click', () => {
  if (window.MoriyaAuth) MoriyaAuth.signIn();
});
// auth.js fires this once the session is resolved and on every login/logout.
document.addEventListener('moriya-auth-changed', syncBookingGate);
syncBookingGate();

// ═══════════════════════════════════════════════════════════════════════════════
//  STEP 1 – Service Selection
// ═══════════════════════════════════════════════════════════════════════════════

// Helper: recalculate and display totals
function recalculate() {
  // Two mutually-exclusive base treatments (basic vs. anatomic structure).
  // Whichever base checkbox is selected defines the base name/time/price;
  // with none selected there is no base manicure = quick fix.
  const selectedBase = document.querySelector('.base-treatment-row .base-check:checked')
    ?.closest('.base-treatment-row');
  const baseChecked = !!selectedBase;
  state.baseIncluded = baseChecked;
  state.baseName  = selectedBase?.querySelector('.t-name')?.textContent.trim() || '';
  state.baseTime  = selectedBase ? (parseInt(selectedBase.dataset.time)  || 0) : 0;
  state.basePrice = selectedBase ? (parseInt(selectedBase.dataset.price) || 0) : 0;
  // The feet treatments live on their own page (step 1B) and are independent of
  // the two bases – they can ride along with either one, or be the appointment.
  const feetPicked = collectFeetSelection();
  document.querySelectorAll('.base-treatment-row').forEach(row => {
    const cb = row.querySelector('.base-check, .feet-check');
    row.classList.toggle('unchecked', !(cb && cb.checked));
  });
  const noneHint = document.getElementById('base-none-hint');
  if (noneHint) noneHint.hidden = baseChecked;

  // Hide/show addon rows that only apply with the base manicure. Every add-on
  // query below is scoped to step 1, so the feet page can never be swept up by
  // it – its options are collected by collectFeetSelection() instead.
  document.querySelectorAll('#step-1 .addon-row[data-requires-base="true"]').forEach(row => {
    row.style.display = baseChecked ? '' : 'none';
    if (!baseChecked) {
      const cb = row.querySelector('input[type="checkbox"]');
      if (cb && cb.checked) cb.checked = false;
      // A picker add-on lives in what was chosen inside it, not in its tick.
      if (row.dataset.type === 'picker') pickerChoice[row.dataset.picker] = [];
    }
  });

  // Personal toolkit add-on: selectable only alongside another treatment.
  // "Another treatment" = the base manicure, any other checked add-on, or any
  // quantity add-on with a count above zero.
  let hasOtherTreatment = baseChecked || feetPicked.length > 0;
  document.querySelectorAll('#step-1 .addon-row[data-type="checkbox"], #step-1 .addon-row[data-type="picker"]').forEach(row => {
    if (row.classList.contains('toolkit-row')) return;
    const cb = row.querySelector('input[type="checkbox"]');
    if (cb && cb.checked) hasOtherTreatment = true;
  });
  document.querySelectorAll('#step-1 .addon-row[data-type="quantity"] .qty-input').forEach(input => {
    if ((parseInt(input.value) || 0) > 0) hasOtherTreatment = true;
  });
  const toolkitCb   = document.getElementById('chk-toolkit');
  const toolkitRow  = document.querySelector('.toolkit-row');
  const toolkitHint = document.getElementById('toolkit-hint');
  if (toolkitCb) {
    if (!hasOtherTreatment && toolkitCb.checked) toolkitCb.checked = false;
    toolkitCb.disabled = !hasOtherTreatment;
  }
  if (toolkitRow)  toolkitRow.classList.toggle('disabled', !hasOtherTreatment);
  if (toolkitHint) toolkitHint.style.display = hasOtherTreatment ? 'none' : 'block';

  let totalTime  = baseChecked ? state.baseTime  : 0;
  let totalPrice = baseChecked ? state.basePrice : 0;
  const addons   = [];

  // Every add-on in the order it is offered, so the summary, the confirmation
  // card and Moriya's calendar all read the way the page does.
  document.querySelectorAll('#step-1 .addon-list .addon-row').forEach(row => {
    // Quantity add-ons – time and price per nail, times the chosen count.
    if (row.dataset.type === 'quantity') {
      const qtyInput = row.querySelector('.qty-input');
      if (!qtyInput) return;
      const qty      = Math.max(0, parseInt(qtyInput.value) || 0);
      const tPerUnit = parseInt(row.dataset.timePerUnit  || 0);
      const pPerUnit = parseInt(row.dataset.pricePerUnit || 0);
      const name     = row.querySelector('.a-name')?.textContent.trim() || '';
      const t = qty * tPerUnit;
      const p = qty * pPerUnit;
      totalTime  += t;
      totalPrice += p;

      // Update per-row display
      const timeEl  = row.querySelector('.qty-time');
      const priceEl = row.querySelector('.qty-price');
      if (timeEl)  timeEl.textContent  = '+' + t + ' דק\'';
      if (priceEl) priceEl.textContent = '+' + p + ' ₪';

      if (qty > 0) addons.push({ name: `${name} (×${qty})`, time: t, price: p });
      return;
    }

    // Picker add-ons – each option chosen in the modal joins as a service of its
    // own, and the tick simply reflects whether anything was chosen at all.
    if (row.dataset.type === 'picker') {
      const chosen = pickerServices(row.dataset.picker);
      const cb = row.querySelector('input[type="checkbox"]');
      if (cb) cb.checked = chosen.length > 0;
      row.classList.toggle('checked', chosen.length > 0);
      // An option priced in person carries price 0, so the running total stays
      // honest and the note below says what is missing from it.
      chosen.forEach(s => {
        totalTime  += s.time;
        totalPrice += s.price;
        addons.push(s);
      });
      renderPickerRow(row);
      return;
    }

    // Plain checkbox add-ons
    const checkbox = row.querySelector('input[type="checkbox"]');
    if (!checkbox) return;
    if (checkbox.checked) {
      const t = parseInt(row.dataset.time  || 0);
      const p = parseInt(row.dataset.price || 0);
      const name = row.querySelector('.a-name')?.textContent.trim() || '';
      totalTime  += t;
      totalPrice += p;
      addons.push({ name, time: t, price: p });
      row.classList.add('checked');
    } else {
      row.classList.remove('checked');
    }
  });

  // A service priced in person keeps the running total honest: its price is left
  // out of the sum, and this note says so.
  const rangeNote = document.getElementById('summary-deco-note');
  if (rangeNote) rangeNote.style.display = addons.some(a => a.priceLabel) ? 'block' : 'none';

  // Feet treatments last, so they read as the extra appointment they are – on the
  // summary, on the confirmation card and in Moriya's calendar event.
  feetPicked.forEach(t => {
    totalTime  += t.time;
    totalPrice += t.price;
    addons.push(t);
  });

  state.totalTime  = totalTime;
  state.totalPrice = totalPrice;
  state.addons     = addons;

  document.getElementById('sum-time').textContent  = totalTime + ' דקות';
  document.getElementById('sum-price').textContent = totalPrice + ' ₪';

  // Step 1B carries the same running total, covering the whole appointment.
  const feetTimeEl  = document.getElementById('feet-sum-time');
  const feetPriceEl = document.getElementById('feet-sum-price');
  if (feetTimeEl)  feetTimeEl.textContent  = totalTime + ' דקות';
  if (feetPriceEl) feetPriceEl.textContent = totalPrice + ' ₪';

  // Can't reach the calendar with nothing selected on either page. The button
  // onto the feet page stays enabled – it is reachable without a manicure.
  const goStep2  = document.getElementById('go-step2');
  const feetNext = document.getElementById('feet-next');
  if (goStep2)  goStep2.disabled  = totalTime === 0;
  if (feetNext) feetNext.disabled = totalTime === 0;

  updateBookingSummary();
}

// ─── Live appointment summary (under the steps) ───────────────────────────────
// The current booking step (1–3); used to decide when the summary should show.
let currentBookingStep = 1;

// Is the full treatment list open under the summary bar? Kept here so it stays
// open while the client carries on changing her selection.
let summaryExtrasOpen = false;

// Everything the appointment is made of, as services – the treatment line and
// the list it opens are both built from this.
function summaryTreatmentItems() {
  if (editingAppointment) return [...rescheduleBase.services, ...rescheduleExtras];
  const items = state.baseIncluded
    ? [{ name: state.baseName, time: state.baseTime, price: state.basePrice }]
    : [];
  return items.concat(state.addons);
}

// The treatment line: everything spelled out while there is little of it, and
// otherwise the first treatment plus a count the client can open to see the rest.
function renderSummaryTreatments() {
  const valueEl  = document.getElementById('bs-treatments');
  const extrasEl = document.getElementById('bs-extras');
  if (!valueEl) return;

  const items = summaryTreatmentItems();
  if (!items.length) {
    valueEl.textContent = "מניקור לק ג'ל";
    if (extrasEl) extrasEl.style.display = 'none';
    return;
  }

  const spelledOut = items.length <= 2;
  if (spelledOut) {
    valueEl.textContent = items.map(s => s.name).join(' + ');
    summaryExtrasOpen = false;
  } else {
    valueEl.innerHTML = `${items[0].name} <button type="button" class="bs-more"`
      + ` aria-expanded="${summaryExtrasOpen}">+${items.length - 1} תוספות</button>`;
  }

  if (!extrasEl) return;
  extrasEl.style.display = !spelledOut && summaryExtrasOpen ? 'flex' : 'none';
  extrasEl.innerHTML = items.slice(1).map(s => {
    const nums = [
      s.time  ? `+${s.time} דק'` : '',
      s.priceLabel || (s.price ? `+${s.price} ₪` : '')
    ].filter(Boolean).join(' · ');
    return `<span class="bs-extra"><span class="bs-extra-name">${s.name}</span>`
      + (nums ? `<span class="bs-extra-nums">${nums}</span>` : '') + '</span>';
  }).join('');
}

// The count opens and closes the list.
document.getElementById('bs-treatments')?.addEventListener('click', e => {
  if (!e.target.closest('.bs-more')) return;
  summaryExtrasOpen = !summaryExtrasOpen;
  renderSummaryTreatments();
});

// Format a minutes total as a friendly Hebrew duration (e.g. "שעה ורבע", "75 דק'").
function formatDuration(min) {
  const h = Math.floor(min / 60), m = min % 60;
  if (h === 0) return `${m} דק׳`;
  const hWord = h === 1 ? 'שעה' : h === 2 ? 'שעתיים' : `${h} שעות`;
  if (m === 0)  return hWord;
  if (m === 15) return `${hWord} ורבע`;
  if (m === 30) return `${hWord} וחצי`;
  if (m === 45) return `${hWord} ושלושת רבעי`;
  return `${hWord} ו-${m} דק׳`;
}

function updateBookingSummary() {
  const bar = document.getElementById('booking-summary');
  if (!bar) return;

  let duration, price;
  if (editingAppointment) {
    // Rescheduling an existing appointment – reflect the locked base plus the
    // add-ons currently selected (which the client can add to or remove).
    const newDuration = rescheduleBase.time  + extrasTotalTime();
    const newPrice    = rescheduleBase.price + extrasTotalPrice();
    const hasInPersonPrice = rescheduleExtras.some(e => e.priceLabel);
    duration = formatDuration(newDuration);
    price    = newPrice + ' ₪' + (hasInPersonPrice ? ' + עיצוב אישי' : '');
  } else {
    if (!state.totalTime) { bar.style.display = 'none'; return; }
    // On step 1 stay hidden until the client adds something beyond the default
    // base manicure; from step 2 onward it always shows.
    const isDefaultSelection = state.baseIncluded && state.addons.length === 0;
    if (currentBookingStep === 1 && isDefaultSelection) { bar.style.display = 'none'; return; }

    duration = formatDuration(state.totalTime);
    const hasInPersonPrice = state.addons.some(a => a.priceLabel);
    price = state.totalPrice + ' ₪' + (hasInPersonPrice ? ' + עיצוב אישי' : '');
  }

  bar.style.display = 'flex';
  renderSummaryTreatments();
  document.getElementById('bs-duration').textContent = duration;
  document.getElementById('bs-price').textContent    = price;

  const whenWrap = document.getElementById('bs-when-wrap');
  const whenEl   = document.getElementById('bs-when');
  if (state.selectedDate) {
    const [, m, d] = state.selectedDate.split('-');
    whenEl.textContent = state.selectedTime ? `${d}/${m} · ${state.selectedTime}` : `${d}/${m}`;
    whenWrap.style.display = 'flex';
  } else {
    whenWrap.style.display = 'none';
  }
}

// Whether the feet page has already opened once in this flow — see openFeetStep().
let feetDefaultApplied = false;

// Reveal the route onto the feet page only to a client allowed to book it, clear
// every feet selection the moment that access ends (signing out, or the admin
// revoking it before a re-login) so nothing can ride along on a booking
// unnoticed, and never strand her on a page she can no longer use.
function applyFeetGelAccess() {
  const allowed = canBookFeetGel();
  const btn = document.getElementById('go-feet');
  if (btn) btn.style.display = allowed ? '' : 'none';
  if (!allowed && currentBookingStep === 'feet') showStep(1);
  // Losing access also drops the default below, so the next client to sign in
  // on this page gets it applied for herself rather than inheriting the flag.
  if (!allowed) feetDefaultApplied = false;
  recalculate();   // collectFeetSelection() clears the checkboxes when barred
}
document.addEventListener('moriya-auth-changed', applyFeetGelAccess);

// Opening the feet page is itself the client saying she wants the polish, so it
// arrives already ticked. The tick can't live in the HTML: collectFeetSelection()
// reads these boxes from step 1 too, so a default-checked one would put a 160 ₪
// treatment on the booking of a client who never opened this page. Applied once,
// so unticking the polish and coming back doesn't re-tick it behind her.
function openFeetStep() {
  const gel = document.getElementById('chk-feet-gel');
  if (gel && !feetDefaultApplied && canBookFeetGel()) {
    gel.checked = true;
    feetDefaultApplied = true;
    recalculate();   // unlocks the add-ons that need the polish, updates the total
  }
  showStep('feet');
}

// ─── The add-on option picker modal ──────────────────────────────────────────
// Ticking a picker add-on opens it; unticking clears what was chosen inside.
// While the modal is open the client edits a draft, so closing it without
// confirming leaves the appointment exactly as it was.
let activePicker = null;   // key of the picker currently open
let pickerDraft  = [];     // option ids ticked inside it

function openPicker(key) {
  const cfg = ADDON_PICKERS[key];
  if (!cfg) return;
  activePicker = key;
  const chosen = pickerChoice[key] || [];
  pickerDraft  = [...(chosen.length ? chosen : (pickerLastChoice[key] || []))];

  document.getElementById('picker-title').textContent = cfg.title;
  document.getElementById('picker-sub').textContent   = cfg.subtitle || '';
  document.getElementById('picker-list').innerHTML = cfg.options.map(o => `
    <label class="picker-option${pickerDraft.includes(o.id) ? ' checked' : ''}">
      <input type="checkbox" class="picker-check" data-id="${o.id}" ${pickerDraft.includes(o.id) ? 'checked' : ''} />
      <div class="custom-check"></div>
      <span class="a-emoji">${escHtml(o.emoji)}</span>
      <div class="addon-detail">
        <span class="a-name">${escHtml(o.name)}</span>
        ${o.desc ? `<span class="a-desc">${escHtml(o.desc)}</span>` : ''}
      </div>
      <div class="addon-nums">
        <span class="a-time">+${o.time} דק'</span>
        <span class="a-price">${o.priceLabel || `+${o.price} ₪`}</span>
      </div>
    </label>`).join('');

  document.getElementById('picker-list').querySelectorAll('.picker-check').forEach(cb => {
    cb.addEventListener('change', () => {
      const id = cb.dataset.id;
      pickerDraft = cb.checked
        ? [...pickerDraft, id]
        : pickerDraft.filter(x => x !== id);
      cb.closest('.picker-option')?.classList.toggle('checked', cb.checked);
      renderPickerDraft();
    });
  });

  renderPickerDraft();
  document.getElementById('picker-modal').style.display = 'flex';
}

// The running total and notes at the top of the open modal, so the client sees
// what her picks add before she confirms them.
function renderPickerDraft() {
  const cfg = ADDON_PICKERS[activePicker];
  if (!cfg) return;
  const picked   = cfg.options.filter(o => pickerDraft.includes(o.id));
  const time     = picked.reduce((s, o) => s + o.time, 0);
  const inPerson = picked.filter(o => o.priceLabel).map(o => o.name);

  document.getElementById('picker-total').innerHTML = `
    <span class="picker-total-label">מתווסף לתור</span>
    <span class="picker-total-vals"><strong>+${time} דק'</strong> · <strong>${pickerPriceText(picked)}</strong></span>
    ${inPerson.length ? `<span class="picker-total-extra">מלבד ${inPerson.join(', ')} – מחירם ייקבע בתור</span>` : ''}`;

  document.getElementById('picker-notes').innerHTML = noteBoxesHtml(pickerNotes(cfg, picked));

  // The button says what pressing it will do. Until the add-on is on the
  // appointment it adds it, and there is nothing to add with nothing ticked;
  // once it is on, it updates it – down to taking it off again, which is what
  // updating to nothing means.
  const btn = document.getElementById('picker-confirm');
  if (btn) {
    const onAppointment = (pickerChoice[activePicker] || []).length > 0;
    btn.textContent = onAppointment ? cfg.confirmUpdate : cfg.confirm;
    btn.disabled    = !onAppointment && !picked.length;
  }
}

// Close without keeping the draft. recalculate() then unticks the add-on unless
// something was chosen for it on an earlier visit.
function closePicker() {
  activePicker = null;
  pickerDraft  = [];
  document.getElementById('picker-modal').style.display = 'none';
  recalculate();
}

document.getElementById('picker-confirm')?.addEventListener('click', () => {
  if (!activePicker) return;
  // Confirming an empty draft is how the add-on comes off the appointment – and
  // it is a decision, not an accident, so the styles are forgotten with it and
  // the picker opens blank next time.
  pickerChoice[activePicker]     = [...pickerDraft];
  pickerLastChoice[activePicker] = [...pickerDraft];
  closePicker();
});
document.getElementById('picker-close')?.addEventListener('click', closePicker);
document.getElementById('picker-modal')?.addEventListener('click', e => {
  if (e.target.id === 'picker-modal') closePicker();
});

// What a picker add-on's own row shows once the modal is closed: its numbers,
// the styles chosen inside it, and the notes that go with them.
function renderPickerRow(row) {
  const key = row.dataset.picker;
  const cfg = ADDON_PICKERS[key];
  if (!cfg) return;
  const chosen = pickerChosenOptions(key);
  const time   = chosen.reduce((s, o) => s + o.time, 0);

  const timeEl  = row.querySelector('.a-time');
  const priceEl = row.querySelector('.a-price');
  if (timeEl)  timeEl.textContent  = chosen.length ? `+${time} דק'`        : cfg.emptyTime;
  if (priceEl) priceEl.textContent = chosen.length ? pickerPriceText(chosen) : cfg.emptyPrice;

  const box = row.querySelector('.picker-chosen');
  if (box) {
    box.style.display = chosen.length ? 'flex' : 'none';
    const list = box.querySelector('.picker-chosen-list');
    if (list) list.innerHTML = chosen.map(o => `<li>${escHtml(o.emoji)} ${escHtml(o.name)}</li>`).join('');
    const edit = box.querySelector('.picker-edit');
    if (edit && cfg.editLabel) edit.textContent = cfg.editLabel;
  }

  const notes = row.querySelector('.picker-row-notes');
  if (notes) notes.innerHTML = chosen.length ? noteBoxesHtml(pickerNotes(cfg, chosen)) : '';
}

// ─── Admin catalogue overrides ───────────────────────────────────────────────
// The static rows above are the built-in defaults; MoriyaTreatments merges in
// whatever Moriya has changed from the admin dashboard (js/treatments.js) once
// its Supabase fetch settles. This applies that result to the real DOM – text,
// emoji, numbers, visibility – and adds any brand new treatment she created,
// before wireStep1Listeners() below attaches a single set of listeners to
// everything that ends up on the page (original rows and new ones alike).
function applyTreatmentOverlay() {
  const catalog = MoriyaTreatments.all();
  document.querySelectorAll('#step-1 [data-id], #step-feet [data-id]').forEach(row => {
    const entry = catalog.find(x => x.id === row.dataset.id);
    if (!entry) { row.style.display = 'none'; return; }
    patchTreatmentRow(row, entry);
  });
  appendCustomRows('hand');
  appendCustomRows('feet');
}

// Applies one catalogue entry's emoji/name/desc/time/price onto its existing
// row. A quantity row's visible numbers are left to recalculate() (it derives
// them from data-time-per-unit/data-price-per-unit on every run, including the
// initial one below) – only its per-unit data needs patching here. A plain
// checkbox row's numbers are never touched by recalculate(), so they're set
// here directly, keeping whatever "+" prefix the row already used (an add-on
// that only makes sense on top of something else reads "+15 דק'"; a
// stand-alone treatment just reads "30 דק'").
function patchTreatmentRow(row, entry) {
  const emojiEl = row.querySelector('.t-emoji, .a-emoji');
  const nameEl  = row.querySelector('.t-name, .a-name');
  const descEl  = row.querySelector('.t-desc, .a-desc');
  if (emojiEl) emojiEl.textContent = entry.emoji;
  if (nameEl)  nameEl.textContent  = entry.name;
  if (descEl)  descEl.textContent  = entry.desc || '';

  if (row.dataset.type === 'quantity') {
    row.dataset.timePerUnit  = entry.time;
    row.dataset.pricePerUnit = entry.price;
    return;
  }
  row.dataset.time  = entry.time;
  row.dataset.price = entry.price;
  setPatchedNumber(row.querySelector('.t-time, .a-time'), entry.time, "דק'");
  setPatchedNumber(row.querySelector('.t-price, .a-price'), entry.price, '₪');
}

function setPatchedNumber(el, value, unit) {
  if (!el) return;
  const hadPlus = el.textContent.trim().startsWith('+');
  el.textContent = `${hadPlus ? '+' : ''}${value} ${unit}`;
}

// A brand new treatment Moriya added from the admin dashboard – always a plain,
// stand-alone checkbox (no quantity/picker type, no exclusive group, no
// requires-base/requires-gel relationship – see js/treatments.js). Built with
// the same markup and classes as the existing rows, so every generic listener
// and calculation below already knows how to handle it.
function appendCustomRows(section) {
  const list = MoriyaTreatments[section === 'feet' ? 'FEET' : 'HAND_EXTRAS'];
  const host = section === 'feet'
    ? document.getElementById('feet-addons-group')
    : document.querySelector('#step-1 .addon-list');
  if (!host) return;
  list.filter(x => x.custom).forEach(entry => host.appendChild(buildTreatmentRow(entry, section)));
}

function buildTreatmentRow(entry, section) {
  const row = document.createElement('div');
  if (section === 'feet') {
    row.className = 'base-treatment-row unchecked';
    row.innerHTML = `
      <label class="addon-checkbox-label">
        <input type="checkbox" class="feet-check" id="${entry.checkId}" />
        <div class="custom-check"></div>
        <span class="t-emoji">${escHtml(entry.emoji)}</span>
        <div class="treatment-detail">
          <span class="t-name">${escHtml(entry.name)}</span>
          <span class="t-desc">${escHtml(entry.desc || '')}</span>
        </div>
        <div class="treatment-nums">
          <span class="t-time">${entry.time} דק'</span>
          <span class="t-price">${entry.price} ₪</span>
        </div>
      </label>`;
  } else {
    row.className = 'addon-row';
    row.dataset.type  = 'checkbox';
    row.dataset.time  = entry.time;
    row.dataset.price = entry.price;
    row.innerHTML = `
      <label class="addon-checkbox-label">
        <input type="checkbox" class="addon-check" />
        <div class="custom-check"></div>
        <span class="a-emoji">${escHtml(entry.emoji)}</span>
        <div class="addon-detail">
          <span class="a-name">${escHtml(entry.name)}</span>
          <span class="a-desc">${escHtml(entry.desc || '')}</span>
        </div>
        <div class="addon-nums">
          <span class="a-time">${entry.time} דק'</span>
          <span class="a-price">${entry.price} ₪</span>
        </div>
      </label>`;
  }
  row.dataset.id = entry.id;
  return row;
}

// Attach listeners. A picker add-on's tick opens its modal instead of counting
// on its own, so it is wired separately below. Runs once the catalogue overlay
// above has settled, so it also covers any row Moriya just added.
function wireStep1Listeners() {
  document.querySelectorAll('.addon-check').forEach(cb => {
    if (cb.closest('.addon-row[data-type="picker"]')) return;
    cb.addEventListener('change', recalculate);
  });
  // Base treatments are mutually exclusive – selecting one clears the other.
  document.querySelectorAll('.base-check').forEach(cb => {
    cb.addEventListener('change', () => {
      if (cb.checked) {
        document.querySelectorAll('.base-check').forEach(other => {
          if (other !== cb) other.checked = false;
        });
      }
      recalculate();
    });
  });
  // Every option on the feet page recalculates: the polish also gates two of them.
  document.querySelectorAll('.feet-check').forEach(cb => {
    cb.addEventListener('change', recalculate);
  });
  document.querySelectorAll('.qty-input').forEach(input => {
    input.addEventListener('input', () => {
      let v = parseInt(input.value) || 0;
      const max = parseInt(input.max) || 10;
      if (v < 0)   v = 0;
      if (v > max) v = max;
      input.value = v;
      recalculate();
    });
  });
  document.querySelectorAll('.qty-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const targetId = btn.dataset.target;
      const input    = document.getElementById(targetId);
      if (!input) return;
      let v   = parseInt(input.value) || 0;
      const max = parseInt(input.max) || 10;
      if (btn.classList.contains('plus')  && v < max) v++;
      if (btn.classList.contains('minus') && v > 0)   v--;
      input.value = v;
      recalculate();
    });
  });
  document.querySelectorAll('.addon-row[data-type="picker"]').forEach(row => {
    const key = row.dataset.picker;
    const cb  = row.querySelector('input[type="checkbox"]');
    // Every click on the row opens the picker – to choose for the first time,
    // and just as much to change or drop what is already in it. A click never
    // unticks the add-on on its own: the tick follows the choice, and the
    // choice is made inside. So put a tick the click took away straight back,
    // and let the modal decide what the add-on ends up being.
    cb?.addEventListener('change', () => {
      if (!cb.checked && (pickerChoice[key] || []).length) cb.checked = true;
      openPicker(key);
    });
    // The chosen list carries its own way back into the modal.
    row.querySelector('.picker-edit')?.addEventListener('click', e => {
      e.preventDefault();
      openPicker(key);
    });
  });

  recalculate(); // initial
}

MoriyaTreatments.ready.then(() => {
  applyTreatmentOverlay();
  wireStep1Listeners();
});

// The page the calendar's "back" returns to – whichever one led into it.
let calendarReturnStep = 1;

// → Step 2, from whichever page precedes the calendar this time round.
function goToCalendarStep(from) {
  calendarReturnStep = from;
  exitRescheduleMode();                      // fresh booking, not a reschedule
  state.selectedTime = null;                 // reset – duration may have changed
  const next = document.getElementById('go-step3');
  if (next) { next.textContent = 'המשיכי לפרטים ←'; next.disabled = true; }
  showStep(2);
  renderCalendar();
  if (state.selectedDate) loadTimeSlots(state.selectedDate);
}

// Step 1 offers both onward routes: the calendar, or the feet gel-polish page.
document.getElementById('go-step2').addEventListener('click', () => goToCalendarStep(1));
document.getElementById('go-feet')?.addEventListener('click', () => openFeetStep());

// Step 1B → Step 2, or back to the manicure.
document.getElementById('feet-next')?.addEventListener('click', () => goToCalendarStep('feet'));
document.getElementById('feet-back')?.addEventListener('click', () => showStep(1));

// ═══════════════════════════════════════════════════════════════════════════════
//  STEP 2 – Calendar & Time Slots
// ═══════════════════════════════════════════════════════════════════════════════

let calYear  = new Date().getFullYear();
let calMonth = new Date().getMonth();

const HE_MONTHS = [
  'ינואר','פברואר','מרץ','אפריל','מאי','יוני',
  'יולי','אוגוסט','ספטמבר','אוקטובר','נובמבר','דצמבר'
];
const HE_DAY_NAMES = ['א\'','ב\'','ג\'','ד\'','ה\'','ו\'','ש\''];

// ─── Availability (admin-managed) ─────────────────────────────────────────────
// Per-day model:
//   • Fridays are work days by default, hours per FRIDAY_BANDS — no DB row needed.
//   • The admin can add explicit 'open' windows (any day), 'block' breaks, a
//     'closed' marker that turns a default Friday off, or rows that replace the
//     default breaks on a single date ('bigbreak' / 'float' / 'nodefault').
// Effective open windows for a day:
//   closed → none · explicit open rows → those · else Friday → default · else none.
// Each open window is sliced into appointments on a grid that depends on the
// treatment length (90-min standard, 30-min for short treatments), minus breaks.
// Scheduling model: start times sit on a fixed 90-min grid, anchored to the
// day's opening time (which varies by FRIDAY_BANDS), that stays stable
// regardless of the client's own treatment length. Already-booked appointments
// consume their real length and push the break and every later slot forward by
// the overflow. A slot is offered when the client's appointment fits there
// without overlapping a booking and ends within the day's working window.
//   • Big break: fixed and protected — a too-long appointment may overrun into
//     it but it never moves; no slot starts inside it.
//   • Small break: floating — it (and the slots after it) get pushed later
//     when an appointment is still running past its "not before" time.
// Friday's hours, breaks and client count change through the year (FRIDAY_BANDS)
// so the day still ends well before Shabbat in winter. The rules themselves
// live in js/schedule.js, shared with the admin dashboard.
const padNum      = n => String(n).padStart(2, '0');
const hhmmToMin   = MoriyaSchedule.toMin;
const isFridayStr = MoriyaSchedule.isFriday;

const availabilityCache = new Map(); // 'YYYY-M' → Map(date → {open,block,closed})

async function getMonthAvailability(year, month /* 0-based */) {
  const key = `${year}-${month}`;
  if (availabilityCache.has(key)) return availabilityCache.get(key);

  const first   = `${year}-${padNum(month + 1)}-01`;
  const lastNum = new Date(year, month + 1, 0).getDate();
  const last    = `${year}-${padNum(month + 1)}-${padNum(lastNum)}`;

  const byDate = new Map();
  try {
    if (window.MoriyaAuth && MoriyaAuth.sb) {
      const { data } = await MoriyaAuth.sb
        .from('availability')
        .select('date,start_time,end_time,kind')
        .gte('date', first).lte('date', last);
      const rowsByDate = new Map();
      (data || []).forEach(r => {
        if (!rowsByDate.has(r.date)) rowsByDate.set(r.date, []);
        rowsByDate.get(r.date).push(r);
      });
      rowsByDate.forEach((rows, date) => byDate.set(date, MoriyaSchedule.readRows(rows)));
    }
  } catch (e) { /* network/RLS error → defaults still apply (Fridays) */ }

  availabilityCache.set(key, byDate);
  return byDate;
}

// The day's effective open windows, applying the Friday default.
const effectiveOpenWindows = MoriyaSchedule.openWindows;

// The day as the shared model sees it: its windows and its breaks, ready to be
// sliced into slots.
async function getDayWindows(dateStr) {
  const [y, m] = dateStr.split('-').map(Number);
  const byDate = await getMonthAvailability(y, m - 1);
  return byDate.get(dateStr) || {};
}

// Busy intervals per day, read from Google through /api/busy-slots. Two
// freshness rules, on purpose:
//   • What a client actually picks from — the time slots of a day — only ever
//     uses a read younger than BUSY_CACHE_TTL_MS (getBusySlots); anything older
//     is re-asked from Google, exactly as before.
//   • The month grid's available/full colouring may show an older read at once
//     and repaint moments later from a fresh one (renderCalendar). Clicking a
//     day always goes through the strict path above, so an old colour can never
//     turn into an old time slot.
// The whole booking window (~2 months) comes back in one request, so the
// calendar, the next month and "nearest slot" don't each wait on their own
// round trip per Friday.
const busySlotsCache   = new Map(); // dateStr → { ts, busy }
const busyInvalidated  = new Map(); // dateStr → when it was invalidated
const busyInflight     = [];        // [{ from, to, promise }]
const BUSY_CACHE_TTL_MS = 20000;

function isBusyFresh(dateStr) {
  const c = busySlotsCache.get(dateStr);
  return !!c && (Date.now() - c.ts) < BUSY_CACHE_TTL_MS;
}

// After a booking/cancel/move changes a day: drop its read, and make sure a
// request that was already in flight can't write the pre-change answer back.
function invalidateBusy(dateStr) {
  if (!dateStr) return;
  busySlotsCache.delete(dateStr);
  busyInvalidated.set(dateStr, Date.now());
}

// One request for from..to (inclusive). Concurrent asks for dates an in-flight
// request already covers share it. Resolves true on success, false on failure
// (failures aren't cached, so the next read retries).
function fetchBusyRange(from, to) {
  const hit = busyInflight.find(r => r.from <= from && r.to >= to);
  if (hit) return hit.promise;

  const entry = { from, to, promise: null };
  busyInflight.push(entry);
  const startedAt = Date.now();
  entry.promise = (async () => {
    try {
      const res = await fetch(`${API_BASE}/api/busy-slots?from=${from}&to=${to}`);
      if (!res.ok) throw new Error(`busy-slots ${res.status}`);
      const data = await res.json();
      const ts = Date.now();
      Object.entries(data.byDate || {}).forEach(([d, busy]) => {
        if ((busyInvalidated.get(d) || 0) >= startedAt) return; // changed meanwhile
        busySlotsCache.set(d, { ts, busy: busy || [] });
      });
      return true;
    } catch (e) {
      return false;
    }
  })().finally(() => {
    const i = busyInflight.indexOf(entry);
    if (i >= 0) busyInflight.splice(i, 1);
  });
  return entry.promise;
}

// Strict read for one day (see the rules above).
async function getBusySlots(dateStr) {
  if (isBusyFresh(dateStr)) return busySlotsCache.get(dateStr).busy;
  const pending = busyInflight.find(r => r.from <= dateStr && r.to >= dateStr);
  if (pending) await pending.promise;
  if (!isBusyFresh(dateStr)) await fetchBusyRange(dateStr, dateStr);
  // Backend unreachable → the last known value if we have one, else free
  // (safe default – the day stays available), as before.
  const c = busySlotsCache.get(dateStr);
  return c ? c.busy : [];
}

// Today .. the last bookable date.
function bookingWindow() {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  return { from: MoriyaBooking.toDateStr(today), to: MoriyaBooking.horizonStr() };
}

// Fetch the whole window's busy times unless every day in it is still fresh.
async function refreshBookingWindow() {
  const { from, to } = bookingWindow();
  for (const d = new Date(`${from}T00:00:00`); MoriyaBooking.toDateStr(d) <= to; d.setDate(d.getDate() + 1)) {
    if (!isBusyFresh(MoriyaBooking.toDateStr(d))) return fetchBusyRange(from, to);
  }
  return true;
}

// Admin-set hours for every month the window touches, in parallel.
function loadWindowAvailability() {
  const { from, to } = bookingWindow();
  const [fy, fm] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  const loads = [];
  let y = fy, m = fm - 1;
  while (y < ty || (y === ty && m <= tm - 1)) {
    loads.push(getMonthAvailability(y, m));
    if (++m > 11) { m = 0; y++; }
  }
  return Promise.all(loads);
}

// Start loading the calendar's data before she gets there — once she's signed
// in and the booking card is on screen, or as she heads for the calendar.
// Nothing is shown from it until the calendar is drawn, under the rules above.
function prefetchBooking() {
  if (!canBook()) return;
  loadWindowAvailability();
  refreshBookingWindow();
}
(function wirePrefetch() {
  const card = document.getElementById('booking-card');
  let cardVisible = false;
  if (card && 'IntersectionObserver' in window) {
    new IntersectionObserver(entries => {
      cardVisible = entries.some(e => e.isIntersecting);
      if (cardVisible) prefetchBooking();
    }, { rootMargin: '200px' }).observe(card);
  }
  // Signed in while the card is already on screen.
  document.addEventListener('moriya-auth-changed', () => { if (cardVisible) prefetchBooking(); });
  const go = document.getElementById('go-step2');
  ['pointerdown', 'focus'].forEach(ev => go?.addEventListener(ev, prefetchBooking));
})();

// Remove [s,e) from a list of busy intervals, splitting any interval it cuts
// through. Used so an appointment's own slot doesn't count as busy against
// itself while rescheduling (otherwise its current time would look taken).
function subtractInterval(busy, s, e) {
  const out = [];
  (busy || []).forEach(b => {
    if (e <= b.start || s >= b.end) { out.push(b); return; }  // no overlap
    if (s > b.start) out.push({ start: b.start, end: s });
    if (e < b.end)   out.push({ start: e,       end: b.end });
  });
  return out;
}

// On the appointment's own date during a reschedule, free up its current slot so
// the client can keep the same time (and so it stays selectable after changes).
function carveOwnAppointment(dateStr, busy) {
  if (!editingAppointment || dateStr !== editingAppointment.date) return busy;
  const [h, m] = (editingAppointment.start_time || '00:00').split(':').map(Number);
  const s = h * 60 + m;
  return subtractInterval(busy, s, s + (editingAppointment.duration_min || 0));
}

// Draws at once from whatever is already known, then repaints as the rest
// arrives — instead of an empty box until every day has been checked:
//   1. Admin hours for the month not loaded yet → Fridays (the default work
//      day) shimmer as "checking", everything else is drawn final.
//   2. Hours known, busy times missing → the month's work days shimmer; busy
//      times older than the TTL are shown as they are for now (see the
//      freshness rules above getBusySlots).
//   3. Fresh busy times in → final paint.
// A shimmering day can't be clicked, so she can only pick a day whose
// available/full state is known. `calRenderSeq` drops a slow answer that
// belongs to a month she has already navigated away from.
let calRenderSeq = 0;
async function renderCalendar() {
  const seq   = ++calRenderSeq;
  const year  = calYear, month = calMonth;
  const known = availabilityCache.get(`${year}-${month}`);

  let candidates = paintCalendar(year, month, known || null, false);
  let byDate = known;
  if (!byDate) {
    byDate = await getMonthAvailability(year, month);
    if (seq !== calRenderSeq) return;
    candidates = paintCalendar(year, month, byDate, false);
  }
  if (candidates.every(isBusyFresh)) return;

  await refreshBookingWindow();
  if (seq !== calRenderSeq) return;
  paintCalendar(year, month, byDate, true);
}

// One synchronous paint of the month grid. `byDate` null = admin hours not
// loaded yet. `final` = no more data is coming, so a day still without a busy
// read (backend unreachable) counts as free, as it always did.
// Returns the month's candidate dates (bookable if they still have room).
function paintCalendar(year, month, byDate, final) {
  const box    = document.getElementById('calendar-box');
  const today  = new Date();
  today.setHours(0, 0, 0, 0);

  const firstDay = new Date(year, month, 1);
  const lastDay  = new Date(year, month + 1, 0);
  const daysInMonth = lastDay.getDate();
  const startDow    = firstDay.getDay(); // 0=Sun

  // Clients book inside a rolling window only – no navigating past its month,
  // and no navigating back before the current one.
  const horizon    = MoriyaBooking.horizonDate();
  const horizonStr = MoriyaBooking.toDateStr(horizon);
  const atLast  = year > horizon.getFullYear() ||
                  (year === horizon.getFullYear() && month >= horizon.getMonth());
  const atFirst = year < today.getFullYear() ||
                  (year === today.getFullYear() && month <= today.getMonth());

  let html = `
    <div class="cal-header">
      <button class="cal-nav" id="cal-prev" ${atFirst ? 'disabled' : ''}>›</button>
      <h4>${HE_MONTHS[month]} ${year}</h4>
      <button class="cal-nav" id="cal-next" ${atLast ? 'disabled' : ''}>‹</button>
    </div>
    <div class="cal-grid">
      ${HE_DAY_NAMES.map(d => `<div class="cal-day-name">${d}</div>`).join('')}
  `;

  // Empty cells
  for (let i = 0; i < startDow; i++) {
    html += '<div class="cal-day empty"></div>';
  }

  // A "candidate" has effective open windows (Fridays by default, any day the
  // admin opened, unless closed) and falls inside the rolling booking window.
  // Days whose free slots are all taken render as full — the client can only
  // book a date that still has room for her selected treatment.
  const candidates = [];
  let anyLoading = false;
  for (let day = 1; day <= daysInMonth; day++) {
    const d        = new Date(year, month, day);
    const isPast   = d < today;
    const dateStr  = `${year}-${padNum(month+1)}-${padNum(day)}`;
    const isBeyond = dateStr > horizonStr;
    const inWindow = !isPast && !isBeyond;
    const wins     = byDate ? (byDate.get(dateStr) || {}) : null;
    const candidate = inWindow && (wins
      ? effectiveOpenWindows(dateStr, wins).length > 0
      : isFridayStr(dateStr));                 // hours not loaded yet: guess the default
    if (candidate && wins) candidates.push(dateStr);

    const cached  = busySlotsCache.get(dateStr);
    const loading = candidate && (!wins || (!cached && !final));
    let bookable = false;
    if (candidate && !loading) {
      const busy = carveOwnAppointment(dateStr, cached ? cached.busy : []);
      bookable = buildAvailableSlots(state.totalTime, busy, dateStr, wins).some(s => !s.busy);
    }

    const isSelected = state.selectedDate === dateStr;
    // A full Friday (candidate, but every slot is taken) stays clickable —
    // unlike a genuinely non-working day — so she can still reach it and join
    // the waitlist via loadTimeSlots()'s empty-state CTA, instead of a full
    // day looking and behaving exactly like a Tuesday.
    const isFull = candidate && !loading && !bookable;
    let cls = 'cal-day';
    if (loading) {
      cls += ' loading';
      if (isSelected) cls += ' selected';
      anyLoading = true;
    } else if (bookable) {
      cls += ' friday-avail';
      if (isSelected) cls += ' selected';
    } else if (isFull) {
      cls += ' friday-full';
      if (isSelected) cls += ' selected';
    } else {
      cls += isPast ? ' past' : isBeyond ? ' beyond-horizon' : ' not-friday';
    }

    const dataAttr = (bookable || isFull) ? `data-date="${dateStr}"` : '';
    let title = '';
    if (isBeyond) title = ' title="ניתן לקבוע תורים עד חודשיים מראש"';
    else if (isFull) title = ' title="אין שעות פנויות ביום זה — אפשר להצטרף לרשימת המתנה"';
    else if (loading) title = ' title="בודקת שעות פנויות…"';
    html += `<div class="${cls}" ${dataAttr}${title}>${day}</div>`;
  }

  html += '</div>';
  // Explain the window only on the last navigable month – the first page where
  // days actually appear blocked. Earlier months need no explanation.
  if (atLast) {
    const [hY, hM, hD] = horizonStr.split('-');
    html += `<p class="cal-horizon-note">🗓️ ניתן לקבוע תור עד ${hD}/${hM}/${hY} · מועדים רחוקים יותר ייפתחו בהמשך 💕</p>`;
  }
  box.innerHTML = html;
  box.setAttribute('aria-busy', anyLoading ? 'true' : 'false');

  document.getElementById('cal-prev')?.addEventListener('click', () => {
    calMonth--;
    if (calMonth < 0) { calMonth = 11; calYear--; }
    renderCalendar();
  });
  document.getElementById('cal-next')?.addEventListener('click', () => {
    calMonth++;
    if (calMonth > 11) { calMonth = 0; calYear++; }
    renderCalendar();
  });

  box.querySelectorAll('.friday-avail, .friday-full').forEach(cell => {
    cell.addEventListener('click', () => {
      state.selectedDate = cell.dataset.date;
      state.selectedTime = null;
      document.getElementById('go-step3').disabled = true;
      updateBookingSummary();
      renderCalendar();
      loadTimeSlots(state.selectedDate);
    });
  });

  return candidates;
}

// A logged-in client may book more than one appointment per day. If she
// already has one on this date, show a friendly note (but still allow it) and
// treat those appointments as busy so she can't overlap a slot she holds.
async function loadOwnSameDay(dateStr) {
  let sameDayNote = '';
  let ownBusy = [];
  if (window.MoriyaAuth && MoriyaAuth.isLoggedIn()) {
    try {
      const { data: existing } = await MoriyaAuth.sb
        .from('appointments')
        .select('id, start_time, duration_min')
        .eq('user_id', MoriyaAuth.user.id)
        .eq('date', dateStr)
        .neq('status', 'cancelled');
      const already = (existing || []).filter(
        a => !editingAppointment || a.id !== editingAppointment.id
      );
      if (already.length > 0) {
        sameDayNote = 'ℹ️ כבר יש לך תור ביום זה — התור שתקבעי כאן יתווסף כתור <strong>נוסף</strong> באותו יום 💅';
      }
      ownBusy = already.map(a => {
        const s = hhmmToMin(a.start_time);
        return { start: s, end: s + (a.duration_min || 0) };
      });
    } catch (e) { /* on error, just skip the note */ }
  }
  return { sameDayNote, ownBusy };
}

let slotsRenderSeq = 0;
async function loadTimeSlots(dateStr) {
  const slotsBox  = document.getElementById('slots-box');
  const slotsGrid = document.getElementById('slots-grid');
  const dateLabel = document.getElementById('selected-date-label');

  // Format date for display
  const [y, m, d] = dateStr.split('-');
  dateLabel.textContent = `${d}/${m}/${y}`;

  slotsBox.style.display = 'block';
  slotsGrid.innerHTML = '<div class="slots-loading"><div class="spinner"></div><span>טוענת שעות פנויות…</span></div>';

  // The day's busy times (usually already loaded with the calendar), her own
  // bookings that day and the day's hours don't depend on each other — fetch
  // them side by side rather than one after another.
  const seq = ++slotsRenderSeq;
  const [busyRead, own, dayWindows] = await Promise.all([
    getBusySlots(dateStr),
    loadOwnSameDay(dateStr),
    getDayWindows(dateStr)
  ]);
  if (seq !== slotsRenderSeq) return;   // she has picked another day meanwhile
  const { sameDayNote, ownBusy } = own;
  renderSameDayNote(sameDayNote);

  const busySlots = carveOwnAppointment(dateStr, busyRead).concat(ownBusy);
  const slots = buildAvailableSlots(state.totalTime, busySlots, dateStr, dayWindows);
  renderSlots(slots, slotsGrid, dateStr);
}

// ─── Dynamic slot generation ──────────────────────────────────────────────────
// Appointments consume their real length and pack back-to-back: the next start
// lands on the actual end of the previous booking (or a break boundary), so the
// schedule "bites" exactly the requested duration and shows real next-free times.

// Thin wrapper keeping the {label, busy} shape the callers expect. Every returned
// slot is bookable (occupied times are simply never generated). Slots that have
// already passed are dropped when the day being shown is today.
function buildAvailableSlots(durationMin, busySlots, dateStr, day) {
  const now       = new Date();
  const todayStr  = `${now.getFullYear()}-${padNum(now.getMonth() + 1)}-${padNum(now.getDate())}`;
  const notBefore = dateStr === todayStr ? now.getHours() * 60 + now.getMinutes() : undefined;

  return MoriyaSchedule.availableStarts(durationMin, dateStr, day, busySlots, notBefore)
    .map(m => ({ label: MoriyaSchedule.fromMin(m), busy: false }));
}

// Show/hide the "you already have an appointment today" note above the slots.
function renderSameDayNote(message) {
  const box  = document.getElementById('slots-box');
  const grid = document.getElementById('slots-grid');
  if (!box || !grid) return;
  let note = document.getElementById('same-day-note');
  if (!message) { if (note) note.remove(); return; }
  if (!note) {
    note = document.createElement('div');
    note.id = 'same-day-note';
    note.className = 'same-day-note';
    box.insertBefore(note, grid);
  }
  note.innerHTML = message;
}

function renderSlots(slots, container, dateStr) {
  if (slots.length === 0) {
    container.innerHTML = '<div class="no-slots">אין שעות פנויות ביום זה 😔<br/>נסי לבחור יום אחר</div>' +
      '<button type="button" class="waitlist-cta" id="waitlist-cta">🔔 הודיעו לי אם יתפנה תור</button>';
    const btn = document.getElementById('waitlist-cta');
    if (btn && dateStr) btn.addEventListener('click', () => joinWaitlist(dateStr));
    return;
  }
  // Every slot returned by the dynamic generator is bookable.
  container.innerHTML = slots.map(s =>
    `<div class="time-slot" data-time="${s.label}">${s.label}</div>`
  ).join('');

  // Re-apply an existing selection: after a duration change the grid is rebuilt,
  // and if the chosen time still fits we keep it selected so the client can
  // update straight away without re-picking.
  let selectionSurvived = false;
  container.querySelectorAll('.time-slot:not(.busy)').forEach(el => {
    if (state.selectedTime && el.dataset.time === state.selectedTime) {
      el.classList.add('selected');
      selectionSurvived = true;
    }
    el.addEventListener('click', () => {
      container.querySelectorAll('.time-slot').forEach(e => e.classList.remove('selected'));
      el.classList.add('selected');
      state.selectedTime = el.dataset.time;
      document.getElementById('go-step3').disabled = false;
      updateBookingSummary();
    });
  });

  if (!selectionSurvived) state.selectedTime = null;
  const go = document.getElementById('go-step3');
  if (go) go.disabled = !state.selectedTime;
  updateBookingSummary();
}

// ─── Nearest available appointment ────────────────────────────────────────────
async function findNearestSlot() {
  const pad = n => String(n).padStart(2, '0');
  const today = new Date(); today.setHours(0, 0, 0, 0);

  // Clients may hold more than one appointment per day, so days they already
  // booked are still eligible — their own bookings just count as busy (so the
  // nearest slot never overlaps one they hold).
  const loadOwn = async () => {
    const ownByDate = new Map();
    if (window.MoriyaAuth && MoriyaAuth.isLoggedIn()) {
      try {
        const { data } = await MoriyaAuth.sb.from('appointments')
          .select('date, start_time, duration_min')
          .eq('user_id', MoriyaAuth.user.id).neq('status', 'cancelled');
        (data || []).forEach(a => {
          const s = hhmmToMin(a.start_time);
          const arr = ownByDate.get(a.date) || [];
          arr.push({ start: s, end: s + (a.duration_min || 0) });
          ownByDate.set(a.date, arr);
        });
      } catch (e) { /* ignore */ }
    }
    return ownByDate;
  };

  // Everything the scan needs, fetched up front and side by side: her own
  // bookings, the admin hours of every month in the window, and the window's
  // busy times in a single request. The day-by-day loop below then reads from
  // cache instead of waiting on the backend once per Friday.
  const [ownByDate] = await Promise.all([loadOwn(), loadWindowAvailability(), refreshBookingWindow()]);

  const d = new Date(today);
  const horizon = MoriyaBooking.horizonDate();
  while (d <= horizon) {                         // search the whole booking window
    const dateStr = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const wins    = await getDayWindows(dateStr);
    // Bookable when the day has effective open windows (Fridays by default).
    const bookable = effectiveOpenWindows(dateStr, wins).length > 0;
    if (bookable) {
      const busy = (await getBusySlots(dateStr)).concat(ownByDate.get(dateStr) || []);
      const free = buildAvailableSlots(state.totalTime, busy, dateStr, wins).find(s => !s.busy);
      if (free) return { date: dateStr, time: free.label };
    }
    d.setDate(d.getDate() + 1);
  }
  return null;
}

async function goToNearestSlot() {
  const btn = document.getElementById('btn-nearest');
  if (btn) { btn.disabled = true; btn.textContent = '🔎 מחפשת תור פנוי…'; }

  const result = await findNearestSlot();

  if (btn) { btn.disabled = false; btn.textContent = '✨ מצאי לי את התור הקרוב ביותר'; }
  if (!result) { alert('לא נמצא תור פנוי בחודשיים הקרובים. נסי שוב מאוחר יותר 💅'); return; }

  // Navigate the calendar to that month and auto-select the found slot
  const [y, m] = result.date.split('-').map(Number);
  calYear = y; calMonth = m - 1;
  state.selectedDate = result.date;
  state.selectedTime = null;
  renderCalendar();
  await loadTimeSlots(result.date);

  const grid = document.getElementById('slots-grid');
  const el   = grid && grid.querySelector(`.time-slot[data-time="${result.time}"]`);
  if (el) { el.click(); el.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
}

document.getElementById('btn-nearest')?.addEventListener('click', goToNearestSlot);

document.getElementById('back-step1')?.addEventListener('click', () => {
  // During a reschedule, "back" returns to the appointments list, not step 1.
  if (editingAppointment) {
    exitRescheduleMode();
    openMyAppointments();
    return;
  }
  // Back to whichever page led into the calendar.
  showStep(canBookFeetGel() ? calendarReturnStep : 1);
});
// Her own appointments, read fresh, to see whether a no-show fee is still
// owed — one Moriya marked that no later appointment of hers carries yet.
// A failed read leaves the booking as it was rather than blocking it.
async function loadOwedNoShows() {
  if (!canBook() || MoriyaAuth.isAdmin() || !window.MoriyaNoShow) return [];
  const { data, error } = await MoriyaAuth.sb
    .from('appointments')
    .select('id, user_id, date, start_time, duration_min, status, total_price, no_show_at')
    .eq('user_id', MoriyaAuth.user.id);
  if (error) { console.warn('No-show check failed:', error.message); return []; }
  return MoriyaNoShow.allocate(data || []).unassigned;
}

// The notice she reads before the summary that includes the fee — once per
// visit for the same missed appointments, so going back and forth between the
// steps doesn't keep raising it.
let noShowNoticeShownFor = '';
async function confirmNoShowNotice(noShows) {
  const key = noShows.map(a => a.id).sort().join(',');
  if (key === noShowNoticeShownFor) return true;
  const last  = noShows.reduce((x, y) => (`${y.date}${y.start_time}` > `${x.date}${x.start_time}` ? y : x));
  const [Y, M, D] = last.date.split('-');
  const name  = escHtml((MoriyaAuth.displayName() || '').split(' ')[0]);
  const fee   = MoriyaNoShow.sumFees(noShows);
  const which = noShows.length > 1 ? 'לתורים שקבעת' : 'לתור האחרון שלך';
  const html = `
    <p class="noshow-msg">היי${name ? ' ' + name : ''},<br/>
    שמתי לב שלא הגעת ${which} ב-${D}/${M}/${Y}, ולא ביטלת אותו לפחות 48 שעות מראש כפי שמופיע בנהלים.<br/>
    לכן יש לשלם את מלוא מחיר התור שהוחמץ (${fee} ₪).<br/>
    במסך הסיכום יופיע הסכום הכולל – התור הקודם יחד עם התור שאת קובעת עכשיו.<br/>
    תודה על ההבנה ❤️ מוריה</p>`;
  const ok = await confirmDialog({
    icon: '💗', title: 'לפני שממשיכים', html,
    confirmText: 'הבנתי, להמשך', cancelText: 'חזרה', tone: 'default'
  });
  if (ok) noShowNoticeShownFor = key;
  return ok;
}

document.getElementById('go-step3')?.addEventListener('click', async () => {
  if (editingAppointment) { updateAppointment(); return; }   // reschedule flow
  const btn = document.getElementById('go-step3');
  if (btn) btn.disabled = true;
  const noShows = await loadOwedNoShows();
  if (btn) btn.disabled = false;
  if (noShows.length && !(await confirmNoShowNotice(noShows))) return;
  state.noShows   = noShows;
  state.noShowFee = window.MoriyaNoShow ? MoriyaNoShow.sumFees(noShows) : 0;
  showStep(3);
  renderOrderSummary();
  prefillUserDetails();
  applySavedPolicyConsent();
});

// ═══════════════════════════════════════════════════════════════════════════════
//  STEP 3 – Personal Details & Submit
// ═══════════════════════════════════════════════════════════════════════════════

function renderOrderSummary() {
  const box = document.getElementById('order-summary');
  const [y, m, d] = state.selectedDate.split('-');
  const dateDisplay = `${d}/${m}/${y}`;

  const addonRows = state.addons.map(a => {
    const priceText = a.priceLabel ? a.priceLabel : (a.price > 0 ? '+' + a.price + ' ₪' : '');
    return `<div class="summary-item"><span>${a.name}</span><span>${priceText}</span></div>`;
  }).join('');

  const hasInPersonPrice = state.addons.some(a => a.priceLabel);
  const decoNote = hasInPersonPrice
    ? `<p class="summary-deco-note">✦ מחיר העיצוב האישי (5–40 ₪) ייקבע בתור לפי העיצוב ואינו כלול בסכום למעלה</p>`
    : '';

  const baseRow = state.baseIncluded
    ? `<div class="summary-item"><span>💅 ${state.baseName}</span><span>${state.basePrice} ₪</span></div>`
    : '';

  box.innerHTML = `
    <h4>סיכום הזמנה</h4>
    <div class="summary-item"><span>📅 תאריך</span><span>${dateDisplay} (${heWeekday(state.selectedDate)})</span></div>
    <div class="summary-item"><span>⏰ שעה</span><span>${state.selectedTime}</span></div>
    ${baseRow}
    ${addonRows}
    <div class="summary-item total"><span>⏱ זמן כולל: ${state.totalTime} דקות</span><span>${state.totalPrice} ₪</span></div>
    ${noShowSummaryRows()}
    ${decoNote}
  `;
}

// The fee for missed appointments, as its own lines under this booking's
// total, then what she pays at the appointment altogether.
function noShowSummaryRows() {
  if (!state.noShowFee) return '';
  const rows = state.noShows.map(a => {
    const [Y, M, D] = a.date.split('-');
    return `<div class="summary-item noshow-fee"><span>⚠️ תור שלא התקיים (${D}/${M}/${Y})</span><span>+${MoriyaNoShow.fee(a)} ₪</span></div>`;
  }).join('');
  return `${rows}
    <div class="summary-item total"><span>💳 סה"כ לתשלום בתור</span><span>${state.totalPrice + state.noShowFee} ₪</span></div>`;
}

// Prefill name & phone from the signed-in client. The name starts as the one on
// her profile — whichever she last booked with, or the one Moriya set for her in
// the dashboard — and falls back to her Google name only on a first booking;
// displayName() already resolves that order. She can edit it freely, and
// whatever she submits is written back to her profile for next time.
function prefillUserDetails() {
  if (!canBook()) return;
  const nameEl  = document.getElementById('f-name');
  const phoneEl = document.getElementById('f-phone');
  const name    = MoriyaAuth.displayName();
  const phone   = (MoriyaAuth.profile && MoriyaAuth.profile.phone) || '';
  if (nameEl  && !nameEl.value  && name)  nameEl.value  = name;
  if (phoneEl && !phoneEl.value && phone) phoneEl.value = phone;
}

// The server refused a time because it was taken after her slots were loaded
// (a new booking or a move). Back to the time step with that day re-read from
// the calendar, so she only sees what is really free now; her treatments,
// details and (when moving) the appointment being moved all stay as they were.
async function handleSlotTaken() {
  invalidateBusy(state.selectedDate);
  state.selectedTime = null;
  showStep(2);
  renderCalendar();
  loadTimeSlots(state.selectedDate);
  await confirmDialog({
    icon:        '⏰',
    title:       'השעה נתפסה ממש עכשיו',
    message:     'מישהי הספיקה לקבוע את השעה הזו לפני רגע. השעות הפנויות עודכנו — בחרי בבקשה שעה אחרת 💕',
    confirmText: 'הבנתי',
    cancelText:  'סגירה',
    tone:        'default'
  });
}

// Undo the calendar event created moments ago for a booking that then failed to
// save. Best-effort: if it doesn't go through, the error screen has already sent
// the client to Moriya, who can clear the leftover from her calendar.
async function rollbackCalendarEvent(eventId) {
  if (!eventId) return;
  try {
    const accessToken = await getAccessToken();
    await fetch(`${API_BASE}/api/manage-booking`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'rollback', eventId, accessToken })
    });
  } catch (err) {
    console.warn('Calendar rollback failed:', err.message);
  }
}

// Supabase access token of the logged-in user (used to authenticate
// cancel/reschedule calls to the calendar-sync backend).
async function getAccessToken() {
  if (!window.MoriyaAuth || !MoriyaAuth.isLoggedIn()) return null;
  try {
    const { data } = await MoriyaAuth.sb.auth.getSession();
    return (data && data.session && data.session.access_token) || null;
  } catch { return null; }
}

// Clear the error highlight as soon as the client starts filling a field.
['f-name', 'f-phone'].forEach(id => {
  document.getElementById(id)?.addEventListener('input', function () {
    this.classList.remove('error');
  });
});

document.getElementById('back-step2')?.addEventListener('click', () => showStep(2));

// "נסי שוב" on the failure screen returns to the details step with everything
// she filled in still there, so retrying is one click.
document.getElementById('error-retry')?.addEventListener('click', () => showStep(3));

document.getElementById('booking-form')?.addEventListener('submit', async e => {
  e.preventDefault();

  // The gate keeps this form out of reach while logged out, but a session can
  // expire with the wizard already open. Send her back to sign in rather than
  // create an appointment with nothing to attach it to.
  if (!canBook()) {
    syncBookingGate();
    document.getElementById('booking')?.scrollIntoView({ behavior: 'smooth' });
    return;
  }

  const name  = document.getElementById('f-name').value.trim();
  const phone = document.getElementById('f-phone').value.trim();
  const notes = document.getElementById('f-notes').value.trim();

  // Validation. Both fields arrive prefilled, but she may clear one while
  // editing – so we mark each empty field and scroll the page to the first one
  // (and focus it) to show exactly what's missing.
  let valid = true;
  let firstInvalid = null;
  const nameEl  = document.getElementById('f-name');
  const phoneEl = document.getElementById('f-phone');
  if (!name) {
    nameEl.classList.add('error');
    if (!firstInvalid) firstInvalid = nameEl;
    valid = false;
  } else {
    nameEl.classList.remove('error');
  }
  if (!phone) {
    phoneEl.classList.add('error');
    if (!firstInvalid) firstInvalid = phoneEl;
    valid = false;
  } else {
    phoneEl.classList.remove('error');
  }
  // Treatment policies must be opened and confirmed before booking
  const policyCheck   = document.getElementById('chk-policy');
  const policyConsent = document.getElementById('policy-consent');
  if (!policyCheck || !policyCheck.checked) {
    if (policyConsent) {
      policyConsent.classList.add('error');
      if (!firstInvalid) firstInvalid = policyConsent;
    }
    valid = false;
  } else if (policyConsent) {
    policyConsent.classList.remove('error');
  }
  if (!valid) {
    if (firstInvalid) {
      firstInvalid.scrollIntoView({ behavior: 'smooth', block: 'center' });
      // Focus the field so the client lands right on the highlighted input,
      // without a second jump (we already smooth-scrolled to it).
      if (typeof firstInvalid.focus === 'function') firstInvalid.focus({ preventScroll: true });
    }
    return;
  }

  const btn = e.target.querySelector('.btn-confirm');

  // Clients may book more than one appointment per day — the slot step already
  // notes when they have another that day, and the dynamic slots prevent picking
  // an overlapping time, so no hard per-day guard is enforced here.

  btn.disabled    = true;
  btn.textContent = 'שולחת…';

  const services = [
    ...(state.baseIncluded ? [{ name: state.baseName, time: state.baseTime, price: state.basePrice }] : []),
    ...state.addons
  ];

  // Hands and feet are booked together but Moriya wants them landing as two
  // separate, independently cancellable/movable appointments back-to-back,
  // rather than one long combined one. Split only when both sides are actually
  // present — a hands-only or feet-only booking still becomes one appointment,
  // exactly as before.
  const handsServices = services.filter(a => !a.separate);
  const feetServices  = services.filter(a => a.separate);
  const sumTime  = list => list.reduce((s, a) => s + a.time,  0);
  const sumPrice = list => list.reduce((s, a) => s + a.price, 0);

  const legs = (handsServices.length && feetServices.length)
    ? [
        { time: state.selectedTime, duration: sumTime(handsServices),
          services: handsServices, totalPrice: sumPrice(handsServices) },
        { time: MoriyaSchedule.fromMin(MoriyaSchedule.toMin(state.selectedTime) + sumTime(handsServices)),
          duration: sumTime(feetServices), services: feetServices, totalPrice: sumPrice(feetServices) }
      ]
    : [
        { time: state.selectedTime, duration: state.totalTime, services, totalPrice: state.totalPrice }
      ];

  // A slot less than 48h away doesn't go straight to the calendar — it waits
  // for Moriya's approval (same threshold as the "התורים שלי" edit lock, see
  // canEdit below). She approves or rejects it from the admin dashboard
  // (js/admin.js adminApprove()/adminReject()), which is the only place that
  // still creates the calendar event for a slot this close. Both legs share
  // the same urgency verdict — the few minutes between them never crosses the
  // 48h line on its own.
  const requestedStart = new Date(`${state.selectedDate}T${state.selectedTime}`);
  // Moriya and the other admins book any time straight onto the calendar — the
  // server and database rules let an admin through, so the page does too.
  let isUrgent = !MoriyaAuth.isAdmin() &&
                 (requestedStart.getTime() - Date.now()) < 48 * 60 * 60 * 1000;

  // 1) Create the Google Calendar event(s) now (existing backend) — one call
  //    per leg, skipped entirely for an urgent request, whose event(s) are
  //    created only once approved.
  // The server only books for a logged-in client, so the session goes along.
  const bookingToken = isUrgent ? null : await getAccessToken().catch(() => null);
  const googleEventIds = [];
  let slotTaken     = false;
  let needsApproval = false; // the server judged it <48h away (its clock is the one that counts)
  let calendarFailed = false; // any other failure: no event, so nothing may be saved as booked
  for (const leg of legs) {
    let eventId = null;
    if (!isUrgent) {
      try {
        const res = await fetch(`${API_BASE}/api/book`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            date:        state.selectedDate,
            time:        leg.time,
            duration:    leg.duration,
            clientName:  name,
            clientPhone: phone,
            notes,
            services:    leg.services,
            totalPrice:  leg.totalPrice,
            userId:      MoriyaAuth.user.id,
            accessToken: bookingToken
          })
        });
        // Someone else took this time after her slots were loaded — the server
        // refused to double-book it. Stop here (see below).
        if (res.status === 409) { slotTaken = true; break; }
        if (res.ok) {
          const data = await res.json().catch(() => ({}));
          eventId = data.eventId || null;
          if (!eventId) { calendarFailed = true; break; }
        } else {
          const data = await res.json().catch(() => ({}));
          if (res.status === 403 && data.error === 'too_soon_needs_approval') needsApproval = true;
          else calendarFailed = true;
          break;
        }
      } catch (err) {
        console.warn('Calendar booking failed:', err.message);
        calendarFailed = true;
        break;
      }
    }
    googleEventIds.push(eventId);
  }

  // The server's 48h line wins when it and the browser disagree (a slot right
  // on the edge, or a phone whose clock is off): take back any leg already
  // placed and send the whole booking to Moriya for approval instead.
  if (needsApproval) {
    await Promise.all(googleEventIds.map(rollbackCalendarEvent));
    googleEventIds.length = 0;
    legs.forEach(() => googleEventIds.push(null));
    isUrgent = true;
  }

  // Any other failure means Moriya's calendar never got the appointment. Saving
  // it as booked anyway would leave the slot open to the next client (a double
  // booking) with no event and no email for Moriya — so stop and say so.
  if (calendarFailed) {
    await Promise.all(googleEventIds.map(rollbackCalendarEvent));
    btn.disabled    = false;
    btn.textContent = 'אשרי הזמנה ✓';
    showStep('error');
    return;
  }

  // Nothing is saved for a taken time: undo any leg already put on the
  // calendar (hands, when it was the feet leg that clashed), then send her back
  // to fresh slots with everything she chose and typed still in place.
  if (slotTaken) {
    await Promise.all(googleEventIds.map(rollbackCalendarEvent));
    btn.disabled    = false;
    btn.textContent = 'אשרי הזמנה ✓';
    await handleSlotTaken();
    return;
  }

  // 2) Save to Supabase (profile + one appointment row per leg). Booking is
  //    gated on a session, so this always runs and every appointment reaches
  //    Moriya's dashboard. All rows go in a single insert() call so they land
  //    together — Postgres runs a multi-row VALUES list as one statement, so
  //    either all rows are written or none are.
  let saveFailed = false;
  try {
    const uid = MoriyaAuth.user.id;
    // The name and phone she just submitted become her profile from now on,
    // and prefill the next booking. Only autofill rides on this, so a failure
    // here is logged and the booking carries on.
    const { error: profileErr } = await MoriyaAuth.sb.from('profiles')
      .update({ full_name: name, phone }).eq('id', uid);
    if (profileErr) console.warn('Profile update failed:', profileErr.message);
    else MoriyaAuth.profile = Object.assign({}, MoriyaAuth.profile, { full_name: name, phone });

    // First booking after approving the treatment policies: remember when she
    // approved, so she's never asked again. Its own write, so a database that
    // doesn't have the column yet can't take the name/phone update down with it.
    if (!hasSavedPolicyConsent() && !MoriyaAuth.profileUnknown) {
      const acceptedAt = policyAcceptedAt || new Date().toISOString();
      const { error: policyErr } = await MoriyaAuth.sb.from('profiles')
        .update({ policy_accepted_at: acceptedAt }).eq('id', uid);
      if (policyErr) console.warn('Policy consent save failed:', policyErr.message);
      else MoriyaAuth.profile = Object.assign({}, MoriyaAuth.profile, { policy_accepted_at: acceptedAt });
    }

    // supabase-js reports a rejected write in the returned `error` rather than
    // throwing, so the result must be read — awaiting it bare would let a failed
    // insert pass for a successful one.
    const rows = legs.map((leg, i) => ({
      user_id:         uid,
      client_name:     name,
      client_phone:    phone,
      date:            state.selectedDate,
      start_time:      leg.time,
      duration_min:    leg.duration,
      services:        leg.services,
      total_price:     leg.totalPrice,
      status:          isUrgent ? 'pending_urgent_approval' : 'booked',
      google_event_id: googleEventIds[i],
      notes:           notes || null
    }));
    const { error: apptErr } = await MoriyaAuth.sb.from('appointments').insert(rows);
    if (apptErr) throw new Error(apptErr.message);
    // The slot she just took is now busy — drop the cached read so anyone
    // (including her, booking a second appointment) sees it as taken.
    invalidateBusy(state.selectedDate);
  } catch (err) {
    console.warn('Supabase save failed:', err.message);
    saveFailed = true;
  }

  // The appointment(s) live nowhere anyone can manage them, so take the
  // calendar event(s) back down too — otherwise the slot stays blocked by a
  // booking that Moriya can't see and the client can't cancel — and say so
  // instead of showing a success screen for an appointment that does not exist.
  if (saveFailed) {
    await Promise.all(googleEventIds.map(rollbackCalendarEvent));
    btn.disabled    = false;
    btn.textContent = 'אשרי הזמנה ✓';
    showStep('error');
    return;
  }

  // Best-effort — must never block the success screen the client already earned.
  // Each leg gets its own notice, since each is its own pending appointment
  // that Moriya approves or rejects independently in the admin dashboard.
  if (isUrgent) {
    const notifyToken = await getAccessToken().catch(() => null);
    await Promise.all(legs.map(leg => fetch(`${API_BASE}/api/manage-booking`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action:      'notify-urgent',
        date:        state.selectedDate,
        time:        leg.time,
        duration:    leg.duration,
        clientName:  name,
        clientPhone: phone,
        notes,
        services:    leg.services,
        totalPrice:  leg.totalPrice,
        accessToken: notifyToken
      })
    }).catch(err => console.warn('Urgent approval notice failed:', err.message))));
  }

  showSuccess(name, phone, notes, isUrgent);
  // Returning clients without a review get an invitation on the success screen.
  window.MoriyaReviews?.offerAfterBooking();
});

// Hebrew weekday name for a 'YYYY-MM-DD' date, e.g. "שישי".
const HE_WEEKDAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
function heWeekday(dateStr) {
  return HE_WEEKDAYS[new Date(`${dateStr}T00:00:00`).getDay()];
}

// Format a 'YYYY-MM-DD' date as a friendly Hebrew string, e.g. "יום שישי, 27 ביוני 2026".
function formatHebrewDate(dateStr) {
  const monthNames = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני',
                      'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
  const dt = new Date(`${dateStr}T00:00:00`);
  return `יום ${HE_WEEKDAYS[dt.getDay()]}, ${dt.getDate()} ב${monthNames[dt.getMonth()]} ${dt.getFullYear()}`;
}

// Fill the confirmation card with appointment details and show the success step.
// `isPending` is true for an urgent (<48h) request awaiting Moriya's approval:
// there is no calendar event yet, so the "add to my calendar" link and the
// wording that implies a set appointment are both hidden/adjusted for it.
function renderSuccessCard({ heading, subtitle, treatments, duration, durationMinutes, price, isPending }) {
  const iconEl     = document.getElementById('success-icon');
  const headingEl  = document.querySelector('#step-success h3');
  const subtitleEl = document.getElementById('success-subtitle');
  if (iconEl)     iconEl.textContent     = isPending ? '⏳' : '🎉';
  if (headingEl)  headingEl.textContent  = heading;
  if (subtitleEl) subtitleEl.textContent = subtitle;
  // Only a new booking offers the review card (see the booking submit handler).
  const reviewCta = document.getElementById('success-review-cta');
  if (reviewCta) reviewCta.style.display = 'none';

  document.getElementById('sc-date').textContent     = formatHebrewDate(state.selectedDate);
  document.getElementById('sc-time').textContent     = state.selectedTime;
  document.getElementById('sc-duration').textContent = duration;
  document.getElementById('sc-price').textContent    = price;

  const treatEl = document.getElementById('sc-treatments');
  treatEl.innerHTML = treatments.map(t => `<span class="sc-treatment-item">${t}</span>`).join('');

  const gcalEl = document.getElementById('sc-gcal');
  if (gcalEl) {
    gcalEl.style.display = isPending ? 'none' : '';
    if (!isPending) gcalEl.href = buildGoogleCalendarUrl(treatments, durationMinutes, price);
  }

  const noteTextEl = document.getElementById('success-time-note-text');
  if (noteTextEl) {
    noteTextEl.textContent = isPending
      ? 'התור עדיין לא נכנס ליומן — תקבלי עדכון ברגע שמוריה תאשר או תדחה את הבקשה'
      : 'שימי לב כי ייתכן שינוי קל בשעת התור, ותישלח על כך התראה מראש';
  }

  showStep('success');
}

// Build a Google Calendar "add event" link so the client can save the appointment
// to her own phone calendar with one tap. Times are anchored to Israel time.
function buildGoogleCalendarUrl(treatments, durationMinutes, priceText) {
  const pad = n => String(n).padStart(2, '0');
  const [y, m, d]   = state.selectedDate.split('-').map(Number);
  const [hh, mm]    = state.selectedTime.split(':').map(Number);
  const start = new Date(y, m - 1, d, hh, mm);
  const end   = new Date(start.getTime() + durationMinutes * 60000);
  const fmt = dt => `${dt.getFullYear()}${pad(dt.getMonth() + 1)}${pad(dt.getDate())}`
                  + `T${pad(dt.getHours())}${pad(dt.getMinutes())}00`;

  // Same wording as Moriya's own event, so both calendars read alike – picked
  // decorations gathered under one "קישוט – " instead of repeating it per style.
  const list = joinServiceNames(treatments);
  const params = new URLSearchParams({
    action:   'TEMPLATE',
    text:     `תור אצל מוריה – ${list}`,
    dates:    `${fmt(start)}/${fmt(end)}`,
    details:  `הטיפול: ${list}\nמחיר: ${priceText}`,
    location: 'יעקב בר סימנטוב 18 יהוד',
    ctz:      'Asia/Jerusalem'
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

function showSuccess(name, phone, notes, isPending) {
  const treatments = [
    ...(state.baseIncluded ? [state.baseName] : []),
    ...state.addons.map(a => a.name)
  ];
  if (!treatments.length) treatments.push("מניקור לק ג'ל");

  const hasInPersonPrice = state.addons.some(a => a.priceLabel);
  renderSuccessCard({
    heading:    isPending ? 'הבקשה לתור שלך נשלחה לאישור מוריה' : 'התור נקבע בהצלחה!',
    subtitle:   isPending
      ? 'בבקשה לתור של פחות מ-48 שעות מראש, נדרש את אישור מוריה בשביל לקבוע את התור. תקבלי עדכון בהקדם 💗'
      : 'ההזמנה נרשמה ביומן של מוריה. אשמח לראות אותך! 💅',
    treatments,
    duration:       formatDuration(state.totalTime),
    durationMinutes: state.totalTime,
    price:      `${state.totalPrice} ₪${hasInPersonPrice ? ' + עיצוב אישי (ייקבע בתור)' : ''}`
              + (state.noShowFee ? ` + ${state.noShowFee} ₪ תור שלא התקיים` : ''),
    isPending
  });
}

// ─── Step navigation ──────────────────────────────────────────────────────────
function showStep(num) {
  if (typeof num === 'number' || num === 'feet') currentBookingStep = num;
  ['1','feet','2','3','success','error'].forEach(id => {
    const el = document.getElementById(`step-${id}`);
    if (el) el.style.display = 'none';
  });
  const target = document.getElementById(`step-${num}`);
  if (target) target.style.display = 'block';

  // Update step indicators. A completed step doubles as a shortcut back to it.
  // The feet gel-polish page is a second page of step 1, so the 1-2-3 bar stays
  // on step 1 while it is open.
  const barStep = num === 'feet' ? 1 : num;
  document.querySelectorAll('.step-item').forEach(item => {
    const n = parseInt(item.dataset.step);
    item.classList.remove('active', 'done');
    if (typeof barStep === 'number') {
      if (n === barStep) item.classList.add('active');
      if (n <  barStep)  item.classList.add('done');
    }
    const canGoBack = item.classList.contains('done');
    item.classList.toggle('clickable', canGoBack);
    if (canGoBack) {
      item.setAttribute('role', 'button');
      item.setAttribute('tabindex', '0');
      item.setAttribute('title', 'חזרה לשלב זה');
    } else {
      item.removeAttribute('role');
      item.removeAttribute('tabindex');
      item.removeAttribute('title');
    }
  });

  // The live summary follows steps 1–3 but hides on the success screen.
  const summary = document.getElementById('booking-summary');
  if (summary) {
    if (num === 'success') summary.style.display = 'none';
    else updateBookingSummary();
  }

  // Scroll to booking section smoothly
  const bookingEl = document.getElementById('booking');
  if (bookingEl) bookingEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// ─── Step bar – jump back to a step already completed ─────────────────────────
// Only completed steps are clickable; moving forward stays with the flow's own
// buttons, which validate the step and refresh what the next one needs.
function goBackToStep(num) {
  if (num >= currentBookingStep) return;
  showStep(num);
}

document.querySelectorAll('.step-item').forEach(item => {
  const n = parseInt(item.dataset.step);
  item.addEventListener('click', () => {
    if (item.classList.contains('done')) goBackToStep(n);
  });
  item.addEventListener('keydown', e => {
    if ((e.key === 'Enter' || e.key === ' ') && item.classList.contains('done')) {
      e.preventDefault();
      goBackToStep(n);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
//  MY APPOINTMENTS – view / reschedule / cancel (logged-in users)
// ═══════════════════════════════════════════════════════════════════════════════

function localTodayStr() {
  const n = new Date(), p = x => String(x).padStart(2, '0');
  return `${n.getFullYear()}-${p(n.getMonth() + 1)}-${p(n.getDate())}`;
}

async function openMyAppointments() {
  if (!window.MoriyaAuth || !MoriyaAuth.isLoggedIn()) return;
  const modal = document.getElementById('appts-modal');
  const list  = document.getElementById('appts-list');
  if (!modal || !list) return;

  modal.style.display = 'flex';
  list.innerHTML = '<div class="slots-loading"><div class="spinner"></div><span>טוען את התורים שלך…</span></div>';

  // All her appointments, past ones included: which upcoming appointment
  // carries a no-show fee depends on her whole history (js/no-show.js). Only
  // upcoming, uncancelled ones are listed.
  const { data, error } = await MoriyaAuth.sb
    .from('appointments')
    .select('*')
    .eq('user_id', MoriyaAuth.user.id)
    .order('date', { ascending: true })
    .order('start_time', { ascending: true });

  if (error) { list.innerHTML = '<p class="appts-empty">שגיאה בטעינת התורים 😔</p>'; return; }
  const all = data || [];
  myNoShowFees = window.MoriyaNoShow ? MoriyaNoShow.allocate(all).carriedBy : new Map();
  const today = localTodayStr();
  renderApptsList(all.filter(a => a.status !== 'cancelled' && a.status !== 'no_show' && a.date >= today));
  renderMyWaitlist();
}
window.openMyAppointments = openMyAppointments;

// Her own active waitlist registrations, appended below the appointments list
// (renderApptsList already replaced #appts-list's content, so this runs after).
async function renderMyWaitlist() {
  const list = document.getElementById('appts-list');
  if (!list) return;
  const { data, error } = await MoriyaAuth.sb
    .from('waitlist')
    .select('id, date')
    .eq('user_id', MoriyaAuth.user.id)
    .eq('status', 'waiting')
    .gte('date', localTodayStr())
    .order('date', { ascending: true });
  if (error || !data || !data.length) return;

  const rows = data.map(w => {
    const [Y, M, D] = w.date.split('-');
    return `
      <div class="appt-card waitlist-card">
        <div class="appt-info">
          <strong class="appt-when">🔔 ${D}/${M}/${Y}</strong>
          <span class="appt-svc">ברשימת המתנה — נודיע לך אם יתפנה תור</span>
        </div>
        <div class="appt-actions">
          <button class="appt-btn cancel" data-waitlist-id="${w.id}">ביטול הרשמה</button>
        </div>
      </div>`;
  }).join('');
  list.insertAdjacentHTML('beforeend', `<div class="waitlist-section">${rows}</div>`);

  list.querySelectorAll('[data-waitlist-id]').forEach(b =>
    b.addEventListener('click', () => cancelWaitlistEntry(b.dataset.waitlistId)));
}

async function cancelWaitlistEntry(id) {
  try {
    await MoriyaAuth.sb.from('waitlist').update({ status: 'cancelled' }).eq('id', id);
  } catch (e) { console.warn('waitlist cancel failed:', e.message); }
  openMyAppointments();
}

// carrier appointment id → the missed appointments whose fee it carries.
let myNoShowFees = new Map();

function renderApptsList(appts) {
  const list = document.getElementById('appts-list');

  // An urgent request Moriya never got to before its own slot time passed is
  // dropped here rather than shown — it never held the slot and never reached
  // the calendar, and the admin dashboard reads the same one as cancelled
  // (see effectiveStatus() in js/admin.js).
  const visible = appts.filter(a => {
    if (a.status !== 'pending_urgent_approval') return true;
    return new Date(`${a.date}T${a.start_time}`).getTime() > Date.now();
  });

  if (!visible.length) {
    list.innerHTML = '<p class="appts-empty">אין לך תורים קרובים 💅<br/>ניתן לקבוע תור חדש בכל עת</p>';
    return;
  }

  list.innerHTML = visible.map(a => {
    const [Y, M, D]  = a.date.split('-');
    const dateLabel  = `${D}/${M}/${Y}`;
    const timeLabel  = (a.start_time || '').slice(0, 5);
    const start      = new Date(`${a.date}T${a.start_time}`);
    const canEdit    = MoriyaAuth.isAdmin() ||
                       (start.getTime() - Date.now()) > 48 * 60 * 60 * 1000; // up to 2 days before (admins: always)
    const svc        = (a.services || []).map(s => s.name).join(', ') || "מניקור לק ג'ל";
    const noShowFee  = window.MoriyaNoShow ? MoriyaNoShow.sumFees(myNoShowFees.get(String(a.id))) : 0;
    // A pending/rejected urgent request has no calendar event, so it never
    // offers the normal edit/cancel actions — those only apply once Moriya
    // has decided (see js/admin.js adminApprove()/adminReject()).
    const actions    = a.status === 'pending_urgent_approval'
      ? `<span class="appt-locked">🕐 בקשה ממתינה לאישור מוריה</span>`
      : a.status === 'rejected'
      ? `<span class="appt-locked">הבקשה לא אושרה — ניתן לקבוע תור חדש</span>`
      : canEdit
      ? `<button class="appt-btn edit"   data-id="${a.id}">שינוי</button>
         <button class="appt-btn cancel" data-id="${a.id}">ביטול</button>`
      : `<span class="appt-locked">לא ניתן לשנות (פחות מ-48 שעות)</span>`;
    return `
      <div class="appt-card">
        <div class="appt-info">
          <strong class="appt-when">📅 ${dateLabel} · ⏰ ${timeLabel}</strong>
          <span class="appt-svc">${svc}</span>
          <span class="appt-meta">${a.total_price} ₪ · ${a.duration_min} דק'</span>
          ${noShowFee ? `<span class="appt-noshow">⚠️ +${noShowFee} ₪ על תור שלא התקיים · סה"כ לתשלום ${Number(a.total_price || 0) + noShowFee} ₪</span>` : ''}
        </div>
        <div class="appt-actions">${actions}</div>
      </div>`;
  }).join('');

  list.querySelectorAll('.appt-btn.cancel').forEach(b =>
    b.addEventListener('click', () => cancelAppointment(b.dataset.id, appts)));
  list.querySelectorAll('.appt-btn.edit').forEach(b =>
    b.addEventListener('click', () => startReschedule(b.dataset.id, appts)));
}

async function cancelAppointment(id, appts) {
  const ok = await confirmDialog({
    icon:        '🗓️',
    title:       'לבטל את התור?',
    message:     'התור יוסר מהיומן שלך. ניתן לקבוע תור חדש בכל עת 💗',
    confirmText: 'כן, בטלי את התור',
    cancelText:  'השאירי את התור',
    tone:        'danger',
  });
  if (!ok) return;
  const appt = (appts || []).find(a => String(a.id) === String(id));
  // The appointment row and the calendar event must end up agreeing. The row
  // goes first (it can be put back), then the event; if the event can't be
  // removed, the row is restored, so the slot never sits blocked by a booking
  // she sees as cancelled — or free on the calendar while she still has it.
  let failed = false;
  try {
    const { data: updated, error: dbErr } = await MoriyaAuth.sb.from('appointments')
      .update({ status: 'cancelled' }).eq('id', id).select('id');
    if (dbErr || !updated || !updated.length) throw new Error(dbErr ? dbErr.message : 'no row updated');

    if (appt && appt.google_event_id) {
      let calOk = false;
      try {
        const accessToken = await getAccessToken();
        const res = await fetch(`${API_BASE}/api/manage-booking`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'cancel', eventId: appt.google_event_id, accessToken })
        });
        calOk = res.ok;
      } catch (err) { console.warn('calendar cancel failed:', err.message); }
      if (!calOk) {
        const { error: revertErr } = await MoriyaAuth.sb.from('appointments')
          .update({ status: appt.status }).eq('id', id);
        if (revertErr) console.warn('cancel revert failed:', revertErr.message);
        throw new Error('calendar cancel failed');
      }
    }

    // The freed slot should show as available again on the next calendar view.
    if (appt) invalidateBusy(appt.date);
    // Someone may be waiting for this exact date — best-effort, never blocks.
    fetch(`${API_BASE}/api/waitlist-notify`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: appt && appt.date })
    }).catch(() => {});
  } catch (e) {
    console.warn('cancel failed:', e.message);
    failed = true;
  }
  if (failed) {
    await confirmDialog({
      icon: '😥', title: 'הביטול לא הצליח',
      message: 'התור עדיין קיים ולא בוטל. אפשר לנסות שוב עוד רגע, או לכתוב למוריה בוואטסאפ.',
      confirmText: 'הבנתי', cancelText: 'סגירה', tone: 'neutral',
    });
  }
  openMyAppointments();
}

// ─── Waitlist (Phase 1) — register interest in a fully-booked day ─────────
// No slot is reserved: this only tells Moriya someone wants a slot on this
// date, via an email once one opens (see netlify/functions/waitlist-notify.js
// and js/admin.js's manual "הודיעי ללקוחה" button).
async function joinWaitlist(dateStr) {
  if (!canBook()) return;
  const [y, m, d] = dateStr.split('-');
  const dateLabel = `${d}/${m}/${y}`;

  try {
    const { data: existing } = await MoriyaAuth.sb.from('waitlist')
      .select('id').eq('user_id', MoriyaAuth.user.id).eq('date', dateStr)
      .eq('status', 'waiting').maybeSingle();
    if (existing) {
      await confirmDialog({
        icon: '💌', title: 'כבר נרשמת!',
        message: 'כבר נרשמת לרשימת ההמתנה ליום הזה 🙌',
        confirmText: 'הבנתי', cancelText: 'סגירה',
      });
      return;
    }
  } catch (e) { console.warn('waitlist check failed:', e.message); return; }

  // Moriya reaches her by WhatsApp when a slot opens, so a number is a must.
  // A first-time client has none on file yet (it's saved on the first booking),
  // so ask for it right here and keep it on her profile for next time.
  const savedPhone = ((MoriyaAuth.profile && MoriyaAuth.profile.phone) || '').trim();
  let phone = savedPhone;
  const intro = `נודיע למוריה שאת מעוניינת בתור ביום ${heWeekday(dateStr)} ה-${dateLabel}. אם יתפנה תור באותו יום, היא תשלח לך הודעה בוואטסאפ.`;
  const ok = await confirmDialog({
    icon:        '🔔',
    title:       'להצטרף לרשימת ההמתנה?',
    ...(savedPhone ? { message: intro } : {
      html: `<p class="cdlg-msg">${intro}</p>
             <label class="wl-phone-label" for="wl-phone">מספר טלפון לוואטסאפ</label>
             <input type="tel" id="wl-phone" class="wl-phone-input" dir="ltr"
                    inputmode="tel" autocomplete="tel" placeholder="050-0000000" />
             <p class="wl-phone-error" id="wl-phone-error" hidden>נא להזין מספר טלפון תקין</p>`,
      beforeConfirm: el => {
        const input = el.querySelector('#wl-phone');
        const value = input.value.trim();
        const digits = value.replace(/\D/g, '').replace(/^972/, '0');
        const good = /^0\d{8,9}$/.test(digits);
        el.querySelector('#wl-phone-error').hidden = good;
        input.classList.toggle('error', !good);
        if (good) phone = value;
        else input.focus();
        return good;
      },
    }),
    confirmText: 'כן, הודיעו לי',
    cancelText:  'לא עכשיו',
    tone:        'default',
  });
  if (!ok) return;

  if (phone !== savedPhone) {
    const { error: profileErr } = await MoriyaAuth.sb.from('profiles')
      .update({ phone }).eq('id', MoriyaAuth.user.id);
    if (profileErr) console.warn('waitlist phone save failed:', profileErr.message);
    else MoriyaAuth.profile = Object.assign({}, MoriyaAuth.profile, { phone });
  }

  // The day was full for *this* treatment, so what she picked is what an
  // opening has to fit — Moriya's list and the email both measure against it.
  const services = [
    ...(state.baseIncluded ? [state.baseName] : []),
    ...state.addons.map(a => a.name)
  ].filter(Boolean);

  const { error } = await MoriyaAuth.sb.from('waitlist').insert({
    user_id:      MoriyaAuth.user.id,
    client_name:  MoriyaAuth.displayName(),
    client_phone: phone,
    date:         dateStr,
    status:       'waiting',
    duration_min: state.totalTime || null,
    services:     services.join(' · ') || null,
  });
  if (error) {
    // 23505 = unique_violation — she registered from another tab a moment ago.
    if (error.code === '23505') {
      await confirmDialog({
        icon: '💌', title: 'כבר נרשמת!',
        message: 'כבר נרשמת לרשימת ההמתנה ליום הזה 🙌',
        confirmText: 'הבנתי', cancelText: 'סגירה',
      });
    } else {
      console.warn('waitlist signup failed:', error.message);
      await confirmDialog({
        icon: '😥', title: 'ההרשמה לא הצליחה',
        message: 'לא הצלחנו לרשום אותך לרשימת ההמתנה. אפשר לנסות שוב עוד רגע, או לכתוב למוריה בוואטסאפ.',
        confirmText: 'הבנתי', cancelText: 'סגירה', tone: 'default',
      });
    }
    return;
  }

  await confirmDialog({
    icon:  '💌',
    title: 'נרשמת לרשימת ההמתנה!',
    html:  `נרשמת לרשימת ההמתנה ליום ${heWeekday(dateStr)} ה-${dateLabel} 💌<br/>
            אם יתפנה תור באותו יום, מוריה תשלח לך הודעה בוואטסאפ.<br/><br/>
            <span style="color:#999;font-size:13px">שימי לב: ההרשמה לא שומרת לך תור — זו רק התראה שתקבלי ראשונה 🙏</span>`,
    confirmText: 'הבנתי 💕',
    cancelText:  'סגירה',
    tone:        'default',
  });
}

function startReschedule(id, appts) {
  const appt = appts.find(a => String(a.id) === String(id));
  if (!appt) return;
  editingAppointment   = appt;
  rescheduleExtras     = [];
  // Lock the base treatment; surface the current add-ons as editable extras.
  const split          = splitReschedule(appt);
  rescheduleBase       = { services: split.base, time: split.time, price: split.price };
  reschedulePrefill    = split.prefill;
  state.totalTime      = appt.duration_min;
  // Pre-select the appointment's current date & time so the client can update
  // right away (e.g. only adding an extra, keeping the same slot). Its own slot
  // is freed up by carveOwnAppointment so it shows as available and selectable.
  state.selectedDate   = appt.date;
  state.selectedTime   = (appt.start_time || '').slice(0, 5) || null;
  const [aY, aM]       = appt.date.split('-').map(Number);
  calYear = aY; calMonth = aM - 1;

  const modal = document.getElementById('appts-modal');
  if (modal) modal.style.display = 'none';

  // Prepare the "add extras" panel (collapsed by default).
  const extrasWrap = document.getElementById('reschedule-extras');
  const rxPanel    = document.getElementById('rx-panel');
  const rxToggle   = document.getElementById('rx-toggle');
  if (extrasWrap) extrasWrap.style.display = 'block';
  if (rxPanel)    rxPanel.style.display    = 'none';
  if (rxToggle) { rxToggle.setAttribute('aria-expanded', 'false'); rxToggle.classList.remove('open'); }
  renderRescheduleExtras();

  // Switch the booking card into reschedule mode: hide the 1-2-3 step bar
  // (only the date/time changes) and surface the appointment being moved.
  document.querySelector('.booking-card')?.classList.add('reschedule-mode');
  const banner = document.getElementById('reschedule-banner');
  if (banner) {
    const svc = (appt.services || []).map(s => s.name).join(' · ') || "מניקור לק ג'ל";
    document.getElementById('rb-current-when').textContent =
      `${formatHebrewDate(appt.date)} · ${(appt.start_time || '').slice(0, 5)}`;
    document.getElementById('rb-current-svc').textContent = svc;
    banner.style.display = 'block';
  }
  const title = document.getElementById('step2-title');
  const hint  = document.getElementById('step2-hint');
  if (title) title.textContent = 'עדכון התור';
  if (hint)  hint.textContent  = '📅 אפשר לשנות מועד ו/או להוסיף תוספות, ואז לעדכן';

  const next = document.getElementById('go-step3');
  if (next) { next.textContent = 'עדכני תור ✓'; next.disabled = true; }
  const back = document.getElementById('back-step1');
  if (back) back.textContent = '→ חזרה לתורים שלי';

  showStep(2);
  renderCalendar();
  // Render the slots for the current date; renderSlots re-selects the current
  // time and enables the update button.
  if (state.selectedDate) loadTimeSlots(state.selectedDate);
}

// Leave reschedule mode and restore the normal booking UI.
function exitRescheduleMode() {
  editingAppointment = null;
  rescheduleExtras   = [];
  rescheduleBase     = { services: [], time: 0, price: 0 };
  reschedulePrefill  = {};
  document.querySelector('.booking-card')?.classList.remove('reschedule-mode');
  const banner = document.getElementById('reschedule-banner');
  if (banner) banner.style.display = 'none';
  const extrasWrap = document.getElementById('reschedule-extras');
  if (extrasWrap) extrasWrap.style.display = 'none';
  const rxPanel = document.getElementById('rx-panel');
  if (rxPanel) rxPanel.style.display = 'none';
  const title = document.getElementById('step2-title');
  const hint  = document.getElementById('step2-hint');
  if (title) title.textContent = 'בחרי תאריך ושעה';
  if (hint)  hint.textContent  = '📅 בחרי יום ושעה פנויים לתור';
  const back = document.getElementById('back-step1');
  if (back) back.textContent = '→ חזרה';
  const next = document.getElementById('go-step3');
  if (next) { next.textContent = 'המשיכי לפרטים ←'; next.disabled = true; }
}

// ─── Reschedule extras (add-ons on an existing appointment) ───────────────────
function extrasTotalTime()  { return rescheduleExtras.reduce((s, e) => s + e.time,  0); }
function extrasTotalPrice() { return rescheduleExtras.reduce((s, e) => s + e.price, 0); }

// Split an appointment's services into the locked base (the manicure and any
// service that doesn't map to an editable add-on) and a pre-fill map for the
// extras controls. Quantity add-ons are stored as "<name> (×N)".
function splitReschedule(appt) {
  const base = [];
  const prefill = {};
  const editable = rescheduleExtrasList();
  // Step 1B repeats step 1's wording ("שתי שכבות בייס", "הסרת לק ושיוף צורה"),
  // so a name alone can't tell a hand treatment from a foot one – `separate` is
  // what distinguishes them, and it has to match too.
  const sameKind = (x, svc) => !!x.separate === !!svc.separate;
  (appt.services || []).forEach(svc => {
    const q = /^(.+?)\s*\(×(\d+)\)\s*$/.exec(svc.name || '');
    if (q) {
      const cat = editable.find(x => x.type === 'quantity' && x.name === q[1].trim() && sameKind(x, svc));
      if (cat) { prefill[cat.id] = (prefill[cat.id] || 0) + (parseInt(q[2], 10) || 0); return; }
    } else {
      const cat = editable.find(x => x.type === 'checkbox' && x.name === svc.name && sameKind(x, svc));
      if (cat) { prefill[cat.id] = true; return; }
    }
    base.push(svc); // unmatched (e.g. the base manicure) → stays locked
  });
  const time  = base.reduce((s, x) => s + (x.time  || 0), 0);
  const price = base.reduce((s, x) => s + (x.price || 0), 0);
  return { base, time, price, prefill };
}

// Build the extras panel and wire its controls. The base treatment is shown
// read-only; only the RESCHEDULE_EXTRAS add-ons are selectable.
function renderRescheduleExtras() {
  const list = document.getElementById('rx-list');
  if (!list || !editingAppointment) return;

  const lockedSvc = document.getElementById('rx-locked-svc');
  if (lockedSvc) {
    const names = rescheduleBase.services.map(s => s.name);
    lockedSvc.textContent = names.length ? names.join(' · ') : "מניקור לק ג'ל";
  }

  list.innerHTML = rescheduleExtrasList().map(x => {
    if (x.type === 'checkbox') {
      const priceText = x.priceLabel ? x.priceLabel : `+${x.price} ₪`;
      return `
        <label class="rx-row" data-id="${x.id}">
          <input type="checkbox" class="rx-check" data-id="${x.id}" />
          <span class="rx-box"></span>
          <span class="rx-emoji">${x.emoji}</span>
          <span class="rx-detail"><span class="rx-name">${x.name}</span>${x.desc ? `<span class="rx-desc">${x.desc}</span>` : ''}</span>
          <span class="rx-nums"><span class="rx-time">+${x.time} דק'</span><span class="rx-price">${priceText}</span></span>
        </label>`;
    }
    return `
      <div class="rx-row" data-id="${x.id}">
        <span class="rx-emoji">${x.emoji}</span>
        <span class="rx-detail"><span class="rx-name">${x.name}</span>${x.desc ? `<span class="rx-desc">${x.desc}</span>` : ''}</span>
        <span class="rx-qty">
          <button type="button" class="rx-qty-btn minus" data-id="${x.id}">−</button>
          <input type="number" class="rx-qty-input" data-id="${x.id}" value="0" min="0" max="10" />
          <button type="button" class="rx-qty-btn plus" data-id="${x.id}">+</button>
        </span>
      </div>`;
  }).join('');

  // Pre-fill the controls with the add-ons already on the appointment so the
  // client sees them here and can adjust or remove them.
  Object.entries(reschedulePrefill).forEach(([id, val]) => {
    const cb = list.querySelector(`.rx-check[data-id="${id}"]`);
    if (cb) { cb.checked = true; return; }
    const inp = list.querySelector(`.rx-qty-input[data-id="${id}"]`);
    if (inp) inp.value = Math.max(0, Math.min(parseInt(inp.max) || 10, val));
  });

  list.querySelectorAll('.rx-check').forEach(cb =>
    cb.addEventListener('change', recalcRescheduleExtras));
  list.querySelectorAll('.rx-qty-input').forEach(inp =>
    inp.addEventListener('input', () => {
      let v = parseInt(inp.value) || 0;
      const max = parseInt(inp.max) || 10;
      if (v < 0) v = 0;
      if (v > max) v = max;
      inp.value = v;
      recalcRescheduleExtras();
    }));
  list.querySelectorAll('.rx-qty-btn').forEach(btn =>
    btn.addEventListener('click', () => {
      const inp = list.querySelector(`.rx-qty-input[data-id="${btn.dataset.id}"]`);
      if (!inp) return;
      let v = parseInt(inp.value) || 0;
      const max = parseInt(inp.max) || 10;
      if (btn.classList.contains('plus')  && v < max) v++;
      if (btn.classList.contains('minus') && v > 0)   v--;
      inp.value = v;
      recalcRescheduleExtras();
    }));

  recalcRescheduleExtras();
}

// Recompute the chosen extras, refresh the mini-summary, and – when the total
// duration changed – reload the time slots so availability reflects the longer
// appointment (a previously-picked time may no longer fit).
function recalcRescheduleExtras() {
  const list = document.getElementById('rx-list');
  if (!list || !editingAppointment) return;

  // The feet add-ons only apply on top of the polish itself – same rule as step
  // 1B, and shown the same way: still listed, but not selectable without it.
  const feetGelOn = !!list.querySelector('.rx-check[data-id="feetgel"]')?.checked;
  rescheduleExtrasList().forEach(x => {
    if (!x.requiresGel) return;
    const cb = list.querySelector(`.rx-check[data-id="${x.id}"]`);
    if (!cb) return;
    if (!feetGelOn && cb.checked) cb.checked = false;
    cb.disabled = !feetGelOn;
    cb.closest('.rx-row')?.classList.toggle('locked', !feetGelOn);
  });

  const extras = [];
  rescheduleExtrasList().forEach(x => {
    if (x.type === 'checkbox') {
      const cb  = list.querySelector(`.rx-check[data-id="${x.id}"]`);
      const row = cb && cb.closest('.rx-row');
      if (cb && cb.checked) {
        const e = { name: x.name, time: x.time, price: x.price };
        if (x.priceLabel) e.priceLabel = x.priceLabel;
        if (x.separate)   e.separate   = true;
        extras.push(e);
        row && row.classList.add('checked');
      } else if (row) {
        row.classList.remove('checked');
      }
    } else {
      const inp = list.querySelector(`.rx-qty-input[data-id="${x.id}"]`);
      const row = inp && inp.closest('.rx-row');
      const qty = Math.max(0, parseInt(inp && inp.value) || 0);
      if (qty > 0) {
        extras.push({ name: `${x.name} (×${qty})`, time: qty * x.time, price: qty * x.price });
        row && row.classList.add('checked');
      } else if (row) {
        row.classList.remove('checked');
      }
    }
  });
  rescheduleExtras = extras;

  // Keep state.totalTime in sync so renderCalendar/loadTimeSlots size the slots
  // for the (possibly longer or shorter) appointment.
  const prevTime = state.totalTime;
  const newTime  = rescheduleBase.time + extrasTotalTime();
  state.totalTime = newTime;

  const sum = document.getElementById('rx-summary');
  if (sum) {
    const newPrice = rescheduleBase.price + extrasTotalPrice();
    const hasInPersonPrice = extras.some(e => e.priceLabel);
    sum.style.display = 'flex';
    sum.innerHTML = `
      <span class="rx-sum-label">סה״כ מעודכן</span>
      <span class="rx-sum-vals"><strong>${formatDuration(newTime)}</strong> · <strong>${newPrice} ₪${hasInPersonPrice ? ' + עיצוב אישי' : ''}</strong></span>`;
  }

  updateBookingSummary();

  // The appointment length changed → refresh availability. loadTimeSlots →
  // renderSlots keeps the current time selected if it still fits (so the update
  // button stays enabled) and only clears it when the slot no longer works.
  if (newTime !== prevTime) {
    renderCalendar();
    if (state.selectedDate) loadTimeSlots(state.selectedDate);
  }
}

// Expand / collapse the extras panel.
document.getElementById('rx-toggle')?.addEventListener('click', () => {
  const panel = document.getElementById('rx-panel');
  const btn   = document.getElementById('rx-toggle');
  if (!panel || !btn) return;
  const open = panel.style.display !== 'none';
  panel.style.display = open ? 'none' : 'block';
  btn.setAttribute('aria-expanded', String(!open));
  btn.classList.toggle('open', !open);
});

async function updateAppointment() {
  if (!editingAppointment) return;
  const btn = document.getElementById('go-step3');
  if (btn) { btn.disabled = true; btn.textContent = 'מעדכנת…'; }

  // The base treatment is locked; the editable extras are re-attached on top, so
  // additions and removals both flow through to the calendar and Supabase.
  const mergedServices = [...rescheduleBase.services, ...rescheduleExtras];
  const newDuration    = rescheduleBase.time  + extrasTotalTime();
  const newPrice       = rescheduleBase.price + extrasTotalPrice();

  // When the client added more than 15 minutes to the appointment, the update
  // needs Moriya's approval: it still syncs to the calendar, but the same event
  // is marked "⚠️ ממתין לאישור" in place, an approval email is sent to Moriya,
  // and the appointment is flagged pending_approval in Supabase.
  const prevDuration   = editingAppointment.duration_min || 0;
  const addedMinutes   = newDuration - prevDuration;
  // An earlier addition still awaiting Moriya stays awaiting her: a second,
  // small edit must not quietly turn it into a confirmed booking. Only a new
  // addition over 15 minutes sends her another email.
  const stillPending   = editingAppointment.status === 'pending_approval';
  // An admin's own change needs nobody's approval.
  const isAdminEdit    = MoriyaAuth.isAdmin();
  const needsApproval  = !isAdminEdit && (addedMinutes > 15 || stillPending);

  // A new time inside 48h is Moriya's to arrange (the server and database
  // refuse it too); say so before anything is touched.
  const newStartMs = new Date(`${state.selectedDate}T${state.selectedTime}`).getTime();
  if (!isAdminEdit && newStartMs - Date.now() < 48 * 60 * 60 * 1000) {
    if (btn) { btn.disabled = false; btn.textContent = 'עדכני תור ✓'; }
    await confirmDialog({
      icon: '🕐', title: 'המועד קרוב מדי',
      message: 'אפשר להעביר תור רק למועד שבעוד יותר מ-48 שעות. למועד קרוב יותר כתבי למוריה בוואטסאפ 💗',
      confirmText: 'הבנתי', cancelText: 'סגירה', tone: 'default',
    });
    return;
  }

  // Same rule as cancelling: the calendar and the appointment row must agree,
  // and she only sees "updated" when both really were.
  const showUpdateFailed = async () => {
    if (btn) { btn.disabled = false; btn.textContent = 'עדכני תור ✓'; }
    await confirmDialog({
      icon: '😥', title: 'העדכון לא נשמר',
      message: 'התור נשאר במועד הקודם שלו. אפשר לנסות שוב עוד רגע, או לכתוב למוריה בוואטסאפ.',
      confirmText: 'הבנתי', cancelText: 'סגירה', tone: 'neutral',
    });
  };
  const calendarUpdate = async (fields) => {
    const accessToken = await getAccessToken();
    return fetch(`${API_BASE}/api/manage-booking`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action:      'update',
        eventId:     editingAppointment.google_event_id,
        clientName:  editingAppointment.client_name,
        clientPhone: editingAppointment.client_phone,
        notes:       editingAppointment.notes || '',
        accessToken,
        ...fields
      })
    });
  };

  // 1) Move the matching event on Google Calendar (and add the approval flag).
  if (editingAppointment.google_event_id) {
    let res = null;
    try {
      res = await calendarUpdate({
        date:     state.selectedDate,
        time:     state.selectedTime,
        duration: newDuration,
        // Always resend the treatment list so the event title/description stay
        // in sync whether the client added or removed an extra.
        services:    mergedServices,
        totalPrice:  newPrice,
        // Approval request (only when the addition exceeds 15 minutes).
        pendingApproval: needsApproval,
        addedMinutes,
        notifyApproval: needsApproval && addedMinutes > 15
      });
    } catch (e) { console.warn('calendar update failed:', e.message); }
    // The new time was taken after her slots were loaded. Nothing moved on
    // the calendar, so leave the database alone too and let her pick again.
    if (res && res.status === 409) {
      if (btn) { btn.textContent = 'עדכני תור ✓'; }
      await handleSlotTaken();
      return;
    }
    if (!res || !res.ok) { await showUpdateFailed(); return; }
  }

  // 2) Persist the new time, treatment list, duration and price in Supabase,
  //    flagging the appointment as pending approval when required.
  const { data: updated, error: dbErr } = await MoriyaAuth.sb.from('appointments').update({
    date:         state.selectedDate,
    start_time:   state.selectedTime,
    duration_min: newDuration,
    total_price:  newPrice,
    services:     mergedServices,
    status:       needsApproval ? 'pending_approval' : 'booked'
  }).eq('id', editingAppointment.id).select('id');
  if (dbErr || !updated || !updated.length) {
    console.warn('update failed:', dbErr ? dbErr.message : 'no row updated');
    // The calendar already moved — put it back where the row still says it is.
    if (editingAppointment.google_event_id) {
      try {
        await calendarUpdate({
          date:       editingAppointment.date,
          time:       String(editingAppointment.start_time).slice(0, 5),
          duration:   editingAppointment.duration_min,
          services:   editingAppointment.services,
          totalPrice: editingAppointment.total_price,
          // Back to exactly how it was — still marked if it was awaiting
          // approval, and no email about a change that never happened.
          pendingApproval: editingAppointment.status === 'pending_approval',
          notifyApproval:  false
        });
      } catch (e) { console.warn('calendar revert failed:', e.message); }
    }
    await showUpdateFailed();
    return;
  }
  // Both the old date (now freed) and the new one (now taken) need a fresh read.
  invalidateBusy(editingAppointment.date);
  invalidateBusy(state.selectedDate);
  // The old date may have opened a slot someone's waiting for — best-effort.
  fetch(`${API_BASE}/api/waitlist-notify`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date: editingAppointment.date })
  }).catch(() => {});

  const svc = mergedServices.map(s => s.name);
  const treatments = svc.length ? svc : ["מניקור לק ג'ל"];
  renderSuccessCard({
    heading:  needsApproval ? 'העדכון נשלח לאישור מוריה' : 'התור עודכן בהצלחה!',
    subtitle: needsApproval
      ? 'מכיוון שהוספת מעל רבע שעה לתור, העדכון ממתין לאישור של מוריה. נעדכן אותך ברגע שיאושר 💗'
      : 'המועד עודכן ונשמר ביומן של מוריה. נתראה! 💅',
    treatments,
    duration:        formatDuration(newDuration),
    durationMinutes: newDuration,
    price:      `${newPrice} ₪`
  });

  exitRescheduleMode();
}

// Modal close handlers
document.getElementById('appts-close')?.addEventListener('click', () => {
  document.getElementById('appts-modal').style.display = 'none';
});
document.getElementById('appts-modal')?.addEventListener('click', (e) => {
  if (e.target.id === 'appts-modal') e.target.style.display = 'none';
});

// ═══════════════════════════════════════════════════════════════════════════════
//  TREATMENT POLICIES – open, read, confirm
// ═══════════════════════════════════════════════════════════════════════════════
// A client approves the policies once. The moment she ticks the box is kept
// here and saved on her profile (policy_accepted_at) with the booking; every
// later booking form opens with the box already ticked.
let policyAcceptedAt = null;

function hasSavedPolicyConsent() {
  return !!(MoriyaAuth.profile && MoriyaAuth.profile.policy_accepted_at);
}

function applySavedPolicyConsent() {
  if (!hasSavedPolicyConsent()) return;
  const chk = document.getElementById('chk-policy');
  if (chk) { chk.disabled = false; chk.checked = true; }
  document.getElementById('policy-consent')?.classList.remove('error');
  // Already approved: nothing to explain, so the line under the box goes away.
  const hint = document.getElementById('policy-hint');
  if (hint) hint.hidden = true;
}

function openPolicyModal() {
  const modal = document.getElementById('policy-modal');
  if (modal) modal.style.display = 'flex';
  // The client has now seen the policies → allow ticking the consent checkbox.
  const chk = document.getElementById('chk-policy');
  if (chk) chk.disabled = false;
  const hint = document.getElementById('policy-hint');
  if (hint) hint.textContent = 'סמני את התיבה כדי לאשר את הנהלים';
}
function closePolicyModal() {
  const modal = document.getElementById('policy-modal');
  if (modal) modal.style.display = 'none';
}

document.getElementById('open-policy')?.addEventListener('click', openPolicyModal);
document.getElementById('policy-close')?.addEventListener('click', closePolicyModal);
document.getElementById('policy-modal')?.addEventListener('click', (e) => {
  if (e.target.id === 'policy-modal') closePolicyModal();
});
// "I have read and agree" inside the modal ticks the box and closes it.
document.getElementById('policy-agree')?.addEventListener('click', () => {
  const chk = document.getElementById('chk-policy');
  if (chk) { chk.disabled = false; chk.checked = true; }
  if (!policyAcceptedAt) policyAcceptedAt = new Date().toISOString();
  document.getElementById('policy-consent')?.classList.remove('error');
  const hint = document.getElementById('policy-hint');
  if (hint) hint.textContent = 'אישרת את נהלי הטיפול ✓';
  closePolicyModal();
});
// ═══════════════════════════════════════════════════════════════════════════════
//  PRIVACY POLICY – opened from the footer link and the first-login consent window
// ═══════════════════════════════════════════════════════════════════════════════
function openPrivacyModal() {
  const modal = document.getElementById('privacy-modal');
  if (modal) modal.style.display = 'flex';
}
function closePrivacyModal() {
  const modal = document.getElementById('privacy-modal');
  if (modal) modal.style.display = 'none';
}
document.querySelectorAll('[data-open-privacy]').forEach(btn =>
  btn.addEventListener('click', openPrivacyModal));
document.getElementById('privacy-close')?.addEventListener('click', closePrivacyModal);
document.getElementById('privacy-modal')?.addEventListener('click', (e) => {
  if (e.target.id === 'privacy-modal') closePrivacyModal();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closePrivacyModal();
});

// Clear the error highlight as soon as the box is ticked.
document.getElementById('chk-policy')?.addEventListener('change', (e) => {
  const consent = document.getElementById('policy-consent');
  const hint    = document.getElementById('policy-hint');
  if (e.target.checked) {
    if (!policyAcceptedAt) policyAcceptedAt = new Date().toISOString();
    consent?.classList.remove('error');
    if (hint) hint.textContent = 'אישרת את נהלי הטיפול ✓';
  } else if (hint) {
    hint.hidden = false;   // hidden when the approval came from her profile
    hint.textContent = 'סמני את התיבה כדי לאשר את הנהלים';
  }
});
