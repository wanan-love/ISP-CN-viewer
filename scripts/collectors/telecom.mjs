/**
 * China Telecom (中国电信) tariff collector.
 *
 * The tariffZone page is protected by a Ruishu (瑞数) dynamic challenge.
 * A real (non-headless) browser is used to obtain the WAF cookies, then we
 * issue XHRs from inside that page. The page's own security hook encrypts
 * query parameters into `zgk12BhG` automatically, exactly like the official
 * page does.
 *
 * In GitHub Actions this script must run under xvfb:
 *   xvfb-run -a node scripts/collect.mjs --carriers=ctcc
 */
import * as cheerio from 'cheerio';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CTCC_NATIONAL_CODE, CTCC_PROVINCE_CODES, PROVINCES } from '../lib/constants.mjs';
import { makeItem } from '../lib/item.mjs';
import { normalizeDate, parsePrice, parsePriceUnit, parseDateRange, shortHash, sleep, stripHtml, uniq } from '../lib/util.mjs';

const PORTAL = 'https://www.189.cn/tariffZone/';
const PAGE_REFERER = 'https://www.189.cn/tariffZone/';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36';

function parseJbxx(html) {
  const $ = cheerio.load(`<div id="__root">${html || ''}</div>`);
  const fields = [];
  $('#__root p').each((_, el) => {
    const p = $(el);
    const dark = p.find('span.dark').first();
    if (!dark.length) return;
    const label = dark.text().replace(/[：:]\s*$/, '').trim();
    const full = p.text().trim();
    let value = full.startsWith(dark.text()) ? full.slice(dark.text().length) : full;
    value = value.replace(/^[：:]\s*/, '').trim();
    if (label && value) fields.push([label, value]);
  });
  return fields;
}

function parseContentTable(html) {
  if (!html) return '';
  const $ = cheerio.load(`<div id="__root">${html}</div>`);
  const parts = [];
  $('#__root table').each((_, table) => {
    const headers = $(table).find('tr').first().find('th').map((__, th) => $(th).text().trim()).get();
    $(table).find('tr').slice(1).each((__, tr) => {
      const cells = $(tr).find('td').map((___, td) => $(td).text().trim()).get();
      cells.forEach((cell, i) => {
        if (cell) parts.push(`${headers[i] || `项目${i + 1}`} ${cell}`);
      });
    });
  });
  return parts.join(' · ');
}

function normalize(raw, scope, regionCode, categoryGroup) {
  const jbxxFields = parseJbxx(raw.jbxx);
  const fieldMap = Object.fromEntries(jbxxFields);
  const priceText = fieldMap['资费标准'] || '';
  const price = parsePrice(priceText);
  const range = parseDateRange(fieldMap['上下线时间'] || '');
  const onlineDate = range.onlineDate;
  const offlineDate = range.offlineDate;
  const content = parseContentTable(raw.ffnr);
  const fields = [];
  const add = (label, value) => {
    const text = value === null || value === undefined ? '' : String(value).trim();
    if (text) fields.push([label, text]);
  };

  for (const [label, value] of jbxxFields) add(label, value);
  add('套餐内容', content);
  add('资费说明', stripHtml(raw.other_content));
  add('超出资费', raw.extra_fees);
  add('其他费用', raw.other_fees);
  add('其他说明', raw.others);
  add('资费类型', raw.lable1Name || categoryGroup);

  const name = String(raw.name || '').trim();
  const rawId = String(raw.id || '').trim();
  const reportNo = String(raw.report_no || '').trim();
  // Never fall back to name alone: same name in different regions can have
  // different contents. Include the content fingerprint in synthetic IDs.
  const fallbackId = reportNo
    ? `${reportNo}:${shortHash(fields)}`
    : `${regionCode || scope}:${name}:${shortHash(fields)}`;
  const id = rawId || fallbackId;
  const summary = content || stripHtml(raw.other_content).slice(0, 90);
  const isExpired = offlineDate && offlineDate < new Date().toISOString().slice(0, 10);

  return makeItem({
    id: `ctcc:${id}`,
    name,
    carrier: 'ctcc',
    source: '中国电信资费公示',
    scope,
    region: scope === 'national' ? 'national' : regionCode,
    regions: scope === 'national' ? [] : [regionCode],
    category: raw.lable1Name || categoryGroup || '其他',
    subcategory: '',
    price,
    priceText,
    status: isExpired ? 'archived' : 'active',
    onlineDate,
    offlineDate,
    reportNo,
    summary,
    fields,
  });
}

/**
 * Ruishu detects Playwright's automation flags, so we start the browser as a
 * normal process with a remote debugging port and attach over CDP.
 */
async function launchBrowser() {
  const candidates = [
    process.env.PW_EXECUTABLE_PATH,
    process.env.CHROME_PATH,
    (() => { try { return chromium.executablePath(); } catch { return ''; } })(),
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  const executablePath = candidates.find((candidate) => fs.existsSync(candidate));
  if (!executablePath) throw new Error('找不到 Chromium/Chrome，可设置 PW_EXECUTABLE_PATH');

  const port = 9300 + Math.floor(Math.random() * 500);
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tariff-ctcc-'));
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-dev-shm-usage',
    '--no-sandbox',
    '--window-size=1366,900',
    'about:blank',
  ];
  if (process.env.PW_HEADLESS === '1') args.unshift('--headless=new');
  const proc = spawn(executablePath, args, { stdio: 'ignore' });

  let browser;
  for (let i = 0; i < 40; i++) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
      break;
    } catch {
      await sleep(500);
    }
  }
  if (!browser) {
    proc.kill();
    throw new Error('浏览器调试端口未能启动');
  }
  const cleanup = async () => {
    await browser.close().catch(() => {});
    proc.kill();
    setTimeout(() => { try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {} }, 1000);
  };
  return { browser, cleanup };
}

