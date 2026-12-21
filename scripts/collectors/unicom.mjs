/**
 * China Unicom (中国联通) tariff collector.
 *
 * Endpoint: https://mxx.client.10010.com/servicequerybusiness/queryTariffNew/*
 * No browser or signature is required; plain form posts work.
 */
import { PROVINCES } from '../lib/constants.mjs';
import { makeItem } from '../lib/item.mjs';
import { normalizeDate, parsePrice, shortHash, sleep, splitAmount, uniq } from '../lib/util.mjs';

const API_BASE = 'https://mxx.client.10010.com/servicequerybusiness/queryTariffNew';
const ORIGIN = 'https://imgxx.client.10010.com';
const REFERER = 'https://imgxx.client.10010.com/zifeizhuanquwt/index.html';
const COMMON_FORM = {
  duanlianjieabc: '', channelCode: '', serviceType: '', saleChannel: '',
  externalSources: '', contactCode: '', version: 'WT',
};

const FALLBACK_PROVINCES = [
  { provName: '北京', provCode: '011', cityCode: '110' }, { provName: '天津', provCode: '013', cityCode: '130' },
  { provName: '河北', provCode: '018', cityCode: '180' }, { provName: '山西', provCode: '019', cityCode: '190' },
  { provName: '内蒙古', provCode: '010', cityCode: '101' }, { provName: '辽宁', provCode: '091', cityCode: '910' },
  { provName: '吉林', provCode: '090', cityCode: '901' }, { provName: '黑龙江', provCode: '097', cityCode: '971' },
  { provName: '上海', provCode: '031', cityCode: '310' }, { provName: '江苏', provCode: '034', cityCode: '330' },
  { provName: '浙江', provCode: '036', cityCode: '360' }, { provName: '安徽', provCode: '030', cityCode: '300' },
  { provName: '福建', provCode: '038', cityCode: '380' }, { provName: '江西', provCode: '075', cityCode: '740' },
  { provName: '山东', provCode: '017', cityCode: '150' }, { provName: '河南', provCode: '076', cityCode: '760' },
  { provName: '湖北', provCode: '071', cityCode: '710' }, { provName: '湖南', provCode: '074', cityCode: '741' },
  { provName: '广东', provCode: '051', cityCode: '510' }, { provName: '广西', provCode: '059', cityCode: '588' },
  { provName: '海南', provCode: '050', cityCode: '501' }, { provName: '重庆', provCode: '083', cityCode: '831' },
  { provName: '四川', provCode: '081', cityCode: '810' }, { provName: '贵州', provCode: '085', cityCode: '785' },
  { provName: '云南', provCode: '086', cityCode: '730' }, { provName: '西藏', provCode: '079', cityCode: '790' },
  { provName: '陕西', provCode: '084', cityCode: '840' }, { provName: '甘肃', provCode: '087', cityCode: '870' },
  { provName: '青海', provCode: '070', cityCode: '700' }, { provName: '宁夏', provCode: '088', cityCode: '880' },
  { provName: '新疆', provCode: '089', cityCode: '890' },
];

const FALLBACK_LEVELS = [
  { firstLevel: '1', firstLevelName: '套餐', secondLevels: [
    { secondLevel: '1001', secondLevelName: '移网' }, { secondLevel: '1002', secondLevelName: '宽带' },
    { secondLevel: '1003', secondLevelName: '固话' }, { secondLevel: '1004', secondLevelName: '融合' }] },
  { firstLevel: '2', firstLevelName: '加装包', secondLevels: [
    { secondLevel: '2001', secondLevelName: '流量包' }, { secondLevel: '2002', secondLevelName: '短信包' },
    { secondLevel: '2003', secondLevelName: '语音包' }, { secondLevel: '2004', secondLevelName: '权益包' },
    { secondLevel: '2005', secondLevelName: '新业务' }, { secondLevel: '2006', secondLevelName: '其他' }] },
  { firstLevel: '3', firstLevelName: '营销活动', secondLevels: [
    { secondLevel: '3001', secondLevelName: '促销' }, { secondLevel: '3002', secondLevelName: '合约' }] },
  { firstLevel: '4', firstLevelName: '港澳台/国际资费', secondLevels: [
    { secondLevel: '4001', secondLevelName: '国际/港澳台加装包' }, { secondLevel: '4002', secondLevelName: '国际/港澳台移网套餐' },
    { secondLevel: '4003', secondLevelName: '国际/港澳台融合套餐' }, { secondLevel: '4004', secondLevelName: '国际/港澳台标准资费' }] },
  { firstLevel: '5', firstLevelName: '标准资费', secondLevels: [{ secondLevel: '5001', secondLevelName: '标准资费' }] },
  { firstLevel: '99', firstLevelName: '停售套餐', secondLevels: [
    { secondLevel: '1', secondLevelName: '套餐' }, { secondLevel: '2', secondLevelName: '加装包' },
    { secondLevel: '3', secondLevelName: '营销活动' }, { secondLevel: '4', secondLevelName: '港澳台/国际资费' },
    { secondLevel: '5', secondLevelName: '标准资费' }] },
];

