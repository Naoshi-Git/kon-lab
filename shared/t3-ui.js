/**
 * Web Tools Unified T3 UI Runtime v2.2.0
 * - Theme management (Light / Dark / System) persisted under `konlab-theme`
 * - Resizable left sidebar (`t3-sidebar-width`) & docked right drawer (`t3-right-drawer-width`)
 * - Compact floating tool settings popover (`data-t3-popover-toggle`) with dynamic right-drawer inset
 * - Docked right side tab drawer (`data-t3-drawer-toggle` + `data-t3-tabs`)
 * - Unified `?` beginner help tooltip system (`[data-t3-help]`)
 * - Built-in T3 Settings Modal (theme, IndexedDB cache management, sidebar reset, version & copyright)
 * - IndexedDB + LRU memory cache (`KonLabT3.Cache`, `KonLabT3.createLRUMap`)
 * - Toast notifications, number steppers, full-window drag & drop overlay
 */
(function (global) {
  'use strict';

  const SUITE_VERSION = '2.2.0';
  const COPYRIGHT = '© 2026 Naoshi';
  const THEME_KEY = 'konlab-theme';
  const SIDEBAR_W_KEY = 't3-sidebar-width';
  const RIGHT_DRAWER_W_KEY = 't3-right-drawer-width';
  const CACHE_ENABLED_KEY = 't3-cache-enabled';

  const SUN_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>';
  const MOON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>';
  const MONITOR_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/></svg>';

  /* ========================================================================
     Theme Management
     ======================================================================== */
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

  function cycleTheme() {
    const mode = getSavedThemeMode();
    const next = mode === 'light' ? 'dark' : mode === 'dark' ? 'system' : 'light';
    setTheme(next);
    const labels = { light: 'ライト', dark: 'ダーク', system: 'システム連動' };
    showToast(`テーマ: ${labels[next]}`, 'info', 1600);
    return next;
  }

  function updateThemeButtons(resolved, mode) {
    document.querySelectorAll('[data-t3-theme-toggle]').forEach((btn) => {
      btn.setAttribute('aria-label', resolved === 'dark' ? 'ライトモードに切替' : 'ダークモードに切替');
      btn.setAttribute('title', resolved === 'dark' ? 'ライトモードに切替' : 'ダークモードに切替');
      const iconHost = btn.querySelector('[data-theme-icon]') || btn;
      iconHost.innerHTML = resolved === 'dark' ? SUN_SVG : MOON_SVG;
    });
    document.querySelectorAll('[data-t3-theme-cycle]').forEach((btn) => {
      const tip = mode === 'light' ? 'テーマ: ライト（クリックでダーク）'
        : mode === 'dark' ? 'テーマ: ダーク（クリックで自動）'
        : 'テーマ: 自動（クリックでライト）';
      btn.setAttribute('aria-label', tip);
      btn.setAttribute('title', tip);
      const iconHost = btn.querySelector('[data-theme-icon]') || btn;
      iconHost.innerHTML = mode === 'light' ? SUN_SVG : mode === 'dark' ? MOON_SVG : MONITOR_SVG;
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
      if (e.target.closest('[data-t3-theme-toggle]')) {
        toggleTheme();
        return;
      }
      if (e.target.closest('[data-t3-theme-cycle]')) {
        cycleTheme();
        return;
      }
      const segBtn = e.target.closest('[data-t3-theme-seg] [data-theme-val]');
      if (segBtn) {
        setTheme(segBtn.getAttribute('data-theme-val'));
      }
    });
  }

  /* ========================================================================
     IndexedDB + LRU Memory Cache
     ======================================================================== */
  const IDB_NAME = 'webtools-cache-v1';
  const IDB_STORE = 'entries';
  const MAX_CACHE_BYTES = 80 * 1024 * 1024; // 80 MB soft cap

  function isCacheEnabled() {
    try {
      const v = localStorage.getItem(CACHE_ENABLED_KEY);
      return v === null ? true : v === '1';
    } catch (_) {
      return true;
    }
  }

  function setCacheEnabled(enabled) {
    try {
      localStorage.setItem(CACHE_ENABLED_KEY, enabled ? '1' : '0');
    } catch (_) {
      // ignore
    }
    document.dispatchEvent(new CustomEvent('konlab:cachetoggle', { detail: { enabled: !!enabled } }));
  }

  let dbPromise = null;
  function openDB() {
    if (dbPromise) return dbPromise;
    if (!global.indexedDB) return Promise.resolve(null);
    dbPromise = new Promise((resolve) => {
      try {
        const req = global.indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE, { keyPath: 'key' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (_) {
        resolve(null);
      }
    });
    return dbPromise;
  }

  function estimateSize(value) {
    if (value == null) return 0;
    if (value instanceof Blob) return value.size;
    if (value instanceof ArrayBuffer) return value.byteLength;
    if (ArrayBuffer.isView(value)) return value.byteLength;
    try {
      return new Blob([JSON.stringify(value)]).size;
    } catch (_) {
      return 1024;
    }
  }

  const Cache = {
    isEnabled: isCacheEnabled,
    setEnabled: setCacheEnabled,

    async get(key) {
      if (!isCacheEnabled()) return null;
      const db = await openDB();
      if (!db) return null;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, 'readonly');
          const req = tx.objectStore(IDB_STORE).get(key);
          req.onsuccess = () => resolve(req.result ? req.result.value : null);
          req.onerror = () => resolve(null);
        } catch (_) {
          resolve(null);
        }
      });
    },

    async set(key, value, opts = {}) {
      if (!isCacheEnabled()) return false;
      const db = await openDB();
      if (!db) return false;
      const size = typeof opts.sizeBytes === 'number' ? opts.sizeBytes : estimateSize(value);
      if (size > MAX_CACHE_BYTES) return false;
      const record = { key, value, size, updatedAt: Date.now() };
      const ok = await new Promise((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, 'readwrite');
          tx.objectStore(IDB_STORE).put(record);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
        } catch (_) {
          resolve(false);
        }
      });
      if (ok) await Cache._evictIfNeeded();
      return ok;
    },

    async del(key) {
      const db = await openDB();
      if (!db) return false;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, 'readwrite');
          tx.objectStore(IDB_STORE).delete(key);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
        } catch (_) {
          resolve(false);
        }
      });
    },

    async clear() {
      const db = await openDB();
      if (!db) return false;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, 'readwrite');
          tx.objectStore(IDB_STORE).clear();
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
        } catch (_) {
          resolve(false);
        }
      });
    },

    async getStats() {
      const db = await openDB();
      if (!db) return { count: 0, totalBytes: 0 };
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, 'readonly');
          const req = tx.objectStore(IDB_STORE).getAll();
          req.onsuccess = () => {
            const rows = req.result || [];
            const totalBytes = rows.reduce((s, r) => s + (r.size || 0), 0);
            resolve({ count: rows.length, totalBytes });
          };
          req.onerror = () => resolve({ count: 0, totalBytes: 0 });
        } catch (_) {
          resolve({ count: 0, totalBytes: 0 });
        }
      });
    },

    async _evictIfNeeded() {
      const db = await openDB();
      if (!db) return;
      const rows = await new Promise((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, 'readonly');
          const req = tx.objectStore(IDB_STORE).getAll();
          req.onsuccess = () => resolve(req.result || []);
          req.onerror = () => resolve([]);
        } catch (_) {
          resolve([]);
        }
      });
      let total = rows.reduce((s, r) => s + (r.size || 0), 0);
      if (total <= MAX_CACHE_BYTES) return;
      rows.sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
      const toDelete = [];
      for (const r of rows) {
        if (total <= MAX_CACHE_BYTES * 0.8) break;
        toDelete.push(r.key);
        total -= r.size || 0;
      }
      if (!toDelete.length) return;
      await new Promise((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, 'readwrite');
          const store = tx.objectStore(IDB_STORE);
          toDelete.forEach((k) => store.delete(k));
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch (_) {
          resolve();
        }
      });
    }
  };

  function createLRUMap(maxEntries = 32, onEvict = null) {
    const map = new Map();
    return {
      get(key) {
        if (!map.has(key)) return undefined;
        const val = map.get(key);
        map.delete(key);
        map.set(key, val);
        return val;
      },
      set(key, val) {
        if (map.has(key)) {
          map.delete(key);
        } else if (map.size >= maxEntries) {
          const oldestKey = map.keys().next().value;
          const oldestVal = map.get(oldestKey);
          map.delete(oldestKey);
          if (typeof onEvict === 'function') onEvict(oldestKey, oldestVal);
        }
        map.set(key, val);
      },
      has(key) {
        return map.has(key);
      },
      delete(key) {
        if (!map.has(key)) return false;
        const val = map.get(key);
        const ok = map.delete(key);
        if (ok && typeof onEvict === 'function') onEvict(key, val);
        return ok;
      },
      clear() {
        if (typeof onEvict === 'function') {
          map.forEach((v, k) => onEvict(k, v));
        }
        map.clear();
      },
      get size() {
        return map.size;
      }
    };
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return '0 B';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  /* ========================================================================
     Toasts & Steppers
     ======================================================================== */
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

  /* ========================================================================
     Sidebar Toggle + Drag Resize
     ======================================================================== */
  function setSidebarWidth(px) {
    const clamped = Math.min(400, Math.max(192, Math.round(px)));
    document.documentElement.style.setProperty('--t3-sidebar-w', `${clamped}px`);
    try {
      localStorage.setItem(SIDEBAR_W_KEY, String(clamped));
    } catch (_) {
      // ignore
    }
    global.dispatchEvent(new Event('resize'));
  }

  function resetSidebarWidth() {
    document.documentElement.style.setProperty('--t3-sidebar-w', '248px');
    try {
      localStorage.removeItem(SIDEBAR_W_KEY);
    } catch (_) {
      // ignore
    }
    const sidebar = document.querySelector('.t3-sidebar');
    if (sidebar) sidebar.classList.remove('collapsed');
    global.dispatchEvent(new Event('resize'));
  }

  function initSidebarToggleAndResize() {
    const sidebar = document.querySelector('.t3-sidebar');
    if (!sidebar) return;

    try {
      const saved = parseInt(localStorage.getItem(SIDEBAR_W_KEY) || '', 10);
      if (Number.isFinite(saved) && saved >= 192 && saved <= 400) {
        document.documentElement.style.setProperty('--t3-sidebar-w', `${saved}px`);
      }
    } catch (_) {
      // ignore
    }

    let resizer = sidebar.querySelector('.t3-sidebar-resizer');
    if (!resizer) {
      resizer = document.createElement('div');
      resizer.className = 't3-sidebar-resizer';
      resizer.setAttribute('role', 'separator');
      resizer.setAttribute('aria-orientation', 'vertical');
      resizer.setAttribute('title', 'ドラッグで幅を変更（ダブルクリックでリセット）');
      sidebar.appendChild(resizer);
    }

    let dragging = false;
    let startX = 0;
    let startW = 248;

    resizer.addEventListener('pointerdown', (e) => {
      if (global.innerWidth <= 860) return;
      dragging = true;
      startX = e.clientX;
      startW = sidebar.getBoundingClientRect().width;
      sidebar.classList.add('resizing');
      document.body.style.cursor = 'col-resize';
      resizer.setPointerCapture(e.pointerId);
      e.preventDefault();
    });

    resizer.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const nextW = startW + (e.clientX - startX);
      if (nextW < 130) {
        sidebar.classList.add('collapsed');
        return;
      }
      sidebar.classList.remove('collapsed');
      const clamped = Math.min(400, Math.max(192, Math.round(nextW)));
      document.documentElement.style.setProperty('--t3-sidebar-w', `${clamped}px`);
    });

    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      sidebar.classList.remove('resizing');
      document.body.style.cursor = '';
      if (!sidebar.classList.contains('collapsed')) {
        const w = Math.round(sidebar.getBoundingClientRect().width);
        if (w >= 192 && w <= 400) setSidebarWidth(w);
      } else {
        global.dispatchEvent(new Event('resize'));
      }
    };

    resizer.addEventListener('pointerup', endDrag);
    resizer.addEventListener('pointercancel', endDrag);
    resizer.addEventListener('dblclick', () => {
      resetSidebarWidth();
      showToast('サイドバー幅をリセットしました', 'info', 1600);
    });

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

  /* ========================================================================
     Floating Settings Popover & Docked Right Side Tab Drawer
     ======================================================================== */
  function getDrawerTargetWidth(drawer) {
    if (!drawer) return 304;
    const cs = getComputedStyle(drawer);
    const rawVar = cs.getPropertyValue('--t3-right-drawer-w').trim();
    const parsedVar = parseInt(rawVar, 10);
    if (Number.isFinite(parsedVar) && parsedVar >= 240 && parsedVar <= 440) {
      return parsedVar;
    }
    const rectW = Math.round(drawer.getBoundingClientRect().width);
    if (rectW >= 240 && rectW <= 440) return rectW;
    return 304;
  }

  function syncPopoverRightOffset(opts) {
    const drawer = document.querySelector('.t3-right-drawer');
    if (!drawer || drawer.classList.contains('collapsed') || global.innerWidth <= 960) {
      document.documentElement.style.setProperty('--t3-popover-right', '14px');
      return;
    }
    const preferRect = opts && opts.preferRect;
    let drawerW = getDrawerTargetWidth(drawer);
    if (preferRect) {
      const rectW = Math.round(drawer.getBoundingClientRect().width);
      if (rectW >= 240) drawerW = rectW;
    }
    const maxOffset = Math.max(14, global.innerWidth - 260);
    const rightPx = Math.min(drawerW + 14, maxOffset);
    document.documentElement.style.setProperty('--t3-popover-right', `${rightPx}px`);
  }

  function initPopoversAndDrawers() {
    const closeAllPopovers = () => {
      document.querySelectorAll('.t3-floating-popover.open').forEach((p) => {
        p.classList.remove('open');
        const toggleBtn = document.querySelector(`[data-t3-popover-toggle="${p.id}"]`);
        if (toggleBtn) {
          toggleBtn.classList.remove('active');
          toggleBtn.setAttribute('aria-expanded', 'false');
        }
      });
    };

    const collapseAllDrawers = () => {
      document.querySelectorAll('.t3-right-drawer:not(.collapsed)').forEach((d) => {
        d.classList.add('collapsed');
        const toggleBtn = document.querySelector(`[data-t3-drawer-toggle="${d.id}"]`);
        if (toggleBtn) {
          toggleBtn.classList.remove('active');
          toggleBtn.setAttribute('aria-expanded', 'false');
        }
      });
    };

    try {
      const saved = parseInt(localStorage.getItem(RIGHT_DRAWER_W_KEY) || '', 10);
      if (Number.isFinite(saved) && saved >= 240 && saved <= 440) {
        document.documentElement.style.setProperty('--t3-right-drawer-w', `${saved}px`);
        document.querySelectorAll('.t3-right-drawer').forEach((d) => {
          d.style.setProperty('--t3-right-drawer-w', `${saved}px`);
        });
      }
    } catch (_) {
      // ignore
    }

    // Popover toggles
    document.querySelectorAll('[data-t3-popover-toggle]').forEach((btn) => {
      const targetId = btn.getAttribute('data-t3-popover-toggle');
      const pop = document.getElementById(targetId);
      if (!pop) return;
      const syncBtn = () => {
        const isOpen = pop.classList.contains('open');
        btn.classList.toggle('active', isOpen);
        btn.setAttribute('aria-expanded', String(isOpen));
      };
      syncBtn();
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const willOpen = !pop.classList.contains('open');
        if (willOpen && global.innerWidth <= 960) {
          collapseAllDrawers();
        }
        syncPopoverRightOffset();
        pop.classList.toggle('open', willOpen);
        syncBtn();
      });
      pop.querySelectorAll('[data-t3-popover-close]').forEach((closeBtn) => {
        closeBtn.addEventListener('click', () => {
          pop.classList.remove('open');
          syncBtn();
        });
      });
    });

    // Right drawer toggles & resizers
    document.querySelectorAll('[data-t3-drawer-toggle]').forEach((btn) => {
      const targetId = btn.getAttribute('data-t3-drawer-toggle');
      const drawer = document.getElementById(targetId);
      if (!drawer) return;
      const syncBtn = () => {
        const isOpen = !drawer.classList.contains('collapsed');
        btn.classList.toggle('active', isOpen);
        btn.setAttribute('aria-expanded', String(isOpen));
        syncPopoverRightOffset();
      };
      syncBtn();
      btn.addEventListener('click', () => {
        const willOpen = drawer.classList.contains('collapsed');
        if (willOpen && global.innerWidth <= 960) {
          closeAllPopovers();
        }
        drawer.classList.toggle('collapsed', !willOpen);
        syncBtn();
        global.dispatchEvent(new Event('resize'));
      });
      drawer.querySelectorAll('[data-t3-drawer-close]').forEach((closeBtn) => {
        closeBtn.addEventListener('click', () => {
          drawer.classList.add('collapsed');
          syncBtn();
          global.dispatchEvent(new Event('resize'));
        });
      });

      drawer.addEventListener('transitionend', (e) => {
        if (e.target === drawer && e.propertyName === 'width') {
          syncPopoverRightOffset({ preferRect: true });
        }
      });

      if (typeof ResizeObserver === 'function') {
        const ro = new ResizeObserver(() => {
          if (!drawer.classList.contains('collapsed') && !drawer.classList.contains('resizing')) {
            const w = Math.round(drawer.getBoundingClientRect().width);
            const target = getDrawerTargetWidth(drawer);
            if (Math.abs(w - target) <= 2) {
              syncPopoverRightOffset({ preferRect: true });
            }
          }
        });
        ro.observe(drawer);
      }

      let resizer = drawer.querySelector('.t3-right-drawer-resizer');
      if (!resizer) {
        resizer = document.createElement('div');
        resizer.className = 't3-right-drawer-resizer';
        resizer.setAttribute('title', 'ドラッグでパネル幅を変更');
        drawer.appendChild(resizer);
      }
      let dragging = false;
      let startX = 0;
      let startW = 304;
      resizer.addEventListener('pointerdown', (e) => {
        if (global.innerWidth <= 960) return;
        dragging = true;
        startX = e.clientX;
        startW = drawer.getBoundingClientRect().width;
        drawer.classList.add('resizing');
        document.body.classList.add('t3-drawer-resizing');
        document.body.style.cursor = 'col-resize';
        resizer.setPointerCapture(e.pointerId);
        e.preventDefault();
      });
      resizer.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        const nextW = Math.min(440, Math.max(240, Math.round(startW + (startX - e.clientX))));
        document.documentElement.style.setProperty('--t3-right-drawer-w', `${nextW}px`);
        drawer.style.setProperty('--t3-right-drawer-w', `${nextW}px`);
        syncPopoverRightOffset();
      });
      const stopDrag = () => {
        if (!dragging) return;
        dragging = false;
        drawer.classList.remove('resizing');
        document.body.classList.remove('t3-drawer-resizing');
        document.body.style.cursor = '';
        const w = Math.round(drawer.getBoundingClientRect().width);
        try {
          localStorage.setItem(RIGHT_DRAWER_W_KEY, String(w));
        } catch (_) {
          // ignore
        }
        syncPopoverRightOffset({ preferRect: true });
        global.dispatchEvent(new Event('resize'));
      };
      resizer.addEventListener('pointerup', stopDrag);
      resizer.addEventListener('pointercancel', stopDrag);
    });

    // Segmented tab switching inside drawers
    document.querySelectorAll('[data-t3-tabs]').forEach((tabBar) => {
      const container = tabBar.closest('.t3-right-drawer') || document;
      tabBar.querySelectorAll('[data-tab-target]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const targetId = btn.getAttribute('data-tab-target');
          tabBar.querySelectorAll('[data-tab-target]').forEach((b) => b.classList.toggle('active', b === btn));
          container.querySelectorAll('.t3-tab-pane').forEach((pane) => {
            pane.classList.toggle('active', pane.id === targetId);
          });
        });
      });
    });

    global.addEventListener('resize', syncPopoverRightOffset);
    syncPopoverRightOffset();

    // Close popovers / modal / help tooltip on Esc
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        hideHelpTooltip();
        document.querySelectorAll('.t3-floating-popover.open').forEach((pop) => {
          pop.classList.remove('open');
          const btn = document.querySelector(`[data-t3-popover-toggle="${pop.id}"]`);
          if (btn) {
            btn.classList.remove('active');
            btn.setAttribute('aria-expanded', 'false');
          }
        });
        const modal = document.getElementById('t3GlobalSettingsModal');
        if (modal && modal.classList.contains('open')) {
          modal.classList.remove('open');
        }
      }
    });
  }

  /* ========================================================================
     Unified `?` Beginner Help Tooltip System (`[data-t3-help]`)
     ======================================================================== */
  let helpTooltipEl = null;
  let activeHelpAnchor = null;
  let helpPinned = false;

  function ensureHelpTooltip() {
    if (helpTooltipEl) return helpTooltipEl;
    helpTooltipEl = document.createElement('div');
    helpTooltipEl.className = 't3-help-tooltip';
    helpTooltipEl.setAttribute('role', 'tooltip');
    helpTooltipEl.innerHTML =
      '<div class="t3-help-tooltip-title"></div>' +
      '<div class="t3-help-tooltip-body"></div>';
    document.body.appendChild(helpTooltipEl);
    return helpTooltipEl;
  }

  function positionHelpTooltip(anchor) {
    const tip = ensureHelpTooltip();
    const rect = anchor.getBoundingClientRect();
    const pad = 10;
    const vw = global.innerWidth;
    const vh = global.innerHeight;

    tip.style.left = '-9999px';
    tip.style.top = '-9999px';
    tip.classList.add('open');

    const tipRect = tip.getBoundingClientRect();
    let left = rect.left + rect.width / 2 - tipRect.width / 2;
    left = Math.max(pad, Math.min(vw - tipRect.width - pad, left));

    let top = rect.bottom + 8;
    if (top + tipRect.height + pad > vh) {
      top = rect.top - tipRect.height - 8;
    }
    if (top < pad) {
      top = pad;
    }

    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
  }

  function showHelpTooltip(anchor, pinned = false) {
    if (!anchor) return;
    const text = anchor.getAttribute('data-t3-help');
    if (!text) return;
    const title = anchor.getAttribute('data-t3-help-title') || '';
    const tip = ensureHelpTooltip();
    const titleEl = tip.querySelector('.t3-help-tooltip-title');
    const bodyEl = tip.querySelector('.t3-help-tooltip-body');

    if (activeHelpAnchor && activeHelpAnchor !== anchor) {
      activeHelpAnchor.setAttribute('aria-expanded', 'false');
    }
    activeHelpAnchor = anchor;
    helpPinned = pinned;
    anchor.setAttribute('aria-expanded', 'true');

    if (title) {
      titleEl.textContent = title;
      titleEl.style.display = 'block';
    } else {
      titleEl.textContent = '';
      titleEl.style.display = 'none';
    }
    bodyEl.textContent = text;
    positionHelpTooltip(anchor);
  }

  function hideHelpTooltip() {
    if (activeHelpAnchor) {
      activeHelpAnchor.setAttribute('aria-expanded', 'false');
    }
    activeHelpAnchor = null;
    helpPinned = false;
    if (helpTooltipEl) {
      helpTooltipEl.classList.remove('open');
    }
  }

  function initHelpTooltips() {
    document.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-t3-help]');
      if (btn) {
        e.preventDefault();
        e.stopPropagation();
        if (activeHelpAnchor === btn && helpPinned) {
          hideHelpTooltip();
        } else {
          showHelpTooltip(btn, true);
        }
        return;
      }
      if (activeHelpAnchor) {
        hideHelpTooltip();
      }
    });

    document.addEventListener('mouseover', (e) => {
      const btn = e.target.closest('[data-t3-help]');
      if (!btn || helpPinned) return;
      showHelpTooltip(btn, false);
    });

    document.addEventListener('mouseout', (e) => {
      const btn = e.target.closest('[data-t3-help]');
      if (!btn || helpPinned) return;
      if (!btn.contains(e.relatedTarget)) {
        hideHelpTooltip();
      }
    });

    document.addEventListener('focusin', (e) => {
      const btn = e.target.closest('[data-t3-help]');
      if (!btn || helpPinned) return;
      showHelpTooltip(btn, false);
    });

    document.addEventListener('focusout', (e) => {
      const btn = e.target.closest('[data-t3-help]');
      if (!btn || helpPinned) return;
      hideHelpTooltip();
    });

    document.addEventListener('scroll', () => {
      if (activeHelpAnchor) positionHelpTooltip(activeHelpAnchor);
    }, true);

    global.addEventListener('resize', () => {
      if (activeHelpAnchor) positionHelpTooltip(activeHelpAnchor);
    });
  }

  /* ========================================================================
     Built-in Global T3 Settings Modal
     ======================================================================== */
  function ensureSettingsModal() {
    let backdrop = document.getElementById('t3GlobalSettingsModal');
    if (backdrop) return backdrop;

    const appName = document.body.dataset.appName || 'Web Tools';
    const appVer = document.body.dataset.appVersion || SUITE_VERSION;

    backdrop = document.createElement('div');
    backdrop.id = 't3GlobalSettingsModal';
    backdrop.className = 't3-modal-backdrop';
    backdrop.innerHTML = `
      <div class="t3-modal" role="dialog" aria-modal="true" aria-labelledby="t3SettingsModalTitle">
        <div class="t3-modal-head">
          <h2 class="t3-modal-title" id="t3SettingsModalTitle">設定</h2>
          <button type="button" class="t3-icon-btn" data-t3-close-settings aria-label="閉じる">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
          </button>
        </div>
        <div class="t3-modal-body">
          <div class="t3-card">
            <div class="t3-setting-row-inline">
              <div class="t3-setting-info">
                <div class="t3-setting-label">外観テーマ</div>
                <div class="t3-setting-desc">ライト・ダーク・システム連動を切り替えます</div>
              </div>
              <div class="t3-setting-ctrl">
                <div class="t3-segmented" data-t3-theme-seg>
                  <button type="button" class="t3-seg-btn" data-theme-val="light">ライト</button>
                  <button type="button" class="t3-seg-btn" data-theme-val="dark">ダーク</button>
                  <button type="button" class="t3-seg-btn" data-theme-val="system">自動</button>
                </div>
              </div>
            </div>
            <div class="t3-setting-row-inline">
              <div class="t3-setting-info">
                <div class="t3-setting-label">サイドバー幅</div>
                <div class="t3-setting-desc">ドラッグで変更した幅を既定値（248px）に戻します</div>
              </div>
              <div class="t3-setting-ctrl">
                <button type="button" class="t3-btn t3-btn-sm" id="t3ResetSidebarBtn">リセット</button>
              </div>
            </div>
          </div>

          <div class="t3-card">
            <div class="t3-setting-row-inline">
              <div class="t3-setting-info">
                <div class="t3-setting-label">ローカルキャッシュ保管</div>
                <div class="t3-setting-desc">作業中の設定・セッションを IndexedDB に自動保存して高速復元します</div>
              </div>
              <div class="t3-setting-ctrl">
                <label class="t3-switch">
                  <input type="checkbox" id="t3CacheEnabledToggle">
                  <span class="t3-switch-track"></span>
                </label>
              </div>
            </div>
            <div class="t3-setting-row-inline">
              <div class="t3-setting-info">
                <div class="t3-setting-label">キャッシュ使用量</div>
                <div class="t3-setting-desc" id="t3CacheStatsText">計測中...</div>
              </div>
              <div class="t3-setting-ctrl">
                <button type="button" class="t3-btn t3-btn-sm t3-btn-danger" id="t3ClearCacheBtn">クリア</button>
              </div>
            </div>
          </div>

          <div class="t3-card">
            <div class="t3-setting-row-inline">
              <div class="t3-setting-info">
                <div class="t3-setting-label">バージョン</div>
                <div class="t3-setting-desc">${appName}</div>
              </div>
              <div class="t3-setting-ctrl">
                <span class="t3-badge">v${appVer}</span>
                <span class="t3-badge t3-badge-accent">Suite v${SUITE_VERSION}</span>
              </div>
            </div>
          </div>
        </div>
        <div class="t3-modal-foot">
          <span class="t3-copyright">${COPYRIGHT}</span>
          <button type="button" class="t3-btn t3-btn-sm" data-t3-close-settings>閉じる</button>
        </div>
      </div>
    `;
    document.body.appendChild(backdrop);

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop || e.target.closest('[data-t3-close-settings]')) {
        backdrop.classList.remove('open');
      }
    });

    const resetBtn = backdrop.querySelector('#t3ResetSidebarBtn');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        resetSidebarWidth();
        showToast('サイドバー幅をリセットしました', 'info', 1800);
      });
    }

    const cacheToggle = backdrop.querySelector('#t3CacheEnabledToggle');
    if (cacheToggle) {
      cacheToggle.checked = isCacheEnabled();
      cacheToggle.addEventListener('change', () => {
        setCacheEnabled(cacheToggle.checked);
        showToast(cacheToggle.checked ? 'キャッシュ保管を有効化しました' : 'キャッシュ保管を無効化しました', 'info');
      });
    }

    const clearBtn = backdrop.querySelector('#t3ClearCacheBtn');
    if (clearBtn) {
      clearBtn.addEventListener('click', async () => {
        await Cache.clear();
        await refreshCacheStats();
        showToast('ローカルキャッシュをクリアしました', 'success');
      });
    }

    updateThemeButtons(
      document.documentElement.getAttribute('data-theme') || resolveTheme(getSavedThemeMode()),
      getSavedThemeMode()
    );
    return backdrop;
  }

  async function refreshCacheStats() {
    const el = document.getElementById('t3CacheStatsText');
    if (!el) return;
    const stats = await Cache.getStats();
    el.textContent = `${stats.count} 件 · ${formatBytes(stats.totalBytes)} / 80 MB`;
  }

  async function openSettingsModal() {
    const backdrop = ensureSettingsModal();
    const toggle = backdrop.querySelector('#t3CacheEnabledToggle');
    if (toggle) toggle.checked = isCacheEnabled();
    backdrop.classList.add('open');
    await refreshCacheStats();
  }

  function initSettingsTriggers() {
    document.addEventListener('click', (e) => {
      if (e.target.closest('[data-t3-open-settings]')) {
        openSettingsModal();
      }
    });
  }

  /* ========================================================================
     Full-Window Drag & Drop Overlay
     ======================================================================== */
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
    initSidebarToggleAndResize();
    initPopoversAndDrawers();
    initHelpTooltips();
    initSettingsTriggers();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  global.KonLabT3 = {
    VERSION: SUITE_VERSION,
    COPYRIGHT,
    applyTheme,
    setTheme,
    toggleTheme,
    cycleTheme,
    getSavedThemeMode,
    showToast,
    initSteppers,
    initWindowDropOverlay,
    openSettingsModal,
    setSidebarWidth,
    resetSidebarWidth,
    syncPopoverRightOffset,
    showHelpTooltip,
    hideHelpTooltip,
    Cache,
    createLRUMap,
    formatBytes
  };
})(window);
