// The web application on its own: routes and middleware, no listening port and no timers.
// Two places run it:
// - src/index.js on a computer (office PC, developer laptop): adds the built screens, the timers and app.listen;
// - api/index.mjs on Vercel: one request at a time; the timers are replaced by /api/cron/tick, which
//   Vercel Cron and the office relay call.
import express from 'express';
import compression from 'compression';
import crypto from 'node:crypto';
import { config, checkConfig } from './config.js';
import { api, iclock, hik } from './routes.js';
import { initDb } from './db.js';
import { tick } from './jobs.js';
import { once } from './once.js';
import { headers, noStore, apiLimiter, errorHandler } from './security.js';
import { v1, publicBase } from './v1.js';
import { embedPage, embedQuery } from './embed.js';
import { spec, docsHtml } from './openapi.js';

checkConfig();

// The database tables are checked once per running copy of the app, before its first request.
let ready = null;
export const whenReady = () => (ready ||= initDb().catch(e => { ready = null; throw e; }));

export const app = express();
app.set('trust proxy', config.trustProxy);
app.use(headers);
// Compressed answers (gzip): the dashboard's data is about 4 times smaller, which matters on a slow mobile line.
// Files that are already compressed (Excel, PDF, pictures) are left as they are.
app.use(compression());
app.use((req, res, next) => whenReady().then(() => next(), next));

// Scheduled work (absences, reminders, backups), for hosts without timers. Only a caller holding
// CRON_SECRET may start it: Vercel Cron sends it as "Authorization: Bearer <secret>", and so does the relay.
const sameSecret = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
app.all('/api/cron/tick', noStore, async (req, res, next) => {
  const secret = (process.env.CRON_SECRET || '').trim();
  const given = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!secret || secret.length < 16 || !sameSecret(given, secret)) return res.status(404).json({ error: 'Not found' });
  try { res.json(await tick()); } catch (e) { next(e); }
});

app.use('/iclock', express.text({ type: '*/*', limit: '5mb' }), iclock);
app.use('/hik', express.text({ type: '*/*', limit: '10mb' }), hik);
// Only the file imports and leave documents may be large; everything else is a small form.
app.use(['/api/punches/import', '/api/employees/import'], express.json({ limit: '5mb' }));
// A leave document is at most 3 MB, about 4 MB once written as text (Vercel takes 4.5 MB per request).
app.use(/^\/api\/leave\/requests\/\d+\/attachments$/, express.json({ limit: '5mb' }));
// The HR portal (docs/HR-PORTAL-INTEGRATION.md):
// - /embed/... is the attendance app for inside the portal's iframe. Only these pages may be framed, and only by the
//   portal addresses IT entered (IT > API keys); every other page keeps frame-ancestors 'none'.
// - /api/v1 is the read-only API for the portal's server (API keys, own error format, own per-key limit and log).
// - /api/docs and /api/v1/openapi.json describe it; they hold no data.
app.use(embedQuery);
app.get(['/embed', '/embed/*'], embedPage);
app.get('/api/docs', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.type('html').send(docsHtml(publicBase(req)));
});
app.get('/api/v1/openapi.json', (req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.json(spec(publicBase(req))); });
app.use('/api/v1', noStore, v1);
app.use('/api', noStore, apiLimiter, express.json({ limit: '200kb' }), once, api);
