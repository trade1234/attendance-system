// The read-only API for other company systems (first of all the HR portal): /api/v1.
//
// - Server to server only: an API key (apikeys.js) in "Authorization: Bearer te_live_…". No cookies, no CORS
//   headers, and calls from a web page on another site are refused, so a key is never usable from a browser.
// - Read-only, apart from single sign-on links (sso:create), which let the portal open the attendance screens for
//   one of its signed-in users.
// - Every figure comes from the same code as the screens: attendance and summaries from monthReport.js (the
//   Reports page), so the API and the app always agree.
// - Times are ISO 8601 in Ethiopian time (+03:00); dates are YYYY-MM-DD. Lists are paged.
// - Errors: { "error": { "code": "missing_scope", "message": "…" } }.
// The portal team's guide: docs/HR-PORTAL-INTEGRATION.md; the reference: /api/docs (openapi.js).
import express, { Router } from 'express';
import crypto from 'node:crypto';
import { q, q1 } from './db.js';
import { audit, isDate, today, daysBetween } from './util.js';
import { ApiError, checkKey, logCall, cleanIp } from './apikeys.js';
import { monthReport, peopleInRange, daysFor, isMonth, DAY_LABEL, FLAG_LABEL } from './monthReport.js';
import { KINDS } from './exceptions.js';

export const v1 = Router();
export const MAX_RANGE_DAYS = 93;
export const SSO_SECONDS = 60;
const PER_PAGE = 50, MAX_PER_PAGE = 200;

// 2026-12-30T08:05:00.000Z -> "2026-12-30T11:05:00+03:00"
export const iso = t => t == null ? null : new Date(new Date(t).getTime() + 3 * 36e5).toISOString().slice(0, 19) + '+03:00';
const bad = (message, code = 'invalid_parameter') => new ApiError(400, code, message);

// One endpoint: check the key and its scope, answer, and log the call before the answer goes out.
const handle = (scope, fn) => async (req, res, next) => {
  req.startedAt ||= Date.now();
  try {
    await checkKey(req, scope);
    const body = await fn(req);
    await logCall(req, 200);
    res.json(body);
  } catch (e) { next(e); }
};

// ?page=2&per_page=100
function paging(query) {
  const page = query.page == null ? 1 : Number(query.page), perPage = query.per_page == null ? PER_PAGE : Number(query.per_page);
  if (!Number.isInteger(page) || page < 1) throw bad('page must be a whole number from 1.');
  if (!Number.isInteger(perPage) || perPage < 1 || perPage > MAX_PER_PAGE) throw bad(`per_page must be a whole number from 1 to ${MAX_PER_PAGE}.`);
  return { page, perPage, offset: (page - 1) * perPage };
}
// The total comes with each row (count(*) OVER ()); a page past the end has no rows, so ask once more for one row.
async function totalOf(rows, sql, args, p) {
  if (rows[0]) return +rows[0].total;
  if (p.offset === 0) return 0;
  const first = await q(sql, [...args, 1, 0]);
  return first[0] ? +first[0].total : 0;
}
const paged = (data, total, p, extra = {}) => ({ ...extra, data, pagination: { page: p.page, per_page: p.perPage, total, total_pages: Math.max(1, Math.ceil(total / p.perPage)) } });

// Optional filters shared by several endpoints.
async function employeeFilter(query) {
  if (query.employee_no == null || query.employee_no === '') return null;
  const e = await q1('SELECT id FROM employees WHERE lower(employee_no) = lower($1)', [String(query.employee_no).trim()]);
  if (!e) throw new ApiError(404, 'unknown_employee', `No employee has the employee number "${query.employee_no}".`);
  return e.id;
}
function departmentFilter(query) {
  if (query.department_id == null || query.department_id === '') return null;
  if (!/^\d{1,9}$/.test(String(query.department_id))) throw bad('department_id must be a number (see /api/v1/departments).');
  return +query.department_id;
}
function dateParam(query, name, { required = false } = {}) {
  const v = query[name];
  if (v == null || v === '') { if (required) throw bad(`${name} is required (YYYY-MM-DD).`); return null; }
  if (!isDate(String(v))) throw bad(`${name} must be a date written YYYY-MM-DD.`);
  return String(v);
}
const person = r => ({ id: r.employee_id ?? r.id, employee_no: r.employee_no, full_name: r.full_name, department: r.department ?? null });

