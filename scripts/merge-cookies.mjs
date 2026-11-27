#!/usr/bin/env node
// merge-cookies.mjs — collect selected VOZ_COOKIES_<n> env vars into
// cookies.json ({n: export} map) for the ping script.
//
// ACCOUNTS env: comma list of numbers to merge, e.g. "1,2,3" → reads
// VOZ_COOKIES_1, VOZ_COOKIES_2, VOZ_COOKIES_3. Unset/empty → "1".

import { writeFileSync } from 'node:fs';

const wanted = (process.env.ACCOUNTS || '1')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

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
