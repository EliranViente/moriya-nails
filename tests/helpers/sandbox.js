/**
 * Shared setup for every test file. Require it FIRST, before anything from the
 * project, so the modules under test read a clean environment.
 *
 * The tests also run inside Netlify's build, where the real Supabase, Google,
 * Resend and Sentry keys are set as environment variables. They must never
 * reach a real service or customer data, so this file:
 *   • removes every service key from process.env,
 *   • makes any outgoing network call (fetch, http, https) throw,
 *   • pins the time zone to Israel, as the site's date math assumes.
 * A test that needs a fake Supabase answer installs its own fetch with
 * `fakeFetch()`, which still refuses anything but the fake host it was given.
 */
const http  = require('http');
const https = require('https');
const fs    = require('fs');
const path  = require('path');
const vm    = require('vm');

const SERVICE_ENV = [
  'GOOGLE_CREDENTIALS', 'CALENDAR_ID',
  'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_ANON_KEY',
  'RESEND_API_KEY', 'APPROVAL_EMAIL_FROM', 'APPROVAL_EMAIL_TO',
  'SENTRY_DSN', 'SITE_URL', 'URL',
];
SERVICE_ENV.forEach(k => { delete process.env[k]; });
process.env.TZ = 'Asia/Jerusalem';

function blocked(what) {
  return () => { throw new Error(`Network access is blocked in tests (${what})`); };
}
http.request  = blocked('http.request');
http.get      = blocked('http.get');
https.request = blocked('https.request');
https.get     = blocked('https.get');
globalThis.fetch = async (url) => { throw new Error(`Network access is blocked in tests (fetch ${url})`); };

const FAKE_SUPABASE = 'https://supabase.test.invalid';

// fetch that answers only for FAKE_SUPABASE, with `routes` keyed by path,
// e.g. { '/auth/v1/user': { status: 200, json: { id: 'u1' } } }.
function fakeFetch(routes) {
  globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    if (u.origin !== FAKE_SUPABASE) throw new Error(`Network access is blocked in tests (fetch ${url})`);
    const r = routes[u.pathname];
    if (!r) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: r.status < 400, status: r.status, json: async () => r.json };
  };
}

const ROOT = path.resolve(__dirname, '..', '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// Runs browser scripts (plain <script> files that hang their API on `window`)
// in one sandbox, in the order given, and returns that sandbox's window.
function loadBrowserScripts(files, extraGlobals = {}) {
  const sandbox = {
    console, setTimeout, clearTimeout, Promise, Date, Intl, Math, JSON,
    ...extraGlobals,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  files.forEach(f => vm.runInContext(read(f), sandbox, { filename: f }));
  return sandbox;
}

// Calls a Netlify function handler and parses its JSON body.
async function call(handler, event) {
  const res = await handler({ httpMethod: 'POST', headers: {}, queryStringParameters: {}, ...event });
  let body = null;
  try { body = JSON.parse(res.body); } catch { body = res.body; }
  return { status: res.statusCode, body };
}

module.exports = { ROOT, read, loadBrowserScripts, call, fakeFetch, FAKE_SUPABASE, SERVICE_ENV };
