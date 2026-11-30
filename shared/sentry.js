/* ═══════════════════════════════════════════
   MORIYA NAILS – Error reporting for the serverless functions (Sentry)
   Every function catches its own errors and answers with a 5xx instead of
   throwing, so nothing ever reached Eliran except a client calling to say the
   booking didn't go through. withSentry() wraps a handler and reports to Sentry
   (which emails about each new issue) whenever the handler either throws or
   answers with a 5xx status, carrying the error/detail from the response body.

   Turned on only when SENTRY_DSN is set in Netlify's environment variables;
   without it every wrapped handler behaves exactly as before. Errors only — no
   tracing — and no personal data: request bodies (names, phones) are not sent.
═══════════════════════════════════════════ */

const DSN = process.env.SENTRY_DSN || '';

let Sentry = null;
if (DSN) {
  try {
    Sentry = require('@sentry/node');
    Sentry.init({
      dsn: DSN,
      environment: process.env.CONTEXT || 'production', // Netlify: production / deploy-preview / branch-deploy
      sendDefaultPii: false,
    });
  } catch (err) {
    console.error('sentry: init failed', err.message);
    Sentry = null;
  }
}

// Short-lived functions must flush before returning, or the report is lost.
async function send(capture) {
  if (!Sentry) return;
  try {
    capture();
    await Sentry.flush(2000);
  } catch (err) {
    console.error('sentry: report failed', err.message);
  }
}

function withSentry(name, handler) {
  return async (event, context) => {
    let res;
    try {
      res = await handler(event, context);
    } catch (err) {
      await send(() => Sentry.withScope((scope) => {
        scope.setTag('function', name);
        Sentry.captureException(err);
      }));
      throw err;
    }

    if (res && res.statusCode >= 500) {
      let reason = '';
      try {
        const body = JSON.parse(res.body || '{}');
        reason = [body.error, body.detail].filter(Boolean).join(': ');
      } catch (_) {
        reason = String(res.body || '').slice(0, 200);
      }
      await send(() => Sentry.withScope((scope) => {
        scope.setTag('function', name);
        scope.setTag('status', String(res.statusCode));
        Sentry.captureMessage(`${name} failed (${res.statusCode})${reason ? ` – ${reason}` : ''}`, 'error');
      }));
    }
    return res;
  };
}

module.exports = { withSentry };
