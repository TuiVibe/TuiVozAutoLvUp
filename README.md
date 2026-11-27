# TuiVozAutoLvUp

Hourly GitHub Action that pings voz.vn supporter telemetry (anti-adblock pass
pixel + Siropu `track-view`) to farm supporter points — no browser needed.

## Setup (once)

1. **Secrets** — repo → Settings → Secrets and variables → Actions →
   New secret, one **per account**:
   - Names: `VOZ_COOKIES_1`, `VOZ_COOKIES_2`, `VOZ_COOKIES_3`, ...
   - Value: paste that account's Cookie-Editor export for voz.vn (the
     `[{name, value, domain: ".voz.vn", ...}]` array). A `{name: value}` map or
     raw `a=1; b=2` cookie header works too.
   - `cf_clearance` is unnecessary (stripped automatically when proxying).
   - Export fresh while logged in — `xf_session` dies in ~an hour of idle;
     `xf_user` is the long-lived one.
   - Secret numbers must match the `SLOTS` variable below.

2. **Variable `SLOTS`** — Settings → Secrets and variables → Actions →
   Variables: JSON array of account slots to run, e.g. `[1,2,3]`.
   Only those jobs spawn — no idle skip-jobs. Unset → `[1]`.

3. **Secret `VOZ_BASE`** (optional) — route through your proxy.
   Unset → direct `https://voz.vn` (GH runner IPs may hit CF challenge).

3. Run it: Actions → **voz supporter ping** → Run workflow (or wait for the
   hourly cron at minute `07`). Each slot runs as its own parallel job —
   check per-slot logs in the run page.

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
