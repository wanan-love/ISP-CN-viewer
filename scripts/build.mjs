/**
 * Static data builder.
 *
 * Turns normalised collector output into the lazy-loadable data tree used by
 * the website, while preserving history:
 *
 *   public/data/<carrier>/<region>/index.json.gz    compact list records
 *   public/data/<carrier>/<region>/detail/<0-f>.json.gz full records (16 shards)
 *   public/data/history/YYYY-MM.json.gz             change events with snapshots
 *   public/data/_state/<carrier>.json.gz            diff state (id → hash)
 *   public/data/manifest.json                       site metadata (plain)
 *   public/data/changes/latest.json.gz              events of the latest run
 */
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { CARRIERS, PROVINCES, REGION_NAMES, regionName } from './lib/constants.mjs';
import { indexRecord, itemDiff } from './lib/item.mjs';
import { shortHash, uniq } from './lib/util.mjs';
import {
  DATA_DIR, HISTORY_DIR, STATE_DIR, ensureDir, listDirs, readJson, shardOf, writeJson, writeJsonIfChanged,
} from './lib/repo.mjs';

function cstDate(iso = new Date().toISOString()) {
  const date = new Date(new Date(iso).getTime() + 8 * 3600 * 1000);
  return date.toISOString().slice(0, 10);
}

function monthOf(dateStr) {
  return dateStr.slice(0, 7);
}

function regionMeta(code) {
  if (code === 'national') return { code: 'national', name: '全国', scope: 'national' };
  return { code, name: REGION_NAMES[code] || code, scope: 'province' };
}

function loadOldIndexes(carrier) {
  const dir = path.join(DATA_DIR, carrier);
  const byRegion = new Map();
  for (const region of listDirs(dir)) {
    const index = readJson(path.join(dir, region, 'index.json'), []);
    if (Array.isArray(index)) byRegion.set(region, new Map(index.map((record) => [record.i, record])));
  }
  return byRegion;
}

function loadDetail(carrier, region, id) {
  const file = path.join(DATA_DIR, carrier, region, 'detail', `${shardOf(id)}.json`);
  const shard = readJson(file);
  return shard?.items?.[id] || null;
}

function minimalItem(record, carrier) {
  return {
    id: record.i, name: record.n, carrier, scope: record.sc === 0 ? 'national' : 'province',
    region: '', regions: record.rg || [], category: record.c, subcategory: record.s,
    price: record.v, priceText: record.p, status: record.st === 1 ? 'archived' : 'active',
    onlineDate: record.on, offlineDate: record.off, reportNo: record.r, summary: '', fields: [], hash: '',
  };
}

function writeDetailShard(carrier, region, item) {
  const shard = shardOf(item.id);
  const file = path.join(DATA_DIR, carrier, region, 'detail', `${shard}.json`);
  const data = readJson(file, { items: {} });
  data.items = data.items || {};
  data.items[item.id] = item;
  writeJson(file, data, { gzip: true });
}

function appendHistory(events, runId) {
  if (!events.length) return [];
  ensureDir(HISTORY_DIR);
  const byMonth = new Map();
  for (const event of events) {
    const month = monthOf(event.date);
    if (!byMonth.has(month)) byMonth.set(month, []);
    byMonth.get(month).push(event);
  }
  for (const [month, list] of byMonth) {
    const file = path.join(HISTORY_DIR, `${month}.json`);
    const existing = readJson(file, []);
    const seen = new Set(existing.map((e) => e.eid));
    const merged = existing.concat(list.filter((e) => !seen.has(e.eid)));
    merged.sort((a, b) => String(a.at).localeCompare(String(b.at)));
    writeJson(file, merged, { gzip: true });
  }
  return [...byMonth.keys()];
}

export function buildHistoryIndex() {
  ensureDir(HISTORY_DIR);
  const byMonth = new Map();
  for (const name of fs.readdirSync(HISTORY_DIR)) {
    const match = name.match(/^(\d{4}-\d{2})\.json(?:\.gz)?$/);
    if (!match) continue;
    const data = readJson(path.join(HISTORY_DIR, name), []);
    byMonth.set(match[1], { month: match[1], count: Array.isArray(data) ? data.length : 0 });
  }
  const months = [...byMonth.values()].sort((a, b) => b.month.localeCompare(a.month));
  writeJson(path.join(HISTORY_DIR, 'index.json'), months);
  return months;
}

