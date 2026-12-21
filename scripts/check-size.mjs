#!/usr/bin/env node
/**
 * CI size budget for the published site.
 * GitHub Pages has a 1 GB soft limit; keep a large safety margin.
 *
 *   SIZE_WARN_MB=600  print a warning (default)
 *   SIZE_FAIL_MB=800  fail the build (default)
 */
import fs from 'node:fs';
import path from 'node:path';
import { PUBLIC_DIR, DATA_DIR } from './lib/repo.mjs';

function dirSize(dir) {
  let total = 0;
  let files = 0;
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        total += fs.statSync(full).size;
        files += 1;
      }
    }
  };
  walk(dir);
  return { total, files };
}

const site = dirSize(PUBLIC_DIR);
const data = dirSize(DATA_DIR);
const warn = Number(process.env.SIZE_WARN_MB || 600) * 1024 * 1024;
const fail = Number(process.env.SIZE_FAIL_MB || 800) * 1024 * 1024;
const mb = (n) => `${(n / 1024 / 1024).toFixed(2)} MB`;

console.log(`[size] public: ${mb(site.total)} (${site.files} files)`);
console.log(`[size] public/data: ${mb(data.total)} (${data.files} files)`);

if (site.total >= fail) {
  console.error(`[size] FAIL: site exceeds ${mb(fail)}`);
  process.exit(1);
}
if (site.total >= warn) {
  console.warn(`[size] WARNING: site exceeds ${mb(warn)}; consider moving old history to an archive branch`);
}
