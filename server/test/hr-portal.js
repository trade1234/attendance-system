// The HR portal integration: API keys (shown once, stored as a hash, revoked = 401, missing scope = 403, IP
// allowlist, 60 calls a minute = 429, every call logged), the read-only API /api/v1 (pagination, the same figures as
// the app's own reports, ISO times with +03:00, no secrets), single sign-on (one use, 60 seconds, the role from this
// system, refusals, logged in Change history, portal logout) and framing (/embed only for the portal's address).
// Run through the test runner: node --env-file=.env test/run.js hr-portal.js
import crypto from 'node:crypto';
import { q, q1 } from '../src/db.js';

const B = process.env.BASE || 'http://localhost:4100';
let failed = 0;
const check = (name, ok, got) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  -> ' + JSON.stringify(got))); if (!ok) failed++; };
const call = async (method, p, body, tk, extra = {}) => {
  const r = await fetch(B + p, { method, headers: { 'content-type': 'application/json', ...(tk ? { authorization: 'Bearer ' + tk } : {}), ...extra }, body: body && JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, headers: r.headers, ...(Array.isArray(j) ? { list: j } : j) };
};
// A call to /api/v1 with an API key, from a given server address (the test server trusts one proxy: X-Forwarded-For).
const v1 = (p, key, { ip = '198.51.100.20', method = 'GET', body, headers = {} } = {}) =>
  call(method, '/api/v1' + p, body, key, { 'x-forwarded-for': ip, ...headers });
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const eat = (d = new Date()) => new Date(d.getTime() + 3 * 36e5);
const today = eat().toISOString().slice(0, 10);
const addDays = (s, n) => new Date(Date.parse(s) + n * 864e5).toISOString().slice(0, 10);
const wd = s => new Date(s + 'T00:00:00Z').getUTCDay();
const SECRET_WORDS = /password_hash|temp_password|token_hash|key_hash|pull_secret|api_key"|token_version/;

// ---------- People ----------
const first = await call('POST', '/api/auth/login', { username: 'admin', password: process.env.ADMIN_PASSWORD });
const admin = (await call('POST', '/api/auth/change-password', { current: process.env.ADMIN_PASSWORD, next: 'Admin-Test-2026' }, first.token)).token;
const dept = (await call('POST', '/api/departments', { name: 'Portal test' }, admin)).id;
const mk = (no, name, role, fp = null) => call('POST', '/api/employees', { employee_no: no, full_name: name, role, fingerprint_id: fp, department_id: dept, hire_date: '2024-01-01', on_probation: false }, admin);
const own = async (no, temp) => (await call('POST', '/api/auth/change-password', { current: temp, next: temp + '-own' }, (await call('POST', '/api/auth/login', { username: no, password: temp })).token)).token;
const P = {};
for (const [no, name, role, fp] of [['P-IT', 'Ivan IT', 'it_admin'], ['P-HR', 'Hana HR', 'hr'], ['P-EMP', 'Eli Employee', 'employee', '701'], ['P-EMP2', 'Eden Employee', 'employee', '702'],
  ['P-SUP', 'Sara Supervisor', 'supervisor'], ['P-OFF', 'Olana Off', 'employee'], ['P-GONE', 'Gete Gone', 'employee']]) P[no] = await mk(no, name, role, fp);
const it = await own('P-IT', P['P-IT'].temp_password), hr = await own('P-HR', P['P-HR'].temp_password), emp = await own('P-EMP', P['P-EMP'].temp_password);
await own('P-EMP2', P['P-EMP2'].temp_password);
// Sara never changed her temporary password: a password login must change it first; a portal sign-on does not.
await q('UPDATE employees SET login_disabled = true WHERE id = $1', [P['P-OFF'].id]);
await q('UPDATE employees SET active = false WHERE id = $1', [P['P-GONE'].id]);

// Punches last month for Eli and Eden, through a reader.
const m0 = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 2, 1)).toISOString().slice(0, 10);
const PM = m0.slice(0, 7);
let mon = m0; while (wd(mon) !== 1) mon = addDays(mon, 1);
const dev = await call('POST', '/api/devices', { name: 'Door', serial_no: 'HRP1' }, admin);
await fetch(B + '/api/devices/push', { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-key': dev.api_key }, body: JSON.stringify({ punches: [
  ['701', mon + ' 08:40:00'], ['701', mon + ' 12:31:00'], ['701', mon + ' 13:29:00'], ['701', mon + ' 17:35:00'],
  ['701', addDays(mon, 1) + ' 09:10:00'], ['701', addDays(mon, 1) + ' 12:30:00'], ['701', addDays(mon, 1) + ' 14:00:00'], ['701', addDays(mon, 1) + ' 17:30:00'],
  ['701', addDays(mon, 2) + ' 08:45:00'],
  ['702', mon + ' 08:50:00'], ['702', mon + ' 17:40:00'],
].map(([fingerprint_id, time]) => ({ fingerprint_id, time })) }) });
// Past days are stored by the nightly job; here they are worked out on request, as in the app.
const annual = (await call('GET', '/api/setup', null, admin)).leave_types.find(x => x.is_annual);
const nm = addDays(today, 30);
await call('POST', '/api/leave/requests', { leave_type_id: annual.id, start_date: nm, end_date: nm, reason: 'Family visit, private' }, emp);

