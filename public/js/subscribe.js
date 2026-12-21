/* 资费提醒 · 分步订阅向导 */
(function () {
  'use strict';
  const P = window.Portal;
  const API_BASE = String(window.TARIFF_CONFIG?.apiBase || '').replace(/\/$/, '');
  const state = {
    step: 1,
    carriers: new Set(),
    regions: new Set(),
    kinds: new Set(['add', 'del']),
    allRegions: false,
    submitting: false,
    result: null,
    pollTimer: null,
  };
  let manifest = null;
  let availableRegions = [];

  const body = P.$('#wizardBody');

  function hasCarrierSelection() { return state.carriers.size > 0; }
  function hasRegionSelection() { return state.allRegions || state.regions.size > 0; }
  function hasKindSelection() { return state.kinds.size > 0; }

  function updateProgress() {
    P.$$('.wizard-step', P.$('#wizardProgress')).forEach((el) => {
      const n = Number(el.dataset.step);
      el.classList.toggle('active', n === state.step);
      el.classList.toggle('done', n < state.step || (state.step === 4 && state.result?.bound));
    });
  }

  function loadRegionOptions() {
    const codes = new Set();
    for (const carrier of state.carriers) {
      for (const region of manifest?.carriers?.[carrier]?.regions || []) {
        if (region.code !== 'national') codes.add(region.code);
      }
    }
    if (!codes.size) P.PROVINCES.forEach(([code]) => codes.add(code));
    availableRegions = P.PROVINCES.filter(([code]) => codes.has(code));
    // Drop stale selections when the user changes carriers on step 1.
    if (!state.allRegions) {
      state.regions = new Set([...state.regions].filter((code) => code === 'national' || codes.has(code)));
    }
  }

  function stepOne() {
    const carriers = Object.entries(P.CARRIERS).map(([id, meta]) => {
      const data = manifest?.carriers?.[id];
      return `<label class="option-card">
        <input type="checkbox" value="${id}" data-group="carrier" ${state.carriers.has(id) ? 'checked' : ''} />
        <span class="option-check"></span>
        <span><span class="option-title">${P.esc(meta.name)}</span><span class="option-sub">${data ? `${P.fmtCount(data.total)} 条资费 · ${data.regions?.length || 0} 个地区` : '资费数据同步中'}</span></span>
      </label>`;
    }).join('');
    body.innerHTML = `<div class="wizard-section">
      <h2>你想关注哪些运营商？</h2>
      <p>可以多选。下一步会列出这些运营商覆盖的地区。</p>
      <div class="option-grid carriers">${carriers}</div>
      <div class="wizard-actions">
        <span class="wizard-hint">已选 <strong id="countCarrier">${state.carriers.size}</strong> 家运营商</span>
        <button class="btn-primary" id="nextBtn" ${hasCarrierSelection() ? '' : 'disabled'}>下一步：选择地区</button>
      </div>
    </div>`;
  }

  function stepTwo() {
    const provinceOptions = availableRegions.map(([code, name]) => `<label class="region-option"><input type="checkbox" value="${code}" data-group="region" ${state.regions.has(code) ? 'checked' : ''} ${state.allRegions ? 'disabled' : ''} />${P.esc(name)}</label>`).join('');
    body.innerHTML = `<div class="wizard-section">
      <h2>关注哪些地区的资费？</h2>
      <p>选择“全国”只接收集团资费；选择省份接收该省资费。也可以直接选择全部地区。</p>
      <div class="wizard-group-title">快捷选择</div>
      <div class="option-grid">
        <label class="option-card">
          <input type="checkbox" data-group="all-regions" ${state.allRegions ? 'checked' : ''} />
          <span class="option-check"></span>
          <span><span class="option-title">全部地区</span><span class="option-sub">全国 + 全部 31 个省、自治区、直辖市</span></span>
        </label>
        <label class="option-card">
          <input type="checkbox" value="national" data-group="region" ${state.regions.has('national') ? 'checked' : ''} ${state.allRegions ? 'disabled' : ''} />
          <span class="option-check"></span>
          <span><span class="option-title">仅全国资费</span><span class="option-sub">运营商集团层面公示的全国资费</span></span>
        </label>
      </div>
      <div class="wizard-group-title">省级地区</div>
      <div class="region-grid" id="regionGrid">${provinceOptions}</div>
      <div class="region-actions">
        <button class="small-btn" id="selectProvinceAll">选择全部省份</button>
        <button class="small-btn" id="clearRegions">清空地区</button>
      </div>
      <div class="wizard-actions">
        <button class="btn-ghost" id="backBtn">上一步</button>
        <button class="btn-primary" id="nextBtn" ${hasRegionSelection() ? '' : 'disabled'}>下一步：选择变动类型</button>
      </div>
      <div class="wizard-hint" style="margin-top:12px">不同运营商覆盖的省份可能不同；未覆盖的地区不会产生提醒。</div>
    </div>`;
  }

  function kindLabel(kind) { return kind === 'add' ? '新上架' : kind === 'del' ? '已下架' : '信息修改'; }

  function stepThree() {
    const kinds = [
      ['add', '新上架资费', '运营商公示中出现新的资费方案'],
      ['del', '资费下架', '资费从当前公示中消失，历史数据仍会保留'],
      ['edit', '资费信息修改', '价格、名称、资费详情等字段发生变化'],
    ].map(([id, title, sub]) => `<label class="option-card">
      <input type="checkbox" value="${id}" data-group="kind" ${state.kinds.has(id) ? 'checked' : ''} />
      <span class="option-check"></span>
      <span><span class="option-title">${title}</span><span class="option-sub">${sub}</span></span>
    </label>`).join('');
    const regions = state.allRegions ? '全部地区' : [...state.regions].map((code) => code === 'national' ? '全国' : P.regionName(code)).join('、');
    const carriers = [...state.carriers].map((id) => P.CARRIERS[id]?.short || id).join('、');
    body.innerHTML = `<div class="wizard-section">
      <h2>哪些变动值得提醒？</h2>
      <p>至少选择一种。默认只在资费上架或下架时提醒，信息修改可作为可选项。</p>
      <div class="option-grid">${kinds}</div>
      <div class="diff-summary" style="margin-top:22px">
        <h4>订阅范围确认</h4>
        <div class="diff-change-list">
          <div class="diff-change"><span class="f">运营商</span><span class="to">${P.esc(carriers)}</span></div>
          <div class="diff-change"><span class="f">地区</span><span class="to">${P.esc(regions)}</span></div>
          <div class="diff-change"><span class="f">变动</span><span class="to">${[...state.kinds].map(kindLabel).join('、')}</span></div>
        </div>
      </div>
      <div class="wizard-actions">
        <button class="btn-ghost" id="backBtn">上一步</button>
        <button class="btn-primary" id="nextBtn" ${hasKindSelection() ? '' : 'disabled'}>生成订阅二维码</button>
      </div>
      ${API_BASE ? '' : '<div class="setup-warning">订阅 API 尚未配置。部署 Cloudflare Worker 后，在 <code>public/config.js</code> 中设置 <code>apiBase</code> 即可启用扫码订阅。</div>'}
    </div>`;
  }

  function resultPanel() {
    const result = state.result;
    body.innerHTML = `<div class="wizard-section">
      <div class="qr-panel">
        <div class="qr-box">${result.qrUrl ? `<img src="${P.esc(result.qrUrl)}" alt="WxPusher 订阅二维码" />` : '<div class="qr-empty">二维码加载失败<br />请使用下方链接订阅</div>'}</div>
        <div class="qr-info">
          <h3>扫码完成订阅</h3>
          <p>使用微信扫描二维码，关注 WxPusher 服务号并确认订阅。完成后本页面会自动更新状态。</p>
          <p style="color:var(--text-3)">二维码有效期约 5 分钟，过期后请重新生成；扫码成功后订阅长期有效，可随时重新扫码调整范围。</p>
          <div class="qr-status" id="qrStatus"><span class="dot"></span><span>等待扫码绑定…</span></div>
          <div class="qr-link">
            <input id="subscribeLink" readonly value="${P.esc(result.link || result.qrUrl || '')}" />
            <button class="small-btn" id="copyLink">复制</button>
          </div>
          <div class="wizard-actions" style="justify-content:flex-start;margin-top:18px">
            ${result.link ? `<a class="btn-primary" href="${P.esc(result.link)}" target="_blank" rel="noopener">打开订阅链接</a>` : ''}
            <button class="btn-ghost" id="restartBtn">重新选择范围</button>
          </div>
        </div>
      </div>
    </div>`;
    updateProgress();
    if (result.bound) markBound();
    else startPolling(result.token);
  }

  function markBound() {
    const el = P.$('#qrStatus');
    if (el) {
      el.classList.add('bound');
      el.innerHTML = '<span class="dot"></span><span>订阅成功，已绑定 WxPusher 账号</span>';
    }
    state.step = 4;
    updateProgress();
    P.$$('.wizard-step', P.$('#wizardProgress'))[3]?.classList.add('done');
    state.result.bound = true;
  }

  function startPolling(token) {
    clearInterval(state.pollTimer);
    const expiresAt = Date.parse(state.result?.expiresAt || '');
    const deadline = Number.isFinite(expiresAt) ? expiresAt : Date.now() + 300000;
    let running = false;
    const showExpired = () => {
      clearInterval(state.pollTimer);
      const el = P.$('#qrStatus');
      if (el && !state.result?.bound) {
        el.innerHTML = '<span class="dot"></span><span>二维码已过期，请重新生成</span>';
      }
    };
    const poll = async () => {
      if (running) return;
      if (Date.now() > deadline) { showExpired(); return; }
      running = true;
      try {
        const res = await fetch(`${API_BASE}/api/subscriptions/${token}`);
        const data = await res.json();
        if (data.bound) {
          clearInterval(state.pollTimer);
          markBound();
          P.toast('订阅绑定成功');
        } else if (data.status === 'expired') {
          showExpired();
        }
      } catch { /* ignore transient errors */ }
      finally { running = false; }
    };
    poll();
    state.pollTimer = setInterval(poll, 10000);
  }

  function updateCounts() {
    const el = P.$('#countCarrier');
    if (el) el.textContent = state.carriers.size;
    const next = P.$('#nextBtn');
    if (next) {
      const ok = state.step === 1 ? hasCarrierSelection() : state.step === 2 ? hasRegionSelection() : hasKindSelection();
      next.disabled = !ok;
    }
  }

  function bindStep() {
    body.addEventListener('change', (event) => {
      const input = event.target;
      const group = input.dataset.group;
      if (!group) return;
      if (group === 'carrier') {
        if (input.checked) state.carriers.add(input.value); else state.carriers.delete(input.value);
      } else if (group === 'region') {
        if (input.checked) state.regions.add(input.value); else state.regions.delete(input.value);
      } else if (group === 'all-regions') {
        state.allRegions = input.checked;
        if (state.allRegions) state.regions.clear();
        P.$$('#regionGrid input').forEach((el) => { el.disabled = state.allRegions; if (state.allRegions) el.checked = false; });
        const national = body.querySelector('input[value="national"]');
        if (national) { national.disabled = state.allRegions; if (state.allRegions) national.checked = false; }
      } else if (group === 'kind') {
        if (input.checked) state.kinds.add(input.value); else state.kinds.delete(input.value);
      }
      updateCounts();
    }, false);

    body.addEventListener('click', (event) => {
      const btn = event.target.closest('button');
      if (!btn) return;
      if (btn.id === 'nextBtn') {
        if (state.step === 1) { loadRegionOptions(); state.step = 2; stepTwo(); }
        else if (state.step === 2) { state.step = 3; stepThree(); }
        else if (state.step === 3) submit();
        updateProgress();
      } else if (btn.id === 'backBtn') {
        state.step = Math.max(1, state.step - 1);
        if (state.step === 1) stepOne(); else if (state.step === 2) stepTwo();
        updateProgress();
      } else if (btn.id === 'selectProvinceAll') {
        state.allRegions = true;
        state.regions.clear();
        const allBox = body.querySelector('[data-group="all-regions"]');
        if (allBox) allBox.checked = true;
        P.$$('#regionGrid input').forEach((el) => { el.checked = false; el.disabled = true; });
        P.$$('.wizard-section .option-card input[value="national"]').forEach((el) => { el.checked = false; el.disabled = true; });
        updateCounts();
      } else if (btn.id === 'clearRegions') {
        state.allRegions = false;
        state.regions.clear();
        const allBox = body.querySelector('[data-group="all-regions"]');
        if (allBox) allBox.checked = false;
        P.$$('#regionGrid input').forEach((el) => { el.checked = false; el.disabled = false; });
        P.$$('.wizard-section .option-card input[value="national"]').forEach((el) => { el.checked = false; el.disabled = false; });
        updateCounts();
      } else if (btn.id === 'restartBtn') {
        clearInterval(state.pollTimer);
        state.step = 1; state.result = null;
        state.carriers.clear(); state.regions.clear(); state.kinds = new Set(['add', 'del']); state.allRegions = false;
        stepOne(); updateProgress();
      } else if (btn.id === 'copyLink') {
        const input = P.$('#subscribeLink');
        if (input?.value) P.copyText(input.value).then(() => P.toast('订阅链接已复制')).catch(() => P.toast('复制失败'));
      }
    });
  }

  async function submit() {
    if (state.submitting) return;
    if (!API_BASE) { P.toast('请先在 public/config.js 配置订阅 API 地址'); return; }
    state.submitting = true;
    const btn = P.$('#nextBtn');
    if (btn) { btn.disabled = true; btn.textContent = '正在生成…'; }
    const payload = {
      selections: {
        carriers: [...state.carriers],
        regions: state.allRegions ? ['*'] : [...state.regions],
        kinds: [...state.kinds],
      },
    };
    try {
      const res = await fetch(`${API_BASE}/api/subscriptions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
      state.result = data;
      state.step = 4;
      clearInterval(state.pollTimer);
      resultPanel();
    } catch (error) {
      P.toast(`生成失败：${error.message}`);
      if (btn) { btn.disabled = false; btn.textContent = '生成订阅二维码'; }
    } finally {
      state.submitting = false;
    }
  }

  async function init() {
    P.initNav('subscribe');
    try { manifest = await P.loadManifest(); } catch { manifest = { carriers: {} }; }
    stepOne();
    updateProgress();
    bindStep();
    if (!API_BASE) {
      P.$('#wizardBody').insertAdjacentHTML('afterbegin', '<div class="setup-warning">提示：当前站点尚未连接订阅 API。部署 Cloudflare Worker 并配置 public/config.js 后即可扫码订阅。</div>');
    }
  }

  init();
})();
