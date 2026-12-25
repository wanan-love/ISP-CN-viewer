/**
 * Cloudflare Worker: WxPusher subscription & notification API.
 *
 * Bindings:
 *   SUBS  KV namespace
 *
 * Secrets / vars:
 *   WXPUSHER_APP_TOKEN      WxPusher 应用 appToken
 *   ADMIN_SECRET            shared secret for /api/notify and /api/admin/*
 *   SITE_ORIGIN             allowed CORS origin (e.g. https://tariff.example.com)
 *   PUBLIC_SITE_URL         public website URL used in messages
 *   WXPUSHER_CALLBACK_TOKEN optional ?token=... guard for the callback URL
 *   GITHUB_DISPATCH_TOKEN   GitHub token used by the 07:37 CST Cron Trigger
 */

export interface Env {
  SUBS: KVNamespace;
  WXPUSHER_APP_TOKEN?: string;
  ADMIN_SECRET?: string;
  SITE_ORIGIN?: string;
  PUBLIC_SITE_URL?: string;
  WXPUSHER_CALLBACK_TOKEN?: string;
  GITHUB_DISPATCH_TOKEN?: string;
  GITHUB_OWNER?: string;
  GITHUB_REPO?: string;
  GITHUB_WORKFLOW?: string;
  GITHUB_REF?: string;
}

interface Selection {
  carriers: string[];
  regions: string[];
  kinds: string[];
}

interface SubscriptionRecord {
  token: string;
  createdAt: string;
  selections: Selection;
  status: 'pending' | 'bound';
  /** WxPusher parameter-QR code; used to poll scan result as a callback fallback. */
  qrCode?: string;
  uid?: string;
  boundAt?: string;
}

interface UserRecord {
  uid: string;
  subscriptions: Array<{ token: string; selections: Selection; createdAt: string }>;
  updatedAt: string;
}

interface ChangeEvent {
  eid: string;
  carrier: string;
  carrierName: string;
  region: string;
  regionName: string;
  /** All provinces the item belongs to (CUCC raw items can span many). */
  regions?: string[];
  kind: 'add' | 'del' | 'edit';
  id: string;
  name: string;
  category?: string;
  priceText?: string;
  url?: string;
}

const CARRIER_NAMES: Record<string, string> = {
  cmcc: '中国移动', ctcc: '中国电信', cucc: '中国联通', cbn: '中国广电',
};
const KIND_LABELS: Record<string, string> = { add: '新上架', del: '已下架', edit: '信息变更' };
const VALID_CARRIERS = new Set(['cmcc', 'ctcc', 'cucc', 'cbn']);
const VALID_KINDS = new Set(['add', 'del', 'edit']);
/** QR / pending-binding lifetime. The actual subscription is stored on user:<uid> indefinitely. */
const QR_TTL_SECONDS = 300;

function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

function corsHeaders(env: Env): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': env.SITE_ORIGIN || '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,x-api-secret',
    'Access-Control-Max-Age': '86400',
  };
}

function withCors(response: Response, env: Env): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeaders(env))) headers.set(key, value);
  return new Response(response.body, { status: response.status, headers });
}

function randomToken(bytes = 18): string {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return [...buffer].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function normalizeSelections(input: any): Selection | { error: string } {
  if (!input || typeof input !== 'object') return { error: '缺少订阅选项' };
  const carriers: string[] = Array.isArray(input.carriers) ? [...new Set<string>(input.carriers.filter((x: string) => VALID_CARRIERS.has(x)))] : [];
  const regions: string[] = Array.isArray(input.regions) ? [...new Set<string>(input.regions.filter((x: string) => typeof x === 'string' && (x === '*' || x === 'national' || /^\d{6}$/.test(x))))] : [];
  const kinds: string[] = Array.isArray(input.kinds) ? [...new Set<string>(input.kinds.filter((x: string) => VALID_KINDS.has(x)))] : [];
  if (!carriers.length) return { error: '请至少选择一家运营商' };
  if (!regions.length) return { error: '请至少选择一个地区' };
  if (!kinds.length) return { error: '请至少选择一种变动类型' };
  return { carriers, regions, kinds };
}

async function readJson<T>(request: Request): Promise<T | null> {
  try { return (await request.json()) as T; } catch { return null; }
}

async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const left = enc.encode(a);
  const right = enc.encode(b);
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i];
  return diff === 0;
}

