// The API reference: /api/v1/openapi.json (OpenAPI 3.1, for tools) and /api/docs (the same, as a readable page).
// Both are public: they describe the API and hold no data. The page uses no scripts (the site's CSP allows none).
import { SCOPES, RATE_PER_MIN, CALLS_KEEP_DAYS } from './apikeys.js';
import { MAX_RANGE_DAYS, SSO_SECONDS } from './v1.js';

const page = [
  { name: 'page', in: 'query', description: 'Page number, from 1.', schema: { type: 'integer', minimum: 1, default: 1 } },
  { name: 'per_page', in: 'query', description: 'Rows per page, 1 to 200.', schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } },
];
const p = (name, description, schema = { type: 'string' }, required = false) => ({ name, in: 'query', required, description, schema });
const employeeNo = p('employee_no', 'Only this person (their employee number in the attendance system).');
const departmentId = p('department_id', 'Only this department (id from /departments).', { type: 'integer' });
const date = { type: 'string', format: 'date', example: '2026-12-30' };
const time = { type: ['string', 'null'], format: 'date-time', description: 'Ethiopian time, +03:00', example: '2026-12-30T08:47:12+03:00' };
const personRef = { type: 'object', properties: { id: { type: 'integer' }, employee_no: { type: 'string' }, full_name: { type: 'string' }, department: { type: ['string', 'null'] } } };
const list = (item, extra = {}) => ({
  type: 'object', properties: { ...extra, data: { type: 'array', items: item },
    pagination: { type: 'object', properties: { page: { type: 'integer' }, per_page: { type: 'integer' }, total: { type: 'integer' }, total_pages: { type: 'integer' } } } },
});
const errors = codes => Object.fromEntries(codes.map(c => [c, { $ref: `#/components/responses/E${c}` }]));
const std = ['401', '403', '429'];

const ATTENDANCE_DAY = {
  type: 'object', description: 'One person, one day, exactly as Reports > Monthly activity shows it.',
  properties: {
    date, employee: personRef,
    status: { type: 'string', enum: ['present', 'late', 'half_day', 'absent', 'leave', 'holiday', 'extra', 'not_in', 'off', 'upcoming', 'not_employed', 'no_data'] },
    status_label: { type: 'string', example: 'Late' }, working_day: { type: 'boolean' }, holiday: { type: ['string', 'null'] },
    check_in: time, break_out: time, break_in: time, check_out: time,
    worked_min: { type: 'integer' }, late_min: { type: 'integer' }, early_leave_min: { type: 'integer' }, break_min: { type: 'integer' },
    long_break_min: { type: 'integer', description: 'Minutes the break ran over what is allowed' },
    overtime_min: { type: 'integer' }, overtime_approved_min: { type: 'integer' },
    leave_type: { type: ['string', 'null'] }, leave_part: { type: 'number', description: '0, 0.5 (half a day) or 1' },
    exception: { type: ['object', 'null'], properties: { flag: { type: ['string', 'null'], example: 'missing_out' }, label: { type: ['string', 'null'], example: 'No check-out recorded' },
      status: { type: ['string', 'null'], enum: ['pending', 'under_review', 'held', 'resolved', null] } } },
    set_by_hr: { type: 'boolean', description: 'HR corrected or entered this day' },
    provisional: { type: 'boolean', description: 'Not stored yet: worked out now with the same rules (it may still change)' },
  },
};
const EXAMPLE_DAY = {
  date: '2026-12-30', employee: { id: 12, employee_no: '1042', full_name: 'Hana Tesfaye', department: 'Sales' },
  status: 'late', status_label: 'Late', working_day: true, holiday: null,
  check_in: '2026-12-30T09:05:41+03:00', break_out: '2026-12-30T12:31:02+03:00', break_in: '2026-12-30T13:29:55+03:00', check_out: '2026-12-30T17:36:10+03:00',
  worked_min: 451, late_min: 20, early_leave_min: 0, break_min: 59, long_break_min: 0, overtime_min: 0, overtime_approved_min: 0,
  leave_type: null, leave_part: 0, exception: null, set_by_hr: false, provisional: false,
};

