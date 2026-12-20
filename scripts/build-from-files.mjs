#!/usr/bin/env node
/**
 * Merge collector result files (from CI matrix jobs) and build static data.
 *
 *   node scripts/build-from-files.mjs tmp/results [--provinces=110000,310000] [--baseline]
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './lib/repo.mjs';
import { CARRIERS, PROVINCES } from './lib/constants.mjs';
import { buildFromResults } from './build.mjs';

const args = process.argv.slice(2).filter((a) => a.startsWith('--'));
const positional = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const dir = path.resolve(ROOT, positional[0] || 'tmp/results');
const flags = Object.fromEntries(args.map((a) => {
  const [key, ...rest] = a.slice(2).split('=');
  return [key, rest.length ? rest.join('=') : true];
}));

function resolveProvinces(value) {
  if (!value) return [];
  return String(value).split(',').map((s) => s.trim()).filter(Boolean).map((item) => {
    const found = PROVINCES.find((p) => p.code === item || p.name === item || p.fullName === item);
    return found ? found.code : item;
  });
}

if (!fs.existsSync(dir)) {
  console.error(`[build] 结果目录不存在: ${dir}`);
  process.exit(1);
}

const files = fs.readdirSync(dir).filter((name) => /^result-[a-z]+\.json$/.test(name)).sort();
const results = [];
for (const name of files) {
  try {
    const result = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    if (!result?.carrier || !CARRIERS[result.carrier]) {
      console.error(`[build] 跳过无效结果: ${name}`);
      continue;
    }
    results.push(result);
    console.log(`[build] 读取 ${name}: ${CARRIERS[result.carrier].name} ${result.items?.length || 0} 条，错误 ${result.errors?.length || 0} 个`);
  } catch (error) {
    console.error(`[build] 读取失败 ${name}: ${error.message}`);
  }
}

if (!results.length) {
  console.error('[build] 没有可用的采集结果，保留现有数据');
  process.exit(0);
}

const built = buildFromResults(results, {
  baseline: flags.baseline === true || flags.baseline === '1' || process.env.BASELINE === 'true' || process.env.BASELINE === '1',
  partialRegions: resolveProvinces(flags.provinces || process.env.PROVINCES),
  runId: `${Date.now()}`,
});

for (const report of built.reports) {
  if (report.error) console.error(`[build] ${report.carrier} 失败: ${report.error}`);
  else console.log(`[build] ${CARRIERS[report.carrier]?.name || report.carrier}: 变动事件 ${report.events.length} 条`);
}
console.log(`[build] 本次共 ${built.events.length} 条变动；总量 ${built.manifest.totals.total}（在售 ${built.manifest.totals.active} / 历史 ${built.manifest.totals.archived}）`);
