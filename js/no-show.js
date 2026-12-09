/* ═══════════════════════════════════════════
   MORIYA NAILS – No-show fees
   Shared by the booking page (js/app.js) and the dashboard (js/admin.js), so
   the client and Moriya always see the same debt on the same appointment.
═══════════════════════════════════════════ */

// Moriya marks a past appointment 'no_show' when the client neither came nor
// cancelled in time (stamping no_show_at). By the studio's policy the client
// owes the full price of that appointment, paid at her next visit.
//
// Nothing records which appointment a fee is paid at: it is worked out from the
// client's own appointments, every time, by one rule —
//   a fee rides on the client's earliest appointment that starts after the
//   no-show was marked and still stands (booked / done / awaiting approval).
// That one rule covers every case without a write at booking time:
//   • she books again → the new appointment carries the fee;
//   • she had already booked ahead → that appointment carries it;
//   • she cancels the carrier, or is a no-show again → the fee moves on to the
//     next one, or waits for her next booking;
//   • the carrier's time passes → it happened, and the fee counts as paid.
// "After the no-show was marked" keeps an appointment that already took place
// before Moriya marked it from silently swallowing the fee.
(function initNoShow() {
  const startMs = a => new Date(`${a.date}T${(a.start_time || '00:00').slice(0, 5)}:00`).getTime();
  const endMs   = a => startMs(a) + (Number(a.duration_min) || 0) * 60 * 1000;

  // Still a real appointment that can carry a fee. An urgent request whose
  // slot passed without a decision never happened, same as a cancelled one.
  function canCarry(a, now) {
    if (['booked', 'done', 'pending_approval'].includes(a.status)) return true;
    return a.status === 'pending_urgent_approval' && startMs(a) > now;
  }

  const fee = a => Number(a.total_price) || 0;

  // Who an appointment belongs to. The dashboard sees every client, so an
  // appointment Moriya entered without an account is matched by phone; the
  // booking page only ever reads the signed-in client's own rows.
  function clientKey(a) {
    if (a.user_id) return 'u:' + a.user_id;
    const d = String(a.client_phone || '').replace(/\D/g, '').replace(/^972/, '0');
    return d ? 'p:' + d : null;
  }

  // appts: any list of appointments (one client's or everyone's).
  // Returns:
  //   carriedBy: Map(carrier id → [no-show appointments whose fee it carries])
  //   carrierOf: Map(no-show id → carrier appointment)
  //   unassigned: no-shows with no carrier yet — owed on the client's next booking
  function allocate(appts, now = Date.now()) {
    const carriedBy = new Map();
    const carrierOf = new Map();
    const unassigned = [];

    const byClient = new Map();
    (appts || []).forEach(a => {
      const k = clientKey(a);
      if (!k) return;
      if (!byClient.has(k)) byClient.set(k, []);
      byClient.get(k).push(a);
    });

    byClient.forEach(list => {
      const sorted = list.slice().sort((x, y) => startMs(x) - startMs(y));
      sorted.filter(a => a.status === 'no_show' && fee(a) > 0).forEach(ns => {
        const marked = ns.no_show_at ? new Date(ns.no_show_at).getTime() : 0;
        const after  = Math.max(endMs(ns), marked || 0);
        const carrier = sorted.find(a => a !== ns && canCarry(a, now) && startMs(a) > after);
        if (!carrier) { unassigned.push(ns); return; }
        carrierOf.set(String(ns.id), carrier);
        const k = String(carrier.id);
        if (!carriedBy.has(k)) carriedBy.set(k, []);
        carriedBy.get(k).push(ns);
      });
    });

    return { carriedBy, carrierOf, unassigned };
  }

  const isPast  = (a, now = Date.now()) => endMs(a) < now;
  const sumFees = list => (list || []).reduce((s, a) => s + fee(a), 0);

  window.MoriyaNoShow = { allocate, sumFees, fee, isPast };
})();