// ---------- The API keys page: IT admin and administrator only ----------
for (const [who, tk] of [['HR', hr], ['an employee', emp]]) {
  const r = await call('GET', '/api/api-keys', null, tk);
  const c = await call('POST', '/api/api-keys', { name: 'x', scopes: ['employees:read'] }, tk);
  const pp = await call('PUT', '/api/api-keys/portal', { origins: 'https://hr.example.com' }, tk);
  check(`${who}: the API keys page, a new key and the portal address are refused (403)`, r.status === 403 && c.status === 403 && pp.status === 403, [r.status, c.status, pp.status]);
}
const ALL_SCOPES = ['employees:read', 'attendance:read', 'leave:read', 'exceptions:read', 'reports:read', 'sso:create'];
let k = await call('POST', '/api/api-keys', { name: 'HR portal', scopes: ALL_SCOPES }, it);
const KEY = k.key;
check('a new key: te_live_ and long enough to be unguessable', k.status === 200 && /^te_live_[A-Za-z0-9_-]{32}$/.test(KEY), k);
const row = await q1('SELECT * FROM api_keys WHERE id = $1', [k.id]);
check('the key is stored only as a hash (sha256), never as itself', row.key_hash === sha(KEY) && !Object.values(row).some(v => String(v).includes(KEY)) && row.prefix === KEY.slice(0, 14), row.prefix);
let list = await call('GET', '/api/api-keys', null, it);
check('the key is shown only once: the list has the prefix, never the key or its hash', list.keys.some(x => x.id === k.id && x.prefix === row.prefix) && !JSON.stringify(list).includes(KEY) && !JSON.stringify(list).includes(row.key_hash) && !/key_hash/.test(JSON.stringify(list)), null);
check('the list says the limits: 60 a minute, 90 days of log, six scopes', list.rate_per_min === 60 && list.calls_keep_days === 90 && Object.keys(list.scopes).length === 6, [list.rate_per_min, list.calls_keep_days]);
check('a key needs a name and a known scope', (await call('POST', '/api/api-keys', { name: '', scopes: ['employees:read'] }, it)).status === 400
  && (await call('POST', '/api/api-keys', { name: 'x', scopes: [] }, it)).status === 400 && (await call('POST', '/api/api-keys', { name: 'x', scopes: ['admin:write'] }, it)).status === 400, null);
check('a wrong address for the allowlist is refused', (await call('POST', '/api/api-keys', { name: 'x', scopes: ['employees:read'], allowed_ips: '10.0.0.300' }, it)).status === 400, null);
check('Change history: the new key is recorded without the key itself', await q1(`SELECT 1 FROM audit_log WHERE action = 'api-key-created' AND entity_id = $1 AND new_value::text NOT LIKE $2`, [k.id, '%' + KEY + '%']).then(Boolean), null);

