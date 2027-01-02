// The attendance screens inside another website (the HR portal), at /embed/…
//
// Every other page says "never show me inside another website" (Content-Security-Policy frame-ancestors 'none'), so
// nobody can overlay the real screens with a trick page (clickjacking). /embed/… is the same app with the same
// screens, answered here by the server so that its permission can name the HR portal's address, set by IT on the
// "API keys" page (apikeys.js). No address set = refused like every other page.
//
// /embed needs the server because on Vercel the normal pages are plain files, whose headers cannot change with a
// setting. The page itself is the built client/dist/index.html: read from disk on a computer, or fetched once from
// this same site on Vercel (where the function and the built files live apart).
import { readFile } from 'node:fs/promises';
import { portalOrigins } from './apikeys.js';

const BUILT = new URL('../../client/dist/index.html', import.meta.url);
let page = null;
async function builtPage(req) {
  if (page) return page;
  try { page = await readFile(BUILT, 'utf8'); return page; } catch { /* not on this disk: Vercel */ }
  const r = await fetch(`${req.protocol}://${req.get('host')}/index.html`, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw Object.assign(new Error('The built screens (client/dist) are missing. Run npm run build in client/.'), { status: 503 });
  page = await r.text();
  return page;
}
export const frameAncestors = origins => origins.length ? origins.join(' ') : "'none'";
export async function embedPage(req, res, next) {
  try {
    const origins = await portalOrigins(), html = await builtPage(req);
    const csp = String(res.getHeader('Content-Security-Policy') || '');
    res.setHeader('Content-Security-Policy', /frame-ancestors/.test(csp) ? csp.replace(/frame-ancestors [^;]*/, `frame-ancestors ${frameAncestors(origins)}`) : `frame-ancestors ${frameAncestors(origins)}`);
    // Old browsers only know X-Frame-Options, which cannot name another site: they are refused, the rest follow the CSP.
    if (origins.length) res.removeHeader('X-Frame-Options'); else res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cache-Control', 'no-store');
    res.type('html').send(html);
  } catch (e) { next(e); }
}
// ?embed=1 on any address that reaches the server is the same as /embed/…: moved there, keeping the rest.
export function embedQuery(req, res, next) {
  if (req.method !== 'GET' || req.query.embed !== '1' || /^\/(api|hik|iclock|embed|assets)(\/|$)/.test(req.path)) return next();
  const rest = new URLSearchParams(req.query); rest.delete('embed');
  const qs = rest.toString();
  res.redirect(302, `/embed${req.path === '/' ? '/' : req.path}${qs ? '?' + qs : ''}`);
}