async function checkAdmin(request: Request, env: Env): Promise<boolean> {
  if (!env.ADMIN_SECRET) return false;
  const header = request.headers.get('x-api-secret') || (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!header) return false;
  return constantTimeEqual(header, env.ADMIN_SECRET);
}

async function createWxPusherQr(env: Env, token: string): Promise<any> {
  if (!env.WXPUSHER_APP_TOKEN) throw new Error('Worker 未配置 WXPUSHER_APP_TOKEN');
  const res = await fetch('https://wxpusher.zjiecode.com/api/fun/create/qrcode', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      appToken: env.WXPUSHER_APP_TOKEN,
      extra: token,
      validTime: QR_TTL_SECONDS,
    }),
  });
  const data: any = await res.json();
  if (!res.ok || data.code !== 1000) {
    throw new Error(data?.msg || `WxPusher 返回 HTTP ${res.status}`);
  }
  return data.data || {};
}

async function sendWxMessage(env: Env, uids: string[], content: string, summary: string, url: string): Promise<any> {
  const res = await fetch('https://wxpusher.zjiecode.com/api/send/message', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      appToken: env.WXPUSHER_APP_TOKEN,
      content,
      summary,
      contentType: 2,
      uids,
      url,
      verifyPayType: 0,
    }),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.msg || `HTTP ${res.status}`);
  if (data.code !== 1000) throw new Error(data.msg || `code=${data.code}`);
  return data;
}

async function queryWxPusherUid(code: string): Promise<string> {
  if (!code) return '';
  try {
    const res = await fetch(`https://wxpusher.zjiecode.com/api/fun/scan-qrcode-uid?code=${encodeURIComponent(code)}`);
    const data: any = await res.json();
    if (!res.ok || data?.code !== 1000) return '';
    const result = data.data;
    if (typeof result === 'string') return result;
    return String(result?.uid || result?.UID || '');
  } catch {
    return '';
  }
}

async function bindSubscription(env: Env, token: string, sub: SubscriptionRecord, uid: string): Promise<void> {
  const updated: SubscriptionRecord = { ...sub, status: 'bound', uid, boundAt: new Date().toISOString() };
  await env.SUBS.put(`sub:${token}`, JSON.stringify(updated), { expirationTtl: QR_TTL_SECONDS });

  const userKey = `user:${uid}`;
  const user: UserRecord = (await env.SUBS.get<UserRecord>(userKey, 'json')) || { uid, subscriptions: [], updatedAt: '' };
  if (!user.subscriptions.some((item) => item.token === token)) {
    user.subscriptions.push({ token, selections: sub.selections, createdAt: sub.createdAt });
  }
  user.updatedAt = new Date().toISOString();
  await env.SUBS.put(userKey, JSON.stringify(user));
}

async function listAllUsers(env: Env): Promise<UserRecord[]> {
  const users: UserRecord[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 50; page++) {
    const result = await env.SUBS.list({ prefix: 'user:', limit: 1000, cursor });
    for (const key of result.keys) {
      const record = await env.SUBS.get<UserRecord>(key.name, 'json');
      if (record) users.push(record);
    }
    if (result.list_complete) break;
    cursor = result.cursor;
  }
  return users;
}

function matchEvents(user: UserRecord, events: ChangeEvent[]): ChangeEvent[] {
  const matched = new Map<string, ChangeEvent>();
  for (const sub of user.subscriptions) {
    const { carriers, regions, kinds } = sub.selections;
    for (const event of events) {
      if (!carriers.includes(event.carrier)) continue;
      if (!kinds.includes(event.kind)) continue;
      const regionMatch = regions.includes('*')
        || regions.includes(event.region)
        || (event.regions || []).some((region) => regions.includes(region));
      if (!regionMatch) continue;
      matched.set(event.eid, event);
    }
  }
  return [...matched.values()];
}