// ---------- Keys on the API ----------
let r = await v1('/health', KEY);
check('health with the key: ok, and it names the key', r.status === 200 && r.data.status === 'ok' && r.data.key.name === 'HR portal' && r.data.key.scopes.length === 6 && /\+03:00$/.test(r.data.time), r);
r = await v1('/health', null);
check('no key: 401 missing_key, in the { error: { code, message } } format', r.status === 401 && r.error?.code === 'missing_key' && typeof r.error.message === 'string', r);
r = await v1('/employees', 'te_live_' + 'x'.repeat(32));
check('an unknown key: 401 invalid_key', r.status === 401 && r.error?.code === 'invalid_key', r);
r = await v1('/employees', admin);
check('a login token is not an API key: 401 invalid_key', r.status === 401 && r.error?.code === 'invalid_key', r);
r = await v1('/employees', KEY, { headers: { origin: 'https://evil.example' } });
check('a call from a web page (another site\'s Origin) is refused, with no CORS permission', r.status === 403 && r.error?.code === 'browser_not_allowed' && !r.headers.get('access-control-allow-origin'), r.status);
const pre = await call('OPTIONS', '/api/v1/employees', null, null, { origin: 'https://evil.example', 'access-control-request-method': 'GET' });
check('...and a browser pre-flight gets no CORS permission either', !pre.headers.get('access-control-allow-origin'), pre.status);

const readOnly = (await call('POST', '/api/api-keys', { name: 'Only people', scopes: ['employees:read'] }, it)).key;
r = await v1('/leave', readOnly);
check('missing scope: 403 missing_scope, naming the scope', r.status === 403 && r.error?.code === 'missing_scope' && r.error.message.includes('leave:read'), r);
check('...and the key may do what it has', (await v1('/employees', readOnly)).status === 200, null);
r = await v1('/sso/session', readOnly, { method: 'POST', body: { employee_no: 'P-EMP' } });
check('single sign-on needs sso:create (403)', r.status === 403 && r.error?.code === 'missing_scope', r);

const fenced = (await call('POST', '/api/api-keys', { name: 'Fenced', scopes: ['employees:read'], allowed_ips: '203.0.113.5\n192.0.2.0/24' }, it)).key;
check('IP allowlist: the listed address is accepted', (await v1('/employees', fenced, { ip: '203.0.113.5' })).status === 200, null);
check('IP allowlist: an address in the listed range is accepted', (await v1('/employees', fenced, { ip: '192.0.2.77' })).status === 200, null);
r = await v1('/employees', fenced, { ip: '198.51.100.9' });
check('IP allowlist: any other address gets 403 ip_not_allowed', r.status === 403 && r.error?.code === 'ip_not_allowed', r);

// ---------- Employees and departments: pagination and no secrets ----------
r = await v1('/employees?per_page=3', KEY);
const p2 = await v1('/employees?per_page=3&page=2', KEY);
const everyone = await v1('/employees?per_page=200', KEY);
check('employees: page 1 and 2 do not overlap and add up', r.data.length === 3 && p2.data.length === 3 && !r.data.some(a => p2.data.some(b => b.id === a.id)) && r.pagination.total === everyone.data.length && r.pagination.total_pages === Math.ceil(everyone.data.length / 3), [r.pagination, p2.pagination]);
const beyond = await v1('/employees?per_page=3&page=99', KEY);
check('employees: a page past the end is empty but still has the total', beyond.status === 200 && beyond.data.length === 0 && beyond.pagination.total === everyone.data.length, beyond.pagination);
check('employees: active only by default; active=all adds the one who left', !everyone.data.some(e => e.employee_no === 'P-GONE') && (await v1('/employees?active=all&per_page=200', KEY)).data.some(e => e.employee_no === 'P-GONE'), null);
check('employees: per_page above 200 and page 0 are refused (400 invalid_parameter)', (await v1('/employees?per_page=500', KEY)).error?.code === 'invalid_parameter' && (await v1('/employees?page=0', KEY)).status === 400, null);
r = await v1('/employees?employee_no=P-EMP', KEY);
check('employees: by employee number, with the department and no secret', r.data.length === 1 && r.data[0].full_name === 'Eli Employee' && r.data[0].department?.name === 'Portal test' && !SECRET_WORDS.test(JSON.stringify(everyone)), r.data);
check('employees: an unknown employee number is 404 unknown_employee', (await v1('/employees?employee_no=NOPE', KEY)).error?.code === 'unknown_employee', null);
r = await v1('/departments', KEY);
check('departments: listed with their active people', r.status === 200 && r.data.some(d => d.name === 'Portal test' && d.active_employees === 6), r.data);

