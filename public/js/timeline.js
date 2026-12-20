/* 资费变动时间轴 */
(function () {
  'use strict';
  const P = window.Portal;
  const state = { carrier: 'all', region: 'all', kind: 'all', month: '' };
  let manifest = null;
  let historyIndex = [];
  let events = [];
  let filtered = [];

  const KIND_LABEL = { add: '新上架', del: '已下架', edit: '信息修改' };
  const KIND_CLASS = { add: 'launch', del: 'offline', edit: 'edit' };

  function fillRegions() {
    const codes = new Set();
    for (const c of Object.values(manifest?.carriers || {})) {
      for (const r of c.regions || []) if (r.code !== 'national') codes.add(r.code);
    }
    const select = P.$('#tlRegion');
    const provinces = P.PROVINCES.filter(([code]) => codes.has(code));
    select.innerHTML = '<option value="all">全部</option><option value="national">全国</option>' +
      provinces.map(([code, name]) => `<option value="${code}">${P.esc(name)}</option>`).join('');
    select.value = state.region;
  }

  function fillMonths() {
    const chips = P.$('#monthChips');
    if (!historyIndex.length) {
      chips.innerHTML = '';
      state.month = '';
      return;
    }
    if (!state.month || !historyIndex.some((m) => m.month === state.month)) {
      state.month = historyIndex[0].month;
    }
    chips.innerHTML = '<button class="year-chip" data-month="all">全部月份</button>' +
      historyIndex.map((m) => `<button class="year-chip" data-month="${m.month}">${m.month.replace('-', '年')}月 <span style="opacity:.55">${m.count}</span></button>`).join('');
    P.$$('.year-chip', chips).forEach((btn) => btn.classList.toggle('active', btn.dataset.month === state.month));
  }

  function setStats() {
    const months = historyIndex.length;
    const total = historyIndex.reduce((sum, m) => sum + m.count, 0);
    const latest = manifest?.updatedAtCST || '';
    P.$('#tlStats').innerHTML = !total
      ? '尚无变动记录 · 首次采集只建立基线'
      : latest
        ? `共 <strong>${P.fmtCount(total)}</strong> 条变动 · ${months} 个月 · 更新于 ${P.esc(latest.slice(5, 16))}`
        : `共 <strong>${P.fmtCount(total)}</strong> 条变动`;
  }

  async function loadEvents() {
    P.$('#tlLoading').classList.remove('hidden');
    P.$('#tlEmpty').classList.add('hidden');
    P.$('#timelineList').innerHTML = '';
    try {
      if (!historyIndex.length) events = [];
      else if (state.month === 'all') {
        const lists = await Promise.all(historyIndex.map((m) => P.loadHistoryMonth(m.month).catch(() => [])));
        events = lists.flat();
      } else {
        events = await P.loadHistoryMonth(state.month);
      }
    } catch (error) {
      events = [];
      P.toast(`历史记录加载失败：${error.message}`);
    }
    apply();
    P.$('#tlLoading').classList.add('hidden');
  }

  function apply() {
    filtered = events.filter((event) => {
      if (state.carrier !== 'all' && event.carrier !== state.carrier) return false;
      if (state.region !== 'all') {
        if (state.region === 'national' && event.region !== 'national' && event.scope !== 'national') return false;
        if (state.region !== 'national' && event.region !== state.region) return false;
      }
      if (state.kind !== 'all' && event.kind !== state.kind) return false;
      return true;
    }).sort((a, b) => String(b.at || b.date).localeCompare(String(a.at || a.date)));
    render();
    if (!historyIndex.length) return;
    P.$('#tlStats').innerHTML = `${state.month === 'all' ? '全部月份' : state.month.replace('-', '年') + '月'} · 筛选后 <strong>${P.fmtCount(filtered.length)}</strong> 条${filtered.length !== events.length ? ` / ${P.fmtCount(events.length)}` : ''}`;
  }

  function dateLabel(date) {
    const [y, m, d] = String(date).split('-').map(Number);
    const week = '日一二三四五六'[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
    return `${m}月${d}日 · 周${week}`;
  }

  function changesHTML(event) {
    const rows = (event.changes || []).filter((c) => c.field !== 'fields').slice(0, 4);
    if (event.kind === 'add') return '<div class="tl-note">首次发现该资费在售，已加入在售列表。</div>';
    if (event.kind === 'del') return `<div class="tl-note">该资费已从运营商公示中消失，历史数据已保留${event.after?.offlineDate ? `，下线日期 ${P.esc(P.fmtDate(event.after.offlineDate))}` : ''}。</div>`;
    if (!rows.length) return '<div class="tl-note">资费详情字段有更新。</div>';
    return `<div class="tl-changes">${rows.map((c) => `<div class="tl-change"><span class="f">${P.esc(c.label)}</span><span class="from">${P.esc(short(c.from))}</span><span class="arrow">→</span><span class="to">${P.esc(short(c.to))}</span></div>`).join('')}</div>`;
  }

  function short(value) {
    const text = String(value || '').replace(/\s+/g, ' ');
    return text.length > 54 ? `${text.slice(0, 54)}…` : text;
  }

  function eventCard(event) {
    const price = event.priceText || event.after?.priceText || '';
    return `<article class="tl-item" data-eid="${P.esc(event.eid)}">
      <div class="tl-date"><b>${P.esc(String(event.date).slice(8, 10))}</b>${P.esc(String(event.date).slice(5, 7))}月</div>
      <div class="tl-rail"><span class="tl-dot ${KIND_CLASS[event.kind] || ''}"></span></div>
      <div class="tl-card">
        <div class="tl-card-top">
          <span class="tl-badge ${KIND_CLASS[event.kind] || ''}">${KIND_LABEL[event.kind] || event.kind}</span>
          <span class="tl-card-name">${P.esc(event.name)}</span>
          ${price ? `<span class="tl-card-price">${P.esc(price)}</span>` : ''}
        </div>
        <div class="tl-card-chips">
          ${P.carrierChip(event.carrier, true)}
          <span class="chip scope ${event.region === 'national' ? '' : 'local'}">${P.esc(event.region === 'national' ? '全国' : event.regionName)}</span>
          ${event.category ? `<span class="chip">${P.esc(event.category)}</span>` : ''}
        </div>
        ${changesHTML(event)}
        <div class="tl-card-hint">查看${event.kind === 'edit' ? '变更前后对比' : '资费详情'} ›</div>
      </div>
    </article>`;
  }

  function render() {
    const list = P.$('#timelineList');
    P.$('#tlEmpty').classList.toggle('hidden', filtered.length > 0);
    if (!filtered.length) { list.innerHTML = ''; return; }
    const groups = [];
    for (const event of filtered) {
      const last = groups[groups.length - 1];
      if (last && last.date === event.date) last.events.push(event);
      else groups.push({ date: event.date, events: [event] });
    }
    list.innerHTML = groups.map((group) => `<section class="tl-month">
      <h2 class="tl-month-title">${P.esc(dateLabel(group.date))} <small>${group.events.length} 条变动</small></h2>
      ${group.events.map(eventCard).join('')}
    </section>`).join('');
  }

  function openEvent(event) {
    const sheet = P.$('#detailSheet');
    const body = P.$('#detailBody');
    const label = KIND_LABEL[event.kind] || '变更详情';
    P.$('#sheetLabel').textContent = `${label} · ${event.name}`;
    if (event.kind === 'edit') {
      body.innerHTML = `<div class="diff-eyebrow">${P.esc(event.carrierName)} · ${P.esc(event.regionName)} · ${P.esc(P.fmtDate(event.date))}</div>
        <h2 class="detail-name">${P.esc(event.name)}</h2>
        <div class="detail-chips">${P.carrierChip(event.carrier)}${event.category ? `<span class="chip">${P.esc(event.category)}</span>` : ''}</div>
        ${P.diffHTML(event.before, event.after, event.changes)}`;
    } else {
      const item = event.kind === 'del' ? event.before : event.after;
      const banner = event.kind === 'add'
        ? `<div class="archive-banner" style="background:rgba(29,154,78,.06);border-color:rgba(29,154,78,.16)"><span class="archive-dot" style="background:var(--green)"></span><div><strong>新上架</strong><p>这是 ${P.esc(P.fmtDate(event.date))} 采集时发现的新资费。</p></div></div>`
        : `<div class="archive-banner"><span class="archive-dot"></span><div><strong>已下架归档</strong><p>该资费已不在运营商当前公示中，以下为下架前保留的最后一版信息。</p></div></div>`;
      body.innerHTML = banner + P.detailHTML(item);
    }
    sheet.classList.add('open');
    P.$('#sheetOverlay').classList.add('open');
    sheet.setAttribute('aria-hidden', 'false');
  }

  function closeSheet() {
    P.$('#detailSheet').classList.remove('open');
    P.$('#sheetOverlay').classList.remove('open');
    P.$('#detailSheet').setAttribute('aria-hidden', 'true');
  }

  function writeUrl() {
    P.setParams({ carrier: state.carrier, region: state.region, kind: state.kind, month: state.month === 'all' ? 'all' : state.month });
  }

  function bind() {
    P.$('#tlCarrier').addEventListener('change', (e) => { state.carrier = e.target.value; writeUrl(); apply(); });
    P.$('#tlRegion').addEventListener('change', (e) => { state.region = e.target.value; writeUrl(); apply(); });
    P.$('#tlKind').addEventListener('change', (e) => { state.kind = e.target.value; writeUrl(); apply(); });
    P.$('#monthChips').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-month]');
      if (!btn) return;
      state.month = btn.dataset.month;
      P.$$('.year-chip', P.$('#monthChips')).forEach((b) => b.classList.toggle('active', b === btn));
      writeUrl();
      loadEvents();
    });
    P.$('#timelineList').addEventListener('click', (e) => {
      const card = e.target.closest('.tl-item');
      if (!card) return;
      const event = filtered.find((ev) => ev.eid === card.dataset.eid);
      if (event) openEvent(event);
    });
    P.$('#detailClose').addEventListener('click', closeSheet);
    P.$('#sheetOverlay').addEventListener('click', closeSheet);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });
  }

  async function init() {
    P.initNav('timeline');
    const carrier = P.param('carrier');
    if (carrier && (carrier === 'all' || P.CARRIERS[carrier])) state.carrier = carrier;
    const region = P.param('region'); if (region) state.region = region;
    const kind = P.param('kind'); if (kind) state.kind = kind;
    const month = P.param('month'); if (month) state.month = month;
    try { manifest = await P.loadManifest(); } catch { manifest = { carriers: {} }; }
    try { historyIndex = await P.loadHistoryIndex(); } catch { historyIndex = []; }
    P.$('#tlCarrier').value = state.carrier;
    P.$('#tlKind').value = state.kind;
    fillRegions();
    fillMonths();
    setStats();
    bind();
    await loadEvents();
  }

  init();
})();
