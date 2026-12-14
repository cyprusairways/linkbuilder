// Worker API tests with Rebrandly mocked: node test/worker.test.mjs
import worker from '../src/worker.js';
let fail = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fail = 1; };
const store = new Map();
globalThis.caches = { default: { match: async (r) => store.get(r.url)?.clone(), put: async (r, res) => { store.set(r.url, res); } } };
const calls = [];
globalThis.fetch = async (u, o = {}) => {
  calls.push({ u: String(u), o });
  if (String(u).includes('/domains')) return new Response(JSON.stringify([{ id: 'd1', fullName: 'go.example.com', active: true }, { id: 'd2', fullName: 'old.example.com', active: false }]));
  const b = JSON.parse(o.body);
  if (b.slashtag === 'taken') return new Response(JSON.stringify({ code: 'AlreadyExists', message: 'Already exists' }), { status: 403 });
  return new Response(JSON.stringify({ id: 'l1', shortUrl: (b.domain?.fullName || 'rebrand.ly') + '/' + (b.slashtag || 'x1y2'), slashtag: b.slashtag || 'x1y2', domain: { fullName: b.domain?.fullName || 'rebrand.ly' } }));
};
const env = { REBRANDLY_API_KEY: 'test-key', ASSETS: { fetch: async () => new Response('asset') } };
const ctx = { waitUntil: (p) => p };
const O = 'https://linkbuilder.cyprusairways.com';
const post = (body, h = {}) => worker.fetch(new Request(O + '/api/shorten', { method: 'POST', headers: { 'content-type': 'application/json', origin: O, ...h }, body: JSON.stringify(body) }), env, ctx);
const dest = 'https://book.cyprusairways.com/booking/dl?step=flights&search=LCA.BCN.2027-01-17*BCN.LCA.2027-01-20&adults=1&discount=PROMOTION:BCN2027&utm_source=newsletter';

let r = await worker.fetch(new Request(O + '/'), env, ctx); ok(await r.text() === 'asset', 'non-api paths go to static assets');
r = await worker.fetch(new Request(O + '/api/domains'), env, ctx); let d = await r.json();
ok(r.status === 200 && d.domains.length === 1 && d.domains[0].fullName === 'go.example.com', 'domains: active only');
const n = calls.length; await worker.fetch(new Request(O + '/api/domains'), env, ctx);
ok(calls.length === n, 'domains: second call served from cache');
ok(calls[0].o.headers.apikey === 'test-key', 'api key sent in apikey header');
r = await post({ destination: dest, domain: 'go.example.com', slashtag: 'bcn2027', title: 'LCA → BCN' }); d = await r.json();
ok(r.status === 200 && d.shortUrl === 'https://go.example.com/bcn2027', 'shorten returns https short url');
ok(JSON.parse(calls.at(-1).o.body).destination === dest, 'destination sent unchanged');
r = await post({ destination: 'https://evil.example.com/x' }); ok(r.status === 400, 'non Cyprus Airways destination refused');
r = await post({ destination: 'http://book.cyprusairways.com/x' }); ok(r.status === 400, 'http refused');
r = await post({ destination: dest, slashtag: 'bad tag!' }); ok(r.status === 400, 'bad slashtag refused');
r = await post({ destination: dest, slashtag: 'taken' }); d = await r.json(); ok(r.status === 409 && /already used/.test(d.error), 'taken slashtag explained');
r = await post({ destination: dest }, { origin: 'https://other.site' }); ok(r.status === 403, 'other origin refused');
r = await worker.fetch(new Request(O + '/api/shorten', { method: 'POST', body: JSON.stringify({ destination: dest }) }), { ...env, REBRANDLY_API_KEY: '' }, ctx); ok(r.status === 500, 'missing key reported');
r = await worker.fetch(new Request(O + '/api/domains'), { ...env, ACCESS_AUD: 'aud', ACCESS_TEAM_DOMAIN: 'x.cloudflareaccess.com' }, ctx); ok(r.status === 401, 'access check blocks requests without a token');
r = await worker.fetch(new Request(O + '/api/nope'), env, ctx); ok(r.status === 404, 'unknown api path 404');
process.exit(fail);