// ---------- Attendance: the same as the app's own report ----------
const lastDay = new Date(Date.UTC(+PM.slice(0, 4), +PM.slice(5, 7), 0)).toISOString().slice(0, 10);
r = await v1(`/attendance?from=${m0}&to=${lastDay}&employee_no=P-EMP&per_page=200`, KEY);
const app = await call('GET', `/api/reports/month/${P['P-EMP'].id}?month=${PM}`, null, admin);
const same = r.data.length === app.days.length && r.data.every((d, i) => {
  const a = app.days[i];
  const t = x => (x ? new Date(x).getTime() : null);
  return d.date === a.date && d.status === a.status && d.worked_min === a.worked_min && d.late_min === a.late_min && d.break_min === a.break_min
    && d.long_break_min === a.long_break_min && t(d.check_in) === t(a.check_in) && t(d.check_out) === t(a.check_out) && t(d.break_out) === t(a.break_out)
    && (d.exception?.flag ?? null) === (a.flag ?? null) && d.set_by_hr === !!a.manual;
});
check('attendance: every day of the month equals Reports > Monthly activity for the person', r.status === 200 && same, [r.data.length, app.days?.length, r.data.find(d => d.date === mon)]);
const day0 = r.data.find(d => d.date === mon), day1 = r.data.find(d => d.date === addDays(mon, 1)), day2 = r.data.find(d => d.date === addDays(mon, 2));
check('attendance: times are ISO 8601 in Ethiopian time (+03:00)', day0.check_in === `${mon}T08:40:00+03:00` && day0.break_out === `${mon}T12:31:00+03:00` && day0.break_in === `${mon}T13:29:00+03:00` && day0.check_out === `${mon}T17:35:00+03:00`, day0);
check('attendance: late and the long break are counted as in the app', day1.status === 'late' && day1.late_min > 0 && day1.long_break_min > 0, day1);
check('attendance: a day with no check-out carries its exception', day2.exception?.flag === 'missing_out' && typeof day2.exception.label === 'string', day2);
check('attendance: each row names the person and the day', day0.employee.employee_no === 'P-EMP' && day0.employee.full_name === 'Eli Employee' && day0.status_label && day0.working_day === true, day0);
// Across people: pages follow person, then date, with nobody worked out twice or missed.
const week = [mon, addDays(mon, 6)];
const full = await v1(`/attendance?from=${week[0]}&to=${week[1]}&per_page=200`, KEY);
let paged = [];
for (let pg = 1; pg <= 10; pg++) { const x = await v1(`/attendance?from=${week[0]}&to=${week[1]}&per_page=5&page=${pg}`, KEY); paged = paged.concat(x.data); if (pg >= x.pagination.total_pages) break; }
check('attendance: 5 rows a page gives exactly the same rows as one big page', full.pagination.total === full.data.length && JSON.stringify(paged) === JSON.stringify(full.data), [full.pagination, paged.length]);
check('attendance: from and to are required', (await v1('/attendance', KEY)).error?.code === 'invalid_parameter', null);
r = await v1(`/attendance?from=${m0}&to=${addDays(m0, 93)}`, KEY);
check('attendance: more than 93 days is refused (400 range_too_long)', r.status === 400 && r.error?.code === 'range_too_long', r);
check('attendance: exactly 93 days is accepted', (await v1(`/attendance?from=${m0}&to=${addDays(m0, 92)}&employee_no=P-EMP`, KEY)).pagination?.total === 93, null);
r = await v1('/attendance/today', KEY);
check('attendance today: everyone, with counts per status', r.status === 200 && r.date === today && r.pagination.total === r.data.length && Object.values(r.counts).reduce((a, b) => a + b, 0) === r.data.length, r.counts);

