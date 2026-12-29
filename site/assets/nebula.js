(() => {
  'use strict';

  // ───────────────────────── meta & utils ─────────────────────────
  const KIND_META = {
    fact: { label: '事实', color: '#5eead4' },
    decision: { label: '决策', color: '#f0abfc' },
    preference: { label: '偏好', color: '#fcd34d' },
    constraint: { label: '约束', color: '#fb7185' },
    pitfall: { label: '坑', color: '#fb923c' },
    procedure: { label: '流程', color: '#60a5fa' },
    handoff: { label: '交接', color: '#a78bfa' },
    episode: { label: '情景', color: '#94a3b8' },
    note: { label: '笔记', color: '#e2e8f0' },
  };
  const STATUS_META = {
    active: { label: '生效', color: '#5eead4' },
    pending_review: { label: '待审核', color: '#fbbf24' },
    superseded: { label: '已替代', color: '#c4b5fd' },
    archived: { label: '已归档', color: '#8b93b5' },
  };
  const HUB_COLOR = { tag: '#67e8f9', session: '#60a5fa' };
  const EDGE_COLOR = { tag: '#b7a4ff', session: '#60a5fa', supersede: '#f472b6' };

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const TAU = Math.PI * 2;

  function hashStr(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const rng = mulberry32(0x5eed2026);
  const rand = () => rng();
  const randn = () => {
    let u = 0, v = 0;
    while (u === 0) u = rng();
    while (v === 0) v = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * v);
  };
  const pick = (arr) => arr[Math.floor(rng() * arr.length)];
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function hexRgb(hex) {
    const h = hex.replace('#', '');
    const n = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
    const num = parseInt(n, 16);
    return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
  }
  function rgba(hex, a) {
    const [r, g, b] = hexRgb(hex);
    return `rgba(${r},${g},${b},${a})`;
  }
  function fmtDate(iso) {
    if (!iso) return '—';
    return String(iso).slice(0, 10);
  }

  window.createNebulaGalaxy = function createNebulaGalaxy(opts = {}) {
  const EMBED = Boolean(opts.embed);
  const LABELS = opts.labels || {};
  const dummy = () => document.createElement('div');
  // ───────────────────────── DOM ─────────────────────────
  const canvas = opts.canvas || document.getElementById('nebula-canvas');
  const ctx = canvas.getContext('2d', { alpha: false });
  const panelHost = opts.panelHost || document.getElementById('detail-panel');
  const tooltipEl = opts.tooltip || document.getElementById('nebula-tooltip') || dummy();
  const loadingEl = opts.loading || document.getElementById('nebula-loading') || dummy();
  const bannerEl = opts.banner || document.getElementById('focus-banner') || dummy();
  const focusTextEl = opts.focusText || document.getElementById('focus-text') || dummy();
  const speedEl = opts.speed || document.getElementById('speed') || dummy();
  const speedLabelEl = opts.speedLabel || document.getElementById('speed-label');
  const btnSpin = opts.btnSpin || document.getElementById('btn-spin') || dummy();
  const filtersEl = opts.filters || document.getElementById('filters') || dummy();
  const btnFilters = opts.btnFilters || document.getElementById('btn-filters');
  const viewRoot = opts.viewRoot || document.getElementById('view-nebula');
  const focusClearEl = opts.focusClear || document.getElementById('focus-clear');
  const emptyEl = opts.empty || document.getElementById('nebula-empty');
  const emptyTextEl = opts.emptyText || document.getElementById('nebula-empty-text');
  const legendFootEl = opts.legendFoot || document.getElementById('legend-foot');

  // ───────────────────────── model ─────────────────────────
  let nodes = [];
  let nodeMap = new Map();
  let edges = [];
  let adjacency = new Map();
  let recordNodes = [];
  let hubNodes = [];
  let tagNodes = [];
  let sessionNodes = [];
  let privateTotal = 0;
  const positionCache = new Map();

  // 3D galaxy layout constants (world: galaxy disk lies in X/Z plane, Y is thickness)
  const ARMS = 4;
  const TWIST = 5.15;
  const R_IN = 158;
  const R_OUT = 486;

  function spiralPoint(arm, t) {
    const tt = 0.055 + 0.93 * t;
    const r = R_IN + (R_OUT - R_IN) * Math.pow(tt, 0.94);
    const theta = arm * (TAU / ARMS) + TWIST * tt + 0.24 + (arm % 2) * 0.05;
    return { x: Math.cos(theta) * r, z: Math.sin(theta) * r, theta, r, t: tt };
  }

  function buildModel(graph) {
    const rawNodes = (graph && graph.nodes) || [];
    const rawEdges = (graph && graph.edges) || [];
    nodes = [];
    nodeMap = new Map();
    edges = [];
    adjacency = new Map();

    for (const raw of rawNodes) {
      if (raw.type === 'record') {
        const isPrivate = raw.sensitivity === 'private';
        const meta = KIND_META[raw.kind] || { color: '#cbd5e1', label: raw.kind };
        const kindLabel = (LABELS.kinds && LABELS.kinds[raw.kind]) || meta.label;
        const node = {
          ...raw,
          isPrivate,
          meta,
          color: meta.color,
          kindLabel,
          baseR: 1.9 + raw.importance * 0.46 + (raw.pinned ? 0.4 : 0),
          deg: 0,
          wx: 0, wy: 0, wz: 0,
          px: 0, py: 0, pz: 0, ps: 1, pr: 1, hitR: 8, onScreen: false, depthA: 1,
          inFocus: false, focusVis: 0, visible: true,
        };
        nodes.push(node);
        nodeMap.set(node.id, node);
      } else {
        const hubLabel = (LABELS.hubs && LABELS.hubs[raw.type]) || (raw.type === 'tag' ? '标签星团' : '会话轨迹');
        const node = {
          ...raw,
          meta: { color: HUB_COLOR[raw.type], label: hubLabel },
          color: HUB_COLOR[raw.type],
          kindLabel: hubLabel,
          baseR: raw.type === 'tag' ? 1.95 : 1.65,
          deg: 0,
          wx: 0, wy: 0, wz: 0,
          px: 0, py: 0, pz: 0, ps: 1, pr: 1, hitR: 8, onScreen: false, depthA: 1,
          inFocus: false, focusVis: 0, visible: true,
        };
        nodes.push(node);
        nodeMap.set(node.id, node);
      }
    }

    for (const raw of rawEdges) {
      if (!nodeMap.has(raw.source) || !nodeMap.has(raw.target)) continue;
      const type = raw.type === 'supersedes' ? 'supersede' : raw.type;
      const edge = { ...raw, type, a: nodeMap.get(raw.source), b: nodeMap.get(raw.target), visible: true, _match: false };
      edges.push(edge);
      if (!adjacency.has(raw.source)) adjacency.set(raw.source, []);
      if (!adjacency.has(raw.target)) adjacency.set(raw.target, []);
      adjacency.get(raw.source).push({ edge, other: raw.target });
      adjacency.get(raw.target).push({ edge, other: raw.source });
    }
    for (const node of nodes) node.deg = (adjacency.get(node.id) || []).length;
    for (const node of nodes) {
      if (node.type === 'tag') node.baseR = 1.95 + Math.min(1.15, Math.sqrt(node.deg) * 0.095);
      if (node.type === 'session') node.baseR = 1.65 + Math.min(0.75, Math.sqrt(node.deg) * 0.07);
    }

    recordNodes = nodes.filter((n) => n.type === 'record');
    hubNodes = nodes.filter((n) => n.type !== 'record');
    tagNodes = nodes.filter((n) => n.type === 'tag').sort((a, b) => b.deg - a.deg || a.label.localeCompare(b.label));
    sessionNodes = nodes.filter((n) => n.type === 'session');
    privateTotal = recordNodes.filter((n) => n.isPrivate).length;

    // Tag hubs sit along spiral arms; high-usage tags closer to the core.
    const tagCenters = new Map();
    const perArm = Math.max(1, Math.ceil(tagNodes.length / ARMS));
    tagNodes.forEach((hub, i) => {
      const sigma = 11.5 + 3.5 * Math.sqrt(hub.deg);
      let center = positionCache.get(hub.id);
      if (!center) {
        const arm = i % ARMS;
        const step = Math.floor(i / ARMS);
        const t = (step + 0.5) / perArm;
        const p = spiralPoint(arm, t);
        center = { wx: p.x, wy: randn() * 3, wz: p.z, theta: p.theta, r: p.r, arm, t: p.t };
        positionCache.set(hub.id, center);
      }
      const theta = center.theta ?? Math.atan2(center.wz, center.wx);
      const r = center.r ?? Math.hypot(center.wx, center.wz);
      const c = { x: center.wx, z: center.wz, y: center.wy, theta, r, t: center.t, arm: center.arm, sigma };
      tagCenters.set(hub.id, c);
      hub.wx = c.x; hub.wy = c.y; hub.wz = c.z; hub.sigma = sigma;
    });

    function placeRecordInCluster(node) {
      const h = hashStr(node.id);
      const tagIds = (node.tags || [])
        .map((t) => `tag:${t}`)
        .filter((id) => tagCenters.has(id));
      if (tagIds.length === 0) return false;
      const primaryId = tagIds[h % tagIds.length];
      const c = tagCenters.get(primaryId);
      const sigma = c.sigma * (0.66 + (((h >>> 8) % 100) / 100) * 0.68);
      const dRad = randn() * sigma;
      const dTan = randn() * sigma * 1.14;
      const cosT = Math.cos(c.theta), sinT = Math.sin(c.theta);
      let x = c.x + cosT * dRad - sinT * dTan;
      let z = c.z + sinT * dRad + cosT * dTan;
      let y = randn() * (4.5 + c.sigma * 0.26);
      if (tagIds.length > 1) {
        const secondaryId = tagIds[(h >>> 4) % tagIds.length];
        const sc = tagCenters.get(secondaryId);
        if (sc && secondaryId !== primaryId) {
          const pull = 0.07 + (((h >>> 12) % 100) / 100) * 0.08;
          x = lerp(x, sc.x, pull);
          z = lerp(z, sc.z, pull);
          y = lerp(y, sc.y, pull);
        }
      }
      node.wx = x; node.wz = z; node.wy = y;
      return true;
    }

    function placeRecordInHalo(node) {
      const h = hashStr(node.id);
      const rNorm = ((h >>> 2) % 1000) / 1000;
      const theta = (((h >>> 12) % 3600) / 3600) * TAU;
      const spherical = ((h >>> 22) % 100) < 34;
      const r = 405 + Math.pow(rNorm, 0.72) * 235;
      node.wx = Math.cos(theta) * r;
      node.wz = Math.sin(theta) * r;
      if (spherical) {
        const yy = (((h >>> 6) % 1000) / 1000) * 2 - 1;
        node.wy = yy * r * 0.5;
        const shrink = Math.sqrt(Math.max(0.06, 1 - yy * yy * 0.5));
        node.wx *= shrink; node.wz *= shrink;
      } else {
        node.wy = randn() * 27 + Math.sin(theta * 2) * 14;
      }
    }

    for (const rec of recordNodes) {
      const cached = positionCache.get(rec.id);
      if (cached) { rec.wx = cached.wx; rec.wy = cached.wy; rec.wz = cached.wz; continue; }
      const placed = placeRecordInCluster(rec);
      if (!placed) placeRecordInHalo(rec);
      positionCache.set(rec.id, { wx: rec.wx, wy: rec.wy, wz: rec.wz });
    }

    // Session hubs = centroid of connected records.
    for (const hub of sessionNodes) {
      let sx = 0, sy = 0, sz = 0, n = 0;
      for (const { other } of adjacency.get(hub.id) || []) {
        const rn = nodeMap.get(other);
        if (!rn || rn.type !== 'record') continue;
        sx += rn.wx; sy += rn.wy; sz += rn.wz; n++;
      }
      if (n > 0) {
        hub.wx = sx / n; hub.wy = sy / n + 2; hub.wz = sz / n;
      }
    }
  }

  // ───────────────────────── sprites ─────────────────────────
  const spriteCache = new Map();

  function makeGlowSprite(color) {
    const S = 128;
    const c = document.createElement('canvas');
    c.width = S; c.height = S;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
    const [r, gg, b] = hexRgb(color);
    // lighten the core toward the node's own hue (never pure white) so dense areas stay colorful
    const cr = Math.min(255, r + 68), cg = Math.min(255, gg + 68), cb = Math.min(255, b + 68);
    grad.addColorStop(0, `rgba(${cr},${cg},${cb},0.94)`);
    grad.addColorStop(0.09, `rgba(${cr},${cg},${cb},0.82)`);
    grad.addColorStop(0.2, `rgba(${r},${gg},${b},0.56)`);
    grad.addColorStop(0.38, `rgba(${r},${gg},${b},0.22)`);
    grad.addColorStop(0.64, `rgba(${r},${gg},${b},0.06)`);
    grad.addColorStop(1, `rgba(${r},${gg},${b},0)`);
    g.fillStyle = grad;
    g.fillRect(0, 0, S, S);
    return c;
  }

  function glowSprite(color) {
    const key = color;
    if (!spriteCache.has(key)) spriteCache.set(key, makeGlowSprite(color));
    return spriteCache.get(key);
  }

  function lighten(hex, t = 0.6) {
    const [r, g, b] = hexRgb(hex);
    const m = (v) => Math.round(v + (255 - v) * t);
    return `rgb(${m(r)},${m(g)},${m(b)})`;
  }

  function makeGasSprite(color) {
    const S = 160;
    const c = document.createElement('canvas');
    c.width = S; c.height = S;
    const g = c.getContext('2d');
    const [r, gg, b] = hexRgb(color);
    // offset center slightly for a less mechanical puff
    const grad = g.createRadialGradient(S * 0.46, S * 0.48, 2, S * 0.5, S * 0.5, S * 0.5);
    grad.addColorStop(0, `rgba(${r},${gg},${b},0.62)`);
    grad.addColorStop(0.28, `rgba(${r},${gg},${b},0.36)`);
    grad.addColorStop(0.58, `rgba(${r},${gg},${b},0.12)`);
    grad.addColorStop(1, `rgba(${r},${gg},${b},0)`);
    g.fillStyle = grad;
    g.fillRect(0, 0, S, S);
    return c;
  }
  // inner arm warm pink → mid violet → outer cool blue/cyan (more varied, softer palette)
  const ARM_PALETTES = {
    inner: ['#f472b6', '#ec4899', '#d946ef', '#e879f9', '#c084fc'],
    mid: ['#a78bfa', '#8b5cf6', '#818cf8', '#7c3aed', '#6366f1'],
    outer: ['#60a5fa', '#3b82f6', '#38bdf8', '#22d3ee', '#818cf8'],
  };
  function paletteAt(t) {
    if (t < 0.3) return ARM_PALETTES.inner;
    if (t < 0.62) return ARM_PALETTES.mid;
    return ARM_PALETTES.outer;
  }
  const GAS_COLORS = [...new Set([...ARM_PALETTES.inner, ...ARM_PALETTES.mid, ...ARM_PALETTES.outer])];
  const gasSprites = new Map(GAS_COLORS.map((c) => [c, { color: c, canvas: makeGasSprite(c) }]));
  const coreSprite = (() => {
    const S = 512;
    const c = document.createElement('canvas');
    c.width = S; c.height = S;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
    // soft pink-orchid core haze (no white-hot disc)
    grad.addColorStop(0, 'rgba(255,226,248,0.58)');
    grad.addColorStop(0.07, 'rgba(255,196,242,0.5)');
    grad.addColorStop(0.18, 'rgba(240,150,255,0.33)');
    grad.addColorStop(0.4, 'rgba(176,120,255,0.16)');
    grad.addColorStop(0.68, 'rgba(104,76,224,0.055)');
    grad.addColorStop(1, 'rgba(60,40,160,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, S, S);
    return c;
  })();
  const flareSprite = (() => {
    const W = 512, H = 128;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    const hg = g.createLinearGradient(0, 0, W, 0);
    hg.addColorStop(0, 'rgba(200,160,255,0)');
    hg.addColorStop(0.32, 'rgba(220,170,255,0.12)');
    hg.addColorStop(0.5, 'rgba(255,214,246,0.5)');
    hg.addColorStop(0.68, 'rgba(220,170,255,0.12)');
    hg.addColorStop(1, 'rgba(200,160,255,0)');
    g.fillStyle = hg;
    g.fillRect(0, 0, W, H);
    g.globalCompositeOperation = 'destination-in';
    const vg = g.createLinearGradient(0, 0, 0, H);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(0.42, 'rgba(0,0,0,0.25)');
    vg.addColorStop(0.5, 'rgba(0,0,0,1)');
    vg.addColorStop(0.58, 'rgba(0,0,0,0.25)');
    vg.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = vg;
    g.fillRect(0, 0, W, H);
    return c;
  })();

  // ───────────────────────── ambient star / cloud assets ─────────────────────────
  const bgStars = Array.from({ length: 460 }, () => ({
    x: rand(), y: rand(),
    r: rand() < 0.055 ? 1.6 + rand() * 1.5 : 0.45 + rand() * 0.9,
    a: 0.18 + rand() * 0.58,
    tw: 0.35 + rand() * 1.1,
    ph: rand() * TAU,
    color: pick(['#ffffff', '#ffffff', '#e4d8ff', '#c7b8ff', '#a5d8ff', '#f5b8e6']),
  }));

  // Spiral arm dust + tiny stars (not memories, purely visual)
  const armDust = [];
  for (let arm = 0; arm < ARMS; arm++) {
    for (let i = 0; i < 190; i++) {
      const t = Math.pow(rand(), 0.9);
      const p = spiralPoint(arm, t);
      const radial = randn() * (6 + 22 * t);
      const tangent = randn() * (7 + 30 * t);
      const cosT = Math.cos(p.theta), sinT = Math.sin(p.theta);
      armDust.push({
        wx: p.x + cosT * radial - sinT * tangent,
        wy: randn() * (3 + 9 * t),
        wz: p.z + sinT * radial + cosT * tangent,
        r: 0.7 + Math.pow(rand(), 2.2) * 2.2,
        a: 0.2 + rand() * 0.48,
        tw: 0.25 + rand() * 0.85,
        ph: rand() * TAU,
        color: pick(t < 0.3
          ? ['#ffe4f5', '#ffd1ea', '#fbcfe8', '#ffffff', '#f9a8d4', '#fde68a']
          : t < 0.62
            ? ['#ffffff', '#efe7ff', '#d8c7ff', '#c4b5fd', '#f0abfc', '#fbcfe8']
            : ['#ffffff', '#dbeafe', '#bfdbfe', '#a5f3fc', '#c7d2fe', '#fde2c8']),
      });
    }
  }
  // Sparse halo stars
  const haloDust = Array.from({ length: 190 }, () => {
    const theta = rand() * TAU;
    const r = 380 + Math.pow(rand(), 0.75) * 340;
    const spherical = rand() < 0.45;
    const yy = spherical ? (rand() * 2 - 1) * r * 0.5 : randn() * 30;
    return {
      wx: Math.cos(theta) * r, wy: yy, wz: Math.sin(theta) * r,
      r: 0.6 + rand() * 1.7, a: 0.14 + rand() * 0.36,
      tw: 0.3 + rand() * 0.8, ph: rand() * TAU,
      color: pick(['#ffffff', '#d9ccff', '#b3a0ff', '#9bd8ff', '#f6b9e8', '#a5f3fc', '#fecdd3']),
    };
  });
  // Nebula gas puffs along spiral arms + soft core haze puffs
  const gasClouds = [];
  for (let arm = 0; arm < ARMS; arm++) {
    for (let i = 0; i < 12; i++) {
      const t = (i + 0.3 + rand() * 0.6) / 12;
      const p = spiralPoint(arm, t);
      const radial = randn() * (12 + 28 * t);
      const tangent = randn() * (14 + 38 * t);
      const cosT = Math.cos(p.theta), sinT = Math.sin(p.theta);
      const pal = paletteAt(t);
      const color = pal[Math.floor(rand() * pal.length)];
      gasClouds.push({
        wx: p.x + cosT * radial - sinT * tangent,
        wy: randn() * (8 + 14 * t),
        wz: p.z + sinT * radial + cosT * tangent,
        size: 82 + rand() * 92 + 32 * t,
        alpha: 0.055 + rand() * 0.065,
        sprite: gasSprites.get(color).canvas,
        tw: 0.12 + rand() * 0.2,
        ph: rand() * TAU,
      });
    }
  }
  for (let i = 0; i < 8; i++) {
    const a = rand() * TAU;
    const rr = rand() * 95;
    const color = pick([...ARM_PALETTES.inner.slice(0, 3), ...ARM_PALETTES.mid.slice(0, 2)]);
    gasClouds.push({
      wx: Math.cos(a) * rr * 1.25,
      wy: randn() * 22,
      wz: Math.sin(a) * rr,
      size: 104 + rand() * 70,
      alpha: 0.028 + rand() * 0.032,
      sprite: gasSprites.get(color).canvas,
      tw: 0.1 + rand() * 0.15,
      ph: rand() * TAU,
    });
  }

  // ───────────────────────── camera / state ─────────────────────────
  const CAM_DIST = 2000;
  // Embed-only camera overrides; dashboard keeps the original defaults.
  const numOpt = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
  const initBasePitch = EMBED ? clamp(numOpt(opts.basePitch, 0.86), 0.24, 1.42) : 0.86;
  const initRoll = EMBED ? numOpt(opts.roll, -0.17) : -0.17;
  const initZoomFactor = EMBED ? clamp(numOpt(opts.zoomFactor, 1), 0.5, 2.5) : 1;
  const initCenterX = EMBED ? clamp(numOpt(opts.centerX, 0.5), 0.2, 0.8) : 0.5;
  const initCenterY = EMBED ? clamp(numOpt(opts.centerY, 0.5), 0.2, 0.8) : 0.5;
  const state = {
    w: 0, h: 0, dpr: 1,
    baseZoom: 0.55,
    time: 0,
    lastT: 0,
    spin: 0.65,
    spinFactor: 1,
    speed: EMBED ? clamp(Number(opts.spinSpeed) || 0.36, 0.05, 2) : 0.4, // 20%（50% = 原默认速度）
    autoSpin: EMBED ? opts.autoSpin !== false : true,
    filtersVisible: !EMBED,
    basePitch: initBasePitch,
    dragYaw: 0,
    dragPitch: 0,
    roll: initRoll,
    zoom: 1,
    parallax: { x: 0, y: 0, tx: 0, ty: 0 },
    pointer: { x: -9999, y: -9999, inside: false },
    pointerDown: null,
    dragging: false,
    hoverId: null,
    selectedId: null,
    focus: null,
    filters: {
      kinds: new Set(Object.keys(KIND_META)),
      statuses: new Set(Object.keys(STATUS_META)),
      showTags: true,
      showSessions: true,
      showPrivate: false,
    },
    query: '',
    timeline: 100,
    searchActive: false,
    searchMatched: new Set(),
    matchedHubs: new Set(),
    panelShift: 0,
    loading: true,
    introStart: 0,
    hasData: false,
    active: true,
    bgGrad: null,
    bgGlowA: null,
    bgGlowB: null,
    coreScreen: { x: 0, y: 0, s: 1 },
  };

  // ───────────────────────── filters & visibility ─────────────────────────
  function timelineAsOf() {
    if (state.timeline >= 100) return null;
    let minTime = null;
    for (const r of recordNodes) {
      const t = new Date(r.created_at).getTime();
      if (!Number.isNaN(t) && (minTime === null || t < minTime)) minTime = t;
    }
    const now = Date.now();
    if (minTime === null || now <= minTime) return null;
    return minTime + ((now - minTime) * state.timeline) / 100;
  }

  function updateVisibility() {
    const f = state.filters;
    const asOf = timelineAsOf();
    const terms = state.query.toLowerCase().split(/\s+/).filter(Boolean);
    state.searchActive = terms.length > 0;
    state.searchMatched = new Set();
    for (const r of recordNodes) {
      let ok = true;
      if (r.isPrivate && !f.showPrivate) ok = false;
      if (ok && !f.kinds.has(r.kind)) ok = false;
      if (ok && !f.statuses.has(r.status)) ok = false;
      if (ok && asOf !== null) {
        const created = new Date(r.created_at).getTime();
        const vf = new Date(r.valid_from).getTime();
        const vt = r.valid_to ? new Date(r.valid_to).getTime() : null;
        if (created > asOf || vf > asOf) ok = false;
        if (ok && vt !== null && vt <= asOf) ok = false;
        if (ok && (r.status === 'pending_review' || r.status === 'archived')) ok = false;
      }
      r.visible = ok;
      if (ok && state.searchActive) {
        const meta = KIND_META[r.kind] || { label: r.kind };
        const hay = `${r.label} ${(r.tags || []).join(' ')} ${r.kind} ${meta.label} ${r.status}`.toLowerCase();
        if (terms.every((t) => hay.includes(t))) state.searchMatched.add(r.id);
      }
    }
    const hubMatch = new Set();
    for (const h of hubNodes) {
      const enabled = h.type === 'tag' ? f.showTags : f.showSessions;
      let any = false;
      let anyMatch = false;
      if (enabled) {
        for (const { other } of adjacency.get(h.id) || []) {
          const r = nodeMap.get(other);
          if (r && r.type === 'record' && r.visible) {
            any = true;
            if (state.searchActive && state.searchMatched.has(r.id)) anyMatch = true;
          }
        }
      }
      h.visible = any;
      if (any && state.searchActive && anyMatch) hubMatch.add(h.id);
    }
    state.matchedHubs = hubMatch;
    for (const e of edges) {
      e.visible = e.a.visible && e.b.visible;
      e._match = state.searchActive && (
        (e.a.type === 'record' && state.searchMatched.has(e.a.id)) ||
        (e.b.type === 'record' && state.searchMatched.has(e.b.id))
      );
    }
  }

  function updateFilterUI() {
    const showPrivate = state.filters.showPrivate;
    const kc = {}, sc = {};
    for (const n of recordNodes) {
      if (n.isPrivate && !showPrivate) continue;
      kc[n.kind] = (kc[n.kind] || 0) + 1;
      sc[n.status] = (sc[n.status] || 0) + 1;
    }
    document.querySelectorAll('[data-kind-count]').forEach((el) => {
      el.textContent = String(kc[el.dataset.kindCount] || 0);
    });
    document.querySelectorAll('[data-status-count]').forEach((el) => {
      el.textContent = String(sc[el.dataset.statusCount] || 0);
    });
    const visRec = recordNodes.filter((n) => n.visible).length;
    const visHub = hubNodes.filter((n) => n.visible).length;
    const visEdges = edges.filter((e) => e.visible).length;
    if (legendFootEl) {
      legendFootEl.innerHTML = `${visRec} / ${recordNodes.length} 条记忆可见 · ${visHub} 个关系节点<br/>${visEdges} / ${edges.length} 条连线显示${privateTotal ? ` · 私密 ${privateTotal} 条` : ''}`;
    }
    const statEl = document.getElementById('stat-label');
    if (statEl) {
      statEl.textContent = state.searchActive
        ? `匹配 ${state.searchMatched.size} / ${visRec} 条 · ${visEdges} 条连线`
        : `${visRec} 条记忆 · ${visEdges} 条连线`;
    }
    const tlabel = document.getElementById('timeline-label');
    if (tlabel) {
      const asOf = timelineAsOf();
      if (asOf === null) tlabel.textContent = '现在';
      else {
        const d = new Date(asOf);
        const pad = (x) => String(x).padStart(2, '0');
        tlabel.textContent = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
      }
    }
    if (emptyEl) {
      emptyEl.classList.toggle('hidden', visRec > 0);
      if (emptyTextEl) {
        if (recordNodes.length === 0) emptyTextEl.textContent = '还没有记忆。用 CLI 或 MCP 写入第一条记忆吧。';
        else if (state.timeline < 100 && visRec === 0) emptyTextEl.textContent = '这个时间点还没有记忆。';
        else if (state.searchActive) emptyTextEl.textContent = `没有匹配「${state.query}」的记忆。`;
        else emptyTextEl.textContent = '当前筛选条件下没有可见的记忆节点。';
      }
    }
  }

  function applyFilters() {
    updateVisibility();
    updateFilterUI();
    if (state.hoverId !== null) {
      const h = nodeMap.get(state.hoverId);
      if (!h || !h.visible) {
        state.hoverId = null;
        renderTooltip(null);
        canvas.classList.remove('pointer');
      }
    }
    if (state.selectedId) {
      const sel = nodeMap.get(state.selectedId);
      if (!sel || !sel.visible) clearFocus(true);
      else applyFocus(buildFocus(state.selectedId));
    }
  }

  // ───────────────────────── canvas sizing / background ─────────────────────────
  function resize() {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(320, rect.width || window.innerWidth);
    const h = Math.max(320, rect.height || window.innerHeight);
    const dpr = Math.min(window.devicePixelRatio || 1, 1.75);
    state.w = w; state.h = h; state.dpr = dpr;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // 画布位于顶栏/工具栏下方，高度较小；按整屏高度折算，保持与 demo 一致的星系占比。
    state.baseZoom = (Math.min(w, h + 112) / 1340) * initZoomFactor;
    buildBackground(w, h);
  }

  function buildBackground(w, h) {
    const cx = w * 0.5, cy = h * 0.5;
    const main = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w, h) * 0.72);
    main.addColorStop(0, '#150c36');
    main.addColorStop(0.22, '#0f0828');
    main.addColorStop(0.48, '#080416');
    main.addColorStop(0.76, '#03020c');
    main.addColorStop(1, '#010107');
    state.bgGrad = main;
    const g1 = ctx.createRadialGradient(w * 0.28, h * 0.35, 0, w * 0.28, h * 0.35, Math.max(w, h) * 0.5);
    g1.addColorStop(0, 'rgba(84, 52, 190, 0.12)');
    g1.addColorStop(0.5, 'rgba(48, 30, 120, 0.05)');
    g1.addColorStop(1, 'rgba(0,0,0,0)');
    state.bgGlowA = g1;
    const g2 = ctx.createRadialGradient(w * 0.75, h * 0.68, 0, w * 0.75, h * 0.68, Math.max(w, h) * 0.44);
    g2.addColorStop(0, 'rgba(44, 84, 190, 0.09)');
    g2.addColorStop(0.55, 'rgba(30, 32, 110, 0.04)');
    g2.addColorStop(1, 'rgba(0,0,0,0)');
    state.bgGlowB = g2;
  }

  // ───────────────────────── projection ─────────────────────────
  const view = {
    rotY: 0, pitch: 0.86, cx: 0, cy: 0, zoomScale: 0.55,
    cs: 1, sn: 0, cp: 1, sp: 0, cr: 1, sr: 0,
  };

  function updateView(dt) {
    const w = state.w, h = state.h;
    const targetFactor = state.dragging ? 0 : state.focus ? 0.055 : 1;
    state.spinFactor += (targetFactor - state.spinFactor) * Math.min(1, dt * 3.6);
    state.spin += dt * 0.068 * state.speed * (state.autoSpin ? 1 : 0) * state.spinFactor;

    const t = state.time;
    const driftYaw = Math.sin(t * 0.105) * 0.075 + Math.sin(t * 0.041 + 1.2) * 0.028;
    const driftPitch = Math.sin(t * 0.062 + 0.5) * 0.035;
    const par = state.parallax;
    par.x += (par.tx - par.x) * Math.min(1, dt * 3.2);
    par.y += (par.ty - par.y) * Math.min(1, dt * 3.2);

    const rotY = state.spin + state.dragYaw + driftYaw + par.x * 0.11;
    const pitch = clamp(state.basePitch + state.dragPitch + driftPitch - par.y * 0.07, 0.24, 1.42);
    const roll = state.roll + Math.sin(t * 0.047) * 0.014;

    // keep the galaxy centered in the space not covered by the sidebar / detail panel
    const sideOn = w > 1024;
    const panelOpen = sideOn && panelHost && panelHost.classList.contains('open');
    const leftInset = sideOn && state.filtersVisible ? 262 : 0;
    const rightInset = panelOpen ? 378 : 0;
    const targetShift = (leftInset + (w - rightInset)) / 2 - w * 0.5;
    state.panelShift += (targetShift - state.panelShift) * Math.min(1, dt * 4.2);

    view.rotY = rotY;
    view.pitch = pitch;
    view.cx = w * initCenterX + state.panelShift;
    view.cy = h * initCenterY - 4;
    view.zoomScale = state.baseZoom * state.zoom;
    view.cs = Math.cos(rotY); view.sn = Math.sin(rotY);
    view.cp = Math.cos(pitch); view.sp = Math.sin(pitch);
    view.cr = Math.cos(roll); view.sr = Math.sin(roll);
  }

  function projectPoint(wx, wy, wz) {
    const x1 = wx * view.cs + wz * view.sn;
    const z1 = -wx * view.sn + wz * view.cs;
    const y2 = wy * view.cp - z1 * view.sp;
    const z2 = wy * view.sp + z1 * view.cp;
    const u = x1, v = -y2;
    const ur = u * view.cr - v * view.sr;
    const vr = u * view.sr + v * view.cr;
    const depth = CAM_DIST - z2;
    const pers = CAM_DIST / Math.max(CAM_DIST * 0.38, depth);
    const s = pers * view.zoomScale;
    return { x: view.cx + ur * s, y: view.cy + vr * s, s, z: z2, depthA: clamp(0.5 + (z2 / 640) * 0.5, 0.34, 1) };
  }

  function projectAllNodes() {
    for (const n of nodes) {
      const p = projectPoint(n.wx, n.wy, n.wz);
      n.px = p.x; n.py = p.y; n.ps = p.s; n.pz = p.z;
      n.pr = Math.max(0.6, n.baseR * p.s);
      n.hitR = Math.max(8, Math.min(22, n.pr * 2.1 + 5));
      n.depthA = p.depthA;
      n.onScreen = p.x > -80 && p.x < state.w + 80 && p.y > -80 && p.y < state.h + 80;
    }
  }

  // ───────────────────────── focus logic ─────────────────────────
  const relatedRecords = []; // scratch

  function addReason(map, id, patch) {
    let r = map.get(id);
    if (!r) { r = { tags: [], session: false, supersede: false, weight: 0 }; map.set(id, r); }
    if (patch.supersede && !r.supersede) { r.supersede = true; r.weight += 100; }
    if (patch.session && !r.session) { r.session = true; r.weight += 14; }
    if (patch.tag && !r.tags.includes(patch.tag)) { r.tags.push(patch.tag); r.weight += 12; }
  }

  function buildFocus(selectedId) {
    const sel = nodeMap.get(selectedId);
    if (!sel || !sel.visible) return null;
    const focus = {
      selectedId,
      selectedType: sel.type,
      nodeIds: new Set([sel.id]),
      hubIds: new Set(),
      recordIds: sel.type === 'record' ? new Set([sel.id]) : new Set(),
      edges: [],
      edgeMap: new Map(),
      reasons: new Map(),
      labelIds: [],
    };
    const pushEdge = (edge, strength) => {
      const prev = focus.edgeMap.get(edge.id);
      if (prev) {
        if (strength > prev.strength) prev.strength = strength;
        return;
      }
      const item = { edge, strength };
      focus.edgeMap.set(edge.id, item);
      focus.edges.push(item);
    };

    if (sel.type === 'record') {
      // 1) full supersede chain (both directions, reachability via supersede edges)
      const chain = new Set([sel.id]);
      const queue = [sel.id];
      for (let qi = 0; qi < queue.length; qi++) {
        const cur = queue[qi];
        for (const { edge, other } of adjacency.get(cur) || []) {
          if (edge.type !== 'supersede') continue;
          const on = nodeMap.get(other);
          if (!on || !on.visible) continue;
          if (!chain.has(other)) { chain.add(other); queue.push(other); }
        }
      }
      for (const rid of chain) {
        if (rid === sel.id) continue;
        focus.nodeIds.add(rid);
        focus.recordIds.add(rid);
        addReason(focus.reasons, rid, { supersede: true });
      }
      // chain edges
      const seenSup = new Set();
      for (const rid of chain) {
        for (const { edge, other } of adjacency.get(rid) || []) {
          if (edge.type !== 'supersede' || !chain.has(other) || seenSup.has(edge.id)) continue;
          seenSup.add(edge.id);
          const strong = edge.a.id === sel.id || edge.b.id === sel.id;
          pushEdge(edge, strong ? 3 : 2);
        }
      }
      // 2) adjacent hubs (tags / session) and their sibling records
      const hubs = [];
      for (const { edge, other } of adjacency.get(sel.id) || []) {
        if (edge.type !== 'tag' && edge.type !== 'session') continue;
        const hub = nodeMap.get(other);
        if (!hub || !hub.visible) continue;
        hubs.push(hub);
        focus.hubIds.add(hub.id);
        focus.nodeIds.add(hub.id);
        pushEdge(edge, 3);
      }
      for (const hub of hubs) {
        for (const { edge, other } of adjacency.get(hub.id) || []) {
          if (edge.type !== 'tag' && edge.type !== 'session') continue;
          const rec = nodeMap.get(other);
          if (!rec || rec.type !== 'record' || !rec.visible) continue;
          focus.nodeIds.add(rec.id);
          focus.recordIds.add(rec.id);
          if (rec.id !== sel.id) {
            if (hub.type === 'tag') addReason(focus.reasons, rec.id, { tag: hub.label.replace(/^#/, '') });
            else addReason(focus.reasons, rec.id, { session: true });
            pushEdge(edge, 1);
          }
        }
      }
      // sibling records ranked for optional labels
      const siblings = [...focus.reasons.entries()]
        .map(([id, r]) => ({ id, r, node: nodeMap.get(id) }))
        .filter((x) => x.node && x.node.type === 'record')
        .sort((a, b) => b.r.weight - a.r.weight || b.node.importance - a.node.importance || b.node.deg - a.node.deg);
      focus.labelIds = siblings.slice(0, 11).map((x) => x.id);
    } else {
      // hub selected: direct members
      for (const { edge, other } of adjacency.get(sel.id) || []) {
        if (edge.type !== 'tag' && edge.type !== 'session') continue;
        const rec = nodeMap.get(other);
        if (!rec || rec.type !== 'record' || !rec.visible) continue;
        focus.nodeIds.add(rec.id);
        focus.recordIds.add(rec.id);
        focus.edges.push({ edge, strength: 3 });
        addReason(focus.reasons, rec.id, sel.type === 'tag' ? { tag: sel.label.replace(/^#/, '') } : { session: true });
      }
    }
    return focus;
  }

  function applyFocus(focus) {
    state.focus = focus;
    for (const n of nodes) n.inFocus = Boolean(focus && focus.nodeIds.has(n.id));
    updateBanner();
  }

  function selectNode(id) {
    const node = nodeMap.get(id);
    if (!node || !node.visible) return;
    if (state.selectedId === id) return;
    state.selectedId = id;
    applyFocus(buildFocus(id));
    if (opts.onSelect) opts.onSelect(node);
  }

  function selectExternal(id) {
    const node = nodeMap.get(id);
    if (!node || !node.visible) return false;
    if (state.selectedId === id && state.focus) return true;
    state.selectedId = id;
    applyFocus(buildFocus(id));
    return true;
  }

  function clearFocus(notify = true) {
    state.selectedId = null;
    applyFocus(null);
    if (notify && opts.onClear) opts.onClear();
  }

  function clearSelection(notify = false) {
    clearFocus(notify);
  }

  function updateBanner() {
    const focus = state.focus;
    if (!focus) {
      bannerEl.classList.add('hidden');
      return;
    }
    const sel = nodeMap.get(focus.selectedId);
    if (!sel) { bannerEl.classList.add('hidden'); return; }
    bannerEl.classList.remove('hidden');
    if (sel.type === 'record') {
      const recCount = Math.max(0, focus.recordIds.size - 1);
      const hubCount = focus.hubIds.size;
      focusTextEl.innerHTML = `聚焦 <b>${esc(sel.label)}</b> <span class="muted">· 关联记录 ${recCount} · 关联${hubCount ? '标签/会话' : '节点'} ${hubCount}</span>`;
    } else {
      focusTextEl.innerHTML = `聚焦 <b>${sel.type === 'tag' ? esc(sel.label) : '会话 ' + esc(sel.label)}</b> <span class="muted">· 关联记录 ${focus.recordIds.size}</span>`;
    }
  }

  // ───────────────────────── tooltips ─────────────────────────
  function renderTooltip(node) {
    if (!node) {
      tooltipEl.classList.add('hidden');
      return;
    }
    const isRecord = node.type === 'record';
    const status = STATUS_META[node.status] || { label: node.status, color: '#c4b5fd' };
    const statusLabel = (LABELS.statuses && LABELS.statuses[node.status]) || status.label;
    const privateLabel = LABELS.private || '私密';
    const importanceLabel = LABELS.importance || '重要度';
    const linkedMemories = (LABELS.linkedMemories || '{n} 条关联记忆').replace('{n}', node.deg);
    const title = EMBED
      ? node.label
      : isRecord
        ? node.label
        : node.type === 'tag'
          ? `${node.label} · ${node.kindLabel}`
          : `会话 ${node.label} · ${node.kindLabel}`;
    const sub = isRecord
      ? `<span class="tt-chip" style="color:${node.meta.color}">${esc(node.kindLabel)}</span><span class="tt-chip">${esc(statusLabel)}</span>${node.isPrivate ? `<span class="tt-chip">${esc(privateLabel)}</span>` : ''}<span>${esc(importanceLabel)} ${node.importance}</span>${node.tags && node.tags.length ? `<span>#${esc(node.tags.slice(0, 3).join(' #'))}</span>` : ''}`
      : `<span class="tt-chip">${esc(linkedMemories)}</span>`;
    tooltipEl.innerHTML = `
      <div class="tt-title"><span class="tt-dot" style="--c:${node.color}"></span><span>${esc(title)}</span></div>
      <div class="tt-meta">${sub}</div>`;
    tooltipEl.classList.remove('hidden');
    positionTooltip();
  }

  function positionTooltip() {
    if (tooltipEl.classList.contains('hidden')) return;
    const pad = 14;
    const tw = tooltipEl.offsetWidth || 260;
    const th = tooltipEl.offsetHeight || 70;
    const cr = canvas.getBoundingClientRect();
    const px = cr.left + state.pointer.x;
    const py = cr.top + state.pointer.y;
    let x = px + 16;
    let y = py + 16;
    if (x + tw + pad > window.innerWidth) x = px - tw - 14;
    if (y + th + pad > window.innerHeight) y = py - th - 12;
    tooltipEl.style.left = `${Math.max(pad, Math.min(window.innerWidth - tw - pad, x))}px`;
    tooltipEl.style.top = `${Math.max(pad, Math.min(window.innerHeight - th - pad, y))}px`;
  }

  // ───────────────────────── hit testing ─────────────────────────
  function hitTest(x, y) {
    let best = null;
    let bestScore = Infinity;
    const focus = state.focus;
    for (const n of nodes) {
      if (!n.onScreen || !n.visible) continue;
      if (focus && !n.inFocus) continue;
      const dx = x - n.px, dy = y - n.py;
      const d2 = dx * dx + dy * dy;
      const hr = n.hitR + (n.id === state.selectedId ? 4 : 0);
      if (d2 > hr * hr) continue;
      const d = Math.sqrt(d2) / hr;
      let score = d;
      if (n.id === state.hoverId) score -= 0.15;
      if (n.id === state.selectedId) score -= 0.8;
      if (focus && n.inFocus) score -= 0.35;
      if (n.type !== 'record') score += 0.08;
      if (score < bestScore) { bestScore = score; best = n; }
    }
    return best;
  }

  function updateHover(force) {
    if (state.dragging || !state.pointer.inside) {
      if (state.hoverId !== null) {
        state.hoverId = null;
        renderTooltip(null);
        canvas.classList.remove('pointer');
      }
      return;
    }
    const hit = hitTest(state.pointer.x, state.pointer.y);
    const id = hit ? hit.id : null;
    if (force || id !== state.hoverId) {
      state.hoverId = id;
      renderTooltip(hit);
      if (!EMBED) canvas.classList.toggle('pointer', Boolean(hit));
    } else if (hit) {
      positionTooltip();
    }
  }

  // ───────────────────────── rendering helpers ─────────────────────────
  function drawGlow(sprite, x, y, radius, alpha) {
    if (alpha <= 0.003 || radius <= 0.2) return;
    ctx.globalAlpha = Math.min(1, alpha);
    ctx.drawImage(sprite, x - radius, y - radius, radius * 2, radius * 2);
  }

  function truncateLabel(text, maxWidth) {
    if (ctx.measureText(text).width <= maxWidth) return text;
    let out = text;
    while (out.length > 1 && ctx.measureText(out + '…').width > maxWidth) out = out.slice(0, -1);
    return out + '…';
  }

  function roundRectPath(x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  const placedLabels = [];
  function drawPillLabel(text, x, y, opts = {}) {
    const size = opts.size || 11;
    const padX = opts.padX || 8;
    const padY = opts.padY || 4;
    ctx.font = `${opts.weight || 500} ${size}px -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif`;
    const maxW = opts.maxW || 230;
    const label = truncateLabel(text, maxW);
    const tw = ctx.measureText(label).width;
    const w = tw + padX * 2;
    const h = size + padY * 2 + 2;
    let bx = x - w / 2;
    let by = y - h;
    bx = clamp(bx, 6, state.w - w - 6);
    by = clamp(by, 6, state.h - h - 6);
    // collision avoidance against earlier labels (unless forced)
    if (!opts.force) {
      let tries = 0;
      while (tries < 4) {
        const hit = placedLabels.find((r) => !(bx + w + 4 < r.x || bx > r.x + r.w + 4 || by + h + 3 < r.y || by > r.y + r.h + 3));
        if (!hit) break;
        if (tries === 0) by = y + 10;
        else if (tries === 1) { bx = x + 14; by = y - h / 2; }
        else if (tries === 2) { bx = x - w - 14; by = y - h / 2; }
        else break;
        bx = clamp(bx, 6, state.w - w - 6);
        by = clamp(by, 6, state.h - h - 6);
        tries++;
      }
      const hit = placedLabels.find((r) => !(bx + w + 4 < r.x || bx > r.x + r.w + 4 || by + h + 3 < r.y || by > r.y + r.h + 3));
      if (hit) return;
    }
    placedLabels.push({ x: bx, y: by, w, h });
    roundRectPath(bx, by, w, h, 6);
    ctx.fillStyle = opts.bg || 'rgba(8, 5, 22, 0.78)';
    ctx.fill();
    if (opts.border) {
      ctx.strokeStyle = opts.border;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.fillStyle = opts.color || '#e8e2ff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, bx + padX, by + h / 2 + 0.5);
  }

  function drawLabelLeader(x, y, bx, by) {
    ctx.strokeStyle = 'rgba(230, 220, 255, 0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(bx, by);
    ctx.stroke();
  }

  // ───────────────────────── render passes ─────────────────────────
  function renderBackground(time, dt) {
    // opaque deep-space gradient
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.fillStyle = state.bgGrad;
    ctx.fillRect(0, 0, state.w, state.h);
    // soft indigo/blue atmosphere
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 1;
    ctx.fillStyle = state.bgGlowA;
    ctx.fillRect(0, 0, state.w, state.h);
    ctx.fillStyle = state.bgGlowB;
    ctx.fillRect(0, 0, state.w, state.h);

    // fixed background stars (twinkling)
    for (const s of bgStars) {
      const a = s.a * (0.72 + 0.28 * Math.sin(time * s.tw + s.ph));
      ctx.globalAlpha = clamp(a, 0, 1);
      ctx.fillStyle = s.color;
      const x = s.x * state.w + Math.sin(time * 0.03 + s.ph) * 2;
      const y = s.y * state.h + Math.cos(time * 0.025 + s.ph) * 2;
      const sz = s.r;
      ctx.fillRect(x, y, sz, sz);
    }
    ctx.globalAlpha = 1;
  }

  function renderGalaxyBackdrop(time, bgDim) {
    const c = projectPoint(0, 0, 0);
    state.coreScreen = c;
    const corePulse = 0.95 + 0.05 * Math.sin(time * 0.7);

    // soft violet-pink galactic haze (additive, kept gentle and non-white)
    ctx.globalCompositeOperation = 'lighter';
    drawGlow(coreSprite, c.x, c.y, 252 * c.s * 2.0, 0.075 * corePulse * bgDim);
    // subtle warm core haze — no white-hot disc, no large bright blob
    drawGlow(coreSprite, c.x, c.y, 88 * c.s * 2.0, 0.14 * corePulse * bgDim);
    // faint lens smear aligned to galactic plane
    ctx.save();
    ctx.translate(c.x, c.y);
    ctx.rotate(state.roll + Math.PI * 0.5 + 0.1);
    ctx.globalAlpha = 0.03 * corePulse * bgDim;
    const fw = 430 * c.s * 1.35, fh = 34 * c.s * 1.35;
    ctx.drawImage(flareSprite, -fw / 2, -fh / 2, fw, fh);
    ctx.restore();

    // nebula gas puffs — normal blending keeps arm colors soft and varied
    ctx.globalCompositeOperation = 'source-over';
    for (const g of gasClouds) {
      const p = projectPoint(g.wx, g.wy, g.wz);
      if (p.x < -260 || p.x > state.w + 260 || p.y < -260 || p.y > state.h + 260) continue;
      const size = g.size * p.s * 2.15;
      const pulse = 0.86 + 0.14 * Math.sin(time * g.tw + g.ph);
      ctx.globalAlpha = clamp(g.alpha * pulse * bgDim * (0.62 + p.depthA * 0.5), 0, 1);
      ctx.drawImage(g.sprite, p.x - size, p.y - size, size * 2, size * 2);
    }
    ctx.globalAlpha = 1;

    // galaxy arm dust / halo dust (tiny crisp sparkles)
    ctx.globalCompositeOperation = 'lighter';
    for (const list of [armDust, haloDust]) {
      for (const d of list) {
        const p = projectPoint(d.wx, d.wy, d.wz);
        if (!p || p.x < -10 || p.x > state.w + 10 || p.y < -10 || p.y > state.h + 10) continue;
        const tw = 0.68 + 0.32 * Math.sin(time * d.tw + d.ph);
        ctx.globalAlpha = clamp(d.a * tw * bgDim * (0.55 + p.depthA * 0.45), 0, 1);
        ctx.fillStyle = d.color;
        const sz = Math.max(0.65, d.r * p.s * 1.9);
        ctx.fillRect(p.x, p.y, sz, sz);
      }
    }
    ctx.globalAlpha = 1;
  }

  function strokeAllEdgesNormal() {
    // faint background web: tag (violet), session (blue), supersede (pink)
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    const buckets = {
      tag: { color: EDGE_COLOR.tag, alpha: 0.07, width: 0.75 },
      session: { color: EDGE_COLOR.session, alpha: 0.09, width: 0.85 },
      supersede: { color: EDGE_COLOR.supersede, alpha: 0.26, width: 1.0 },
    };
    const searchDim = state.searchActive ? 0.32 : 1;
    for (const type of ['tag', 'session', 'supersede']) {
      const b = buckets[type];
      ctx.beginPath();
      let any = false;
      for (const e of edges) {
        if (e.type !== type) continue;
        if (!e.visible) continue;
        if (state.searchActive && !e._match) continue;
        if (!e.a.onScreen || !e.b.onScreen) continue;
        ctx.moveTo(e.a.px, e.a.py);
        ctx.lineTo(e.b.px, e.b.py);
        any = true;
      }
      if (!any) continue;
      ctx.globalAlpha = b.alpha * searchDim;
      ctx.strokeStyle = b.color;
      ctx.lineWidth = b.width;
      ctx.stroke();
    }
    if (state.searchActive) {
      ctx.beginPath();
      let any = false;
      for (const e of edges) {
        if (!e.visible || e._match) continue;
        if (!e.a.onScreen || !e.b.onScreen) continue;
        ctx.moveTo(e.a.px, e.a.py);
        ctx.lineTo(e.b.px, e.b.py);
        any = true;
      }
      if (any) {
        ctx.globalAlpha = 0.025;
        ctx.strokeStyle = EDGE_COLOR.tag;
        ctx.lineWidth = 0.7;
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  }

  function edgeAlphaForNode(n, normal) {
    if (n.type === 'record') {
      if (n.status === 'archived') return normal ? 0.22 : 0;
      if (n.status === 'superseded') return normal ? 0.5 : 0;
      return 1;
    }
    return 1;
  }

  function drawRecordNode(n, time, alphaMul, sizeMul = 1) {
    // normal alpha blending preserves each node's hue; dense clusters stay colorful instead of blowing out to white
    ctx.globalCompositeOperation = 'source-over';
    let baseA = 0.88;
    if (n.status === 'superseded') baseA = 0.42;
    else if (n.status === 'archived') baseA = 0.2;
    else if (n.status === 'pending_review') baseA = 0.82;
    const radial = Math.hypot(n.wx, n.wy, n.wz);
    const centerFade = 0.52 + Math.min(1, radial / 210) * 0.48;
    const near = (0.6 + n.depthA * 0.4) * centerFade;
    const tw = 0.93 + 0.07 * Math.sin(time * 1.1 + (hashStr(n.id) % 628) / 100);
    const a = baseA * near * tw * alphaMul;
    const coreR = n.pr * sizeMul;
    const spriteR = Math.max(2.8, coreR * 3.2 + 1.6);
    if (n.status === 'archived') {
      drawGlow(glowSprite('#8a94b4'), n.px, n.py, spriteR * 0.86, a);
    } else {
      drawGlow(glowSprite(n.color), n.px, n.py, spriteR, a);
    }
    // crisp core dot in the node's own lightened hue
    ctx.globalAlpha = Math.min(1, a * 1.05);
    ctx.fillStyle = n.status === 'archived' ? '#9aa5c4' : lighten(n.color, 0.72);
    ctx.beginPath();
    ctx.arc(n.px, n.py, Math.max(0.55, coreR * 0.62), 0, TAU);
    ctx.fill();
    return { coreR, spriteR, a };
  }

  function drawHubNode(n, time, alphaMul, sizeMul = 1) {
    ctx.globalCompositeOperation = 'source-over';
    const near = 0.58 + n.depthA * 0.42;
    const radial = Math.hypot(n.wx, n.wy, n.wz);
    const centerFade = 0.46 + Math.min(1, radial / 230) * 0.54;
    const a = (n.type === 'tag' ? 0.62 : 0.5) * near * centerFade * alphaMul;
    const coreR = n.pr * sizeMul;
    drawGlow(glowSprite(n.color), n.px, n.py, Math.max(3.6, coreR * 3.6 + 2), a);
    ctx.globalAlpha = Math.min(1, a * 1.1);
    ctx.fillStyle = lighten(n.color, 0.72);
    ctx.beginPath();
    ctx.arc(n.px, n.py, Math.max(0.7, coreR * 0.66), 0, TAU);
    ctx.fill();
  }

  function drawStatusRings(n, time, alpha = 1) {
    if (n.pinned && n.status !== 'archived') {
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.4 * alpha;
      ctx.strokeStyle = '#fcd34d';
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.arc(n.px, n.py, n.pr * 1.9 + 3, 0, TAU);
      ctx.stroke();
    }
    if (n.status === 'pending_review') {
      ctx.globalCompositeOperation = 'lighter';
      const rad = Math.max(4.8, n.pr * 1.9 + 3);
      ctx.globalAlpha = (0.42 + 0.16 * Math.sin(time * 3 + n.px * 0.1)) * alpha;
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 1.1;
      ctx.setLineDash([3.0, 2.6]);
      ctx.lineDashOffset = -time * 12;
      ctx.beginPath();
      ctx.arc(n.px, n.py, rad, 0, TAU);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  function drawDimNodes(time) {
    // unrelated nodes become faint cold embers
    for (const n of nodes) {
      if (!n.onScreen || n.inFocus || !n.visible) continue;
      if (n.type === 'record') {
        const baseA = n.status === 'archived' ? 0.08 : 0.062;
        const a = baseA * (0.5 + n.depthA * 0.5);
        drawGlow(glowSprite(n.status === 'archived' ? '#7d8ca8' : '#8e86c9'), n.px, n.py, Math.max(3.2, n.pr * 4.1 + 2), a);
        ctx.globalAlpha = a * 1.1;
        ctx.fillStyle = '#b3aae0';
        ctx.beginPath();
        ctx.arc(n.px, n.py, Math.max(0.5, n.pr * 0.52), 0, TAU);
        ctx.fill();
      } else {
        const a = 0.075 * (0.5 + n.depthA * 0.5);
        drawGlow(glowSprite('#7d7bb5'), n.px, n.py, Math.max(4, n.pr * 4.2 + 2), a);
      }
    }
  }

  function drawFocusEdges(time) {
    const focus = state.focus;
    if (!focus || focus.edges.length === 0) return;
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    const groups = new Map();
    for (const item of focus.edges) {
      const e = item.edge;
      const sel = state.selectedId;
      const direct = (e.a.id === sel || e.b.id === sel) && e.type !== 'supersede' ? true : false;
      const chainSel = e.type === 'supersede' && item.strength >= 3;
      const key = e.type === 'supersede'
        ? (chainSel ? 'supSelected' : 'supChain')
        : item.strength >= 3
          ? (e.type === 'tag' ? 'tagSelected' : 'sessionSelected')
          : (e.type === 'tag' ? 'tagSibling' : 'sessionSibling');
      let g = groups.get(key);
      if (!g) {
        g = {
          color: e.type === 'tag' ? '#bba8ff' : e.type === 'session' ? '#69b4ff' : '#ff7cc4',
          width: key === 'tagSelected' || key === 'sessionSelected' ? 2.35 : key === 'supSelected' ? 2.7 : key === 'supChain' ? 2.0 : 1.1,
          alpha: key === 'tagSelected' || key === 'sessionSelected' ? 1 : key === 'supSelected' ? 1 : key.strength >= 2 ? 0.88 : 0.56,
          items: [],
        };
        groups.set(key, g);
      }
      g.items.push(item);
    }
    const buildPath = (items, dy) => {
      ctx.beginPath();
      let any = false;
      for (const { edge } of items) {
        if (!edge.a.onScreen && !edge.b.onScreen) continue;
        ctx.moveTo(edge.a.px, edge.a.py);
        ctx.lineTo(edge.b.px, edge.b.py);
        any = true;
      }
      return any;
    };
    // glow underlay
    for (const g of groups.values()) {
      if (!buildPath(g.items)) continue;
      ctx.globalAlpha = clamp(0.12 * g.alpha + 0.03, 0, 0.3);
      ctx.strokeStyle = g.color;
      ctx.lineWidth = g.width * 4.2 + 2;
      ctx.stroke();
    }
    // crisp core stroke
    for (const g of groups.values()) {
      if (!buildPath(g.items)) continue;
      ctx.globalAlpha = g.alpha * 0.92;
      ctx.strokeStyle = g.color;
      ctx.lineWidth = g.width;
      ctx.stroke();
    }
    // flowing light packets along focused edges
    ctx.setLineDash([2.2, 17]);
    ctx.lineDashOffset = -time * 28;
    for (const g of groups.values()) {
      if (!buildPath(g.items)) continue;
      ctx.globalAlpha = 0.62 * g.alpha;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = Math.max(1.0, g.width * 0.62);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }

  function drawFocusNodes(time) {
    const focus = state.focus;
    if (!focus) return;
    const sel = nodeMap.get(focus.selectedId);
    // related nodes: normal blending keeps each one's color distinct even inside a dense cluster
    ctx.globalCompositeOperation = 'source-over';
    const others = nodes.filter((n) => n.inFocus && n.id !== focus.selectedId && n.onScreen).sort((a, b) => a.pz - b.pz);
    for (const n of others) {
      if (n.type === 'record') {
        const near = 0.7 + n.depthA * 0.3;
        const color = n.status === 'archived' ? '#9aa5c8' : n.color;
        const spriteR = Math.max(5.2, n.pr * 6.4 + 3.4);
        drawGlow(glowSprite(color), n.px, n.py, spriteR, 0.9 * near);
        // crisp tinted core
        ctx.globalAlpha = 0.95 * near;
        ctx.fillStyle = lighten(color, 0.78);
        ctx.beginPath();
        ctx.arc(n.px, n.py, Math.max(0.8, n.pr * 1.05), 0, TAU);
        ctx.fill();
        // thin targeting ring
        ctx.globalAlpha = 0.5 * near;
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.05;
        ctx.beginPath();
        ctx.arc(n.px, n.py, n.pr * 2.2 + 5.5, 0, TAU);
        ctx.stroke();
      } else {
        // focused hub
        const coreR = Math.max(2.2, n.pr * 1.15);
        const hubSpriteR = Math.max(7, coreR * 5.6 + 4.5);
        drawGlow(glowSprite(n.color), n.px, n.py, hubSpriteR * 1.25, 0.24);
        drawGlow(glowSprite(n.color), n.px, n.py, hubSpriteR, 0.9);
        ctx.globalAlpha = 0.95;
        ctx.fillStyle = lighten(n.color, 0.74);
        ctx.beginPath();
        ctx.arc(n.px, n.py, Math.max(1.15, coreR * 0.7), 0, TAU);
        ctx.fill();
        // ring marker (circle for tag, diamond for session)
        ctx.strokeStyle = n.color;
        ctx.lineWidth = 1.35;
        ctx.globalAlpha = 0.78;
        const rr = Math.max(9, coreR * 2.0 + 6);
        ctx.beginPath();
        if (n.type === 'tag') {
          ctx.arc(n.px, n.py, rr, 0, TAU);
        } else {
          ctx.moveTo(n.px, n.py - rr); ctx.lineTo(n.px + rr, n.py); ctx.lineTo(n.px, n.py + rr); ctx.lineTo(n.px - rr, n.py); ctx.closePath();
        }
        ctx.stroke();
      }
    }
    // selected node on top — the only additive glow, so it clearly pops
    if (sel && sel.onScreen) {
      const pulse = 0.5 + 0.5 * Math.sin(time * 2.6);
      const near = 0.82 + sel.depthA * 0.18;
      const isHub = sel.type !== 'record';
      const coreR = Math.max(3, sel.pr * (isHub ? 1.2 : 1.3));
      const haloR = Math.max(14, coreR * (isHub ? 8.6 : 9));
      ctx.globalCompositeOperation = 'lighter';
      drawGlow(glowSprite(sel.color), sel.px, sel.py, haloR * (1.02 + pulse * 0.08), 0.24 * near);
      drawGlow(glowSprite(sel.color), sel.px, sel.py, haloR * 0.76, 0.72 * near);
      drawGlow(glowSprite(sel.color), sel.px, sel.py, haloR * 0.42, 0.6 * near);
      // crisp tinted core
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.fillStyle = lighten(sel.color, 0.82);
      ctx.beginPath();
      ctx.arc(sel.px, sel.py, coreR, 0, TAU);
      ctx.fill();
      // pulsing rings
      for (let k = 0; k < 2; k++) {
        const rr = haloR * 0.52 + 5.5 + k * 7 + pulse * (k === 0 ? 3 : 0);
        ctx.globalAlpha = (k === 0 ? 0.72 : 0.3) * near;
        ctx.strokeStyle = k === 0 ? lighten(sel.color, 0.5) : sel.color;
        ctx.lineWidth = k === 0 ? 1.3 : 1.0;
        if (k === 1) ctx.setLineDash([3, 5]);
        ctx.beginPath();
        if (sel.type === 'session') {
          ctx.moveTo(sel.px, sel.py - rr); ctx.lineTo(sel.px + rr, sel.py); ctx.lineTo(sel.px, sel.py + rr); ctx.lineTo(sel.px - rr, sel.py); ctx.closePath();
        } else {
          ctx.arc(sel.px, sel.py, rr, 0, TAU);
        }
        ctx.stroke();
        ctx.setLineDash([]);
      }
      // little pointer ticks around selected
      ctx.globalAlpha = 0.42 * near;
      ctx.strokeStyle = sel.color;
      ctx.lineWidth = 1.2;
      const tr = haloR * 0.52 + 15;
      for (const ang of [0, Math.PI / 2, Math.PI, Math.PI * 1.5]) {
        ctx.beginPath();
        ctx.moveTo(sel.px + Math.cos(ang) * tr, sel.py + Math.sin(ang) * tr);
        ctx.lineTo(sel.px + Math.cos(ang) * (tr + 5), sel.py + Math.sin(ang) * (tr + 5));
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  }

  function drawLabels(time) {
    const focus = state.focus;
    placedLabels.length = 0;
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    if (!focus) {
      // normal view: only hover ring/label
      if (state.hoverId) {
        const n = nodeMap.get(state.hoverId);
        if (n && n.onScreen) {
          ctx.globalCompositeOperation = 'lighter';
          ctx.strokeStyle = '#ffffff';
          ctx.globalAlpha = 0.7;
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.arc(n.px, n.py, n.pr * 2.5 + 6, 0, TAU);
          ctx.stroke();
          ctx.globalCompositeOperation = 'source-over';
          ctx.globalAlpha = 1;
          if (!EMBED) {
            drawPillLabel(n.type === 'record' ? n.label : n.type === 'tag' ? `${n.label} · 标签星团` : `会话 ${n.label}`, n.px, n.py - n.pr * 2.5 - 11, {
              size: 12, weight: 600, border: 'rgba(180,160,255,.35)', bg: 'rgba(9,6,24,.86)', maxW: 260, force: true,
            });
          }
        }
      }
      if (state.searchActive) {
        const matches = recordNodes
          .filter((n) => n.visible && state.searchMatched.has(n.id) && n.onScreen)
          .sort((a, b) => b.importance - a.importance || b.deg - a.deg)
          .slice(0, 12);
        for (const n of matches) {
          if (n.id === state.hoverId) continue;
          drawPillLabel(n.label, n.px, n.py - Math.max(14, n.pr * 2.4 + 9), {
            size: 10.5, weight: 550, color: '#f0ebff', border: rgba(n.color, 0.5), bg: 'rgba(8,6,22,0.8)', maxW: 200,
          });
        }
      }
      return;
    }

    const sel = nodeMap.get(focus.selectedId);
    // hub labels first (high priority)
    for (const n of nodes) {
      if (!n.inFocus || n.type === 'record' || !n.onScreen) continue;
      const isSel = n.id === focus.selectedId;
      drawPillLabel(n.type === 'tag' ? `${n.label}` : `会话 ${n.label}`, n.px, n.py - Math.max(16, n.pr * 2.2 + 10), {
        size: isSel ? 12 : 11,
        weight: 600,
        color: n.type === 'tag' ? '#d7fbff' : '#cfe6ff',
        border: rgba(n.color, isSel ? 0.62 : 0.4),
        bg: isSel ? 'rgba(10,8,28,0.92)' : 'rgba(8,6,22,0.82)',
        maxW: 190,
      });
    }
    // top related record labels (subtle)
    for (const id of focus.labelIds || []) {
      const n = nodeMap.get(id);
      if (!n || !n.inFocus || !n.onScreen) continue;
      drawPillLabel(n.label, n.px, n.py - Math.max(14, n.pr * 2.4 + 9), {
        size: 10.5, weight: 500, color: '#ddd5ff', border: rgba(n.color, 0.28), bg: 'rgba(8,6,22,0.72)', maxW: 172,
      });
    }
    // selected label always, drawn last & forced
    if (sel && sel.onScreen) {
      const isRecord = sel.type === 'record';
      const text = isRecord ? sel.label : sel.type === 'tag' ? `${sel.label} · 标签星团` : `会话 ${sel.label}`;
      const yOff = Math.max(28, sel.pr * 4 + 24);
      drawPillLabel(text, sel.px, sel.py - yOff, {
        size: 12.5, weight: 650, color: '#ffffff',
        border: rgba(sel.color, 0.85), bg: 'rgba(10,7,28,0.93)', maxW: 300, force: true,
      });
    }
  }

  function drawNormalNodes(time) {
    const sorted = nodes.filter((n) => n.onScreen && n.visible).sort((a, b) => a.pz - b.pz);
    ctx.globalCompositeOperation = 'source-over';
    const sa = state.searchActive;
    for (const n of sorted) {
      let mul = 1;
      let matched = false;
      if (sa) {
        matched = n.type === 'record' ? state.searchMatched.has(n.id) : state.matchedHubs.has(n.id);
        mul = matched ? 1 : 0.12;
      }
      if (n.type === 'record') {
        drawRecordNode(n, time, mul);
        drawStatusRings(n, time, mul);
        if (sa && matched) {
          ctx.globalCompositeOperation = 'lighter';
          ctx.globalAlpha = 0.58;
          ctx.strokeStyle = lighten(n.color, 0.5);
          ctx.lineWidth = 1.15;
          ctx.beginPath();
          ctx.arc(n.px, n.py, n.pr * 2.3 + 5, 0, TAU);
          ctx.stroke();
          ctx.globalCompositeOperation = 'source-over';
        }
      } else {
        drawHubNode(n, time, mul);
      }
    }
    ctx.globalAlpha = 1;
  }

  // ───────────────────────── frame loop ─────────────────────────
  let lastFrame = 0;
  function frame(now) {
    if (!lastFrame) lastFrame = now;
    let dt = (now - lastFrame) / 1000;
    lastFrame = now;
    if (!state.active) {
      requestAnimationFrame(frame);
      return;
    }
    dt = Math.min(0.05, Math.max(0.001, dt));
    state.time += dt;
    updateView(dt);
    projectAllNodes();
    updateHover(false);

    const time = state.time;
    const focus = state.focus;
    const bgDim = focus ? 0.56 : 1;

    renderBackground(time, dt);
    ctx.globalCompositeOperation = 'lighter';
    renderGalaxyBackdrop(time, bgDim);

    if (!focus) {
      strokeAllEdgesNormal();
      drawNormalNodes(time);
    } else {
      // faint context web
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineCap = 'round';
      const buckets = { tag: 0.022, session: 0.03, supersede: 0.07 };
      for (const type of ['tag', 'session', 'supersede']) {
        ctx.beginPath();
        let any = false;
        for (const e of edges) {
          if (e.type !== type) continue;
          if (!e.visible) continue;
          if (e.a.inFocus || e.b.inFocus) continue;
          if (!e.a.onScreen || !e.b.onScreen) continue;
          ctx.moveTo(e.a.px, e.a.py);
          ctx.lineTo(e.b.px, e.b.py);
          any = true;
        }
        if (!any) continue;
        ctx.globalAlpha = buckets[type];
        ctx.strokeStyle = EDGE_COLOR[type];
        ctx.lineWidth = 0.75;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'lighter';
      drawDimNodes(time);
      drawFocusEdges(time);
      drawFocusNodes(time);
    }

    // hover ring in focus mode too
    if (focus && state.hoverId && state.hoverId !== focus.selectedId) {
      const n = nodeMap.get(state.hoverId);
      if (n && n.onScreen && n.inFocus) {
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.65;
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.arc(n.px, n.py, n.pr * 2.6 + 7, 0, TAU);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }

    drawLabels(time);

    // intro fade
    if (state.loading && state.hasData) {
      const age = performance.now() - state.introStart;
      if (age > 180) loadingEl.classList.add('fade');
      if (age > 720) {
        loadingEl.classList.add('hidden');
        state.loading = false;
      }
    }
    requestAnimationFrame(frame);
  }

  // ───────────────────────── interaction events ─────────────────────────
  function updatePointer(e) {
    const rect = canvas.getBoundingClientRect();
    state.pointer.x = e.clientX - rect.left;
    state.pointer.y = e.clientY - rect.top;
    state.pointer.inside = true;
    const nx = (state.pointer.x / state.w) * 2 - 1;
    const ny = (state.pointer.y / state.h) * 2 - 1;
    state.parallax.tx = clamp(nx, -1, 1);
    state.parallax.ty = clamp(ny, -1, 1);
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    updatePointer(e);
    // Embed hosts may forward events from their own interaction layer with pointer capture.
    if (!EMBED) { try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ } }
    state.pointerDown = { id: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, moved: false, target: hitTest(state.pointer.x, state.pointer.y) };
  });

  canvas.addEventListener('pointermove', (e) => {
    updatePointer(e);
    if (state.pointerDown && state.pointerDown.id === e.pointerId) {
      const pd = state.pointerDown;
      const dx = e.clientX - pd.x;
      const dy = e.clientY - pd.y;
      pd.x = e.clientX; pd.y = e.clientY;
      if (!pd.moved && Math.hypot(e.clientX - pd.x0, e.clientY - pd.y0) > 5) {
        pd.moved = true;
        state.dragging = true;
        canvas.classList.add('dragging');
        tooltipEl.classList.add('hidden');
      }
      if (state.dragging) {
        state.dragYaw += dx * 0.0052;
        state.dragPitch = clamp(state.dragPitch - dy * 0.0034, -0.58, 0.62);
      }
    }
  });

  function endPointer(e) {
    const pd = state.pointerDown;
    if (!pd || pd.id !== e.pointerId) return;
    state.pointerDown = null;
    if (state.dragging) {
      state.dragging = false;
      canvas.classList.remove('dragging');
      try { canvas.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
      return;
    }
    try { canvas.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    if (EMBED) return;
    const hit = hitTest(x, y);
    if (hit) {
      selectNode(hit.id);
    } else {
      clearFocus();
    }
  }
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', () => {
    state.pointerDown = null;
    state.dragging = false;
    canvas.classList.remove('dragging');
  });

  canvas.addEventListener('pointerleave', () => {
    state.pointer.inside = false;
    state.parallax.tx = 0; state.parallax.ty = 0;
  });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const factor = Math.exp(-e.deltaY * 0.0012);
    state.zoom = clamp(state.zoom * factor, 0.55, 3.6);
  }, { passive: false });

  canvas.addEventListener('dblclick', (e) => {
    e.preventDefault();
    resetView();
  });

  function resetView() {
    state.dragYaw = 0;
    state.dragPitch = 0;
    state.zoom = 1;
  }

  window.addEventListener('keydown', (e) => {
    if (!state.active || EMBED) return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if (e.key === 'Escape') {
      if (state.focus) { clearFocus(true); e.preventDefault(); }
    } else if (e.key === 'r' || e.key === 'R') {
      resetView();
    } else if (e.key === 'f' || e.key === 'F') {
      setFiltersVisible(!state.filtersVisible);
      e.preventDefault();
    }
  });

  // toolbar
  btnSpin.addEventListener('click', () => {
    state.autoSpin = !state.autoSpin;
    btnSpin.classList.toggle('active', state.autoSpin);
  });
  // 速度滑块使用百分比：20% 默认；50% 对应改造前的默认速度（约慢 60%）
  const FILTERS_STORAGE_KEY = 'dao-nebula:filters-visible';
  function syncSpeed() {
    if (EMBED) {
      state.speed = clamp(Number(opts.spinSpeed) || 0.36, 0.05, 2);
      return;
    }
    const pct = clamp(Number(speedEl.value) || 20, 5, 100);
    state.speed = pct / 50;
    if (speedLabelEl) speedLabelEl.textContent = `${Math.round(pct)}%`;
  }
  if (!EMBED) speedEl.addEventListener('input', syncSpeed);
  syncSpeed();

  function setFiltersVisible(visible, persist = true) {
    state.filtersVisible = Boolean(visible);
    if (viewRoot) viewRoot.classList.toggle('filters-collapsed', !state.filtersVisible);
    if (filtersEl) filtersEl.setAttribute('aria-hidden', String(!state.filtersVisible));
    if (btnFilters) {
      btnFilters.classList.toggle('active', state.filtersVisible);
      btnFilters.setAttribute('aria-expanded', String(state.filtersVisible));
      btnFilters.setAttribute('aria-checked', String(state.filtersVisible));
    }
    if (persist) {
      try { localStorage.setItem(FILTERS_STORAGE_KEY, state.filtersVisible ? '1' : '0'); } catch (_) { /* ignore */ }
    }
  }
  if (btnFilters) btnFilters.addEventListener('click', () => setFiltersVisible(!state.filtersVisible));
  if (!EMBED) {
    let initialVisible = window.innerWidth > 1024;
    try {
      const saved = localStorage.getItem(FILTERS_STORAGE_KEY);
      if (saved === '1') initialVisible = true;
      else if (saved === '0') initialVisible = false;
    } catch (_) { /* ignore */ }
    setFiltersVisible(initialVisible, false);
  }
  const btnReset = opts.btnReset || document.getElementById('btn-reset');
  if (btnReset) btnReset.addEventListener('click', resetView);
  const btnRandom = opts.btnRandom || document.getElementById('btn-random');
  if (btnRandom) btnRandom.addEventListener('click', () => {
    const pool = recordNodes.filter((n) => n.visible && n.status === 'active' && (adjacency.get(n.id) || []).length > 0);
    if (!pool.length) return;
    let id;
    for (let tries = 0; tries < 6; tries++) {
      const cand = pool[Math.floor(Math.random() * pool.length)];
      const f = buildFocus(cand.id);
      const count = f ? f.recordIds.size - 1 : 0;
      if (count >= 12 && count <= 180) { id = cand.id; break; }
      if (!id) id = cand.id;
    }
    selectNode(id);
  });
  if (focusClearEl) focusClearEl.addEventListener('click', () => clearFocus(true));

  window.addEventListener('resize', () => { if (state.active) resize(); });
  if (typeof ResizeObserver !== 'undefined') {
    try {
      const ro = new ResizeObserver(() => { if (state.active) resize(); });
      ro.observe(canvas);
    } catch (_) { /* ignore */ }
  }

  // ───────────────────────── public api ─────────────────────────
  function setData(graph) {
    state.hasData = true;
    buildModel(graph);
    updateVisibility();
    updateFilterUI();
    if (state.selectedId) {
      const sel = nodeMap.get(state.selectedId);
      if (sel && sel.visible) applyFocus(buildFocus(state.selectedId));
      else { state.selectedId = null; applyFocus(null); if (opts.onClear) opts.onClear(); }
    } else {
      applyFocus(null);
    }
    if (!state.introStart) state.introStart = performance.now();
  }

  function setView(view = {}) {
    if (view.filters) {
      state.filters = {
        kinds: new Set(view.filters.kinds),
        statuses: new Set(view.filters.statuses),
        showTags: Boolean(view.filters.showTags),
        showSessions: Boolean(view.filters.showSessions),
        showPrivate: Boolean(view.filters.showPrivate),
      };
    }
    if (view.query !== undefined) state.query = String(view.query || '');
    if (view.timeline !== undefined) state.timeline = Number(view.timeline) || 100;
    applyFilters();
  }

  function setActive(active) {
    state.active = Boolean(active);
    if (state.active) {
      resize();
      lastFrame = 0;
      if (state.selectedId && !state.focus) applyFocus(buildFocus(state.selectedId));
    }
  }

  function showError(message) {
    if (!loadingEl) return;
    loadingEl.classList.remove('hidden', 'fade');
    loadingEl.textContent = `加载出错：${message}`;
  }

  function hideLoading() {
    state.loading = false;
    if (loadingEl) loadingEl.classList.add('hidden', 'fade');
  }

  resize();
  state.introStart = 0;
  requestAnimationFrame(frame);

  return {
    setData,
    setView,
    setActive,
    select: selectExternal,
    clearSelection,
    resetView,
    resize,
    showError,
    hideLoading,
    hasFocus: () => Boolean(state.selectedId),
    getSelected: () => nodeMap.get(state.selectedId) || null,
    refresh: applyFilters,
  };
  };
})();

