/**
 * N-in-1 PDF Layout Generator
 * - Page bitmap caching keyed by pageIndex + render scale
 * - Debounced & rAF-scheduled preview updates with renderToken cancellation
 * - Vector-preserving PDF export & high-quality print via pdf-lib
 */
(function () {
  'use strict';

  const PRESET_STORAGE_KEY = 'nIn1Presets';
  const PREVIEW_MAX_WIDTH = 800;
  const PREVIEW_MAX_SCALE = 1.5;
  const PREVIEW_CACHE_TAG = `w${PREVIEW_MAX_WIDTH}_s${PREVIEW_MAX_SCALE}`;
  const DECODE_CONCURRENCY = 3;

  // State
  let currentFile = null;
  let originalPdfDoc = null;
  let pageMapping = []; // { type: 'page', pageIndex: number, originalOrder: number } | { type: 'blank' }
  let deletedPages = []; // { pageIndex: number, originalOrder: number }
  let nValue = 4;
  let orientation = 'Portrait';
  let globalScale = 1.0;
  let layoutDirection = 'row';
  let marginMm = 10;
  let globalPaddingMm = 0;
  let dividerMode = 'none';
  let uiZoom = 1.0;

  // Caching & render lifecycle
  const pageBitmapCache = new Map(); // `${pageIndex}@${scaleKey}` -> { url, width, height }
  const inFlightRenders = new Map(); // `${pageIndex}@${scaleKey}` -> Promise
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

  const nPresetGroup = document.getElementById('n-preset-group');
  const nValueSelect = document.getElementById('n-value');
  const orientationSeg = document.getElementById('orientation-seg');
  const layoutDirectionSelect = document.getElementById('layout-direction');
  const zoomScaleSlider = document.getElementById('zoom-slider');
  const zoomScaleInput = document.getElementById('zoom-input');

  const globalPaddingInput = document.getElementById('global-margin-input');
  const globalPaddingSlider = document.getElementById('global-margin-slider');
  const marginInput = document.getElementById('margin-input');
  const dividerSelect = document.getElementById('divider-select');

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
    'レイアウトを最適化しています...',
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

  function getGridConfig(n, ori) {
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

      // Immediately release offscreen canvas GPU/heap backing store
      offCanvas.width = 0;
      offCanvas.height = 0;
      if (typeof page.cleanup === 'function') page.cleanup();

      // Guard against stale document after user switched files mid-render
      if (docSnapshot !== originalPdfDoc) {
        return null;
      }

      const entry = {
        url: URL.createObjectURL(blob),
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
  function syncNValueUI(val) {
    nValue = parseInt(val, 10) || 4;
    nValueSelect.value = String(nValue);
    nPresetGroup.querySelectorAll('[data-n-preset]').forEach((btn) => {
      btn.classList.toggle('active', parseInt(btn.dataset.nPreset, 10) === nValue);
    });
  }

  function syncOrientationUI(ori) {
    orientation = ori === 'Landscape' ? 'Landscape' : 'Portrait';
    orientationSeg.querySelectorAll('[data-orientation]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.orientation === orientation);
    });
  }

  function updateSummaryBadge() {
    if (!originalPdfDoc) {
      sheetSummaryBadge.textContent = 'PDF未読込';
      sheetSummaryBadge.classList.remove('t3-badge-accent');
      return;
    }
    const { cols, rows } = getGridConfig(nValue, orientation);
    const slotsPerSheet = cols * rows;
    const activePages = pageMapping.filter((item) => item.type === 'page').length;
    const totalSheets = Math.max(1, Math.ceil(pageMapping.length / slotsPerSheet));
    const oriLabel = orientation === 'Portrait' ? 'A4縦' : 'A4横';
    sheetSummaryBadge.textContent = `${activePages}ページ → ${totalSheets}枚 (${oriLabel})`;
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

  // Debounced + rAF-scheduled preview layout update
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
      presets['デフォルト'] = {
        nValue: 4,
        orientation: 'Portrait',
        layoutDirection: 'row',
        globalScale: 1.0,
        marginMm: 10,
        globalPaddingMm: 0,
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

    syncNValueUI(preset.nValue || 4);
    syncOrientationUI(preset.orientation || 'Portrait');
    layoutDirection = preset.layoutDirection || 'row';
    globalScale = clamp(parseFloat(preset.globalScale) || 1.0, 0.1, 3.0);
    marginMm = clamp(preset.marginMm !== undefined ? parseInt(preset.marginMm, 10) : 10, 0, 50);
    globalPaddingMm = clamp(preset.globalPaddingMm !== undefined ? parseInt(preset.globalPaddingMm, 10) : 0, 0, 50);
    dividerMode = preset.dividerMode || 'none';

    layoutDirectionSelect.value = layoutDirection;
    marginInput.value = String(marginMm);
    globalPaddingInput.value = String(globalPaddingMm);
    globalPaddingSlider.value = String(globalPaddingMm);
    dividerSelect.value = dividerMode;
    zoomScaleSlider.value = String(globalScale);
    zoomScaleInput.value = globalScale.toFixed(2);

    scheduleScaleUpdate();
    scheduleRender(0);
    notify(`プリセット「${name}」を適用しました`, 'info');
  }

  function savePreset(name) {
    const presets = readPresets();
    presets[name] = {
      nValue,
      orientation,
      layoutDirection,
      globalScale,
      marginMm,
      globalPaddingMm,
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

  // File Handling
  async function handleFile(file) {
    if (!file) return;
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    if (!isPdf) {
      notify('PDFファイルを選択してください。', 'warn');
      return;
    }

    // Cancel any in-flight layout renders
    renderToken++;
    showLoading(0, 'PDFを読み込んでいます...');

    fileInfoName.textContent = `読込中: ${file.name}`;
    fileInfo.classList.remove('hidden');

    try {
      const buffer = await file.arrayBuffer();
      const loadingTask = pdfjsLib.getDocument({ data: buffer });
      const nextDoc = await loadingTask.promise;

      // Clean up previous PDF & cached bitmaps
      clearPageCache();
      if (originalPdfDoc && typeof originalPdfDoc.destroy === 'function') {
        try {
          await originalPdfDoc.destroy();
        } catch (_) {
          // ignore cleanup errors
        }
      }

      currentFile = file;
      originalPdfDoc = nextDoc;
      pageMapping = [];
      deletedPages = [];

      for (let i = 0; i < originalPdfDoc.numPages; i++) {
        pageMapping.push({ type: 'page', pageIndex: i, originalOrder: i });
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

    const { cols, rows } = getGridConfig(nValue, orientation);
    const slotsPerSheet = cols * rows;

    const sheetVisualWidth = 640;
    const aspect = orientation === 'Portrait' ? Math.SQRT2 : 1 / Math.SQRT2;
    const sheetVisualHeight = sheetVisualWidth * aspect;
    const physicalW = orientation === 'Portrait' ? 210 : 297;
    const pxPerMm = sheetVisualWidth / physicalW;

    const totalSheets = Math.max(1, Math.ceil(pageMapping.length / slotsPerSheet));
    const frag = document.createDocumentFragment();

    for (let s = 0; s < totalSheets; s++) {
      const wrapperEl = document.createElement('div');
      wrapperEl.className = 'sheet-wrapper';

      const metaEl = document.createElement('div');
      metaEl.className = 'sheet-meta';
      const sideLabel = marginMm > 0
        ? (orientation === 'Portrait'
          ? (s % 2 === 0 ? '表面 · 左とじ代' : '裏面 · 右とじ代')
          : (s % 2 === 0 ? '表面 · 上とじ代' : '裏面 · 下とじ代'))
        : (orientation === 'Portrait' ? 'A4縦' : 'A4横');
      metaEl.innerHTML = `<span>シート ${s + 1} / ${totalSheets}</span><span>${sideLabel}</span>`;
      wrapperEl.appendChild(metaEl);

      const sheetEl = document.createElement('div');
      sheetEl.className = 'sheet';
      sheetEl.style.width = `${sheetVisualWidth}px`;
      sheetEl.style.height = `${sheetVisualHeight}px`;
      sheetEl.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
      sheetEl.style.gridTemplateRows = `repeat(${rows}, 1fr)`;
      sheetEl.style.gridAutoFlow = layoutDirection;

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

      for (let i = 0; i < slotsPerSheet; i++) {
        const mapIndex = s * slotsPerSheet + i;
        const slotItem = pageMapping[mapIndex];

        const slotEl = document.createElement('div');
        slotEl.className = 'slot';

        // Divider preview matching pdf-lib output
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
            const cached = pageBitmapCache.get(getCacheKey(slotItem.pageIndex));
            const img = document.createElement('img');
            img.className = 'page-preview-img';
            img.alt = `ページ ${slotItem.pageIndex + 1}`;
            img.style.transform = `scale(${globalScale})`;
            if (cached && cached.url) {
              img.src = cached.url;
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

      wrapperEl.appendChild(sheetEl);
      frag.appendChild(wrapperEl);
    }

    if (myToken !== renderToken) return;
    previewContainer.replaceChildren(frag);
    updateDeletedPagesTray();
    updateSummaryBadge();
  }

  // Vector-preserving PDF Export via pdf-lib
  async function createFinalPdfBlob() {
    if (!currentFile) return null;

    const { PDFDocument, rgb } = window.PDFLib;
    const finalDoc = await PDFDocument.create();

    const freshBuffer = await currentFile.arrayBuffer();
    const srcDoc = await PDFDocument.load(freshBuffer);

    const A4_W = 595.28;
    const A4_H = 841.89;
    const PAGE_WIDTH = orientation === 'Portrait' ? Math.min(A4_W, A4_H) : Math.max(A4_W, A4_H);
    const PAGE_HEIGHT = orientation === 'Portrait' ? Math.max(A4_W, A4_H) : Math.min(A4_W, A4_H);

    const { cols, rows } = getGridConfig(nValue, orientation);

    const marginPt = marginMm * 2.83465;
    const globalPadPt = globalPaddingMm * 2.83465;
    let printableW = PAGE_WIDTH - globalPadPt * 2;
    let printableH = PAGE_HEIGHT - globalPadPt * 2;

    if (marginMm > 0) {
      if (orientation === 'Portrait') printableW -= marginPt;
      else printableH -= marginPt;
    }

    if (printableW <= 10 || printableH <= 10) {
      throw new Error('余白が大きすぎるため出力領域を確保できません。余白を減らしてください。');
    }

    const cellW = printableW / cols;
    const cellH = printableH / rows;

    const pageIndicesNeeded = new Set();
    pageMapping.forEach((item) => {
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
    const maxProgress = pageMapping.length;
    showLoading(maxProgress, '高画質PDFを生成中...');

    for (let i = 0; i < pageMapping.length; i++) {
      const item = pageMapping[i];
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

        const x = gridOriginX + col * cellW;
        const y = gridOriginY + printableH - (row + 1) * cellH;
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
            const lx = gridOriginX + c * cellW;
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
            const ly = gridOriginY + r * cellH;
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
    btnExport.disabled = busy || !originalPdfDoc;
    btnPrint.disabled = busy || !originalPdfDoc;
  }

  async function generateNIn1Pdf() {
    if (!currentFile || isExporting) return;
    setExportBusy(true);
    showLoading(0, 'PDFを書き出し中...');

    try {
      const blob = await createFinalPdfBlob();
      if (!blob) throw new Error('出力するページがありません。');

      const url = URL.createObjectURL(blob);
      const now = new Date();
      const yymmdd = `${String(now.getFullYear()).slice(-2)}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
      const baseName = currentFile.name.replace(/\.pdf$/i, '');

      const a = document.createElement('a');
      a.href = url;
      a.download = `[${nValue}-in-1]${baseName}_${yymmdd}.pdf`;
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
    if (!currentFile || isExporting) return;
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

  // Initialization
  function init() {
    // Full-window drag & drop via KonLabT3
    if (window.KonLabT3 && typeof window.KonLabT3.initWindowDropOverlay === 'function') {
      window.KonLabT3.initWindowDropOverlay((files) => {
        if (files && files.length > 0) handleFile(files[0]);
      });
    }

    // Sidebar dropzone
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
      syncNValueUI(btn.dataset.nPreset);
      scheduleRender(0);
    });

    // N-in-1 select
    nValueSelect.addEventListener('change', (e) => {
      syncNValueUI(e.target.value);
      scheduleRender(0);
    });

    // Orientation segmented control
    orientationSeg.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-orientation]');
      if (!btn) return;
      syncOrientationUI(btn.dataset.orientation);
      scheduleRender(0);
    });

    layoutDirectionSelect.addEventListener('change', (e) => {
      layoutDirection = e.target.value;
      scheduleRender(0);
    });

    dividerSelect.addEventListener('change', (e) => {
      dividerMode = e.target.value;
      scheduleRender(0);
    });

    // Binding margin (stepper + direct input)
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

    // Global padding slider + stepper
    globalPaddingSlider.addEventListener('input', () => {
      globalPaddingMm = clamp(parseInt(globalPaddingSlider.value, 10) || 0, 0, 50);
      globalPaddingInput.value = String(globalPaddingMm);
      scheduleRender(32);
    });
    globalPaddingInput.addEventListener('input', () => {
      const parsed = parseInt(globalPaddingInput.value, 10);
      globalPaddingMm = Number.isFinite(parsed) ? clamp(parsed, 0, 50) : 0;
      globalPaddingSlider.value = String(globalPaddingMm);
      scheduleRender(40);
    });
    globalPaddingInput.addEventListener('change', () => {
      const parsed = parseInt(globalPaddingInput.value, 10);
      globalPaddingMm = Number.isFinite(parsed) ? clamp(parsed, 0, 50) : 0;
      globalPaddingInput.value = String(globalPaddingMm);
      globalPaddingSlider.value = String(globalPaddingMm);
      scheduleRender(0);
    });

    // Slot zoom slider + stepper (rAF CSS transform only, zero DOM rebuild)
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

    btnExport.addEventListener('click', generateNIn1Pdf);
    btnPrint.addEventListener('click', generatePrintPdf);

    // Release blob URLs on unload
    window.addEventListener('pagehide', clearPageCache);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