// ---------- health ----------
v1.get('/health', handle(null, async req => {
  await q1('SELECT 1');
  const k = req.apiKey;
  return { data: { status: 'ok', api_version: '1', time: iso(new Date()), database: 'ok', key: { name: k.name, prefix: k.prefix, scopes: k.scopes } } };
}));

// ---------- employees and departments ----------
const ACTIVE = { true: true, false: false, all: null };
v1.get('/employees', handle('employees:read', async req => {
  const p = paging(req.query), dept = departmentFilter(req.query), emp = await employeeFilter(req.query);
  const active = req.query.active == null ? true : ACTIVE[String(req.query.active)];
  if (active === undefined) throw bad('active must be true, false or all.');
  const search = req.query.search ? String(req.query.search).trim().slice(0, 100) : null;
  const rows = await q(`SELECT e.id, e.employee_no, e.full_name, e.email, e.phone, e.job_title, e.role, e.active, e.employment_status,
      e.hire_date, e.left_on, e.track_attendance, e.department_id, d.name AS department, count(*) OVER () AS total
    FROM employees e LEFT JOIN departments d ON d.id = e.department_id
    WHERE ($1::boolean IS NULL OR e.active = $1) AND ($2::int IS NULL OR e.department_id = $2) AND ($3::int IS NULL OR e.id = $3)
      AND ($4::text IS NULL OR e.full_name ILIKE '%' || $4 || '%' OR e.employee_no ILIKE '%' || $4 || '%')
    ORDER BY e.full_name, e.id LIMIT $5 OFFSET $6`, [active, dept, emp, search, p.perPage, p.offset]);
  const total = rows[0] ? +rows[0].total : (await q1(`SELECT count(*)::int AS n FROM employees e WHERE ($1::boolean IS NULL OR e.active = $1)
      AND ($2::int IS NULL OR e.department_id = $2) AND ($3::int IS NULL OR e.id = $3)
      AND ($4::text IS NULL OR e.full_name ILIKE '%' || $4 || '%' OR e.employee_no ILIKE '%' || $4 || '%')`, [active, dept, emp, search])).n;
  return paged(rows.map(e => ({
    id: e.id, employee_no: e.employee_no, full_name: e.full_name, email: e.email, phone: e.phone, job_title: e.job_title,
    role: e.role, department: e.department_id ? { id: e.department_id, name: e.department } : null,
    active: e.active, employment_status: e.employment_status, hire_date: e.hire_date, left_on: e.left_on, attendance_tracked: e.track_attendance,
  })), total, p);
}));
v1.get('/departments', handle('employees:read', async req => {
  const p = paging(req.query);
  const rows = await q(`SELECT d.id, d.name, s.employee_no AS sup_no, s.full_name AS sup_name,
      (SELECT count(*)::int FROM employees e WHERE e.department_id = d.id AND e.active) AS active_employees, count(*) OVER () AS total
    FROM departments d LEFT JOIN employees s ON s.id = d.supervisor_id ORDER BY d.name LIMIT $1 OFFSET $2`, [p.perPage, p.offset]);
  const total = rows[0] ? +rows[0].total : (await q1('SELECT count(*)::int AS n FROM departments')).n;
  return paged(rows.map(d => ({ id: d.id, name: d.name, supervisor: d.sup_no ? { employee_no: d.sup_no, full_name: d.sup_name } : null, active_employees: d.active_employees })), total, p);
}));

