/* Shared front-end helpers for 资费观察 */
(function () {
  'use strict';

  const CARRIERS = {
    cmcc: { name: '中国移动', short: '移动', color: '#1677ff', official: 'https://www.10086.cn/' },
    ctcc: { name: '中国电信', short: '电信', color: '#0a7cff', official: 'https://www.189.cn/' },
    cucc: { name: '中国联通', short: '联通', color: '#e60027', official: 'https://www.10010.com/' },
    cbn: { name: '中国广电', short: '广电', color: '#d4380d', official: 'https://www.10099.com.cn/' },
  };
  const PROVINCES = [
    ['110000', '北京'], ['120000', '天津'], ['130000', '河北'], ['140000', '山西'], ['150000', '内蒙古'],
    ['210000', '辽宁'], ['220000', '吉林'], ['230000', '黑龙江'], ['310000', '上海'], ['320000', '江苏'],
    ['330000', '浙江'], ['340000', '安徽'], ['350000', '福建'], ['360000', '江西'], ['370000', '山东'],
    ['410000', '河南'], ['420000', '湖北'], ['430000', '湖南'], ['440000', '广东'], ['450000', '广西'],
    ['460000', '海南'], ['500000', '重庆'], ['510000', '四川'], ['520000', '贵州'], ['530000', '云南'],
    ['540000', '西藏'], ['610000', '陕西'], ['620000', '甘肃'], ['630000', '青海'], ['640000', '宁夏'],
    ['650000', '新疆'],
  ];
  const PROVINCE_MAP = Object.fromEntries(PROVINCES);
  const CATEGORIES = ['套餐', '加装包', '营销活动', '国际/港澳台资费', '标准资费', '其他'];
  const DATA_BASE = new URL('data/', document.baseURI);

  const cache = new Map();

  function $(selector, root = document) { return root.querySelector(selector); }
  function $$(selector, root = document) { return [...root.querySelectorAll(selector)]; }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function dataUrl(path) { return new URL(path, DATA_BASE).href; }

  async function fetchJson(url, { gzip = true } = {}) {
    if (gzip) {
      const gzUrl = `${url}.gz`;
      const res = await fetch(gzUrl, { cache: 'no-cache' });
      if (res.ok) {
        const buffer = await res.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        // Some static hosts transparently decode gzip and strip the header;
        // only decompress when the gzip magic bytes are still present.
        if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
          if (typeof DecompressionStream === 'undefined') {
            throw new Error('当前浏览器不支持 gzip 解压，请升级浏览器');
          }
          const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'));
          return new Response(stream).json();
        }
        return JSON.parse(new TextDecoder().decode(buffer));
      }
      if (res.status !== 404) throw new Error(`HTTP ${res.status}`);
    }
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function loadManifest() {
    if (!cache.has('manifest')) {
      cache.set('manifest', fetchJson(dataUrl('manifest.json'), { gzip: false }).catch((error) => {
        cache.delete('manifest');
        throw error;
      }));
    }
    return cache.get('manifest');
  }

  async function loadRegionIndex(carrier, region) {
    const key = `index:${carrier}:${region}`;
    if (!cache.has(key)) {
      cache.set(key, fetchJson(dataUrl(`${carrier}/${region}/index.json`)));
    }
    return cache.get(key);
  }

  function shardOf(id) {
    let h = 0;
    for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
    return (h % 16).toString(16);
  }

  async function loadDetail(carrier, region, id) {
    const shard = shardOf(id);
    const key = `detail:${carrier}:${region}:${shard}`;
    if (!cache.has(key)) cache.set(key, fetchJson(dataUrl(`${carrier}/${region}/detail/${shard}.json`)));
    const data = await cache.get(key);
    return data?.items?.[id] || null;
  }

  async function loadHistoryIndex() {
    if (!cache.has('history-index')) cache.set('history-index', fetchJson(dataUrl('history/index.json'), { gzip: false }));
    return cache.get('history-index');
  }

  async function loadHistoryMonth(month) {
    const key = `history:${month}`;
    if (!cache.has(key)) cache.set(key, fetchJson(dataUrl(`history/${month}.json`)));
    return cache.get(key);
  }

  function regionName(code) {
    if (!code || code === 'national') return '全国';
    return PROVINCE_MAP[code] || code;
  }

  function carrierName(id) { return CARRIERS[id]?.name || id; }

  function carrierChip(id, short = false) {
    const c = CARRIERS[id];
    if (!c) return esc(id);
    return `<span class="carrier-badge ${id}">${esc(short ? c.short : c.name)}</span>`;
  }

  function statusChip(st) {
    return Number(st) === 1
      ? '<span class="chip gray">已下架</span>'
      : '<span class="chip green">在售</span>';
  }

  function fmtDate(value, withYear = true) {
    if (!value) return '—';
    const text = String(value);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
    const [y, m, d] = text.split('-').map(Number);
    return withYear ? `${y}年${m}月${d}日` : `${m}月${d}日`;
  }

  function shortDate(value) {
    if (!value) return '—';
    return String(value).replace(/-/g, '.');
  }

  function fmtCount(n) {
    if (n == null) return '—';
    if (n >= 10000) return `${(n / 10000).toFixed(1)}万`;
    return Number(n).toLocaleString('zh-CN');
  }

  function priceParts(record) {
    if (record.p) return { text: record.p, num: null, unit: '' };
    if (record.v != null) return { text: `${record.v}元`, num: record.v, unit: '' };
    return { text: '价格待定', num: null, unit: '' };
  }

  function priceHTML(record, cls = '') {
    const price = priceParts(record);
    if (price.num != null) {
      return `<div class="card-price ${cls}"><span class="price-num">${esc(price.num)}</span><span class="price-unit">元起</span></div>`;
    }
    const text = String(price.text || '价格待定');
    const m = text.match(/^(\d+(?:\.\d+)?)(.*)$/);
    if (m) return `<div class="card-price ${cls}"><span class="price-num">${esc(m[1])}</span><span class="price-unit">${esc(m[2] || '元')}</span></div>`;
    return `<div class="card-price ${cls}"><span class="price-num" style="font-size:24px">${esc(text)}</span></div>`;
  }

  function param(name) { return new URLSearchParams(location.search).get(name); }

  function setParams(values) {
    const params = new URLSearchParams(location.search);
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined || value === null || value === '' || value === 'all') params.delete(key);
      else params.set(key, value);
    }
    const query = params.toString();
    history.replaceState(null, '', query ? `?${query}` : location.pathname);
  }

  let toastTimer;
  function toast(message) {
    let el = $('#toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'toast';
      el.className = 'toast';
      document.body.appendChild(el);
    }
    el.textContent = message;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  function initNav(active) {
    const nav = $('.nav');
    const onScroll = () => { if (nav) nav.classList.toggle('scrolled', window.scrollY > 8); };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    $$('.nav-link').forEach((link) => {
      if (link.dataset.page === active) link.classList.add('active');
    });
  }

  function catChip(category) {
    return category ? `<span class="chip cat">${esc(category)}</span>` : '';
  }

  function scopeChip(record) {
    if (Number(record.sc) === 0) return '<span class="chip scope">全国</span>';
    const regions = record.rg || [];
    if (regions.length > 1) return '<span class="chip scope local">多省</span>';
    return `<span class="chip scope local">${esc((regions[0] && regionName(regions[0])) || '省级')}</span>`;
  }

  /** Render a full detail item (sheet content). */
  function detailHTML(item) {
    if (!item) return '<div class="sheet-loading">未找到该资费</div>';
    const chips = [
      carrierChip(item.carrier),
      scopeChip({ sc: item.scope === 'national' ? 0 : 1, rg: item.regions }),
      item.category ? `<span class="chip">${esc(item.category)}</span>` : '',
      item.subcategory ? `<span class="chip">${esc(item.subcategory)}</span>` : '',
      statusChip(item.status === 'archived' ? 1 : 0),
    ].filter(Boolean).join('');

    const fields = item.fields || [];
    const short = [];
    const long = [];
    for (const [label, value] of fields) {
      const text = String(value == null ? '' : value);
      if (text.length > 70 || text.includes('\n')) long.push([label, text]);
      else short.push([label, text]);
    }
    const shortHTML = short.length
      ? `<div class="detail-grid">${short.map(([label, value]) => `<dl class="detail-cell"><dt>${esc(label)}</dt><dd>${esc(value)}</dd></dl>`).join('')}</div>`
      : '';
    const longHTML = long.map(([label, value]) => `<div class="detail-full ${value.length > 140 ? 'long' : ''}"><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('');
    let price = '';
    if (item.priceText) {
      const match = String(item.priceText).match(/^(\d+(?:\.\d+)?)(.*)$/);
      price = match
        ? `<div class="detail-price"><span class="price-num">${esc(match[1])}</span><span class="price-unit">${esc(match[2] || '元')}</span></div>`
        : `<div class="detail-price"><span class="price-num" style="font-size:28px">${esc(item.priceText)}</span></div>`;
    }

    const regionLabel = item.scope === 'national'
      ? '全国'
      : ((item.regions || []).length > 1 ? '多省' : regionName(item.region));
    return `<div class="detail-series">${esc(carrierName(item.carrier))} · ${esc(regionLabel)}</div>
      <h2 class="detail-name">${esc(item.name)}</h2>
      <div class="detail-chips">${chips}</div>
      ${price}
      <div class="detail-note">${item.reportNo ? `方案编号 ${esc(item.reportNo)} · ` : ''}${item.onlineDate ? `上线 ${esc(fmtDate(item.onlineDate))}` : ''}${item.offlineDate ? ` · 下线 ${esc(fmtDate(item.offlineDate))}` : ''}</div>
      ${shortHTML || longHTML ? `<div class="detail-section"><h4>资费详情</h4>${shortHTML}${longHTML}</div>` : '<div class="detail-section"><h4>资费详情</h4><p class="detail-note">该资费暂无更多字段。</p></div>'}
      ${item.summary ? `<div class="detail-section"><h4>摘要</h4><div class="detail-text"><p>${esc(item.summary)}</p></div></div>` : ''}
      <div class="detail-origin">数据来源：${esc(item.source || carrierName(item.carrier))} · 仅供参考，请以运营商官方公示为准。</div>`;
  }

  /** Compare two normalized items, returning rows for a side-by-side table. */
  function diffItems(before, after) {
    const rows = [];
    const top = [
      ['name', '资费名称'], ['category', '资费类型'], ['subcategory', '用户类型'],
      ['priceText', '资费标准'], ['onlineDate', '上线日期'], ['offlineDate', '下线日期'],
      ['reportNo', '方案编号'],
    ];
    for (const [key, label] of top) {
      const a = before?.[key] ?? '';
      const b = after?.[key] ?? '';
      if (String(a) !== String(b)) rows.push({ label, before: String(a), after: String(b), changed: true });
    }
    const bmap = new Map((before?.fields || []).map(([k, v]) => [k, String(v)]));
    const amap = new Map((after?.fields || []).map(([k, v]) => [k, String(v)]));
    const labels = [...new Set([...bmap.keys(), ...amap.keys()])];
    for (const label of labels) {
      if (['上线日期', '下线日期', '资费标准', '资费类型', '方案编号'].includes(label)) continue;
      const a = bmap.get(label) ?? '';
      const b = amap.get(label) ?? '';
      if (a !== b) rows.push({ label, before: a, after: b, changed: true });
    }
    return rows;
  }

  function diffHTML(before, after, changes = []) {
    const rows = diffItems(before, after);
    const summary = changes.filter((c) => c.field !== 'fields');
    return `<div class="archive-banner" style="background:rgba(0,113,227,.06);border-color:rgba(0,113,227,.16)">
        <span class="archive-dot" style="background:var(--accent)"></span>
        <div><strong>版本对比</strong><p>左右对照展示变更前后的完整字段，蓝色行为发生变化的内容。</p></div>
      </div>
      ${summary.length ? `<div class="diff-summary"><h4>主要变化</h4><div class="diff-change-list">${summary.map((c) => `<div class="diff-change"><span class="f">${esc(c.label)}</span><span class="from">${esc(c.from || '—')}</span><span class="arrow">→</span><span class="to">${esc(c.to || '—')}</span></div>`).join('')}</div></div>` : ''}
      <div class="diff-heads"><span>字段</span><span>变更前</span><span>变更后</span></div>
      <div class="diff-table">${rows.map((row) => `<div class="diff-row changed"><dt>${esc(row.label)}</dt><dd class="diff-before">${esc(row.before || '—')}</dd><dd class="diff-after">${esc(row.after || '—')}</dd></div>`).join('') || '<div class="diff-row"><dt>说明</dt><dd class="diff-before">—</dd><dd class="diff-after">未发现字段差异</dd></div>'}</div>`;
  }

  function copyText(text) {
    if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
    const input = document.createElement('textarea');
    input.value = text;
    document.body.appendChild(input);
    input.select();
    document.execCommand('copy');
    input.remove();
    return Promise.resolve();
  }

  window.Portal = {
    CARRIERS, PROVINCES, PROVINCE_MAP, CATEGORIES,
    $, $$, esc, fetchJson, dataUrl, loadManifest, loadRegionIndex, loadDetail,
    loadHistoryIndex, loadHistoryMonth, shardOf,
    regionName, carrierName, carrierChip, statusChip, catChip, scopeChip,
    fmtDate, shortDate, fmtCount, priceParts, priceHTML,
    param, setParams, toast, initNav, detailHTML, diffItems, diffHTML, copyText,
  };
})();