function buildCarrier(result, opts) {
  const { carrier } = result;
  const partial = opts.partialRegions && opts.partialRegions.length > 0;
  const partialSet = new Set(opts.partialRegions || []);
  const stateFile = path.join(STATE_DIR, `${carrier}.json`);
  const state = readJson(stateFile, null);
  const isBaseline = !state || !state.items || opts.baseline;

  // Guard against a failed crawl wiping data (including first-run baselines).
  if (!result.items || !result.items.length) {
    return { carrier, events: [], errors: result.errors || [], skipped: '采集结果为空，保留原有数据' };
  }

  const isCuccRaw = carrier === 'cucc';
  let items = result.items;
  if (partial) {
    items = items.filter((item) => item.scope === 'province' && (isCuccRaw
      ? (item.regions || [item.region]).some((r) => partialSet.has(r))
      : partialSet.has(item.region)));
    items = items.filter((item) => state?.items?.[item.id]?.r !== 'national');
  }

  const newMap = new Map(items.map((item) => [item.id, item]));
  const oldIndexes = loadOldIndexes(carrier);
  const events = [];
  const vacated = new Map();
  const runId = opts.runId || String(Date.now());
  const today = cstDate();

  // Compare new items against previous state.
  for (const item of items) {
    const old = state?.items?.[item.id];
    const oldRegion = old?.r && !(isCuccRaw && old.r === 'national') ? old.r : '';
    const region = item.scope === 'national' ? 'national' : (oldRegion || item.region || item.regions[0]);
    if (!region) continue;
    if (oldRegion && oldRegion !== region) {
      if (!vacated.has(oldRegion)) vacated.set(oldRegion, new Set());
      vacated.get(oldRegion).add(item.id);
    }
    item.region = region;
    if (item.scope === 'province') item.regions = uniq([...item.regions, region]);

    let kind = '';
    let before = null;
    if (!isBaseline && old) {
      if (old.st === 'archived' && item.status === 'active') {
        kind = 'add';
        before = loadDetail(carrier, oldRegion, item.id) || null;
      } else if (old.h !== item.hash) {
        kind = 'edit';
        before = loadDetail(carrier, oldRegion, item.id) || null;
      }
    } else if (!isBaseline && !old) {
      kind = 'add';
    }

    if (kind && item.status !== 'archived') {
      const changes = kind === 'edit' && before ? itemDiff(before, item) : [];
      // Hash can differ because of internal fields; skip an empty edit.
      if (kind !== 'edit' || changes.length) {
        events.push(makeEvent({ carrier, kind, item, before, changes, runId, today }));
      }
    }
  }

  const regionSets = isCuccRaw
    ? new Map(items.map((item) => [item.id, new Set(uniq([item.region, ...(item.regions || [])]))]))
    : null;
  const archivedRegions = new Set();

  // Items that disappeared from the crawl stay in the archive.
  if (!isBaseline) {
    for (const [id, old] of Object.entries(state?.items || {})) {
      if (newMap.has(id)) continue;
      if (partial && !partialSet.has(old.r)) continue;
      if (old.st === 'archived') continue;
      const region = old.r || 'national';
      const before = loadDetail(carrier, region, id) || minimalItem(oldIndexes.get(region)?.get(id) || { i: id, n: id, c: '其他', s: '', p: '', v: null, st: 0, on: '', off: '', r: '', sc: region === 'national' ? 0 : 1, rg: [] }, carrier);
      const archivedItem = { ...before, status: 'archived', hash: before.hash || old.h };
      writeDetailShard(carrier, region, archivedItem);
      state.items[id] = { ...old, st: 'archived' };
      archivedRegions.add(region);
      if (isCuccRaw) for (const r of old.rg || []) archivedRegions.add(r);
      events.push(makeEvent({ carrier, kind: 'del', item: archivedItem, before: archivedItem, changes: [], runId, today }));
    }
  }

  // Merge region indexes for touched regions. Unicom raw items are indexed
  // in every province they were collected from, without promoting to 全国.
  const touched = new Set();
  if (isCuccRaw) {
    for (const item of items) for (const r of regionSets.get(item.id)) touched.add(r);
  } else {
    for (const item of items) touched.add(item.region);
  }
  for (const region of vacated.keys()) touched.add(region);
  for (const region of archivedRegions) touched.add(region);
  if (!isBaseline && !partial) {
    for (const [id, old] of Object.entries(state?.items || {})) {
      if (!newMap.has(id)) {
        touched.add(old.r);
        if (isCuccRaw) for (const r of old.rg || []) touched.add(r);
      } else if (isCuccRaw) {
        // Keep removing stale province rows when a raw item's region list shrinks.
        if (old.r) touched.add(old.r);
        for (const r of old.rg || []) touched.add(r);
      }
    }
  }
  if (isBaseline || !state?.items) {
    // Only regions with collected data are touched, old files remain harmless.
  }

  const counts = new Map();
  for (const region of touched) {
    const oldRecords = isBaseline ? new Map() : (oldIndexes.get(region) || new Map());
    const records = new Map();
    for (const [id, record] of oldRecords) {
      if (vacated.get(region)?.has(id)) continue;
      if (isCuccRaw) {
        const set = regionSets.get(id);
        if (set && !set.has(region)) continue;
      }
      const st = state?.items?.[id]?.st;
      records.set(id, st === 'archived' && record.st !== 1 ? { ...record, st: 1 } : record);
    }
    for (const item of items) {
      if (isCuccRaw) {
        if (!regionSets.get(item.id)?.has(region)) continue;
        const record = indexRecord(item);
        // Secondary province rows point at the primary region that holds the
        // detail shard for this raw Unicom item.
        if (item.region !== region) record.dr = item.region;
        records.set(item.id, record);
      } else if (item.region === region) {
        records.set(item.id, indexRecord(item));
      }
    }
    const arr = [...records.values()].sort((a, b) => {
      if (b.st !== a.st) return a.st - b.st;
      if ((a.on || '') !== (b.on || '')) return (b.on || '').localeCompare(a.on || '');
      return String(a.n).localeCompare(String(b.n), 'zh-Hans-CN');
    });
    const file = path.join(DATA_DIR, carrier, region, 'index.json');
    writeJsonIfChanged(file, arr, { gzip: true });
    counts.set(region, {
      total: arr.length,
      active: arr.filter((r) => r.st === 0).length,
      archived: arr.filter((r) => r.st === 1).length,
    });
  }

  // On a baseline rebuild, drop detail shards for touched regions first so
  // stale entries from earlier demo/partial data cannot linger.
  if (isBaseline) {
    for (const region of touched) {
      fs.rmSync(path.join(DATA_DIR, carrier, region, 'detail'), { recursive: true, force: true });
    }
  }

  // Write detail shards for new/changed items.
  for (const item of items) {
    const old = state?.items?.[item.id];
    if (isBaseline || !old || old.h !== item.hash || old.st !== (item.status === 'archived' ? 'archived' : 'active')) {
      writeDetailShard(carrier, item.region, item);
    }
  }

  // Persist the new diff state.
  const nextItems = { ...(state?.items || {}) };
  for (const item of items) {
    nextItems[item.id] = {
      h: item.hash,
      r: item.region,
      st: item.status === 'archived' ? 'archived' : 'active',
      ...(isCuccRaw ? { rg: uniq([item.region, ...(item.regions || [])]) } : {}),
    };
  }
  const nextState = {
    version: 1,
    carrier,
    baselineAt: state?.baselineAt || (isBaseline ? new Date().toISOString() : undefined),
    updatedAt: new Date().toISOString(),
    items: nextItems,
  };
  writeJson(stateFile, nextState, { gzip: true });

  return {
    carrier,
    events,
    errors: result.errors || [],
    touchedRegions: [...touched],
    stats: result.stats,
  };
}