function behaviorId() {
  return `HM${Date.now()}${Math.random().toString(36).slice(2, 10).toUpperCase()}`;
}

async function postForm(path, params, { retries = 3 } = {}) {
  const body = new URLSearchParams({ ...COMMON_FORM, behaviorId: behaviorId(), ...params }).toString();
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(`${API_BASE}/${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Origin: ORIGIN,
          Referer: REFERER,
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36',
        },
        body,
        signal: AbortSignal.timeout(60_000),
      });
      if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (json.code !== '0000') throw new Error(`code=${json.code} ${json.msg || ''}`);
      return json;
    } catch (error) {
      lastError = error;
      if (attempt < retries) await sleep(800 * (attempt + 1) + Math.random() * 400);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function normalizedDate(value) {
  if (!value) return '';
  const text = String(value).trim();
  if (/^\d{8}$/.test(text)) return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`;
  return normalizeDate(text);
}

function buildFields(d) {
  const fields = [];
  const add = (label, value) => {
    const text = value === null || value === undefined ? '' : String(value).trim();
    if (text && text !== 'null' && text !== 'undefined') fields.push([label, text]);
  };
  add('资费类型', d.codeType);
  add('资费标准', `${d.feesStandard || ''}${d.feeUnit || ''}`);
  add('国内通话', splitAmount(d.minute, '分钟'));
  add('国内通用流量', splitAmount(d.commonData, d.dataUnit || 'GB'));
  add('定向流量', splitAmount(d.orientTraffic, d.orientTrafficUnit || 'GB'));
  add('短信', splitAmount(d.sms, '条'));
  add('宽带', d.broadBand);
  add('IPTV', d.iptv);
  add('权益', d.equityCoupon);
  add('服务内容', d.serviceContent);
  add('适用范围', d.useScope);
  add('销售渠道', d.saleChnl);
  add('上线日期', normalizedDate(d.startDate));
  add('下线日期', normalizedDate(d.endDate));
  add('有效期限', d.validPeriod);
  add('在网要求', d.onlinePeriod);
  add('退订方式', d.unsubscribe);
  add('违约责任', d.contractDuty);
  add('超出资费', d.extraFees);
  add('其他费用', d.otherFees);
  add('其他说明', d.otherDesc);
  return fields;
}

function normalize(detail, id, provinceCode, firstLevelName, secondLevelName) {
  const name = String(detail.name || '').trim();
  const price = parsePrice(detail.feesStandard);
  const priceText = `${detail.feesStandard || ''}${detail.feeUnit || ''}`.trim();
  const onlineDate = normalizedDate(detail.startDate);
  const offlineDate = normalizedDate(detail.endDate);
  const archived = firstLevelName === '停售套餐' || (offlineDate && offlineDate < new Date().toISOString().slice(0, 10));
  const fields = buildFields(detail);
  const rawId = String(id || '').trim();
  const reportNo = String(detail.reportNo || '').trim();
  // Different regions can publish the same name with different contents and
  // sometimes share/omit ids. Only a content-aware key preserves variants.
  const fallbackId = reportNo
    ? `${reportNo}:${shortHash(fields)}`
    : `${provinceCode || 'unknown'}:${name}:${shortHash(fields)}`;
  return makeItem({
    id: `cucc:${rawId || fallbackId}`,
    name,
    carrier: 'cucc',
    source: '中国联通资费专区',
    scope: 'province',
    region: provinceCode,
    regions: [provinceCode],
    category: firstLevelName || '其他',
    subcategory: secondLevelName || '',
    price,
    priceText,
    status: archived ? 'archived' : 'active',
    onlineDate,
    offlineDate,
    reportNo,
    summary: [detail.commonData ? `流量 ${splitAmount(detail.commonData, detail.dataUnit || 'GB')}` : '', detail.minute ? `通话 ${splitAmount(detail.minute, '分钟')}` : '', detail.serviceContent].filter(Boolean).join(' · '),
    fields,
  });
}

export async function collectCucc(opts = {}) {
  const startedAt = new Date().toISOString();
  const errors = [];
  const items = [];

  let index;
  try {
    index = await postForm('indexData', { provinceId: '', cityId: '' });
  } catch (error) {
    errors.push(`indexData: ${error.message}`);
    index = { data: { provinceList: FALLBACK_PROVINCES, levelList: FALLBACK_LEVELS } };
  }
  const provinceList = index.data?.provinceList?.length ? index.data.provinceList : FALLBACK_PROVINCES;
  const levelList = index.data?.levelList?.length ? index.data.levelList : FALLBACK_LEVELS;

  const nameToCode = Object.fromEntries(PROVINCES.map((p) => [p.name, p.code]));
  const targets = (opts.provinces && opts.provinces.length
    ? provinceList.filter((p) => opts.provinces.includes(p.provName) || opts.provinces.includes(nameToCode[p.provName]))
    : provinceList);

  // The portal repeats most nationwide ids in every province. Fetch details
  // only the first time an id is seen, while accumulating its province list.
  const detailSeen = new Set();
  const regionsById = new Map();
  const rawIdByItemId = new Map();
  const itemMap = new Map();

  for (const province of targets) {
    const regionCode = nameToCode[province.provName] || '';
    let count = 0;
    for (const level of levelList) {
      for (const second of level.secondLevels || []) {
        let list;
        try {
          const res = await postForm('threeLevelName', {
            tariffAttributes: '1', firstLevel: level.firstLevel, secondLevel: second.secondLevel,
            provinceId: province.provCode, cityId: province.cityCode,
          });
          list = res.data?.dataList || [];
        } catch (error) {
          errors.push(`${province.provName} ${level.firstLevelName}/${second.secondLevelName}: ${error.message}`);
          continue;
        }
        if (!list.length) continue;
        for (const row of list) {
          if (!regionsById.has(row.id)) regionsById.set(row.id, new Set());
          regionsById.get(row.id).add(regionCode);
        }
        const fresh = list.filter((row) => !detailSeen.has(row.id));
        for (let i = 0; i < fresh.length; i += 10) {
          const chunk = fresh.slice(i, i + 10);
          for (const row of chunk) detailSeen.add(row.id);
          try {
            const res = await postForm(`operateData/${chunk.map((x) => x.id).join('_')}`, {
              page: '1', size: '10', provinceId: province.provCode, cityId: province.cityCode,
            });
            const details = res.data?.detailList || [];
            details.forEach((detail, indexInChunk) => {
              const row = chunk[indexInChunk] || chunk.find((x) => x.name === detail.name);
              try {
                const item = normalize(detail, row?.id, regionCode, level.firstLevelName, second.secondLevelName);
                itemMap.set(item.id, item);
                rawIdByItemId.set(item.id, String(row?.id || '').trim());
                count++;
              } catch (error) {
                errors.push(`${province.provName} ${detail.name}: ${error.message}`);
              }
            });
          } catch (error) {
            errors.push(`${province.provName} detail ${chunk[0]?.name || ''}: ${error.message}`);
          }
          await sleep(40);
        }
      }
    }
    if (opts.onProgress) opts.onProgress(`${province.provName}: 新增 ${count} 条（全国重复条目只取一次）`);
    await sleep(100);
  }

  for (const item of itemMap.values()) {
    const rawId = rawIdByItemId.get(item.id);
    if (rawId !== undefined && regionsById.has(rawId)) item.regions = [...regionsById.get(rawId)];
  }

  return {
    carrier: 'cucc',
    items: [...itemMap.values()],
    errors,
    stats: { provinces: targets.length, startedAt, finishedAt: new Date().toISOString() },
  };
}