function htmlEscape(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function cstNowText(): string {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

function buildDigest(events: ChangeEvent[], env: Env): { content: string; summary: string; url: string } {
  const counts = {
    add: events.filter((event) => event.kind === 'add').length,
    del: events.filter((event) => event.kind === 'del').length,
    edit: events.filter((event) => event.kind === 'edit').length,
  };
  const summary = `资费变动：上架 ${counts.add} · 下架 ${counts.del} · 修改 ${counts.edit}`.slice(0, 100);

  const groups = new Map<string, { carrier: string; carrierName: string; region: string; regionName: string; events: ChangeEvent[] }>();
  for (const event of events.slice(0, 40)) {
    const key = `${event.carrier}|${event.region}`;
    if (!groups.has(key)) {
      groups.set(key, {
        carrier: event.carrier,
        carrierName: event.carrierName || CARRIER_NAMES[event.carrier] || event.carrier,
        region: event.region,
        regionName: event.regionName || '未知地区',
        events: [],
      });
    }
    groups.get(key)!.events.push(event);
  }

  const html: string[] = [];
  html.push('<div style="font-family:-apple-system,BlinkMacSystemFont,\'PingFang SC\',sans-serif;color:#1d1d1f;line-height:1.65;max-width:640px">');
  html.push(`<p style="margin:0 0 12px;color:#86868b;font-size:12px">${htmlEscape(cstNowText())} · 资费公示自动同步</p>`);
  html.push(`<p style="margin:0 0 4px;font-size:16px;font-weight:600">本次推送 ${events.length} 项资费变动</p>`);

  for (const group of groups.values()) {
    html.push(`<h3 style="margin:18px 0 8px;font-size:15px;font-weight:600">${htmlEscape(group.carrierName)} · ${htmlEscape(group.regionName)} <span style="color:#86868b;font-weight:400">${group.events.length}</span></h3>`);
    html.push('<ul style="margin:0;padding-left:18px">');
    for (const event of group.events) {
      const meta = event.kind === 'add'
        ? { label: '新上架', color: '#1d9a4e', sign: '+' }
        : event.kind === 'del'
          ? { label: '已下架', color: '#c9342f', sign: '−' }
          : { label: '信息修改', color: '#86868b', sign: '·' };
      const price = event.priceText ? ` · ${htmlEscape(event.priceText)}` : '';
      html.push(`<li style="margin:0 0 9px"><strong>${htmlEscape(event.name)}</strong><br><span style="color:${meta.color};font-size:12px">${meta.sign} ${meta.label}${price}</span></li>`);
    }
    html.push('</ul>');
  }

  const site = (env.PUBLIC_SITE_URL || '').replace(/\/$/, '');
  if (events.length > 40) {
    html.push(`<p style="margin:14px 0 0;color:#86868b;font-size:12px">仅展示最近 40 条，共 ${events.length} 条变动。</p>`);
  }
  html.push(site
    ? `<p style="margin:20px 0 0"><a href="${htmlEscape(`${site}/timeline.html`)}" style="color:#0071e3;text-decoration:none">查看完整资费时间轴 ›</a></p>`
    : '<p style="margin:20px 0 0;color:#0071e3">请打开资费观察网站查看完整时间轴。</p>');
  html.push('<p style="margin:8px 0 0;color:#86868b;font-size:12px">每日 07:37 自动同步</p>');
  html.push('</div>');

  return {
    content: html.join(''),
    summary,
    url: site ? `${site}/timeline.html` : '',
  };
}

async function handleCreateSubscription(request: Request, env: Env): Promise<Response> {
  const body = await readJson<any>(request);
  const selections = normalizeSelections(body?.selections);
  if ('error' in selections) return json({ ok: false, error: selections.error }, 400);
  if (!env.WXPUSHER_APP_TOKEN) return json({ ok: false, error: '订阅服务尚未配置 WxPusher AppToken' }, 503);

  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const minute = Math.floor(Date.now() / 60000);
  const rateKey = `rate:${ip}:${minute}`;
  const current = Number((await env.SUBS.get(rateKey)) || 0);
  if (current >= 12) return json({ ok: false, error: '操作太频繁，请稍后再试' }, 429);
  await env.SUBS.put(rateKey, String(current + 1), { expirationTtl: 120 });

  const token = `sub_${randomToken(18)}`;
  const record: SubscriptionRecord = {
    token,
    createdAt: new Date().toISOString(),
    selections,
    status: 'pending',
  };

  try {
    const qr = await createWxPusherQr(env, token);
    record.qrCode = String(qr.code || '');
    await env.SUBS.put(`sub:${token}`, JSON.stringify(record), { expirationTtl: QR_TTL_SECONDS });
    const expires = Number(qr.expires);
    const expiresAt = Number.isFinite(expires) && expires > Date.now()
      ? new Date(expires).toISOString()
      : new Date(Date.now() + QR_TTL_SECONDS * 1000).toISOString();
    return json({
      ok: true,
      token,
      link: qr.link || qr.url || '',
      qrUrl: qr.url || qr.shortUrl || '',
      shortUrl: qr.shortUrl || '',
      expiresAt,
    });
  } catch (error) {
    await env.SUBS.delete(`sub:${token}`);
    return json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 502);
  }
}

async function handleCallback(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (env.WXPUSHER_CALLBACK_TOKEN && url.searchParams.get('token') !== env.WXPUSHER_CALLBACK_TOKEN) {
    return json({ code: 1002, msg: 'invalid callback token' }, 403);
  }
  const body: any = await readJson(request);
  if (!body || body.action !== 'app_subscribe') return json({ code: 1000, msg: 'ignored' });
  const uid = body.data?.uid;
  const extra = body.data?.extra;
  if (!uid || !extra) return json({ code: 1000, msg: 'missing uid or extra' });

  const sub = await env.SUBS.get<SubscriptionRecord>(`sub:${extra}`, 'json');
  if (!sub) return json({ code: 1000, msg: 'subscription token expired' });

  await bindSubscription(env, extra, sub, uid);
  return json({ code: 1000, msg: 'success' });
}

async function handleNotify(request: Request, env: Env): Promise<Response> {
  if (!(await checkAdmin(request, env))) return json({ ok: false, error: 'unauthorized' }, 401);
  if (!env.WXPUSHER_APP_TOKEN) return json({ ok: false, error: 'WXPUSHER_APP_TOKEN 未配置' }, 503);
  const body = await readJson<any>(request);
  const events: ChangeEvent[] = Array.isArray(body?.events) ? body.events.filter((e: ChangeEvent) => e && e.carrier && e.kind && e.name) : [];
  if (!events.length) return json({ ok: true, skipped: '没有变动' });

  const users = await listAllUsers(env);
  const groups = new Map<string, { uids: string[]; events: ChangeEvent[] }>();
  let matchedUsers = 0;
  for (const user of users) {
    const matched = matchEvents(user, events);
    if (!matched.length) continue;
    matchedUsers++;
    const signature = matched.map((event) => event.eid).sort().join('|');
    if (!groups.has(signature)) groups.set(signature, { uids: [], events: matched });
    groups.get(signature)!.uids.push(user.uid);
  }

  let sent = 0;
  let failed = 0;
  const results: any[] = [];
  for (const group of groups.values()) {
    const digest = buildDigest(group.events, env);
    for (let i = 0; i < group.uids.length; i += 2000) {
      const uids = group.uids.slice(i, i + 2000);
      try {
        const result = await sendWxMessage(env, uids, digest.content, digest.summary, digest.url);
        sent += uids.length;
        results.push({ uids: uids.length, code: result.code, msg: result.msg });
      } catch (error) {
        failed += uids.length;
        results.push({ uids: uids.length, error: error instanceof Error ? error.message : String(error) });
      }
      await new Promise((resolve) => setTimeout(resolve, 600));
    }
  }

  const last = {
    at: new Date().toISOString(),
    events: events.length,
    users: users.length,
    matchedUsers,
    groups: groups.size,
    sent,
    failed,
  };
  await env.SUBS.put('push:last', JSON.stringify(last));
  return json({ ok: true, ...last, results: results.slice(0, 20) });
}

async function dispatchGithubWorkflow(env: Env): Promise<{ ok: true; owner: string; repo: string; workflow: string; ref: string }> {
  if (!env.GITHUB_DISPATCH_TOKEN) throw new Error('Worker 未配置 GITHUB_DISPATCH_TOKEN');
  const owner = env.GITHUB_OWNER || 'wanan-love';
  const repo = env.GITHUB_REPO || 'ISP-CN-viewer';
  const workflow = env.GITHUB_WORKFLOW || 'collect.yml';
  const ref = env.GITHUB_REF || 'main';
  const res = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.GITHUB_DISPATCH_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'isp-cn-view-cron',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      ref,
      inputs: { carrier: 'all', provinces: '', baseline: 'false', use_warp: 'true' },
    }),
  });
  if (res.status !== 204) {
    const text = await res.text().catch(() => '');
    throw new Error(`GitHub workflow_dispatch 失败: HTTP ${res.status}${text ? ` ${text.slice(0, 200)}` : ''}`);
  }
  return { ok: true, owner, repo, workflow, ref };
}

