import { stableHash } from './util.mjs';

/**
 * Canonical tariff item. This is the only shape written to detail shards.
 *
 * fields: ordered [label, value] display rows.
 * regions: province codes where this tariff applies. An empty array on a
 *          national item means "all provinces".
 */
export function makeItem(input) {
  const item = {
    id: String(input.id || '').trim(),
    name: String(input.name || '').trim(),
    carrier: input.carrier,
    scope: input.scope === 'national' ? 'national' : 'province',
    region: input.region || (input.scope === 'national' ? 'national' : ''),
    regions: Array.isArray(input.regions) ? [...new Set(input.regions)] : [],
    category: input.category || '其他',
    subcategory: input.subcategory || '',
    price: Number.isFinite(input.price) ? input.price : null,
    priceText: input.priceText || '',
    status: input.status === 'archived' ? 'archived' : 'active',
    onlineDate: input.onlineDate || '',
    offlineDate: input.offlineDate || '',
    reportNo: input.reportNo || '',
    summary: input.summary || '',
    fields: (input.fields || []).filter(([label, value]) => label && value !== undefined && value !== null && String(value).trim() !== ''),
    source: input.source || '',
  };
  if (!item.id) throw new Error('item id is required');
  if (!item.name) item.name = item.id;
  item.hash = itemHash(item);
  return item;
}

export function itemHash(item) {
  return stableHash({
    name: item.name,
    category: item.category,
    subcategory: item.subcategory,
    price: item.price,
    priceText: item.priceText,
    status: item.status,
    onlineDate: item.onlineDate,
    offlineDate: item.offlineDate,
    reportNo: item.reportNo,
    summary: item.summary,
    fields: item.fields,
  });
}

/**
 * Content identity used for cross-region dedupe. Status is deliberately
 * excluded: a plan can be active in one province and archived in another.
 * Same reportNo + different content must remain separate items.
 */
export function itemContentHash(item) {
  return stableHash({
    name: item.name,
    category: item.category,
    subcategory: item.subcategory,
    price: item.price,
    priceText: item.priceText,
    onlineDate: item.onlineDate,
    offlineDate: item.offlineDate,
    reportNo: item.reportNo,
    summary: item.summary,
    fields: item.fields,
  });
}

/** Compact index record shared by all carriers. */
export function indexRecord(item) {
  return {
    i: item.id,
    n: item.name,
    c: item.category,
    s: item.subcategory,
    p: item.priceText,
    v: item.price,
    st: item.status === 'archived' ? 1 : 0,
    on: item.onlineDate,
    off: item.offlineDate,
    r: item.reportNo,
    sm: String(item.summary || '').slice(0, 90),
    sc: item.scope === 'national' ? 0 : 1,
    rg: item.scope === 'national' ? [] : item.regions,
  };
}

/** Fields that are compared when detecting edits. */
export const EDITABLE_FIELDS = ['name', 'category', 'subcategory', 'price', 'priceText', 'onlineDate', 'offlineDate', 'reportNo', 'summary', 'fields'];

export function itemDiff(before, after) {
  const changes = [];
  for (const key of EDITABLE_FIELDS) {
    const a = before[key];
    const b = after[key];
    const av = typeof a === 'object' ? JSON.stringify(a) : String(a ?? '');
    const bv = typeof b === 'object' ? JSON.stringify(b) : String(b ?? '');
    if (av !== bv) {
      changes.push({
        field: key,
        label: FIELD_LABELS[key] || key,
        from: key === 'fields' ? fieldSummary(a) : String(a ?? ''),
        to: key === 'fields' ? fieldSummary(b) : String(b ?? ''),
      });
    }
  }
  return changes;
}

const FIELD_LABELS = {
  name: '资费名称',
  category: '资费类型',
  subcategory: '用户类型',
  price: '价格数值',
  priceText: '资费标准',
  onlineDate: '上线日期',
  offlineDate: '下线日期',
  reportNo: '方案编号',
  summary: '资费摘要',
};

function fieldSummary(fields) {
  if (!Array.isArray(fields)) return '';
  return fields.map(([label, value]) => `${label}：${value}`).join('\n');
}

/** Convert a stored index record back to just enough info for matching. */
export function recordSummary(item) {
  return {
    id: item.id,
    name: item.name,
    category: item.category,
    priceText: item.priceText,
    status: item.status,
  };
}
