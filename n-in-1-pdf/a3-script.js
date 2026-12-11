/**
 * A3 Mix & Auto-Rotate Layout Generator
 * - Page bitmap caching keyed by pageIndex + render scale
 * - Per-page A3 full-sheet toggle with automatic ghost-blank padding
 * - Auto-90° rotation preserved across zoom updates
 * - Debounced & rAF-scheduled preview updates with renderToken cancellation
 * - Vector-preserving A3 PDF export & high-quality print via pdf-lib
 */
(function () {
  'use strict';

  const PRESET_STORAGE_KEY = 'a3PrintPresets';
  const PREVIEW_MAX_WIDTH = 800;
  const PREVIEW_MAX_SCALE = 1.5;
  const PREVIEW_CACHE_TAG = `w${PREVIEW_MAX_WIDTH}_s${PREVIEW_MAX_SCALE}`;
  const DECODE_CONCURRENCY = 3;

  // State
  let currentFile = null;
  let originalPdfDoc = null;
  let pageMapping = []; // { type: 'page', pageIndex, originalOrder, isA3Full } | { type: 'blank' }
  let deletedPages = []; // { pageIndex, originalOrder, isA3Full }
  let a3Orientation = 'Landscape';
  let globalScale = 1.0;
  let uiZoom = 1.0;

  // Caching & render lifecycle
  const pageBitmapCache = new Map(); // `${pageIndex}@${scaleKey}` -> { url, isLandscape, width, height }
  const inFlightRenders = new Map();
  let renderToken = 0;
  let renderDebounceTimer = null;
  let renderRafId = null;
  let scaleRafId = null;
  let loadingMsgIdx = 0;
  let loadingMsgInterval = null;
  let isExporting = false;

  // DOM Elements
  const dropZone = document.getElementById('drop-zone');
  const fileInput = document.getElementById('file-upload');
  const fileInfo = document.getElementById('file-info');
  const fileInfoName = document.getElementById('file-info-name');
  const emptySelectBtn = document.getElementById('empty-select-btn');

  const a3OrientationSeg = document.getElementById('a3-orientation-seg');
  const zoomScaleSlider = document.getElementById('zoom-slider');
  const zoomScaleInput = document.getElementById('zoom-input');

  const presetSelect = document.getElementById('preset-select');
  const presetNameInput = document.getElementById('preset-name');
  const btnSavePreset = document.getElementById('btn-save-preset');
  const btnDeletePreset = document.getElementById('btn-delete-preset');

  const deletedPagesGroup = document.getElementById('deleted-pages-group');
  const deletedPagesList = document.getElementById('deleted-pages-list');
  const btnRestoreAll = document.getElementById('btn-restore-all');

  const btnExport = document.getElementById('btn-export');
  const btnPrint = document.getElementById('btn-print');
  const sheetSummaryBadge = document.getElementById('sheet-summary-badge');

  const btnZoomIn = document.getElementById('btn-preview-zoom-in');
  const btnZoomOut = document.getElementById('btn-preview-zoom-out');
  const previewZoomLevel = document.getElementById('preview-zoom-level');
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
    'A3最適レイアウトを計算しています...',
    'もう少々お待ちください...'
  ];

  function notify(message, type = 'info') {
    if (window.KonLabT3 && typeof window.KonLabT3.showToast === 'function') {
      window.KonLabT3.showToast(message, type);
    }
  }

  function clamp(val, min, max) {
    return Math.min(max, Math.max(min, val));
  }

  // Pack pageMapping into A3 sheets (shared by preview & PDF export)
  function packSheets(mapping) {
    const sheets = [];
    let currentSheet = [];

    for (let i = 0; i < mapping.length; i++) {
      const item = mapping[i];
      if (item.type === 'page' && item.isA3Full) {
        if (currentSheet.length > 0) {
          while (currentSheet.length < 2) {
            currentSheet.push({ type: 'ghost-blank', _mapIndex: -1 });
          }
          sheets.push(currentSheet);
          currentSheet = [];
        }
        sheets.push([{ ...item, _mapIndex: i, _ref: item }]);
      } else {
        currentSheet.push({ ...item, _mapIndex: i, _ref: item });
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
  function clearPageCache() {
    pageBitmapCache.forEach((entry) => {
      if (entry && entry.url) URL.revokeObjectURL(entry.url);
    });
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
      const renderScale = Math.min(PREVIEW_MAX_WIDTH / baseViewport.width, PREVIEW_MAX_SCALE);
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

      const entry = {
        url: URL.createObjectURL(blob),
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

  // UI Sync Helpers
  function syncOrientationUI(ori) {
    a3Orientation = ori === 'Portrait' ? 'Portrait' : 'Landscape';
    a3OrientationSeg.querySelectorAll('[data-a3-orientation]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.a3Orientation === a3Orientation);
    });
  }

  function updateSummaryBadge() {
    if (!originalPdfDoc) {
      sheetSummaryBadge.textContent = 'PDF未読込';
      sheetSummaryBadge.classList.remove('t3-badge-accent');
      return;
    }
    const sheets = packSheets(pageMapping);
    const activePages = pageMapping.filter((item) => item.type === 'page').length;
    const a3FullCount = pageMapping.filter((item) => item.type === 'page' && item.isA3Full).length;
    const oriLabel = a3Orientation === 'Portrait' ? 'A3縦' : 'A3横';
    const extra = a3FullCount > 0 ? ` · 全画面${a3FullCount}` : '';
    sheetSummaryBadge.textContent = `${activePages}ページ → ${Math.max(1, sheets.length)}枚 (${oriLabel}${extra})`;
    sheetSummaryBadge.classList.add('t3-badge-accent');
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
    if (!originalPdfDoc) {
      updateSummaryBadge();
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
      presets['デフォルト'] = { a3Orientation: 'Landscape', globalScale: 1.0 };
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

    syncOrientationUI(preset.a3Orientation || 'Landscape');
    globalScale = clamp(parseFloat(preset.globalScale) || 1.0, 0.1, 3.0);
    zoomScaleSlider.value = String(globalScale);
    zoomScaleInput.value = globalScale.toFixed(2);

    scheduleScaleUpdate();
    scheduleRender(0);
    notify(`プリセット「${name}」を適用しました`, 'info');
  }

  function savePreset(name) {
    const presets = readPresets();
    presets[name] = { a3Orientation, globalScale };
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

  // File Handling
  async function handleFile(file) {
    if (!file) return;
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    if (!isPdf) {
      notify('PDFファイルを選択してください。', 'warn');
      return;
    }

    renderToken++;
    showLoading(0, 'PDFを読み込んでいます...');

    fileInfoName.textContent = `読込中: ${file.name}`;
    fileInfo.classList.remove('hidden');

    try {
      const buffer = await file.arrayBuffer();
      const loadingTask = pdfjsLib.getDocument({ data: buffer });
      const nextDoc = await loadingTask.promise;

      clearPageCache();
      if (originalPdfDoc && typeof originalPdfDoc.destroy === 'function') {
        try {
          await originalPdfDoc.destroy();
        } catch (_) {
          // ignore
        }
      }

      currentFile = file;
      originalPdfDoc = nextDoc;
      pageMapping = [];
      deletedPages = [];

      for (let i = 0; i < originalPdfDoc.numPages; i++) {
        pageMapping.push({ type: 'page', pageIndex: i, originalOrder: i, isA3Full: false });
      }

      fileInfoName.textContent = `${file.name} (${originalPdfDoc.numPages}ページ)`;
      fileInfoName.title = file.name;
      btnExport.disabled = false;
      btnPrint.disabled = false;

      updateSummaryBadge();
      await renderLayout();
      notify(`${file.name} (${originalPdfDoc.numPages}ページ) を読み込みました`, 'success');
    } catch (err) {
      console.error(err);
      notify('PDFの読み込みに失敗しました。ファイルを確認してください。', 'error');
      if (!originalPdfDoc) {
        fileInfo.classList.add('hidden');
      }
      hideLoading();
    }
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
    if (uncached.length === 0) return true;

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

  // Render Layout
  async function renderLayout() {
    if (!originalPdfDoc) return;
    const myToken = ++renderToken;

    updateSummaryBadge();

    const uniqueIndices = [];
    const seen = new Set();
    for (let i = 0; i < pageMapping.length; i++) {
      const item = pageMapping[i];
      if (item.type === 'page' && !seen.has(item.pageIndex)) {
        seen.add(item.pageIndex);
        uniqueIndices.push(item.pageIndex);
      }
    }

    const ok = await ensurePagesCached(uniqueIndices, myToken);
    if (!ok || myToken !== renderToken) return;

    const sheetVisualWidth = 640;
    const aspect = a3Orientation === 'Portrait' ? Math.SQRT2 : 1 / Math.SQRT2;
    const sheetVisualHeight = sheetVisualWidth * aspect;

    const sheets = packSheets(pageMapping);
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

    for (let s = 0; s < sheets.length; s++) {
      const sheetItems = sheets[s];
      const isA3Sheet = sheetItems.length === 1 && sheetItems[0].isA3Full;
      const cols = isA3Sheet ? 1 : (a3Orientation === 'Portrait' ? 1 : 2);
      const rows = isA3Sheet ? 1 : (a3Orientation === 'Portrait' ? 2 : 1);

      const wrapperEl = document.createElement('div');
      wrapperEl.className = 'sheet-wrapper';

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
      sheetEl.style.padding = '0px';

      for (let i = 0; i < sheetItems.length; i++) {
        const slotItem = sheetItems[i];
        const mapIndex = slotItem._mapIndex;
        const originalRef = slotItem._ref;

        const slotEl = document.createElement('div');
        slotEl.className = 'slot';

        const overlayEl = document.createElement('div');
        overlayEl.className = 'slot-overlay';

        if (slotItem && slotItem.type !== 'ghost-blank') {
          if (slotItem.type === 'page') {
            const cached = pageBitmapCache.get(getCacheKey(slotItem.pageIndex));
            const img = document.createElement('img');
            img.className = 'page-preview-img';
            img.alt = `ページ ${slotItem.pageIndex + 1}`;
            img.dataset.baseScale = '1';
            img.dataset.rotate = '0';

            if (cached) {
              img.src = cached.url;
              const slotW = (a3Orientation === 'Portrait' ? 297 : 420) / cols;
              const slotH = (a3Orientation === 'Portrait' ? 420 : 297) / rows;
              const isSlotLandscape = slotW > slotH;

              if (cached.isLandscape !== isSlotLandscape) {
                const scaleF = isSlotLandscape ? slotW / slotH : slotH / slotW;
                img.dataset.baseScale = String(scaleF);
                img.dataset.rotate = '90';
              }
            }
            applyImageTransform(img);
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

      wrapperEl.appendChild(sheetEl);
      frag.appendChild(wrapperEl);
    }

    if (myToken !== renderToken) return;
    previewContainer.replaceChildren(frag);
    updateDeletedPagesTray();
    updateSummaryBadge();
  }

  // Vector-preserving A3 PDF Export via pdf-lib
  async function createFinalPdfBlob() {
    if (!currentFile) return null;

    const { PDFDocument, degrees } = window.PDFLib;
    const finalDoc = await PDFDocument.create();

    const freshBuffer = await currentFile.arrayBuffer();
    const srcDoc = await PDFDocument.load(freshBuffer);

    const A3_W = 841.89;
    const A3_H = 1190.55;
    const PAGE_WIDTH = a3Orientation === 'Portrait' ? Math.min(A3_W, A3_H) : Math.max(A3_W, A3_H);
    const PAGE_HEIGHT = a3Orientation === 'Portrait' ? Math.max(A3_W, A3_H) : Math.min(A3_W, A3_H);

    const sheets = packSheets(pageMapping);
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

    const indexMap = {};
    for (const variation of pageVariationsNeeded) {
      const [pageIndexStr, isA3Str] = variation.split('_');
      const idx = parseInt(pageIndexStr, 10);
      const isA3Full = isA3Str === 'true';

      const srcPage = srcDoc.getPage(idx);
      const origBox = typeof srcPage.getCropBox === 'function'
        ? srcPage.getCropBox()
        : { x: 0, y: 0, width: srcPage.getWidth(), height: srcPage.getHeight() };

      const cols = isA3Full ? 1 : (a3Orientation === 'Portrait' ? 1 : 2);
      const rows = isA3Full ? 1 : (a3Orientation === 'Portrait' ? 2 : 1);
      const cellW = PAGE_WIDTH / cols;
      const cellH = PAGE_HEIGHT / rows;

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

      const embeddedPage = await finalDoc.embedPage(srcPage, {
        left: cropX,
        bottom: cropY,
        right: cropX + cropW,
        top: cropY + cropH
      });

      indexMap[variation] = { page: embeddedPage, shouldRotate, cellW, cellH };
    }

    const maxProgress = sheets.reduce((acc, sheet) => acc + sheet.length, 0);
    showLoading(maxProgress, '高画質A3 PDFを生成中...');
    let currentProgress = 0;

    for (let s = 0; s < sheets.length; s++) {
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
          const x = col * cellW;
          const y = PAGE_HEIGHT - (row + 1) * cellH;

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

        currentProgress++;
        updateLoadingProgress(currentProgress, maxProgress);
      }

      if (s % 5 === 0) {
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    const pdfBytes = await finalDoc.save();
    return new Blob([pdfBytes], { type: 'application/pdf' });
  }

  function setExportBusy(busy) {
    isExporting = busy;
    btnExport.disabled = busy || !originalPdfDoc;
    btnPrint.disabled = busy || !originalPdfDoc;
  }

  async function generateA3Pdf() {
    if (!currentFile || isExporting) return;
    setExportBusy(true);
    showLoading(0, 'A3 PDFを書き出し中...');

    try {
      const blob = await createFinalPdfBlob();
      if (!blob) throw new Error('出力するページがありません。');

      const url = URL.createObjectURL(blob);
      const now = new Date();
      const yymmdd = `${String(now.getFullYear()).slice(-2)}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
      const baseName = currentFile.name.replace(/\.pdf$/i, '');

      const a = document.createElement('a');
      a.href = url;
      a.download = `[A3-mix]${baseName}_${yymmdd}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2500);

      notify('A3 PDFを書き出しました', 'success');
    } catch (err) {
      console.error(err);
      notify(err.message || 'PDF生成中にエラーが発生しました。', 'error');
    } finally {
      hideLoading();
      setExportBusy(false);
    }
  }

  async function generatePrintPdf() {
    if (!currentFile || isExporting) return;
    setExportBusy(true);
    showLoading(0, '印刷用A3 PDFを生成中...');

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

  // Initialization
  function init() {
    if (window.KonLabT3 && typeof window.KonLabT3.initWindowDropOverlay === 'function') {
      window.KonLabT3.initWindowDropOverlay((files) => {
        if (files && files.length > 0) handleFile(files[0]);
      });
    }

    dropZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropZone.classList.add('dragover');
    });
    dropZone.addEventListener('dragleave', (e) => {
      e.preventDefault();
      dropZone.classList.remove('dragover');
    });
    dropZone.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      dropZone.classList.remove('dragover');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        handleFile(e.dataTransfer.files[0]);
      }
    });
    dropZone.addEventListener('click', (e) => {
      if (e.target.closest('label[for="file-upload"]')) return;
      fileInput.click();
    });
    dropZone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        fileInput.click();
      }
    });

    if (emptySelectBtn) {
      emptySelectBtn.addEventListener('click', () => fileInput.click());
    }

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
      syncOrientationUI(btn.dataset.a3Orientation);
      scheduleRender(0);
    });

    zoomScaleSlider.addEventListener('input', () => {
      globalScale = clamp(parseFloat(zoomScaleSlider.value) || 1.0, 0.1, 3.0);
      zoomScaleInput.value = globalScale.toFixed(2);
      scheduleScaleUpdate();
    });
    zoomScaleInput.addEventListener('input', () => {
      const parsed = parseFloat(zoomScaleInput.value);
      if (!Number.isFinite(parsed)) return;
      globalScale = clamp(parsed, 0.1, 3.0);
      zoomScaleSlider.value = String(globalScale);
      scheduleScaleUpdate();
    });
    zoomScaleInput.addEventListener('change', () => {
      const parsed = parseFloat(zoomScaleInput.value);
      globalScale = Number.isFinite(parsed) ? clamp(parsed, 0.1, 3.0) : 1.0;
      zoomScaleSlider.value = String(globalScale);
      zoomScaleInput.value = globalScale.toFixed(2);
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

    btnExport.addEventListener('click', generateA3Pdf);
    btnPrint.addEventListener('click', generatePrintPdf);

    window.addEventListener('pagehide', clearPageCache);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
