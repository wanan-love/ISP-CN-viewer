import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const PUBLIC_DIR = path.join(ROOT, 'public');
export const DATA_DIR = path.join(PUBLIC_DIR, 'data');
export const STATE_DIR = path.join(DATA_DIR, '_state');
export const HISTORY_DIR = path.join(DATA_DIR, 'history');

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

/** Read a JSON file, transparently falling back to the .json.gz variant. */
export function readJson(file, fallback = null) {
  for (const candidate of [file, `${file}.gz`]) {
    try {
      const raw = fs.readFileSync(candidate);
      const text = candidate.endsWith('.gz') ? zlib.gunzipSync(raw).toString('utf8') : raw.toString('utf8');
      return JSON.parse(text);
    } catch {
      // try the next representation
    }
  }
  return fallback;
}

/**
 * Write JSON either as plain text or as a gzip file (removing the other form).
 * Static data uses gzip to keep the Pages artifact and Git working tree small;
 * manifest/history-index stay plain so they remain easy to inspect externally.
 */
export function writeJson(file, value, { gzip = false } = {}) {
  ensureDir(path.dirname(file));
  const text = JSON.stringify(value);
  if (gzip) {
    fs.writeFileSync(`${file}.gz`, zlib.gzipSync(Buffer.from(text), { level: 9 }));
    fs.rmSync(file, { force: true });
  } else {
    fs.writeFileSync(file, text);
    fs.rmSync(`${file}.gz`, { force: true });
  }
}

/** Write only when the serialized content actually changed. Returns true on change. */
export function writeJsonIfChanged(file, value, { gzip = false } = {}) {
  const next = JSON.stringify(value);
  const existing = readJson(file, undefined);
  const hasGz = fs.existsSync(`${file}.gz`);
  const hasPlain = fs.existsSync(file);
  if (existing !== undefined && JSON.stringify(existing) === next) {
    if ((gzip && hasGz) || (!gzip && hasPlain && !hasGz)) return false;
  }
  writeJson(file, value, { gzip });
  return true;
}

export function listDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return [];
  }
}

export function shardOf(id) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return (h % 16).toString(16);
}
