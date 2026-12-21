/* 资费查询页 */
(function () {
  'use strict';
  const P = window.Portal;
  const state = {
    carrier: 'cmcc', region: 'national', category: 'all', status: 'all',
    subcategory: 'all', price: 'all', sort: 'default', q: '', shown: 24,
  };
  let manifest = null;
  let all = [];
  let filteredCache = [];
  let currentPageId = null;

  const cardsEl = P.$('#cards');
  const emptyEl = P.$('#empty');
  const loadMoreEl = P.$('#loadMore');

  function carrierData(id) { return manifest?.carriers?.[id] || null; }

  function setStats() {
    const totals = manifest?.totals || {};
    const regionSet = new Set();
    for (const carrier of Object.values(manifest?.carriers || {})) {
      for (const region of carrier.regions || []) if (region.code !== 'national') regionSet.add(region.code);
    }
    P.$$('[data-stat="total"]').forEach((el) => { el.textContent = P.fmtCount(totals.total || 0); });
    P.$$('[data-stat="active"]').forEach((el) => { el.textContent = P.fmtCount(totals.active || 0); });
    P.$$('[data-stat="archived"]').forEach((el) => { el.textContent = P.fmtCount(totals.archived || 0); });
    P.$$('[data-stat="regions"]').forEach((el) => { el.textContent = regionSet.size ? `${regionSet.size}` : '—'; });
    for (const id of Object.keys(P.CARRIERS)) {
      P.$$(`[data-count="${id}"]`).forEach((el) => { el.textContent = P.fmtCount(carrierData(id)?.total || 0); });
    }
  }

  function validRegion(carrier, region) {
    const regions = carrierData(carrier)?.regions || [];
    if (regions.some((r) => r.code === region)) return region;
    return regions.some((r) => r.code === 'national') ? 'national' : (regions[0]?.code || 'national');
  }

  function fillRegionSelect() {
    const select = P.$('#regionSelect');
    const data = carrierData(state.carrier);
    const regions = data?.regions || [];
    const national = regions.find((r) => r.code === 'national');
    const provinces = regions.filter((r) => r.code !== 'national')
      .sort((a, b) => P.PROVINCES.findIndex((p) => p[0] === a.code) - P.PROVINCES.findIndex((p) => p[0] === b.code));
    let html = '';
    if (national) html += `<option value="national">全国（集团资费）</option>`;
    if (provinces.length) {
      html += `<optgroup label="省级资费">${provinces.map((r) => `<option value="${r.code}">${P.esc(r.name)}（${P.fmtCount(r.total)}）</option>`).join('')}</optgroup>`;
    }
    select.innerHTML = html || '<option value="national">暂无数据</option>';
    select.value = state.region;
  }

  function fillCategorySelect() {
    const categories = [...new Set(all.map((r) => r.c).filter(Boolean))];
    const ordered = P.CATEGORIES.filter((c) => categories.includes(c)).concat(categories.filter((c) => !P.CATEGORIES.includes(c)));
    const select = P.$('#categorySelect');
    select.innerHTML = '<option value="all">全部</option>' + ordered.map((c) => `<option value="${P.esc(c)}">${P.esc(c)}</option>`).join('');
    if (!ordered.includes(state.category)) state.category = 'all';
    select.value = state.category;
  }

  function fillSubcategorySelect() {
    const values = [...new Set(all.map((r) => r.s).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
    const select = P.$('#subcategorySelect');
    select.innerHTML = '<option value="all">全部</option>' + values.map((v) => `<option value="${P.esc(v)}">${P.esc(v)}</option>`).join('');
    if (!values.includes(state.subcategory)) state.subcategory = 'all';
    select.value = state.subcategory;
  }

  function readUrl() {
    const carrier = P.param('carrier');
    if (carrier && P.CARRIERS[carrier]) state.carrier = carrier;
    const region = P.param('region');
    if (region) state.region = region;
    const category = P.param('category'); if (category) state.category = category;
    const status = P.param('status'); if (status) state.status = status;
    const sub = P.param('sub'); if (sub) state.subcategory = sub;
    const q = P.param('q'); if (q) state.q = q;
    const sort = P.param('sort'); if (sort) state.sort = sort;
  }

  function writeUrl(extra = {}) {
    P.setParams({
      carrier: state.carrier, region: state.region, category: state.category,
      status: state.status, sub: state.subcategory, q: state.q, sort: state.sort, ...extra,
    });
  }

  function priceRange() {
    if (state.price === 'all') return null;
    return state.price.split('-').map(Number);
  }

  function applyFilters() {
    const q = state.q.trim().toLowerCase();
    const range = priceRange();
    let list = all.filter((r) => {
      if (state.category !== 'all' && r.c !== state.category) return false;
      if (state.status === 'active' && Number(r.st) !== 0) return false;
      if (state.status === 'archived' && Number(r.st) !== 1) return false;
      if (state.subcategory !== 'all' && r.s !== state.subcategory) return false;
      if (range) {
        if (r.v == null) return false;
        if (r.v < range[0] || r.v > range[1]) return false;
      }
      if (q) {
        const hay = `${r.n || ''} ${r.s || ''} ${r.r || ''} ${r.c || ''} ${r.sm || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    if (state.sort === 'price-asc') list = list.slice().sort((a, b) => (a.v == null ? Infinity : a.v) - (b.v == null ? Infinity : b.v));
    else if (state.sort === 'price-desc') list = list.slice().sort((a, b) => (b.v == null ? -Infinity : b.v) - (a.v == null ? -Infinity : a.v));
    else if (state.sort === 'name') list = list.slice().sort((a, b) => String(a.n).localeCompare(String(b.n), 'zh-Hans-CN'));
    else if (state.sort === 'newest') list = list.slice().sort((a, b) => String(b.on || '').localeCompare(String(a.on || '')));
    filteredCache = list;
    state.shown = 24;
    render();
  }

  function cardHTML(r) {
    const price = P.priceHTML(r);
    const priceText = r.p || (r.v != null ? `${r.v}元` : '');
    const priceBlock = priceText && !/^\d/.test(priceText)
      ? `<div class="card-price"><span class="price-num" style="font-size:24px">${P.esc(priceText)}</span></div>`
      : price;
    return `<article class="card" data-id="${P.esc(r.i)}" tabindex="0">
      <div class="card-top">
        <div class="chip-row">${P.carrierChip(state.carrier)}${P.scopeChip(r)}${P.catChip(r.c)}${Number(r.st) === 1 ? '<span class="chip gray">已下架</span>' : ''}</div>
      </div>
      <div class="card-series">${P.esc(r.s || '资费公示')}</div>
      <h3 class="card-name">${P.esc(r.n)}</h3>
      ${priceBlock}
      <p class="card-summary">${P.esc(r.sm || '')}</p>
      <div class="card-meta">
        ${r.r ? `<div class="card-meta-row"><span>方案编号</span><span>${P.esc(r.r)}</span></div>` : ''}
        ${r.on ? `<div class="card-meta-row"><span>上线日期</span><span>${P.esc(P.fmtDate(r.on))}</span></div>` : ''}
        ${r.off ? `<div class="card-meta-row"><span>下线日期</span><span>${P.esc(P.fmtDate(r.off))}</span></div>` : ''}
      </div>
      <div class="card-foot"><span>${Number(r.st) === 1 ? '历史归档' : '在售资费'}</span><span class="card-more">查看详情</span></div>
    </article>`;
  }

  function render() {
    const list = filteredCache.slice(0, state.shown);
    cardsEl.innerHTML = list.map(cardHTML).join('');
    emptyEl.classList.toggle('hidden', filteredCache.length > 0);
    loadMoreEl.classList.toggle('hidden', state.shown >= filteredCache.length);
    loadMoreEl.textContent = `加载更多（还有 ${filteredCache.length - state.shown} 条）`;
    const counter = P.fmtCount(filteredCache.length);
    P.$('#resultCount').textContent = counter;
    P.$('#resultCountMobile').textContent = counter;
  }

  async function loadRegion() {
    cardsEl.innerHTML = '<div class="skeleton-card"></div><div class="skeleton-card"></div><div class="skeleton-card"></div>';
    emptyEl.classList.add('hidden');
    loadMoreEl.classList.add('hidden');
    try {
      all = await P.loadRegionIndex(state.carrier, state.region);
    } catch (error) {
      all = [];
      P.toast(`数据加载失败：${error.message}`);
    }
    fillCategorySelect();
    fillSubcategorySelect();
    applyFilters();
  }

  async function openDetail(id) {
    currentPageId = id;
    const sheet = P.$('#detailSheet');
    const body = P.$('#detailBody');
    body.innerHTML = '<div class="sheet-loading">正在读取资费详情…</div>';
    sheet.classList.add('open');
    P.$('#sheetOverlay').classList.add('open');
    sheet.setAttribute('aria-hidden', 'false');
    try {
      const record = all.find((r) => r.i === id);
      const item = await P.loadDetail(state.carrier, record?.dr || state.region, id);
      body.innerHTML = P.detailHTML(item);
    } catch (error) {
      body.innerHTML = `<div class="sheet-loading">详情加载失败：${P.esc(error.message)}</div>`;
    }
    writeUrl({ id });
  }

  function closeDetail() {
    P.$('#detailSheet').classList.remove('open');
    P.$('#sheetOverlay').classList.remove('open');
    P.$('#detailSheet').setAttribute('aria-hidden', 'true');
    currentPageId = null;
    writeUrl({ id: undefined });
  }

  function bindEvents() {
    P.$$('#carrierSeg .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.carrier = btn.dataset.carrier;
        state.region = validRegion(state.carrier, 'national');
        state.category = 'all'; state.status = 'all'; state.subcategory = 'all';
        P.$$('#carrierSeg .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
        fillRegionSelect();
        writeUrl();
        loadRegion();
      });
    });
    P.$('#regionSelect').addEventListener('change', (event) => {
      state.region = event.target.value;
      writeUrl();
      loadRegion();
    });
    let timer;
    P.$('#searchInput').addEventListener('input', (event) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        state.q = event.target.value;
        writeUrl();
        applyFilters();
      }, 180);
    });
    P.$('#categorySelect').addEventListener('change', (event) => { state.category = event.target.value; writeUrl(); applyFilters(); });
    P.$('#statusSelect').addEventListener('change', (event) => { state.status = event.target.value; writeUrl(); applyFilters(); });
    P.$('#subcategorySelect').addEventListener('change', (event) => { state.subcategory = event.target.value; writeUrl(); applyFilters(); });
    P.$('#priceSelect').addEventListener('change', (event) => { state.price = event.target.value; applyFilters(); });
    P.$('#sortSelect').addEventListener('change', (event) => { state.sort = event.target.value; writeUrl(); applyFilters(); });
    const reset = () => {
      state.category = 'all'; state.status = 'all'; state.subcategory = 'all'; state.price = 'all'; state.q = ''; state.sort = 'default';
      P.$('#searchInput').value = ''; P.$('#categorySelect').value = 'all'; P.$('#statusSelect').value = 'all';
      P.$('#subcategorySelect').value = 'all'; P.$('#priceSelect').value = 'all'; P.$('#sortSelect').value = 'default';
      writeUrl(); applyFilters();
    };
    P.$('#resetBtn').addEventListener('click', reset);
    P.$('#resetBtnMobile').addEventListener('click', reset);
    loadMoreEl.addEventListener('click', () => { state.shown += 24; render(); });
    cardsEl.addEventListener('click', (event) => {
      const card = event.target.closest('.card');
      if (card) openDetail(card.dataset.id);
    });
    cardsEl.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && event.target.classList.contains('card')) openDetail(event.target.dataset.id);
    });
    P.$('#detailClose').addEventListener('click', closeDetail);
    P.$('#sheetOverlay').addEventListener('click', closeDetail);
    document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeDetail(); });
    window.addEventListener('scroll', () => {
      P.$('#controls')?.classList.toggle('stuck', window.scrollY > 120);
    }, { passive: true });
  }

  async function init() {
    P.initNav('home');
    readUrl();
    try {
      manifest = await P.loadManifest();
    } catch {
      manifest = { carriers: {}, totals: {} };
    }
    setStats();
    P.$$('#carrierSeg .seg-btn').forEach((btn) => btn.classList.toggle('active', btn.dataset.carrier === state.carrier));
    state.region = validRegion(state.carrier, state.region);
    fillRegionSelect();
    P.$('#searchInput').value = state.q;
    P.$('#categorySelect').value = state.category;
    P.$('#statusSelect').value = state.status;
    P.$('#priceSelect').value = state.price;
    P.$('#sortSelect').value = state.sort;
    bindEvents();
    await loadRegion();
    const id = P.param('id');
    if (id) openDetail(id);
  }

  init();
})();
