/**
 * Netlify Function – POST /api/manage-booking
 * Keeps the Google Calendar in sync when a client cancels or reschedules.
 *
 * Body: { action: 'cancel' | 'update', eventId, accessToken?,
 *         date?, time?, duration? }
 *   • cancel → deletes the calendar event.
 *   • update → moves the event to a new date/time (and optional duration).
 *
 * Ownership: when the Supabase service-role key is configured we verify the
 * caller actually owns the appointment carrying this eventId before touching
 * the calendar. If it isn't configured yet, we fall back to trusting the
 * opaque eventId (which a client can only learn for their own appointments
 * through row-level security).
 */
const { google } = require('googleapis');
const { serviceTitle, serviceDetailLines, escHtml } = require('../../shared/calendar-text');
const { getUserFromToken, isAdminUser } = require('../../shared/admin-auth');
const { toLocal, findConflict, israelToEpochMs } = require('../../shared/busy-range');

const CALENDAR_ID = process.env.CALENDAR_ID || '4rsiafj15ii8ae2p0m5i9e9be4@group.calendar.google.com';
const TZ          = 'Asia/Jerusalem';

// Rebuild the event summary/description from appointment details – kept in sync
// with /api/book so a rescheduled appointment reads identically on the calendar.
// When the update needs Moriya's approval (client added > 15 min), the same event
// is marked in place: a "⚠️ ממתין לאישור" prefix on the title plus a note at the
// top of the description. Moriya approves by removing that prefix from the title.
function buildEventFields({ clientName, clientPhone, services, duration, totalPrice, notes, pendingApproval, addedMinutes }) {
  const lines = [];
  if (pendingApproval) {
    lines.push(Number(addedMinutes) > 15
      ? `⚠️ ממתין לאישורך — הלקוחה הוסיפה ${addedMinutes} דקות לתור (מעל רבע שעה).`
      : '⚠️ ממתין לאישורך — שינוי קודם של הלקוחה בתור הזה עדיין לא אושר.');
    lines.push('לאישור: הסירי את הסימון "⚠️ ממתין לאישור" מכותרת האירוע.');
    lines.push('');
  }
  lines.push(`👩 לקוחה: ${clientName}`);
  lines.push(`📞 טלפון: ${clientPhone}`);
  lines.push(`💅 טיפולים: ${serviceDetailLines(services).join('\n')}`);
  lines.push(`⏱ זמן: ${duration} דקות`);
  lines.push(`💰 מחיר: ${totalPrice} ₪`);
  if (notes) lines.push(`📝 הערות: ${notes}`);
  const summary = `${pendingApproval ? '⚠️ ממתין לאישור – ' : ''}💅 תור: ${clientName} – ${serviceTitle(services)}`;
  return { summary, description: lines.join('\n') };
}

function getAuth() {
  const credentials = JSON.parse(process.env.GOOGLE_CREDENTIALS);
  return new google.auth.GoogleAuth({
    credentials,
    scopes: ['https://www.googleapis.com/auth/calendar']
  });
}

