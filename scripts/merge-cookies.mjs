#!/usr/bin/env node

import { writeFileSync } from 'node:fs';

const secrets = JSON.parse(process.env.SECRETS_JSON || '{}');
const out = {};
for (const [key, value] of Object.entries(secrets)) {
  if (!/^VOZ_COOKIES_/i.test(key) || !value) continue;
  const name = key.slice('VOZ_COOKIES_'.length).toLowerCase();
  try {
    out[name] = JSON.parse(value);
  } catch {
    out[name] = value;
  }
}
const names = Object.keys(out);
if (!names.length) {
  console.error('No VOZ_COOKIES_* secrets found. Create VOZ_COOKIES_1, VOZ_COOKIES_2, ... in repo Settings.');
  process.exit(1);
}
writeFileSync('cookies.json', JSON.stringify(out, null, 2) + '\n');
console.log(`merged ${names.length} account(s): ${names.join(', ')}`);
