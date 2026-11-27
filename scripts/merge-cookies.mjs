#!/usr/bin/env node
// merge-cookies.mjs — collect selected VOZ_COOKIES_<n> env vars into
// cookies.json ({n: export} map) for the ping script.
//
// ACCOUNTS env: bare number "3" → slots 1,2,3; or comma list "1,3"
// for explicit picks. Reads VOZ_COOKIES_<n>. Unset/empty → "1".

import { writeFileSync } from 'node:fs';

const raw = (process.env.ACCOUNTS || '1').trim();
let wanted;
if (/^\d+$/.test(raw)) {
  const n = Math.min(Math.max(parseInt(raw, 10), 1), 16);
  wanted = Array.from({ length: n }, (_, i) => String(i + 1));
} else {
  wanted = raw.split(',').map((s) => s.trim()).filter(Boolean);
}

const out = {};
const missing = [];
for (const n of wanted) {
  const value = (process.env[`VOZ_COOKIES_${n}`] || '').trim();
  if (!value) { missing.push(n); continue; }
  try {
    out[n] = JSON.parse(value);   // export pasted as JSON
  } catch {
    out[n] = value;               // raw "a=1; b=2" header string
  }
}
for (const n of missing) {
  console.warn(`::warning::account ${n} listed in ACCOUNTS but VOZ_COOKIES_${n} secret is empty/missing`);
}
const names = Object.keys(out).sort((a, b) => a - b);
if (!names.length) {
  console.error('No usable VOZ_COOKIES_* secrets. Set them in repo Settings - Secrets - Actions.');
  process.exit(1);
}
writeFileSync('cookies.json', JSON.stringify(out, null, 2) + '\n');
console.log(`merged ${names.length} account(s): ${names.join(', ')}`);