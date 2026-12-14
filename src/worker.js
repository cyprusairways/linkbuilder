// Cyprus Airways link builder: serves the static page from ./public and a small
// API that creates Rebrandly short links. The Rebrandly key is a Worker secret
// (REBRANDLY_API_KEY) and never reaches the browser.

const RB = 'https://api.rebrandly.com/v1';
// Only links to our own sites can be shortened, so the key can't be used as an open shortener.
const ALLOWED_HOSTS = /(^|\.)cyprusairways\.(com|cy|co|com\.cy)$/i;
const DOMAIN_TTL = 3600; // seconds the Rebrandly domain list is cached

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
  });

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    // assets.run_worker_first sends only /api/* here; anything else is a static file.
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);

    // Only our own host, and only the page itself (same-origin browser calls), may use the API.
    const host = env.APP_HOST || 'linkbuilder.cyprusairways.cy';
    const local = /^(localhost|127\.0\.0\.1)$/.test(url.hostname);
    if (!local && url.hostname !== host) return json({ error: 'Not found.' }, 404);
    const origin = req.headers.get('origin');
    const site = req.headers.get('sec-fetch-site');
    if (origin && origin !== url.origin) return json({ error: 'Requests must come from the link builder page.' }, 403);
    if (site && site !== 'same-origin') return json({ error: 'Requests must come from the link builder page.' }, 403);
    if (req.method !== 'GET' && !origin) return json({ error: 'Requests must come from the link builder page.' }, 403);

    // Sign-in through Cloudflare Access is required unless REQUIRE_ACCESS is "false" (local dev only).
    if (env.REQUIRE_ACCESS !== 'false') {
      if (!env.ACCESS_AUD || !env.ACCESS_TEAM_DOMAIN) {
        return json({ error: 'Sign-in (Cloudflare Access) is not set up yet, so short links are switched off.' }, 503);
      }
      if (!(await verifyAccess(req, env))) return json({ error: 'Not signed in. Reload the page to sign in again.' }, 401);
    }
    if (!env.REBRANDLY_API_KEY) return json({ error: 'REBRANDLY_API_KEY is not set on the Worker.' }, 500);

    if (url.pathname === '/api/domains' && req.method === 'GET') return domains(env, ctx, url);
    if (url.pathname === '/api/shorten' && req.method === 'POST') return shorten(req, env, url);
    return json({ error: 'Not found.' }, 404);
  },
};

function rbHeaders(env) {
  const h = { apikey: env.REBRANDLY_API_KEY, 'content-type': 'application/json' };
  if (env.REBRANDLY_WORKSPACE) h.workspace = env.REBRANDLY_WORKSPACE;
  return h;
}

// Branded domains rarely change: one Rebrandly call per hour per data centre.
async function domains(env, ctx, url) {
  const cache = caches.default;
  const key = new Request(`${url.origin}/__cache/rebrandly-domains?ws=${encodeURIComponent(env.REBRANDLY_WORKSPACE || '')}`);
  const hit = await cache.match(key);
  if (hit) return json(await hit.json(), 200, { 'cache-control': `private, max-age=${DOMAIN_TTL}` });

  const r = await fetch(`${RB}/domains?orderBy=createdAt&orderDir=desc&limit=100&active=true&type=user`, { headers: rbHeaders(env) });
  if (!r.ok) return json({ error: `Rebrandly returned ${r.status} for the domain list.` }, 502);
  const list = await r.json();
  const out = { domains: (Array.isArray(list) ? list : []).filter((d) => d && d.active !== false && d.fullName).map((d) => ({ id: d.id, fullName: d.fullName })) };
  ctx.waitUntil(cache.put(key, new Response(JSON.stringify(out), { headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${DOMAIN_TTL}` } })));
  return json(out, 200, { 'cache-control': `private, max-age=${DOMAIN_TTL}` });
}

async function shorten(req, env, url) {
  if (Number(req.headers.get('content-length') || 0) > 8192) return json({ error: 'Request too large.' }, 413);

  let b;
  try { b = await req.json(); } catch { return json({ error: 'Send a JSON body.' }, 400); }

  const destination = String(b.destination || '').trim();
  let dest;
  try { dest = new URL(destination); } catch { return json({ error: 'The link to shorten is not a valid URL.' }, 400); }
  if (dest.protocol !== 'https:' || !ALLOWED_HOSTS.test(dest.hostname)) {
    return json({ error: 'Only https links to Cyprus Airways sites can be shortened.' }, 400);
  }

  const body = { destination };
  const slashtag = String(b.slashtag || '').trim();
  if (slashtag) {
    if (!/^[A-Za-z0-9_-]{1,50}$/.test(slashtag)) return json({ error: 'Slashtag can use letters, digits, - and _ only (50 at most).' }, 400);
    body.slashtag = slashtag;
  }
  if (b.title) body.title = String(b.title).slice(0, 200);
  if (b.domain) {
    const d = String(b.domain).trim().toLowerCase();
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)) return json({ error: 'That branded domain name is not valid.' }, 400);
    body.domain = { fullName: d };
  }

  const r = await fetch(`${RB}/links`, { method: 'POST', headers: rbHeaders(env), body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const raw = JSON.stringify(data);
    if (slashtag && /already|exist/i.test(raw)) return json({ error: `"${slashtag}" is already used on that domain. Pick another slashtag.` }, 409);
    if (r.status === 401) return json({ error: 'Rebrandly refused the API key. Check REBRANDLY_API_KEY.' }, 502);
    const msg = (data.errors && data.errors[0] && data.errors[0].message) || data.message || `Rebrandly returned ${r.status}.`;
    return json({ error: msg }, r.status >= 500 ? 502 : 400);
  }
  const s = String(data.shortUrl || '');
  return json({ id: data.id, shortUrl: /^https?:\/\//.test(s) ? s : `https://${s}`, slashtag: data.slashtag, domain: data.domain && data.domain.fullName });
}

// Second check behind Cloudflare Access: verifies the Access JWT on /api/*
// against ACCESS_TEAM_DOMAIN and ACCESS_AUD. Signing keys are cached for an hour.
let certs = null;
let certsAt = 0;
const b64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=')), (c) => c.charCodeAt(0));

async function verifyAccess(req, env) {
  const token = req.headers.get('cf-access-jwt-assertion');
  if (!token) return false;
  const [h, p, s] = token.split('.');
  if (!h || !p || !s) return false;
  let header, payload;
  try {
    header = JSON.parse(new TextDecoder().decode(b64u(h)));
    payload = JSON.parse(new TextDecoder().decode(b64u(p)));
  } catch { return false; }
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(env.ACCESS_AUD)) return false;
  if (payload.iss !== `https://${env.ACCESS_TEAM_DOMAIN}`) return false;
  if (!payload.exp || payload.exp < Date.now() / 1000) return false;

  if (!certs || Date.now() - certsAt > 3600e3) {
    const r = await fetch(`https://${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`);
    if (!r.ok) return false;
    certs = (await r.json()).keys || [];
    certsAt = Date.now();
  }
  const jwk = certs.find((k) => k.kid === header.kid);
  if (!jwk) return false;
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  return crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64u(s), new TextEncoder().encode(`${h}.${p}`));
}
