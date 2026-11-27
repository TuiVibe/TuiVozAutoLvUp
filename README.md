# TuiVozAutoLvUp

Hourly GitHub Action that pings voz.vn supporter telemetry (anti-adblock pass
pixel + Siropu `track-view`) to farm supporter points — no browser needed.

## Setup (once)

1. **Secrets `VOZ_COOKIES_<n>`** — one secret **per account**:
   - `VOZ_COOKIES_1`, `VOZ_COOKIES_2`, `VOZ_COOKIES_3`, ... (1–16 declared
     in the workflow; more = copy a line in `env`, bump number)
   - Value: that account's Cookie-Editor export for voz.vn (the
     `[{name, value, domain, ...}]` array). A `{name: value}` map or raw
     `a=1; b=2` cookie header also works.
   - `cf_clearance` is unnecessary (stripped automatically when proxying).
   - Export fresh while logged in — `xf_session` dies in ~an hour of idle;
     `xf_user` is the long-lived one.

2. **Secret `ACCOUNTS`** — how many cookie secrets to merge. `3` → runs
   `VOZ_COOKIES_1`, `_2`, `_3`. (Explicit list `1,3` also works if you
   want to skip a slot.) Unset → `1`.
   Listed-but-empty slots warn and skip; accounts run sequentially in
   one job — one dead account doesn't stop the rest.

2. **Secret `VOZ_BASE`** (optional) — route through your proxy.
   Unset → direct `https://voz.vn` (GH runner IPs may hit CF challenge).
   URL is masked in logs (`::add-mask::`) and the script only prints
   `route proxy (hidden)` — never the URL itself.

3. Run it: Actions → **voz supporter ping** → Run workflow (or wait for the
   hourly cron at minute `07`). All accounts run sequentially in one job.

## Schedule

`.github/workflows/supporter-ping.yml` — `cron: '7 * * * *'` (hourly, UTC).
GitHub cron is best-effort; expect a few minutes jitter. Each run does 3
bursts (~4 requests each) then exits — well inside the 15-min timeout.

## Failure modes

- `Guest session` in logs → `xf_session` expired → re-export cookies from a
  logged-in browser, update `VOZ_COOKIES`.
- `Cloudflare challenge` → proxy base broken/changed → fix `VOZ_BASE`.
- Workflow failure emails = session dead; that is the alarm bell.

## Local run

```sh
node scripts/voz-supporter-ping.mjs --cookies cookies.json --once --bursts 3 --base https://vercel-proxy-1-nu.vercel.app
```

`--persist` writes rotated `set-cookie` values back into the cookie file
(useless inside CI, handy for a long local `--loop`).