// ---------- attendance, day by day ----------
// One row per person per day, exactly as Reports > Monthly activity shows it. `provisional` = a past working day the
// scheduler has not stored yet, worked out now with the same rules (nothing is saved by reading).
export const dayRow = (e, d) => ({
  date: d.date, employee: person({ ...e, employee_id: e.id }),
  status: d.status, status_label: DAY_LABEL[d.status] || d.status, working_day: d.working, holiday: d.holiday,
  check_in: iso(d.check_in), break_out: iso(d.break_out), break_in: iso(d.break_in), check_out: iso(d.check_out),
  worked_min: d.worked_min, late_min: d.late_min, early_leave_min: d.early_min, break_min: d.break_min, long_break_min: d.long_break_min,
  overtime_min: d.overtime_min, overtime_approved_min: d.overtime_ok_min, leave_type: d.leave_type, leave_part: d.leave_part,
  exception: d.flag || d.exception_status
    ? { flag: d.flag, label: d.flag ? FLAG_LABEL[d.flag] || d.flag : null, status: d.exception_status } : null,
  set_by_hr: d.manual, provisional: d.worked_out,
});
// Pages through person-days without working out everyone: each person has one row per day of the range.
async function attendancePage(from, to, query, p) {
  const emps = await peopleInRange(null, { from, to, departmentId: departmentFilter(query), employeeId: await employeeFilter(query) });
  const perPerson = daysBetween(from, to) + 1, total = emps.length * perPerson;
  const firstEmp = Math.floor(p.offset / perPerson), lastEmp = Math.floor((p.offset + p.perPage - 1) / perPerson);
  const some = await daysFor(emps.slice(firstEmp, lastEmp + 1), from, to);
  const rows = some.flatMap(({ employee, days }) => days.map(d => dayRow(employee, d)));
  const skip = p.offset - firstEmp * perPerson;
  return { rows: rows.slice(skip, skip + p.perPage), total };
}
v1.get('/attendance', handle('attendance:read', async req => {
  const from = dateParam(req.query, 'from', { required: true }), to = dateParam(req.query, 'to', { required: true });
  if (to < from) throw bad('to must be on or after from.');
  if (daysBetween(from, to) + 1 > MAX_RANGE_DAYS) throw bad(`At most ${MAX_RANGE_DAYS} days at a time. Ask for the rest in another call.`, 'range_too_long');
  const p = paging(req.query);
  const { rows, total } = await attendancePage(from, to, req.query, p);
  return paged(rows, total, p, { from, to });
}));
v1.get('/attendance/today', handle('attendance:read', async req => {
  const p = paging(req.query), day = today();
  const emps = await peopleInRange(null, { from: day, to: day, departmentId: departmentFilter(req.query), employeeId: await employeeFilter(req.query) });
  const all = (await daysFor(emps, day, day)).map(({ employee, days }) => dayRow(employee, days[0]));
  const counts = {};
  for (const r of all) counts[r.status] = (counts[r.status] || 0) + 1;
  return paged(all.slice(p.offset, p.offset + p.perPage), all.length, p, { date: day, counts });
}));

// ---------- monthly summary (Reports > Monthly activity) ----------
v1.get('/summary', handle('reports:read', async req => {
  const month = req.query.month == null ? today().slice(0, 7) : String(req.query.month);
  if (!isMonth(month)) throw bad('month must be written YYYY-MM.');
  const p = paging(req.query);
  const r = await monthReport(null, { month, department_id: departmentFilter(req.query), employee_id: await employeeFilter(req.query) });
  const rows = r.people.map(x => ({ employee: person({ ...x.employee, employee_id: x.employee.id }), totals: x.totals, attention: x.attention.map(a => a.text) }));
  return paged(rows.slice(p.offset, p.offset + p.perPage), rows.length, p, { month: r.month, from: r.from, to: r.to, until: r.until });
}));

