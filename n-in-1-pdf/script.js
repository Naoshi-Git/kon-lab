/**
 * N-in-1 PDF Layout Generator v2.2.0
 * - Multi-PDF loading, merging (including 1-up 1-page PDF merge), and PDF-level reordering
 * - Obsidian-inspired 3-level Explorer Tree (PDF > Sheet > Page) via N1ExplorerModel & N1ExplorerUI
 * - In-place hidden/excluded pages, blank page insertion, page duplication, sheet & page reordering
 * - Strict no-cross-PDF N-in-1 imposition (each PDF generates its own sheets)
 * - Explicit Clear PDF / Clear Cache action + IndexedDB auto-restore (`n1pdf-last-files`, <= 25 MB)
 * - Vector-preserving multi-PDF export & high-quality print via pdf-lib
 */
(function () {
  'use strict';

  const Model = window.N1ExplorerModel;
  const ExplorerUI = window.N1ExplorerUI;
  if (!Model || !ExplorerUI) {
    console.error('N1ExplorerModel or N1ExplorerUI is not loaded.');
    return;
  }

  const PRESET_STORAGE_KEY = 'nIn1Presets';
  const SETTINGS_STORAGE_KEY = 'n1pdf-settings-v2';
  const LAST_FILES_CACHE_KEY = 'n1pdf-last-files';
  const LEGACY_LAST_FILE_CACHE_KEY = 'n1pdf-last-file';
  const MAX_PDF_CACHE_BYTES = 25 * 1024 * 1024; // 25 MB

  const PDFJS_CDN_BASE = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174';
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
  let documents = [];
  // Source PDF pool: keeps pdfDoc & buffer alive while any page in any document references it
  const sourcePool = new Map();
  let selectedKey = '';
  let explorerSearchQuery = '';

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
  let previewCols = 1;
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
  const btnOpenFileLabel = document.getElementById('btn-open-file-label');
  const btnClearAll = document.getElementById('btn-clear-all');
  const btnClearDrawer = document.getElementById('btn-clear-drawer');
  const btnExplorerClearAll = document.getElementById('btn-explorer-clear-all');
  const btnExplorerAddPdf = document.getElementById('btn-explorer-add-pdf');
  const btnExplorerToggleAll = document.getElementById('btn-explorer-toggle-all');
  const explorerSearchInput = document.getElementById('explorer-search');
  const btnExplorerSearchClear = document.getElementById('btn-explorer-search-clear');
  const explorerHiddenBanner = document.getElementById('explorer-hidden-banner');
  const explorerHiddenCount = document.getElementById('explorer-hidden-count');
  const explorerTreeEl = document.getElementById('explorer-tree');
  const explorerFooterHint = document.getElementById('explorer-footer-hint');
  const btnRestoreAll = document.getElementById('btn-restore-all');
  const previewColsSeg = document.getElementById('preview-cols-seg');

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
  const btnCancelLoading = document.getElementById('btn-cancel-loading');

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

  // Settings Persistence
  function saveSettings() {
    try {
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({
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
        previewCols
      }));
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
      if (s.previewCols === 1 || s.previewCols === 2) previewCols = s.previewCols;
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
    syncPreviewColsUI();
  }

  function syncPreviewColsUI() {
    if (previewContainer) {
      previewContainer.classList.toggle('is-2col', previewCols === 2);
    }
    if (previewColsSeg) {
      previewColsSeg.querySelectorAll('[data-preview-cols]').forEach((btn) => {
        btn.classList.toggle('active', parseInt(btn.dataset.previewCols, 10) === previewCols);
      });
    }
  }

  function syncPresetPills() {
    nPresetGroup.querySelectorAll('[data-n-preset]').forEach((btn) => {
      const n = parseInt(btn.dataset.nPreset, 10);
      const expected = getPresetGrid(n, orientation);
      btn.classList.toggle('active', expected.cols === gridCols && expected.rows === gridRows);
    });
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

  // Bitmap Cache Management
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

  function clearDocPageCache(docId) {
    const prefix = `${docId}:`;
    if (typeof pageBitmapCache.keys === 'function') {
      const toDelete = [];
      for (const k of pageBitmapCache.keys()) {
        if (String(k).startsWith(prefix)) toDelete.push(k);
      }
      toDelete.forEach((k) => {
        const entry = pageBitmapCache.get(k);
        if (entry && entry.url) {
          URL.revokeObjectURL(entry.url);
          activeBlobUrls.delete(entry.url);
        }
        pageBitmapCache.delete(k);
      });
    }
  }

  function getCacheKey(docId, pageIndex, scaleKey = PREVIEW_CACHE_TAG) {
    return `${docId}:${pageIndex}@${scaleKey}`;
  }

  function getCachedPageBitmap(doc, pageIndex, scaleKey = PREVIEW_CACHE_TAG) {
    const key = getCacheKey(doc.id, pageIndex, scaleKey);
    if (pageBitmapCache.has(key)) return Promise.resolve(pageBitmapCache.get(key));
    if (inFlightRenders.has(key)) return inFlightRenders.get(key);

    const pdfSnapshot = doc.pdfDoc;
    const docIdSnapshot = doc.id;
    const promise = (async () => {
      const page = await pdfSnapshot.getPage(pageIndex + 1);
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

      const liveSource = getSourceDoc(docIdSnapshot);
      if (!liveSource || liveSource.pdfDoc !== pdfSnapshot) {
        return null;
      }

      const url = URL.createObjectURL(blob);
      activeBlobUrls.add(url);
      const entry = { url, width: baseViewport.width, height: baseViewport.height };
      pageBitmapCache.set(key, entry);
      return entry;
    })().finally(() => {
      inFlightRenders.delete(key);
    });

    inFlightRenders.set(key, promise);
    return promise;
  }

  function registerSourceDoc(doc) {
    if (!doc || !doc.id) return;
    sourcePool.set(doc.id, {
      id: doc.id,
      name: doc.name,
      pdfDoc: doc.pdfDoc,
      buffer: doc.buffer
    });
  }

  function getSourceDoc(sourceDocId) {
    if (!sourceDocId) return null;
    if (sourcePool.has(sourceDocId)) return sourcePool.get(sourceDocId);
    return documents.find((d) => d.id === sourceDocId) || null;
  }

  async function pruneUnusedSources() {
    const referenced = new Set();
    for (const doc of documents) {
      referenced.add(doc.id);
      for (const item of doc.items) {
        if (item.type === 'page' && item.sourceDocId) {
          referenced.add(item.sourceDocId);
        }
      }
    }
    const staleEntries = [];
    for (const [srcId, entry] of sourcePool.entries()) {
      if (!referenced.has(srcId)) {
        sourcePool.delete(srcId);
        clearDocPageCache(srcId);
        staleEntries.push(entry);
      }
    }
    for (const entry of staleEntries) {
      if (entry.pdfDoc && typeof entry.pdfDoc.destroy === 'function') {
        try { await entry.pdfDoc.destroy(); } catch (_) {}
      }
    }
  }

  // IndexedDB Multi-PDF Cache Helpers
  async function persistDocumentsToCache() {
    const cacheApi = window.KonLabT3 && window.KonLabT3.Cache;
    if (!cacheApi) {
      cacheStatusText = '利用不可';
      return;
    }
    if (!cacheApi.isEnabled()) {
      cacheStatusText = 'キャッシュ無効';
      return;
    }
    if (documents.length === 0) {
      await cacheApi.del(LAST_FILES_CACHE_KEY);
      await cacheApi.del(LEGACY_LAST_FILE_CACHE_KEY);
      cacheStatusText = 'クリア済';
      return;
    }

    const totalBytes = documents.reduce((acc, d) => acc + (d.buffer ? d.buffer.byteLength : 0), 0);
    if (totalBytes > MAX_PDF_CACHE_BYTES) {
      cacheStatusText = `25 MB超のため未保存 (${formatBytes(totalBytes)})`;
      return;
    }

    const payload = {
      files: documents.map((d) => ({
        name: d.name,
        size: d.buffer.byteLength,
        buffer: d.buffer
      })),
      savedAt: Date.now()
    };

    const ok = await cacheApi.set(LAST_FILES_CACHE_KEY, payload, { sizeBytes: totalBytes });
    if (ok) await cacheApi.del(LEGACY_LAST_FILE_CACHE_KEY);
    cacheStatusText = ok ? `保存済 (${formatBytes(totalBytes)})` : '保存スキップ';
  }

  // Empty Canvas & Clear Actions
  function renderEmptyCanvas() {
    previewContainer.innerHTML = `
      <div class="t3-empty-canvas">
        <div class="t3-empty-icon">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M8 13h8"/><path d="M8 17h5"/></svg>
        </div>
        <h2 class="t3-empty-title">PDFを開いて割付・結合を開始</h2>
        <p class="t3-empty-desc">複数のPDFをドラッグ＆ドロップで追加・結合できます。<br>右のエクスプローラーでPDF・シート・ページを直感的に並べ替え可能です。</p>
        <div class="n1-empty-actions">
          <button type="button" id="empty-select-btn" class="t3-btn t3-btn-primary">PDFを開く (複数選択可)</button>
        </div>
      </div>
    `;
    const btn = document.getElementById('empty-select-btn');
    if (btn) btn.addEventListener('click', () => fileInput.click());
  }

  async function clearAllDocuments({ silent = false } = {}) {
    renderToken++;
    const oldSources = Array.from(sourcePool.values());
    const oldDocs = documents.slice();
    documents = [];
    sourcePool.clear();
    selectedKey = '';
    pageRangeStr = '';
    if (pageRangeInput) pageRangeInput.value = '';
    saveSettings();
    clearPageCache();

    const destroyed = new Set();
    for (const d of [...oldSources, ...oldDocs]) {
      if (d && d.pdfDoc && !destroyed.has(d.pdfDoc) && typeof d.pdfDoc.destroy === 'function') {
        destroyed.add(d.pdfDoc);
        try { await d.pdfDoc.destroy(); } catch (_) {}
      }
    }

    await persistDocumentsToCache();
    renderEmptyCanvas();
    updateActionButtonsState();
    refreshExplorer(new Map());
    updateSummaryUI(new Map());
    if (!silent) notify('読み込んだPDFとキャッシュをクリアしました', 'info');
  }

  async function removeDocument(docId) {
    const idx = documents.findIndex((d) => d.id === docId);
    if (idx === -1) return;
    const [removed] = documents.splice(idx, 1);
    await pruneUnusedSources();

    await persistDocumentsToCache();
    if (documents.length === 0) {
      renderEmptyCanvas();
      updateActionButtonsState();
      refreshExplorer(new Map());
      updateSummaryUI(new Map());
      notify(`「${removed.name}」を削除しました`, 'info');
      return;
    }

    updateActionButtonsState();
    scheduleRender(0);
    notify(`「${removed.name}」を削除しました`, 'info');
  }

  // Loading PDF Buffers (Multi-PDF Append)
  async function loadPdfEntries(entries, opts = {}) {
    if (!entries || entries.length === 0) return;
    if (typeof window.pdfjsLib === 'undefined') {
      notify('PDF.js ライブラリの読み込みに失敗しました。通信環境をご確認のうえ再読み込みしてください。', 'error');
      return;
    }
    const myLoadToken = ++loadToken;
    renderToken++;
    let cancelled = false;
    let currentLoadingTask = null;

    showLoading(
      entries.length,
      opts.fromCache ? 'キャッシュからPDFを復元中...' : 'PDFを読み込み中...',
      {
        unit: 'ファイル',
        onCancel: () => {
          cancelled = true;
          loadToken++;
          renderToken++;
          if (currentLoadingTask && typeof currentLoadingTask.destroy === 'function') {
            try { currentLoadingTask.destroy(); } catch (_) {}
          }
          hideLoading();
          notify('PDFの読み込みを中止しました', 'info');
        }
      }
    );

    let addedCount = 0;
    let addedPages = 0;

    try {
      for (let i = 0; i < entries.length; i++) {
        if (cancelled || myLoadToken !== loadToken) return;
        const { buffer, name } = entries[i];
        setLoadingStage(
          opts.fromCache ? `キャッシュから復元中 (${i + 1} / ${entries.length})` : `PDFを読み込み中 (${i + 1} / ${entries.length})`,
          name,
          (i / entries.length) * 100
        );
        const keptBuffer = buffer;
        currentLoadingTask = pdfjsLib.getDocument({
          data: new Uint8Array(keptBuffer.slice(0)),
          cMapUrl: `${PDFJS_CDN_BASE}/cmaps/`,
          cMapPacked: true,
          standardFontDataUrl: `${PDFJS_CDN_BASE}/standard_fonts/`
        });
        const pdfDoc = await currentLoadingTask.promise;
        currentLoadingTask = null;

        if (cancelled || myLoadToken !== loadToken) {
          if (pdfDoc && typeof pdfDoc.destroy === 'function') {
            try { await pdfDoc.destroy(); } catch (_) {}
          }
          return;
        }

        const doc = Model.createDocument({
          name,
          size: keptBuffer.byteLength,
          numPages: pdfDoc.numPages,
          pdfDoc,
          buffer: keptBuffer
        });
        registerSourceDoc(doc);
        documents.push(doc);
        addedCount++;
        addedPages += pdfDoc.numPages;
        updateLoadingProgress(i + 1, entries.length, 'ファイル');
      }

      if (opts.fromCache) {
        const totalBytes = documents.reduce((acc, d) => acc + d.size, 0);
        cacheStatusText = `復元済 (${formatBytes(totalBytes)})`;
      }

      updateActionButtonsState();
      await renderLayout();

      if (!opts.fromCache) {
        persistDocumentsToCache()
          .then(() => updateSummaryUI(computeAllDocuments()))
          .catch(() => {});
      }

      if (opts.fromCache) {
        notify(
          documents.length > 1
            ? `前回のPDF (${documents.length}ファイル) をキャッシュから復元しました`
            : '前回のPDFをキャッシュから復元しました',
          'info'
        );
      } else if (addedCount === 1) {
        notify(`${entries[0].name} (${addedPages}ページ) を読み込みました`, 'success');
      } else if (addedCount > 1) {
        notify(`${addedCount}件のPDF (計${addedPages}ページ) を読み込みました`, 'success');
      }
    } catch (err) {
      console.error(err);
      if (!opts.fromCache) notify('PDFの読み込みに失敗しました。ファイルを確認してください。', 'error');
      hideLoading();
    }
  }

  async function handleFiles(fileList) {
    if (!fileList || fileList.length === 0) return;
    const validFiles = Array.from(fileList).filter(
      (f) => f && (f.type === 'application/pdf' || /\.pdf$/i.test(f.name))
    );
    if (validFiles.length === 0) {
      notify('PDFファイルを選択してください。', 'warn');
      return;
    }

    const entries = [];
    for (const file of validFiles) {
      entries.push({ buffer: await file.arrayBuffer(), name: file.name });
    }
    await loadPdfEntries(entries, { fromCache: false });
  }

  function computeAllDocuments() {
    const slotsPerSheet = gridCols * gridRows;
    const map = new Map();
    for (const doc of documents) {
      map.set(doc.id, Model.computeDocSheets(doc, slotsPerSheet, pageRangeStr));
    }
    return map;
  }

  function scrollToPreviewTarget(selector) {
    const el = previewContainer.querySelector(selector);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const flashClass = el.classList.contains('slot') ? 'slot-flash' : 'sheet-flash';
    el.classList.add(flashClass);
    setTimeout(() => el.classList.remove(flashClass), 900);
  }

  function refreshExplorer(computedByDocId) {
    ExplorerUI.renderExplorerTree({
      Model,
      container: explorerTreeEl,
      documents,
      computedByDocId,
      slotsPerSheet: gridCols * gridRows,
      searchQuery: explorerSearchQuery,
      selectedKey,
      formatBytes,
      callbacks: {
        onTreeChanged: () => refreshExplorer(computeAllDocuments()),
        onSelect: (key, selector) => {
          selectedKey = key;
          if (explorerTreeEl) {
            explorerTreeEl.querySelectorAll('.n1-exp-row.is-selected').forEach((el) => el.classList.remove('is-selected'));
            let targetRow = null;
            if (key.startsWith('doc:')) {
              targetRow = explorerTreeEl.querySelector(`.n1-exp-row.is-doc[data-doc-id="${key.slice(4)}"]`);
            } else if (key.startsWith('sheet:')) {
              const parts = key.split(':');
              targetRow = explorerTreeEl.querySelector(`.n1-exp-row.is-sheet[data-doc-id="${parts[1]}"][data-sheet-idx="${parts[2]}"]`);
            } else if (key.startsWith('item:')) {
              targetRow = explorerTreeEl.querySelector(`.n1-exp-row.is-item[data-item-uid="${key.slice(5)}"]`);
            }
            if (targetRow) targetRow.classList.add('is-selected');
          }
          if (selector) scrollToPreviewTarget(selector);
        },
        onMoveDoc: async (fromIdx, toIdx, pos) => {
          if (Model.reorderDocuments(documents, fromIdx, toIdx, pos)) {
            await persistDocumentsToCache();
            scheduleRender(0);
          }
        },
        onRemoveDoc: (docId) => removeDocument(docId),
        onMoveSheet: (doc, fromS, toS, pos) => {
          if (Model.reorderSheetInDoc(doc, gridCols * gridRows, pageRangeStr, fromS, toS, pos)) {
            scheduleRender(0);
          }
        },
        onMoveItem: (doc, fromUid, toUid, pos) => {
          if (Model.moveItemInDoc(doc, fromUid, toUid, pos)) scheduleRender(0);
        },
        onMoveItemAcrossDocs: (fromDocId, fromUid, toDocId, toUid, pos) => {
          if (Model.moveItemAcrossDocs(documents, fromDocId, fromUid, toDocId, toUid, pos)) {
            pruneUnusedSources();
            scheduleRender(0);
          }
        },
        onAppendItemToDoc: (fromDocId, fromUid, toDocId) => {
          if (Model.appendItemToDoc(documents, fromDocId, fromUid, toDocId)) {
            pruneUnusedSources();
            scheduleRender(0);
          }
        },
        onMoveItemOffset: (doc, uid, delta) => {
          if (Model.moveItemByOffset(doc, uid, delta)) scheduleRender(0);
        },
        onDuplicateItem: (doc, uid) => {
          Model.duplicateItem(doc, uid);
          scheduleRender(0);
        },
        onInsertBlank: (doc, uid) => {
          Model.insertBlankBefore(doc, uid);
          scheduleRender(0);
        },
        onToggleHideItem: (doc, uid) => {
          Model.toggleHideItem(doc, uid);
          scheduleRender(0);
        },
        onRemoveItem: (doc, uid) => {
          Model.removeItem(doc, uid);
          pruneUnusedSources();
          scheduleRender(0);
        }
      }
    });
  }

  function updateActionButtonsState() {
    const hasDocs = documents.length > 0;
    const exportDisabled = isExporting || !hasDocs;
    [btnExportTop, btnExport, btnExportDrawer, btnPrint, btnPrintDrawer].forEach((btn) => {
      if (btn) btn.disabled = exportDisabled;
    });
    if (btnClearAll) btnClearAll.disabled = !hasDocs || isExporting;
    if (btnClearDrawer) btnClearDrawer.disabled = !hasDocs || isExporting;
    if (btnOpenFileLabel) btnOpenFileLabel.textContent = hasDocs ? 'PDFを追加' : 'PDFを開く';
  }

  function updateSummaryUI(computedByDocId) {
    const paper = PAPER_SIZES[paperSize] || PAPER_SIZES.A4;
    const oriLabel = orientation === 'Portrait' ? '縦' : '横';
    summaryLayout.textContent = `${paper.label}${oriLabel} · ${gridCols}×${gridRows} (${gridCols * gridRows}-up)`;
    summaryRange.textContent = pageRangeStr.trim() ? pageRangeStr.trim() : '全ページ';
    summaryCache.textContent = cacheStatusText;

    if (documents.length === 0) {
      sheetSummaryBadge.textContent = 'PDF未読込';
      sheetSummaryBadge.classList.remove('t3-badge-accent');
      summaryFilename.textContent = '未読込';
      summaryFilename.title = '';
      summaryPages.textContent = '—';
      summarySheets.textContent = '—';
      explorerHiddenBanner.classList.add('hidden');
      explorerFooterHint.classList.add('hidden');
      return;
    }

    let totalActivePages = 0;
    let totalSourcePages = 0;
    let totalHidden = 0;
    let totalOutputSheets = 0;

    for (const doc of documents) {
      totalSourcePages += doc.numPages;
      const info = computedByDocId.get(doc.id);
      if (info) {
        totalActivePages += info.activePageCount;
        totalHidden += info.hiddenCount;
        totalOutputSheets += info.sheets.filter((s) => s.visibleItems.length > 0).length;
      }
    }

    const filePrefix = documents.length > 1 ? `${documents.length}PDF · ` : '';
    sheetSummaryBadge.textContent = `${filePrefix}${totalActivePages}頁 → ${totalOutputSheets}枚 (${paper.label}${oriLabel})`;
    sheetSummaryBadge.classList.add('t3-badge-accent');

    if (documents.length === 1) {
      summaryFilename.textContent = documents[0].name;
      summaryFilename.title = documents[0].name;
    } else {
      summaryFilename.textContent = `${documents.length} ファイル結合中`;
      summaryFilename.title = documents.map((d) => d.name).join('\n');
    }

    const hiddenSuffix = totalHidden > 0 ? ` (除外 ${totalHidden})` : '';
    summaryPages.textContent = `${totalActivePages} / ${totalSourcePages} 頁${hiddenSuffix}`;
    summarySheets.textContent = `${totalOutputSheets} シート`;

    if (totalHidden > 0) {
      explorerHiddenCount.textContent = `非表示(除外)ページ: ${totalHidden}頁`;
      explorerHiddenBanner.classList.remove('hidden');
    } else {
      explorerHiddenBanner.classList.add('hidden');
    }
    explorerFooterHint.classList.remove('hidden');
  }

  // Preview UI Zoom & Scale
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
    if (documents.length === 0) {
      updateSummaryUI(new Map());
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
    try { return JSON.parse(localStorage.getItem(PRESET_STORAGE_KEY)) || {}; } catch (_) { return {}; }
  }

  function writePresets(presets) {
    try { localStorage.setItem(PRESET_STORAGE_KEY, JSON.stringify(presets)); }
    catch (_) { notify('プリセットの保存に失敗しました。', 'error'); }
  }

  function loadPresets() {
    const presets = readPresets();
    if (Object.keys(presets).length === 0) {
      presets['デフォルト'] = {
        paperSize: 'A4', orientation: 'Portrait', gridCols: 2, gridRows: 2,
        layoutDirection: 'row', globalScale: 1.0, marginMm: 10,
        globalPaddingMm: 0, cellGapMm: 0, dividerMode: 'none'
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
    const preset = readPresets()[name];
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
      paperSize, orientation, gridCols, gridRows, nValue: gridCols * gridRows,
      layoutDirection, globalScale, marginMm, globalPaddingMm, cellGapMm, dividerMode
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

  // Decode uncached pages across all documents (bounded concurrency for eager & lazy passes)
  async function ensurePagesCached(tasks, myToken, totalActivePages = 0) {
    const uncached = tasks.filter(({ doc, pageIndex }) => !pageBitmapCache.has(getCacheKey(doc.id, pageIndex)));
    if (uncached.length === 0) {
      if (myToken === renderToken) hideLoading();
      return true;
    }

    const totalNote = totalActivePages > uncached.length ? `（全${totalActivePages}頁中の先頭）` : '';
    showLoading(uncached.length, `先頭プレビューを生成中...${totalNote}`, {
      unit: '頁',
      onCancel: () => {
        renderToken++;
        hideLoading();
        notify('プレビュー描画を中止しました', 'info');
      }
    });
    let completed = 0;
    let cursor = 0;

    async function worker() {
      while (cursor < uncached.length) {
        if (myToken !== renderToken) return;
        const { doc, pageIndex } = uncached[cursor++];
        try { await getCachedPageBitmap(doc, pageIndex); }
        catch (err) { console.error(`Doc ${doc.name} page ${pageIndex + 1} render error:`, err); }
        completed++;
        if (myToken === renderToken) updateLoadingProgress(completed, uncached.length, '頁');
      }
    }

    const workers = [];
    for (let w = 0; w < Math.min(DECODE_CONCURRENCY, uncached.length); w++) workers.push(worker());
    await Promise.all(workers);

    if (myToken === renderToken) {
      hideLoading();
      return true;
    }
    return false;
  }

  const lazyQueue = [];
  let lazyActiveCount = 0;
  const LAZY_CONCURRENCY = 3;

  function pumpLazyQueue() {
    while (lazyActiveCount < LAZY_CONCURRENCY && lazyQueue.length > 0) {
      const job = lazyQueue.shift();
      if (!job || job.myToken !== renderToken) continue;
      lazyActiveCount++;
      runLazyJob(job).finally(() => {
        lazyActiveCount--;
        pumpLazyQueue();
      });
    }
  }

  async function runLazyJob({ img, myToken }) {
    if (myToken !== renderToken || img.dataset.loaded === '1') return;
    const docId = img.dataset.docId || '';
    const pageIndex = parseInt(img.dataset.pageIndex || '', 10);
    const doc = getSourceDoc(docId);
    if (!doc || !Number.isFinite(pageIndex)) return;
    img.dataset.loaded = '1';
    try {
      const entry = await getCachedPageBitmap(doc, pageIndex);
      if (myToken !== renderToken || !entry || !entry.url) return;
      img.src = entry.url;
      if (img.parentElement) img.parentElement.classList.remove('is-loading');
    } catch (err) {
      img.dataset.loaded = '0';
      console.error(`Lazy doc ${doc.name} page ${pageIndex + 1} render error:`, err);
    }
  }

  function hydrateLazyImage(img, myToken) {
    if (myToken !== renderToken || img.dataset.loaded === '1') return;
    lazyQueue.push({ img, myToken });
    pumpLazyQueue();
  }

  // Render Preview Layout + Explorer
  async function renderLayout() {
    if (documents.length === 0) {
      disconnectLazyObserver();
      renderEmptyCanvas();
      refreshExplorer(new Map());
      updateSummaryUI(new Map());
      return;
    }

    const myToken = ++renderToken;
    disconnectLazyObserver();
    const computedByDocId = computeAllDocuments();

    const decodeTasks = [];
    const seen = new Set();
    for (const doc of documents) {
      const info = computedByDocId.get(doc.id);
      if (!info) continue;
      for (const sheet of info.sheets) {
        for (const entry of sheet.visibleItems) {
          if (entry.item.type === 'page') {
            const srcId = entry.item.sourceDocId || doc.id;
            const srcDoc = getSourceDoc(srcId);
            if (!srcDoc) continue;
            const k = `${srcId}:${entry.item.pageIndex}`;
            if (!seen.has(k)) {
              seen.add(k);
              decodeTasks.push({ doc: srcDoc, pageIndex: entry.item.pageIndex });
            }
          }
        }
      }
    }

    const eagerLimit = Math.max(gridCols * gridRows * 2, INITIAL_EAGER_PAGES);
    const eagerTasks = decodeTasks.slice(0, eagerLimit);
    const ok = await ensurePagesCached(eagerTasks, myToken, decodeTasks.length);
    if (!ok || myToken !== renderToken) return;

    const cols = gridCols;
    const rows = gridRows;
    const slotsPerSheet = cols * rows;

    const paper = PAPER_SIZES[paperSize] || PAPER_SIZES.A4;
    const physicalW = orientation === 'Portrait' ? Math.min(paper.wMm, paper.hMm) : Math.max(paper.wMm, paper.hMm);
    const physicalH = orientation === 'Portrait' ? Math.max(paper.wMm, paper.hMm) : Math.min(paper.wMm, paper.hMm);
    previewContainer.style.setProperty('--sheet-aspect', `${physicalW} / ${physicalH}`);

    const sheetVisualWidth = 640;
    const sheetVisualHeight = sheetVisualWidth * (physicalH / physicalW);
    const pxPerMm = sheetVisualWidth / physicalW;

    let totalGlobalSheets = 0;
    for (const doc of documents) {
      const info = computedByDocId.get(doc.id);
      if (info) totalGlobalSheets += info.sheets.filter((s) => s.visibleItems.length > 0).length;
    }

    const frag = document.createDocumentFragment();
    const lazyImages = [];
    let globalSheetCounter = 0;

    for (const doc of documents) {
      const info = computedByDocId.get(doc.id);
      if (!info) continue;
      const activeSheets = info.sheets.filter((s) => s.visibleItems.length > 0);

      if (documents.length > 1) {
        const divider = document.createElement('div');
        divider.className = 'n1-doc-divider';
        divider.dataset.docSection = doc.id;
        divider.innerHTML = `
          <span class="n1-doc-divider-left">
            <span class="n1-exp-icon is-pdf">${ExplorerUI.ICONS.pdf}</span>
            <span class="n1-doc-divider-name"></span>
          </span>
          <span class="n1-doc-divider-meta">${slotsPerSheet === 1 ? `${info.activePageCount}頁` : `${info.activePageCount}頁 · ${activeSheets.length}シート`}</span>
        `;
        divider.querySelector('.n1-doc-divider-name').textContent = doc.name;
        frag.appendChild(divider);
      }

      if (activeSheets.length === 0) {
        const emptyNotice = document.createElement('div');
        emptyNotice.className = 'sheet-wrapper';
        emptyNotice.id = `sheet-${doc.id}-0`;
        emptyNotice.innerHTML = `<div class="n1-drawer-empty" style="width:${sheetVisualWidth}px;max-width:100%;">「${doc.name.replace(/</g, '&lt;')}」はすべてのページが除外または範囲外です。右のエクスプローラーから復元できます。</div>`;
        frag.appendChild(emptyNotice);
        continue;
      }

      for (const sheet of activeSheets) {
        const s = globalSheetCounter++;
        const wrapperEl = document.createElement('div');
        wrapperEl.className = 'sheet-wrapper';
        wrapperEl.id = `sheet-${doc.id}-${sheet.sheetIndexInDoc}`;
        wrapperEl.dataset.globalSheet = String(s + 1);

        const metaEl = document.createElement('div');
        metaEl.className = 'sheet-meta';
        const oriLabel = orientation === 'Portrait' ? `${paper.label}縦` : `${paper.label}横`;
        const sideLabel = marginMm > 0
          ? (orientation === 'Portrait'
            ? (s % 2 === 0 ? '表面 · 左とじ代' : '裏面 · 右とじ代')
            : (s % 2 === 0 ? '表面 · 上とじ代' : '裏面 · 下とじ代'))
          : oriLabel;
        const origNo = sheet.originalSheetNo || (sheet.sheetIndexInDoc + 1);
        const reorderedNote = origNo !== sheet.sheetIndexInDoc + 1 ? ` · 元シート ${origNo}` : '';
        const leftSpan = document.createElement('span');
        leftSpan.textContent = documents.length > 1
          ? `シート ${s + 1} / ${totalGlobalSheets}（${doc.name} #${sheet.sheetIndexInDoc + 1}${reorderedNote}）`
          : (origNo !== sheet.sheetIndexInDoc + 1
            ? `出力 #${s + 1} / ${totalGlobalSheets}（元シート ${origNo}）`
            : `シート ${s + 1} / ${totalGlobalSheets}`);
        const rightSpan = document.createElement('span');
        rightSpan.textContent = sideLabel;
        metaEl.append(leftSpan, rightSpan);
        wrapperEl.appendChild(metaEl);

        const sheetEl = document.createElement('div');
        sheetEl.className = 'sheet';
        sheetEl.style.width = `${sheetVisualWidth}px`;
        sheetEl.style.height = `${sheetVisualHeight}px`;
        sheetEl.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
        sheetEl.style.gridTemplateRows = `repeat(${rows}, 1fr)`;
        sheetEl.style.gridAutoFlow = layoutDirection;
        sheetEl.style.gap = cellGapMm > 0 ? `${cellGapMm * pxPerMm}px` : '0px';

        let padLeft = 0; let padRight = 0; let padTop = 0; let padBottom = 0;
        if (marginMm > 0) {
          const marginPx = marginMm * pxPerMm;
          const marginDiv = document.createElement('div');
          marginDiv.className = 'binding-margin';
          if (orientation === 'Portrait') {
            if (s % 2 === 0) { padLeft = marginPx; marginDiv.classList.add('margin-left'); marginDiv.style.width = `${marginPx}px`; }
            else { padRight = marginPx; marginDiv.classList.add('margin-right'); marginDiv.style.width = `${marginPx}px`; }
          } else if (s % 2 === 0) {
            padTop = marginPx; marginDiv.classList.add('margin-top'); marginDiv.style.height = `${marginPx}px`;
          } else {
            padBottom = marginPx; marginDiv.classList.add('margin-bottom'); marginDiv.style.height = `${marginPx}px`;
          }
          sheetEl.appendChild(marginDiv);
        }

        if (globalPaddingMm > 0) {
          const gp = globalPaddingMm * pxPerMm;
          padLeft += gp; padRight += gp; padTop += gp; padBottom += gp;
        }
        sheetEl.style.padding = `${padTop}px ${padRight}px ${padBottom}px ${padLeft}px`;

        for (let i = 0; i < slotsPerSheet; i++) {
          const entry = sheet.visibleItems[i] || null;
          const slotItem = entry ? entry.item : null;

          const slotEl = document.createElement('div');
          slotEl.className = 'slot';
          if (slotItem) {
            slotEl.dataset.itemUid = slotItem.uid;
            slotEl.dataset.docId = doc.id;
          }

          if (dividerMode !== 'none') {
            const col = layoutDirection === 'column' ? Math.floor(i / rows) : (i % cols);
            const row = layoutDirection === 'column' ? (i % rows) : Math.floor(i / cols);
            const drawV = dividerMode === 'all' || dividerMode === 'vertical' || dividerMode === 'inner';
            const drawH = dividerMode === 'all' || dividerMode === 'horizontal' || dividerMode === 'inner';
            if (drawV) {
              if (dividerMode !== 'inner' && col === 0) slotEl.classList.add('divider-left');
              if (!(dividerMode === 'inner' && col === cols - 1)) slotEl.classList.add('divider-right');
            }
            if (drawH) {
              if (dividerMode !== 'inner' && row === 0) slotEl.classList.add('divider-top');
              if (!(dividerMode === 'inner' && row === rows - 1)) slotEl.classList.add('divider-bottom');
            }
          }

          const overlayEl = document.createElement('div');
          overlayEl.className = 'slot-overlay';

          if (slotItem) {
            if (slotItem.type === 'page') {
              const srcId = slotItem.sourceDocId || doc.id;
              const srcName = slotItem.sourceDocName || doc.name;
              const cached = pageBitmapCache.get(getCacheKey(srcId, slotItem.pageIndex));
              const img = document.createElement('img');
              img.className = 'page-preview-img';
              img.decoding = 'async';
              img.alt = `${srcName} ページ ${slotItem.pageIndex + 1}`;
              img.style.transform = `scale(${globalScale})`;
              if (cached && cached.url) {
                img.src = cached.url;
                img.dataset.loaded = '1';
              } else {
                img.dataset.docId = srcId;
                img.dataset.pageIndex = String(slotItem.pageIndex);
                slotEl.classList.add('is-loading');
                lazyImages.push(img);
              }
              slotEl.appendChild(img);

              const numOverlay = document.createElement('div');
              numOverlay.className = 'page-number-overlay';
              numOverlay.textContent = String(slotItem.pageIndex + 1);
              slotEl.appendChild(numOverlay);

              if (entry.copyNumber > 1) {
                const badge = document.createElement('div');
                badge.className = 'copy-badge';
                badge.textContent = `複製 [${entry.copyNumber}]`;
                slotEl.appendChild(badge);
                img.classList.add('is-duplicate');
              }

              if (entry.isForeign && srcName) {
                const srcBadge = document.createElement('div');
                srcBadge.className = 'slot-source-badge';
                srcBadge.textContent = typeof ExplorerUI.formatShortSourceName === 'function'
                  ? ExplorerUI.formatShortSourceName(srcName, 14)
                  : srcName;
                srcBadge.title = `元PDF: ${srcName} (P.${slotItem.pageIndex + 1})`;
                slotEl.appendChild(srcBadge);
              }

              const tbContent = slotToolbarTemplate.content.cloneNode(true);
              tbContent.querySelector('.btn-duplicate').addEventListener('click', () => {
                Model.duplicateItem(doc, slotItem.uid);
                scheduleRender(0);
              });
              tbContent.querySelector('.btn-skip').addEventListener('click', () => {
                Model.toggleHideItem(doc, slotItem.uid);
                scheduleRender(0);
              });
              tbContent.querySelector('.btn-blank').addEventListener('click', () => {
                Model.insertBlankBefore(doc, slotItem.uid);
                scheduleRender(0);
              });
              overlayEl.appendChild(tbContent);
            } else if (slotItem.type === 'blank') {
              slotEl.classList.add('is-skipped');
              const tbContent = emptySlotToolbarTemplate.content.cloneNode(true);
              tbContent.querySelector('.btn-remove-blank').addEventListener('click', () => {
                Model.removeItem(doc, slotItem.uid);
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

        wrapperEl.appendChild(sheetEl);
        frag.appendChild(wrapperEl);
      }
    }

    if (myToken !== renderToken) return;
    previewContainer.replaceChildren(frag);
    refreshExplorer(computedByDocId);
    updateSummaryUI(computedByDocId);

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

  // Vector-preserving Multi-PDF Export via pdf-lib
  async function createFinalPdfBlob() {
    if (documents.length === 0) return null;
    if (!window.PDFLib) {
      throw new Error('pdf-lib ライブラリの読み込みに失敗しました。再読み込みしてやり直してください。');
    }

    const { PDFDocument, rgb } = window.PDFLib;
    const finalDoc = await PDFDocument.create();

    const paper = PAPER_SIZES[paperSize] || PAPER_SIZES.A4;
    const PAGE_WIDTH = orientation === 'Portrait' ? Math.min(paper.wPt, paper.hPt) : Math.max(paper.wPt, paper.hPt);
    const PAGE_HEIGHT = orientation === 'Portrait' ? Math.max(paper.wPt, paper.hPt) : Math.min(paper.wPt, paper.hPt);

    const cols = gridCols;
    const rows = gridRows;
    const computedByDocId = computeAllDocuments();

    const marginPt = marginMm * 2.83465;
    const globalPadPt = globalPaddingMm * 2.83465;
    const gapPt = cellGapMm * 2.83465;

    let printableW = PAGE_WIDTH - globalPadPt * 2;
    let printableH = PAGE_HEIGHT - globalPadPt * 2;
    if (marginMm > 0) {
      if (orientation === 'Portrait') printableW -= marginPt;
      else printableH -= marginPt;
    }

    const cellW = (printableW - gapPt * Math.max(0, cols - 1)) / cols;
    const cellH = (printableH - gapPt * Math.max(0, rows - 1)) / rows;
    if (cellW <= 10 || cellH <= 10) {
      throw new Error('余白またはセル間隔が大きすぎるため出力領域を確保できません。値を減らしてください。');
    }

    const checkExportCancelled = () => {
      if (exportCancelled) {
        const err = new Error('CANCELLED');
        err.isCancel = true;
        throw err;
      }
    };

    const activeDocEntries = [];
    let totalOutputSheets = 0;
    let totalVisibleSlots = 0;
    for (const doc of documents) {
      const info = computedByDocId.get(doc.id);
      if (!info) continue;
      const activeSheets = info.sheets.filter((s) => s.visibleItems.length > 0);
      if (activeSheets.length === 0) continue;
      activeDocEntries.push({ doc, activeSheets });
      totalOutputSheets += activeSheets.length;
      for (const sheet of activeSheets) totalVisibleSlots += sheet.visibleItems.length;
    }
    if (totalOutputSheets === 0) return null;

    // Pre-collect needed page indices grouped by sourceDocId across all active sheets
    // so each unique source PDF is loaded and batch-embedded ONCE (preserving shared resource dedup)
    const indicesBySourceId = new Map();
    for (const { doc, activeSheets } of activeDocEntries) {
      for (const sheet of activeSheets) {
        for (const { item } of sheet.visibleItems) {
          if (item.type !== 'page') continue;
          const srcId = item.sourceDocId || doc.id;
          if (!indicesBySourceId.has(srcId)) indicesBySourceId.set(srcId, new Set());
          indicesBySourceId.get(srcId).add(item.pageIndex);
        }
      }
    }

    const sourceIds = Array.from(indicesBySourceId.keys());
    const embeddedBySource = new Map();

    for (let sIdx = 0; sIdx < sourceIds.length; sIdx++) {
      checkExportCancelled();
      const srcId = sourceIds[sIdx];
      const srcEntry = getSourceDoc(srcId);
      if (!srcEntry || !srcEntry.buffer) {
        throw new Error('参照元のPDFデータが見つかりませんでした。再度PDFを読み込んでください。');
      }
      const sortedIndices = Array.from(indicesBySourceId.get(srcId)).sort((a, b) => a - b);

      setLoadingStage(
        `ソースPDFを解析・埋め込み中 (${sIdx + 1} / ${sourceIds.length} ファイル)`,
        `${srcEntry.name} · 対象 ${sortedIndices.length} ページ → 出力 ${totalOutputSheets} シート`,
        Math.round((sIdx / Math.max(1, sourceIds.length)) * 35)
      );
      await new Promise((r) => setTimeout(r, 0));
      checkExportCancelled();

      const srcDoc = await PDFDocument.load(new Uint8Array(srcEntry.buffer));
      checkExportCancelled();

      const srcPages = [];
      const boundingBoxes = [];
      for (const idx of sortedIndices) {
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
        srcPages.push(srcPage);
        boundingBoxes.push({
          left: cropX, bottom: cropY, right: cropX + cropW, top: cropY + cropH
        });
      }

      const embeddedPages = srcPages.length > 0
        ? await finalDoc.embedPages(srcPages, boundingBoxes)
        : [];
      checkExportCancelled();

      const indexMap = {};
      for (let k = 0; k < sortedIndices.length; k++) {
        indexMap[sortedIndices[k]] = embeddedPages[k];
      }
      embeddedBySource.set(srcId, indexMap);
    }

    let completedSheets = 0;
    let globalSheetIdx = 0;

    for (let docIdx = 0; docIdx < activeDocEntries.length; docIdx++) {
      const { doc, activeSheets } = activeDocEntries[docIdx];
      for (const sheet of activeSheets) {
        checkExportCancelled();
        const currentSheet = finalDoc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
        const sheetIdx = globalSheetIdx++;
        let gridOriginX = globalPadPt;
        let gridOriginY = globalPadPt;
        if (orientation === 'Portrait') {
          if (sheetIdx % 2 === 0) gridOriginX += marginPt;
        } else if (sheetIdx % 2 !== 0) {
          gridOriginY += marginPt;
        }

        for (let i = 0; i < sheet.visibleItems.length; i++) {
          const item = sheet.visibleItems[i].item;
          if (item.type === 'page') {
            const srcId = item.sourceDocId || doc.id;
            const indexMap = embeddedBySource.get(srcId);
            const embeddedPage = indexMap && indexMap[item.pageIndex];
            if (!embeddedPage) continue;
            const col = layoutDirection === 'column' ? Math.floor(i / rows) : (i % cols);
            const row = layoutDirection === 'column' ? (i % rows) : Math.floor(i / cols);
            const x = gridOriginX + col * (cellW + gapPt);
            const y = gridOriginY + printableH - (row + 1) * cellH - row * gapPt;
            currentSheet.drawPage(embeddedPage, { x, y, width: cellW, height: cellH });
          }
        }
        completedSheets++;
        const pct = 35 + Math.round((completedSheets / totalOutputSheets) * 50);
        setLoadingStage(
          `シートを構成中 (${completedSheets} / ${totalOutputSheets} シート)`,
          `配置済み ${totalVisibleSlots} ページ枠 · ${pct}%`,
          pct
        );
        if (completedSheets % 3 === 0) await new Promise((r) => setTimeout(r, 0));
      }
    }

    checkExportCancelled();
    if (dividerMode !== 'none') {
      setLoadingStage('分割線を描画中...', `${totalOutputSheets} シート`, 88);
      await new Promise((r) => setTimeout(r, 0));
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
            const lx = c === 0 ? gridOriginX : c === cols ? gridOriginX + printableW : gridOriginX + c * cellW + (c - 0.5) * gapPt;
            page.drawLine({ start: { x: lx, y: gridOriginY }, end: { x: lx, y: gridOriginY + printableH }, thickness, color });
          }
        }
        if (drawH) {
          for (let r = 0; r <= rows; r++) {
            if (dividerMode === 'inner' && (r === 0 || r === rows)) continue;
            const ly = r === 0 ? gridOriginY : r === rows ? gridOriginY + printableH : gridOriginY + r * cellH + (r - 0.5) * gapPt;
            page.drawLine({ start: { x: gridOriginX, y: ly }, end: { x: gridOriginX + printableW, y: ly }, thickness, color });
          }
        }
      });
    }

    checkExportCancelled();
    setLoadingStage(
      'PDFファイルを書き出し中...',
      `${totalOutputSheets} シートを圧縮・保存しています（重いPDFは数秒かかります）`,
      92
    );
    await new Promise((r) => setTimeout(r, 0));
    checkExportCancelled();

    const pdfBytes = await finalDoc.save({ useObjectStreams: true });
    checkExportCancelled();
    try {
      return new Blob([pdfBytes], { type: 'application/pdf' });
    } catch (blobErr) {
      throw new Error('出力PDFサイズがブラウザの上限を超えました。ページ範囲を分割して書き出してください。');
    }
  }

  function setExportBusy(busy) {
    isExporting = busy;
    updateActionButtonsState();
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

  async function generateNIn1Pdf() {
    if (documents.length === 0 || isExporting) return;
    setExportBusy(true);
    startExportLoading('PDFを書き出し中...');
    try {
      const blob = await createFinalPdfBlob();
      if (!blob) throw new Error('出力するページがありません。');
      const url = URL.createObjectURL(blob);
      const now = new Date();
      const yymmdd = `${String(now.getFullYear()).slice(-2)}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
      const nUp = gridCols * gridRows;
      const baseName = documents.length === 1
        ? documents[0].name.replace(/\.pdf$/i, '')
        : `merged_${documents.length}files`;
      const prefix = nUp === 1 && documents.length > 1 ? '[結合]' : `[${nUp}-in-1]`;

      const a = document.createElement('a');
      a.href = url;
      a.download = `${prefix}${baseName}_${yymmdd}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2500);
      notify('PDFを書き出しました', 'success');
    } catch (err) {
      if (err && err.isCancel) {
        notify('PDFの書き出しを中止しました', 'info');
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
    if (documents.length === 0 || isExporting) return;
    // Open tab synchronously inside user gesture so Safari/Firefox do not block it
    const printWin = window.open('', '_blank');
    setExportBusy(true);
    startExportLoading('印刷用PDFを生成中...');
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
        notify('印刷用PDFの生成を中止しました', 'info');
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

  async function tryRestoreCachedPdfs() {
    const cacheApi = window.KonLabT3 && window.KonLabT3.Cache;
    if (!cacheApi || !cacheApi.isEnabled()) {
      cacheStatusText = cacheApi ? 'キャッシュ無効' : '利用不可';
      updateSummaryUI(new Map());
      return;
    }
    try {
      const multi = await cacheApi.get(LAST_FILES_CACHE_KEY);
      if (multi && Array.isArray(multi.files) && multi.files.length > 0) {
        const valid = multi.files.filter((f) => f && f.buffer && f.name);
        if (valid.length > 0) {
          await loadPdfEntries(valid, { fromCache: true });
          return;
        }
      }
      const legacy = await cacheApi.get(LEGACY_LAST_FILE_CACHE_KEY);
      if (legacy && legacy.buffer && legacy.name) {
        await loadPdfEntries([{ buffer: legacy.buffer, name: legacy.name }], { fromCache: true });
      }
    } catch (_) {
      // ignore restore errors
    }
  }

  function init() {
    if (typeof window.pdfjsLib !== 'undefined') {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = `${PDFJS_CDN_BASE}/pdf.worker.min.js`;
    }
    restoreSettings();
    syncAllControlsFromState();
    updateActionButtonsState();
    updateSummaryUI(new Map());

    if (window.KonLabT3 && typeof window.KonLabT3.initWindowDropOverlay === 'function') {
      window.KonLabT3.initWindowDropOverlay((files) => {
        if (files && files.length > 0) handleFiles(files);
      });
    }

    if (btnOpenFile) btnOpenFile.addEventListener('click', () => fileInput.click());
    if (btnExplorerAddPdf) btnExplorerAddPdf.addEventListener('click', () => fileInput.click());
    const initialEmptyBtn = document.getElementById('empty-select-btn');
    if (initialEmptyBtn) initialEmptyBtn.addEventListener('click', () => fileInput.click());

    fileInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files.length > 0) {
        handleFiles(e.target.files);
        fileInput.value = '';
      }
    });

    [btnClearAll, btnClearDrawer, btnExplorerClearAll].forEach((btn) => {
      if (btn) btn.addEventListener('click', () => { if (documents.length > 0) clearAllDocuments(); });
    });

    if (explorerSearchInput) {
      let searchDebounce = null;
      explorerSearchInput.addEventListener('input', () => {
        explorerSearchQuery = explorerSearchInput.value;
        if (btnExplorerSearchClear) btnExplorerSearchClear.classList.toggle('hidden', !explorerSearchQuery);
        if (searchDebounce) clearTimeout(searchDebounce);
        searchDebounce = setTimeout(() => {
          searchDebounce = null;
          refreshExplorer(computeAllDocuments());
        }, 140);
      });
    }
    if (btnExplorerSearchClear) {
      btnExplorerSearchClear.addEventListener('click', () => {
        explorerSearchQuery = '';
        explorerSearchInput.value = '';
        btnExplorerSearchClear.classList.add('hidden');
        refreshExplorer(computeAllDocuments());
        explorerSearchInput.focus();
      });
    }

    if (btnExplorerToggleAll) {
      btnExplorerToggleAll.addEventListener('click', () => {
        if (documents.length === 0) return;
        const nextOpen = !documents.some((d) => d.expanded);
        const computed = computeAllDocuments();
        documents.forEach((d) => {
          d.expanded = nextOpen;
          const info = computed.get(d.id);
          if (info) info.sheets.forEach((s) => { d.sheetExpanded[s.sheetIndexInDoc] = nextOpen; });
        });
        refreshExplorer(computed);
      });
    }

    if (previewColsSeg) {
      previewColsSeg.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-preview-cols]');
        if (!btn) return;
        const nextCols = parseInt(btn.dataset.previewCols, 10) === 2 ? 2 : 1;
        if (nextCols !== previewCols) {
          previewCols = nextCols;
          saveSettings();
          syncPreviewColsUI();
        }
      });
    }
    btnZoomIn.addEventListener('click', () => { uiZoom = clamp(Number((uiZoom + 0.1).toFixed(2)), 0.3, 3.0); updateUIZoom(); });
    btnZoomOut.addEventListener('click', () => { uiZoom = clamp(Number((uiZoom - 0.1).toFixed(2)), 0.3, 3.0); updateUIZoom(); });
    previewZoomLevel.addEventListener('click', () => { uiZoom = 1.0; updateUIZoom(); });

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
      if (PAPER_SIZES[e.target.value]) { paperSize = e.target.value; scheduleRender(0); }
    });

    orientationSeg.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-orientation]');
      if (!btn) return;
      const nextOri = btn.dataset.orientation === 'Landscape' ? 'Landscape' : 'Portrait';
      if (nextOri !== orientation) {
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
    dividerSelect.addEventListener('change', (e) => { dividerMode = e.target.value; scheduleRender(0); });

    pageRangeInput.addEventListener('input', () => { pageRangeStr = pageRangeInput.value; scheduleRender(180); });
    pageRangeInput.addEventListener('change', () => { pageRangeStr = pageRangeInput.value.trim(); pageRangeInput.value = pageRangeStr; scheduleRender(0); });

    globalPaddingInput.addEventListener('input', () => { globalPaddingMm = clamp(parseInt(globalPaddingInput.value, 10) || 0, 0, 50); scheduleRender(40); });
    globalPaddingInput.addEventListener('change', () => { globalPaddingMm = clamp(parseInt(globalPaddingInput.value, 10) || 0, 0, 50); globalPaddingInput.value = String(globalPaddingMm); scheduleRender(0); });
    cellGapInput.addEventListener('input', () => { cellGapMm = clamp(parseInt(cellGapInput.value, 10) || 0, 0, 30); scheduleRender(40); });
    cellGapInput.addEventListener('change', () => { cellGapMm = clamp(parseInt(cellGapInput.value, 10) || 0, 0, 30); cellGapInput.value = String(cellGapMm); scheduleRender(0); });
    marginInput.addEventListener('input', () => { marginMm = clamp(parseInt(marginInput.value, 10) || 0, 0, 50); scheduleRender(40); });
    marginInput.addEventListener('change', () => { marginMm = clamp(parseInt(marginInput.value, 10) || 0, 0, 50); marginInput.value = String(marginMm); scheduleRender(0); });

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
      if (val) { applyPreset(val); presetNameInput.value = val; btnDeletePreset.classList.remove('hidden'); }
      else { presetNameInput.value = ''; btnDeletePreset.classList.add('hidden'); }
    });
    btnSavePreset.addEventListener('click', () => {
      const name = presetNameInput.value.trim();
      if (!name) { notify('プリセット名を入力してください。', 'warn'); presetNameInput.focus(); return; }
      savePreset(name);
    });
    btnDeletePreset.addEventListener('click', () => {
      const name = presetNameInput.value.trim();
      if (name && window.confirm(`プリセット「${name}」を削除しますか？`)) deletePreset(name);
    });

    btnRestoreAll.addEventListener('click', () => {
      const restored = Model.restoreAllHidden(documents);
      if (restored > 0) {
        scheduleRender(0);
        notify(`除外されたページ (${restored}頁) をすべて復元しました`, 'info');
      }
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

    [btnExportTop, btnExport, btnExportDrawer].forEach((btn) => { if (btn) btn.addEventListener('click', generateNIn1Pdf); });
    [btnPrint, btnPrintDrawer].forEach((btn) => { if (btn) btn.addEventListener('click', generatePrintPdf); });

    document.addEventListener('konlab:cachetoggle', (e) => {
      const enabled = e && e.detail ? e.detail.enabled : true;
      cacheStatusText = enabled ? '有効' : 'キャッシュ無効';
      updateSummaryUI(computeAllDocuments());
    });

    window.addEventListener('pagehide', clearPageCache);

    window.__N1_DEBUG__ = {
      getState: () => ({
        docCount: documents.length,
        sourcePoolSize: sourcePool.size,
        documents: documents.map((d) => ({
          id: d.id,
          name: d.name,
          numPages: d.numPages,
          items: d.items.map((it) => ({ ...it }))
        })),
        gridCols,
        gridRows,
        paperSize,
        orientation,
        cacheStatusText
      }),
      createFinalPdfBlob
    };

    tryRestoreCachedPdfs();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
