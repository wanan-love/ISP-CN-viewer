#!/usr/bin/env node
/**
 * Sends the latest change digest to the Cloudflare Worker subscription API.
 *
 * Environment:
 *   SUBSCRIBE_API_URL      e.g. https://tariff-subscribe.example.workers.dev
 *   SUBSCRIBE_API_SECRET   shared secret configured on the Worker (ADMIN_SECRET)
 *   SITE_URL               used by the web build for deep links
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './lib/repo.mjs';

const args = process.argv.slice(2);
const fileArg = args.find((a) => a.startsWith('--file='));
const dryRun = args.includes('--dry-run');
const file = fileArg ? path.resolve(ROOT, fileArg.split('=')[1]) : path.join(ROOT, 'public/data/changes/latest.json');

const apiBase = (process.env.SUBSCRIBE_API_URL || '').replace(/\/$/, '');
const secret = process.env.SUBSCRIBE_API_SECRET || '';

let payload;
try {
  payload = JSON.parse(fs.readFileSync(file, 'utf8'));
} catch {
  console.log('[notify] 没有找到变动文件，跳过');
  process.exit(0);
}

if (!payload.events || !payload.events.length) {
  console.log('[notify] 本次没有资费变动，跳过推送');
  process.exit(0);
}

if (dryRun || !apiBase) {
  console.log(`[notify] ${dryRun ? 'dry-run' : '未配置 SUBSCRIBE_API_URL'}：本应有 ${payload.events.length} 条变动需要推送`);
  if (!apiBase && !dryRun) console.log('[notify] 请设置 SUBSCRIBE_API_URL 与 SUBSCRIBE_API_SECRET 后重试');
  process.exit(0);
}

const res = await fetch(`${apiBase}/api/notify`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'x-api-secret': secret },
  body: JSON.stringify(payload),
  signal: AbortSignal.timeout(120_000),
});

const text = await res.text();
let json;
try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 300) }; }
if (!res.ok) {
  console.error(`[notify] 推送失败 HTTP ${res.status}: ${JSON.stringify(json)}`);
  process.exit(1);
}
console.log(`[notify] 完成: ${JSON.stringify(json)}`);
