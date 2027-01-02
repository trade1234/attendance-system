// Example HR portal: shows the whole integration with the Trade Ethiopia attendance system, end to end.
//   1. Data: the portal's SERVER calls the read-only API with its key (the key never reaches the browser).
//   2. Attendance inside the portal: the server asks for a one-time sign-on link and puts it in an iframe.
//   3. Fallback: the same sign-on, opened in a new browser tab.
//   4. Session ended inside the iframe: the portal gets a message and opens a fresh link.
//   5. Portal logout: the portal also signs the person out of the attendance system.
//
// No packages needed: Node 20.6 or newer.   Start:  node --env-file=.env server.js
// This is a teaching example. Its own "login" (type an employee number) stands in for your portal's real login.
import http from 'node:http';
import crypto from 'node:crypto';

const ATTENDANCE_URL = (process.env.ATTENDANCE_URL || 'https://attendance-tracking-dusky.vercel.app').replace(/\/+$/, '');
const API_KEY = process.env.ATTENDANCE_API_KEY || '';
const PORT = Number(process.env.PORT || 5600);
if (!API_KEY.startsWith('te_live_')) { console.error('Set ATTENDANCE_API_KEY (see .env.example).'); process.exit(1); }

// ---------- Talking to the attendance system (server to server) ----------
async function attendance(path, { method = 'GET', body } = {}) {
  const r = await fetch(`${ATTENDANCE_URL}/api/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${API_KEY}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    // { error: { code, message } }: show the message, act on the code.
    const e = new Error(data.error?.message || `Attendance system answered ${r.status}`);
    e.code = data.error?.code; e.status = r.status;
    throw e;
  }
  return data;
}
// A one-time link (60 seconds) that logs this employee in to the attendance system with their own role there.
const signOnLink = (employeeNo, mode, theme) => attendance('/sso/session', { method: 'POST', body: { employee_no: employeeNo, mode, theme } }).then(r => r.data.url);

// ---------- The portal's own (pretend) sessions ----------
const sessions = new Map();   // cookie value -> { employeeNo, name, theme }
const cookieOf = req => Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(x => x[0]));
const who = req => sessions.get(cookieOf(req).portal_session);

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const page = (title, user, body, { wide = false } = {}) => `<!doctype html><html lang="en" data-theme="${user?.theme || 'light'}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)} · Example HR portal</title>
<style>
:root{--bg:#f3f4f8;--card:#fff;--ink:#1d2433;--soft:#667085;--line:#e3e6ee;--acc:#4056d6}
[data-theme=dark]{--bg:#10131b;--card:#181c27;--ink:#e7e9f0;--soft:#98a0b3;--line:#2a3040;--acc:#8c9cff}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
header{display:flex;align-items:center;gap:1.5rem;padding:.7rem 1.5rem;background:#1f2a5c;color:#fff}
header b{font-size:1.05rem}header nav{display:flex;gap:.3rem;flex:1}header a{color:#dfe4ff;text-decoration:none;padding:.4rem .7rem;border-radius:8px}
header a.on,header a:hover{background:rgb(255 255 255/.14);color:#fff}header form{margin:0}
main{max-width:${wide ? 'none' : '64rem'};margin:0 auto;padding:${wide ? '0' : '1.5rem'}}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:1.2rem 1.4rem;margin-bottom:1rem}
button,.btn{font:inherit;border:1px solid var(--line);background:var(--card);color:var(--ink);padding:.45rem .9rem;border-radius:9px;cursor:pointer;text-decoration:none;display:inline-block}
.primary{background:var(--acc);border-color:var(--acc);color:#fff}input,select{font:inherit;padding:.5rem .7rem;border:1px solid var(--line);border-radius:9px;background:var(--card);color:var(--ink)}
table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:.4rem .5rem;border-bottom:1px solid var(--line);font-size:.92rem}
.soft{color:var(--soft)}.err{color:#c0392b}.bar{display:flex;gap:.6rem;align-items:center;flex-wrap:wrap;padding:.6rem 1.5rem;background:var(--card);border-bottom:1px solid var(--line)}
iframe{display:block;width:100%;height:calc(100vh - 7.2rem);border:0;background:var(--card)}
.note{padding:2rem;text-align:center}
</style></head><body>
${user ? `<header><b>Example HR portal</b><nav>
<a href="/" class="${title === 'Home' ? 'on' : ''}">Home</a><a href="/attendance" class="${title === 'Attendance' ? 'on' : ''}">Attendance</a></nav>
<span>${esc(user.name)}</span><form method="post" action="/logout"><button>Log out</button></form></header>` : ''}
<main>${body}</main></body></html>`;

const send = (res, status, html, headers = {}) => { res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', ...headers }); res.end(html); };
const redirect = (res, to, headers = {}) => { res.writeHead(302, { Location: to, ...headers }); res.end(); };
const form = req => new Promise(resolve => { let b = ''; req.on('data', c => { b += c; if (b.length > 1e4) req.destroy(); }); req.on('end', () => resolve(Object.fromEntries(new URLSearchParams(b)))); });

// ---------- Pages ----------
async function home(req, res, user) {
  // Data from the read-only API, on the server.
  let body;
  try {
    const today = await attendance(`/attendance/today?per_page=200`);
    const mine = await attendance(`/attendance/today?employee_no=${encodeURIComponent(user.employeeNo)}`);
    const d = mine.data[0];
    body = `<div class="card"><h2>Your day</h2><p>${esc(d.status_label)}${d.check_in ? ` · in at ${esc(d.check_in.slice(11, 16))}` : ''}${d.check_out ? ` · out at ${esc(d.check_out.slice(11, 16))}` : ''}</p>
<p class="soft">From the attendance system's API (GET /api/v1/attendance/today), called by this portal's server.</p></div>
<div class="card"><h2>Today in the company (${esc(today.date)})</h2>
<p>${Object.entries(today.counts).map(([k, v]) => `${esc(k.replace('_', ' '))}: <b>${v}</b>`).join(' · ')}</p>
<table><thead><tr><th>Name</th><th>Department</th><th>Status</th><th>In</th><th>Out</th></tr></thead><tbody>
${today.data.slice(0, 15).map(r => `<tr><td>${esc(r.employee.full_name)}</td><td>${esc(r.employee.department || '')}</td><td>${esc(r.status_label)}</td><td>${esc(r.check_in?.slice(11, 16) || '')}</td><td>${esc(r.check_out?.slice(11, 16) || '')}</td></tr>`).join('')}
</tbody></table><p class="soft">Needs a key with attendance:read.</p></div>`;
  } catch (e) {
    body = `<div class="card"><h2>Attendance data</h2><p class="err">${esc(e.message)}</p><p class="soft">Error code: ${esc(e.code || e.status)}</p></div>`;
  }
  send(res, 200, page('Home', user, body));
}

async function attendancePage(req, res, user) {
  let src;
  try { src = await signOnLink(user.employeeNo, 'embed', user.theme); }
  catch (e) { return send(res, 200, page('Attendance', user, `<div class="card note"><h2>Attendance is not available</h2><p class="err">${esc(e.message)}</p></div>`)); }
  const body = `<div class="bar"><span class="soft">Attendance, inside the portal.</span><span style="flex:1"></span>
<a class="btn" href="/attendance/new-tab" target="_blank" rel="noopener">Open in a new tab</a></div>
<iframe id="attendance" src="${esc(src)}" title="Attendance" allow="geolocation"></iframe>
<div id="gone" class="card note" hidden><h2>You signed out of Attendance</h2><p><a class="btn primary" href="/attendance">Open Attendance again</a></p></div>
<script>
// Messages from the attendance system inside the iframe. Check where they come from.
const ATTENDANCE_ORIGIN = ${JSON.stringify(new URL(ATTENDANCE_URL).origin)};
const frame = document.getElementById('attendance');
window.addEventListener('message', async e => {
  if (e.origin !== ATTENDANCE_ORIGIN || e.data?.source !== 'trade-ethiopia-attendance') return;
  if (e.data.type === 'te:ready') console.log('Attendance is ready');
  if (e.data.type === 'te:session-expired') {
    // The attendance session ran out (2 hours) or IT ended it: ask our server for a fresh one-time link.
    const r = await fetch('/attendance/link', { method: 'POST' });
    if (r.ok) frame.src = (await r.json()).url; else location.href = '/login';
  }
  if (e.data.type === 'te:logout') { frame.hidden = true; document.getElementById('gone').hidden = false; }
});
</script>`;
  send(res, 200, page('Attendance', user, body, { wide: true }));
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const user = who(req);
    if (url.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
    if (url.pathname === '/login' && req.method === 'GET') return send(res, 200, page('Log in', null, `<div class="card" style="max-width:26rem;margin:4rem auto">
<h2>Example HR portal</h2><p class="soft">Your real portal has its own login. Here, type the employee number of someone in the attendance system.</p>
<form method="post" action="/login"><p><input name="employee_no" placeholder="Employee number" required autofocus></p>
<p><label>Theme <select name="theme"><option>light</option><option>dark</option></select></label></p><button class="primary">Log in</button></form></div>`));
    if (url.pathname === '/login' && req.method === 'POST') {
      const f = await form(req);
      let person;
      try { person = (await attendance(`/employees?employee_no=${encodeURIComponent(f.employee_no || '')}`)).data[0]; }
      catch (e) { return send(res, 200, page('Log in', null, `<div class="card note"><p class="err">${esc(e.message)}</p><a class="btn" href="/login">Back</a></div>`)); }
      const sid = crypto.randomBytes(24).toString('base64url');
      sessions.set(sid, { employeeNo: person.employee_no, name: person.full_name, theme: f.theme === 'dark' ? 'dark' : 'light' });
      return redirect(res, '/', { 'Set-Cookie': `portal_session=${sid}; HttpOnly; SameSite=Lax; Path=/` });
    }
    if (!user) return redirect(res, '/login');
    if (url.pathname === '/' && req.method === 'GET') return await home(req, res, user);
    if (url.pathname === '/attendance' && req.method === 'GET') return await attendancePage(req, res, user);
    // A fresh link for the iframe (after te:session-expired). Same site only: the cookie is SameSite=Lax.
    if (url.pathname === '/attendance/link' && req.method === 'POST') {
      const link = await signOnLink(user.employeeNo, 'embed', user.theme);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify({ url: link }));
    }
    // The fallback: the same sign-on in a new tab (the usual cookie of the attendance system, no iframe).
    if (url.pathname === '/attendance/new-tab' && req.method === 'GET') return redirect(res, await signOnLink(user.employeeNo, 'tab'), { 'Cache-Control': 'no-store' });
    if (url.pathname === '/logout' && req.method === 'POST') {
      // Sign the person out of the attendance system too (the sessions this portal opened for them).
      await attendance('/sso/logout', { method: 'POST', body: { employee_no: user.employeeNo } }).catch(e => console.error('attendance logout:', e.message));
      sessions.delete(cookieOf(req).portal_session);
      return redirect(res, '/login', { 'Set-Cookie': 'portal_session=; Max-Age=0; Path=/' });
    }
    send(res, 404, page('Not found', user, '<div class="card note">Not found</div>'));
  } catch (e) {
    console.error(e);
    send(res, 500, page('Error', null, `<div class="card note"><p class="err">${esc(e.message)}</p></div>`));
  }
});
server.listen(PORT, () => console.log(`Example HR portal on http://127.0.0.1:${PORT}  (attendance system: ${ATTENDANCE_URL})`));
