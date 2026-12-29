(() => {
  'use strict';

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));
  const IS_EN = (document.documentElement.lang || '').toLowerCase().startsWith('en');
  const STR = IS_EN
    ? {
        navOpen: 'Open navigation', navClose: 'Close navigation',
        copied: 'Copied ✓', copyFailed: 'Copy failed',
        graphFailed: 'Failed to load galaxy data',
      }
    : {
        navOpen: '展开导航', navClose: '收起导航',
        copied: '已复制 ✓', copyFailed: '复制失败',
        graphFailed: '星云数据加载失败',
      };

  // ───────────────────────── mobile navigation ─────────────────────────
  function setupNav() {
    const toggle = $('#nav-toggle');
    const nav = $('#primary-nav');
    if (!toggle || !nav) return;
    const setOpen = (open) => {
      nav.classList.toggle('open', open);
      toggle.setAttribute('aria-expanded', String(open));
      toggle.setAttribute('aria-label', open ? STR.navClose : STR.navOpen);
    };
    toggle.addEventListener('click', () => setOpen(!nav.classList.contains('open')));
    nav.addEventListener('click', (e) => {
      if (e.target.closest('a')) setOpen(false);
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && nav.classList.contains('open')) {
        setOpen(false);
        toggle.focus();
      }
    });
    window.addEventListener('resize', () => {
      if (window.innerWidth > 1020 && nav.classList.contains('open')) setOpen(false);
    });
  }

  // ───────────────────────── copy quick-start commands ─────────────────────────
  function setupCopy() {
    const btn = $('#copy-quickstart');
    const code = $('#quickstart-code');
    if (!btn || !code) return;
    const original = btn.textContent;
    let timer = null;
    const done = (ok) => {
      btn.textContent = ok ? STR.copied : STR.copyFailed;
      clearTimeout(timer);
      timer = setTimeout(() => { btn.textContent = original; }, 1900);
    };
    btn.addEventListener('click', async () => {
      const text = code.textContent || '';
      try {
        if (navigator.clipboard && window.isSecureContext) {
          await navigator.clipboard.writeText(text);
        } else {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.setAttribute('readonly', '');
          ta.style.position = 'fixed';
          ta.style.top = '-1000px';
          document.body.appendChild(ta);
          ta.select();
          const ok = document.execCommand('copy');
          ta.remove();
          if (!ok) throw new Error('copy rejected');
        }
        done(true);
      } catch (_) {
        done(false);
      }
    });
  }

  // ───────────────────────── stats from real snapshot ─────────────────────────
  function applyStats(graph) {
    const nodes = graph.nodes || [];
    const records = nodes.filter((n) => n.type === 'record').length;
    const tags = nodes.filter((n) => n.type === 'tag').length;
    const sessions = nodes.filter((n) => n.type === 'session').length;
    const values = { records, tags, sessions };
    $$('[data-stat]').forEach((el) => {
      const v = values[el.dataset.stat];
      if (typeof v === 'number') el.textContent = v.toLocaleString('en-US');
    });
  }

  // The anonymized snapshot keeps Chinese kind labels; translate them on the English page.
  const NODE_LABEL_EN = [
    ['🔒 私密条目', '🔒 Private entry'],
    ['流程', 'Procedure'],
    ['交接', 'Handoff'],
    ['情景', 'Episode'],
    ['事实', 'Fact'],
    ['约束', 'Constraint'],
    ['决策', 'Decision'],
    ['踩坑', 'Pitfall'],
    ['笔记', 'Note'],
    ['偏好', 'Preference'],
    ['标签', 'Tag'],
    ['会话', 'Session'],
  ];
  const TOOLTIP_LABELS_EN = {
    kinds: { fact: 'Fact', decision: 'Decision', preference: 'Preference', constraint: 'Constraint', pitfall: 'Pitfall', procedure: 'Procedure', handoff: 'Handoff', episode: 'Episode', note: 'Note' },
    statuses: { active: 'Active', pending_review: 'Pending review', superseded: 'Superseded', archived: 'Archived' },
    hubs: { tag: 'Tag cluster', session: 'Session trail' },
    importance: 'Importance',
    private: 'Private',
    linkedMemories: '{n} linked memories',
  };

  function localizeGraphLabels(graph) {
    for (const node of graph.nodes || []) {
      if (typeof node.label !== 'string') continue;
      for (const [zh, en] of NODE_LABEL_EN) {
        if (node.label.startsWith(`${zh} `)) {
          node.label = en + node.label.slice(zh.length);
          break;
        }
      }
    }
  }

  // ───────────────────────── 3D galaxy (embed-only mode) ─────────────────────────
  function setupGalaxy() {
    const canvas = $('#promo-nebula');
    const snapshot = window.NEBULA_GRAPH;
    if (!canvas || !snapshot || !snapshot.graph || typeof window.createNebulaGalaxy !== 'function') {
      const loading = $('#promo-loading');
      if (loading) loading.textContent = STR.graphFailed;
      return null;
    }
    const graph = snapshot.graph;
    if (IS_EN) localizeGraphLabels(graph);
    applyStats(graph);

    const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const compact = window.matchMedia && window.matchMedia('(max-width: 720px)').matches;
    const tablet = window.matchMedia && window.matchMedia('(max-width: 1020px)').matches;
    const viewOpts = compact
      ? { basePitch: 0.6, roll: -0.14, zoomFactor: 1.3, centerX: 0.5, centerY: 0.72 }
      : tablet
        ? { basePitch: 0.6, roll: -0.14, zoomFactor: 1.25, centerX: 0.52, centerY: 0.55 }
        : { basePitch: 0.6, roll: -0.14, zoomFactor: 1.42, centerX: 0.6, centerY: 0.52 };
    const nebula = window.createNebulaGalaxy({
      embed: true,
      canvas,
      tooltip: $('#promo-tooltip'),
      loading: $('#promo-loading'),
      spinSpeed: 0.38,
      autoSpin: !reduceMotion,
      labels: IS_EN ? TOOLTIP_LABELS_EN : undefined,
      ...viewOpts,
    });
    try {
      nebula.setData(graph);
      nebula.hideLoading();
    } catch (err) {
      nebula.showError(err && err.message ? err.message : String(err));
    }

    // Pause rendering while the hero galaxy is scrolled out of view.
    if (typeof IntersectionObserver !== 'undefined') {
      const io = new IntersectionObserver((entries) => {
        for (const entry of entries) nebula.setActive(entry.isIntersecting);
      }, { threshold: 0.02 });
      io.observe(canvas);
    }
    return nebula;
  }

  // ───────────────────────── galaxy interaction zone ─────────────────────────
  // The canvas covers the whole hero as a background, but only the right-hand hit zone
  // forwards pointer/wheel events to it. Entering/focusing that zone reveals the HUD;
  // leaving/blurring hides it.
  function setupGalaxyControl() {
    const hit = $('#promo-nebula-hit');
    const canvas = $('#promo-nebula');
    const hero = $('#top');
    if (!hit || !canvas || !hero) return;

    let dragging = false;
    const setFocused = (on) => hero.classList.toggle('galaxy-focused', on);
    const within = (x, y) => {
      const r = hit.getBoundingClientRect();
      return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    };
    const sendPointer = (type, e, extra = {}) => {
      canvas.dispatchEvent(new PointerEvent(type, {
        bubbles: false,
        cancelable: true,
        pointerId: e.pointerId,
        pointerType: e.pointerType,
        isPrimary: e.isPrimary,
        clientX: e.clientX,
        clientY: e.clientY,
        button: e.button,
        buttons: e.buttons,
        ...extra,
      }));
    };

    hit.addEventListener('pointerenter', (e) => {
      setFocused(true);
      sendPointer('pointermove', e);
    });
    hit.addEventListener('pointermove', (e) => {
      if (!dragging) setFocused(true);
      sendPointer('pointermove', e);
    });
    hit.addEventListener('pointerdown', (e) => {
      setFocused(true);
      sendPointer('pointerdown', e);
      if (e.button === 0) {
        dragging = true;
        try { hit.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      }
    });
    const finish = (e) => {
      sendPointer(e.type === 'pointercancel' ? 'pointercancel' : 'pointerup', e);
      dragging = false;
      try { hit.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
      if (!within(e.clientX, e.clientY)) {
        setFocused(false);
        sendPointer('pointerleave', e, { clientX: -9999, clientY: -9999 });
      }
    };
    hit.addEventListener('pointerup', finish);
    hit.addEventListener('pointercancel', finish);
    hit.addEventListener('pointerleave', (e) => {
      // Touch pointers leave right after pointerup; keep the HUD visible until the next tap elsewhere.
      if (dragging || e.pointerType === 'touch') return;
      setFocused(false);
      sendPointer('pointerleave', e, { clientX: -9999, clientY: -9999 });
    });
    hit.addEventListener('wheel', (e) => {
      e.preventDefault();
      setFocused(true);
      canvas.dispatchEvent(new WheelEvent('wheel', {
        bubbles: false,
        cancelable: true,
        deltaX: e.deltaX,
        deltaY: e.deltaY,
        deltaMode: e.deltaMode,
        clientX: e.clientX,
        clientY: e.clientY,
      }));
    }, { passive: false });
    hit.addEventListener('dblclick', (e) => {
      e.preventDefault();
      canvas.dispatchEvent(new MouseEvent('dblclick', { bubbles: false, cancelable: true, clientX: e.clientX, clientY: e.clientY }));
    });
    hit.addEventListener('focus', () => setFocused(true));
    hit.addEventListener('blur', () => { if (!dragging) setFocused(false); });
    document.addEventListener('pointerdown', (e) => {
      if (!hit.contains(e.target)) setFocused(false);
    }, true);
  }

  setupNav();
  setupCopy();
  setupGalaxy();
  setupGalaxyControl();
})();
