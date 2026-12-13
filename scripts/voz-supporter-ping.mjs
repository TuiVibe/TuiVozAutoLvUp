#!/usr/bin/env node
/**
 * voz-supporter-ping.mjs — mimic a real voz.vn page view's supporter telemetry.
 *
 * Sends:  GET /xfmg.php?s=d:u:p1b0r1e0 (anti-adblock pass pixel, as Image)
 *         POST /index.php?sam-item/<id>/track-view (Siropu view, JSON+_xfToken)
 *
 * Usage:  node voz-supporter-ping.mjs --cookies cookies.json [--base <url>]
 *         [--once | --loop 10m] [--bursts 3] [--persist]
 * Env:    COOKIES_FILE, VOZ_BASE
 *
 * cookies.json — one or many accounts:
 *   single:  [{name,value,...}] | {name:value} | "a=1; b=2" header string
 *   multi:   [export, export, ...] or {name: export, ...}
 * Accounts run sequentially in the same job — one account's failure
 * doesn't stop the others.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { argv, env } from 'node:process';
import process from 'node:process';

// Direct by default; datacenter IPs get CF-challenged — route via --base/VOZ_BASE.
const DEFAULT_BASE = 'https://voz.vn';
// Normalize: tolerate missing scheme, whitespace, trailing slash(es).
const SITE = (arg('base', env.VOZ_BASE || DEFAULT_BASE) || DEFAULT_BASE)
  .trim()
  .replace(/^(?!https?:\/\/)/, 'https://')
  .replace(/\/+$/, '');
const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:158.0) Gecko/20100101 Firefox/158.0';

function arg(name, fallback = null) {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
}
const has = (name) => argv.includes(`--${name}`);

// Cookie jar — per-account state
let cookieFormat = 'header';   // 'array' | 'map' | 'header' — export shape
let cookiePairs = [];          // working jar [{name, value}]

function parseCookieHeader(header) {
  return header.split(';').map((s) => s.trim()).filter(Boolean).map((s) => {
    const i = s.indexOf('=');
    return i < 0 ? { name: s, value: '' } : { name: s.slice(0, i), value: s.slice(i + 1) };
  });
}

// One export → {format, pairs}. Same shapes as loadCookies accepted before.
function pairsOf(export_) {
  if (typeof export_ === 'string') {
    return { format: 'header', pairs: parseCookieHeader(export_) };
  }
  if (Array.isArray(export_)) {
    return {
      format: 'array',
      pairs: export_.filter((c) => c && c.name).map((c) => ({ name: c.name, value: String(c.value ?? '') })),
    };
  }
  return { format: 'map', pairs: Object.entries(export_).map(([name, value]) => ({ name, value: String(value) })) };
}

// cookies file → [{name, export}] — single export gets name 'main'.
function loadAccounts(file) {
  const raw = readFileSync(file, 'utf8').trim();
  const parsed = raw.startsWith('{') || raw.startsWith('[') ? JSON.parse(raw) : null;
  if (parsed === null) return [{ name: 'main', export: raw }];
  if (Array.isArray(parsed)) {
    // [{name,value}] Cookie-Editor array = ONE account; [[...],[...]] = multi.
    const single = parsed.length === 0 || parsed.every((c) => c && typeof c === 'object' && !Array.isArray(c) && 'name' in c);
    return single ? [{ name: 'main', export: parsed }]
                  : parsed.map((x, i) => ({ name: `account${i + 1}`, export: x }));
  }
  // {k:v} all strings = ONE map; {k: {..}|[]|str} mixed = named accounts.
  const vals = Object.values(parsed);
  const single = vals.length === 0 || vals.every((v) => typeof v === 'string');
  return single ? [{ name: 'main', export: parsed }]
                : Object.entries(parsed).map(([name, x]) => ({ name, export: x }));
}

function jar() {
  return cookiePairs.map((c) => `${c.name}=${c.value}`).join('; ');
}

// Write jar back into export, preserving its shape (array/map). Header skipped.
function pairsInto(export_, pairs) {
  if (Array.isArray(export_)) {
    const idx = new Map(export_.map((c, i) => [c.name, i]));
    for (const { name, value } of pairs) {
      if (idx.has(name)) export_[idx.get(name)].value = value;
      else export_.push({ name, value, domain: '.voz.vn', path: '/' });
    }
    return export_;
  }
  if (export_ && typeof export_ === 'object') {
    const obj = {};
    for (const { name, value } of pairs) obj[name] = value;
    return obj;
  }
  return export_;
}

// Persist rotated cookies back to the file, preserving multi-account shape.
function persistCookies(file) {
  const raw = readFileSync(file, 'utf8').trim();
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return; } // header file: skip
  if (ACCOUNTS.length === 1) {
    writeFileSync(file, JSON.stringify(pairsInto(parsed, cookiePairs), null, 2) + '\n');
    return;
  }
  // Multi: map account name → export position, write rotated pairs in.
  // acc.pairs only exists after armAccount ran — later slots skip.
  if (Array.isArray(parsed)) {
    ACCOUNTS.forEach((acc, i) => { if (acc.name === `account${i + 1}` && acc.pairs) pairsInto(parsed[i], acc.pairs); });
  } else {
    for (const acc of ACCOUNTS) {
      if (acc.pairs && acc.name in parsed) parsed[acc.name] = pairsInto(parsed[acc.name], acc.pairs);
    }
  }
  writeFileSync(file, JSON.stringify(parsed, null, 2) + '\n');
}

// Merge set-cookie into jar — voz rotates xf_tfa_trust/xf_session.
function absorbSetCookies(res) {
  const list = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const sc of list) {
    const first = sc.split(';', 1)[0];
    const i = first.indexOf('=');
    if (i < 0) continue;
    const name = first.slice(0, i).trim();
    const value = first.slice(i + 1).trim();
    // XenForo deletes a cookie with `=deleted` + an expiry in the past
    // (voz does this to xf_ls on every app request).
    const expired = /max-age\s*=\s*0\b|expires\s*=\s*thu,\s*01[\s-]jan[\s-]1970/i.test(sc);
    if (expired || value === 'deleted') {
      const idx = cookiePairs.findIndex((c) => c.name === name);
      if (idx >= 0) cookiePairs.splice(idx, 1);
      continue;
    }
    const hit = cookiePairs.find((c) => c.name === name);
    if (hit) hit.value = value;
    else cookiePairs.push({ name, value });
  }
}

const cookieFile = arg('cookies', env.COOKIES_FILE);
if (!cookieFile) {
  console.error('Missing --cookies <file> (cookies.json or cookies.txt) or COOKIES_FILE env');
  process.exit(1);
}
const ACCOUNTS = loadAccounts(cookieFile);
const PROXYING = !/:\/\/(?:www\.)?voz\.vn/.test(SITE);
const UA = arg('ua', DEFAULT_UA);
const LOOP = has('loop') ? parseInterval(arg('loop', '10m')) : (has('once') ? 0 : parseInterval('10m'));
const BURSTS = Math.max(1, Number(arg('bursts', '3')) || 1);
// Random 4–10s human pause before every request.
const REQ_GAP_MS = [4000, 6000];
const PAGES = ['/', '/f/diem-bao.33/', '/f/chuyen-tro-linh-tinhtm.17/', '/whats-new/'];

function parseInterval(s) {
  const m = String(s).match(/^(\d+(?:\.\d+)?)(s|m|h|d)?$/);
  if (!m) return 6 * 3600e3;
  const mult = { s: 1e3, m: 60e3, h: 3600e3, d: 86400e3 }[m[2] || 'h'];
  return Number(m[1]) * mult;
}

function headers(extra = {}) {
  return {
    'User-Agent': UA,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'vi,en-US;q=0.7,en;q=0.3',
    'Cookie': jar(),
    'Referer': `${SITE}/`,
    // WAF 403s track-view without browser-like fetch metadata.
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'same-origin',
    'Sec-Fetch-User': '?1',
    ...extra,
  };
}

function parseAdItems(html) {
  const items = [];
  const re = /<div[^>]*class="[^"]*samItem[^"]*"[^>]*data-id="(\d+)"[^>]*>/g;
  let m;
  while ((m = re.exec(html))) {
    const before = html.slice(Math.max(0, m.index - 1200), m.index);
    const pos = [...before.matchAll(/data-position="([^"]+)"/g)];
    items.push({ id: m[1], position: pos.length ? pos[pos.length - 1][1] : 'forum_overview_top' });
  }
  return items;
}

// Thread links on a forum listing: /t/<slug>.<id>/
function parseThreads(html) {
  const links = new Set();
  for (const m of html.matchAll(/href="(\/t\/[^"]+?\.\d+\/)"/g)) links.add(m[1]);
  return [...links];
}

// window._xfr token — voz's googletag watchdog writes it into cookie xf_ls
// when ads actually render. Missing xf_ls reads as adblocker, so emulate.
// CRITICAL: every XF request (page GET, index.php XHR, sam-item/*) CONSUMES
// and clears xf_ls server-side; only /xfmg.php and /xfes.php leave it alone.
// So the token must be written AFTER this page's track-views — a real page
// fires the ad-view POST first and the watchdog writes xf_ls ~10s later.
let xfLs = '';
function readXfrToken(html) {
  const m = html.match(/window\._xfr\s*=\s*"([^"]+)"/);
  return m ? m[1] : '';
}
function writeXfLs(token) {
  if (!token) return;
  // Read the live jar, not an in-memory accumulator: voz deletes xf_ls on
  // every app request, so a real client only ever holds one token.
  const hit = cookiePairs.find((c) => c.name === 'xf_ls');
  const list = hit && hit.value ? hit.value.split('_').filter(Boolean) : [];
  if (list[list.length - 1] === token) return;
  list.push(token);
  const value = list.slice(-10).join('_');
  if (hit) hit.value = value; else cookiePairs.push({ name: 'xf_ls', value });
  xfLs = value;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pause = () => sleep(REQ_GAP_MS[0] + Math.random() * REQ_GAP_MS[1]);
const ts = () => new Date().toISOString().slice(11, 19); // HH:MM:SS
let pageIndex = 0;
let stats;
const newStats = () => ({ pages: 0, pixels: 0, tracks: 0, trackOk: 0, fail: null });

// One page visit: GET + checks + pixel + track-view for its ad items.
async function visit(path) {
  await pause();
  const homeRes = await fetch(`${SITE}${path}`, { headers: headers(), redirect: 'manual' });
  absorbSetCookies(homeRes);
  const html = await homeRes.text();
  stats.pages++;
  if (homeRes.status !== 200 || /cf_chl_opt|Just a moment/.test(html)) {
    console.error(`  ✗ page    ${homeRes.status} ${path} — Cloudflare challenge. Route via proxy: --base <url> or VOZ_BASE env`);
    stats.fail = 'cloudflare';
    return { ok: false };
  }
  if (!/data-logged-in="true"/.test(html)) {
    console.error(`  ✗ page    ${homeRes.status} ${path} — guest session, xf_user/xf_session expired. Re-export cookies.`);
    stats.fail = 'guest';
    return { ok: false };
  }
  const csrf = (html.match(/csrf:\s*'([^']+)'/) || [])[1];
  const items = parseAdItems(html);
  const pageToken = readXfrToken(html);
  console.log(`  ✓ page    ${homeRes.status} ${path}  csrf=${csrf ? 'yes' : 'MISSING'}  ads=${items.length}  xfr=${pageToken ? 'ok' : '–'}`);

  // Anti-adblock pass pixel (p1 powerAPITag, b0 decoy ok, r1 reachable).
  // Real page emits it via `new Image()` → fetch metadata is image/no-cors,
  // not document/navigate.
  await pause();
  const imgHeaders = headers({ 'Sec-Fetch-Dest': 'image', 'Sec-Fetch-Mode': 'no-cors', 'Accept': 'image/avif,image/webp,*/*' });
  delete imgHeaders['Sec-Fetch-User'];
  const ping = await fetch(`${SITE}/xfmg.php?s=d:u:p1b0r1e0&n=${Math.random().toString(36).slice(2)}`, {
    headers: imgHeaders,
  }).catch((e) => ({ status: 0, err: String(e) }));
  if (ping.headers) absorbSetCookies(ping);
  stats.pixels++;
  const pixelOk = ping.status === 204;
  console.log(`  ${pixelOk ? '✓' : '✗'} pixel   ${ping.status || ping.err}${pixelOk ? '  (adblock-check passed)' : ''}`);

  // Siropu track-view per ad item — the main supporter signal.
  if (csrf && items.length) {
    for (const { id, position } of items) {
      await pause();
      // Real XF.ajax posts JSON with _xfRequestUri — mirror it exactly.
      const body = JSON.stringify({
        position_id: position,
        _xfResponseType: 'json',
        _xfWithData: 1,
        _xfRequestUri: path,
        _xfToken: csrf,
      });
      const xhrHeaders = headers({
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        'Accept': 'application/json',
        'Sec-Fetch-Dest': 'empty',
        'Sec-Fetch-Mode': 'cors',
        'Sec-Fetch-Site': 'same-origin',
        'Origin': SITE,
        'Referer': `${SITE}${path}`,
      });
      delete xhrHeaders['Sec-Fetch-User'];
      const r = await fetch(`${SITE}/index.php?sam-item/${id}/track-view`, {
        method: 'POST',
        headers: xhrHeaders,
        body,
      });
      absorbSetCookies(r);
      const txt = await r.text();
      const ok = /"status"\s*:\s*"ok"/.test(txt);
      stats.tracks++;
      if (ok) stats.trackOk++;
      console.log(`  ${ok ? '✓' : '✗'} track   ${r.status} ${ok ? 'ok' : txt.slice(0, 80)}  (item ${id} @${position})`);
    }
  } else {
    console.log(`  – track   skipped (${!csrf ? 'no csrf' : 'no ad items on page'})`);
  }

  // Ads "rendered" proof last: mirrors the watchdog writing xf_ls after the
  // ad-view POST, so the next XF request carries it.
  writeXfLs(pageToken);
  return { ok: true, html };
}