// ---------- Summary, leave, exceptions ----------
r = await v1(`/summary?month=${PM}&per_page=200`, KEY);
const appSum = await call('GET', `/api/reports/month?month=${PM}`, null, admin);
const sumSame = appSum.people.every(p => JSON.stringify(r.data.find(x => x.employee.id === p.employee.id)?.totals) === JSON.stringify(p.totals));
check('summary: every person\'s totals equal Reports > Monthly activity', r.status === 200 && r.data.length === appSum.people.length && sumSame, [r.data.length, appSum.people?.length]);
check('summary: a wrong month is refused', (await v1('/summary?month=2026-13', KEY)).status === 400, null);
r = await v1('/leave?employee_no=P-EMP', KEY);
check('leave: the request, without its private reason', r.status === 200 && r.data.length === 1 && r.data[0].status === 'pending' && !JSON.stringify(r).includes('Family visit'), r.data);
r = await v1('/leave?employee_no=P-EMP&page=5', KEY);
check('leave: a page past the end still has the total', r.data.length === 0 && r.pagination.total === 1, r.pagination);
check('leave: an unknown status is refused', (await v1('/leave?status=maybe', KEY)).status === 400, null);
r = await v1(`/exceptions?from=${m0}&to=${lastDay}`, KEY);
check('exceptions: listed with a readable label (after the days were worked out)', r.status === 200 && Array.isArray(r.data) && r.data.every(x => x.label && x.employee?.employee_no), r.data?.length);
check('exceptions: an unknown kind is refused', (await v1('/exceptions?kind=teleported', KEY)).status === 400, null);
check('an unknown address in the API: 404 not_found in the same format', (await v1('/salaries', KEY)).error?.code === 'not_found', null);

