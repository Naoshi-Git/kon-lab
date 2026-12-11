/**
 * Kon-Lab Unified T3 UI Runtime Helpers
 * - Theme management (Light / Dark / System) persisted under `konlab-theme`
 * - Toast notifications
 * - Number stepper binding
 * - Sidebar toggle (desktop collapse + mobile drawer)
 */
(function (global) {
  'use strict';

  const THEME_KEY = 'konlab-theme';

  function resolveTheme(mode) {
    if (mode === 'light' || mode === 'dark') return mode;
    return global.matchMedia && global.matchMedia('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light';
  }

  function getSavedThemeMode() {
    try {
      return localStorage.getItem(THEME_KEY) || 'system';
    } catch (_) {
      return 'system';
    }
  }

  function applyTheme(mode) {
    const resolved = resolveTheme(mode);
    document.documentElement.setAttribute('data-theme', resolved);
    document.documentElement.setAttribute('data-theme-mode', mode);
    updateThemeButtons(resolved, mode);
    document.dispatchEvent(new CustomEvent('konlab:themechange', { detail: { theme: resolved, mode } }));
    return resolved;
  }

  function setTheme(mode) {
    try {
      localStorage.setItem(THEME_KEY, mode);
    } catch (_) {
      // ignore storage errors
    }
    return applyTheme(mode);
  }

  function toggleTheme() {
    const current = document.documentElement.getAttribute('data-theme') || resolveTheme(getSavedThemeMode());
    return setTheme(current === 'dark' ? 'light' : 'dark');
  }

  const SUN_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>';
  const MOON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>';

  function updateThemeButtons(resolved, mode) {
    document.querySelectorAll('[data-t3-theme-toggle]').forEach((btn) => {
      btn.setAttribute('aria-label', resolved === 'dark' ? 'ライトモードに切替' : 'ダークモードに切替');
      btn.setAttribute('title', resolved === 'dark' ? 'ライトモードに切替' : 'ダークモードに切替');
      const iconHost = btn.querySelector('[data-theme-icon]') || btn;
      iconHost.innerHTML = resolved === 'dark' ? SUN_SVG : MOON_SVG;
      const labelHost = btn.querySelector('[data-theme-label]');
      if (labelHost) {
        labelHost.textContent = resolved === 'dark' ? 'ライト' : 'ダーク';
      }
    });
    document.querySelectorAll('[data-t3-theme-seg]').forEach((seg) => {
      seg.querySelectorAll('[data-theme-val]').forEach((el) => {
        el.classList.toggle('active', el.getAttribute('data-theme-val') === mode);
      });
    });
  }

  function initTheme() {
    applyTheme(getSavedThemeMode());
    if (global.matchMedia) {
      const mq = global.matchMedia('(prefers-color-scheme: dark)');
      const onChange = () => {
        if (getSavedThemeMode() === 'system') applyTheme('system');
      };
      if (mq.addEventListener) mq.addEventListener('change', onChange);
    }
    document.addEventListener('click', (e) => {
      const toggleBtn = e.target.closest('[data-t3-theme-toggle]');
      if (toggleBtn) {
        toggleTheme();
        return;
      }
      const segBtn = e.target.closest('[data-t3-theme-seg] [data-theme-val]');
      if (segBtn) {
        setTheme(segBtn.getAttribute('data-theme-val'));
      }
    });
  }

  function showToast(message, type = 'info', duration = 2600) {
    let container = document.querySelector('.t3-toast-container');
    if (!container) {
      container = document.createElement('div');
      container.className = 't3-toast-container';
      document.body.appendChild(container);
    }
    const toast = document.createElement('div');
    toast.className = 't3-toast';
    toast.dataset.type = type;
    const dot = document.createElement('span');
    dot.className = 't3-toast-dot';
    const text = document.createElement('span');
    text.textContent = message;
    toast.appendChild(dot);
    toast.appendChild(text);
    container.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(6px)';
      toast.style.transition = 'opacity 0.16s ease, transform 0.16s ease';
      setTimeout(() => toast.remove(), 180);
    }, duration);
  }

  function initSteppers(root = document) {
    root.querySelectorAll('.t3-stepper').forEach((stepper) => {
      if (stepper.dataset.bound) return;
      stepper.dataset.bound = '1';
      const input = stepper.querySelector('input[type="number"]');
      const decBtn = stepper.querySelector('[data-step="-1"]');
      const incBtn = stepper.querySelector('[data-step="1"]');
      if (!input) return;

      const stepVal = (dir) => {
        const step = parseFloat(input.step) || 1;
        const min = input.min !== '' ? parseFloat(input.min) : -Infinity;
        const max = input.max !== '' ? parseFloat(input.max) : Infinity;
        const cur = parseFloat(input.value);
        const base = Number.isFinite(cur) ? cur : 0;
        const decimals = (String(step).split('.')[1] || '').length;
        const next = Math.min(max, Math.max(min, Number((base + dir * step).toFixed(decimals))));
        if (String(next) !== String(input.value)) {
          input.value = String(next);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
        }
      };

      if (decBtn) decBtn.addEventListener('click', () => stepVal(-1));
      if (incBtn) incBtn.addEventListener('click', () => stepVal(1));
    });
  }

  function initSidebarToggle() {
    const sidebar = document.querySelector('.t3-sidebar');
    if (!sidebar) return;
    let backdrop = document.querySelector('.t3-sidebar-backdrop');
    if (!backdrop) {
      backdrop = document.createElement('div');
      backdrop.className = 't3-sidebar-backdrop';
      document.body.appendChild(backdrop);
    }

    const isMobile = () => global.innerWidth <= 860;
    const toggle = () => {
      if (isMobile()) {
        const open = sidebar.classList.toggle('mobile-open');
        backdrop.classList.toggle('visible', open);
      } else {
        sidebar.classList.toggle('collapsed');
      }
      global.dispatchEvent(new Event('resize'));
    };
    const closeMobile = () => {
      sidebar.classList.remove('mobile-open');
      backdrop.classList.remove('visible');
    };

    document.querySelectorAll('[data-t3-sidebar-toggle]').forEach((btn) => {
      btn.addEventListener('click', toggle);
    });
    backdrop.addEventListener('click', closeMobile);
  }

  function initWindowDropOverlay(onDropFiles) {
    let overlay = document.querySelector('.t3-drop-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.className = 't3-drop-overlay';
      overlay.innerHTML =
        '<div class="t3-drop-pill">' +
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>' +
        '<span>ファイルをドロップして読み込む</span>' +
        '</div>';
      document.body.appendChild(overlay);
    }

    let dragCounter = 0;
    window.addEventListener('dragenter', (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
      e.preventDefault();
      dragCounter++;
      overlay.classList.add('visible');
    });
    window.addEventListener('dragover', (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
      e.preventDefault();
    });
    window.addEventListener('dragleave', (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
      dragCounter = Math.max(0, dragCounter - 1);
      if (dragCounter === 0) overlay.classList.remove('visible');
    });
    window.addEventListener('drop', (e) => {
      dragCounter = 0;
      overlay.classList.remove('visible');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        e.preventDefault();
        if (typeof onDropFiles === 'function') onDropFiles(e.dataTransfer.files);
      }
    });
  }

  function boot() {
    initTheme();
    initSteppers();
    initSidebarToggle();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  global.KonLabT3 = {
    applyTheme,
    setTheme,
    toggleTheme,
    getSavedThemeMode,
    showToast,
    initSteppers,
    initWindowDropOverlay
  };
})(window);