// Dedicated approval notification. When a client's update adds more than 15
// minutes, Moriya gets an email (via Resend) so she can approve it — a reliable
// channel alongside the in-place "⚠️ ממתין לאישור" marker on the calendar event.
// Best-effort: any failure is swallowed so the calendar sync and client response
// never break. No-op when RESEND_API_KEY isn't configured (e.g. local dev).
async function sendApprovalEmail({ clientName, clientPhone, services, date, time, duration, addedMinutes, totalPrice, notes }) {
  const apiKey = process.env.RESEND_API_KEY;
  const to     = process.env.APPROVAL_EMAIL_TO || 'moriya681@gmail.com';
  const from   = process.env.APPROVAL_EMAIL_FROM || 'Moriya Nails <onboarding@resend.dev>';
  if (!apiKey) return; // not configured — skip silently

  const serviceNames = serviceTitle(services);
  const calLink = 'https://calendar.google.com/calendar/u/0/r';
  const html = `
    <div dir="rtl" style="font-family:Arial,Helvetica,sans-serif;max-width:520px;margin:0 auto;
                          background:#fff;border:1px solid #f3d7e3;border-radius:14px;overflow:hidden">
      <div style="background:#e78aa8;color:#fff;padding:18px 22px;font-size:18px;font-weight:bold">
        ⚠️ עדכון תור ממתין לאישורך
      </div>
      <div style="padding:22px;color:#333;font-size:15px;line-height:1.7">
        <p>היי מוריה,<br>לקוחה עדכנה תור והוסיפה <b>${escHtml(addedMinutes)} דקות</b> (מעל רבע שעה), ולכן העדכון ממתין לאישורך.</p>
        <table style="width:100%;border-collapse:collapse;margin:14px 0">
          <tr><td style="padding:6px 0;color:#999">לקוחה</td><td style="padding:6px 0"><b>${escHtml(clientName || '—')}</b></td></tr>
          <tr><td style="padding:6px 0;color:#999">טלפון</td><td style="padding:6px 0">${escHtml(clientPhone || '—')}</td></tr>
          <tr><td style="padding:6px 0;color:#999">תאריך ושעה</td><td style="padding:6px 0">${escHtml(date)} · ${escHtml(time)}</td></tr>
          <tr><td style="padding:6px 0;color:#999">טיפולים</td><td style="padding:6px 0">${escHtml(serviceNames || '—')}</td></tr>
          <tr><td style="padding:6px 0;color:#999">משך חדש</td><td style="padding:6px 0">${escHtml(duration)} דקות</td></tr>
          <tr><td style="padding:6px 0;color:#999">מחיר</td><td style="padding:6px 0">${escHtml(totalPrice)} ₪</td></tr>
          ${notes ? `<tr><td style="padding:6px 0;color:#999">הערות</td><td style="padding:6px 0">${escHtml(notes)}</td></tr>` : ''}
        </table>
        <p style="margin:18px 0 6px">לאישור: פתחי את היומן והסירי את הסימון <b>"⚠️ ממתין לאישור"</b> מכותרת האירוע.</p>
        <a href="${calLink}" style="display:inline-block;margin-top:10px;background:#e78aa8;color:#fff;
                  text-decoration:none;padding:11px 22px;border-radius:9px;font-weight:bold">פתחי את היומן</a>
      </div>
    </div>`;

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from,
        to: [to],
        subject: `⚠️ עדכון תור ממתין לאישור — ${clientName || 'לקוחה'} (${date})`,
        html
      })
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      console.warn('approval email failed:', res.status, detail);
    }
  } catch (err) {
    console.warn('approval email error:', err.message);
  }
}

// Notifies Moriya that a client requested an appointment less than 48h away,
// which per /api/book's server-side gate cannot go straight to the calendar.
// Same Resend pattern as sendApprovalEmail() above. The link opens the admin
// dashboard's own login gate rather than an unauthenticated token — this app
// has no magic-link infrastructure, and every other admin action already
// requires that same Google-login session.
async function sendUrgentApprovalEmail({ clientName, clientPhone, services, date, time, duration, totalPrice, notes }) {
  const apiKey = process.env.RESEND_API_KEY;
  const to     = process.env.APPROVAL_EMAIL_TO || 'moriya681@gmail.com';
  const from   = process.env.APPROVAL_EMAIL_FROM || 'Moriya Nails <onboarding@resend.dev>';
  if (!apiKey) return;

  // Netlify injects URL (this deploy's own live site URL) into every function
  // automatically — no env var to configure. SITE_URL remains as a manual
  // override for the rare case that isn't right (e.g. a custom domain Netlify
  // doesn't reflect there), and the literal is a last-resort fallback only.
  const siteUrl = process.env.URL || process.env.SITE_URL || 'https://moriya-nails.netlify.app';
  const adminLink = `${siteUrl}/admin.html?pending=1`;
  const serviceNames = serviceTitle(services);
  const html = `
    <div dir="rtl" style="font-family:Arial,Helvetica,sans-serif;max-width:520px;margin:0 auto;
                          background:#fff;border:1px solid #f3d7e3;border-radius:14px;overflow:hidden">
      <div style="background:#e78aa8;color:#fff;padding:18px 22px;font-size:18px;font-weight:bold">
        🚨 בקשת תור דחופה ממתינה לאישורך
      </div>
      <div style="padding:22px;color:#333;font-size:15px;line-height:1.7">
        <p>היי מוריה,<br>לקוחה ביקשה תור בפחות מ-48 שעות מראש, ולכן הוא לא נכנס אוטומטית ליומן וממתין לאישורך.</p>
        <table style="width:100%;border-collapse:collapse;margin:14px 0">
          <tr><td style="padding:6px 0;color:#999">לקוחה</td><td style="padding:6px 0"><b>${escHtml(clientName || '—')}</b></td></tr>
          <tr><td style="padding:6px 0;color:#999">טלפון</td><td style="padding:6px 0">${escHtml(clientPhone || '—')}</td></tr>
          <tr><td style="padding:6px 0;color:#999">תאריך ושעה</td><td style="padding:6px 0">${escHtml(date)} · ${escHtml(time)}</td></tr>
          <tr><td style="padding:6px 0;color:#999">טיפולים</td><td style="padding:6px 0">${escHtml(serviceNames || '—')}</td></tr>
          <tr><td style="padding:6px 0;color:#999">משך</td><td style="padding:6px 0">${escHtml(duration)} דקות</td></tr>
          <tr><td style="padding:6px 0;color:#999">מחיר</td><td style="padding:6px 0">${escHtml(totalPrice)} ₪</td></tr>
          ${notes ? `<tr><td style="padding:6px 0;color:#999">הערות</td><td style="padding:6px 0">${escHtml(notes)}</td></tr>` : ''}
        </table>
        <p style="margin:18px 0 6px">אשרי או דחי את הבקשה מלוח הבקרה:</p>
        <a href="${adminLink}" style="display:inline-block;margin-top:10px;background:#e78aa8;color:#fff;
                  text-decoration:none;padding:11px 22px;border-radius:9px;font-weight:bold">לבקשות הממתינות</a>
      </div>
    </div>`;

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from,
        to: [to],
        subject: `🚨 בקשת תור דחופה ממתינה לאישור — ${clientName || 'לקוחה'} (${date})`,
        html
      })
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      console.warn('urgent approval email failed:', res.status, detail);
    }
  } catch (err) {
    console.warn('urgent approval email error:', err.message);
  }
}

