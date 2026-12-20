import crypto from 'node:crypto';

export function sha1(text) {
  return crypto.createHash('sha1').update(String(text)).digest('hex');
}

export function shortHash(value, len = 12) {
  return crypto.createHash('sha1').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex').slice(0, len);
}

export function uid(prefix = '') {
  return prefix + crypto.randomUUID().replace(/-/g, '');
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Run async tasks with bounded concurrency. Errors are returned per item. */
export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      try {
        results[index] = await fn(items[index], index);
      } catch (error) {
        results[index] = { error };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

export function stripHtml(html) {
  if (!html) return '';
  return String(html)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Convert 2026-01-06 / 2026年1月6日 / 20260106 to 2026-01-06. */
export function normalizeDate(value) {
  if (!value) return '';
  const text = String(value).trim();
  if (!text || /待定|长期|无/.test(text)) return '';
  let m = text.match(/(\d{4})[-/年.](\d{1,2})[-/月.](\d{1,2})/);
  if (m) return `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`;
  m = text.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  return '';
}

/** Parse a date range such as "2023-09-01至2028-12-31" or "20261030-20261231". */
export function parseDateRange(value) {
  if (!value) return { onlineDate: '', offlineDate: '' };
  const text = String(value);
  const parts = text.split(/至|~|—|－|-{1,2}(?=\d{4})/).map((s) => s.trim()).filter(Boolean);
  if (parts.length >= 2) {
    return { onlineDate: normalizeDate(parts[0]), offlineDate: normalizeDate(parts[1]) };
  }
  return { onlineDate: normalizeDate(parts[0]), offlineDate: '' };
}

/** Extract the first numeric price from text like "59元/月(全周期)" or "59". */
export function parsePrice(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).replace(/,/g, '');
  const m = text.match(/(\d+(?:\.\d+)?)/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

export function parsePriceUnit(value) {
  if (!value) return '';
  const text = String(value);
  if (/次/.test(text)) return '元/次';
  if (/年/.test(text)) return '元/年';
  if (/月/.test(text)) return '元/月';
  if (/日|天/.test(text)) return '元/日';
  return '';
}

const CN_NUMBER = { 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

export function chineseDateToIso(value) {
  if (!value) return '';
  const text = String(value);
  let m = text.match(/(\d{4})年(?:\s*)(\d{1,2})月(?:\s*)(\d{1,2})日/);
  if (m) return `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`;
  m = text.match(/(\d{4})[./-](\d{1,2})[./-](\d{1,2})/);
  if (m) return `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`;
  if (/待定|长期|无/.test(text)) return '';
  return '';
}

/** "5GB" / "200分钟" / "0" → display number + unit. */
export function splitAmount(value, fallbackUnit = '') {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'number') return value === 0 ? '' : `${value}${fallbackUnit}`;
  const text = String(value).trim();
  if (!text || text === '0') return '';
  if (/^\d+(?:\.\d+)?$/.test(text)) return text + fallbackUnit;
  return text;
}

export function uniq(array) {
  return [...new Set(array.filter(Boolean))];
}

export function todayIso() {
  const now = new Date();
  const cst = new Date(now.getTime() + 8 * 3600 * 1000);
  return cst.toISOString().slice(0, 10);
}

/** Stable object hash ignoring undefined keys and ordering of object keys. */
export function stableHash(value) {
  return shortHash(typeof value === 'string' ? value : JSON.stringify(sortValue(value)), 16);
}

function sortValue(value) {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) out[key] = sortValue(value[key]);
    }
    return out;
  }
  return value;
}

export function safeJsonParse(text, fallback = null) {
  try { return JSON.parse(text); } catch { return fallback; }
}

export function compactNumber(n) {
  if (n >= 10000) return `${(n / 10000).toFixed(1)}万`;
  return String(n);
}
