# Cyprus Airways link builder

Builds deep links into the PROS booking engine at `book.cyprusairways.com`, adds UTM tags for Google Analytics, and turns the result into a short branded link with Rebrandly.

Lives at **https://linkbuilder.cyprusairways.cy** as a Cloudflare Worker on the It@cyprusairways.com account (zone `cyprusairways.cy`).

| Step | What it does | Where it runs |
|---|---|---|
| 1 · Booking link | Trip type, airports, dates, passengers, promo code → `/booking/dl` link | In the browser |
| 2 · UTM tags | `utm_source`, `utm_medium`, `utm_campaign`, `utm_id`, `utm_term`, `utm_content` | In the browser |
| 3 · Short link | Creates a Rebrandly link on one of our branded domains | Worker `/api/shorten` (holds the API key) |

## Booking engine link format

```
https://book.cyprusairways.com/booking/dl
  ?step=flights
  &search=LCA.BCN.2027-01-17*BCN.LCA.2027-01-20   # FROM.TO.YYYY-MM-DD, legs joined by *; one leg = one way
  &adults=1&children=0&infants=0
  &seniors=0&youth=0&students=0&residents=0
  &lang=en
  &discount=PROMOTION:BCN2027                      # leave out for no promo
  &pointOfSale=CY
```

Captured from the cyprusairways.com search widget on 14 Dec 2026 and tested in the booking engine (promo applied, CY322 LCA–BCN shown). The widget also adds an `emcid` click id; the builder leaves it out.

## Files

```
public/index.html   the whole page (HTML, CSS, JS; logo inlined)
public/logo.svg     Cyprus Airways logo (favicon), from assets.airtrfx.com
public/_headers     security and cache headers for static files
src/worker.js       /api/domains and /api/shorten (Rebrandly), optional Access JWT check
wrangler.jsonc      Worker config: custom domain, static assets, vars
test/               node tests for link building and the Worker API (Rebrandly mocked)
```

Static files are served straight from Cloudflare's asset cache; the Worker only runs for `/api/*`. The Rebrandly domain list is cached for an hour.

## First deploy

Run on a Mac with Node 20+.

### 1. Put Cloudflare Access in front

Zero Trust dashboard → **Access → Applications → Add an application → Self-hosted**

- Application domain: `linkbuilder.cyprusairways.cy`
- Policy: **Allow**, include **Emails ending in** `@cyprusairways.com` (or an Entra ID group)
- Login method: One-time PIN (the only one set up today). Microsoft Entra ID can be added under Zero Trust → Settings → Authentication.
- After saving, copy the **Application Audience (AUD) tag** into `ACCESS_AUD` in `wrangler.jsonc` and deploy again. The team domain (`calm-art-1ba3.cloudflareaccess.com`) is already set.

Until `ACCESS_AUD` is filled in, the page works but short links are switched off (the API answers 503).

### 2. Deploy and add the Rebrandly key

```bash
git clone https://github.com/cyprusairways/linkbuilder.git
cd linkbuilder
npm install
npm test
npx wrangler login
npm run deploy
npx wrangler secret put REBRANDLY_API_KEY
```

`wrangler secret put` asks for the key; paste it there. It's stored encrypted on the Worker and is never in this repo.
If links should go to a Rebrandly workspace other than the default, set `REBRANDLY_WORKSPACE` in `wrangler.jsonc` and run `npm run deploy` again.

## Updating

```bash
cd linkbuilder
git pull
npm install
npm test
npm run deploy
```

## Local development

```bash
cp .dev.vars.example .dev.vars   # add the Rebrandly key in .dev.vars (git-ignored); sign-in is off locally
npm run dev                      # http://localhost:8787, step 3 works against the real Rebrandly API
```

## Notes

- The API only answers on `linkbuilder.cyprusairways.cy`, only to the page itself (same-origin browser calls; other sites, scripts and `curl` are refused), and only after Access sign-in.
- `/api/shorten` only accepts `https` links to Cyprus Airways domains, so the key can't be used to shorten other sites.
- Each **Create short link** makes a new Rebrandly link. The page reuses a short link it already made in the same browser for the same URL and domain.
- Only `lang=en` and `pointOfSale=CY` have been tested against the booking engine.
- Not yet checked: whether UTM tags on a `/booking/dl` link survive the booking engine's redirect into GA4. Open one tagged link and confirm the visit in GA4 Realtime.