const SB_URL  = process.env.SUPABASE_URL || '';
const SB_KEY  = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const sbReady = Boolean(SB_URL && SB_KEY);
const SB_ENV  = { url: SB_URL, key: SB_KEY };

// Is there any appointment row at all behind this calendar event? Used by the
// rollback path, which must never delete an event that did make it to the
// database. A lookup failure counts as "yes" so an unverifiable event is left
// alone rather than deleted on a guess.
async function eventHasAppointment(eventId) {
  try {
    const res = await fetch(
      `${SB_URL}/rest/v1/appointments?google_event_id=eq.${encodeURIComponent(eventId)}&select=id`,
      { headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` } }
    );
    if (!res.ok) return true;
    const rows = await res.json().catch(() => null);
    return !Array.isArray(rows) || rows.length > 0;
  } catch { return true; }
}

// Does this user own an appointment with the given Google event id?
async function userOwnsEvent(userId, eventId) {
  try {
    const res = await fetch(
      `${SB_URL}/rest/v1/appointments?google_event_id=eq.${encodeURIComponent(eventId)}&select=user_id`,
      { headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` } }
    );
    const rows = await res.json().catch(() => []);
    return Array.isArray(rows) && rows.some(r => r.user_id === userId);
  } catch { return false; }
}

const { withSentry } = require('../../shared/sentry');