async function run(i) {
  const page = PAGES[pageIndex++ % PAGES.length];
  console.log(`\n[${ts()}] burst ${i}/${BURSTS}`);
  const first = await visit(page);
  if (!first.ok) return false;

  // Open a random thread from the listing — like a real reader clicking in.
  const threads = parseThreads(first.html);
  if (threads.length) {
    const thread = threads[(Math.random() * threads.length) | 0];
    await pause();
    const v = await visit(thread);
    return v.ok;
  }
  return true;
}

async function burst() {
  let allOk = true;
  for (let i = 1; i <= BURSTS; i++) {
    const ok = await run(i);
    if (has('persist')) persistCookies(cookieFile);
    if (!ok) { allOk = false; break; }
    if (i < BURSTS) await pause();
  }
  return allOk;
}

// Run all accounts — one failure doesn't stop the rest.
async function runAccount(name) {
  stats = newStats();
  const tStart = Date.now();
  const route = PROXYING ? 'proxy (hidden)' : 'voz.vn (direct)';
  console.log(`┌─ ${name} · voz supporter ping`);
  console.log(`│  route  ${route}`);
  console.log(`│  mode   ${LOOP ? `loop ${Math.round(LOOP / 60e3)}min` : 'once'} · ${BURSTS} bursts · ${cookiePairs.length} cookies`);
  const okAll = await burst();
  console.log(`└─ ${name} done in ${((Date.now() - tStart) / 1000).toFixed(1)}s — pages ${stats.pages} · pixel ${stats.pixels} · track ${stats.trackOk}/${stats.tracks} ok${stats.fail ? ` · FAIL: ${stats.fail}` : ''}`);
  return okAll;
}

// Prepare jar for account; cf_clearance dropped when proxying.
function armAccount(acc) {
  const { format, pairs } = pairsOf(acc.export);
  cookieFormat = format;
  cookiePairs = PROXYING ? pairs.filter((c) => c.name !== 'cf_clearance') : pairs;
  acc.pairs = cookiePairs; // live ref for persistCookies
  xfLs = ''; // tokens are session-scoped — no bleed across accounts
}

let anyFail = false;
for (const acc of ACCOUNTS) {
  armAccount(acc);
  const ok = await runAccount(acc.name);
  if (has('persist')) persistCookies(cookieFile);
  if (!ok) anyFail = true;
}
// exitCode, not exit() — lets in-flight undici handles close cleanly
// (exit() crashes libuv UV_HANDLE_CLOSING assert on Windows).
if (anyFail && !LOOP) process.exitCode = 1;
if (LOOP) setInterval(async () => {
  for (const acc of ACCOUNTS) {
    armAccount(acc);
    await runAccount(acc.name);
    if (has('persist')) persistCookies(cookieFile);
  }
}, LOOP);
