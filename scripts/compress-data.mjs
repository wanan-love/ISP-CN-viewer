#!/usr/bin/env node
/**
 * One-shot / CI migration: gzip all large static data files.
 *
 * Keep manifest.json and history/index.json plain because they are tiny and
 * are also useful to inspect directly. Everything else (carrier indexes,
 * detail shards, history months, state and latest changes) is written as
 * .json.gz, which cuts public/data from ~181 MB to ~29 MB.
 *
 * Safe to run repeatedly: files that are already .json.gz are skipped.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { DATA_DIR } from './lib/repo.mjs';

const KEEP_PLAIN = new Set([
  path.join(DATA_DIR, 'manifest.json'),
  path.join(DATA_DIR, 'history', 'index.json'),
]);

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.isFile() && entry.name.endsWith('.json') && !KEEP_PLAIN.has(full)) out.push(full);
  }
  return out;
}

let changed = 0;
let rawBytes = 0;
let gzBytes = 0;
for (const file of walk(DATA_DIR)) {
  const raw = fs.readFileSync(file);
  const gz = zlib.gzipSync(raw, { level: 9 });
  fs.writeFileSync(`${file}.gz`, gz);
  fs.rmSync(file, { force: true });
  changed += 1;
  rawBytes += raw.length;
  gzBytes += gz.length;
}

const fmt = (n) => `${(n / 1024 / 1024).toFixed(2)} MB`;
console.log(`[compress] ${changed} files: ${fmt(rawBytes)} -> ${fmt(gzBytes)}`);