export function spec(base) {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Trade Ethiopia Attendance API', version: '1',
      description: `Read-only access to the attendance system for other company systems (the HR portal), plus single sign-on.\n\n`
        + `Server to server only: send the API key as \`Authorization: Bearer te_live_…\`. Keys are made by IT (attendance system → IT → API keys). `
        + `At most ${RATE_PER_MIN} calls a minute per key (HTTP 429 after that). Every call is logged for ${CALLS_KEEP_DAYS} days. `
        + `Times are ISO 8601 in Ethiopian time (+03:00); dates are YYYY-MM-DD. Errors: \`{ "error": { "code": "…", "message": "…" } }\`.`,
    },
    servers: [{ url: `${base}/api/v1` }],
    security: [{ apiKey: [] }],
    components: {
      securitySchemes: { apiKey: { type: 'http', scheme: 'bearer', bearerFormat: 'te_live_…', description: `Scopes: ${Object.entries(SCOPES).map(([k, v]) => `${k} (${v})`).join('; ')}` } },
      schemas: {
        Error: { type: 'object', properties: { error: { type: 'object', properties: { code: { type: 'string' }, message: { type: 'string' } } } } },
        AttendanceDay: ATTENDANCE_DAY,
      },
      responses: {
        E400: { description: 'A parameter is wrong (invalid_parameter, range_too_long, invalid_json)', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' }, example: { error: { code: 'invalid_parameter', message: 'from must be a date written YYYY-MM-DD.' } } } } },
        E401: { description: 'No key, unknown key or revoked key (missing_key, invalid_key, key_revoked)', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' }, example: { error: { code: 'key_revoked', message: 'This API key was revoked. Ask IT for a new one.' } } } } },
        E403: { description: 'The key may not do this, or not from this address, or the call came from a web page (missing_scope, ip_not_allowed, browser_not_allowed)', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' }, example: { error: { code: 'missing_scope', message: 'This key may not do this: it needs the scope "leave:read". Ask IT to make a key with it.' } } } } },
        E404: { description: 'No such employee or address (unknown_employee, not_found)', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
        E429: { description: `More than ${RATE_PER_MIN} calls in a minute (rate_limited). Wait for the time in Retry-After.`, content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
      },
    },
    paths: {
      '/health': { get: { summary: 'Check the connection and the key', description: 'Any valid key. Shows the key\'s name and scopes, so the portal team can test a new key.', 'x-scope': 'any',
        responses: { 200: { description: 'OK', content: { 'application/json': { example: { data: { status: 'ok', api_version: '1', time: '2026-12-30T10:15:00+03:00', database: 'ok', key: { name: 'HR portal', prefix: 'te_live_Ab12Cd', scopes: ['employees:read', 'sso:create'] } } } } } }, ...errors(std) } } },
      '/employees': { get: { summary: 'Employees', 'x-scope': 'employees:read', parameters: [p('active', 'true (default), false or all', { type: 'string', enum: ['true', 'false', 'all'] }), departmentId, employeeNo, p('search', 'Part of a name or employee number'), ...page],
        responses: { 200: { description: 'OK', content: { 'application/json': { schema: list({ type: 'object' }), example: { data: [{ id: 12, employee_no: '1042', full_name: 'Hana Tesfaye', email: 'hana@example.com', phone: '+251911000000', job_title: 'Sales officer', role: 'employee', department: { id: 3, name: 'Sales' }, active: true, employment_status: 'permanent', hire_date: '2024-03-01', left_on: null, attendance_tracked: true }], pagination: { page: 1, per_page: 50, total: 1, total_pages: 1 } } } } }, ...errors(['400', '404', ...std]) } } },
      '/departments': { get: { summary: 'Departments', 'x-scope': 'employees:read', parameters: page,
        responses: { 200: { description: 'OK', content: { 'application/json': { example: { data: [{ id: 3, name: 'Sales', supervisor: { employee_no: '1007', full_name: 'Sara Kebede' }, active_employees: 9 }], pagination: { page: 1, per_page: 50, total: 1, total_pages: 1 } } } } }, ...errors(std) } } },
      '/attendance': { get: { summary: 'Attendance, day by day', description: `One row per person per day for a range of at most ${MAX_RANGE_DAYS} days, in the order person, then date. Every calendar day is listed (days off and holidays too), as in Reports > Monthly activity.`, 'x-scope': 'attendance:read',
        parameters: [p('from', 'First day', date, true), p('to', `Last day (at most ${MAX_RANGE_DAYS} days after from)`, date, true), departmentId, employeeNo, ...page],
        responses: { 200: { description: 'OK', content: { 'application/json': { schema: list({ $ref: '#/components/schemas/AttendanceDay' }, { from: date, to: date }), example: { from: '2026-12-30', to: '2026-12-30', data: [EXAMPLE_DAY], pagination: { page: 1, per_page: 50, total: 1, total_pages: 1 } } } } }, ...errors(['400', '404', ...std]) } } },
      '/attendance/today': { get: { summary: 'Attendance today', description: 'Today for everyone, with counts per status.', 'x-scope': 'attendance:read', parameters: [departmentId, employeeNo, ...page],
        responses: { 200: { description: 'OK', content: { 'application/json': { example: { date: '2026-12-30', counts: { present: 14, late: 3, not_in: 2, leave: 1 }, data: [EXAMPLE_DAY], pagination: { page: 1, per_page: 50, total: 20, total_pages: 1 } } } } }, ...errors(['404', ...std]) } } },
      '/summary': { get: { summary: 'Monthly summary', description: 'The figures of Reports > Monthly activity, one entry per person.', 'x-scope': 'reports:read', parameters: [p('month', 'YYYY-MM (default: this month)', { type: 'string', example: '2026-12' }), departmentId, employeeNo, ...page],
        responses: { 200: { description: 'OK', content: { 'application/json': { example: { month: '2026-12', from: '2026-12-01', to: '2026-12-31', until: '2026-12-30', data: [{ employee: { id: 12, employee_no: '1042', full_name: 'Hana Tesfaye', department: 'Sales' }, totals: { scheduled_days: 25, present_days: 23, late_days: 3, absent_days: 1, leave_days: 1, worked_min: 10950, late_min: 64, long_breaks: 1 }, attention: ['Late 3 times'] }], pagination: { page: 1, per_page: 50, total: 1, total_pages: 1 } } } } }, ...errors(['400', '404', ...std]) } } },
      '/leave': { get: { summary: 'Leave requests', 'x-scope': 'leave:read', parameters: [p('from', 'Requests that end on or after this day', date), p('to', 'Requests that start on or before this day', date), p('status', 'pending, approved, rejected, cancelled or all (default)'), employeeNo, ...page],
        responses: { 200: { description: 'OK', content: { 'application/json': { example: { data: [{ id: 88, employee: { id: 12, employee_no: '1042', full_name: 'Hana Tesfaye', department: 'Sales' }, type: 'Annual leave', paid: true, start_date: '2027-01-05', end_date: '2027-01-07', half_day: null, days: 3, status: 'approved', requested_at: '2026-12-20T09:12:00+03:00', decided_at: '2026-12-21T10:01:00+03:00' }], pagination: { page: 1, per_page: 50, total: 1, total_pages: 1 } } } } }, ...errors(['400', '404', ...std]) } } },
      '/exceptions': { get: { summary: 'Attendance exceptions', description: 'Days HR checks: missing punches, conflicting punches, unusual days.', 'x-scope': 'exceptions:read', parameters: [p('from', 'From this day', date), p('to', 'Until this day', date), p('status', 'open, review, held, resolved or all (default)'), p('kind', 'missing_in, missing_out, missing_break_out, missing_break_in, missing_break, conflicting_punches, unscheduled, field, long_day, short_day, night_punch'), employeeNo, ...page],
        responses: { 200: { description: 'OK', content: { 'application/json': { example: { data: [{ id: 501, date: '2026-12-29', employee: { id: 12, employee_no: '1042', full_name: 'Hana Tesfaye', department: 'Sales' }, kind: 'missing_out', label: 'Missing check-out', category: 'missing', status: 'open', origin: 'detected', detected_at: '2026-12-29T18:40:00+03:00', resolved_at: null, resolution: null }], pagination: { page: 1, per_page: 50, total: 1, total_pages: 1 } } } } }, ...errors(['400', '404', ...std]) } } },
      '/sso/session': { post: { summary: 'Single sign-on link', description: `The portal's SERVER asks for a link for one of its signed-in users. The link works once, within ${SSO_SECONDS} seconds, and logs that employee in to the attendance system with the role they have THERE. mode "embed" = for the iframe inside the portal; "tab" = for a new browser tab. Refused for unknown, inactive or login-off employees.`, 'x-scope': 'sso:create',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['employee_no'], properties: { employee_no: { type: 'string' }, mode: { type: 'string', enum: ['embed', 'tab'], default: 'embed' }, theme: { type: 'string', enum: ['light', 'dark'] }, return_to: { type: 'string', description: 'A page to open, e.g. /attendance' } } }, example: { employee_no: '1042', mode: 'embed', theme: 'light' } } } },
        responses: { 200: { description: 'OK', content: { 'application/json': { example: { data: { url: `${base}/embed/sso?theme=light#code=Q2x…`, mode: 'embed', expires_in: SSO_SECONDS, expires_at: '2026-12-30T10:16:00+03:00', employee: { employee_no: '1042', full_name: 'Hana Tesfaye' } } } } } }, ...errors(['400', '404', ...std]) } } },
      '/sso/logout': { post: { summary: 'Sign a person out', description: 'Ends every session the portal opened for this person (for example when they log out of the portal).', 'x-scope': 'sso:create',
        requestBody: { required: true, content: { 'application/json': { example: { employee_no: '1042' } } } },
        responses: { 200: { description: 'OK', content: { 'application/json': { example: { data: { employee_no: '1042', sessions_ended: 1 } } } } }, ...errors(['400', '404', ...std]) } } },
    },
  };
}

