/**
 * A3 Mix & Auto-Rotate Layout Generator v2.2.0
 * - LRU page bitmap cache (max 256 entries) + eager Sheet-1 & lazy off-screen rendering
 * - Settings persistence in localStorage (`a3pdf-settings-v2`)
 * - Last-file ArrayBuffer cache & auto-restore via KonLabT3.Cache (`a3pdf-last-file`, <= 25 MB)
 * - Per-page A3 full-sheet toggle with automatic ghost-blank padding & auto-90° rotation
 * - Margin, 2-up gap, page range filter, center divider toggle
 * - Docked right drawer sheet list jump & export summary
 * - Vector-preserving A3 PDF export & high-quality print via pdf-lib
 */
(function () {
  'use strict';

  const PRESET_STORAGE_KEY = 'a3PrintPresets';
  const SETTINGS_STORAGE_KEY = 'a3pdf-settings-v2';
  const LAST_FILE_CACHE_KEY = 'a3pdf-last-file';
  const MAX_PDF_CACHE_BYTES = 25 * 1024 * 1024; // 25 MB

  const PDFJS_CDN_BASE = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174';
  const PREVIEW_MAX_WIDTH = 800;
  const PREVIEW_MAX_SCALE = 1.5;
  const PREVIEW_CACHE_TAG = `w${PREVIEW_MAX_WIDTH}_s${PREVIEW_MAX_SCALE}`;
  const DECODE_CONCURRENCY = 3;
  const INITIAL_EAGER_PAGES = 16;

  // State
  let currentFileName = '';
  let currentFileSize = 0;
  let currentPdfBuffer = null;
  let originalPdfDoc = null;
  let pageMapping = []; // { type: 'page', pageIndex, originalOrder, isA3Full } | { type: 'blank' }
  let deletedPages = []; // { pageIndex, originalOrder, isA3Full }

  let a3Orientation = 'Landscape';
  let globalScale = 1.0;
  let globalPaddingMm = 0;
  let cellGapMm = 0;
  let dividerEnabled = false;
  let pageRangeStr = '';
  let uiZoom = 1.0;
  let cacheStatusText = '待機中';

  // LRU Bitmap Cache & Render Lifecycle
  const activeBlobUrls = new Set();
  const pageBitmapCache = (window.KonLabT3 && typeof window.KonLabT3.createLRUMap === 'function')
    ? window.KonLabT3.createLRUMap(256, (_, entry) => {
        if (entry && entry.url) {
          URL.revokeObjectURL(entry.url);
          activeBlobUrls.delete(entry.url);
        }
      })
    : new Map();
  const inFlightRenders = new Map();
  let pageLazyObserver = null;
  let loadToken = 0;
  let renderToken = 0;
  let renderDebounceTimer = null;
  let renderRafId = null;
  let scaleRafId = null;
  let isExporting = false;
  let exportCancelled = false;
  let activeCancelHandler = null;

  // DOM Elements
  const fileInput = document.getElementById('file-upload');
  const btnOpenFile = document.getElementById('btn-open-file');
  const emptySelectBtn = document.getElementById('empty-select-btn');

  const a3OrientationSeg = document.getElementById('a3-orientation-seg');
  const globalPaddingInput = document.getElementById('global-margin-input');
  const cellGapInput = document.getElementById('cell-gap-input');
  const zoomScaleInput = document.getElementById('zoom-input');
  const pageRangeInput = document.getElementById('page-range-input');
  const dividerToggle = document.getElementById('divider-toggle');

  const presetSelect = document.getElementById('preset-select');
  const presetNameInput = document.getElementById('preset-name');
  const btnSavePreset = document.getElementById('btn-save-preset');
  const btnDeletePreset = document.getElementById('btn-delete-preset');

  const sheetListEl = document.getElementById('sheet-list');
  const deletedPagesGroup = document.getElementById('deleted-pages-group');
  const deletedPagesList = document.getElementById('deleted-pages-list');
  const btnRestoreAll = document.getElementById('btn-restore-all');

  const summaryFilename = document.getElementById('summary-filename');
  const summaryPages = document.getElementById('summary-pages');
  const summarySheets = document.getElementById('summary-sheets');
  const summaryLayout = document.getElementById('summary-layout');
  const summaryRange = document.getElementById('summary-range');
  const summaryCache = document.getElementById('summary-cache');

  const btnExportTop = document.getElementById('btn-export-top');
  const btnExport = document.getElementById('btn-export');
  const btnExportDrawer = document.getElementById('btn-export-drawer');
  const btnPrint = document.getElementById('btn-print');
  const btnPrintDrawer = document.getElementById('btn-print-drawer');
  const btnClearAll = document.getElementById('btn-clear-all');
  const btnClearDrawer = document.getElementById('btn-clear-drawer');
  const sheetSummaryBadge = document.getElementById('sheet-summary-badge');

  const btnZoomIn = document.getElementById('btn-preview-zoom-in');
  const btnZoomOut = document.getElementById('btn-preview-zoom-out');
  const previewZoomLevel = document.getElementById('preview-zoom-level');
  const previewScrollArea = document.getElementById('preview-scroll-area');
  const previewContainer = document.getElementById('preview-container');

  const slotToolbarTemplate = document.getElementById('slot-toolbar-template');
  const emptySlotToolbarTemplate = document.getElementById('empty-slot-toolbar-template');

  const loadingOverlay = document.getElementById('loading-overlay');
  const loadingTextEl = document.getElementById('loading-text');
  const loadingSubtextEl = document.getElementById('loading-subtext');
  const loadingBarEl = document.getElementById('loading-progress-bar');
  const btnCancelLoading = document.getElementById('btn-cancel-loading');

  const loadingMessages = [
    'PDFページを解析しています...',
    'プレビュー用ビットマップをキャッシュ中...',
    'A3最適レイアウトを計算しています...',
    'もう少々お待ちください...'
  ];

  function notify(message, type = 'info') {
    if (window.KonLabT3 && typeof window.KonLabT3.showToast === 'function') {
      window.KonLabT3.showToast(message, type);
    }
  }

  function formatBytes(bytes) {
    if (window.KonLabT3 && typeof window.KonLabT3.formatBytes === 'function') {
      return window.KonLabT3.formatBytes(bytes);
    }
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function clamp(val, min, max) {
    return Math.min(max, Math.max(min, val));
  }

  function parsePageRange(str, totalPages) {
    const normalized = String(str || '')
      .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
      .replace(/[－ー―–—]/g, '-')
      .replace(/[、，]/g, ',')
      .trim();
    if (!normalized) return null;

    const allowed = new Set();
    const parts = normalized.split(',');
    for (const raw of parts) {
      const part = raw.trim();
      if (!part) continue;
      const rangeMatch = part.match(/^(\d+)\s*-\s*(\d*)$/);
      if (rangeMatch) {
        const start = Math.max(1, parseInt(rangeMatch[1], 10));
        const end = rangeMatch[2] ? Math.min(totalPages, parseInt(rangeMatch[2], 10)) : totalPages;
        if (start <= end) {
          for (let p = start; p <= end; p++) allowed.add(p - 1);
        }
      } else if (/^\d+$/.test(part)) {
        const p = parseInt(part, 10);
        if (p >= 1 && p <= totalPages) allowed.add(p - 1);
      }
    }
    return allowed;
  }

  function getActiveEntries() {
    if (!originalPdfDoc) return [];
    const allowedSet = parsePageRange(pageRangeStr, originalPdfDoc.numPages);
    if (!allowedSet) {
      return pageMapping.map((item, idx) => ({ item, mapIndex: idx }));
    }
    const result = [];
    for (let i = 0; i < pageMapping.length; i++) {
      const item = pageMapping[i];
      if (item.type === 'blank' || allowedSet.has(item.pageIndex)) {
        result.push({ item, mapIndex: i });
      }
    }
    return result;
  }

  // Pack active entries into A3 sheets (shared by preview & PDF export)
  function packSheets(entries) {
    const sheets = [];
    let currentSheet = [];

    for (let i = 0; i < entries.length; i++) {
      const { item, mapIndex } = entries[i];
      if (item.type === 'page' && item.isA3Full) {
        if (currentSheet.length > 0) {
          while (currentSheet.length < 2) {
            currentSheet.push({ type: 'ghost-blank', _mapIndex: -1 });
          }
          sheets.push(currentSheet);
          currentSheet = [];
        }
        sheets.push([{ ...item, _mapIndex: mapIndex, _ref: item }]);
      } else {
        currentSheet.push({ ...item, _mapIndex: mapIndex, _ref: item });
        if (currentSheet.length === 2) {
          sheets.push(currentSheet);
          currentSheet = [];
        }
      }
    }

    if (currentSheet.length > 0) {
      while (currentSheet.length < 2) {
        currentSheet.push({ type: 'ghost-blank', _mapIndex: -1 });
      }
      sheets.push(currentSheet);
    }

    return sheets;
  }

  // Settings Persistence
  function saveSettings() {
    try {
      const data = {
        a3Orientation,
        globalScale,
        globalPaddingMm,
        cellGapMm,
        dividerEnabled,
        pageRangeStr
      };
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(data));
    } catch (_) {
      // ignore storage errors
    }
  }

  function restoreSettings() {
    try {
      const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
      if (!raw) return;
      const s = JSON.parse(raw);
      if (!s || typeof s !== 'object') return;
      if (s.a3Orientation === 'Portrait' || s.a3Orientation === 'Landscape') a3Orientation = s.a3Orientation;
      if (Number.isFinite(s.globalScale)) globalScale = clamp(parseFloat(s.globalScale), 0.1, 3.0);
      if (Number.isFinite(s.globalPaddingMm)) globalPaddingMm = clamp(parseInt(s.globalPaddingMm, 10), 0, 40);
      if (Number.isFinite(s.cellGapMm)) cellGapMm = clamp(parseInt(s.cellGapMm, 10), 0, 30);
      if (typeof s.dividerEnabled === 'boolean') dividerEnabled = s.dividerEnabled;
      if (typeof s.pageRangeStr === 'string') pageRangeStr = s.pageRangeStr;
    } catch (_) {
      // ignore
    }
  }

  function syncAllControlsFromState() {
    a3OrientationSeg.querySelectorAll('[data-a3-orientation]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.a3Orientation === a3Orientation);
    });
    globalPaddingInput.value = String(globalPaddingMm);
    cellGapInput.value = String(cellGapMm);
    zoomScaleInput.value = globalScale.toFixed(2);
    pageRangeInput.value = pageRangeStr;
    dividerToggle.checked = dividerEnabled;
  }

  // Loading Overlay helpers (honest phase + unit progress & cancel support)
  function showLoading(maxProgress = 0, initialMessage = '処理中...', opts = {}) {
    loadingOverlay.classList.remove('hidden');
    loadingBarEl.style.width = '0%';
    const unit = opts.unit ? ` ${opts.unit}` : '';
    loadingTextEl.textContent = initialMessage;
    loadingSubtextEl.textContent = opts.subtext || (maxProgress > 0 ? `0 / ${maxProgress}${unit}` : '処理を開始しています...');
    activeCancelHandler = typeof opts.onCancel === 'function' ? opts.onCancel : null;
    if (btnCancelLoading) {
      btnCancelLoading.classList.toggle('hidden', !activeCancelHandler);
      btnCancelLoading.disabled = false;
    }
  }

  function setLoadingStage(title, subtext, percent) {
    if (title != null) loadingTextEl.textContent = title;
    if (subtext != null) loadingSubtextEl.textContent = subtext;
    if (typeof percent === 'number' && Number.isFinite(percent)) {
      loadingBarEl.style.width = `${Math.max(0, Math.min(100, Math.round(percent)))}%`;
    }
  }

  function updateLoadingProgress(current, max, unit = '') {
    if (max <= 0) return;
    const percent = Math.min(100, Math.round((current / max) * 100));
    const unitSuffix = unit ? ` ${unit}` : '';
    loadingBarEl.style.width = `${percent}%`;
    loadingSubtextEl.textContent = `${current} / ${max}${unitSuffix} (${percent}%)`;
  }

  function hideLoading() {
    loadingOverlay.classList.add('hidden');
    activeCancelHandler = null;
    if (btnCancelLoading) {
      btnCancelLoading.classList.add('hidden');
      btnCancelLoading.disabled = false;
    }
  }

  // Cache Management
  function disconnectLazyObserver() {
    if (pageLazyObserver) {
      pageLazyObserver.disconnect();
      pageLazyObserver = null;
    }
  }

  function clearPageCache() {
    disconnectLazyObserver();
    activeBlobUrls.forEach((url) => URL.revokeObjectURL(url));
    activeBlobUrls.clear();
    pageBitmapCache.clear();
    inFlightRenders.clear();
  }

  function getCacheKey(pageIndex, scaleKey = PREVIEW_CACHE_TAG) {
    return `${pageIndex}@${scaleKey}`;
  }

  function getCachedPageBitmap(pageIndex, scaleKey = PREVIEW_CACHE_TAG) {
    const key = getCacheKey(pageIndex, scaleKey);
    if (pageBitmapCache.has(key)) {
      return Promise.resolve(pageBitmapCache.get(key));
    }
    if (inFlightRenders.has(key)) {
      return inFlightRenders.get(key);
    }

    const docSnapshot = originalPdfDoc;
    const promise = (async () => {
      const page = await docSnapshot.getPage(pageIndex + 1);
      const baseViewport = page.getViewport({ scale: 1.0 });
      const isLandscape = baseViewport.width > baseViewport.height;
      const renderScale = Math.min(PREVIEW_MAX_WIDTH / Math.max(1, baseViewport.width), PREVIEW_MAX_SCALE);
      const viewport = page.getViewport({ scale: renderScale });

      const offCanvas = document.createElement('canvas');
      offCanvas.width = Math.max(1, Math.round(viewport.width));
      offCanvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = offCanvas.getContext('2d', { alpha: false });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, offCanvas.width, offCanvas.height);

      await page.render({ canvasContext: ctx, viewport }).promise;

      const blob = await new Promise((resolve, reject) => {
        offCanvas.toBlob(
          (result) => (result ? resolve(result) : reject(new Error('Canvas encoding failed'))),
          'image/jpeg',
          0.86
        );
      });

      offCanvas.width = 0;
      offCanvas.height = 0;
      if (typeof page.cleanup === 'function') page.cleanup();

      if (docSnapshot !== originalPdfDoc) {
        return null;
      }

      const url = URL.createObjectURL(blob);
      activeBlobUrls.add(url);
      const entry = {
        url,
        isLandscape,
        width: baseViewport.width,
        height: baseViewport.height
      };
      pageBitmapCache.set(key, entry);
      return entry;
    })().finally(() => {
      inFlightRenders.delete(key);
    });

    inFlightRenders.set(key, promise);
    return promise;
  }

  // Summary & Sheet List Drawer Updates
  function updateExportButtonsDisabled() {
    const disabled = isExporting || !originalPdfDoc;
    [btnExportTop, btnExport, btnExportDrawer, btnPrint, btnPrintDrawer, btnClearAll, btnClearDrawer].forEach((btn) => {
      if (btn) btn.disabled = disabled;
    });
  }

  async function clearLoadedPdf() {
    if (!originalPdfDoc && !currentPdfBuffer) return;
    renderToken += 1;
    clearPageCache();
    if (originalPdfDoc && typeof originalPdfDoc.destroy === 'function') {
      try {
        await originalPdfDoc.destroy();
      } catch (_) {}
    }
    currentFileName = '';
    currentFileSize = 0;
    currentPdfBuffer = null;
    originalPdfDoc = null;
    pageMapping = [];
    deletedPages = [];
    if (fileInput) fileInput.value = '';

    if (window.KonLabT3 && window.KonLabT3.Cache && typeof window.KonLabT3.Cache.del === 'function') {
      try {
        await window.KonLabT3.Cache.del(LAST_FILE_CACHE_KEY);
      } catch (_) {}
    }
    cacheStatusText = 'クリア済み';

    previewContainer.innerHTML = `
      <div class="t3-empty-canvas">
        <div class="t3-empty-icon">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="14" x="3" y="5" rx="2"/><path d="M12 5v14"/></svg>
        </div>
        <h2 class="t3-empty-title">A3拡大・見開きPDFを開始</h2>
        <p class="t3-empty-desc">PDFをドロップするとA3用紙に最適な向きで自動割付します。<br>ページ単位で「A3全画面」や「複製」も設定可能です。</p>
        <div class="n1-empty-actions">
          <button type="button" id="empty-select-btn" class="t3-btn t3-btn-primary">PDFを開く</button>
        </div>
      </div>
    `;
    const newEmptyBtn = document.getElementById('empty-select-btn');
    if (newEmptyBtn) newEmptyBtn.addEventListener('click', () => fileInput.click());

    updateDeletedPagesTray();
    updateExportButtonsDisabled();
    updateSummaryUI();
    notify('PDFとキャッシュをクリアしました', 'info');
  }

  function updateSummaryUI(sheetInfos = null) {
    const oriLabel = a3Orientation === 'Portrait' ? 'A3縦 (上下2面)' : 'A3横 (左右2面)';
    summaryRange.textContent = pageRangeStr.trim() ? pageRangeStr.trim() : '全ページ';
    summaryCache.textContent = cacheStatusText;

    if (!originalPdfDoc) {
      sheetSummaryBadge.textContent = 'PDF未読込';
      sheetSummaryBadge.classList.remove('t3-badge-accent');
      summaryFilename.textContent = '未読込';
      summaryFilename.title = '';
      summaryPages.textContent = '—';
      summarySheets.textContent = '—';
      summaryLayout.textContent = oriLabel;
      sheetListEl.innerHTML = '<div class="n1-drawer-empty">PDFを読み込むとシート一覧が表示されます</div>';
      return;
    }

    const activeEntries = getActiveEntries();
    const sheets = packSheets(activeEntries);
    const activePages = activeEntries.filter((e) => e.item.type === 'page').length;
    const a3FullCount = activeEntries.filter((e) => e.item.type === 'page' && e.item.isA3Full).length;
    const shortOri = a3Orientation === 'Portrait' ? 'A3縦' : 'A3横';
    const extra = a3FullCount > 0 ? ` · 全画面${a3FullCount}` : '';

    sheetSummaryBadge.textContent = `${activePages}頁 → ${Math.max(1, sheets.length)}枚 (${shortOri}${extra})`;
    sheetSummaryBadge.classList.add('t3-badge-accent');

    summaryFilename.textContent = currentFileName;
    summaryFilename.title = currentFileName;
    summaryPages.textContent = `${activePages} / ${originalPdfDoc.numPages} ページ`;
    summarySheets.textContent = `${Math.max(1, sheets.length)} シート`;
    summaryLayout.textContent = a3FullCount > 0 ? `${shortOri} · 全画面${a3FullCount}頁` : oriLabel;

    if (sheetInfos) {
      renderSheetListDrawer(sheetInfos);
    }
  }

  function renderSheetListDrawer(sheetInfos) {
    if (!sheetInfos.length) {
      sheetListEl.innerHTML = '<div class="n1-drawer-empty">表示対象のシートがありません</div>';
      return;
    }
    const frag = document.createDocumentFragment();
    sheetInfos.forEach((info) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'n1-sheet-item';
      btn.dataset.sheetIndex = String(info.sheetIndex);

      const title = document.createElement('span');
      title.className = 'n1-sheet-item-title';
      title.textContent = `シート ${info.sheetIndex + 1}`;

      const meta = document.createElement('span');
      meta.className = 'n1-sheet-item-meta';

      const rangeBadge = document.createElement('span');
      rangeBadge.className = 'n1-sheet-item-range';
      if (info.isA3Full && info.pageNums.length === 1) {
        rangeBadge.textContent = `A3全画面 P.${info.pageNums[0]}`;
      } else if (info.pageNums.length === 0) {
        rangeBadge.textContent = '空白';
      } else {
        rangeBadge.textContent = info.pageNums.map((n) => `P.${n}`).join(' / ');
      }
      meta.appendChild(rangeBadge);

      btn.appendChild(title);
      btn.appendChild(meta);
      btn.addEventListener('click', () => {
        const target = document.getElementById(`sheet-${info.sheetIndex + 1}`);
        if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'start' });
          sheetListEl.querySelectorAll('.n1-sheet-item').forEach((el) => el.classList.toggle('active', el === btn));
          target.classList.add('sheet-flash');
          setTimeout(() => target.classList.remove('sheet-flash'), 900);
        }
      });
      frag.appendChild(btn);
    });
    sheetListEl.replaceChildren(frag);
  }

  function updateUIZoom() {
    previewContainer.style.setProperty('--ui-zoom', String(uiZoom));
    if (!('zoom' in document.body.style)) {
      previewContainer.style.transform = `scale(${uiZoom})`;
      previewContainer.style.marginBottom = `${60 * uiZoom}px`;
    }
    previewZoomLevel.textContent = `${Math.round(uiZoom * 100)}%`;
  }

  function applyImageTransform(img) {
    const baseScale = parseFloat(img.dataset.baseScale || '1') || 1;
    const rotateDeg = parseInt(img.dataset.rotate || '0', 10) || 0;
    const finalScale = globalScale * baseScale;
    img.style.transform = rotateDeg !== 0
      ? `scale(${finalScale}) rotate(${rotateDeg}deg)`
      : `scale(${finalScale})`;
  }

  function scheduleScaleUpdate() {
    if (scaleRafId !== null) return;
    scaleRafId = requestAnimationFrame(() => {
      scaleRafId = null;
      previewContainer.querySelectorAll('.page-preview-img').forEach(applyImageTransform);
    });
  }

  function scheduleRender(debounceMs = 0) {
    saveSettings();
    if (!originalPdfDoc) {
      updateSummaryUI();
      return;
    }
    if (renderDebounceTimer !== null) {
      clearTimeout(renderDebounceTimer);
      renderDebounceTimer = null;
    }
    if (renderRafId !== null) {
      cancelAnimationFrame(renderRafId);
      renderRafId = null;
    }

    const trigger = () => {
      renderRafId = requestAnimationFrame(() => {
        renderRafId = null;
        renderLayout();
      });
    };

    if (debounceMs > 0) {
      renderDebounceTimer = setTimeout(() => {
        renderDebounceTimer = null;
        trigger();
      }, debounceMs);
    } else {
      trigger();
    }
  }

  // Presets
  function readPresets() {
    try {
      return JSON.parse(localStorage.getItem(PRESET_STORAGE_KEY)) || {};
    } catch (_) {
      return {};
    }
  }

  function writePresets(presets) {
    try {
      localStorage.setItem(PRESET_STORAGE_KEY, JSON.stringify(presets));
    } catch (_) {
      notify('プリセットの保存に失敗しました。', 'error');
    }
  }

  function loadPresets() {
    const presets = readPresets();
    if (Object.keys(presets).length === 0) {
      presets['デフォルト'] = {
        a3Orientation: 'Landscape',
        globalScale: 1.0,
        globalPaddingMm: 0,
        cellGapMm: 0,
        dividerEnabled: false
      };
      writePresets(presets);
    }

    presetSelect.innerHTML = '<option value="">-- 保存済みの設定 --</option>';
    Object.keys(presets).forEach((name) => {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name;
      presetSelect.appendChild(opt);
    });
  }

  function applyPreset(name) {
    const presets = readPresets();
    const preset = presets[name];
    if (!preset) return;

    a3Orientation = preset.a3Orientation === 'Portrait' ? 'Portrait' : 'Landscape';
    globalScale = clamp(parseFloat(preset.globalScale) || 1.0, 0.1, 3.0);
    globalPaddingMm = clamp(preset.globalPaddingMm !== undefined ? parseInt(preset.globalPaddingMm, 10) : 0, 0, 40);
    cellGapMm = clamp(preset.cellGapMm !== undefined ? parseInt(preset.cellGapMm, 10) : 0, 0, 30);
    dividerEnabled = Boolean(preset.dividerEnabled);

    syncAllControlsFromState();
    scheduleScaleUpdate();
    scheduleRender(0);
    notify(`プリセット「${name}」を適用しました`, 'info');
  }

  function savePreset(name) {
    const presets = readPresets();
    presets[name] = {
      a3Orientation,
      globalScale,
      globalPaddingMm,
      cellGapMm,
      dividerEnabled
    };
    writePresets(presets);
    loadPresets();
    presetSelect.value = name;
    btnDeletePreset.classList.remove('hidden');
    notify(`プリセット「${name}」を保存しました`, 'success');
  }

  function deletePreset(name) {
    const presets = readPresets();
    delete presets[name];
    writePresets(presets);
    loadPresets();
    presetNameInput.value = '';
    btnDeletePreset.classList.add('hidden');
    notify(`プリセット「${name}」を削除しました`, 'info');
  }

  // IndexedDB Cache Helper
  async function cacheLastPdf(buffer, fileName) {
    const cacheApi = window.KonLabT3 && window.KonLabT3.Cache;
    if (!cacheApi) {
      cacheStatusText = '利用不可';
      return;
    }
    if (!cacheApi.isEnabled()) {
      cacheStatusText = 'キャッシュ無効';
      return;
    }
    if (buffer.byteLength > MAX_PDF_CACHE_BYTES) {
      cacheStatusText = `25 MB超のため未保存 (${formatBytes(buffer.byteLength)})`;
      return;
    }
    const ok = await cacheApi.set(
      LAST_FILE_CACHE_KEY,
      { name: fileName, size: buffer.byteLength, buffer: buffer.slice(0), savedAt: Date.now() },
      { sizeBytes: buffer.byteLength }
    );
    cacheStatusText = ok ? `保存済 (${formatBytes(buffer.byteLength)})` : '保存スキップ';
  }

  // Core PDF Buffer Loader
  async function loadPdfFromBuffer(rawBuffer, fileName, opts = {}) {
    if (typeof window.pdfjsLib === 'undefined') {
      notify('PDF.js ライブラリの読み込みに失敗しました。再読み込みしてください。', 'error');
      return;
    }
    const myLoadToken = ++loadToken;
    renderToken++;
    let currentLoadingTask = null;
    showLoading(0, opts.fromCache ? 'キャッシュからPDFを復元中...' : 'PDFを読み込み中...', {
      subtext: fileName || '準備中...',
      onCancel: () => {
        loadToken++;
        renderToken++;
        if (currentLoadingTask && typeof currentLoadingTask.destroy === 'function') {
          try { currentLoadingTask.destroy(); } catch (_) {}
        }
        hideLoading();
        notify('PDFの読み込みを中止しました', 'info');
      }
    });

    try {
      const keptBuffer = rawBuffer;
      const loadingTask = pdfjsLib.getDocument({
        data: new Uint8Array(keptBuffer.slice(0)),
        cMapUrl: `${PDFJS_CDN_BASE}/cmaps/`,
        cMapPacked: true,
        standardFontDataUrl: `${PDFJS_CDN_BASE}/standard_fonts/`
      });
      currentLoadingTask = loadingTask;
      const nextDoc = await loadingTask.promise;

      if (myLoadToken !== loadToken) {
        if (nextDoc && typeof nextDoc.destroy === 'function') {
          try { await nextDoc.destroy(); } catch (_) {}
        }
        return;
      }

      clearPageCache();
      if (originalPdfDoc && typeof originalPdfDoc.destroy === 'function') {
        try {
          await originalPdfDoc.destroy();
        } catch (_) {
          // ignore
        }
      }

      if (myLoadToken !== loadToken) {
        if (nextDoc && typeof nextDoc.destroy === 'function') {
          try { await nextDoc.destroy(); } catch (_) {}
        }
        return;
      }

      currentFileName = fileName;
      currentFileSize = keptBuffer.byteLength;
      currentPdfBuffer = keptBuffer;
      originalPdfDoc = nextDoc;
      pageMapping = [];
      deletedPages = [];

      for (let i = 0; i < originalPdfDoc.numPages; i++) {
        pageMapping.push({ type: 'page', pageIndex: i, originalOrder: i, isA3Full: false });
      }

      if (opts.fromCache) {
        cacheStatusText = `復元済 (${formatBytes(keptBuffer.byteLength)})`;
      }

      if (myLoadToken !== loadToken) return;

      updateExportButtonsDisabled();
      updateSummaryUI();
      await renderLayout();

      if (!opts.fromCache) {
        cacheLastPdf(keptBuffer, fileName)
          .then(() => updateSummaryUI())
          .catch(() => {});
      }

      if (myLoadToken !== loadToken) return;

      if (opts.fromCache) {
        notify('前回のPDFをキャッシュから復元しました', 'info');
      } else {
        notify(`${fileName} (${originalPdfDoc.numPages}ページ) を読み込みました`, 'success');
      }
    } catch (err) {
      console.error(err);
      if (myLoadToken === loadToken) {
        if (!opts.fromCache) {
          notify('PDFの読み込みに失敗しました。ファイルを確認してください。', 'error');
        }
        hideLoading();
      }
    }
  }

  async function handleFile(file) {
    if (!file) return;
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    if (!isPdf) {
      notify('PDFファイルを選択してください。', 'warn');
      return;
    }
    const buffer = await file.arrayBuffer();
    await loadPdfFromBuffer(buffer, file.name, { fromCache: false });
  }

  // Deleted Pages Tray
  function restoreDeletedItem(item) {
    deletedPages = deletedPages.filter((x) => x !== item);
    let insertIdx = pageMapping.length;
    for (let i = 0; i < pageMapping.length; i++) {
      if (pageMapping[i].type === 'page' && pageMapping[i].originalOrder > item.originalOrder) {
        insertIdx = i;
        break;
      }
    }
    pageMapping.splice(insertIdx, 0, {
      type: 'page',
      pageIndex: item.pageIndex,
      originalOrder: item.originalOrder,
      isA3Full: Boolean(item.isA3Full)
    });
  }

  function updateDeletedPagesTray() {
    deletedPagesList.innerHTML = '';
    deletedPages.sort((a, b) => a.originalOrder - b.originalOrder);

    if (deletedPages.length === 0) {
      deletedPagesGroup.classList.add('hidden');
      return;
    }

    deletedPagesGroup.classList.remove('hidden');
    const frag = document.createDocumentFragment();
    deletedPages.forEach((item) => {
      const chip = document.createElement('div');
      chip.className = 'deleted-item';

      const label = document.createElement('span');
      label.textContent = `P.${item.pageIndex + 1}`;
      chip.appendChild(label);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn-restore';
      btn.textContent = '復元';
      btn.addEventListener('click', () => {
        restoreDeletedItem(item);
        updateDeletedPagesTray();
        scheduleRender(0);
      });
      chip.appendChild(btn);
      frag.appendChild(chip);
    });
    deletedPagesList.appendChild(frag);
  }

  // Decode uncached pages with bounded concurrency
  async function ensurePagesCached(uniqueIndices, myToken) {
    const uncached = uniqueIndices.filter((idx) => !pageBitmapCache.has(getCacheKey(idx)));
    if (uncached.length === 0) {
      if (myToken === renderToken) hideLoading();
      return true;
    }

    showLoading(uncached.length, 'ページプレビューを生成中...');
    let completed = 0;
    let cursor = 0;

    async function worker() {
      while (cursor < uncached.length) {
        if (myToken !== renderToken) return;
        const idx = uncached[cursor++];
        try {
          await getCachedPageBitmap(idx);
        } catch (err) {
          console.error(`Page ${idx + 1} render error:`, err);
        }
        completed++;
        if (myToken === renderToken) {
          updateLoadingProgress(completed, uncached.length);
        }
      }
    }

    const workers = [];
    const workerCount = Math.min(DECODE_CONCURRENCY, uncached.length);
    for (let w = 0; w < workerCount; w++) {
      workers.push(worker());
    }
    await Promise.all(workers);

    if (myToken === renderToken) {
      hideLoading();
      return true;
    }
    return false;
  }

  function applyBitmapToSlotImage(img, entry, slotW, slotH) {
    img.src = entry.url;
    const isSlotLandscape = slotW > slotH;
    if (entry.isLandscape !== isSlotLandscape) {
      const scaleF = isSlotLandscape ? slotW / slotH : slotH / slotW;
      img.dataset.baseScale = String(scaleF);
      img.dataset.rotate = '90';
    } else {
      img.dataset.baseScale = '1';
      img.dataset.rotate = '0';
    }
    applyImageTransform(img);
  }

  async function hydrateLazyImage(img, myToken) {
    if (myToken !== renderToken || img.dataset.loaded === '1') return;
    const pageIndex = parseInt(img.dataset.pageIndex || '', 10);
    if (!Number.isFinite(pageIndex)) return;
    img.dataset.loaded = '1';
    try {
      const entry = await getCachedPageBitmap(pageIndex);
      if (myToken !== renderToken || !entry || !entry.url) return;
      const slotW = parseFloat(img.dataset.slotW || '1') || 1;
      const slotH = parseFloat(img.dataset.slotH || '1') || 1;
      applyBitmapToSlotImage(img, entry, slotW, slotH);
      if (img.parentElement) img.parentElement.classList.remove('is-loading');
    } catch (err) {
      img.dataset.loaded = '0';
      console.error(`Lazy A3 page ${pageIndex + 1} render error:`, err);
    }
  }

  // Render Layout
  async function renderLayout() {
    if (!originalPdfDoc) return;
    const myToken = ++renderToken;
    disconnectLazyObserver();

    const activeEntries = getActiveEntries();
    const uniqueIndices = [];
    const seen = new Set();
    for (let i = 0; i < activeEntries.length; i++) {
      const item = activeEntries[i].item;
      if (item.type === 'page' && !seen.has(item.pageIndex)) {
        seen.add(item.pageIndex);
        uniqueIndices.push(item.pageIndex);
      }
    }

    const eagerIndices = uniqueIndices.slice(0, INITIAL_EAGER_PAGES);
    const ok = await ensurePagesCached(eagerIndices, myToken);
    if (!ok || myToken !== renderToken) return;

    const physicalW = a3Orientation === 'Portrait' ? 297 : 420;
    const physicalH = a3Orientation === 'Portrait' ? 420 : 297;
    const sheetVisualWidth = 640;
    const sheetVisualHeight = sheetVisualWidth * (physicalH / physicalW);
    const pxPerMm = sheetVisualWidth / physicalW;

    const sheets = packSheets(activeEntries);
    if (sheets.length === 0) sheets.push([]);

    // Pre-compute duplicate occurrence count per mapIndex
    const seenCounts = new Map();
    const copyIndexAt = new Array(pageMapping.length).fill(1);
    for (let k = 0; k < pageMapping.length; k++) {
      if (pageMapping[k].type === 'page') {
        const nextCount = (seenCounts.get(pageMapping[k].pageIndex) || 0) + 1;
        seenCounts.set(pageMapping[k].pageIndex, nextCount);
        copyIndexAt[k] = nextCount;
      }
    }

    const frag = document.createDocumentFragment();
    const sheetInfos = [];
    const lazyImages = [];

    for (let s = 0; s < sheets.length; s++) {
      const sheetItems = sheets[s];
      const isA3Sheet = sheetItems.length === 1 && sheetItems[0].isA3Full;
      const cols = isA3Sheet ? 1 : (a3Orientation === 'Portrait' ? 1 : 2);
      const rows = isA3Sheet ? 1 : (a3Orientation === 'Portrait' ? 2 : 1);

      const wrapperEl = document.createElement('div');
      wrapperEl.className = 'sheet-wrapper';
      wrapperEl.id = `sheet-${s + 1}`;

      const metaEl = document.createElement('div');
      metaEl.className = 'sheet-meta';
      const modeTag = isA3Sheet ? 'A3 全画面 (1面)' : (a3Orientation === 'Portrait' ? 'A3縦 · 上下2面' : 'A3横 · 左右2面');
      metaEl.innerHTML = `<span>シート ${s + 1} / ${sheets.length}</span><span>${modeTag}</span>`;
      wrapperEl.appendChild(metaEl);

      const sheetEl = document.createElement('div');
      sheetEl.className = 'sheet';
      sheetEl.style.width = `${sheetVisualWidth}px`;
      sheetEl.style.height = `${sheetVisualHeight}px`;
      sheetEl.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
      sheetEl.style.gridTemplateRows = `repeat(${rows}, 1fr)`;
      sheetEl.style.gridAutoFlow = 'row';
      const padPx = globalPaddingMm * pxPerMm;
      sheetEl.style.padding = `${padPx}px`;
      sheetEl.style.gap = (!isA3Sheet && cellGapMm > 0) ? `${cellGapMm * pxPerMm}px` : '0px';

      const pageNumsInSheet = [];

      for (let i = 0; i < sheetItems.length; i++) {
        const slotItem = sheetItems[i];
        const mapIndex = slotItem._mapIndex;
        const originalRef = slotItem._ref;

        const slotEl = document.createElement('div');
        slotEl.className = 'slot';

        if (dividerEnabled && !isA3Sheet && i === 0) {
          if (a3Orientation === 'Landscape') slotEl.classList.add('divider-right');
          else slotEl.classList.add('divider-bottom');
        }

        const overlayEl = document.createElement('div');
        overlayEl.className = 'slot-overlay';

        if (slotItem && slotItem.type !== 'ghost-blank') {
          if (slotItem.type === 'page') {
            pageNumsInSheet.push(slotItem.pageIndex + 1);
            const cached = pageBitmapCache.get(getCacheKey(slotItem.pageIndex));
            const img = document.createElement('img');
            img.className = 'page-preview-img';
            img.alt = `ページ ${slotItem.pageIndex + 1}`;
            img.dataset.baseScale = '1';
            img.dataset.rotate = '0';

            const slotW = (physicalW - globalPaddingMm * 2 - (cols > 1 ? cellGapMm : 0)) / cols;
            const slotH = (physicalH - globalPaddingMm * 2 - (rows > 1 ? cellGapMm : 0)) / rows;
            if (cached && cached.url) {
              applyBitmapToSlotImage(img, cached, slotW, slotH);
              img.dataset.loaded = '1';
            } else {
              img.dataset.pageIndex = String(slotItem.pageIndex);
              img.dataset.slotW = String(slotW);
              img.dataset.slotH = String(slotH);
              applyImageTransform(img);
              slotEl.classList.add('is-loading');
              lazyImages.push(img);
            }
            slotEl.appendChild(img);

            const numOverlay = document.createElement('div');
            numOverlay.className = 'page-number-overlay';
            numOverlay.textContent = String(slotItem.pageIndex + 1);
            slotEl.appendChild(numOverlay);

            const copyCount = copyIndexAt[mapIndex] || 1;
            if (copyCount > 1) {
              const badge = document.createElement('div');
              badge.className = 'copy-badge';
              badge.textContent = `複製 [${copyCount}]`;
              slotEl.appendChild(badge);
              img.classList.add('is-duplicate');
            }

            const tbContent = slotToolbarTemplate.content.cloneNode(true);
            const btnA3Toggle = tbContent.querySelector('.btn-a3-toggle');
            if (slotItem.isA3Full) {
              btnA3Toggle.textContent = 'A4に戻す';
              btnA3Toggle.classList.add('is-active');
            } else {
              btnA3Toggle.textContent = 'A3表示';
            }
            btnA3Toggle.addEventListener('click', () => {
              originalRef.isA3Full = !originalRef.isA3Full;
              scheduleRender(0);
            });
            tbContent.querySelector('.btn-duplicate').addEventListener('click', () => {
              pageMapping.splice(mapIndex + 1, 0, {
                type: 'page',
                pageIndex: slotItem.pageIndex,
                originalOrder: slotItem.originalOrder,
                isA3Full: Boolean(slotItem.isA3Full)
              });
              scheduleRender(0);
            });
            tbContent.querySelector('.btn-skip').addEventListener('click', () => {
              const removed = pageMapping.splice(mapIndex, 1)[0];
              deletedPages.push({
                pageIndex: removed.pageIndex,
                originalOrder: removed.originalOrder,
                isA3Full: Boolean(removed.isA3Full)
              });
              updateDeletedPagesTray();
              scheduleRender(0);
            });
            tbContent.querySelector('.btn-blank').addEventListener('click', () => {
              pageMapping.splice(mapIndex, 0, { type: 'blank' });
              scheduleRender(0);
            });
            overlayEl.appendChild(tbContent);
          } else if (slotItem.type === 'blank') {
            slotEl.classList.add('is-skipped');
            const tbContent = emptySlotToolbarTemplate.content.cloneNode(true);
            tbContent.querySelector('.btn-remove-blank').addEventListener('click', () => {
              pageMapping.splice(mapIndex, 1);
              scheduleRender(0);
            });
            overlayEl.appendChild(tbContent);
          }
        } else if (slotItem && slotItem.type === 'ghost-blank') {
          slotEl.classList.add('is-ghost');
        } else {
          slotEl.classList.add('is-skipped');
        }

        slotEl.appendChild(overlayEl);
        sheetEl.appendChild(slotEl);
      }

      sheetInfos.push({ sheetIndex: s, isA3Full: isA3Sheet, pageNums: pageNumsInSheet });
      wrapperEl.appendChild(sheetEl);
      frag.appendChild(wrapperEl);
    }

    if (myToken !== renderToken) return;
    previewContainer.replaceChildren(frag);
    updateDeletedPagesTray();
    updateSummaryUI(sheetInfos);

    if (lazyImages.length > 0) {
      if (typeof IntersectionObserver === 'function') {
        pageLazyObserver = new IntersectionObserver((entries) => {
          if (myToken !== renderToken) return;
          for (const entry of entries) {
            if (entry.isIntersecting) {
              pageLazyObserver.unobserve(entry.target);
              hydrateLazyImage(entry.target, myToken);
            }
          }
        }, {
          root: previewScrollArea || null,
          rootMargin: '800px 0px',
          threshold: 0.01
        });
        lazyImages.forEach((img) => pageLazyObserver.observe(img));
      } else {
        lazyImages.forEach((img) => hydrateLazyImage(img, myToken));
      }
    }
  }

  // Vector-preserving A3 PDF Export via pdf-lib
  async function createFinalPdfBlob() {
    if (!currentPdfBuffer || !originalPdfDoc) return null;

    const { PDFDocument, degrees, rgb } = window.PDFLib;
    const finalDoc = await PDFDocument.create();
    const srcDoc = await PDFDocument.load(currentPdfBuffer.slice(0));

    const A3_W = 841.89;
    const A3_H = 1190.55;
    const PAGE_WIDTH = a3Orientation === 'Portrait' ? Math.min(A3_W, A3_H) : Math.max(A3_W, A3_H);
    const PAGE_HEIGHT = a3Orientation === 'Portrait' ? Math.max(A3_W, A3_H) : Math.min(A3_W, A3_H);

    const padPt = globalPaddingMm * 2.83465;
    const gapPt = cellGapMm * 2.83465;
    const printableW = PAGE_WIDTH - padPt * 2;
    const printableH = PAGE_HEIGHT - padPt * 2;

    if (printableW <= 20 || printableH <= 20) {
      throw new Error('余白が大きすぎるため出力領域を確保できません。余白を減らしてください。');
    }

    const sheets = packSheets(getActiveEntries());
    const pageVariationsNeeded = new Set();

    sheets.forEach((sheetItems) => {
      const isA3Sheet = sheetItems.length === 1 && sheetItems[0].isA3Full;
      sheetItems.forEach((item) => {
        if (item.type === 'page') {
          pageVariationsNeeded.add(`${item.pageIndex}_${isA3Sheet}`);
        }
      });
    });

    if (pageVariationsNeeded.size === 0) return null;

    const checkExportCancelled = () => {
      if (exportCancelled) {
        const err = new Error('CANCELLED');
        err.isCancel = true;
        throw err;
      }
    };

    const variations = Array.from(pageVariationsNeeded);
    setLoadingStage(
      'ソースPDFを解析・埋め込み中...',
      `対象 ${variations.length} ページ → 出力 ${sheets.length} シート`,
      10
    );
    await new Promise((r) => setTimeout(r, 0));
    checkExportCancelled();

    const srcPages = [];
    const boundingBoxes = [];
    const metaList = [];
    for (const variation of variations) {
      const [pageIndexStr, isA3Str] = variation.split('_');
      const idx = parseInt(pageIndexStr, 10);
      const isA3Full = isA3Str === 'true';

      const srcPage = srcDoc.getPage(idx);
      const origBox = typeof srcPage.getCropBox === 'function'
        ? srcPage.getCropBox()
        : { x: 0, y: 0, width: srcPage.getWidth(), height: srcPage.getHeight() };

      const cols = isA3Full ? 1 : (a3Orientation === 'Portrait' ? 1 : 2);
      const rows = isA3Full ? 1 : (a3Orientation === 'Portrait' ? 2 : 1);
      const cellW = (printableW - (cols > 1 ? gapPt : 0)) / cols;
      const cellH = (printableH - (rows > 1 ? gapPt : 0)) / rows;

      const shouldRotate = (origBox.width > origBox.height) !== (cellW > cellH);

      let cropW;
      let cropH;
      if (shouldRotate) {
        const finalScale = Math.min(cellW / origBox.height, cellH / origBox.width) * globalScale;
        cropW = cellH / finalScale;
        cropH = cellW / finalScale;
      } else {
        const finalScale = Math.min(cellW / origBox.width, cellH / origBox.height) * globalScale;
        cropW = cellW / finalScale;
        cropH = cellH / finalScale;
      }

      const cropX = origBox.x + (origBox.width - cropW) / 2;
      const cropY = origBox.y + (origBox.height - cropH) / 2;

      srcPages.push(srcPage);
      boundingBoxes.push({ left: cropX, bottom: cropY, right: cropX + cropW, top: cropY + cropH });
      metaList.push({ variation, shouldRotate, cellW, cellH });
    }

    // Batch embedPages in one call so shared PDF resources are copied ONCE
    const embeddedPages = await finalDoc.embedPages(srcPages, boundingBoxes);
    checkExportCancelled();

    const indexMap = {};
    for (let k = 0; k < metaList.length; k++) {
      const m = metaList[k];
      indexMap[m.variation] = { page: embeddedPages[k], shouldRotate: m.shouldRotate, cellW: m.cellW, cellH: m.cellH };
    }

    for (let s = 0; s < sheets.length; s++) {
      checkExportCancelled();
      const sheetItems = sheets[s];
      const currentSheetPage = finalDoc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
      const isA3Sheet = sheetItems.length === 1 && sheetItems[0].isA3Full;
      const cols = isA3Sheet ? 1 : (a3Orientation === 'Portrait' ? 1 : 2);

      for (let i = 0; i < sheetItems.length; i++) {
        const item = sheetItems[i];
        if (item.type === 'page') {
          const variation = `${item.pageIndex}_${isA3Sheet}`;
          const { page: embeddedPage, shouldRotate, cellW, cellH } = indexMap[variation];

          const col = i % cols;
          const row = Math.floor(i / cols);
          const x = padPt + col * (cellW + (cols > 1 ? gapPt : 0));
          const y = padPt + printableH - (row + 1) * cellH - row * (cols === 1 && !isA3Sheet ? gapPt : 0);

          if (shouldRotate) {
            currentSheetPage.drawPage(embeddedPage, {
              x,
              y: y + cellH,
              width: cellH,
              height: cellW,
              rotate: degrees(-90)
            });
          } else {
            currentSheetPage.drawPage(embeddedPage, { x, y, width: cellW, height: cellH });
          }
        }
      }

      if (dividerEnabled && !isA3Sheet) {
        const color = rgb(0.5, 0.5, 0.5);
        if (a3Orientation === 'Landscape') {
          const midX = PAGE_WIDTH / 2;
          currentSheetPage.drawLine({
            start: { x: midX, y: padPt },
            end: { x: midX, y: PAGE_HEIGHT - padPt },
            thickness: 0.5,
            color
          });
        } else {
          const midY = PAGE_HEIGHT / 2;
          currentSheetPage.drawLine({
            start: { x: padPt, y: midY },
            end: { x: PAGE_WIDTH - padPt, y: midY },
            thickness: 0.5,
            color
          });
        }
      }

      const pct = Math.round(15 + ((s + 1) / sheets.length) * 73);
      setLoadingStage(`A3シートを構成中 (${s + 1} / ${sheets.length} シート)`, `${pct}%`, pct);
      if (s % 3 === 0) {
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    checkExportCancelled();
    setLoadingStage(
      'PDFファイルを書き出し中...',
      `${sheets.length} シートを圧縮・保存しています`,
      92
    );
    await new Promise((r) => setTimeout(r, 0));
    checkExportCancelled();

    const pdfBytes = await finalDoc.save({ useObjectStreams: true });
    checkExportCancelled();
    try {
      return new Blob([pdfBytes], { type: 'application/pdf' });
    } catch (blobErr) {
      throw new Error('出力PDFサイズがブラウザの上限を超えました。ページ数を分けて書き出してください。');
    }
  }

  function setExportBusy(busy) {
    isExporting = busy;
    updateExportButtonsDisabled();
  }

  function startExportLoading(initialTitle) {
    exportCancelled = false;
    showLoading(0, initialTitle, {
      subtext: '準備中...',
      onCancel: () => {
        exportCancelled = true;
        if (btnCancelLoading) btnCancelLoading.disabled = true;
        setLoadingStage('書き出しを中止しています...', '現在の処理が区切れ次第停止します');
      }
    });
  }

  async function generateA3Pdf() {
    if (!currentPdfBuffer || isExporting) return;
    setExportBusy(true);
    startExportLoading('A3 PDFを書き出し中...');

    try {
      const blob = await createFinalPdfBlob();
      if (!blob) throw new Error('出力するページがありません。');

      const url = URL.createObjectURL(blob);
      const now = new Date();
      const yymmdd = `${String(now.getFullYear()).slice(-2)}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
      const baseName = currentFileName.replace(/\.pdf$/i, '');

      const a = document.createElement('a');
      a.href = url;
      a.download = `[A3-mix]${baseName}_${yymmdd}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2500);

      notify('A3 PDFを書き出しました', 'success');
    } catch (err) {
      if (err && err.isCancel) {
        notify('A3 PDFの書き出しを中止しました', 'info');
      } else {
        console.error(err);
        notify(err.message || 'PDF生成中にエラーが発生しました。', 'error');
      }
    } finally {
      exportCancelled = false;
      hideLoading();
      setExportBusy(false);
    }
  }

  async function generatePrintPdf() {
    if (!currentPdfBuffer || isExporting) return;
    const printWin = window.open('', '_blank');
    setExportBusy(true);
    startExportLoading('印刷用A3 PDFを生成中...');

    try {
      const blob = await createFinalPdfBlob();
      if (!blob) throw new Error('出力するページがありません。');

      const url = URL.createObjectURL(blob);
      if (printWin && !printWin.closed) {
        printWin.location.href = url;
      } else {
        window.open(url, '_blank');
      }
      setTimeout(() => URL.revokeObjectURL(url), 120000);
      notify('印刷用PDFを別タブで開きました', 'success');
    } catch (err) {
      if (printWin && !printWin.closed) {
        try { printWin.close(); } catch (_) {}
      }
      if (err && err.isCancel) {
        notify('印刷用A3 PDFの生成を中止しました', 'info');
      } else {
        console.error(err);
        notify(err.message || '印刷用データの生成中にエラーが発生しました。', 'error');
      }
    } finally {
      exportCancelled = false;
      hideLoading();
      setExportBusy(false);
    }
  }

  // Auto-restore cached PDF on startup
  async function tryRestoreCachedPdf() {
    const cacheApi = window.KonLabT3 && window.KonLabT3.Cache;
    if (!cacheApi || !cacheApi.isEnabled()) {
      cacheStatusText = cacheApi ? 'キャッシュ無効' : '利用不可';
      updateSummaryUI();
      return;
    }
    try {
      const cached = await cacheApi.get(LAST_FILE_CACHE_KEY);
      if (cached && cached.buffer && cached.name) {
        await loadPdfFromBuffer(cached.buffer, cached.name, { fromCache: true });
      }
    } catch (_) {
      // ignore restore errors
    }
  }

  // Initialization
  function init() {
    if (typeof window.pdfjsLib !== 'undefined') {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = `${PDFJS_CDN_BASE}/pdf.worker.min.js`;
    }
    restoreSettings();
    syncAllControlsFromState();
    updateSummaryUI();

    if (window.KonLabT3 && typeof window.KonLabT3.initWindowDropOverlay === 'function') {
      window.KonLabT3.initWindowDropOverlay((files) => {
        if (files && files.length > 0) handleFile(files[0]);
      });
    }

    if (btnOpenFile) btnOpenFile.addEventListener('click', () => fileInput.click());
    if (emptySelectBtn) emptySelectBtn.addEventListener('click', () => fileInput.click());

    fileInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files.length > 0) {
        handleFile(e.target.files[0]);
        fileInput.value = '';
      }
    });

    btnZoomIn.addEventListener('click', () => {
      uiZoom = clamp(Number((uiZoom + 0.1).toFixed(2)), 0.3, 3.0);
      updateUIZoom();
    });
    btnZoomOut.addEventListener('click', () => {
      uiZoom = clamp(Number((uiZoom - 0.1).toFixed(2)), 0.3, 3.0);
      updateUIZoom();
    });
    previewZoomLevel.addEventListener('click', () => {
      uiZoom = 1.0;
      updateUIZoom();
    });

    a3OrientationSeg.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-a3-orientation]');
      if (!btn) return;
      a3Orientation = btn.dataset.a3Orientation === 'Portrait' ? 'Portrait' : 'Landscape';
      a3OrientationSeg.querySelectorAll('[data-a3-orientation]').forEach((b) => {
        b.classList.toggle('active', b.dataset.a3Orientation === a3Orientation);
      });
      scheduleRender(0);
    });

    globalPaddingInput.addEventListener('input', () => {
      const parsed = parseInt(globalPaddingInput.value, 10);
      globalPaddingMm = Number.isFinite(parsed) ? clamp(parsed, 0, 40) : 0;
      scheduleRender(40);
    });
    globalPaddingInput.addEventListener('change', () => {
      const parsed = parseInt(globalPaddingInput.value, 10);
      globalPaddingMm = Number.isFinite(parsed) ? clamp(parsed, 0, 40) : 0;
      globalPaddingInput.value = String(globalPaddingMm);
      scheduleRender(0);
    });

    cellGapInput.addEventListener('input', () => {
      const parsed = parseInt(cellGapInput.value, 10);
      cellGapMm = Number.isFinite(parsed) ? clamp(parsed, 0, 30) : 0;
      scheduleRender(40);
    });
    cellGapInput.addEventListener('change', () => {
      const parsed = parseInt(cellGapInput.value, 10);
      cellGapMm = Number.isFinite(parsed) ? clamp(parsed, 0, 30) : 0;
      cellGapInput.value = String(cellGapMm);
      scheduleRender(0);
    });

    pageRangeInput.addEventListener('input', () => {
      pageRangeStr = pageRangeInput.value;
      scheduleRender(180);
    });
    pageRangeInput.addEventListener('change', () => {
      pageRangeStr = pageRangeInput.value.trim();
      pageRangeInput.value = pageRangeStr;
      scheduleRender(0);
    });

    dividerToggle.addEventListener('change', () => {
      dividerEnabled = dividerToggle.checked;
      scheduleRender(0);
    });

    zoomScaleInput.addEventListener('input', () => {
      const parsed = parseFloat(zoomScaleInput.value);
      if (!Number.isFinite(parsed)) return;
      globalScale = clamp(parsed, 0.1, 3.0);
      saveSettings();
      scheduleScaleUpdate();
    });
    zoomScaleInput.addEventListener('change', () => {
      const parsed = parseFloat(zoomScaleInput.value);
      globalScale = Number.isFinite(parsed) ? clamp(parsed, 0.1, 3.0) : 1.0;
      zoomScaleInput.value = globalScale.toFixed(2);
      saveSettings();
      scheduleScaleUpdate();
    });

    loadPresets();
    presetSelect.addEventListener('change', (e) => {
      const val = e.target.value;
      if (val) {
        applyPreset(val);
        presetNameInput.value = val;
        btnDeletePreset.classList.remove('hidden');
      } else {
        presetNameInput.value = '';
        btnDeletePreset.classList.add('hidden');
      }
    });

    btnSavePreset.addEventListener('click', () => {
      const name = presetNameInput.value.trim();
      if (!name) {
        notify('プリセット名を入力してください。', 'warn');
        presetNameInput.focus();
        return;
      }
      savePreset(name);
    });

    btnDeletePreset.addEventListener('click', () => {
      const name = presetNameInput.value.trim();
      if (name && window.confirm(`プリセット「${name}」を削除しますか？`)) {
        deletePreset(name);
      }
    });

    btnRestoreAll.addEventListener('click', () => {
      if (deletedPages.length === 0) return;
      const items = deletedPages.slice();
      items.forEach((item) => restoreDeletedItem(item));
      updateDeletedPagesTray();
      scheduleRender(0);
      notify('除外されたページをすべて復元しました', 'info');
    });

    [btnExportTop, btnExport, btnExportDrawer].forEach((btn) => {
      if (btn) btn.addEventListener('click', generateA3Pdf);
    });

    if (btnCancelLoading) {
      btnCancelLoading.addEventListener('click', () => {
        if (typeof activeCancelHandler === 'function') activeCancelHandler();
      });
    }
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !loadingOverlay.classList.contains('hidden') && typeof activeCancelHandler === 'function') {
        activeCancelHandler();
      }
    });
    [btnPrint, btnPrintDrawer].forEach((btn) => {
      if (btn) btn.addEventListener('click', generatePrintPdf);
    });
    [btnClearAll, btnClearDrawer].forEach((btn) => {
      if (btn) btn.addEventListener('click', clearLoadedPdf);
    });

    document.addEventListener('konlab:cachetoggle', (e) => {
      const enabled = e && e.detail ? e.detail.enabled : true;
      cacheStatusText = enabled ? '有効' : 'キャッシュ無効';
      updateSummaryUI();
    });

    window.addEventListener('pagehide', clearPageCache);

    tryRestoreCachedPdf();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
