/**
 * China Mobile (中国移动) tariff collector.
 *
 * Uses the same AES-256-CBC + MD5 signature scheme as the official tariff
 * disclosure page. Every province portal exposes both nationwide
 * (tariffAttr=1) and province-specific (tariffAttr=2/3) tariffs. We collect
 * all provinces, dedupe nationwide records and keep the province that each
 * local tariff belongs to.
 */
import crypto from 'node:crypto';
import https from 'node:https';
import { CMCC_PROVINCE_CODES, PROVINCES, REGION_NAMES } from '../lib/constants.mjs';
import { makeItem } from '../lib/item.mjs';
import { chineseDateToIso, mapLimit, parsePrice, shortHash, sleep, splitAmount, stripHtml, uniq } from '../lib/util.mjs';

const AES_KEY = '03054BD8937F62FA8FE72F00012B9658';
const AES_IV = '82787D91132E6AE5';
const ORIGIN = 'https://h.app.coc.10086.cn';
const API_PREFIX = '/website/nrapigate/nrtariff/new/Tariff/';
const REFERER =
  'https://h.app.coc.10086.cn/cmcc-app/pc-pages/tariffZonePers.html?pageId=834148205904408576&prov=311&channelId=P00000010686';

const TYPE_LABELS = {
  1: '套餐', 2: '加装包', 3: '营销活动', 4: '国际/港澳台资费',
  5: '标准资费', 6: '标准资费', 7: '其他',
};

const FALLBACK_COMBOS = [
  ['1', '1', '1'], ['1', '1', '2'], ['1', '1', '3'], ['1', '1', '4'], ['1', '2', '2'],
  ['2', '1', '1'], ['2', '1', '2'], ['2', '1', '3'], ['2', '1', '4'], ['2', '1', '5'],
  ['2', '2', '1'], ['2', '2', '2'], ['2', '2', '3'], ['3', '1', '1'], ['3', '1', '2'],
  ['3', '1', '3'], ['3', '1', '5'], ['3', '2', '3'],
];

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}
function encrypt(text) {
  const cipher = crypto.createCipheriv('aes-256-cbc', Buffer.from(AES_KEY), Buffer.from(AES_IV));
  return Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
}
function decrypt(text) {
  let b64 = String(text).trim().replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  const decipher = crypto.createDecipheriv('aes-256-cbc', Buffer.from(AES_KEY), Buffer.from(AES_IV));
  return Buffer.concat([decipher.update(Buffer.from(b64, 'base64')), decipher.final()]).toString('utf8');
}

/** The CMCC gateway still negotiates legacy TLS renegotiation; Node's fetch refuses it. */
function postHttps(url, headers, body) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, {
      method: 'POST',
      headers,
      secureOptions: crypto.constants.SSL_OP_LEGACY_SERVER_CONNECT,
      timeout: 60_000,
    }, (res) => {
      const chunks = [];
      res.on('error', reject);
      res.on('aborted', () => reject(new Error('response aborted')));
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode === 429 || res.statusCode >= 500) reject(new Error(`HTTP ${res.statusCode}`));
        else resolve(text);
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

