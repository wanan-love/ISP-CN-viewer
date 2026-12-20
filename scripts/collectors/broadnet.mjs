/**
 * China Broadnet (中国广电) tariff collector.
 *
 * API: https://m.10099.com.cn/contact-web/api
 * Requests are POST JSON with an `Access: sha1(sorted query string)` header.
 */
import crypto from 'node:crypto';
import { CBN_NATIONAL_CODE, CBN_PROVINCE_CODES, PROVINCES } from '../lib/constants.mjs';
import { makeItem } from '../lib/item.mjs';
import { chineseDateToIso, mapLimit, parsePrice, sleep, splitAmount, uniq } from '../lib/util.mjs';

const API_BASE = 'https://m.10099.com.cn/contact-web/api';
const CHANNEL_ID = 'cd_20220914_514144';
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';

async function call(path, data, { retries = 3 } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const payload = { ...data, timestamp: Date.now() };
    const query = Object.keys(payload).sort().map((key) => `${key}=${payload[key]}`).join('&');
    const access = crypto.createHash('sha1').update(query).digest('hex');
    try {
      const res = await fetch(`${API_BASE}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json;charset=utf-8',
          Access: access,
          Origin: 'https://m.10099.com.cn',
          Referer: 'https://m.10099.com.cn/expensesNotice/',
          'User-Agent': UA,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(60_000),
      });
      if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (json.status !== '000000') throw new Error(`status=${json.status} ${json.message || ''}`);
      return json;
    } catch (error) {
      lastError = error;
      if (attempt < retries) await sleep(700 * (attempt + 1));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function flattenCategories(tree) {
  const map = new Map();
  for (const t1 of tree || []) {
    for (const t2 of t1.childTariffTypes || []) {
      map.set(t2.typeCode, { category: t2.typeName, parent: t1.typeName });
      for (const t3 of t2.childTariffTypes || []) {
        map.set(t3.typeCode, { category: t2.typeName, parent: t1.typeName, sub: t3.typeName });
      }
    }
  }
  return map;
}


/** CBN area code (BJ00/HB00/...) -> national six-digit province code (110000/...). */
function provinceCodeOf(areaCode) {
  if (!areaCode || areaCode === CBN_NATIONAL_CODE) return '';
  const name = Object.keys(CBN_PROVINCE_CODES).find((key) => CBN_PROVINCE_CODES[key] === areaCode);
  return PROVINCES.find((p) => p.name === name)?.code || '';
}

function normalize(raw, queryArea, categoryMap) {
  const cat = categoryMap.get(raw.type2) || { category: '其他', parent: '' };
  const price = Number.isFinite(Number(raw.productPrice)) ? Number(raw.productPrice) / 100 : parsePrice(raw.productPrice);
  const unit = raw.productPriceUnit ? `元/${raw.productPriceUnit}` : '';
  const priceText = raw.productPrice !== undefined && raw.productPrice !== null ? `${price}${unit}` : '';
  const onlineDate = chineseDateToIso(raw.onlineDay);
  const offlineDate = chineseDateToIso(raw.offlineDay);
  const areaCode = raw.applicableArea && raw.applicableArea !== CBN_NATIONAL_CODE ? raw.applicableArea : '';
  const scope = (!areaCode && (queryArea === CBN_NATIONAL_CODE || /全国/.test(raw.areaNames || ''))) ? 'national' : 'province';
  const areaForRegion = areaCode || (queryArea !== CBN_NATIONAL_CODE ? queryArea : '');
  const regionCode = scope === 'national' ? 'national' : (provinceCodeOf(areaForRegion) || provinceCodeOf(queryArea));
  const archived = String(raw.stateFlag ?? '1') !== '1' || (offlineDate && offlineDate < new Date().toISOString().slice(0, 10));

  const fields = [];
  const add = (label, value) => {
    const text = value === null || value === undefined ? '' : String(value).trim();
    if (text && text !== 'null' && text !== 'undefined') fields.push([label, text]);
  };
  add('资费类型', cat.category);
  if (cat.sub) add('套餐类型', cat.sub);
  add('资费标准', priceText);
  add('资费说明', raw.tariffAttr);
  add('适用范围', raw.applicablePeople);
  add('适用地区', raw.areaNames);
  add('销售渠道', raw.saleChannel);
  add('上线日期', onlineDate);
  add('下线日期', offlineDate);
  add('有效期限', raw.validPeriod);
  add('在网要求', raw.duration || raw.onlineRequirements);
  add('国内通话', splitAmount(raw.domesticCall, '分钟'));
  add('国内通用流量', splitAmount(raw.domesticTraffic, raw.domesticTrafficUnit || 'GB'));
  add('定向流量', splitAmount(raw.orientTraffic, raw.orientTrafficUnit || 'GB'));
  add('短信', splitAmount(raw.sms, '条'));
  add('宽带', raw.bandwidth);
  add('IPTV', raw.iptv);
  add('权益', raw.rights);
  add('亲情网', raw.familyNetwork);
  add('互斥规则', raw.mutexRule);
  add('到期规则', raw.expirationRule);
  add('退订方式', raw.unsubscribeMethod);
  add('违约责任', raw.responsibility);
  add('超出资费', raw.extraFees);
  add('其他费用', raw.otherFees);
  add('其他说明', raw.otherExplain || raw.otherContent);

  const summary = [
    raw.domesticTraffic ? `流量 ${splitAmount(raw.domesticTraffic, raw.domesticTrafficUnit || 'GB')}` : '',
    raw.domesticCall ? `通话 ${splitAmount(raw.domesticCall, '分钟')}` : '',
    raw.sms ? `短信 ${splitAmount(raw.sms, '条')}` : '',
    raw.bandwidth && raw.bandwidth !== '无' ? `宽带 ${raw.bandwidth}` : '',
  ].filter(Boolean).join(' · ');

  return makeItem({
    id: `cbn:${raw.id}`,
    name: String(raw.productName || '').trim(),
    carrier: 'cbn',
    source: '中国广电资费公示',
    scope,
    region: scope === 'national' ? 'national' : regionCode,
    regions: scope === 'national' ? [] : [regionCode].filter(Boolean),
    category: cat.category,
    subcategory: cat.parent || '',
    price,
    priceText,
    status: archived ? 'archived' : 'active',
    onlineDate,
    offlineDate,
    reportNo: String(raw.filingNumber || raw.productCode || ''),
    summary,
    fields,
  });
}

export async function collectCbn(opts = {}) {
  const startedAt = new Date().toISOString();
  const errors = [];
  const items = new Map();
  let requests = 0;

  let condition;
  let categoryMap;
  try {
    const res = await call('/goods/queryTariffCondition', { channelId: CHANNEL_ID, applicableArea: CBN_NATIONAL_CODE });
    condition = res.data || [];
    categoryMap = flattenCategories(condition);
  } catch (error) {
    errors.push(`queryTariffCondition: ${error.message}`);
    return { carrier: 'cbn', items: [], errors, stats: { startedAt, finishedAt: new Date().toISOString() } };
  }

  const targets = opts.provinces && opts.provinces.length
    ? PROVINCES.filter((p) => opts.provinces.includes(p.code) || opts.provinces.includes(p.name))
    : PROVINCES;
  const areas = [
    { code: CBN_NATIONAL_CODE, name: '全国', scope: 'national', region: 'national' },
    ...targets.map((p) => ({ code: CBN_PROVINCE_CODES[p.name], name: p.name, scope: 'province', region: p.code })).filter((a) => a.code),
  ];

  const type2List = [];
  for (const t1 of condition) {
    for (const t2 of t1.childTariffTypes || []) {
      type2List.push({ type1: t1.typeCode, type2: t2.typeCode, category: t2.typeName });
    }
  }

  const tasks = [];
  for (const area of areas) for (const cat of type2List) tasks.push({ area, cat });

  await mapLimit(tasks, 2, async ({ area, cat }) => {
    try {
      const res = await call('/goods/queryTariffAllByCond', {
        channelId: CHANNEL_ID,
        type1: cat.type1,
        type2: cat.type2,
        type3: '',
        productName: '',
        stateFlag: '',
        minPrice: '',
        maxPrice: '',
        applicableArea: area.code,
      });
      requests++;
      for (const raw of res.data || []) {
        if (!raw || !raw.id) continue;
        try {
          const item = normalize(raw, area.code, categoryMap);
          const existing = items.get(item.id);
          if (!existing) items.set(item.id, item);
          else {
            existing.regions = uniq([...existing.regions, ...item.regions]);
            if (existing.scope === 'province' && item.scope === 'national') Object.assign(existing, item);
            if (existing.status === 'archived' && item.status === 'active') Object.assign(existing, item);
          }
        } catch (error) {
          errors.push(`${area.name} ${raw.productName || raw.id}: ${error.message}`);
        }
      }
    } catch (error) {
      errors.push(`${area.name} ${cat.category}: ${error.message}`);
    }
  });

  if (opts.onProgress) opts.onProgress(`广电: ${items.size} 条`);
  return {
    carrier: 'cbn',
    items: [...items.values()],
    errors,
    stats: { areas: areas.length, requests, startedAt, finishedAt: new Date().toISOString() },
  };
}