// ---------- leave ----------
const LEAVE_STATUS = ['pending', 'approved', 'rejected', 'cancelled'];
v1.get('/leave', handle('leave:read', async req => {
  const p = paging(req.query), from = dateParam(req.query, 'from'), to = dateParam(req.query, 'to'), emp = await employeeFilter(req.query);
  const status = req.query.status == null || req.query.status === 'all' ? null : String(req.query.status);
  if (status && !LEAVE_STATUS.includes(status)) throw bad(`status must be ${LEAVE_STATUS.join(', ')} or all.`);
  const sql = `SELECT r.id, r.employee_id, e.employee_no, e.full_name, d.name AS department, t.name AS type, t.paid,
      r.start_date, r.end_date, r.half, r.days, r.status, r.created_at, r.decided_at, count(*) OVER () AS total
    FROM leave_requests r JOIN leave_types t ON t.id = r.leave_type_id JOIN employees e ON e.id = r.employee_id
      LEFT JOIN departments d ON d.id = e.department_id
    WHERE ($1::date IS NULL OR r.end_date >= $1) AND ($2::date IS NULL OR r.start_date <= $2)
      AND ($3::text IS NULL OR r.status = $3) AND ($4::int IS NULL OR r.employee_id = $4)
    ORDER BY r.start_date DESC, r.id DESC LIMIT $5 OFFSET $6`;
  const args = [from, to, status, emp];
  const rows = await q(sql, [...args, p.perPage, p.offset]);
  const total = await totalOf(rows, sql, args, p);
  return paged(rows.map(r => ({
    id: r.id, employee: person(r), type: r.type, paid: r.paid, start_date: r.start_date, end_date: r.end_date,
    half_day: r.half, days: r.days, status: r.status, requested_at: iso(r.created_at), decided_at: iso(r.decided_at),
  })), total, p);
}));

// ---------- exceptions ----------
const EXC_STATUS = ['open', 'review', 'held', 'resolved'];
v1.get('/exceptions', handle('exceptions:read', async req => {
  const p = paging(req.query), from = dateParam(req.query, 'from'), to = dateParam(req.query, 'to'), emp = await employeeFilter(req.query);
  const status = req.query.status == null || req.query.status === 'all' ? null : String(req.query.status);
  if (status && !EXC_STATUS.includes(status)) throw bad(`status must be ${EXC_STATUS.join(', ')} or all.`);
  const kind = req.query.kind == null || req.query.kind === '' ? null : String(req.query.kind);
  if (kind && !KINDS[kind]) throw bad(`kind must be one of: ${Object.keys(KINDS).join(', ')}.`);
  const sql = `SELECT x.id, x.employee_id, e.employee_no, e.full_name, d.name AS department, x.date, x.kind, x.status, x.origin,
      x.detected_at, x.resolved_at, x.resolution, count(*) OVER () AS total
    FROM attendance_exceptions x JOIN employees e ON e.id = x.employee_id LEFT JOIN departments d ON d.id = e.department_id
    WHERE ($1::date IS NULL OR x.date >= $1) AND ($2::date IS NULL OR x.date <= $2)
      AND ($3::text IS NULL OR x.status = $3) AND ($4::int IS NULL OR x.employee_id = $4) AND ($5::text IS NULL OR x.kind = $5)
    ORDER BY x.date DESC, x.id DESC LIMIT $6 OFFSET $7`;
  const args = [from, to, status, emp, kind];
  const rows = await q(sql, [...args, p.perPage, p.offset]);
  const total = await totalOf(rows, sql, args, p);
  return paged(rows.map(x => ({
    id: x.id, date: x.date, employee: person(x), kind: x.kind, label: KINDS[x.kind]?.label || x.kind, category: KINDS[x.kind]?.category || null,
    status: x.status, origin: x.origin, detected_at: iso(x.detected_at), resolved_at: iso(x.resolved_at), resolution: x.resolution,
  })), total, p);
}));

