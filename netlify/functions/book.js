/**
 * Netlify Function – POST /api/book
 * Creates a Google Calendar event for the appointment.
 */
const { google } = require('googleapis');
const { serviceTitle, serviceDetailLines } = require('../../shared/calendar-text');
const { getUserFromToken, isAdminUser } = require('../../shared/admin-auth');
const { findConflict, israelToEpochMs, lostSlotRace } = require('../../shared/busy-range');

const CALENDAR_ID = process.env.CALENDAR_ID || '4rsiafj15ii8ae2p0m5i9e9be4@group.calendar.google.com';
const TZ          = 'Asia/Jerusalem';

const SB_ENV = { url: process.env.SUPABASE_URL || '', key: process.env.SUPABASE_SERVICE_ROLE_KEY || '' };
const URGENT_WINDOW_MS = 48 * 60 * 60 * 1000;

function getAuth() {
  const credentials = JSON.parse(process.env.GOOGLE_CREDENTIALS);
  return new google.auth.GoogleAuth({
    credentials,
    scopes: ['https://www.googleapis.com/auth/calendar']
  });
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

  const { date, time, duration, clientName, clientPhone, services, totalPrice, notes, userId, accessToken, force } = body;
  if (!date || !time || !duration || !clientName || !clientPhone) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: 'Missing required fields' }) };
  }

  // A slot less than 48h away must go through Moriya's approval flow (see
  // js/app.js's booking submit handler, which skips this call entirely for an
  // urgent request) — the only legitimate caller reaching here for such a slot
  // is her own approval action in js/admin.js, which sends an admin accessToken.
  // Without this, a direct POST to this endpoint could bypass the 48h rule
  // client-side code alone can't enforce. The start is read as Israel time with
  // that day's real offset (+02:00 in winter): a fixed +03:00 put the server an
  // hour off the browser all winter, refusing bookings the page had let through.
  const isUrgent = (israelToEpochMs(date, time) - Date.now()) < URGENT_WINDOW_MS;
  if (SB_ENV.url && SB_ENV.key) {
    // Every booking comes from a logged-in client (or Moriya), so a request
    // with no valid session is someone calling the endpoint directly.
    const user = await getUserFromToken(SB_ENV, accessToken);
    if (!user) {
      return { statusCode: 401, headers, body: JSON.stringify({ error: 'login_required' }) };
    }
    if (isUrgent && !isAdminUser(user)) {
      return { statusCode: 403, headers, body: JSON.stringify({ error: 'too_soon_needs_approval' }) };
    }
  }

  try {
    const auth     = getAuth();
    const calendar = google.calendar({ version: 'v3', auth });

    // Build wall-clock datetimes in Jerusalem time (no UTC conversion).
    // The server runs in UTC, so we must NOT use Date()/toISOString() here —
    // we send the local time string together with timeZone, and Google
    // interprets it in Asia/Jerusalem.
    const [sh, sm]  = time.split(':').map(Number);
    const endTotal  = sh * 60 + sm + Number(duration);
    const eh        = String(Math.floor(endTotal / 60)).padStart(2, '0');
    const em        = String(endTotal % 60).padStart(2, '0');
    const startLocal = `${date}T${time}:00`;
    const endLocal   = `${date}T${eh}:${em}:00`;

    // Last look at the calendar before writing to it: the client picked this
    // time from slots loaded a while ago (she then filled in her details), and
    // someone else may have taken it since. Same overlap rule as the slot
    // picker, so a time that was genuinely free always passes. Only Moriya
    // (admin token + force, after the dashboard warned her) may book over a
    // clash. If the check itself fails, the slot can't be vouched for: answer
    // 503 so the page shows "not booked" rather than risk a double booking
    // (a Google outage that breaks the check would break the insert too).
    let conflict = null;
    try {
      conflict = await findConflict({
        date, startMin: sh * 60 + sm, endMin: endTotal,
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
      console.warn('book: conflict check failed:', err.message);
      // An admin is trusted to book anyway; a client is told it didn't go through.
      if (!force && !isAdminUser(await getUserFromToken(SB_ENV, accessToken))) {
        return { statusCode: 503, headers, body: JSON.stringify({ error: 'calendar_unavailable' }) };
      }
    }
    if (conflict) {
      const caller = force ? await getUserFromToken(SB_ENV, accessToken) : null;
      if (!isAdminUser(caller)) {
        return { statusCode: 409, headers, body: JSON.stringify({ error: 'slot_taken' }) };
      }
    }

    const description  = [
      `👩 לקוחה: ${clientName}`,
      `📞 טלפון: ${clientPhone}`,
      `💅 טיפולים: ${serviceDetailLines(services).join('\n')}`,
      `⏱ זמן: ${duration} דקות`,
      `💰 מחיר: ${totalPrice} ₪`,
      notes ? `📝 הערות: ${notes}` : ''
    ].filter(Boolean).join('\n');

    const ev = await calendar.events.insert({
      calendarId: CALENDAR_ID,
      requestBody: {
        summary:     `💅 תור: ${clientName} – ${serviceTitle(services)}`,
        description,
        start: { dateTime: startLocal, timeZone: TZ },
        end:   { dateTime: endLocal,   timeZone: TZ },
        // Stamp who booked it. If saving the appointment to Supabase fails a
        // moment later, /api/manage-booking?action=rollback uses this to prove
        // the caller is undoing her own event — which is what keeps the rollback
        // from ever touching a real booking or a block Moriya added by hand.
        ...(userId ? { extendedProperties: { private: { bookedBy: String(userId) } } } : {})
        // No colorId – the event inherits the calendar's default color/settings.
      }
    });

    // Second look, now that our event exists: if another booking for an
    // overlapping time got in first, withdraw ours and report the slot taken.
    // Moriya's forced bookings over a known clash are exempt. If this look
    // fails, keep the booking — the pre-insert check already passed.
    if (!force) {
      let lost = false;
      try {
        lost = await lostSlotRace({
          ours: ev.data, date, startMin: sh * 60 + sm, endMin: endTotal,
          listEvents: async (timeMin, timeMax) => {
            const r = await calendar.events.list({
              calendarId: CALENDAR_ID, timeMin, timeMax, singleEvents: true, maxResults: 50
            });
            return (r.data && r.data.items) || [];
          }
        });
      } catch (err) {
        console.warn('book: race re-check failed:', err.message);
      }
      if (lost) {
        try {
          await calendar.events.delete({ calendarId: CALENDAR_ID, eventId: ev.data.id });
        } catch (err) {
          console.error('book: could not withdraw raced event:', err.message);
        }
        return { statusCode: 409, headers, body: JSON.stringify({ error: 'slot_taken' }) };
      }
    }

    return { statusCode: 200, headers, body: JSON.stringify({ success: true, eventId: ev.data.id }) };
  } catch (err) {
    console.error('book error:', err.message);
    return { statusCode: 500, headers, body: JSON.stringify({ error: 'Failed to create booking', detail: err.message }) };
  }
};

// Reports throws and 5xx answers to Sentry (see shared/sentry.js).
exports.handler = withSentry('book', handler);