// ---------- Single sign-on ----------
const sso = (body, key = KEY) => v1('/sso/session', key, { method: 'POST', body });
const codeOf = url => new URL(url).hash.replace('#code=', '');
const useCode = (code, extra) => call('POST', '/api/auth/sso', { code }, null, extra);
r = await sso({ employee_no: 'P-SUP', theme: 'dark', return_to: '/team' });
const link = r.data;
check('a sign-on link: for the iframe (/embed/sso), one use, 60 seconds, code after "#"', r.status === 200 && /\/embed\/sso\?theme=dark#code=[A-Za-z0-9_-]{40,}$/.test(link.url) && link.expires_in === 60 && /\+03:00$/.test(link.expires_at) && link.employee.employee_no === 'P-SUP', r);
const codeRow = await q1('SELECT * FROM sso_codes WHERE code_hash = $1', [sha(codeOf(link.url))]);
check('the code is stored only as a hash and expires 60 seconds after it was made', !!codeRow && Math.round((new Date(codeRow.expires_at) - new Date(codeRow.created_at)) / 1000) === 60 && codeRow.mode === 'embed', codeRow && [codeRow.created_at, codeRow.expires_at]);
let s = await useCode(codeOf(link.url));
check('the link logs the person in with THEIR role from this system, no password change needed', s.status === 200 && s.user.role === 'supervisor' && s.user.employee_no === 'P-SUP' && s.user.must_change_password === false && s.return_to === '/team' && s.token, s);
check('inside the portal: a token for the tab (2 hours), not a cookie', !s.headers.get('set-cookie') && (p => p.exp - p.iat === 7200)(JSON.parse(Buffer.from(s.token.split('.')[1], 'base64url').toString())), s.headers.get('set-cookie'));
const supTk = s.token;
const me = await call('GET', '/api/me', null, supTk);
check('...and it works: the supervisor\'s own pages answer', me.status === 200 && me.role === 'supervisor' && (await call('GET', '/api/team/today', null, supTk)).status !== 403, [me.status, me.role]);
check('...but the role is still the supervisor\'s: the IT pages are refused', (await call('GET', '/api/api-keys', null, supTk)).status === 403, null);
const pwd = await call('POST', '/api/auth/login', { username: 'P-SUP', password: P['P-SUP'].temp_password });
check('a normal password login is unchanged: it still has to change the temporary password', pwd.status === 200 && (await call('GET', '/api/team/today', null, pwd.token)).status === 403, null);
s = await useCode(codeOf(link.url));
check('the same link a second time: refused (401, one use only)', s.status === 401 && /expired or was already used/.test(s.error), s);
const sess = await q1(`SELECT * FROM sessions WHERE employee_id = $1 AND via = 'sso-embed' ORDER BY id DESC LIMIT 1`, [P['P-SUP'].id]);
check('the session is marked "inside the HR portal" with the key that opened it', sess?.api_key_id === k.id, sess);
check('Change history: the link and the login through the portal are recorded', await q1(`SELECT count(*)::int AS n FROM audit_log WHERE entity_id = $1 AND (action = 'sso-link-created' OR (action = 'login' AND new_value->>'via' = 'sso-embed'))`, [P['P-SUP'].id]).then(x => x.n >= 2), null);
const monitor = await call('GET', '/api/monitor', null, it);
check('Monitor shows the session as inside the HR portal', monitor.sessions.some(x => x.employee_no === 'P-SUP' && /inside the HR portal/.test(x.device)), null);

// Expiry: a link older than 60 seconds is refused.
r = await sso({ employee_no: 'P-EMP' });
await q(`UPDATE sso_codes SET expires_at = now() - interval '1 second' WHERE code_hash = $1`, [sha(codeOf(r.data.url))]);
s = await useCode(codeOf(r.data.url));
check('a link used after its 60 seconds: refused (401)', s.status === 401, s);
check('a made-up code: refused (401)', (await useCode('x'.repeat(43))).status === 401, null);

// Refusals when the link is asked for.
r = await sso({ employee_no: 'NOBODY' });
check('an unknown employee: 404 unknown_employee', r.status === 404 && r.error?.code === 'unknown_employee', r);
r = await sso({ employee_no: 'P-GONE' });
check('an employee who left (not active): 403 employee_inactive', r.status === 403 && r.error?.code === 'employee_inactive', r);
r = await sso({ employee_no: 'P-OFF' });
check('an employee whose login is switched off: 403 login_disabled', r.status === 403 && r.error?.code === 'login_disabled', r);
check('a wrong mode, theme or return address is refused (400)', (await sso({ employee_no: 'P-EMP', mode: 'popup' })).status === 400 && (await sso({ employee_no: 'P-EMP', theme: 'pink' })).status === 400
  && (await sso({ employee_no: 'P-EMP', return_to: 'https://evil.example/' })).status === 400 && (await sso({ employee_no: 'P-EMP', return_to: '//evil.example' })).status === 400, null);
check('no employee number: 400', (await sso({})).status === 400, null);
// Switched off after the link was made: still refused when it is used.
r = await sso({ employee_no: 'P-EMP2' });
await q('UPDATE employees SET login_disabled = true WHERE id = $1', [P['P-EMP2'].id]);
s = await useCode(codeOf(r.data.url));
check('login switched off between the link and its use: refused (403)', s.status === 403, s);
await q('UPDATE employees SET login_disabled = false WHERE id = $1', [P['P-EMP2'].id]);

// New tab: the usual cookie.
r = await sso({ employee_no: 'P-EMP', mode: 'tab' });
check('a new-tab link goes to /sso (not /embed)', /\/sso#code=/.test(r.data.url) && !/\/embed\//.test(r.data.url), r.data.url);
s = await useCode(codeOf(r.data.url));
const cookie = s.headers.get('set-cookie') || '';
check('new tab: the usual session cookie (HttpOnly, SameSite=Strict), no token in the answer', s.status === 200 && /session=/.test(cookie) && /HttpOnly/i.test(cookie) && /SameSite=Strict/i.test(cookie) && !s.token && s.user.role === 'employee', [s.status, cookie]);
const viaCookie = await fetch(B + '/api/me', { headers: { cookie: cookie.split(';')[0] } }).then(x => x.json());
check('...and the cookie works', viaCookie.employee_no === 'P-EMP', viaCookie.employee_no);

// The portal signs a person out.
r = await v1('/sso/logout', KEY, { method: 'POST', body: { employee_no: 'P-SUP' } });
check('portal logout: the person\'s portal sessions end', r.status === 200 && r.data.sessions_ended >= 1, r);
check('...and their token no longer works (401)', (await call('GET', '/api/me', null, supTk)).status === 401, null);
check('...their own password session is not touched', (await call('GET', '/api/me', null, pwd.token)).status === 200, null);

// ---------- Logging ----------
const calls = await q1('SELECT count(*)::int AS n, count(*) FILTER (WHERE status >= 400)::int AS bad FROM api_calls WHERE key_id = $1', [k.id]);
check('every call with the key is logged, refused ones too', calls.n >= 40 && calls.bad >= 5, calls);
const unknownLogged = await q1(`SELECT count(*)::int AS n FROM api_calls WHERE key_id IS NULL AND error IN ('missing_key', 'invalid_key')`);
check('calls without a valid key are logged too', unknownLogged.n >= 3, unknownLogged);
const log = await call('GET', `/api/api-keys/${k.id}/calls`, null, it);
check('the call log on the page: newest first, path without the query, status, address, time', log.status === 200 && log.total === calls.n && log.calls[0].id > log.calls[1].id
  && log.calls.every(c => !c.path.includes('?') && c.status && c.ip) && log.calls.some(c => c.error === 'range_too_long'), log.calls?.[0]);
check('the log never holds the key', !(await q1(`SELECT 1 FROM api_calls WHERE path LIKE '%te_live_%' OR error LIKE '%te_live_%'`)), null);
list = await call('GET', '/api/api-keys', null, it);
const mine = list.keys.find(x => x.id === k.id);
check('last used: time and address', !!mine.last_used_at && mine.last_used_ip === '198.51.100.20' && mine.calls_24h === calls.n, mine);

// ---------- Rate limit: 60 calls a minute per key ----------
const busy = (await call('POST', '/api/api-keys', { name: 'Busy', scopes: ['employees:read'] }, it)).key;
const burst = await Promise.all(Array.from({ length: 30 }, () => v1('/health', busy)));
for (let i = 0; i < 30; i++) burst.push(await v1('/health', busy));
r = await v1('/health', busy);
check('60 calls in a minute are answered', burst.every(x => x.status === 200), burst.map(x => x.status).filter(x => x !== 200));
check('the 61st: 429 rate_limited with Retry-After', r.status === 429 && r.error?.code === 'rate_limited' && r.headers.get('retry-after') === '60', r.status);
check('other keys are not affected', (await v1('/health', KEY)).status === 200, null);

// ---------- Revoke ----------
r = await sso({ employee_no: 'P-EMP2' });
const e2 = await useCode(codeOf(r.data.url));
r = await call('POST', `/api/api-keys/${k.id}/revoke`, {}, it);
check('revoke: the portal sessions opened with the key end', r.status === 200 && r.sessions_ended >= 1, r);
r = await v1('/health', KEY);
check('a revoked key: 401 key_revoked', r.status === 401 && r.error?.code === 'key_revoked', r);
check('...and the people it signed in are signed out', (await call('GET', '/api/me', null, e2.token)).status === 401, null);
check('Change history: the revoke is recorded', !!(await q1(`SELECT 1 FROM audit_log WHERE action = 'api-key-revoked' AND entity_id = $1`, [k.id])), null);

// ---------- Framing: /embed only for the portal's address ----------
const head = async p => { const x = await fetch(B + p, { redirect: 'manual' }); await x.text(); return x; };
let h = await head('/embed/');
check('no portal address set: /embed may not be framed by anyone', h.status === 200 && /frame-ancestors 'none'/.test(h.headers.get('content-security-policy')) && h.headers.get('x-frame-options') === 'DENY', [h.headers.get('content-security-policy'), h.headers.get('x-frame-options')]);
check('the portal address must be https and only the start of the address', (await call('PUT', '/api/api-keys/portal', { origins: 'http://hr.example.com' }, it)).status === 400
  && (await call('PUT', '/api/api-keys/portal', { origins: 'https://hr.example.com/portal' }, it)).status === 400, null);
r = await call('PUT', '/api/api-keys/portal', { origins: 'https://hr.example.com\nhttp://localhost:5600' }, it);
check('portal address saved (https, or http on this computer for a test)', r.status === 200 && r.origins.length === 2, r);
h = await head('/embed/attendance');
check('with the address set: /embed may be framed by the portal only', /frame-ancestors https:\/\/hr\.example\.com http:\/\/localhost:5600(;|$)/.test(h.headers.get('content-security-policy')) && !h.headers.get('x-frame-options'), h.headers.get('content-security-policy'));
check('...and it is the app (the built page), never stored by caches', (await (await fetch(B + '/embed/attendance')).text()).includes('<div id="root">') && h.headers.get('cache-control') === 'no-store', null);
h = await head('/');
check('every other page still may not be framed', /frame-ancestors 'none'/.test(h.headers.get('content-security-policy')), h.headers.get('content-security-policy'));
h = await head('/api/me');
check('...the API answers too', /frame-ancestors 'none'/.test(h.headers.get('content-security-policy')), null);
h = await head('/attendance?embed=1&theme=dark');
check('?embed=1 moves to the /embed address, keeping the rest', h.status === 302 && h.headers.get('location') === '/embed/attendance?theme=dark', [h.status, h.headers.get('location')]);
check('Change history: the portal address change is recorded', !!(await q1(`SELECT 1 FROM audit_log WHERE entity = 'hr_portal'`)), null);
await call('PUT', '/api/api-keys/portal', { origins: '' }, it);
h = await head('/embed/');
check('address removed: framing is refused again at once', /frame-ancestors 'none'/.test(h.headers.get('content-security-policy')), h.headers.get('content-security-policy'));

// ---------- Documentation ----------
const docs = await fetch(B + '/api/docs');
const docsText = await docs.text();
check('/api/docs: a readable page, no key needed, no script', docs.status === 200 && /text\/html/.test(docs.headers.get('content-type')) && docsText.includes('/api/v1/attendance') && docsText.includes('sso/session') && !/<script/i.test(docsText), docs.status);
const spec = await call('GET', '/api/v1/openapi.json');
check('/api/v1/openapi.json: OpenAPI 3.1 with every endpoint', spec.openapi === '3.1.0' && ['/health', '/employees', '/departments', '/attendance', '/attendance/today', '/summary', '/leave', '/exceptions', '/sso/session', '/sso/logout'].every(p => spec.paths[p]), Object.keys(spec.paths || {}));

// ---------- The normal website is unchanged ----------
const normal = await call('POST', '/api/auth/login', { username: 'P-HR', password: P['P-HR'].temp_password + '-own' });
check('a password login still gives the usual Strict cookie', normal.status === 200 && /SameSite=Strict/i.test(normal.headers.get('set-cookie') || ''), normal.status);

console.log(failed ? `\n${failed} check(s) FAILED` : '\nAll HR portal checks passed');
process.exit(failed ? 1 : 0);