async function recordCronResult(env: Env, result: Record<string, unknown>): Promise<void> {
  try {
    await env.SUBS.put('cron:last', JSON.stringify({ at: new Date().toISOString(), ...result }));
  } catch {
    // KV 记录失败不影响定时派发本身
  }
}

async function handleStats(request: Request, env: Env): Promise<Response> {
  if (!(await checkAdmin(request, env))) return json({ ok: false, error: 'unauthorized' }, 401);
  let users = 0;
  let subs = 0;
  let cursor: string | undefined;
  for (let page = 0; page < 50; page++) {
    const result = await env.SUBS.list({ prefix: 'user:', limit: 1000, cursor });
    users += result.keys.length;
    for (const key of result.keys) {
      const user = await env.SUBS.get<UserRecord>(key.name, 'json');
      subs += user?.subscriptions.length || 0;
    }
    if (result.list_complete) break;
    cursor = result.cursor;
  }
  const last = await env.SUBS.get('push:last', 'json');
  const lastCron = await env.SUBS.get('cron:last', 'json');
  return json({ ok: true, users, subscriptions: subs, lastPush: last, lastCron });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(env) });

    try {
      if (url.pathname === '/api/health') return withCors(json({ ok: true, time: new Date().toISOString() }), env);
      if (url.pathname === '/api/public-config') {
        return withCors(json({ ok: true, subscribeEnabled: !!env.WXPUSHER_APP_TOKEN, siteUrl: env.PUBLIC_SITE_URL || '' }), env);
      }
      if (url.pathname === '/api/subscriptions' && request.method === 'POST') {
        return withCors(await handleCreateSubscription(request, env), env);
      }
      const subMatch = url.pathname.match(/^\/api\/subscriptions\/(sub_[a-f0-9]+)$/);
      if (subMatch && request.method === 'GET') {
        const token = subMatch[1];
        let sub = await env.SUBS.get<SubscriptionRecord>(`sub:${token}`, 'json');
        // Fallback for apps whose WxPusher callback URL is not configured:
        // query the parameter-QR scan result directly. The frontend polls at
        // >=10s intervals (WxPusher's documented minimum polling interval).
        if (sub?.status === 'pending' && sub.qrCode) {
          const uid = await queryWxPusherUid(sub.qrCode);
          if (uid) {
            await bindSubscription(env, token, sub, uid);
            sub = { ...sub, status: 'bound', uid };
          }
        }
        return withCors(json({ ok: true, status: sub?.status || 'expired', bound: sub?.status === 'bound' }), env);
      }
      if (url.pathname === '/api/wxpusher/callback' && request.method === 'POST') {
        return await handleCallback(request, env);
      }
      if (url.pathname === '/api/notify' && request.method === 'POST') {
        return await handleNotify(request, env);
      }
      if (url.pathname === '/api/admin/stats' && request.method === 'GET') {
        return await handleStats(request, env);
      }
      return json({ ok: false, error: 'not found' }, 404);
    } catch (error) {
      return withCors(json({ ok: false, error: error instanceof Error ? error.message : String(error) }, 500), env);
    }
  },

  async scheduled(_event: ScheduledController, env: Env): Promise<void> {
    try {
      const result = await dispatchGithubWorkflow(env);
      console.log('cron dispatch ok', JSON.stringify(result));
      await recordCronResult(env, result);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error('cron dispatch failed', message);
      await recordCronResult(env, { ok: false, error: message });
      throw error;
    }
  },
};