async function waitForPortal(page) {
  let lastText = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    const apiResponse = page.waitForResponse((r) => r.url().includes('/bss/tariffZone/newTarifZone12List.do'), { timeout: 90_000 }).catch(() => null);
    await page.goto(PORTAL, { waitUntil: 'domcontentloaded', timeout: 120_000 });
    await apiResponse;
    await page.waitForTimeout(8000);
    lastText = await page.evaluate(() => document.body.innerText).catch(() => '');
    if (lastText && lastText.includes('资费')) return;
    if (process.env.PW_DEBUG === '1') console.log('[ctcc] 页面文本:', lastText.slice(0, 200));
    await page.waitForTimeout(2000);
  }
  throw new Error(`电信资费页面未能加载（可能被 WAF 拦截）: ${lastText.slice(0, 80)}`);
}

/** XHR from inside the page so the WAF request hook signs the URL. */
async function fetchInPage(page, url) {
  return page.evaluate(async (target) => {
    return new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', target, true);
      xhr.timeout = 60000;
      xhr.onload = () => resolve({ status: xhr.status, text: xhr.responseText });
      xhr.onerror = () => resolve({ status: 0, text: '' });
      xhr.ontimeout = () => resolve({ status: 0, text: 'timeout' });
      xhr.send();
    });
  }, url);
}

async function requestJson(page, url, { retries = 3 } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetchInPage(page, url);
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
      const json = JSON.parse(res.text);
      if (json.code !== '0') throw new Error(`code=${json.code} ${json.errorDescription || ''}`);
      return json;
    } catch (error) {
      lastError = error;
      if (attempt < retries) await sleep(1200 * (attempt + 1));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function collectScope(page, provCode, scope, regionCode, errors) {
  const items = [];
  let categories;
  try {
    categories = await requestJson(page, `/bss/tariffZone/newTarifZone12List.do?provCode=${encodeURIComponent(provCode)}`);
  } catch (error) {
    errors.push(`${regionCode} 分类: ${error.message}`);
    return items;
  }
  const lables = (categories.dataObject || []).sort((a, b) => (a.lable1Sort || 0) - (b.lable1Sort || 0));
  for (const lable of lables) {
    if (!lable.lable1Id) continue;
    try {
      const res = await requestJson(
        page,
        `/bss/tariffZone/newTarifZone3Title.do?provCode=${encodeURIComponent(provCode)}&lable1Id=${encodeURIComponent(lable.lable1Id)}`,
      );
      for (const raw of res.dataObject || []) {
        try {
          items.push(normalize(raw, scope, regionCode, lable.lable1Name));
        } catch (error) {
          errors.push(`${regionCode} ${raw.name || ''}: ${error.message}`);
        }
      }
    } catch (error) {
      errors.push(`${regionCode} ${lable.lable1Name || lable.lable1Id}: ${error.message}`);
    }
    await sleep(120);
  }
  return items;
}

export async function collectCtcc(opts = {}) {
  const targets = opts.provinces && opts.provinces.length
    ? PROVINCES.filter((p) => opts.provinces.includes(p.code) || opts.provinces.includes(p.name))
    : PROVINCES;
  const startedAt = new Date().toISOString();
  const errors = [];
  const items = new Map();
  let launched;
  try {
    launched = await launchBrowser();
    const context = launched.browser.contexts()[0] || await launched.browser.newContext({ locale: 'zh-CN', userAgent: UA, viewport: { width: 1366, height: 900 } });
    const page = await context.newPage();
    page.setDefaultTimeout(0);
    await waitForPortal(page);
    if (opts.onProgress) opts.onProgress('电信 WAF 校验通过，开始采集');

    // National / group tariffs first.
    const national = await collectScope(page, CTCC_NATIONAL_CODE, 'national', 'national', errors);
    for (const item of national) items.set(item.id, item);
    if (opts.onProgress) opts.onProgress(`集团资费: ${national.length} 条`);

    for (const province of targets) {
      const provCode = CTCC_PROVINCE_CODES[province.name];
      if (!provCode) continue;
      const list = await collectScope(page, provCode, 'province', province.code, errors);
      for (const item of list) {
        const existing = items.get(item.id);
        if (!existing) items.set(item.id, item);
        else if (existing.scope === 'province') existing.regions = uniq([...existing.regions, ...item.regions]);
      }
      if (opts.onProgress) opts.onProgress(`${province.name}: ${list.length} 条`);
      await sleep(150);
    }
  } finally {
    if (launched) await launched.cleanup();
  }

  return {
    carrier: 'ctcc',
    items: [...items.values()],
    errors,
    stats: { provinces: targets.length, startedAt, finishedAt: new Date().toISOString() },
  };
}
