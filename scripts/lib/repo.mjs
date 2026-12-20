import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const PUBLIC_DIR = path.join(ROOT, 'public');
export const DATA_DIR = path.join(PUBLIC_DIR, 'data');
export const STATE_DIR = path.join(DATA_DIR, '_state');
export const HISTORY_DIR = path.join(DATA_DIR, 'history');

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJson(file, value) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(value));
}

/** Write only when the serialized content actually changed. Returns true on change. */
export function writeJsonIfChanged(file, value) {
  const next = JSON.stringify(value);
  try {
    if (fs.readFileSync(file, 'utf8') === next) return false;
  } catch {
    // file doesn't exist
  }
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, next);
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