const handler = async (event) => {
  const headers = { 'Content-Type': 'application/json' };

  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers, body: JSON.stringify({ error: 'Method not allowed' }) };
  }

  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch (e) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: 'Invalid JSON' }) };
  }

  const { action, eventId, accessToken, date, time, duration,
          services, totalPrice, clientName, clientPhone, notes,
          pendingApproval, addedMinutes, notifyApproval } = body;
  if (!action) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: 'Missing action' }) };
  }

  // No eventId yet — the whole point is that this appointment isn't on the
  // calendar. Best-effort, like every other email send in this file.
  if (action === 'notify-urgent') {
    // Only a logged-in client may trigger this email, so the endpoint can't be
    // used by anyone on the internet to flood Moriya's inbox.
    if (sbReady && !(await getUserFromToken(SB_ENV, accessToken))) {
      return { statusCode: 401, headers, body: JSON.stringify({ error: 'login_required' }) };
    }
    await sendUrgentApprovalEmail({ clientName, clientPhone, services, date, time, duration, totalPrice, notes });
    return { statusCode: 200, headers, body: JSON.stringify({ success: true }) };
  }

  if (!eventId) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: 'Missing eventId' }) };
  }

  // Undo an event whose appointment never made it into the database. It cannot
  // go through the owner check below, because that check reads the appointment
  // row — the very row that is missing. Three conditions replace it, and all
  // must hold: a valid session, a bookedBy stamp matching that session, and no
  // appointment row pointing at the event. A real booking always has a row, and
  // an event Moriya created by hand in the calendar carries no stamp, so neither
  // can be reached from here.
  if (action === 'rollback') {
    if (!sbReady) {
      return { statusCode: 503, headers, body: JSON.stringify({ error: 'not_configured' }) };
    }
    const user = await getUserFromToken(SB_ENV, accessToken);
    if (!user) {
      return { statusCode: 403, headers, body: JSON.stringify({ error: 'not_authorized' }) };
    }
    try {
      const calendar = google.calendar({ version: 'v3', auth: getAuth() });
      let ev;
      try {
        ev = await calendar.events.get({ calendarId: CALENDAR_ID, eventId });
      } catch (err) {
        const code = err.code || (err.response && err.response.status);
        // Already gone – the caller wanted it deleted, so that is a success.
        if (code === 404 || code === 410) {
          return { statusCode: 200, headers, body: JSON.stringify({ success: true }) };
        }
        throw err;
      }
      const stamp = (ev.data && ev.data.extendedProperties && ev.data.extendedProperties.private) || {};
      if (stamp.bookedBy !== user.id) {
        return { statusCode: 403, headers, body: JSON.stringify({ error: 'not_authorized' }) };
      }
      if (await eventHasAppointment(eventId)) {
        return { statusCode: 409, headers, body: JSON.stringify({ error: 'appointment_exists' }) };
      }
      await calendar.events.delete({ calendarId: CALENDAR_ID, eventId });
      return { statusCode: 200, headers, body: JSON.stringify({ success: true }) };
    } catch (err) {
      console.error('rollback error:', err.message);
      return { statusCode: 500, headers, body: JSON.stringify({ error: 'rollback_failed', detail: err.message }) };
    }
  }

  // Defense in depth: when Supabase is configured, verify the caller is either
  // the appointment owner or an admin managing it from the dashboard.
  let callerIsAdmin = false;
  if (sbReady) {
    const user = await getUserFromToken(SB_ENV, accessToken);
    callerIsAdmin = isAdminUser(user);
    const allowed = user && (callerIsAdmin || await userOwnsEvent(user.id, eventId));
    if (!allowed) {
      return { statusCode: 403, headers, body: JSON.stringify({ error: 'not_authorized' }) };
    }
  }

  try {
    const auth     = getAuth();
    const calendar = google.calendar({ version: 'v3', auth });

    // Changes inside 48h of the appointment are Moriya's to make (the page hides
    // the buttons; this makes it a rule rather than a hidden button). A small
    // grace keeps a client who opened the page just before the line from failing.
    const LOCK_MS = 48 * 60 * 60 * 1000 - 10 * 60 * 1000;
    const tooLate = startMs => Number.isFinite(startMs) && startMs - Date.now() < LOCK_MS;
    if (!callerIsAdmin && (action === 'cancel' || action === 'update')) {
      let curStartMs = NaN;
      try {
        const cur = await calendar.events.get({ calendarId: CALENDAR_ID, eventId });
        curStartMs = Date.parse(cur.data.start && cur.data.start.dateTime);
      } catch (err) {
        const code = err.code || (err.response && err.response.status);
        if (code !== 404 && code !== 410) throw err;   // already gone: cancel below treats it as done
      }
      if (tooLate(curStartMs)) {
        return { statusCode: 403, headers, body: JSON.stringify({ error: 'too_late_to_change' }) };
      }
      if (action === 'update' && date && time && tooLate(israelToEpochMs(date, time))) {
        return { statusCode: 403, headers, body: JSON.stringify({ error: 'new_time_too_soon' }) };
      }
    }

    if (action === 'cancel') {
      try {
        await calendar.events.delete({ calendarId: CALENDAR_ID, eventId });
      } catch (err) {
        // A 404/410 means it's already gone – treat that as success.
        const code = err.code || (err.response && err.response.status);
        if (code !== 404 && code !== 410) throw err;
      }
      return { statusCode: 200, headers, body: JSON.stringify({ success: true }) };
    }

    if (action === 'update') {
      if (!date || !time) {
        return { statusCode: 400, headers, body: JSON.stringify({ error: 'Missing date or time' }) };
      }
      // Wall-clock Jerusalem time (same approach as /api/book – no UTC math).
      const [sh, sm]  = time.split(':').map(Number);
      const dur       = Number(duration) || 0;
      const startMin  = sh * 60 + sm;
      const endTotal  = startMin + dur;
      const pad       = n => String(n).padStart(2, '0');
      const startLocal = `${date}T${time.length === 5 ? time : time.slice(0, 5)}:00`;
      const endLocal   = `${date}T${pad(Math.floor(endTotal / 60))}:${pad(endTotal % 60)}:00`;

      // A client moving her appointment: make sure the new time is still free,
      // the same way /api/book does for a new booking. Her own appointment's
      // current slot doesn't count against her (she may keep or extend it).
      // Moriya is never stopped — she may move an appointment anywhere. If the
      // check itself fails, the move goes ahead as before.
      if (!callerIsAdmin && dur > 0) {
        let conflict = null;
        try {
          const cur = await calendar.events.get({ calendarId: CALENDAR_ID, eventId });
          const curStart = cur.data.start && cur.data.start.dateTime;
          const curEnd   = cur.data.end   && cur.data.end.dateTime;
          let ignore = null;
          if (curStart && curEnd) {
            const s = toLocal(curStart), e = toLocal(curEnd);
            if (s.date === e.date) ignore = { date: s.date, start: s.min, end: e.min };
          }
          conflict = await findConflict({
            date, startMin, endMin: endTotal, ignore,
            queryFreebusy: async (timeMin, timeMax) => {
              const fb = await calendar.freebusy.query({
                requestBody: { timeMin, timeMax, timeZone: TZ, items: [{ id: CALENDAR_ID }] }
              });
              const cal = fb.data.calendars && fb.data.calendars[CALENDAR_ID];
              if (cal && cal.errors && cal.errors.length) throw new Error(`freeBusy: ${cal.errors[0].reason}`);
              return (cal && cal.busy) || [];
            }
          });
        } catch (err) {
          console.warn('update: conflict check failed, moving anyway:', err.message);
        }
        if (conflict) {
          return { statusCode: 409, headers, body: JSON.stringify({ error: 'slot_taken' }) };
        }
      }

      const patchBody = { start: { dateTime: startLocal, timeZone: TZ } };
      if (dur > 0) patchBody.end = { dateTime: endLocal, timeZone: TZ };

      // When the client added extra services during the update, refresh the
      // event title/description and price so the calendar reflects the new
      // treatment list and duration. If the addition needs approval, the same
      // event is marked "⚠️ ממתין לאישור" in place (no separate event).
      if (Array.isArray(services) && services.length && clientName) {
        Object.assign(patchBody, buildEventFields({
          clientName, clientPhone, services, duration: dur, totalPrice, notes,
          pendingApproval: !!pendingApproval, addedMinutes: Number(addedMinutes) || 0
        }));
      }

      await calendar.events.patch({ calendarId: CALENDAR_ID, eventId, requestBody: patchBody });

      // Notify Moriya by email when the update needs her approval (best-effort).
      // A further small edit to one already awaiting her keeps the marker but
      // doesn't email again (notifyApproval false); older pages omit the field.
      if (pendingApproval && notifyApproval !== false) {
        await sendApprovalEmail({
          clientName, clientPhone, services, date, time,
          duration: dur, addedMinutes: Number(addedMinutes) || 0, totalPrice, notes
        });
      }

      return { statusCode: 200, headers, body: JSON.stringify({ success: true, pendingApproval: !!pendingApproval }) };
    }

    return { statusCode: 400, headers, body: JSON.stringify({ error: 'Unknown action' }) };
  } catch (err) {
    console.error('manage-booking error:', err.message);
    return { statusCode: 500, headers, body: JSON.stringify({ error: 'calendar_sync_failed', detail: err.message }) };
  }
};

// Reports throws and 5xx answers to Sentry (see shared/sentry.js).
exports.handler = withSentry('manage-booking', handler);
