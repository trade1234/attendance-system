// API keys for other company systems, first of all the HR portal (docs/HR-PORTAL-INTEGRATION.md).
//
// A key is for one system's server, never for a browser: it is sent as "Authorization: Bearer te_live_…" to
// /api/v1, which reads data and creates single sign-on links (v1.js). IT makes keys on the "API keys" page.
// - Only the key's SHA-256 is stored. The key is shown once, when it is made; lost means make a new one.
// - Each key has scopes (what it may read or do) and, optionally, the addresses it may be used from.
// - Every call is logged (api_calls, 90 days), also refused ones, and the log is where the limit of
//   60 calls a minute is counted, so the limit holds across every running copy of the app.
import crypto from 'node:crypto';
import net from 'node:net';
import { q, q1 } from './db.js';
import { audit, fail } from './util.js';

export const KEY_PREFIX = 'te_live_';
export const RATE_PER_MIN = 60;
export const CALLS_KEEP_DAYS = 90;
export const SCOPES = {
  'employees:read': 'Employees and departments',
  'attendance:read': 'Attendance day by day, and today',
  'leave:read': 'Leave requests',
  'exceptions:read': 'Attendance exceptions (missing punches and other days HR checks)',
  'reports:read': 'Monthly summary (the figures of Reports > Monthly activity)',
  'sso:create': 'Sign people in to the attendance system from the portal (single sign-on)',
};
export const keyHash = key => crypto.createHash('sha256').update(String(key)).digest('hex');

// An error of the /api/v1 kind: { error: { code, message } }.
export class ApiError extends Error {
  constructor(status, code, message, headers = {}) { super(message); this.status = status; this.code = code; this.headers = headers; }
}

// ---------- Addresses ----------
// The caller's address as the app sees it: "::ffff:10.0.0.5" is the IPv4 address 10.0.0.5.
export const cleanIp = ip => String(ip || '').replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, '');
const v4 = ip => ip.split('.').reduce((n, p) => n * 256 + +p, 0);
// One allowed entry: an address ("196.188.10.4", "2001:db8::1") or an IPv4 range ("196.188.10.0/24").
export function parseAllowed(entry) {
  const s = String(entry || '').trim();
  const m = /^(\d+\.\d+\.\d+\.\d+)\/(\d{1,2})$/.exec(s);
  if (m && net.isIPv4(m[1]) && +m[2] <= 32) return `${m[1]}/${+m[2]}`;
  if (net.isIP(s)) return s.toLowerCase();
  return null;
}
export function ipAllowed(ip, allowed) {
  if (!allowed?.length) return true;
  const me = cleanIp(ip).toLowerCase();
  return allowed.some(a => {
    const [base, bits] = a.split('/');
    if (bits == null) return me === base;
    if (!net.isIPv4(me)) return false;
    const mask = +bits === 0 ? 0 : (~0 << (32 - +bits)) >>> 0;
    return ((v4(me) & mask) >>> 0) === ((v4(base) & mask) >>> 0);
  });
}

