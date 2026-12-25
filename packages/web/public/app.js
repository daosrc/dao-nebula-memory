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
    sim: {
      nodes: [],
      nodeMap: new Map(),
      links: [],
      alpha: 0,
      width: 0,
      height: 0,
      dpr: 1,
      transform: { tx: 0, ty: 0, k: 1 },
      positions: new Map(),
      draggingId: null,
      panning: null,
      hoverId: null,
      pointerDown: null,
      raf: 0,
      stars: [],
    },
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
      rebuildGraphModel();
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
      rebuildGraphModel();
    });

    $('#toggle-tags').addEventListener('change', (e) => {
      state.filters.showTags = e.target.checked;
      rebuildGraphModel();
    });
    $('#toggle-sessions').addEventListener('change', (e) => {
      state.filters.showSessions = e.target.checked;
      rebuildGraphModel();
    });
    $('#toggle-private').addEventListener('change', (e) => {
      state.filters.showPrivate = e.target.checked;
      rebuildGraphModel();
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
  // Nebula simulation + rendering
  // ---------------------------------------------------------------------------
  function hashStr(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function initPositions(id) {
    const h = hashStr(id);
    const angle = ((h % 3600) / 3600) * Math.PI * 2;
    const dist = 60 + ((h >>> 8) % 1000) / 1000 * Math.min(420, Math.max(120, Math.min(state.sim.width, state.sim.height) * 0.36));
    return { x: Math.cos(angle) * dist, y: Math.sin(angle) * dist * 0.8 };
  }

  function rebuildGraphModel() {
    const sim = state.sim;
    const raw = state.graph;
    if (!raw) return;

    // Timeline range
    const recordNodes = raw.nodes.filter((n) => n.type === 'record');
    let minTime = null;
    for (const n of recordNodes) {
      const t = new Date(n.created_at).getTime();
      if (!Number.isNaN(t) && (minTime === null || t < minTime)) minTime = t;
    }
    const now = Date.now();
    let asOf = null;
    if (state.timeline < 100 && minTime !== null && now > minTime) {
      asOf = minTime + ((now - minTime) * state.timeline) / 100;
    }

    // Kind/status counts
    const kindCounts = {};
    const statusCounts = {};
    for (const n of recordNodes) {
      if (n.sensitivity === 'private' && !state.filters.showPrivate) continue;
      kindCounts[n.kind] = (kindCounts[n.kind] || 0) + 1;
      statusCounts[n.status] = (statusCounts[n.status] || 0) + 1;
    }
    $$('[data-kind-count]').forEach((el) => (el.textContent = String(kindCounts[el.dataset.kindCount] || 0)));
    $$('[data-status-count]').forEach((el) => (el.textContent = String(statusCounts[el.dataset.statusCount] || 0)));

    // Visibility
    const visibleRecords = new Map();
    for (const n of recordNodes) {
      if (n.sensitivity === 'private' && !state.filters.showPrivate) continue;
      if (!state.filters.kinds.has(n.kind)) continue;
      if (!state.filters.statuses.has(n.status)) continue;
      if (asOf !== null) {
        const created = new Date(n.created_at).getTime();
        const vf = new Date(n.valid_from).getTime();
        const vt = n.valid_to ? new Date(n.valid_to).getTime() : null;
        if (created > asOf || vf > asOf) continue;
        if (vt !== null && vt <= asOf) continue;
        if (n.status === 'pending_review' || n.status === 'archived') continue;
      }
      visibleRecords.set(n.id, n);
    }

    // Query matching
    const terms = state.query.toLowerCase().split(/\s+/).filter(Boolean);
    const matchedIds = new Set();
    if (terms.length) {
      for (const n of visibleRecords.values()) {
        const meta = KIND_META[n.kind] || { label: n.kind };
        const hay = `${n.label} ${n.tags.join(' ')} ${n.kind} ${meta.label} ${n.status}`.toLowerCase();
        if (terms.every((t) => hay.includes(t))) matchedIds.add(n.id);
      }
    }
    const dimOthers = terms.length > 0;

    // Build links and constrain tag/session hubs to those connected to visible records
    const usedHubs = new Set();
    const rawLinks = [];
    for (const e of raw.edges) {
      if (!visibleRecords.has(e.source) && !visibleRecords.has(e.target)) continue;
      if (e.type === 'tag' && !state.filters.showTags) continue;
      if (e.type === 'session' && !state.filters.showSessions) continue;
      const hubId = e.source.startsWith('tag:') || e.source.startsWith('session:') ? e.source : e.target;
      const recId = hubId === e.source ? e.target : e.source;
      if (!visibleRecords.has(recId)) continue;
      const hub = raw.nodes.find((n) => n.id === hubId);
      if (!hub) continue;
      usedHubs.add(hubId);
      rawLinks.push({ id: e.id, source: recId, target: hubId, type: e.type });
    }

    const nodes = [];
    const nodeMap = new Map();
    const ensurePos = (id) => {
      let p = sim.positions.get(id);
      if (!p) {
        p = initPositions(id);
        sim.positions.set(id, p);
      }
      return p;
    };

    const addRecordNode = (rawNode) => {
      const pos = ensurePos(rawNode.id);
      const meta = KIND_META[rawNode.kind] || { color: '#cbd5e1', label: rawNode.kind };
      const node = {
        ...rawNode,
        x: pos.x,
        y: pos.y,
        vx: 0,
        vy: 0,
        radius: 6.5 + rawNode.importance * 1.8 + (rawNode.pinned ? 2 : 0),
        color: meta.color,
        dim: dimOthers && !matchedIds.has(rawNode.id),
        matched: matchedIds.has(rawNode.id),
      };
      nodes.push(node);
      nodeMap.set(node.id, node);
    };

    for (const n of visibleRecords.values()) addRecordNode(n);

    // Hub sizes depend on connected count
    const hubDegree = new Map();
    for (const l of rawLinks) {
      if (l.source.startsWith('tag:') || l.source.startsWith('session:')) hubDegree.set(l.source, (hubDegree.get(l.source) || 0) + 1);
      else if (l.target.startsWith('tag:') || l.target.startsWith('session:')) hubDegree.set(l.target, (hubDegree.get(l.target) || 0) + 1);
    }
    for (const hubId of usedHubs) {
      const rawHub = raw.nodes.find((n) => n.id === hubId);
      if (!rawHub) continue;
      const pos = ensurePos(hubId);
      const deg = hubDegree.get(hubId) || 1;
      const isTag = rawHub.type === 'tag';
      const matched = terms.length > 0 && String(rawHub.label).toLowerCase().includes(terms[0]);
      const node = {
        ...rawHub,
        x: pos.x,
        y: pos.y,
        vx: 0,
        vy: 0,
        radius: isTag ? 4 + Math.min(5, deg * 0.5) : 4.5,
        color: isTag ? '#64748b' : '#38bdf8',
        dim: dimOthers && !matched,
        matched,
      };
      nodes.push(node);
      nodeMap.set(node.id, node);
    }

    const links = rawLinks
      .map((l) => {
        const source = nodeMap.get(l.source);
        const target = nodeMap.get(l.target);
        if (!source || !target) return null;
        return { ...l, sourceNode: source, targetNode: target };
      })
      .filter(Boolean);

    sim.nodes = nodes;
    sim.nodeMap = nodeMap;
    sim.links = links;
    sim.alpha = Math.max(sim.alpha, 0.85);

    // Stats + timeline labels
    const edgeCount = links.length;
    $('#stat-label').textContent = dimOthers
      ? `匹配 ${matchedIds.size} / ${visibleRecords.size} 条 · ${edgeCount} 条连线`
      : `${visibleRecords.size} 条记忆 · ${edgeCount} 条连线`;
    const label = $('#timeline-label');
    if (asOf === null) label.textContent = '现在';
    else {
      const d = new Date(asOf);
      const pad = (x) => String(x).padStart(2, '0');
      label.textContent = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }
    const empty = $('#nebula-empty');
    if (raw.nodes.filter((n) => n.type === 'record').length === 0) {
      empty.classList.remove('hidden');
      $('#nebula-empty-text').textContent = '还没有记忆。用 CLI 或 MCP 写入第一条记忆吧。';
    } else if (visibleRecords.size === 0) {
      empty.classList.remove('hidden');
      $('#nebula-empty-text').textContent = asOf !== null ? '这个时间点还没有记忆。' : '当前筛选或搜索下没有可见的记忆节点。';
    } else {
      empty.classList.add('hidden');
    }
  }

  function tickSim() {
    const sim = state.sim;
    if (sim.alpha <= 0.004) return;
    const alpha = sim.alpha;
    const nodes = sim.nodes;
    const n = nodes.length;
    // Repulsion
    for (let i = 0; i < n; i++) {
      const a = nodes[i];
      for (let j = i + 1; j < n; j++) {
        const b = nodes[j];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 1) {
          dx = (Math.random() - 0.5) * 0.5;
          dy = (Math.random() - 0.5) * 0.5;
          d2 = 1;
        }
        if (d2 > 160000) continue;
        const aStrength = a.type === 'record' ? 1 : 0.45;
        const bStrength = b.type === 'record' ? 1 : 0.45;
        const d = Math.sqrt(d2);
        const force = (2600 * aStrength * bStrength * alpha) / d2;
        const fx = (dx / d) * force;
        const fy = (dy / d) * force;
        a.vx -= fx;
        a.vy -= fy;
        b.vx += fx;
        b.vy += fy;
      }
    }
    // Link springs
    for (const l of sim.links) {
      const a = l.sourceNode;
      const b = l.targetNode;
      let desired = 78;
      if (l.type === 'supersedes') desired = 118;
      else if (l.type === 'session') desired = 86;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      const stretch = dist - desired;
      const force = stretch * 0.012 * alpha;
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      a.vx += fx;
      a.vy += fy;
      b.vx -= fx;
      b.vy -= fy;
    }
    // Gravity + integrate
    for (const node of nodes) {
      node.vx -= node.x * 0.0022 * alpha;
      node.vy -= node.y * 0.0022 * alpha;
      if (sim.draggingId === node.id) {
        node.vx = 0;
        node.vy = 0;
        continue;
      }
      node.vx *= 0.86;
      node.vy *= 0.86;
      const speed = Math.sqrt(node.vx * node.vx + node.vy * node.vy);
      if (speed > 14) {
        node.vx = (node.vx / speed) * 14;
        node.vy = (node.vy / speed) * 14;
      }
      node.x += node.vx;
      node.y += node.vy;
    }
    sim.alpha *= 0.984;
    if (sim.alpha < 0.004) {
      sim.alpha = 0;
      for (const node of nodes) {
        node.vx = 0;
        node.vy = 0;
      }
    }
    for (const node of nodes) sim.positions.set(node.id, { x: node.x, y: node.y });
  }

  function toScreen(node) {
    const sim = state.sim;
    const cx = sim.width / 2 + sim.transform.tx;
    const cy = sim.height / 2 + sim.transform.ty;
    return { x: cx + node.x * sim.transform.k, y: cy + node.y * sim.transform.k };
  }

  function renderNebula() {
    const sim = state.sim;
    const canvas = $('#nebula-canvas');
    if (!canvas || sim.width === 0 || sim.height === 0) return;
    const ctx = canvas.getContext('2d');
    const dpr = sim.dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, sim.width, sim.height);

    // Starfield
    if (!sim.stars.length) {
      let seed = 1337;
      const rand = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
      };
      for (let i = 0; i < 150; i++) sim.stars.push({ x: rand(), y: rand(), r: rand() * 1.3 + 0.2, a: rand() * 0.5 + 0.12, phase: rand() * 6.28 });
    }
    const t = performance.now() / 1000;
    for (const s of sim.stars) {
      ctx.globalAlpha = s.a * (0.75 + 0.25 * Math.sin(t + s.phase));
      ctx.fillStyle = '#9fb6dd';
      ctx.beginPath();
      ctx.arc(s.x * sim.width, s.y * sim.height, s.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    ctx.save();
    ctx.translate(sim.width / 2 + sim.transform.tx, sim.height / 2 + sim.transform.ty);
    ctx.scale(sim.transform.k, sim.transform.k);

    // Edges
    for (const l of sim.links) {
      const a = l.sourceNode;
      const b = l.targetNode;
      const dim = (a.dim || b.dim) && !(a.matched || b.matched);
      ctx.save();
      ctx.globalAlpha = dim ? 0.06 : 1;
      if (l.type === 'supersedes') {
        ctx.strokeStyle = 'rgba(244,114,182,0.72)';
        ctx.lineWidth = 1.6;
        ctx.shadowColor = 'rgba(244,114,182,0.55)';
        ctx.shadowBlur = 7;
      } else if (l.type === 'session') {
        ctx.strokeStyle = 'rgba(56,189,248,0.28)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
      } else {
        ctx.strokeStyle = 'rgba(148,163,184,0.2)';
        ctx.lineWidth = 0.8;
      }
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.restore();
    }

    const pulse = 0.5 + 0.5 * Math.sin(t * 3.2);
    const k = sim.transform.k;
    for (const node of sim.nodes) {
      const selected = node.id === state.selectedId;
      const hovered = node.id === sim.hoverId;
      let alpha = 1;
      if (node.type === 'record') {
        if (node.status === 'superseded') alpha *= 0.55;
        else if (node.status === 'archived') alpha *= 0.32;
      } else {
        alpha *= 0.8;
      }
      if (node.dim) alpha *= 0.18;
      const r = node.radius;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.shadowColor = node.color;
      ctx.shadowBlur = selected ? 26 : hovered || node.matched ? 18 : node.pinned ? 14 : node.type === 'record' ? 6 : 0;
      ctx.fillStyle = node.color;
      ctx.beginPath();
      if (node.type === 'tag') {
        ctx.moveTo(node.x, node.y - r);
        ctx.lineTo(node.x + r, node.y);
        ctx.lineTo(node.x, node.y + r);
        ctx.lineTo(node.x - r, node.y);
        ctx.closePath();
      } else if (node.type === 'session') {
        ctx.arc(node.x, node.y, r, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(56,189,248,0.85)';
      } else {
        ctx.arc(node.x, node.y, r, 0, Math.PI * 2);
      }
      ctx.fill();
      ctx.restore();

      if (node.type === 'record' && node.status === 'pending_review') {
        ctx.save();
        ctx.globalAlpha = (0.55 + 0.45 * pulse) * (node.dim ? 0.2 : 1);
        ctx.strokeStyle = '#fbbf24';
        ctx.lineWidth = 1.4;
        ctx.setLineDash([3, 3]);
        ctx.lineDashOffset = -t * 6;
        ctx.beginPath();
        ctx.arc(node.x, node.y, r + 4 + pulse * 2.5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
      if (node.type === 'record' && node.pinned) {
        ctx.save();
        ctx.globalAlpha = node.dim ? 0.2 : 0.95;
        ctx.strokeStyle = '#fde68a';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(node.x, node.y, r + 2.4, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
      if (selected) {
        ctx.save();
        ctx.strokeStyle = '#f8fafc';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(node.x, node.y, r + 4, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
      // Center dot for record nodes
      if (node.type === 'record') {
        ctx.save();
        ctx.globalAlpha = alpha * 0.55;
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(node.x, node.y, Math.max(1, r * 0.22), 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
    ctx.restore();

    // Labels (screen space)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.textBaseline = 'middle';
    for (const node of sim.nodes) {
      const selected = node.id === state.selectedId;
      const hovered = node.id === sim.hoverId;
      const show = selected || hovered || node.matched || (node.type === 'record' && (k >= 0.72 || node.pinned || node.type === 'record' && node.importance >= 4) && k >= 0.6) || (node.type !== 'record' && k >= 0.95);
      if (!show) continue;
      let alpha = 1;
      if (node.dim && !hovered && !selected) alpha = 0.16;
      else if (node.type !== 'record') alpha = 0.62;
      else if (node.status === 'superseded') alpha = 0.75;
      else if (node.status === 'archived') alpha = 0.45;
      const s = toScreen(node);
      if (s.x < -50 || s.y < -30 || s.x > sim.width + 50 || s.y > sim.height + 30) continue;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.font = `${selected ? '600 ' : ''}${selected ? 12 : 11}px -apple-system, "PingFang SC", sans-serif`;
      ctx.fillStyle = selected ? '#f8fafc' : node.type === 'record' ? '#cbd5e1' : '#93c5fd';
      let text = node.label;
      if (text.length > 16) text = `${text.slice(0, 15)}…`;
      const tw = ctx.measureText(text).width;
      const lx = s.x - tw / 2;
      const ly = s.y + Math.max(12, node.radius * k + 10);
      ctx.fillStyle = 'rgba(5,7,15,0.72)';
      ctx.fillRect(lx - 3, ly - 7, tw + 6, 14);
      ctx.fillStyle = selected ? '#f8fafc' : node.type === 'record' ? '#cbd5e1' : '#93c5fd';
      ctx.fillText(text, lx, ly);
      ctx.restore();
    }
  }

  function startLoop() {
    const sim = state.sim;
    if (sim.raf) return;
    const frame = () => {
      sim.raf = requestAnimationFrame(frame);
      if (state.view !== 'nebula') return;
      tickSim();
      renderNebula();
    };
    sim.raf = requestAnimationFrame(frame);
  }

  function setupCanvas() {
    const canvas = $('#nebula-canvas');
    const wrap = $('#canvas-wrap');
    const resize = () => {
      const rect = wrap.getBoundingClientRect();
      const sim = state.sim;
      sim.width = Math.max(1, rect.width);
      sim.height = Math.max(1, rect.height);
      sim.dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(sim.width * sim.dpr);
      canvas.height = Math.round(sim.height * sim.dpr);
    };
    resize();
    new ResizeObserver(resize).observe(wrap);

    const pointerPos = (e) => {
      const rect = canvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };
    const hitTest = (px, py) => {
      const sim = state.sim;
      const k = sim.transform.k;
      let hit = null;
      for (let i = sim.nodes.length - 1; i >= 0; i--) {
        const node = sim.nodes[i];
        const s = toScreen(node);
        const rr = node.radius * k + 6;
        const dx = s.x - px;
        const dy = s.y - py;
        if (dx * dx + dy * dy <= rr * rr) {
          if (!hit) hit = node;
          else if (node.type === 'record' && hit.type !== 'record') hit = node;
        }
      }
      return hit;
    };

    canvas.addEventListener('pointerdown', (e) => {
      const sim = state.sim;
      const p = pointerPos(e);
      const node = hitTest(p.x, p.y);
      canvas.setPointerCapture(e.pointerId);
      sim.pointerDown = { x: e.clientX, y: e.clientY, moved: false, node };
      if (node) {
        sim.draggingId = node.id;
        node.vx = 0;
        node.vy = 0;
        sim.alpha = Math.max(sim.alpha, 0.12);
      } else {
        sim.panning = { x: e.clientX, y: e.clientY, tx: sim.transform.tx, ty: sim.transform.ty };
        canvas.classList.add('dragging');
      }
    });

    canvas.addEventListener('pointermove', (e) => {
      const sim = state.sim;
      const p = pointerPos(e);
      if (sim.pointerDown && sim.draggingId) {
        const node = sim.nodeMap.get(sim.draggingId);
        if (!node) return;
        const dx = e.clientX - sim.pointerDown.x;
        const dy = e.clientY - sim.pointerDown.y;
        if (Math.abs(dx) + Math.abs(dy) > 3) sim.pointerDown.moved = true;
        const k = sim.transform.k;
        node.x += e.movementX / k;
        node.y += e.movementY / k;
        node.vx = 0;
        node.vy = 0;
        sim.alpha = Math.max(sim.alpha, 0.1);
        hideTooltip();
        return;
      }
      if (sim.pointerDown && sim.panning) {
        const dx = e.clientX - sim.pointerDown.x;
        const dy = e.clientY - sim.pointerDown.y;
        if (Math.abs(dx) + Math.abs(dy) > 3) sim.pointerDown.moved = true;
        sim.transform.tx = sim.panning.tx + dx;
        sim.transform.ty = sim.panning.ty + dy;
        hideTooltip();
        return;
      }
      const node = hitTest(p.x, p.y);
      sim.hoverId = node ? node.id : null;
      canvas.style.cursor = node ? 'pointer' : 'grab';
      if (node) showTooltip(node, p.x, p.y);
      else hideTooltip();
    });

    const endPointer = (e) => {
      const sim = state.sim;
      const down = sim.pointerDown;
      if (down && down.node && sim.draggingId && !down.moved) {
        const node = down.node;
        if (node.type === 'record') selectRecord(node.id);
        else selectHub(node.id);
      }
      if (down && down.node && sim.draggingId && down.moved) {
        sim.alpha = Math.max(sim.alpha, 0.35);
      }
      sim.draggingId = null;
      sim.panning = null;
      sim.pointerDown = null;
      canvas.classList.remove('dragging');
      if (e.pointerId !== undefined && canvas.hasPointerCapture?.(e.pointerId)) {
        try {
          canvas.releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      }
      const p = pointerPos(e);
      const node = hitTest(p.x, p.y);
      sim.hoverId = node ? node.id : null;
    };
    canvas.addEventListener('pointerup', endPointer);
    canvas.addEventListener('pointercancel', endPointer);
    canvas.addEventListener('pointerleave', () => {
      hideTooltip();
      state.sim.hoverId = null;
    });

    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const sim = state.sim;
        const p = pointerPos(e);
        const factor = Math.exp(-e.deltaY * 0.0012);
        const oldK = sim.transform.k;
        const newK = Math.min(3.5, Math.max(0.22, oldK * factor));
        const cx = sim.width / 2;
        const cy = sim.height / 2;
        const wx = (p.x - cx - sim.transform.tx) / oldK;
        const wy = (p.y - cy - sim.transform.ty) / oldK;
        sim.transform.k = newK;
        sim.transform.tx = p.x - cx - wx * newK;
        sim.transform.ty = p.y - cy - wy * newK;
        hideTooltip();
      },
      { passive: false },
    );

    canvas.addEventListener('dblclick', () => {
      const sim = state.sim;
      sim.transform = { tx: 0, ty: 0, k: 1 };
      sim.alpha = Math.max(sim.alpha, 0.4);
    });

    startLoop();
  }

  function showTooltip(node, px, py) {
    const tip = $('#tooltip');
    let meta = '';
    if (node.type === 'record') {
      const m = KIND_META[node.kind] || { label: node.kind };
      meta = `${m.label} · ${(STATUS_META[node.status] || {}).label || node.status} · 重要度 ${node.importance}${node.pinned ? ' · 📌 置顶' : ''}`;
    } else if (node.type === 'tag') meta = '标签星团';
    else meta = '会话轨迹';
    tip.innerHTML = `<div class="tip-title">${esc(node.label)}</div><div class="tip-meta">${esc(meta)}</div>`;
    tip.classList.remove('hidden');
    const wrap = $('#canvas-wrap').getBoundingClientRect();
    const tw = tip.offsetWidth || 200;
    const th = tip.offsetHeight || 48;
    let left = px + 14;
    let top = py + 14;
    if (left + tw > wrap.width - 8) left = px - tw - 12;
    if (top + th > wrap.height - 8) top = py - th - 12;
    tip.style.left = `${Math.max(8, left)}px`;
    tip.style.top = `${Math.max(8, top)}px`;
  }

  function hideTooltip() {
    $('#tooltip').classList.add('hidden');
  }

  // ---------------------------------------------------------------------------
  // Detail panel
  // ---------------------------------------------------------------------------
  function clearDetail() {
    state.selectedId = null;
    state.detail = null;
    state.selectedRelated = null;
    $('#detail-panel').innerHTML = `
      <div class="detail-empty">
        <div class="empty-icon">✧</div>
        点击星云中的节点，查看记忆详情与演变历史。
        <div class="muted small">节点大小 = 重要度 · 亮度/透明度 = 状态与新旧<br />粉色连线 = 新旧结论的 supersede 关系</div>
      </div>`;
  }

  function renderLoadingDetail() {
    $('#detail-panel').innerHTML = `<div class="detail-empty">加载中…</div>`;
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
      $('#detail-panel').innerHTML = `<div class="detail-empty">加载失败：${esc(err.message)}</div>`;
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

    $('#detail-panel').innerHTML = `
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
        clearDetail();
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
    rebuildGraphModel();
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
    else if (view === 'nebula') {
      // canvas wrap may have resized while hidden
      setTimeout(() => window.dispatchEvent(new Event('resize')), 0);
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
          ? `${s.name}: 新提案/待审 ${s.proposed.length} · 收件箱 ${s.inboxProcessed} · 过期 ${s.expired.length} · 画像${s.profileUpdated ? '更新' : '不变'}`
          : `${s.name}: 跳过（${s.skippedReason || '未运行'}）`,
      );
      const head = `✦ 整合${report.ran ? '完成' : '未运行'}${report.llmUsed ? '（LLM 已启用）' : '（未配置 LLM，仅结构化/启发式）'}`;
      const errs = report.errors?.length ? `\n⚠ ${report.errors.join('\n')}` : '';
      toast(`${head}\n${lines.join('\n') || '没有可处理的记忆库'}${errs}`, report.errors?.length ? 'error' : 'success', 7500);
      await refreshAll();
      if ((report.stores || []).some((s) => s.ran && s.proposed.length)) switchView('review');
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
      clearDetail();
      try {
        await refreshAll();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
    $('#btn-consolidate').addEventListener('click', runConsolidate);

    $('#nebula-search').addEventListener('input', (e) => {
      state.query = e.target.value.trim();
      rebuildGraphModel();
    });
    $('#timeline').addEventListener('input', (e) => {
      state.timeline = Number(e.target.value);
      rebuildGraphModel();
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
        await selectRecord(hist.dataset.historyId);
        return;
      }
      const goto = e.target.closest('[data-goto-id]');
      if (goto) {
        const id = goto.dataset.gotoId;
        const raw = state.graph;
        const node = raw?.nodes.find((n) => n.id === id);
        if (node && node.type !== 'record') selectHub(id);
        else await selectRecord(id);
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

    window.addEventListener('resize', () => {
      // ResizeObserver handles sizing; simulation does not need extra work.
    });
  }

  async function main() {
    buildFilters();
    setupEvents();
    setupCanvas();
    clearDetail();
    try {
      await refreshAll();
      renderList();
      renderReview();
      renderJournal();
    } catch (err) {
      toast(`加载失败：${err.message}`, 'error', 8000);
    }
  }

  main();
})();