function makeEvent({ carrier, kind, item, before, changes, runId, today }) {
  const label = CARRIERS[carrier]?.name || carrier;
  return {
    eid: shortHash(`${today}|${carrier}|${kind}|${item.id}|${item.hash}`, 16),
    at: new Date().toISOString(),
    date: today,
    carrier,
    carrierName: label,
    region: item.region || 'national',
    regionName: regionName(item.region),
    scope: item.scope,
    kind,
    id: item.id,
    name: item.name,
    category: item.category,
    priceText: item.priceText,
    changes: changes || [],
    before: before || null,
    after: item,
  };
}

function scanCarrierManifest(carrier) {
  const dir = path.join(DATA_DIR, carrier);
  const regions = [];
  let total = 0, active = 0, archived = 0;
  for (const region of listDirs(dir)) {
    const index = readJson(path.join(dir, region, 'index.json'));
    if (!Array.isArray(index)) continue;
    const meta = regionMeta(region);
    const activeCount = index.filter((r) => r.st === 0).length;
    regions.push({ ...meta, total: index.length, active: activeCount, archived: index.length - activeCount });
    total += index.length;
    active += activeCount;
    archived += index.length - activeCount;
  }
  regions.sort((a, b) => {
    if (a.code === 'national') return -1;
    if (b.code === 'national') return 1;
    return PROVINCES.findIndex((p) => p.code === a.code) - PROVINCES.findIndex((p) => p.code === b.code);
  });
  return { id: carrier, name: CARRIERS[carrier]?.name || carrier, total, active, archived, regions };
}