// ---------- single sign-on (sso:create) ----------
// The portal's SERVER asks for a link for one of its signed-in users; the user's browser opens it (in an iframe, or in
// a new tab) within 60 seconds, and is then logged in to the attendance system as that employee, with the role the
// employee has HERE. The code is in the part after "#", which browsers never send to any server or write into logs.
const THEMES = ['light', 'dark'];
const RETURN_TO = /^\/(?!\/)[A-Za-z0-9\-._~/?=&%]{0,199}$/;
export const publicBase = req => (process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '') || `${req.protocol}://${req.get('host')}`;
async function ssoEmployee(body) {
  const no = typeof body.employee_no === 'string' || typeof body.employee_no === 'number' ? String(body.employee_no).trim() : '';
  if (!no || no.length > 100) throw bad('employee_no is required: the employee number of the person in the attendance system.');
  const e = await q1('SELECT id, employee_no, full_name, active, login_disabled FROM employees WHERE lower(employee_no) = lower($1)', [no]);
  if (!e) throw new ApiError(404, 'unknown_employee', `No employee has the employee number "${no}".`);
  return e;
}
v1.post('/sso/session', express.json({ limit: '10kb' }), handle('sso:create', async req => {
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  const mode = b.mode == null ? 'embed' : String(b.mode);
  if (!['embed', 'tab'].includes(mode)) throw bad('mode must be "embed" (inside the portal) or "tab" (a new browser tab).');
  const theme = b.theme == null ? null : String(b.theme);
  if (theme && !THEMES.includes(theme)) throw bad('theme must be light or dark.');
  const returnTo = b.return_to == null || b.return_to === '' ? null : String(b.return_to);
  if (returnTo && !RETURN_TO.test(returnTo)) throw bad('return_to must be a path of the attendance system, for example /attendance.');
  const e = await ssoEmployee(b);
  if (!e.active) throw new ApiError(403, 'employee_inactive', 'This person no longer works here (not active in the attendance system).');
  if (e.login_disabled) throw new ApiError(403, 'login_disabled', 'This person\'s login is switched off in the attendance system. Ask IT.');
  const code = crypto.randomBytes(32).toString('base64url');
  const row = await q1(`INSERT INTO sso_codes (code_hash, employee_id, key_id, mode, return_to, expires_at)
    VALUES ($1,$2,$3,$4,$5, now() + make_interval(secs => $6)) RETURNING expires_at`,
  [crypto.createHash('sha256').update(code).digest('hex'), e.id, req.apiKey.id, mode, returnTo, SSO_SECONDS]);
  await audit(null, 'sso-link-created', 'employee', e.id, null, { api_key: req.apiKey.name, key_prefix: req.apiKey.prefix, mode, ip: cleanIp(req.ip) });
  const url = `${publicBase(req)}${mode === 'embed' ? '/embed/sso' : '/sso'}${theme ? `?theme=${theme}` : ''}#code=${code}`;
  return { data: { url, mode, expires_in: SSO_SECONDS, expires_at: iso(row.expires_at), employee: { employee_no: e.employee_no, full_name: e.full_name } } };
}));
// The portal signs a person out (for example when they log out of the portal): every session it opened for them ends.
v1.post('/sso/logout', express.json({ limit: '10kb' }), handle('sso:create', async req => {
  const e = await ssoEmployee(req.body && typeof req.body === 'object' ? req.body : {});
  const ended = await q(`UPDATE sessions SET ended_at = now(), ended_reason = 'signed out by the HR portal'
    WHERE employee_id = $1 AND via LIKE 'sso%' AND ended_at IS NULL RETURNING id`, [e.id]);
  await audit(null, 'sso-logout', 'employee', e.id, null, { api_key: req.apiKey.name, key_prefix: req.apiKey.prefix, sessions_ended: ended.length, ip: cleanIp(req.ip) });
  return { data: { employee_no: e.employee_no, sessions_ended: ended.length } };
}));

// ---------- anything else, and errors ----------
v1.use((req, res, next) => next(new ApiError(404, 'not_found', `There is no ${req.method} /api/v1${req.path}. See /api/docs.`)));
// eslint-disable-next-line no-unused-vars
v1.use(async (err, req, res, next) => {
  let e = err;
  if (err.type === 'entity.parse.failed') e = new ApiError(400, 'invalid_json', 'The request body is not valid JSON.');
  else if (err.type === 'entity.too.large') e = new ApiError(413, 'too_large', 'The request is too large.');
  else if (!(err instanceof ApiError)) { console.error(err); e = new ApiError(500, 'internal_error', 'Something went wrong on the attendance server. Try again; if it keeps happening, tell IT.'); }
  try { await logCall(req, e.status, e.code); } catch (logErr) { console.error('api call log failed', logErr); }
  for (const [k, v] of Object.entries(e.headers || {})) res.setHeader(k, v);
  res.status(e.status).json({ error: { code: e.code, message: e.message } });
});