// ---------- the readable page ----------
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const curlFor = (base, method, path, op) => {
  const qs = (op.parameters || []).filter(x => x.required).map(x => `${x.name}=${x.schema?.example || (x.schema?.format === 'date' ? '2026-12-01' : '…')}`).join('&');
  const body = op.requestBody?.content?.['application/json']?.example;
  return `curl ${method === 'post' ? '-X POST ' : ''}"${base}/api/v1${path}${qs ? '?' + qs : ''}" \\\n  -H "Authorization: Bearer $ATTENDANCE_API_KEY"${body ? ` \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify(body)}'` : ''}`;
};
export function docsHtml(base) {
  const s = spec(base);
  const ops = Object.entries(s.paths).flatMap(([path, m]) => Object.entries(m).map(([method, op]) => ({ path, method, op })));
  const section = ({ path, method, op }) => {
    const id = (method + path).replace(/[^a-z0-9]+/gi, '-');
    const params = op.parameters || [];
    const ok = op.responses?.[200]?.content?.['application/json']?.example;
    const errs = Object.keys(op.responses || {}).filter(c => c !== '200');
    return `<section id="${id}">
  <h2><span class="m ${method}">${method.toUpperCase()}</span> <code>/api/v1${esc(path)}</code></h2>
  <p class="sum">${esc(op.summary)} · scope <code>${esc(op['x-scope'])}</code></p>
  ${op.description ? `<p>${esc(op.description)}</p>` : ''}
  ${params.length ? `<table><thead><tr><th>Parameter</th><th>Required</th><th>Meaning</th></tr></thead><tbody>${params.map(x => `<tr><td><code>${esc(x.name)}</code></td><td>${x.required ? 'yes' : ''}</td><td>${esc(x.description)}</td></tr>`).join('')}</tbody></table>` : ''}
  ${op.requestBody ? `<h3>Body</h3><pre>${esc(JSON.stringify(op.requestBody.content['application/json'].example, null, 2))}</pre>` : ''}
  <h3>Example</h3><pre>${esc(curlFor(base, method, path, op))}</pre>
  ${ok ? `<h3>Answer</h3><pre>${esc(JSON.stringify(ok, null, 2))}</pre>` : ''}
  ${errs.length ? `<p class="errs">Errors: ${errs.map(c => `<a href="#errors">${c}</a>`).join(' · ')}</p>` : ''}
</section>`;
  };
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Attendance API v1 · Trade Ethiopia</title><link rel="icon" href="/favicon.ico">
<style>
:root{--bg:#f6f5f1;--card:#fff;--ink:#1c2321;--soft:#5d6764;--line:#e3e1da;--acc:#0f6b4f;--code:#f1efe8}
@media (prefers-color-scheme:dark){:root{--bg:#121816;--card:#1a211f;--ink:#e8ece9;--soft:#9aa5a1;--line:#2b3431;--acc:#4cc79a;--code:#232c29}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}
.wrap{display:grid;grid-template-columns:250px 1fr;max-width:1200px;margin:0 auto}
nav{position:sticky;top:0;align-self:start;height:100vh;overflow:auto;padding:24px 16px;border-right:1px solid var(--line)}
nav a{display:block;color:var(--ink);text-decoration:none;padding:4px 8px;border-radius:6px;font-size:14px}nav a:hover{background:var(--code)}
nav h4{margin:16px 8px 4px;font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--soft)}
main{padding:28px 36px 80px;min-width:0}h1{margin:0 0 4px;font-size:28px}section{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:18px 22px;margin:18px 0}
h2{font-size:18px;margin:0 0 6px;display:flex;gap:10px;align-items:center;flex-wrap:wrap}h3{font-size:13px;text-transform:uppercase;letter-spacing:.05em;color:var(--soft);margin:16px 0 6px}
.m{font:600 12px/1 ui-monospace,monospace;padding:5px 8px;border-radius:6px;color:#fff}.m.get{background:#2f6fb2}.m.post{background:#0f6b4f}
code,pre{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:13px}code{background:var(--code);padding:1px 5px;border-radius:4px}
pre{background:var(--code);padding:12px 14px;border-radius:8px;overflow:auto;margin:0}table{border-collapse:collapse;width:100%;font-size:14px}
th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);vertical-align:top}.sum{color:var(--soft);margin:0 0 8px}.errs{font-size:13px;color:var(--soft)}
a{color:var(--acc)}.lead{color:var(--soft);max-width:70ch}
@media (max-width:820px){.wrap{grid-template-columns:1fr}nav{position:static;height:auto;border-right:0;border-bottom:1px solid var(--line)}main{padding:20px 16px}}
</style></head><body><div class="wrap">
<nav aria-label="Contents"><strong>Attendance API v1</strong>
<h4>Start</h4><a href="#start">Keys and calls</a><a href="#errors">Errors</a><a href="#sso">Single sign-on</a><a href="/api/v1/openapi.json">OpenAPI file</a>
<h4>Endpoints</h4>${ops.map(o => `<a href="#${(o.method + o.path).replace(/[^a-z0-9]+/gi, '-')}">${o.method.toUpperCase()} ${esc(o.path)}</a>`).join('')}
</nav>
<main>
<h1>Attendance API v1</h1>
<p class="lead">Read-only data from the Trade Ethiopia attendance system for other company systems (the HR portal), plus single sign-on into the attendance screens. The full guide, with JavaScript and PHP examples, is docs/HR-PORTAL-INTEGRATION.md in the attendance system's repository.</p>
<section id="start"><h2>Keys and calls</h2>
<ul>
<li>Base address: <code>${esc(base)}/api/v1</code></li>
<li>Send the key on every call: <code>Authorization: Bearer te_live_…</code>. IT makes keys in the attendance system (IT → API keys) and shows each key once.</li>
<li><strong>From your server only.</strong> Calls from a web page are refused (<code>browser_not_allowed</code>); the key must never reach a browser.</li>
<li>At most <strong>${RATE_PER_MIN} calls a minute</strong> per key; then <code>429</code> with <code>Retry-After</code>. Every call is logged for ${CALLS_KEEP_DAYS} days.</li>
<li>Times: ISO 8601, Ethiopian time, e.g. <code>2026-12-30T08:47:12+03:00</code>. Dates: <code>YYYY-MM-DD</code>.</li>
<li>Lists: <code>?page=</code> and <code>?per_page=</code> (1–200, default 50); the answer has <code>pagination.total</code> and <code>total_pages</code>.</li>
</ul>
<h3>Scopes</h3><table><tbody>${Object.entries(SCOPES).map(([k, v]) => `<tr><td><code>${k}</code></td><td>${esc(v)}</td></tr>`).join('')}</tbody></table>
</section>
<section id="errors"><h2>Errors</h2><pre>{ "error": { "code": "missing_scope", "message": "…" } }</pre>
<table><thead><tr><th>HTTP</th><th>code</th><th>Meaning</th></tr></thead><tbody>
<tr><td>400</td><td><code>invalid_parameter</code>, <code>range_too_long</code>, <code>invalid_json</code></td><td>A parameter is wrong; the message says which.</td></tr>
<tr><td>401</td><td><code>missing_key</code>, <code>invalid_key</code>, <code>key_revoked</code></td><td>No key, an unknown key, or a revoked key.</td></tr>
<tr><td>403</td><td><code>missing_scope</code>, <code>ip_not_allowed</code>, <code>browser_not_allowed</code></td><td>The key may not do this, not from this address, or the call came from a web page.</td></tr>
<tr><td>403</td><td><code>employee_inactive</code>, <code>login_disabled</code></td><td>Single sign-on refused for this person.</td></tr>
<tr><td>404</td><td><code>unknown_employee</code>, <code>not_found</code></td><td>No such employee number, or no such address.</td></tr>
<tr><td>429</td><td><code>rate_limited</code></td><td>More than ${RATE_PER_MIN} calls in a minute.</td></tr>
<tr><td>500</td><td><code>internal_error</code></td><td>A problem on the attendance server. Try again; if it persists, tell IT.</td></tr>
</tbody></table></section>
<section id="sso"><h2>Single sign-on</h2>
<ol><li>The person is signed in to the portal. The portal's <strong>server</strong> calls <code>POST /api/v1/sso/session</code> with their <code>employee_no</code> (key with <code>sso:create</code>).</li>
<li>The answer's <code>url</code> works <strong>once, within ${SSO_SECONDS} seconds</strong>. Put it in the iframe (<code>mode: "embed"</code>) or open it in a new tab (<code>mode: "tab"</code>) straight away; never store it.</li>
<li>The attendance system logs the person in with the role they have in the attendance system.</li></ol>
<pre>${esc(`<iframe src="URL_FROM_SSO_SESSION" title="Attendance"
        style="width:100%;height:100vh;border:0" allow="geolocation"></iframe>`)}</pre>
<p>Inside the portal the attendance screens send messages to the page around them: <code>{ type: "te:ready" }</code>, <code>{ type: "te:session-expired" }</code> (ask your server for a new link and reload the iframe) and <code>{ type: "te:logout" }</code>.</p>
<p>The iframe works only after IT has entered the portal's address (IT → API keys → HR portal address); until then browsers refuse to show the attendance system inside another site.</p>
</section>
${ops.map(section).join('\n')}
</main></div></body></html>`;
}
