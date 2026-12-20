#!/usr/bin/env node
/**
 * One-stop collector entry point.
 *
 * Examples:
 *   node scripts/collect.mjs
 *   node scripts/collect.mjs --carriers=cmcc,cbn
 *   node scripts/collect.mjs --carriers=cmcc --provinces=北京,河北 --baseline
 *   node scripts/collect.mjs --carriers=ctcc --skip-build --out=tmp/ctcc.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { CARRIERS, PROVINCES } from './lib/constants.mjs';
import { ROOT, ensureDir } from './lib/repo.mjs';
import { collectCmcc } from './collectors/cmcc.mjs';
import { collectCtcc } from './collectors/telecom.mjs';
import { collectCucc } from './collectors/unicom.mjs';
import { collectCbn } from './collectors/broadnet.mjs';
import { buildFromResults } from './build.mjs';

const COLLECTORS = { cmcc: collectCmcc, ctcc: collectCtcc, cucc: collectCucc, cbn: collectCbn };

function parseArgs(argv) {
  const opts = {};
  for (const arg of argv) {
    if (!arg.startsWith('--')) continue;
    const [key, ...rest] = arg.slice(2).split('=');
    opts[key] = rest.length ? rest.join('=') : true;
  }
  return opts;
}

function resolveCarriers(value) {
  if (!value || value === 'all') return Object.keys(CARRIERS);
  return String(value).split(',').map((s) => s.trim()).filter(Boolean);
}

function resolveProvinces(value) {
  if (!value) return [];
  return String(value).split(',').map((s) => s.trim()).filter(Boolean).map((item) => {
    const found = PROVINCES.find((p) => p.code === item || p.name === item || p.fullName === item);
    return found ? found.code : item;
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const carriers = resolveCarriers(args.carriers);
  const provinces = resolveProvinces(args.provinces);
  const unknown = carriers.filter((c) => !COLLECTORS[c]);
  if (unknown.length) throw new Error(`未知运营商: ${unknown.join(', ')}`);

  console.log(`[collect] 运营商: ${carriers.join(', ')}${provinces.length ? ` / 省份: ${provinces.join(', ')}` : ' / 全部省份'}`);
  const started = Date.now();
  const results = [];
  for (const carrier of carriers) {
    console.log(`\n[collect] ===== ${CARRIERS[carrier].name} =====`);
    try {
      const result = await COLLECTORS[carrier]({
        provinces,
        includeArchived: args['include-archived'] === true || args['include-archived'] === '1',
        onProgress: (message) => console.log(`[${carrier}] ${message}`),
      });
      results.push(result);
      console.log(`[collect] ${CARRIERS[carrier].name}: ${result.items.length} 条，错误 ${result.errors.length} 个，用时 ${((Date.now() - started) / 1000).toFixed(0)}s`);
      if (result.errors.length) {
        for (const error of result.errors.slice(0, 12)) console.log(`  ! ${error}`);
        if (result.errors.length > 12) console.log(`  ... 另有 ${result.errors.length - 12} 个错误`);
      }
      if (args.out) {
        const outFile = path.resolve(ROOT, String(args.out).replace('{carrier}', carrier));
        ensureDir(path.dirname(outFile));
        fs.writeFileSync(outFile, JSON.stringify(result, null, 2));
        console.log(`[collect] 原始结果 → ${outFile}`);
      }
    } catch (error) {
      console.error(`[collect] ${CARRIERS[carrier].name} 采集失败:`, error.stack || error.message);
      results.push({ carrier, items: [], errors: [error.message], stats: {} });
    }
  }

  if (args['skip-build']) {
    console.log('[collect] --skip-build，跳过数据构建');
    return;
  }

  console.log('\n[build] 写入静态数据…');
  const built = buildFromResults(results, {
    baseline: args.baseline === true || args.baseline === '1',
    partialRegions: provinces,
    runId: `${Date.now()}`,
  });
  for (const report of built.reports) {
    if (report.error) console.error(`[build] ${report.carrier} 失败: ${report.error}`);
    else console.log(`[build] ${CARRIERS[report.carrier]?.name || report.carrier}: 变动事件 ${report.events.length} 条`);
  }
  console.log(`[build] 共 ${built.events.length} 条变动，总用时 ${((Date.now() - started) / 60000).toFixed(1)} 分钟`);
  console.log(`[build] 数据总量: ${built.manifest.totals.total}（在售 ${built.manifest.totals.active} / 历史 ${built.manifest.totals.archived}）`);
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});
