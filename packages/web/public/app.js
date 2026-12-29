(() => {
  'use strict';

  const KIND_META = {
    fact: { label: '事实', color: '#5eead4' },
    decision: { label: '决策', color: '#f0abfc' },
    preference: { label: '偏好', color: '#fbbf24' },
    constraint: { label: '约束', color: '#f87171' },
    pitfall: { label: '坑', color: '#fb923c' },
    procedure: { label: '流程', color: '#60a5fa' },
    handoff: { label: '交接', color: '#a78bfa' },
    episode: { label: '情景', color: '#94a3b8' },
    note: { label: '笔记', color: '#cbd5e1' },
  };

  const STATUS_META = {
    active: { label: '生效', color: '#5eead4' },
    pending_review: { label: '待审核', color: '#fbbf24' },
    superseded: { label: '已替代', color: '#c4b5fd' },
    archived: { label: '已归档', color: '#7d8ca8' },
  };

  const state = {
    store: null,
    view: 'nebula',
    overview: null,
    graph: null,
    records: [],
    proposals: [],
    journal: [],
    selectedId: null,
    selectedRelated: null,
    detail: null,
    filters: {
      kinds: new Set(Object.keys(KIND_META)),
      statuses: new Set(Object.keys(STATUS_META)),
      showTags: true,
      showSessions: true,
      showPrivate: false,
    },
    query: '',
    timeline: 100,
    list: { expanded: new Set(), query: '', kind: '', status: '', includePrivate: false },
  };

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function esc(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  function fmtDate(iso) {
    if (!iso) return '—';
    return String(iso).slice(0, 19).replace('T', ' ');
  }

  function prettyJson(value) {
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return String(value);
    }
  }

  async function api(url, options = {}) {
    const res = await fetch(url, {
      ...options,
      headers: { 'content-type': 'application/json', ...(options.headers || {}) },
    });
    let data = {};
    try {
      data = await res.json();
    } catch {
      data = {};
    }
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  let toastTimer = 0;
  function toast(message, type = 'info', ms = 4200) {
    const el = $('#toast');
    el.textContent = message;
    el.className = `toast${type === 'error' ? ' error' : type === 'success' ? ' success' : ''}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
  }

  function kindChip(kind) {
    const meta = KIND_META[kind] || { label: kind, color: '#94a3b8' };
    return `<span class="chip" style="color:${meta.color};background:${meta.color}18;border-color:${meta.color}40"><span class="kind-dot" style="background:${meta.color};color:${meta.color}"></span>${esc(meta.label)}</span>`;
  }

  function statusChip(status) {
    const meta = STATUS_META[status] || { label: status };
    return `<span class="chip status-${esc(status)}">${esc(meta.label)}</span>`;
  }

  // ---------------------------------------------------------------------------
  // Filters UI
  // ---------------------------------------------------------------------------
  function buildFilters() {
    const kindBox = $('#kind-filters');
    kindBox.innerHTML = Object.entries(KIND_META)
      .map(
        ([k, m]) =>
          `<label class="check"><input type="checkbox" data-kind="${k}" checked /><span class="kind-dot" style="background:${m.color};color:${m.color}"></span>${esc(m.label)}<span class="kind-count" data-kind-count="${k}">0</span></label>`,
      )
      .join('');
    kindBox.addEventListener('change', (e) => {
      const input = e.target.closest('input[data-kind]');
      if (!input) return;
      if (input.checked) state.filters.kinds.add(input.dataset.kind);
      else state.filters.kinds.delete(input.dataset.kind);
      syncNebulaView();
    });

    const statusBox = $('#status-filters');
    statusBox.innerHTML = Object.entries(STATUS_META)
      .map(
        ([k, m]) =>
          `<label class="check"><input type="checkbox" data-status="${k}" checked /><span class="kind-dot" style="background:${m.color};color:${m.color}"></span>${esc(m.label)}<span class="kind-count" data-status-count="${k}">0</span></label>`,
      )
      .join('');
    statusBox.addEventListener('change', (e) => {
      const input = e.target.closest('input[data-status]');
      if (!input) return;
      if (input.checked) state.filters.statuses.add(input.dataset.status);
      else state.filters.statuses.delete(input.dataset.status);
      syncNebulaView();
    });

    $('#toggle-tags').addEventListener('change', (e) => {
      state.filters.showTags = e.target.checked;
      syncNebulaView();
    });
    $('#toggle-sessions').addEventListener('change', (e) => {
      state.filters.showSessions = e.target.checked;
      syncNebulaView();
    });
    $('#toggle-private').addEventListener('change', (e) => {
      state.filters.showPrivate = e.target.checked;
      syncNebulaView();
    });

    const listKind = $('#list-kind');
    listKind.innerHTML =
      '<option value="">全部类型</option>' +
      Object.entries(KIND_META)
        .map(([k, m]) => `<option value="${k}">${esc(m.label)}</option>`)
        .join('');
    listKind.addEventListener('change', (e) => {
      state.list.kind = e.target.value;
      renderList();
    });
    $('#list-status').addEventListener('change', (e) => {
      state.list.status = e.target.value;
      renderList();
    });
    $('#list-search').addEventListener('input', (e) => {
      state.list.query = e.target.value.trim().toLowerCase();
      renderList();
    });
    $('#list-private').addEventListener('change', (e) => {
      state.list.includePrivate = e.target.checked;
      renderList();
    });
  }

  // ---------------------------------------------------------------------------
  // Nebula view (3D galaxy module in /nebula.js)
  // ---------------------------------------------------------------------------
  let nebula = null;

  function syncNebulaView() {
    if (!nebula) return;
    nebula.setView({
      filters: state.filters,
      query: state.query,
      timeline: state.timeline,
    });
  }

  function handleNebulaSelect(node) {
    if (!node) return;
    if (node.type === 'record') selectRecord(node.id);
    else selectHub(node.id);
  }

  function handleNebulaClear() {
    clearDetail(false);
  }

  function openNodeFromUi(id) {
    const raw = state.graph;
    const node = raw?.nodes?.find((n) => n.id === id);
    if (nebula) nebula.select(id);
    if (node && node.type !== 'record') selectHub(id);
    else selectRecord(id);
  }

  // ---------------------------------------------------------------------------
  // Detail panel
  // ---------------------------------------------------------------------------
  function clearDetail(syncNebula = false) {
    state.selectedId = null;
    state.detail = null;
    state.selectedRelated = null;
    const panel = $('#detail-panel');
    panel.classList.remove('open');
    panel.innerHTML = `
      <div class="detail-empty">
        <div class="empty-icon">✧</div>
        点击星云中的节点，查看记忆详情与演变历史。
        <div class="muted small">拖拽旋转 · 滚轮缩放 · 点击节点聚焦关联<br />节点大小 = 重要度 · 粉色连线 = supersede 演变链</div>
      </div>`;
    if (syncNebula && nebula) nebula.clearSelection();
  }

  function renderLoadingDetail() {
    const panel = $('#detail-panel');
    panel.classList.add('open');
    panel.scrollTop = 0;
    panel.innerHTML = `<div class="detail-empty">加载中…</div>`;
  }

  async function selectRecord(id) {
    state.selectedId = id;
    state.selectedRelated = null;
    renderLoadingDetail();
    try {
      const data = await api(`/api/records/${encodeURIComponent(id)}`);
      if (state.selectedId !== id) return;
      state.detail = data;
      renderDetail();
    } catch (err) {
      if (state.selectedId !== id) return;
      state.detail = null;
      const panel = $('#detail-panel');
      panel.classList.add('open');
      panel.innerHTML = `<div class="detail-empty">加载失败：${esc(err.message)}</div>`;
    }
  }

  function selectHub(id) {
    const raw = state.graph;
    if (!raw) return;
    const hub = raw.nodes.find((n) => n.id === id);
    if (!hub) return;
    state.selectedId = id;
    state.detail = null;
    const recMap = new Map(raw.nodes.filter((n) => n.type === 'record').map((n) => [n.id, n]));
    const relatedIds = new Set();
    for (const e of raw.edges) {
      if (e.type === 'tag' && (e.source === id || e.target === id)) relatedIds.add(e.source === id ? e.target : e.source);
      if (e.type === 'session' && (e.source === id || e.target === id)) relatedIds.add(e.source === id ? e.target : e.source);
    }
    const related = [...relatedIds].map((rid) => recMap.get(rid)).filter(Boolean);
    state.selectedRelated = { hub, related };
    renderRelatedDetail();
    const panel = $('#detail-panel');
    panel.classList.add('open');
    panel.scrollTop = 0;
  }

  function renderRelatedDetail() {
    const panel = $('#detail-panel');
    const rel = state.selectedRelated;
    if (!rel) return;
    const isTag = rel.hub.type === 'tag';
    const items = rel.related
      .map(
        (r) =>
          `<li class="history-item"><div class="history-title" data-goto-id="${esc(r.id)}">${kindChip(r.kind)} ${esc(r.label)}</div><div class="history-meta">${esc(r.id)} · ${esc((STATUS_META[r.status] || {}).label || r.status)}</div></li>`,
      )
      .join('');
    panel.innerHTML = `
      <div class="detail-header">${isTag ? '<span class="chip">标签星团</span>' : '<span class="chip">会话轨迹</span>'}</div>
      <h2 class="detail-title">${esc(rel.hub.label)}</h2>
      <div class="muted small">${rel.related.length} 条关联记忆</div>
      <div class="detail-section-title">关联记忆</div>
      <ul class="history-list">${items || '<li class="muted">暂无</li>'}</ul>`;
  }

  function renderDetail() {
    const data = state.detail;
    if (!data) return;
    const r = data.record;
    const store = data.store;
    const history = data.history || [];
    const findings = Object.entries(r.redaction?.findings || {})
      .map(([k, v]) => `${k}×${v}`)
      .join(', ');
    const actions = [];
    if (r.status === 'pending_review') {
      actions.push(`<button class="btn good small" data-action="approve" data-id="${esc(r.id)}">✓ 通过</button>`);
      actions.push(`<button class="btn danger small" data-action="reject" data-id="${esc(r.id)}">✕ 拒绝</button>`);
    }
    if (r.status !== 'archived') {
      actions.push(`<button class="btn small" data-action="${r.pinned ? 'unpin' : 'pin'}" data-id="${esc(r.id)}">${r.pinned ? '取消置顶' : '📌 置顶'}</button>`);
      actions.push(`<button class="btn small" data-action="archive" data-id="${esc(r.id)}">归档</button>`);
    }
    actions.push(`<button class="btn small" data-copy-id="${esc(r.id)}">复制 ID</button>`);

    const historyHtml = history
      .map(
        (h) => `
        <li class="history-item ${h.id === r.id ? 'current' : ''}">
          <div class="history-title" data-history-id="${esc(h.id)}">${esc(h.title)}</div>
          <div class="history-meta">${esc(h.id)} · [${esc(h.kind)}/${esc(h.status)}] · ${esc(fmtDate(h.created_at))}${h.valid_to ? ` → 失效于 ${esc(fmtDate(h.valid_to))}` : ''}</div>
        </li>`,
      )
      .join('');

    const panel = $('#detail-panel');
    panel.classList.add('open');
    panel.innerHTML = `
      <div class="detail-header">
        ${kindChip(r.kind)}
        ${statusChip(r.status)}
        ${r.pinned ? '<span class="chip">📌 置顶</span>' : ''}
        ${r.redaction?.redacted ? '<span class="chip" title="写入时已自动去敏">已去敏</span>' : ''}
        ${r.sensitivity === 'private' ? '<span class="chip">私密</span>' : ''}
      </div>
      <h2 class="detail-title">${esc(r.title)}</h2>
      <dl class="meta-grid">
        <dt>ID</dt><dd>${esc(r.id)}</dd>
        <dt>记忆库</dt><dd>${esc(store.name)} · ${esc(r.scope)}</dd>
        <dt>重要度</dt><dd>${'★'.repeat(r.importance)}${'☆'.repeat(5 - r.importance)} (${r.importance}/5)</dd>
        <dt>置信度</dt><dd>${esc(r.confidence)}</dd>
        <dt>创建</dt><dd>${esc(fmtDate(r.created_at))}</dd>
        <dt>更新</dt><dd>${esc(fmtDate(r.updated_at))}</dd>
        <dt>生效</dt><dd>${esc(fmtDate(r.valid_from))}${r.valid_to ? ` → ${esc(fmtDate(r.valid_to))}` : ''}</dd>
        <dt>来源</dt><dd>${esc(r.source?.type || 'human')}${r.source?.ref ? `:${esc(r.source.ref)}` : ''}</dd>
        <dt>敏感级</dt><dd>${esc(r.sensitivity)}</dd>
        ${r.expires_at ? `<dt>过期</dt><dd>${esc(fmtDate(r.expires_at))}</dd>` : ''}
        ${findings ? `<dt>去敏</dt><dd>${esc(findings)}</dd>` : ''}
      </dl>
      <div class="detail-section-title">记忆内容</div>
      <div class="detail-body">${esc(r.body)}</div>
      ${r.tags.length ? `<div class="tag-row">${r.tags.map((t) => `<span class="tag">#${esc(t)}</span>`).join('')}</div>` : ''}
      <div class="action-row">${actions.join('')}</div>
      <div class="detail-section-title">演变历史（supersede 链）</div>
      <ul class="history-list">${historyHtml || '<li class="muted">无关联历史</li>'}</ul>`;
  }

  async function recordAction(id, action) {
    try {
      await api(`/api/records/${encodeURIComponent(id)}/action`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      const labels = { approve: '已通过', reject: '已拒绝', archive: '已归档', pin: '已置顶', unpin: '已取消置顶' };
      toast(labels[action] || '操作完成', 'success', 2200);
      if (action === 'reject' && state.selectedId === id) {
        clearDetail(true);
        await refreshAll();
        return;
      }
      await refreshAll();
      if (state.selectedId === id) {
        await selectRecord(id);
      }
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  // ---------------------------------------------------------------------------
  // List view
  // ---------------------------------------------------------------------------
  function renderList() {
    const container = $('#list-items');
    const q = state.list.query;
    const terms = q ? q.split(/\s+/).filter(Boolean) : [];
    const includePrivate = state.list.includePrivate;
    const filtered = state.records.filter((r) => {
      if (!includePrivate && r.sensitivity === 'private') return false;
      if (state.list.kind && r.kind !== state.list.kind) return false;
      if (state.list.status && r.status !== state.list.status) return false;
      if (terms.length) {
        const hay = `${r.title}\n${r.body}\n${r.tags.join(' ')}`.toLowerCase();
        if (!terms.every((t) => hay.includes(t))) return false;
      }
      return true;
    });
    $('#list-count').textContent = `显示 ${filtered.length} / 共 ${state.records.length} 条`;
    if (!filtered.length) {
      container.innerHTML = `<div class="empty" style="position: static; padding: 60px 0">没有匹配的记忆。${state.overview?.counts?.records === 0 ? '用 CLI 或 MCP 写入第一条记忆吧。' : ''}</div>`;
      return;
    }
    container.innerHTML = filtered
      .map((r) => {
        const expanded = state.list.expanded.has(r.id);
        const actions = [];
        if (r.status === 'pending_review') {
          actions.push(`<button class="btn good small" data-rec-action="approve" data-id="${esc(r.id)}">✓ 通过</button>`);
          actions.push(`<button class="btn danger small" data-rec-action="reject" data-id="${esc(r.id)}">✕ 拒绝</button>`);
        }
        if (r.status !== 'archived') {
          actions.push(`<button class="btn small" data-rec-action="${r.pinned ? 'unpin' : 'pin'}" data-id="${esc(r.id)}">${r.pinned ? '取消置顶' : '置顶'}</button>`);
          actions.push(`<button class="btn small" data-rec-action="archive" data-id="${esc(r.id)}">归档</button>`);
        }
        return `<div class="list-card">
          <div class="list-card-head">
            ${kindChip(r.kind)}
            ${statusChip(r.status)}
            ${r.pinned ? '<span class="chip">📌</span>' : ''}
            ${r.redaction?.redacted ? '<span class="chip">已去敏</span>' : ''}
            <span class="list-card-title" data-toggle-id="${esc(r.id)}">${esc(r.title)}</span>
          </div>
          <div class="list-card-meta">
            <span>${esc(r.id)}</span><span>${esc(r.scope)}</span><span>${esc(r.store || '')}</span>
            <span>重要度 ${r.importance}</span><span>${esc(fmtDate(r.updated_at))}</span>
            ${r.tags.map((t) => `<span>#${esc(t)}</span>`).join('')}
          </div>
          ${expanded ? `<div class="list-card-body">${esc(r.body)}</div><div class="action-row">${actions.join('')}</div>` : ''}
        </div>`;
      })
      .join('');
  }

  // ---------------------------------------------------------------------------
  // Review + journal
  // ---------------------------------------------------------------------------
  function renderReview() {
    const propBox = $('#review-proposals');
    const recBox = $('#review-records');
    const pendingRecords = state.records.filter((r) => r.status === 'pending_review');

    propBox.innerHTML = `
      <div class="detail-section-title">整合提案（${state.proposals.length}）</div>
      ${
        state.proposals.length
          ? state.proposals
              .map((p) => {
                const payload = prettyJson(p.payload);
                return `<div class="review-card">
                  <div class="review-card-head">
                    <span class="chip status-pending_review">提案 · ${esc(p.type)}</span>
                    <span class="chip">${esc(p.origin || 'llm')}</span>
                    ${typeof p.confidence === 'number' ? `<span class="chip">置信度 ${esc(Number(p.confidence).toFixed(2))}</span>` : ''}
                    <span class="review-card-title">${esc(p.reason || '')}</span>
                  </div>
                  <div class="list-card-meta"><span>${esc(p.id)}</span><span>${esc(p.store || '')}</span><span>${esc(fmtDate(p.created_at))}</span></div>
                  <pre>${esc(payload)}</pre>
                  <div class="action-row">
                    <button class="btn good small" data-prop-action="approve" data-id="${esc(p.id)}">✓ 批准并应用</button>
                    <button class="btn danger small" data-prop-action="reject" data-id="${esc(p.id)}">✕ 拒绝</button>
                  </div>
                </div>`;
              })
              .join('')
          : '<div class="muted" style="padding: 8px 0 18px">没有待审核提案。</div>'
      }`;

    recBox.innerHTML = `
      <hr class="sep" />
      <div class="detail-section-title">待审核记忆（${pendingRecords.length}）</div>
      ${
        pendingRecords.length
          ? pendingRecords
              .map(
                (r) => `<div class="review-card">
                  <div class="review-card-head">
                    ${kindChip(r.kind)}
                    <span class="chip status-pending_review">待审核</span>
                    <span class="review-card-title">${esc(r.title)}</span>
                  </div>
                  <div class="list-card-meta"><span>${esc(r.id)}</span><span>${esc(r.scope)}</span><span>置信度 ${esc(r.confidence)}</span><span>${esc(fmtDate(r.created_at))}</span></div>
                  <pre>${esc(r.body)}</pre>
                  <div class="action-row">
                    <button class="btn good small" data-rec-action="approve" data-id="${esc(r.id)}">✓ 通过</button>
                    <button class="btn danger small" data-rec-action="reject" data-id="${esc(r.id)}">✕ 拒绝</button>
                  </div>
                </div>`,
              )
              .join('')
          : '<div class="muted" style="padding: 8px 0 18px">没有待审核记忆。</div>'
      }`;
  }

  function renderJournal() {
    const box = $('#journal-items');
    if (!state.journal.length) {
      box.innerHTML = '<div class="muted">暂无操作记录。</div>';
      return;
    }
    box.innerHTML = state.journal
      .map(
        (e) => `<div class="journal-row">
          <span class="journal-ts">${esc(fmtDate(e.ts))}</span>
          <span class="journal-op">${esc(e.op)}</span>
          <span class="journal-id" title="${esc(e.id || '')}">${esc(e.id || '—')}</span>
          <span class="journal-data">${esc(`${e.store || ''}${e.actor ? ` · ${e.actor}` : ''}${e.data ? ` · ${JSON.stringify(e.data)}` : ''}`)}</span>
        </div>`,
      )
      .join('');
  }

  // ---------------------------------------------------------------------------
  // Settings modal (LLM source)
  // ---------------------------------------------------------------------------
  let settingsEnvState = null;

  function selectedSettingsMode() {
    const input = document.querySelector('input[name="llmMode"]:checked');
    return input ? input.value : 'agent';
  }

  function syncSettingsEnvVisibility(mode) {
    const form = $('#settings-env-form');
    if (form) form.classList.toggle('hidden', mode !== 'env');
  }

  function applySettingsEnvForm(env, { reset = false } = {}) {
    if (!env) return;
    settingsEnvState = env;
    const baseUrl = $('#settings-env-base-url');
    const model = $('#settings-env-model');
    const apiKey = $('#settings-env-api-key');
    if (reset) {
      if (baseUrl) baseUrl.value = env.baseUrl || '';
      if (model) model.value = env.model || '';
      if (apiKey) apiKey.value = '';
    }
    if (apiKey) {
      apiKey.placeholder = env.apiKeyStored
        ? '已保存在系统钥匙串，留空保持不变'
        : env.apiKeyFromEnv
          ? '当前来自环境变量，填写可保存到钥匙串'
          : '请输入 API Key';
    }
    const hint = $('#settings-env-key-hint');
    if (hint) {
      const platformNote = env.keychainAvailable === false ? '当前平台不支持 macOS 系统钥匙串，请改用环境变量。' : '';
      hint.textContent =
        platformNote ||
        (env.apiKeyStored
          ? 'API Key 已保存在 macOS 系统钥匙串；留空保持不变，填写新值会覆盖。'
          : env.apiKeyFromEnv
            ? '当前使用环境变量 DAO_NEBULA_LLM_API_KEY；在表单填写并确认后会保存到系统钥匙串。'
            : '尚未配置 API Key；确认后保存到 macOS 系统钥匙串。');
    }
  }

  function renderSettingsPreview(llm, previewing) {
    const box = $('#settings-preview');
    if (!llm) {
      box.innerHTML = `<div class="muted small">正在读取配置状态…</div>`;
      return;
    }
    const modeLabel = llm.mode === 'env' ? '环境变量' : '自动读取当前 Agent 模型';
    const sourceLabel = llm.source === 'agent' ? '当前 Agent（OpenCode）' : llm.source === 'env' ? '环境变量' : '无';
    const rows = [
      ['模式', modeLabel],
      ['来源', sourceLabel],
      ...(llm.providerName || llm.providerID
        ? [['Provider', llm.providerName ? `${llm.providerName} (${llm.providerID})` : llm.providerID]]
        : []),
      ...(llm.model ? [['模型', llm.model]] : []),
      ...(llm.baseUrl ? [['Base URL', llm.baseUrl]] : []),
    ];
    const statusTone = llm.configured ? 'ok' : 'warn';
    const statusText = llm.configured ? '✓ 已配置，整合时将使用 LLM 生成提案' : '⚠ 未就绪，整合时回退到结构化/启发式规则';
    box.innerHTML = `
      <div class="settings-preview-head">
        <span class="status-dot ${statusTone}"></span>
        <span>${esc(statusText)}</span>
        ${previewing ? '<span class="muted small" style="font-weight:400">（预览，尚未保存）</span>' : ''}
      </div>
      <dl class="settings-preview-grid">
        ${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}
      </dl>
      ${llm.reason ? `<div class="settings-preview-reason">${esc(llm.reason)}</div>` : ''}
      <div class="muted small" style="margin-top:8px">${
        llm.mode === 'env'
          ? '在下方表单填写 Base URL、API Key 与模型；点击「保存并生效」后才写入配置并生效。'
          : 'API Key 仅在调用时从当前 Agent 临时读取，不会显示在此页面，也不会保存到配置文件。'
      }</div>`;
  }

  function syncSettingsSelection(mode) {
    $$('#settings-options .settings-option[data-mode]').forEach((el) => {
      const active = el.dataset.mode === mode;
      el.classList.toggle('selected', active);
      const radio = el.querySelector('input[type="radio"]');
      if (radio) radio.checked = active;
    });
  }

  function syncAutoApplyToggle(enabled) {
    const cb = $('#settings-auto-apply');
    const row = $('#settings-auto-apply-row');
    if (cb) cb.checked = Boolean(enabled);
    if (row) row.classList.toggle('selected', Boolean(enabled));
  }

  async function previewSettings(mode) {
    syncSettingsSelection(mode);
    syncSettingsEnvVisibility(mode);
    renderSettingsPreview(null, true);
    try {
      const data = await api(`/api/settings?llmMode=${encodeURIComponent(mode)}`);
      if (selectedSettingsMode() === mode) {
        renderSettingsPreview(data.llm, Boolean(data.previewing));
        applySettingsEnvForm(data.llmEnv, { reset: false });
      }
    } catch (err) {
      $('#settings-preview').innerHTML = `<div class="settings-preview-reason">读取失败：${esc(err.message)}</div>`;
    }
  }

  async function openSettings() {
    $('#settings-modal').classList.remove('hidden');
    $('#settings-preview').innerHTML = `<div class="muted small">正在读取配置状态…</div>`;
    try {
      const data = await api('/api/settings');
      const mode = data.config?.llmMode || 'agent';
      syncSettingsSelection(mode);
      syncSettingsEnvVisibility(mode);
      syncAutoApplyToggle(data.config?.autoApply !== false);
      applySettingsEnvForm(data.llmEnv, { reset: true });
      renderSettingsPreview(data.llm, false);
    } catch (err) {
      $('#settings-preview').innerHTML = `<div class="settings-preview-reason">读取失败：${esc(err.message)}</div>`;
    }
  }

  function closeSettings() {
    $('#settings-modal').classList.add('hidden');
  }

  async function saveSettings() {
    const mode = selectedSettingsMode();
    const autoApply = Boolean($('#settings-auto-apply')?.checked);
    const payload = { llmMode: mode, autoApply };
    if (mode === 'env') {
      const baseUrlInput = $('#settings-env-base-url');
      const apiKeyInput = $('#settings-env-api-key');
      const modelInput = $('#settings-env-model');
      const baseUrl = (baseUrlInput?.value || '').trim();
      const apiKey = (apiKeyInput?.value || '').trim();
      const model = (modelInput?.value || '').trim();
      if (!baseUrl) {
        toast('请填写 Base URL', 'error');
        baseUrlInput?.focus();
        return;
      }
      try {
        const parsed = new URL(baseUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('protocol');
        if (parsed.username || parsed.password) throw new Error('credentials');
      } catch (err) {
        toast(
          err instanceof Error && err.message === 'credentials'
            ? 'Base URL 不应包含用户名或密码，请将 API Key 单独填写'
            : 'Base URL 需为 http:// 或 https:// 开头的有效地址',
          'error',
        );
        baseUrlInput?.focus();
        return;
      }
      if (!model) {
        toast('请填写模型名称', 'error');
        modelInput?.focus();
        return;
      }
      if (!apiKey && !settingsEnvState?.apiKeyStored && !settingsEnvState?.apiKeyFromEnv) {
        toast('请填写 API Key', 'error');
        apiKeyInput?.focus();
        return;
      }
      payload.llmEnv = { baseUrl, model, ...(apiKey ? { apiKey } : {}) };
    }
    const btn = $('#settings-save');
    if (btn.disabled) return;
    btn.disabled = true;
    try {
      const data = await api('/api/settings', { method: 'POST', body: JSON.stringify(payload) });
      settingsEnvState = data.llmEnv || settingsEnvState;
      renderSettingsPreview(data.llm, false);
      toast(
        `设置已保存并生效：LLM ${mode === 'agent' ? '自动读取当前 Agent 模型' : '手动环境变量'}${
          data.llm?.configured ? `（${data.llm.model || data.llm.providerName || '已配置'}）` : `（当前未就绪：${data.llm?.reason || '未配置'}）`
        } · 自动处理安全提案：${autoApply ? '开启' : '关闭'}`,
        data.llm?.configured ? 'success' : 'info',
        5200,
      );
      closeSettings();
      await refreshAll();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  }

  // ---------------------------------------------------------------------------
  // Refresh + events
  // ---------------------------------------------------------------------------
  function renderStoreSelect(overview) {
    const select = $('#scope-select');
    const catalog = Array.isArray(overview.catalog) ? overview.catalog : [];
    const totalRecords = catalog.filter((e) => e.exists).reduce((n, e) => n + Number(e.records || 0), 0);
    const options = [
      { value: 'all', label: `全部记忆库（${totalRecords} 条）`, title: '当前项目 + 所有已登记项目 + 全局库' },
    ];
    for (const entry of catalog) {
      const prefix =
        entry.kind === 'global'
          ? '全局库'
          : entry.current
            ? `当前项目 · ${entry.name}`
            : `项目 · ${entry.name}`;
      const count = entry.exists ? `${entry.records} 条` : '无记忆';
      const pathPart = entry.path ? ` — ${entry.path}` : '';
      options.push({
        value: entry.key,
        label: `${prefix}（${count}）${pathPart}`,
        title: `${entry.dir}${entry.kind === 'global' ? ' · 全局库' : ' · 项目库'}`,
      });
    }
    select.innerHTML = '';
    for (const opt of options) {
      const el = document.createElement('option');
      el.value = opt.value;
      el.textContent = opt.label;
      el.title = opt.title;
      select.appendChild(el);
    }
    const keys = new Set(options.map((o) => o.value));
    if (!state.store || !keys.has(state.store)) {
      state.store = overview.defaultStore && keys.has(overview.defaultStore) ? overview.defaultStore : 'all';
    }
    select.value = state.store;
  }

  async function refreshAll() {
    const overview = await api('/api/overview');
    state.overview = overview;
    renderStoreSelect(overview);
    const storeQuery = encodeURIComponent(state.store);
    const [graph, records, proposals, journal] = await Promise.all([
      api(`/api/graph?store=${storeQuery}`),
      api(`/api/records?store=${storeQuery}&includePrivate=1`),
      api(`/api/proposals?store=${storeQuery}`),
      api(`/api/journal?store=${storeQuery}&limit=80`),
    ]);
    state.graph = graph;
    state.records = records.items || [];
    state.proposals = proposals.items || [];
    state.journal = journal.items || [];
    const pendingTotal = state.proposals.length + state.records.filter((r) => r.status === 'pending_review').length;
    const badge = $('#pending-badge');
    if (pendingTotal > 0) {
      badge.textContent = String(pendingTotal);
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
    if (nebula) nebula.setData(state.graph);
    if (state.view === 'list') renderList();
    if (state.view === 'review') renderReview();
    if (state.view === 'journal') renderJournal();
    if (state.selectedId && state.detail) {
      // refresh detail quietly if the record still exists
      const exists = state.records.some((r) => r.id === state.selectedId);
      if (!exists) clearDetail();
    }
  }

  function switchView(view) {
    state.view = view;
    $$('.tab').forEach((tab) => tab.classList.toggle('active', tab.dataset.view === view));
    $$('.view').forEach((el) => el.classList.toggle('active', el.id === `view-${view}`));
    if (view === 'list') renderList();
    else if (view === 'review') renderReview();
    else if (view === 'journal') renderJournal();
    if (nebula) {
      if (view === 'nebula') {
        nebula.setActive(true);
        requestAnimationFrame(() => nebula.resize());
      } else {
        nebula.setActive(false);
      }
    }
  }

  async function runConsolidate() {
    const btn = $('#btn-consolidate');
    if (btn.disabled) return;
    btn.disabled = true;
    const original = btn.textContent;
    btn.textContent = '整合中…';
    try {
      const report = await api(`/api/consolidate?store=${encodeURIComponent(state.store)}`, { method: 'POST' });
      const lines = (report.stores || []).map((s) =>
        s.ran
          ? `${s.name}: 新提案 ${s.proposed.length} · 自动应用 ${(s.autoApplied || []).length} · 自动清理 ${(s.autoRejected || []).length} · 待审核 ${s.pendingProposals ?? 0} · 收件箱 ${s.inboxProcessed} · 过期 ${s.expired.length}`
          : `${s.name}: 跳过（${s.skippedReason || '未运行'}）`,
      );
      const head = `✦ 整合${report.ran ? '完成' : '未运行'}${
        report.llmUsed
          ? `（LLM 已启用 · ${report.llmSource === 'agent' ? '自动读取当前 Agent 模型' : '环境变量'}${report.llmModel ? ` · ${report.llmModel}` : ''}）`
          : `（未启用 LLM${report.llmReason ? `：${report.llmReason}` : ''}，仅结构化/启发式）`
      }`;
      const errs = report.errors?.length ? `\n⚠ ${report.errors.join('\n')}` : '';
      toast(`${head}\n${lines.join('\n') || '没有可处理的记忆库'}${errs}`, report.errors?.length ? 'error' : 'success', 7500);
      await refreshAll();
      if ((report.stores || []).some((s) => s.ran && s.pendingProposals > 0)) switchView('review');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = original;
    }
  }

  function setupEvents() {
    $('#tabs').addEventListener('click', (e) => {
      const tab = e.target.closest('.tab');
      if (tab) switchView(tab.dataset.view);
    });
    $('#scope-select').addEventListener('change', async (e) => {
      state.store = e.target.value;
      clearDetail(true);
      try {
        await refreshAll();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
    $('#btn-consolidate').addEventListener('click', runConsolidate);
    $('#btn-settings').addEventListener('click', openSettings);
    $('#settings-close').addEventListener('click', closeSettings);
    $('#settings-cancel').addEventListener('click', closeSettings);
    $('#settings-save').addEventListener('click', saveSettings);
    $('#settings-modal').addEventListener('click', (e) => {
      if (e.target === $('#settings-modal')) closeSettings();
    });
    $('#settings-options').addEventListener('change', (e) => {
      const radio = e.target.closest('input[name="llmMode"]');
      if (radio) void previewSettings(radio.value);
    });
    $('#settings-env-form').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void saveSettings();
      }
    });
    $('#settings-auto-apply').addEventListener('change', (e) => {
      syncAutoApplyToggle(e.target.checked);
    });
    $$('#settings-options .settings-option').forEach((el) => {
      el.addEventListener('click', () => {
        const mode = el.dataset.mode;
        if (mode && selectedSettingsMode() !== mode) void previewSettings(mode);
      });
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$('#settings-modal').classList.contains('hidden')) {
        e.preventDefault();
        e.stopPropagation();
        closeSettings();
      }
    });

    $('#nebula-search').addEventListener('input', (e) => {
      state.query = e.target.value.trim();
      syncNebulaView();
    });
    $('#timeline').addEventListener('input', (e) => {
      state.timeline = Number(e.target.value);
      syncNebulaView();
    });

    // Detail panel actions
    $('#detail-panel').addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-action]');
      if (btn) {
        await recordAction(btn.dataset.id, btn.dataset.action);
        return;
      }
      const copy = e.target.closest('button[data-copy-id]');
      if (copy) {
        try {
          await navigator.clipboard.writeText(copy.dataset.copyId);
          toast('已复制 ID', 'success', 1500);
        } catch {
          toast('复制失败', 'error');
        }
        return;
      }
      const hist = e.target.closest('[data-history-id]');
      if (hist) {
        openNodeFromUi(hist.dataset.historyId);
        return;
      }
      const goto = e.target.closest('[data-goto-id]');
      if (goto) {
        openNodeFromUi(goto.dataset.gotoId);
      }
    });

    // List view actions
    $('#list-items').addEventListener('click', async (e) => {
      const toggle = e.target.closest('[data-toggle-id]');
      if (toggle) {
        const id = toggle.dataset.toggleId;
        if (state.list.expanded.has(id)) state.list.expanded.delete(id);
        else state.list.expanded.add(id);
        renderList();
        return;
      }
      const act = e.target.closest('button[data-rec-action]');
      if (act) await recordAction(act.dataset.id, act.dataset.recAction);
    });

    // Review view actions
    $('#view-review').addEventListener('click', async (e) => {
      const recAct = e.target.closest('button[data-rec-action]');
      if (recAct) {
        await recordAction(recAct.dataset.id, recAct.dataset.recAction);
        return;
      }
      const propAct = e.target.closest('button[data-prop-action]');
      if (!propAct) return;
      const id = propAct.dataset.id;
      const action = propAct.dataset.propAction;
      try {
        await api(`/api/proposals/${encodeURIComponent(id)}/action`, {
          method: 'POST',
          body: JSON.stringify({ action }),
        });
        toast(action === 'approve' ? '提案已应用' : '提案已拒绝', 'success', 2200);
        await refreshAll();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

  }

  async function main() {
    buildFilters();
    nebula = window.createNebulaGalaxy({
      canvas: $('#nebula-canvas'),
      panelHost: $('#detail-panel'),
      tooltip: $('#nebula-tooltip'),
      loading: $('#nebula-loading'),
      banner: $('#focus-banner'),
      focusText: $('#focus-text'),
      focusClear: $('#focus-clear'),
      speed: $('#speed'),
      btnSpin: $('#btn-spin'),
      empty: $('#nebula-empty'),
      emptyText: $('#nebula-empty-text'),
      legendFoot: $('#legend-foot'),
      onSelect: handleNebulaSelect,
      onClear: handleNebulaClear,
    });
    syncNebulaView();
    setupEvents();
    clearDetail();
    try {
      await refreshAll();
      renderList();
      renderReview();
      renderJournal();
    } catch (err) {
      if (nebula) nebula.showError(err.message);
      toast(`加载失败：${err.message}`, 'error', 8000);
    }
  }

  main();
})();