// ---------- Keys (the "API keys" page, IT admin and administrator) ----------
export async function listKeys() {
  return q(`SELECT k.id, k.name, k.prefix, k.scopes, k.allowed_ips, k.created_at, c.full_name AS created_by,
      k.last_used_at, k.last_used_ip, k.revoked_at, r.full_name AS revoked_by,
      (SELECT count(*)::int FROM api_calls a WHERE a.key_id = k.id AND a.at > now() - interval '24 hours') AS calls_24h,
      (SELECT count(*)::int FROM api_calls a WHERE a.key_id = k.id AND a.at > now() - interval '24 hours' AND a.status >= 400) AS refused_24h
    FROM api_keys k LEFT JOIN employees c ON c.id = k.created_by LEFT JOIN employees r ON r.id = k.revoked_by
    ORDER BY k.revoked_at IS NOT NULL, k.created_at DESC`);
}
export async function createKey(user, body) {
  const name = String(body.name || '').trim();
  if (!name || name.length > 80) fail(400, 'Give the key a name (at most 80 characters), for example "HR portal".');
  const scopes = [...new Set(Array.isArray(body.scopes) ? body.scopes.map(String) : [])];
  if (!scopes.length) fail(400, 'Choose at least one thing the key may do.');
  const unknown = scopes.filter(s => !SCOPES[s]);
  if (unknown.length) fail(400, `Unknown scope: ${unknown.join(', ')}`);
  const raw = Array.isArray(body.allowed_ips) ? body.allowed_ips : String(body.allowed_ips || '').split(/[\s,;]+/);
  const entries = raw.map(x => String(x).trim()).filter(Boolean);
  const bad = entries.filter(x => !parseAllowed(x));
  if (bad.length) fail(400, `Not an address or range: ${bad.join(', ')}. Write addresses like 196.188.10.4 or ranges like 196.188.10.0/24.`);
  if (entries.length > 50) fail(400, 'At most 50 addresses per key.');
  const key = KEY_PREFIX + crypto.randomBytes(24).toString('base64url');
  const row = await q1(`INSERT INTO api_keys (name, prefix, key_hash, scopes, allowed_ips, created_by) VALUES ($1,$2,$3,$4,$5,$6)
    RETURNING id, name, prefix, scopes, allowed_ips, created_at`, [name, key.slice(0, KEY_PREFIX.length + 6), keyHash(key), scopes, [...new Set(entries.map(parseAllowed))], user.id]);
  await audit(user, 'api-key-created', 'api_key', row.id, null, { name, prefix: row.prefix, scopes, allowed_ips: row.allowed_ips });
  // The only time the key itself leaves the server.
  return { ...row, key };
}
export async function revokeKey(user, id) {
  const old = await q1('SELECT id, name, prefix, revoked_at FROM api_keys WHERE id = $1', [id]);
  if (!old) fail(404, 'Key not found');
  if (old.revoked_at) return { ok: true, already: true };
  await q('UPDATE api_keys SET revoked_at = now(), revoked_by = $2 WHERE id = $1', [id, user.id]);
  // Sessions the portal opened with this key end too.
  const ended = await q(`UPDATE sessions SET ended_at = now(), ended_by = $2, ended_reason = 'the HR portal key was revoked'
    WHERE api_key_id = $1 AND ended_at IS NULL RETURNING id`, [id, user.id]);
  await audit(user, 'api-key-revoked', 'api_key', id, { name: old.name, prefix: old.prefix }, { sessions_ended: ended.length });
  return { ok: true, sessions_ended: ended.length };
}
export async function keyCalls(id, { page = 1, perPage = 100 } = {}) {
  const key = await q1('SELECT id, name, prefix FROM api_keys WHERE id = $1', [id]);
  if (!key) fail(404, 'Key not found');
  const p = Math.max(1, Math.floor(+page) || 1);
  const [rows, total] = await Promise.all([
    q(`SELECT id, at, method, path, status, ip, ms, error FROM api_calls WHERE key_id = $1 AND at > now() - make_interval(days => $2)
       ORDER BY id DESC LIMIT $3 OFFSET $4`, [id, CALLS_KEEP_DAYS, perPage, (p - 1) * perPage]),
    q1(`SELECT count(*)::int AS n FROM api_calls WHERE key_id = $1 AND at > now() - make_interval(days => $2)`, [id, CALLS_KEEP_DAYS]),
  ]);
  return { key, page: p, per_page: perPage, total: total.n, calls: rows };
}
export const forgetOldCalls = () => Promise.all([
  q(`DELETE FROM api_calls WHERE at < now() - make_interval(days => $1)`, [CALLS_KEEP_DAYS]),
  q(`DELETE FROM sso_codes WHERE created_at < now() - interval '1 day'`),
]);