export function buildManifest({ runId, allEvents = [] } = {}) {
  const carriers = {};
  let totals = { total: 0, active: 0, archived: 0 };
  for (const carrier of Object.keys(CARRIERS)) {
    const data = scanCarrierManifest(carrier);
    carriers[carrier] = data;
    totals.total += data.total;
    totals.active += data.active;
    totals.archived += data.archived;
  }
  const months = buildHistoryIndex();
  const manifest = {
    version: 1,
    generatedAt: new Date().toISOString(),
    updatedAtCST: new Date(Date.now() + 8 * 3600 * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' (CST)',
    carriers,
    totals,
    months,
    lastRun: {
      runId: runId || '',
      at: new Date().toISOString(),
      eventCount: allEvents.length,
      events: allEvents.slice(0, 20).map((e) => ({
        eid: e.eid, carrier: e.carrier, region: e.region, regionName: e.regionName,
        kind: e.kind, name: e.name, priceText: e.priceText, date: e.date,
      })),
    },
  };
  writeJson(path.join(DATA_DIR, 'manifest.json'), manifest);
  return manifest;
}

export function writeLatestChanges(events, runId) {
  const site = process.env.SITE_URL || '';
  const payload = {
    at: new Date().toISOString(),
    runId: runId || '',
    events: events.map((event) => ({
      eid: event.eid, carrier: event.carrier, carrierName: event.carrierName,
      region: event.region, regionName: event.regionName, kind: event.kind,
      regions: event.after?.regions || event.before?.regions || [],
      id: event.id, name: event.name, category: event.category, priceText: event.priceText,
      url: `${site.replace(/\/$/, '')}/index.html?carrier=${event.carrier}&region=${event.region}&id=${encodeURIComponent(event.id)}`,
    })),
  };
  writeJson(path.join(DATA_DIR, 'changes', 'latest.json'), payload, { gzip: true });
  return payload;
}

/**
 * Main entry used by collect.mjs.
 * @param {Array} results collector results
 * @param {{baseline?:boolean, partialRegions?:string[], runId?:string}} opts
 */
export function buildFromResults(results, opts = {}) {
  ensureDir(DATA_DIR);
  ensureDir(STATE_DIR);
  const runId = opts.runId || `${Date.now()}`;
  const allEvents = [];
  const reports = [];
  for (const result of results) {
    try {
      const report = buildCarrier(result, { ...opts, runId });
      allEvents.push(...report.events);
      reports.push(report);
    } catch (error) {
      reports.push({ carrier: result.carrier, error: error.stack || error.message, events: [] });
    }
  }
  appendHistory(allEvents, runId);
  const manifest = buildManifest({ runId, allEvents });
  writeLatestChanges(allEvents, runId);
  return { runId, events: allEvents, reports, manifest };
}


// Rebuild manifest/indexes without crawling (used by `npm run build`).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const manifest = buildManifest({ runId: 'manual-build' });
  console.log(`[build] carriers=${Object.keys(manifest.carriers).length} regions=${Object.values(manifest.carriers).reduce((n, c) => n + c.regions.length, 0)} total=${manifest.totals.total} active=${manifest.totals.active} archived=${manifest.totals.archived}`);
}
