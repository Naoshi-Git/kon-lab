/**
 * N-in-1 PDF Layout Generator v2.2.0
 * - LRU page bitmap cache (max 256 entries) + eager Sheet-1 & lazy off-screen rendering
 * - Settings persistence in localStorage (`n1pdf-settings-v2`)
 * - Last-file ArrayBuffer cache & auto-restore via KonLabT3.Cache (`n1pdf-last-file`, <= 25 MB)
 * - Paper sizes (A4/A3/B5/Letter), custom grid cols×rows, cell gap, margins, page range, dividers
 * - Docked right drawer sheet list jump & export summary
 * - Vector-preserving PDF export & high-quality print via pdf-lib
 */
(function () {
  'use strict';

  const PRESET_STORAGE_KEY = 'nIn1Presets';
  const SETTINGS_STORAGE_KEY = 'n1pdf-settings-v2';
  const LAST_FILE_CACHE_KEY = 'n1pdf-last-file';
  const MAX_PDF_CACHE_BYTES = 25 * 1024 * 1024; // 25 MB

  const PREVIEW_MAX_WIDTH = 800;
  const PREVIEW_MAX_SCALE = 1.5;
  const PREVIEW_CACHE_TAG = `w${PREVIEW_MAX_WIDTH}_s${PREVIEW_MAX_SCALE}`;
  const DECODE_CONCURRENCY = 3;
  const INITIAL_EAGER_PAGES = 16;

  const PAPER_SIZES = {
    A4: { label: 'A4', wMm: 210, hMm: 297, wPt: 595.28, hPt: 841.89 },
    A3: { label: 'A3', wMm: 297, hMm: 420, wPt: 841.89, hPt: 1190.55 },
    B5: { label: 'B5', wMm: 182, hMm: 257, wPt: 515.91, hPt: 728.50 },
    Letter: { label: 'Letter', wMm: 215.9, hMm: 279.4, wPt: 612, hPt: 792 }
  };

  // State
  let currentFileName = '';
  let currentFileSize = 0;
  let currentPdfBuffer = null;
  let originalPdfDoc = null;
  let pageMapping = []; // { type: 'page', pageIndex: number, originalOrder: number } | { type: 'blank' }
  let deletedPages = []; // { pageIndex: number, originalOrder: number }

  let paperSize = 'A4';
  let orientation = 'Portrait';
  let gridCols = 2;
  let gridRows = 2;
  let globalScale = 1.0;
  let layoutDirection = 'row';
  let marginMm = 10;
  let globalPaddingMm = 0;
  let cellGapMm = 0;
  let dividerMode = 'none';
  let pageRangeStr = '';
  let uiZoom = 1.0;
  let cacheStatusText = '待機中';

  // LRU Bitmap Cache & Render Lifecycle
  const activeBlobUrls = new Set();
  const pageBitmapCache = (window.KonLabT3 && typeof window.KonLabT3.createLRUMap === 'function')
    ? window.KonLabT3.createLRUMap(256)
    : new Map();
  const inFlightRenders = new Map();
  let pageLazyObserver = null;
  let loadToken = 0;
  let renderToken = 0;
  let renderDebounceTimer = null;
  let renderRafId = null;
  let scaleRafId = null;
  let loadingMsgIdx = 0;
  let loadingMsgInterval = null;
  let isExporting = false;

  // DOM Elements
  const fileInput = document.getElementById('file-upload');
  const btnOpenFile = document.getElementById('btn-open-file');
  const emptySelectBtn = document.getElementById('empty-select-btn');

  const nPresetGroup = document.getElementById('n-preset-group');
  const paperSizeSelect = document.getElementById('paper-size');
  const orientationSeg = document.getElementById('orientation-seg');
  const gridColsInput = document.getElementById('grid-cols-input');
  const gridRowsInput = document.getElementById('grid-rows-input');
  const layoutDirectionSelect = document.getElementById('layout-direction');
  const zoomScaleInput = document.getElementById('zoom-input');

  const globalPaddingInput = document.getElementById('global-margin-input');
  const cellGapInput = document.getElementById('cell-gap-input');
  const marginInput = document.getElementById('margin-input');
  const pageRangeInput = document.getElementById('page-range-input');
  const dividerSelect = document.getElementById('divider-select');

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

  const loadingMessages = [
    'PDFページを解析しています...',
    'プレビュー用ビットマップをキャッシュ中...',
    'レイアウトを最適化しています...',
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

  function getPresetGrid(n, ori) {
    const count = parseInt(n, 10);
    if (ori === 'Portrait') {
      switch (count) {
        case 1: return { cols: 1, rows: 1 };
        case 2: return { cols: 1, rows: 2 };
        case 4: return { cols: 2, rows: 2 };
        case 6: return { cols: 2, rows: 3 };
        case 8: return { cols: 2, rows: 4 };
        case 9: return { cols: 3, rows: 3 };
        case 16: return { cols: 4, rows: 4 };
        default: return { cols: 2, rows: 2 };
      }
    }
    switch (count) {
      case 1: return { cols: 1, rows: 1 };
      case 2: return { cols: 2, rows: 1 };
      case 4: return { cols: 2, rows: 2 };
      case 6: return { cols: 3, rows: 2 };
      case 8: return { cols: 4, rows: 2 };
      case 9: return { cols: 3, rows: 3 };
      case 16: return { cols: 4, rows: 4 };
      default: return { cols: 2, rows: 2 };
    }
  }

  // Parse page range expression (e.g., "1-5, 8, 10-12") into a Set of 0-based page indices (or null for all)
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

  function getActiveMapping() {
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

  // Settings Persistence
  function saveSettings() {
    try {
      const data = {
        paperSize,
        orientation,
        gridCols,
        gridRows,
        layoutDirection,
        globalScale,
        marginMm,
        globalPaddingMm,
        cellGapMm,
        dividerMode,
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
      if (s.paperSize && PAPER_SIZES[s.paperSize]) paperSize = s.paperSize;
      if (s.orientation === 'Portrait' || s.orientation === 'Landscape') orientation = s.orientation;
      if (Number.isFinite(s.gridCols)) gridCols = clamp(parseInt(s.gridCols, 10), 1, 6);
      if (Number.isFinite(s.gridRows)) gridRows = clamp(parseInt(s.gridRows, 10), 1, 6);
      if (s.layoutDirection === 'row' || s.layoutDirection === 'column') layoutDirection = s.layoutDirection;
      if (Number.isFinite(s.globalScale)) globalScale = clamp(parseFloat(s.globalScale), 0.1, 3.0);
      if (Number.isFinite(s.marginMm)) marginMm = clamp(parseInt(s.marginMm, 10), 0, 50);
      if (Number.isFinite(s.globalPaddingMm)) globalPaddingMm = clamp(parseInt(s.globalPaddingMm, 10), 0, 50);
      if (Number.isFinite(s.cellGapMm)) cellGapMm = clamp(parseInt(s.cellGapMm, 10), 0, 30);
      if (typeof s.dividerMode === 'string') dividerMode = s.dividerMode;
      if (typeof s.pageRangeStr === 'string') pageRangeStr = s.pageRangeStr;
    } catch (_) {
      // ignore parse errors
    }
  }

  function syncAllControlsFromState() {
    paperSizeSelect.value = paperSize;
    orientationSeg.querySelectorAll('[data-orientation]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.orientation === orientation);
    });
    gridColsInput.value = String(gridCols);
    gridRowsInput.value = String(gridRows);
    syncPresetPills();
    layoutDirectionSelect.value = layoutDirection;
    globalPaddingInput.value = String(globalPaddingMm);
    cellGapInput.value = String(cellGapMm);
    marginInput.value = String(marginMm);
    zoomScaleInput.value = globalScale.toFixed(2);
    pageRangeInput.value = pageRangeStr;
    dividerSelect.value = dividerMode;
  }

  function syncPresetPills() {
    nPresetGroup.querySelectorAll('[data-n-preset]').forEach((btn) => {
      const n = parseInt(btn.dataset.nPreset, 10);
      const expected = getPresetGrid(n, orientation);
      btn.classList.toggle('active', expected.cols === gridCols && expected.rows === gridRows);
    });
  }

  // Loading Overlay helpers
  function showLoading(maxProgress = 0, initialMessage = loadingMessages[0]) {
    loadingOverlay.classList.remove('hidden');
    loadingBarEl.style.width = '0%';
    loadingSubtextEl.textContent = maxProgress > 0 ? `0 / ${maxProgress}` : '準備中...';

    if (loadingMsgInterval) clearInterval(loadingMsgInterval);
    loadingMsgIdx = 0;
    loadingTextEl.textContent = initialMessage;

    loadingMsgInterval = setInterval(() => {
      loadingMsgIdx = (loadingMsgIdx + 1) % loadingMessages.length;
      loadingTextEl.textContent = loadingMessages[loadingMsgIdx];
    }, 2200);
  }

  function updateLoadingProgress(current, max) {
    if (max <= 0) return;
    const percent = Math.min(100, Math.round((current / max) * 100));
    loadingBarEl.style.width = `${percent}%`;
    loadingSubtextEl.textContent = `${current} / ${max} 完了 (${percent}%)`;
  }

  function hideLoading() {
    loadingOverlay.classList.add('hidden');
    if (loadingMsgInterval) {
      clearInterval(loadingMsgInterval);
      loadingMsgInterval = null;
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
  function formatPageRangeBadge(pageNums) {
    if (!pageNums.length) return '空白のみ';
    const sorted = pageNums.slice();
    const min = Math.min(...sorted);
    const max = Math.max(...sorted);
    if (sorted.length === 1) return `P.${min}`;
    let contiguous = true;
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i] !== sorted[i - 1] + 1) {
        contiguous = false;
        break;
      }
    }
    if (contiguous) return `P.${sorted[0]}–${sorted[sorted.length - 1]}`;
    return `P.${min}–${max} (${sorted.length}頁)`;
  }

  function updateExportButtonsDisabled() {
    const disabled = isExporting || !originalPdfDoc;
    [btnExportTop, btnExport, btnExportDrawer, btnPrint, btnPrintDrawer].forEach((btn) => {
      if (btn) btn.disabled = disabled;
    });
  }

  function updateSummaryUI(sheetInfos = null) {
    const paper = PAPER_SIZES[paperSize] || PAPER_SIZES.A4;
    const oriLabel = orientation === 'Portrait' ? '縦' : '横';
    const layoutText = `${paper.label}${oriLabel} · ${gridCols}×${gridRows} (${gridCols * gridRows}-up)`;
    summaryLayout.textContent = layoutText;
    summaryRange.textContent = pageRangeStr.trim() ? pageRangeStr.trim() : '全ページ';
    summaryCache.textContent = cacheStatusText;

    if (!originalPdfDoc) {
      sheetSummaryBadge.textContent = 'PDF未読込';
      sheetSummaryBadge.classList.remove('t3-badge-accent');
      summaryFilename.textContent = '未読込';
      summaryFilename.title = '';
      summaryPages.textContent = '—';
      summarySheets.textContent = '—';
      sheetListEl.innerHTML = '<div class="n1-drawer-empty">PDFを読み込むとシート一覧が表示されます</div>';
      return;
    }

    const activeList = getActiveMapping();
    const activePages = activeList.filter((e) => e.item.type === 'page').length;
    const slotsPerSheet = gridCols * gridRows;
    const totalSheets = Math.max(1, Math.ceil(activeList.length / slotsPerSheet));

    sheetSummaryBadge.textContent = `${activePages}頁 → ${totalSheets}枚 (${paper.label}${oriLabel})`;
    sheetSummaryBadge.classList.add('t3-badge-accent');

    summaryFilename.textContent = currentFileName;
    summaryFilename.title = currentFileName;
    summaryPages.textContent = `${activePages} / ${originalPdfDoc.numPages} ページ`;
    summarySheets.textContent = `${totalSheets} シート`;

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
      rangeBadge.textContent = formatPageRangeBadge(info.pageNums);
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

  function scheduleScaleUpdate() {
    if (scaleRafId !== null) return;
    scaleRafId = requestAnimationFrame(() => {
      scaleRafId = null;
      const transformVal = `scale(${globalScale})`;
      previewContainer.querySelectorAll('.page-preview-img').forEach((img) => {
        img.style.transform = transformVal;
      });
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
        paperSize: 'A4',
        orientation: 'Portrait',
        gridCols: 2,
        gridRows: 2,
        layoutDirection: 'row',
        globalScale: 1.0,
        marginMm: 10,
        globalPaddingMm: 0,
        cellGapMm: 0,
        dividerMode: 'none'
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

    paperSize = (preset.paperSize && PAPER_SIZES[preset.paperSize]) ? preset.paperSize : 'A4';
    orientation = preset.orientation === 'Landscape' ? 'Landscape' : 'Portrait';
    if (Number.isFinite(preset.gridCols) && Number.isFinite(preset.gridRows)) {
      gridCols = clamp(parseInt(preset.gridCols, 10), 1, 6);
      gridRows = clamp(parseInt(preset.gridRows, 10), 1, 6);
    } else {
      const g = getPresetGrid(preset.nValue || 4, orientation);
      gridCols = g.cols;
      gridRows = g.rows;
    }
    layoutDirection = preset.layoutDirection === 'column' ? 'column' : 'row';
    globalScale = clamp(parseFloat(preset.globalScale) || 1.0, 0.1, 3.0);
    marginMm = clamp(preset.marginMm !== undefined ? parseInt(preset.marginMm, 10) : 10, 0, 50);
    globalPaddingMm = clamp(preset.globalPaddingMm !== undefined ? parseInt(preset.globalPaddingMm, 10) : 0, 0, 50);
    cellGapMm = clamp(preset.cellGapMm !== undefined ? parseInt(preset.cellGapMm, 10) : 0, 0, 30);
    dividerMode = preset.dividerMode || 'none';

    syncAllControlsFromState();
    scheduleScaleUpdate();
    scheduleRender(0);
    notify(`プリセット「${name}」を適用しました`, 'info');
  }

  function savePreset(name) {
    const presets = readPresets();
    presets[name] = {
      paperSize,
      orientation,
      gridCols,
      gridRows,
      nValue: gridCols * gridRows,
      layoutDirection,
      globalScale,
      marginMm,
      globalPaddingMm,
      cellGapMm,
      dividerMode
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
    const myLoadToken = ++loadToken;
    renderToken++;
    showLoading(0, opts.fromCache ? 'キャッシュからPDFを復元中...' : 'PDFを読み込んでいます...');

    try {
      const keptBuffer = rawBuffer.slice(0);
      const loadingTask = pdfjsLib.getDocument({ data: keptBuffer.slice(0) });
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
          // ignore cleanup errors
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
        pageMapping.push({ type: 'page', pageIndex: i, originalOrder: i });
      }

      if (opts.fromCache) {
        cacheStatusText = `復元済 (${formatBytes(keptBuffer.byteLength)})`;
      } else {
        await cacheLastPdf(keptBuffer, fileName);
      }

      if (myLoadToken !== loadToken) return;

      updateExportButtonsDisabled();
      updateSummaryUI();
      await renderLayout();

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
      originalOrder: item.originalOrder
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

  async function hydrateLazyImage(img, myToken) {
    if (myToken !== renderToken || img.dataset.loaded === '1') return;
    const pageIndex = parseInt(img.dataset.pageIndex || '', 10);
    if (!Number.isFinite(pageIndex)) return;
    img.dataset.loaded = '1';
    try {
      const entry = await getCachedPageBitmap(pageIndex);
      if (myToken !== renderToken || !entry || !entry.url) return;
      img.src = entry.url;
      if (img.parentElement) img.parentElement.classList.remove('is-loading');
    } catch (err) {
      img.dataset.loaded = '0';
      console.error(`Lazy page ${pageIndex + 1} render error:`, err);
    }
  }

  // Render Layout
  async function renderLayout() {
    if (!originalPdfDoc) return;
    const myToken = ++renderToken;
    disconnectLazyObserver();

    const cols = gridCols;
    const rows = gridRows;
    const slotsPerSheet = cols * rows;

    const activeList = getActiveMapping();
    const uniqueIndices = [];
    const seen = new Set();
    for (let i = 0; i < activeList.length; i++) {
      const item = activeList[i].item;
      if (item.type === 'page' && !seen.has(item.pageIndex)) {
        seen.add(item.pageIndex);
        uniqueIndices.push(item.pageIndex);
      }
    }

    const eagerLimit = Math.max(slotsPerSheet * 2, INITIAL_EAGER_PAGES);
    const eagerIndices = uniqueIndices.slice(0, eagerLimit);

    const ok = await ensurePagesCached(eagerIndices, myToken);
    if (!ok || myToken !== renderToken) return;

    const paper = PAPER_SIZES[paperSize] || PAPER_SIZES.A4;
    const physicalW = orientation === 'Portrait' ? Math.min(paper.wMm, paper.hMm) : Math.max(paper.wMm, paper.hMm);
    const physicalH = orientation === 'Portrait' ? Math.max(paper.wMm, paper.hMm) : Math.min(paper.wMm, paper.hMm);

    const sheetVisualWidth = 640;
    const sheetVisualHeight = sheetVisualWidth * (physicalH / physicalW);
    const pxPerMm = sheetVisualWidth / physicalW;

    const totalSheets = Math.max(1, Math.ceil(activeList.length / slotsPerSheet));
    const frag = document.createDocumentFragment();
    const sheetInfos = [];
    const lazyImages = [];

    for (let s = 0; s < totalSheets; s++) {
      const wrapperEl = document.createElement('div');
      wrapperEl.className = 'sheet-wrapper';
      wrapperEl.id = `sheet-${s + 1}`;

      const metaEl = document.createElement('div');
      metaEl.className = 'sheet-meta';
      const oriLabel = orientation === 'Portrait' ? `${paper.label}縦` : `${paper.label}横`;
      const sideLabel = marginMm > 0
        ? (orientation === 'Portrait'
          ? (s % 2 === 0 ? '表面 · 左とじ代' : '裏面 · 右とじ代')
          : (s % 2 === 0 ? '表面 · 上とじ代' : '裏面 · 下とじ代'))
        : oriLabel;
      metaEl.innerHTML = `<span>シート ${s + 1} / ${totalSheets}</span><span>${sideLabel}</span>`;
      wrapperEl.appendChild(metaEl);

      const sheetEl = document.createElement('div');
      sheetEl.className = 'sheet';
      sheetEl.style.width = `${sheetVisualWidth}px`;
      sheetEl.style.height = `${sheetVisualHeight}px`;
      sheetEl.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
      sheetEl.style.gridTemplateRows = `repeat(${rows}, 1fr)`;
      sheetEl.style.gridAutoFlow = layoutDirection;
      sheetEl.style.gap = cellGapMm > 0 ? `${cellGapMm * pxPerMm}px` : '0px';

      let padLeft = 0;
      let padRight = 0;
      let padTop = 0;
      let padBottom = 0;

      if (marginMm > 0) {
        const marginPx = marginMm * pxPerMm;
        const marginDiv = document.createElement('div');
        marginDiv.className = 'binding-margin';

        if (orientation === 'Portrait') {
          if (s % 2 === 0) {
            padLeft = marginPx;
            marginDiv.classList.add('margin-left');
            marginDiv.style.width = `${marginPx}px`;
          } else {
            padRight = marginPx;
            marginDiv.classList.add('margin-right');
            marginDiv.style.width = `${marginPx}px`;
          }
        } else if (s % 2 === 0) {
          padTop = marginPx;
          marginDiv.classList.add('margin-top');
          marginDiv.style.height = `${marginPx}px`;
        } else {
          padBottom = marginPx;
          marginDiv.classList.add('margin-bottom');
          marginDiv.style.height = `${marginPx}px`;
        }
        sheetEl.appendChild(marginDiv);
      }

      if (globalPaddingMm > 0) {
        const globalPadPx = globalPaddingMm * pxPerMm;
        padLeft += globalPadPx;
        padRight += globalPadPx;
        padTop += globalPadPx;
        padBottom += globalPadPx;
      }

      sheetEl.style.padding = `${padTop}px ${padRight}px ${padBottom}px ${padLeft}px`;

      const pageNumsInSheet = [];

      for (let i = 0; i < slotsPerSheet; i++) {
        const activeEntry = activeList[s * slotsPerSheet + i];
        const slotItem = activeEntry ? activeEntry.item : null;
        const mapIndex = activeEntry ? activeEntry.mapIndex : -1;

        const slotEl = document.createElement('div');
        slotEl.className = 'slot';

        if (dividerMode !== 'none') {
          let col;
          let row;
          if (layoutDirection === 'column') {
            col = Math.floor(i / rows);
            row = i % rows;
          } else {
            col = i % cols;
            row = Math.floor(i / cols);
          }

          const drawV = dividerMode === 'all' || dividerMode === 'vertical' || dividerMode === 'inner';
          const drawH = dividerMode === 'all' || dividerMode === 'horizontal' || dividerMode === 'inner';
          const isFirstCol = col === 0;
          const isLastCol = col === cols - 1;
          const isFirstRow = row === 0;
          const isLastRow = row === rows - 1;

          if (drawV) {
            if (dividerMode !== 'inner' && isFirstCol) slotEl.classList.add('divider-left');
            if (!(dividerMode === 'inner' && isLastCol)) slotEl.classList.add('divider-right');
          }
          if (drawH) {
            if (dividerMode !== 'inner' && isFirstRow) slotEl.classList.add('divider-top');
            if (!(dividerMode === 'inner' && isLastRow)) slotEl.classList.add('divider-bottom');
          }
        }

        const overlayEl = document.createElement('div');
        overlayEl.className = 'slot-overlay';

        if (slotItem) {
          if (slotItem.type === 'page') {
            pageNumsInSheet.push(slotItem.pageIndex + 1);
            const cached = pageBitmapCache.get(getCacheKey(slotItem.pageIndex));
            const img = document.createElement('img');
            img.className = 'page-preview-img';
            img.alt = `ページ ${slotItem.pageIndex + 1}`;
            img.style.transform = `scale(${globalScale})`;
            if (cached && cached.url) {
              img.src = cached.url;
              img.dataset.loaded = '1';
            } else {
              img.dataset.pageIndex = String(slotItem.pageIndex);
              slotEl.classList.add('is-loading');
              lazyImages.push(img);
            }
            slotEl.appendChild(img);

            const numOverlay = document.createElement('div');
            numOverlay.className = 'page-number-overlay';
            numOverlay.textContent = String(slotItem.pageIndex + 1);
            slotEl.appendChild(numOverlay);

            const tbContent = slotToolbarTemplate.content.cloneNode(true);
            tbContent.querySelector('.btn-skip').addEventListener('click', () => {
              const removed = pageMapping.splice(mapIndex, 1)[0];
              deletedPages.push({ pageIndex: removed.pageIndex, originalOrder: removed.originalOrder });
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
        } else {
          slotEl.classList.add('is-skipped');
        }

        slotEl.appendChild(overlayEl);
        sheetEl.appendChild(slotEl);
      }

      sheetInfos.push({ sheetIndex: s, pageNums: pageNumsInSheet });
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

  // Vector-preserving PDF Export via pdf-lib
  async function createFinalPdfBlob() {
    if (!currentPdfBuffer || !originalPdfDoc) return null;

    const { PDFDocument, rgb } = window.PDFLib;
    const finalDoc = await PDFDocument.create();
    const srcDoc = await PDFDocument.load(currentPdfBuffer.slice(0));

    const paper = PAPER_SIZES[paperSize] || PAPER_SIZES.A4;
    const PAGE_WIDTH = orientation === 'Portrait' ? Math.min(paper.wPt, paper.hPt) : Math.max(paper.wPt, paper.hPt);
    const PAGE_HEIGHT = orientation === 'Portrait' ? Math.max(paper.wPt, paper.hPt) : Math.min(paper.wPt, paper.hPt);

    const cols = gridCols;
    const rows = gridRows;
    const activeList = getActiveMapping();

    const marginPt = marginMm * 2.83465;
    const globalPadPt = globalPaddingMm * 2.83465;
    const gapPt = cellGapMm * 2.83465;

    let printableW = PAGE_WIDTH - globalPadPt * 2;
    let printableH = PAGE_HEIGHT - globalPadPt * 2;

    if (marginMm > 0) {
      if (orientation === 'Portrait') printableW -= marginPt;
      else printableH -= marginPt;
    }

    const totalGapW = gapPt * Math.max(0, cols - 1);
    const totalGapH = gapPt * Math.max(0, rows - 1);
    const cellW = (printableW - totalGapW) / cols;
    const cellH = (printableH - totalGapH) / rows;

    if (cellW <= 10 || cellH <= 10) {
      throw new Error('余白またはセル間隔が大きすぎるため出力領域を確保できません。値を減らしてください。');
    }

    const pageIndicesNeeded = new Set();
    activeList.forEach(({ item }) => {
      if (item.type === 'page') pageIndicesNeeded.add(item.pageIndex);
    });

    const indicesArray = Array.from(pageIndicesNeeded).sort((a, b) => a - b);
    if (indicesArray.length === 0) return null;

    const indexMap = {};
    for (const idx of indicesArray) {
      const srcPage = srcDoc.getPage(idx);
      const origBox = typeof srcPage.getCropBox === 'function'
        ? srcPage.getCropBox()
        : { x: 0, y: 0, width: srcPage.getWidth(), height: srcPage.getHeight() };

      const baseScale = Math.min(cellW / origBox.width, cellH / origBox.height);
      const finalScale = baseScale * globalScale;

      const cropW = cellW / finalScale;
      const cropH = cellH / finalScale;
      const cropX = origBox.x + (origBox.width - cropW) / 2;
      const cropY = origBox.y + (origBox.height - cropH) / 2;

      indexMap[idx] = await finalDoc.embedPage(srcPage, {
        left: cropX,
        bottom: cropY,
        right: cropX + cropW,
        top: cropY + cropH
      });
    }

    let currentSheet = null;
    const maxProgress = activeList.length;
    showLoading(maxProgress, '高画質PDFを生成中...');

    for (let i = 0; i < activeList.length; i++) {
      const item = activeList[i].item;
      const indexInSheet = i % (cols * rows);

      if (indexInSheet === 0) {
        currentSheet = finalDoc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
      }

      if (item.type === 'page') {
        const embeddedPage = indexMap[item.pageIndex];
        let col;
        let row;
        if (layoutDirection === 'column') {
          col = Math.floor(indexInSheet / rows);
          row = indexInSheet % rows;
        } else {
          col = indexInSheet % cols;
          row = Math.floor(indexInSheet / cols);
        }

        const sheetIdx = Math.floor(i / (cols * rows));
        let gridOriginX = globalPadPt;
        let gridOriginY = globalPadPt;

        if (orientation === 'Portrait') {
          if (sheetIdx % 2 === 0) gridOriginX += marginPt;
        } else if (sheetIdx % 2 !== 0) {
          gridOriginY += marginPt;
        }

        const x = gridOriginX + col * (cellW + gapPt);
        const y = gridOriginY + printableH - (row + 1) * cellH - row * gapPt;
        currentSheet.drawPage(embeddedPage, { x, y, width: cellW, height: cellH });
      }

      updateLoadingProgress(i + 1, maxProgress);
      if ((i + 1) % 6 === 0) {
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    if (dividerMode !== 'none') {
      const pages = finalDoc.getPages();
      const color = rgb(0.5, 0.5, 0.5);
      const thickness = 0.5;
      const drawV = dividerMode === 'all' || dividerMode === 'vertical' || dividerMode === 'inner';
      const drawH = dividerMode === 'all' || dividerMode === 'horizontal' || dividerMode === 'inner';

      pages.forEach((page, sheetIdx) => {
        let gridOriginX = globalPadPt;
        let gridOriginY = globalPadPt;

        if (orientation === 'Portrait') {
          if (sheetIdx % 2 === 0) gridOriginX += marginPt;
        } else if (sheetIdx % 2 !== 0) {
          gridOriginY += marginPt;
        }

        if (drawV) {
          for (let c = 0; c <= cols; c++) {
            if (dividerMode === 'inner' && (c === 0 || c === cols)) continue;
            const lx = c === 0
              ? gridOriginX
              : c === cols
                ? gridOriginX + printableW
                : gridOriginX + c * cellW + (c - 0.5) * gapPt;
            page.drawLine({
              start: { x: lx, y: gridOriginY },
              end: { x: lx, y: gridOriginY + printableH },
              thickness,
              color
            });
          }
        }

        if (drawH) {
          for (let r = 0; r <= rows; r++) {
            if (dividerMode === 'inner' && (r === 0 || r === rows)) continue;
            const ly = r === 0
              ? gridOriginY
              : r === rows
                ? gridOriginY + printableH
                : gridOriginY + r * cellH + (r - 0.5) * gapPt;
            page.drawLine({
              start: { x: gridOriginX, y: ly },
              end: { x: gridOriginX + printableW, y: ly },
              thickness,
              color
            });
          }
        }
      });
    }

    const pdfBytes = await finalDoc.save();
    return new Blob([pdfBytes], { type: 'application/pdf' });
  }

  function setExportBusy(busy) {
    isExporting = busy;
    updateExportButtonsDisabled();
  }

  async function generateNIn1Pdf() {
    if (!currentPdfBuffer || isExporting) return;
    setExportBusy(true);
    showLoading(0, 'PDFを書き出し中...');

    try {
      const blob = await createFinalPdfBlob();
      if (!blob) throw new Error('出力するページがありません。');

      const url = URL.createObjectURL(blob);
      const now = new Date();
      const yymmdd = `${String(now.getFullYear()).slice(-2)}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
      const baseName = currentFileName.replace(/\.pdf$/i, '');

      const a = document.createElement('a');
      a.href = url;
      a.download = `[${gridCols * gridRows}-in-1]${baseName}_${yymmdd}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2500);

      notify('PDFを書き出しました', 'success');
    } catch (err) {
      console.error(err);
      notify(err.message || 'PDF生成中にエラーが発生しました。', 'error');
    } finally {
      hideLoading();
      setExportBusy(false);
    }
  }

  async function generatePrintPdf() {
    if (!currentPdfBuffer || isExporting) return;
    setExportBusy(true);
    showLoading(0, '印刷用PDFを生成中...');

    try {
      const blob = await createFinalPdfBlob();
      if (!blob) throw new Error('出力するページがありません。');

      const url = URL.createObjectURL(blob);
      window.open(url, '_blank');
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      notify('印刷用PDFを別タブで開きました', 'success');
    } catch (err) {
      console.error(err);
      notify(err.message || '印刷用データの生成中にエラーが発生しました。', 'error');
    } finally {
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
    restoreSettings();
    syncAllControlsFromState();
    updateSummaryUI();

    // Full-window drag & drop via KonLabT3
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

    // Preview zoom controls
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

    // Quick layout preset pills (2-up, 4-up, 6-up, 8-up)
    nPresetGroup.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-n-preset]');
      if (!btn) return;
      const g = getPresetGrid(btn.dataset.nPreset, orientation);
      gridCols = g.cols;
      gridRows = g.rows;
      gridColsInput.value = String(gridCols);
      gridRowsInput.value = String(gridRows);
      syncPresetPills();
      scheduleRender(0);
    });

    paperSizeSelect.addEventListener('change', (e) => {
      if (PAPER_SIZES[e.target.value]) {
        paperSize = e.target.value;
        scheduleRender(0);
      }
    });

    orientationSeg.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-orientation]');
      if (!btn) return;
      const nextOri = btn.dataset.orientation === 'Landscape' ? 'Landscape' : 'Portrait';
      if (nextOri !== orientation) {
        // Swap cols & rows when flipping orientation if non-square
        if (gridCols !== gridRows) {
          const prevCols = gridCols;
          gridCols = gridRows;
          gridRows = prevCols;
          gridColsInput.value = String(gridCols);
          gridRowsInput.value = String(gridRows);
        }
        orientation = nextOri;
        orientationSeg.querySelectorAll('[data-orientation]').forEach((b) => {
          b.classList.toggle('active', b.dataset.orientation === orientation);
        });
        syncPresetPills();
        scheduleRender(0);
      }
    });

    gridColsInput.addEventListener('change', () => {
      const parsed = parseInt(gridColsInput.value, 10);
      gridCols = Number.isFinite(parsed) ? clamp(parsed, 1, 6) : 2;
      gridColsInput.value = String(gridCols);
      syncPresetPills();
      scheduleRender(0);
    });

    gridRowsInput.addEventListener('change', () => {
      const parsed = parseInt(gridRowsInput.value, 10);
      gridRows = Number.isFinite(parsed) ? clamp(parsed, 1, 6) : 2;
      gridRowsInput.value = String(gridRows);
      syncPresetPills();
      scheduleRender(0);
    });

    layoutDirectionSelect.addEventListener('change', (e) => {
      layoutDirection = e.target.value === 'column' ? 'column' : 'row';
      scheduleRender(0);
    });

    dividerSelect.addEventListener('change', (e) => {
      dividerMode = e.target.value;
      scheduleRender(0);
    });

    // Page range filter
    pageRangeInput.addEventListener('input', () => {
      pageRangeStr = pageRangeInput.value;
      scheduleRender(180);
    });
    pageRangeInput.addEventListener('change', () => {
      pageRangeStr = pageRangeInput.value.trim();
      pageRangeInput.value = pageRangeStr;
      scheduleRender(0);
    });

    // Margins & Gap
    globalPaddingInput.addEventListener('input', () => {
      const parsed = parseInt(globalPaddingInput.value, 10);
      globalPaddingMm = Number.isFinite(parsed) ? clamp(parsed, 0, 50) : 0;
      scheduleRender(40);
    });
    globalPaddingInput.addEventListener('change', () => {
      const parsed = parseInt(globalPaddingInput.value, 10);
      globalPaddingMm = Number.isFinite(parsed) ? clamp(parsed, 0, 50) : 0;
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

    marginInput.addEventListener('input', () => {
      const parsed = parseInt(marginInput.value, 10);
      marginMm = Number.isFinite(parsed) ? clamp(parsed, 0, 50) : 0;
      scheduleRender(40);
    });
    marginInput.addEventListener('change', () => {
      const parsed = parseInt(marginInput.value, 10);
      marginMm = Number.isFinite(parsed) ? clamp(parsed, 0, 50) : 0;
      marginInput.value = String(marginMm);
      scheduleRender(0);
    });

    // Slot zoom stepper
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

    // Presets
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

    // Restore all excluded pages
    btnRestoreAll.addEventListener('click', () => {
      if (deletedPages.length === 0) return;
      const items = deletedPages.slice();
      items.forEach((item) => restoreDeletedItem(item));
      updateDeletedPagesTray();
      scheduleRender(0);
      notify('除外されたページをすべて復元しました', 'info');
    });

    // Export & Print actions
    [btnExportTop, btnExport, btnExportDrawer].forEach((btn) => {
      if (btn) btn.addEventListener('click', generateNIn1Pdf);
    });
    [btnPrint, btnPrintDrawer].forEach((btn) => {
      if (btn) btn.addEventListener('click', generatePrintPdf);
    });

    // Sync cache status when toggled in T3 Settings Modal
    document.addEventListener('konlab:cachetoggle', (e) => {
      const enabled = e && e.detail ? e.detail.enabled : true;
      cacheStatusText = enabled ? '有効' : 'キャッシュ無効';
      updateSummaryUI();
    });

    window.addEventListener('pagehide', clearPageCache);

    // Auto-restore cached PDF if available
    tryRestoreCachedPdf();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