async function request(endpoint, payload, { retries = 4 } = {}) {
  const apiPath = API_PREFIX + endpoint;
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const uuid = crypto.randomUUID();
    const time = Date.now();
    const nonce = String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
    const body = b64url(encrypt(JSON.stringify({ ...payload, xk: uuid })));
    const token = encrypt(`${uuid}_${apiPath}_${time}_${nonce}`).toString('base64');
    const sign = crypto.createHash('md5')
      .update(`${token.replace(/\+/g, '-').replace(/\//g, '_')}_${time}_${nonce}_null`)
      .digest('hex');
    try {
      const text = await postHttps(ORIGIN + apiPath, {
        Accept: 'application/json',
        'Content-Type': 'application/json; charset=UTF-8',
        'x-token': token,
        'x-time': String(time),
        'x-nonce': nonce,
        'x-sign': sign,
        'x-appToken': 'JSESSIONID=;UID=;ticketID=;Comment=SessionServer-unity',
        'x-app-version': '1.0.2',
        'X-Group-Env': '',
        pageType: '',
        TRACE: `${uuid}_${apiPath}_${time}_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`,
        Referer: REFERER,
        Origin: ORIGIN,
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36',
      }, body);
      let json;
      try { json = JSON.parse(text); } catch { throw new Error(`非 JSON 响应: ${text.slice(0, 80)}`); }
      if (typeof json.body === 'string' && json.body) json = JSON.parse(decrypt(json.body));
      if (json.returnCode !== undefined && String(json.returnCode) !== '0') {
        throw new Error(`returnCode=${json.returnCode} ${json.returnMessage || ''}`);
      }
      return json;
    } catch (error) {
      lastError = error;
      if (attempt < retries) await sleep(1000 * (attempt + 1) + Math.random() * 500);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function discoverCombos(provCode) {
  const all = [];
  // The gateway only returns the combinations belonging to the requested
  // tariffAttr. Query 1/2/3 separately so province-specific packages are not
  // lost just because nationwide (1) combinations exist.
  for (const requestedAttr of ['1', '2', '3']) {
    for (const type1 of ['1', '2']) {
      try {
        const res = await request('getType2List', {
          province: provCode, isPublic: '1', tariffAttr: requestedAttr, type1, type2: '1',
        });
        if (Array.isArray(res.data)) {
          for (const row of res.data) {
            if (!row || row.type2 === undefined) continue;
            const attr = String(row.tariffAttr ?? requestedAttr);
            if (!['1', '2', '3'].includes(attr)) continue;
            all.push([attr, String(row.type1 ?? type1), String(row.type2)]);
          }
        }
      } catch {
        // one category request failing should not abort the whole province
      }
    }
  }
  const unique = [...new Map(all.map((c) => [c.join('/'), c])).values()];
  return unique.length ? unique : FALLBACK_COMBOS;
}

function buildFields(raw, series, moduleName) {
  const fields = [];
  const add = (label, value) => {
    if (value === null || value === undefined) return;
    const text = String(value).trim();
    if (!text || text === 'null' || text === 'undefined') return;
    fields.push([label, text]);
  };

  add('资费类型', TYPE_LABELS[Number(raw.type2)] || raw.type2);
  add('方案编号', raw.reportNo);
  add('适用范围', raw.applicablePeople);
  add('适用地区', raw.applicableArea === '000' ? '全国' : raw.applicableArea);
  add('销售渠道', raw.channel);
  add('上线日期', raw.onlineDay ? chineseDateToIso(String(raw.onlineDay)) || String(raw.onlineDay) : '');
  add('下线日期', raw.offineDay && !/^2099/.test(String(raw.offineDay)) ? chineseDateToIso(String(raw.offineDay)) || String(raw.offineDay) : '');
  add('有效期限', raw.validPeriod);
  add('在网要求', raw.duration);
  add('国内通话', splitAmount(raw.call, '分钟'));
  add('国际通话', splitAmount(raw.internationCall, '分钟'));
  const data = splitAmount(raw.data, raw.dataUnit || 'GB');
  if (data) add('国内通用流量', Number(raw.gatData) > 0 ? `${data}（含港澳台流量 ${raw.gatData}${raw.dataUnit || 'GB'}）` : data);
  add('定向流量', splitAmount(raw.orientTraffic, raw.orientTrafficUnit || 'GB'));
  add('短信', splitAmount(raw.sms, '条'));
  add('宽带', raw.brandwidth);
  add('移动高清', raw.iptv);
  add('权益', stripHtml(raw.rights));
  add('退订方式', stripHtml(raw.unsubscribe));
  add('违约责任', stripHtml(raw.responsibility));
  add('超出资费说明', stripHtml(raw.extraFees));
  add('其他费用说明', stripHtml(raw.otherFees));
  add('其他服务内容', stripHtml(raw.otherContent));
  add('其他说明', stripHtml(raw.others));
  add('资费系列', series);
  add('模块', moduleName);
  return fields;
}

function normalize(raw, provinceCode, series, moduleName, isPublic) {
  const ownAttr = String(raw.tariffAttr ?? '');
  const scope = ownAttr === '1' ? 'national' : 'province';
  const type2 = Number(raw.type2);
  const priceValue = raw.fees ?? raw.tariffPriceText ?? '';
  const price = parsePrice(priceValue);
  const priceUnit = raw.feesUnit || (typeof raw.tariffPriceText === 'string' && /元\/(月|次|年)/.test(raw.tariffPriceText)
    ? raw.tariffPriceText.match(/元\/(月|次|年)/)?.[0] || ''
    : '');
  const priceText = String(raw.tariffPriceText || '').trim() || (raw.fees !== undefined && raw.fees !== null ? `${raw.fees}${raw.feesUnit || ''}` : '');
  const onlineDate = chineseDateToIso(String(raw.onlineDay || '')) || (String(raw.onlineDay || '').match(/^\d{8}$/) ? `${String(raw.onlineDay).slice(0,4)}-${String(raw.onlineDay).slice(4,6)}-${String(raw.onlineDay).slice(6,8)}` : '');
  const offlineDate = chineseDateToIso(String(raw.offineDay || '')) || (String(raw.offineDay || '').match(/^\d{8}$/) ? `${String(raw.offineDay).slice(0,4)}-${String(raw.offineDay).slice(4,6)}-${String(raw.offineDay).slice(6,8)}` : '');
  const name = String(raw.name || raw.tariffName || '').trim();

  const summary = [
    raw.data ? `国内流量 ${splitAmount(raw.data, raw.dataUnit || 'GB')}` : '',
    raw.call ? `国内通话 ${splitAmount(raw.call, '分钟')}` : '',
    raw.sms ? `短信 ${splitAmount(raw.sms, '条')}` : '',
    raw.brandwidth ? `宽带 ${raw.brandwidth}` : '',
  ].filter(Boolean).join(' · ');

  const fields = buildFields(raw, series, moduleName);
  const fallbackId = String(raw.reportNo || '').trim()
    ? `${String(raw.reportNo).trim()}:${shortHash(fields)}`
    : `${provinceCode}:${name}:${shortHash(fields)}`;

  return makeItem({
    id: `cmcc:${String(raw.id || '').trim() || fallbackId}`,
    name,
    carrier: 'cmcc',
    source: '中国移动资费公示',
    scope,
    region: scope === 'national' ? 'national' : provinceCode,
    regions: scope === 'national' ? [] : [provinceCode],
    category: TYPE_LABELS[type2] || '其他',
    subcategory: Number(raw.type1) === 2 ? '政企' : '个人',
    price,
    priceText,
    status: isPublic === '2' ? 'archived' : 'active',
    onlineDate,
    offlineDate,
    reportNo: String(raw.reportNo || ''),
    summary,
    fields,
  });
}

/**
 * @param {{ provinces?: string[], includeArchived?: boolean, onProgress?: Function }} opts
 *        provinces: array of province names or six-digit codes; default all.
 */
export async function collectCmcc(opts = {}) {
  const targets = (opts.provinces && opts.provinces.length
    ? PROVINCES.filter((p) => opts.provinces.includes(p.code) || opts.provinces.includes(p.name))
    : PROVINCES);
  const includeArchived = opts.includeArchived ?? process.env.CMCC_ARCHIVED === '1';
  const startedAt = new Date().toISOString();
  const items = new Map();
  const errors = [];
  let requests = 0;

  // Nationwide tariffs are shared by every province portal. Fetch them once
  // from Beijing (the most complete portal) instead of 31 times.
  const referenceProvince = targets.find((p) => p.name === '北京')?.name || targets[0]?.name;
  const provinceResults = await mapLimit(targets, 2, async (province) => {
    const provCode = CMCC_PROVINCE_CODES[province.name];
    if (!provCode) return [];
    const combos = (await discoverCombos(provCode)).filter(([attr]) => province.name === referenceProvince || attr !== '1');
    const local = [];
    const pubValues = includeArchived ? ['1', '2'] : ['1'];
    for (const [attr, type1, type2] of combos) {
      for (const isPublic of pubValues) {
        let page = 1;
        let pages = 1;
        try {
          do {
            const res = await request('getTariffListInfo', {
              cellNum: '99999999999', province: provCode, isPublic, linkScn: '1',
              tariffAttr: attr, type1, type2, page, limit: 300,
            });
            requests++;
            const data = res.data || {};
            pages = Math.max(1, Math.min(30, data.page?.pages || 1));
            for (const bean of data.beans || []) {
              const push = (raw, moduleName) => {
                if (!raw) return;
                const name = String(raw.name || raw.tariffName || '').trim();
                const id = String(raw.id || '').trim();
                if (!id && !name) return;
                try {
                  local.push(normalize(raw, province.code, bean.tariffName || raw.tariffName || '', moduleName, isPublic));
                } catch (error) {
                  errors.push(`${province.name} ${name}: ${error?.code || error?.message || error?.name || String(error)}`);
                }
              };
              for (const raw of bean.nonModuleList || []) push(raw, '');
              for (const mod of bean.moduleList || []) for (const raw of mod.tariffList || []) push(raw, mod.moduleName || '');
            }
            page++;
            if (page <= pages) await sleep(120);
          } while (page <= pages);
        } catch (error) {
          errors.push(`${province.name} ${attr}/${type1}/${type2}/${isPublic}: ${error?.code || error?.message || error?.name || String(error)}`);
        }
      }
    }
    const note = province.name === referenceProvince ? '（含全国）' : '（仅本省，全国条目已去重）';
    if (opts.onProgress) opts.onProgress(`${province.name}: ${local.length} 条${note}`);
    return local;
  });

  for (const result of provinceResults) {
    if (result?.error) { errors.push(result.error.message); continue; }
    for (const item of result || []) {
      const existing = items.get(item.id);
      if (!existing) {
        items.set(item.id, item);
        continue;
      }
      // Prefer active records; merge national applicability and province lists.
      if (existing.status === 'archived' && item.status === 'active') items.set(item.id, item);
      const merged = items.get(item.id);
      merged.regions = uniq([...merged.regions, ...item.regions]);
      if (merged.status === 'archived' && item.status === 'active') merged.status = 'active';
    }
  }

  return {
    carrier: 'cmcc',
    items: [...items.values()],
    errors,
    stats: {
      provinces: targets.length,
      requests,
      startedAt,
      finishedAt: new Date().toISOString(),
      includeArchived,
    },
  };
}

/** Province list used by other scripts for UI metadata. */
export function cmccRegions() {
  return PROVINCES.map((p) => ({ code: p.code, name: REGION_NAMES[p.code], portalCode: CMCC_PROVINCE_CODES[p.name] }));
}
