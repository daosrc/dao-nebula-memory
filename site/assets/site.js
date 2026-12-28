(() => {
  'use strict';

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  // ───────────────────────── mobile navigation ─────────────────────────
  function setupNav() {
    const toggle = $('#nav-toggle');
    const nav = $('#primary-nav');
    if (!toggle || !nav) return;
    const setOpen = (open) => {
      nav.classList.toggle('open', open);
      toggle.setAttribute('aria-expanded', String(open));
      toggle.setAttribute('aria-label', open ? '收起导航' : '展开导航');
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
      btn.textContent = ok ? '已复制 ✓' : '复制失败';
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

  // ───────────────────────── 3D galaxy (embed-only mode) ─────────────────────────
  function setupGalaxy() {
    const canvas = $('#promo-nebula');
    const snapshot = window.NEBULA_GRAPH;
    if (!canvas || !snapshot || !snapshot.graph || typeof window.createNebulaGalaxy !== 'function') {
      const loading = $('#promo-loading');
      if (loading) loading.textContent = '星云数据加载失败';
      return null;
    }
    const graph = snapshot.graph;
    applyStats(graph);

    const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const nebula = window.createNebulaGalaxy({
      embed: true,
      canvas,
      tooltip: $('#promo-tooltip'),
      loading: $('#promo-loading'),
      spinSpeed: 0.38,
      autoSpin: !reduceMotion,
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

  setupNav();
  setupCopy();
  setupGalaxy();
})();