// ---------- The HR portal's address (embedding) ----------
// The attendance screens may be shown inside another website (an iframe) only when that website's address is
// listed here. Empty = nobody may embed them (the default). Set on the "API keys" page, or with the server
// setting HR_PORTAL_ORIGINS (addresses separated by spaces or commas); both lists count.
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
export function parseOrigin(s) {
  let u; try { u = new URL(String(s).trim()); } catch { return null; }
  const origin = u.origin;
  if (origin === 'null' || u.username || u.password || (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) return null;
  if (u.protocol !== 'https:' && !LOCAL.test(origin)) return null;   // plain http only for a test on this computer
  return origin;
}
const splitList = s => String(s || '').split(/[\s,;]+/).map(x => x.trim()).filter(Boolean);
export const envOrigins = () => splitList(process.env.HR_PORTAL_ORIGINS).map(parseOrigin).filter(Boolean);
let cached = { at: 0, list: [] };
export async function portalOrigins({ fresh = false } = {}) {
  if (!fresh && Date.now() - cached.at < 30000) return cached.list;
  const row = await q1(`SELECT value FROM settings WHERE key = 'hr_portal_origins'`);
  const list = [...new Set([...splitList(row?.value).map(parseOrigin).filter(Boolean), ...envOrigins()])];
  cached = { at: Date.now(), list };
  return list;
}
export async function portalSettings() {
  const row = await q1(`SELECT value FROM settings WHERE key = 'hr_portal_origins'`);
  return { origins: splitList(row?.value), server_origins: envOrigins() };
}
export async function setPortalOrigins(user, body) {
  const given = Array.isArray(body.origins) ? body.origins.map(String) : splitList(body.origins);
  const bad = given.filter(o => !parseOrigin(o));
  if (bad.length) fail(400, `Not a website address: ${bad.join(', ')}. Write only the start of the address, for example https://hr.tradeethiopia.com (https, no path).`);
  if (given.length > 10) fail(400, 'At most 10 addresses.');
  const list = [...new Set(given.map(parseOrigin))];
  const old = await portalSettings();
  await q(`INSERT INTO settings (key, value) VALUES ('hr_portal_origins', $1) ON CONFLICT (key) DO UPDATE SET value = $1`, [list.join(' ')]);
  cached = { at: 0, list: [] };
  await audit(user, 'update', 'hr_portal', null, { origins: old.origins }, { origins: list });
  return portalSettings();
}

// ---------- Checking a key on each /api/v1 call ----------
// Bearer key -> the key row, or an ApiError. Also refuses calls from a web page on another site: a key in a
// browser is a key anyone can copy.
export async function checkKey(req, scope) {
  const origin = req.headers.origin;
  if (origin) {
    let same = false; try { same = new URL(origin).host === req.headers.host; } catch { /* not an address */ }
    if (!same) throw new ApiError(403, 'browser_not_allowed', 'API keys are for servers only. Call this API from the portal\'s server, never from a web page.');
  }
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '');
  if (!m) throw new ApiError(401, 'missing_key', 'Send the API key as "Authorization: Bearer te_live_…".');
  if (!m[1].startsWith(KEY_PREFIX)) throw new ApiError(401, 'invalid_key', 'That is not an API key of the attendance system.');
  const key = await q1('SELECT * FROM api_keys WHERE key_hash = $1', [keyHash(m[1])]);
  if (!key) throw new ApiError(401, 'invalid_key', 'Unknown API key.');
  req.apiKey = key;
  if (key.revoked_at) throw new ApiError(401, 'key_revoked', 'This API key was revoked. Ask IT for a new one.');
  if (!ipAllowed(req.ip, key.allowed_ips)) throw new ApiError(403, 'ip_not_allowed', `This key may not be used from ${cleanIp(req.ip)}. Ask IT to add the address to the key.`);
  if (scope && !key.scopes.includes(scope)) throw new ApiError(403, 'missing_scope', `This key may not do this: it needs the scope "${scope}". Ask IT to make a key with it.`);
  const used = await q1(`SELECT count(*)::int AS n FROM api_calls WHERE key_id = $1 AND at > now() - interval '1 minute' AND status <> 429`, [key.id]);
  if (used.n >= RATE_PER_MIN) throw new ApiError(429, 'rate_limited', `At most ${RATE_PER_MIN} calls a minute per key. Wait a minute and try again.`, { 'Retry-After': '60' });
  return key;
}
// Written before the answer is sent: on Vercel nothing runs after the answer, and the limit above counts these rows.
export async function logCall(req, status, error = null) {
  const key = req.apiKey || null, ip = cleanIp(req.ip) || null;
  const path = (req.originalUrl || req.url).split('?')[0].slice(0, 200);
  await q(`INSERT INTO api_calls (key_id, method, path, status, ip, ms, error) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [key?.id ?? null, req.method, path, status, ip, req.startedAt ? Date.now() - req.startedAt : null, error]);
  if (key && status < 400) await q('UPDATE api_keys SET last_used_at = now(), last_used_ip = $2 WHERE id = $1', [key.id, ip]);
}
