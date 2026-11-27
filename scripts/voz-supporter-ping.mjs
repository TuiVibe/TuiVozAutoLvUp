#!/usr/bin/env node
/**
 * voz-supporter-ping.mjs — mimic a real voz.vn page view's supporter telemetry.
 *
 * Sends:  GET /xfmg.php?s=d:u:p1b0r1e0 (anti-adblock pass pixel)
 *         POST /index.php?sam-item/<id>/track-view (Siropu view, _xfToken)
 *
 * Usage:  node voz-supporter-ping.mjs --cookies cookies.json [--base <url>]
 *         [--once | --loop 10m] [--bursts 3] [--persist]
 * Env:    COOKIES_FILE, VOZ_BASE
 * Cookies: Cookie-Editor array, {name:value} map, or raw "a=1; b=2" header.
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

// Cookie jar
let cookieFormat = 'header';   // 'array' | 'map' | 'header' — input file shape
let cookiePairs = [];          // working jar [{name, value}]

function parseCookieHeader(header) {
  return header.split(';').map((s) => s.trim()).filter(Boolean).map((s) => {
    const i = s.indexOf('=');
    return i < 0 ? { name: s, value: '' } : { name: s.slice(0, i), value: s.slice(i + 1) };
  });
}

function jar() {
  return cookiePairs.map((c) => `${c.name}=${c.value}`).join('; ');
}

function loadCookies(file) {
  const raw = readFileSync(file, 'utf8').trim();
  const parsed = raw.startsWith('{') || raw.startsWith('[') ? JSON.parse(raw) : null;
  if (Array.isArray(parsed)) {
    cookieFormat = 'array';
    cookiePairs = parsed.filter((c) => c && c.name).map((c) => ({ name: c.name, value: String(c.value ?? '') }));
    return;
  }
  if (parsed && typeof parsed === 'object') {
    cookieFormat = 'map';
    cookiePairs = Object.entries(parsed).map(([name, value]) => ({ name, value: String(value) }));
    return;
  }
  cookieFormat = 'header';
  cookiePairs = parseCookieHeader(raw);
}

function persistCookies(file) {
  // Write back in the file's original shape; header-string files skipped.
  if (cookieFormat === 'array') {
    const prev = JSON.parse(readFileSync(file, 'utf8'));
    const idx = new Map(prev.map((c, i) => [c.name, i]));
    for (const { name, value } of cookiePairs) {
      if (idx.has(name)) prev[idx.get(name)].value = value;
      else prev.push({ name, value, domain: '.voz.vn', path: '/' });
    }
    writeFileSync(file, JSON.stringify(prev, null, 2) + '\n');
  } else if (cookieFormat === 'map') {
    const obj = {};
    for (const { name, value } of cookiePairs) obj[name] = value;
    writeFileSync(file, JSON.stringify(obj, null, 2) + '\n');
  }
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
loadCookies(cookieFile);
// Proxying? Drop cf_clearance — IP-bound, foreign-IP clearance triggers worse challenges.
if (!/:\/\/(?:www\.)?voz\.vn/.test(SITE)) {
  cookiePairs = cookiePairs.filter((c) => c.name !== 'cf_clearance');
}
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pause = () => sleep(REQ_GAP_MS[0] + Math.random() * REQ_GAP_MS[1]);
const ts = () => new Date().toISOString().slice(11, 19); // HH:MM:SS
let pageIndex = 0;
const stats = { pages: 0, pixels: 0, tracks: 0, trackOk: 0, fail: null };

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
  console.log(`  ✓ page    ${homeRes.status} ${path}  csrf=${csrf ? 'yes' : 'MISSING'}  ads=${items.length}`);

  // Anti-adblock pass pixel (p1 powerAPITag, b0 decoy ok, r1 reachable).
  await pause();
  const ping = await fetch(`${SITE}/xfmg.php?s=d:u:p1b0r1e0&n=${Math.random().toString(36).slice(2)}`, {
    headers: headers(),
  }).catch((e) => ({ status: 0, err: String(e) }));
  if (ping.headers) absorbSetCookies(ping);
  stats.pixels++;
  const pixelOk = ping.status === 204;
  console.log(`  ${pixelOk ? '✓' : '✗'} pixel   ${ping.status || ping.err}${pixelOk ? '  (adblock-check passed)' : ''}`);

  // Siropu track-view per ad item — the main supporter signal.
  if (csrf && items.length) {
    for (const { id, position } of items) {
      await pause();
      const body = new URLSearchParams({
        position_id: position,
        _xfToken: csrf,
        _xfResponseType: 'json',
        _xfWithData: '1',
      }).toString();
      const r = await fetch(`${SITE}/index.php?sam-item/${id}/track-view`, {
        method: 'POST',
        headers: headers({
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'X-Requested-With': 'XMLHttpRequest',
          'Accept': 'application/json, text/javascript, */*; q=0.01',
          'Sec-Fetch-Dest': 'empty',
          'Sec-Fetch-Mode': 'cors',
          'Sec-Fetch-Site': 'same-origin',
          'Origin': SITE,
        }),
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

const tStart = Date.now();
// Show route type, not the URL — proxy base is a secret, keep it out of logs.
const route = /:\/\/(?:www\.)?voz\.vn/.test(SITE) ? 'voz.vn (direct)' : 'proxy (hidden)';
console.log(`┌─ voz supporter ping`);
console.log(`│  route  ${route}`);
console.log(`│  mode   ${LOOP ? `loop ${Math.round(LOOP / 60e3)}min` : 'once'} · ${BURSTS} bursts · ${cookiePairs.length} cookies`);
const okAll = await burst();
console.log(`└─ done in ${((Date.now() - tStart) / 1000).toFixed(1)}s — pages ${stats.pages} · pixel ${stats.pixels} · track ${stats.trackOk}/${stats.tracks} ok${stats.fail ? ` · FAIL: ${stats.fail}` : ''}`);
// exitCode, not exit() — lets in-flight undici handles close cleanly
// (exit() crashes libuv UV_HANDLE_CLOSING assert on Windows).
if (!okAll && !LOOP) process.exitCode = 1;
if (LOOP) setInterval(burst, LOOP);
