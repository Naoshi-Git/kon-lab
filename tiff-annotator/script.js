/**
 * TIFF Annotator — Kon-Lab
 * - 60fps HiDPI Canvas renderer with offscreen bitmap caching & rAF dirty-flag scheduler
 * - First-class multi-image workflow with per-image annotations, view transform, and undo/redo history
 * - High-quality JPEG (single & batch), stats log (.txt), and UTF-8 BOM CSV export
 */
(function () {
  'use strict';

  // =========================================================================
  // Constants & Storage Keys
  // =========================================================================
  const STORAGE_PALETTE = 'tiff_annotator_palette_v2';
  const STORAGE_OPTS = 'tiff_annotator_options_v2';
  const MAX_HISTORY = 100;
  const MIN_ZOOM = 0.08;
  const MAX_ZOOM = 24;
  const RIGHT_DRAG_THRESHOLD = 4;

  const DEFAULT_PALETTE = [
    { color: '#ff00ff', tag: 'Magenta', isDefault: true },
    { color: '#00ffff', tag: 'Cyan', isDefault: true },
    { color: '#00ff00', tag: 'Lime', isDefault: true },
    { color: '#ccff00', tag: 'Neon Yellow', isDefault: true },
    { color: '#ff6600', tag: 'Orange', isDefault: true }
  ];

  // =========================================================================
  // DOM References
  // =========================================================================
  const dom = {
    mainView: document.getElementById('main-view'),
    canvas: document.getElementById('main-canvas'),
    emptyState: document.getElementById('empty-state'),
    emptyUploadBtn: document.getElementById('empty-upload-btn'),
    dropZone: document.getElementById('drop-zone'),
    fileInput: document.getElementById('file-input'),
    addFilesBtn: document.getElementById('add-files-btn'),
    clearAllFilesBtn: document.getElementById('clear-all-files-btn'),
    fileListContainer: document.getElementById('file-list-container'),
    imageCount: document.getElementById('image-count'),

    activeFileBadge: document.getElementById('active-file-badge'),
    activeFileName: document.getElementById('active-file-name'),
    activeFileDim: document.getElementById('active-file-dim'),

    undoBtn: document.getElementById('undo-btn'),
    redoBtn: document.getElementById('redo-btn'),
    topbarCsvBtn: document.getElementById('topbar-csv-btn'),
    topbarExportBtn: document.getElementById('topbar-export-btn'),

    totalCountBadge: document.getElementById('total-count-badge'),
    statsScopeSeg: document.getElementById('stats-scope-seg'),
    statsContainer: document.getElementById('stats-container'),
    newColorPicker: document.getElementById('new-color-picker'),
    newColorHex: document.getElementById('new-color-hex'),
    confirmAddColorBtn: document.getElementById('confirm-add-color-btn'),

    toolModeSeg: document.getElementById('tool-mode-seg'),
    modeAnnotateBtn: document.getElementById('mode-annotate-btn'),
    modeDeleteBtn: document.getElementById('mode-delete-btn'),
    radiusSlider: document.getElementById('radius-slider'),
    radiusVal: document.getElementById('radius-val'),
    thicknessSlider: document.getElementById('thickness-slider'),
    thicknessVal: document.getElementById('thickness-val'),
    textsizeSlider: document.getElementById('textsize-slider'),
    textsizeVal: document.getElementById('textsize-val'),
    optShowLabels: document.getElementById('opt-show-labels'),

    multiStatsTableContainer: document.getElementById('multi-stats-table-container'),
    statsTable: document.getElementById('stats-table'),

    optSummary: document.getElementById('opt-summary'),
    optLog: document.getElementById('opt-log'),
    exportBtn: document.getElementById('export-btn'),
    exportAllBtn: document.getElementById('export-all-btn'),
    exportCsvBtn: document.getElementById('export-csv-btn'),

    statusPill: document.getElementById('canvas-status-pill'),
    statusColorDot: document.getElementById('status-color-dot'),
    statusColorName: document.getElementById('status-color-name'),
    statusPointCount: document.getElementById('status-point-count'),
    statusCoords: document.getElementById('status-coords'),

    zoomOutBtn: document.getElementById('zoom-out-btn'),
    zoomInBtn: document.getElementById('zoom-in-btn'),
    zoomFitBtn: document.getElementById('zoom-fit-btn'),
    zoomVal: document.getElementById('zoom-val')
  };

  const ctx = dom.canvas.getContext('2d', { alpha: true });

  // =========================================================================
  // Application State (Single Source of Truth)
  // =========================================================================
  const state = {
    files: [],          // Array<FileRecord>
    activeFileId: null,
    nextFileSeq: 1,
    nextAnnSeq: 1,

    palette: DEFAULT_PALETTE.map((p) => ({ ...p })),
    currentColor: DEFAULT_PALETTE[0].color,
    toolMode: 'annotate', // 'annotate' | 'delete'
    statsScope: 'active', // 'active' | 'all'

    radius: 10,
    thickness: 2,
    textSize: 16,
    showLabels: true,
    exportWithLog: false,
    exportWithSummary: false
  };

  // Viewport & rAF Render Scheduler State
  const viewport = {
    width: 0,
    height: 0,
    dpr: window.devicePixelRatio || 1,
    dirty: false,
    rafId: null
  };

  // Pointer & Keyboard Interaction State
  const interaction = {
    spacePressed: false,
    isPanning: false,
    panStartClientX: 0,
    panStartClientY: 0,
    panOriginX: 0,
    panOriginY: 0,

    // Right-button hybrid: click to delete, drag to pan
    rightDown: false,
    rightMoved: false,
    rightStartX: 0,
    rightStartY: 0,

    // Marker dragging
    isDraggingMarker: false,
    draggedMarker: null,
    dragSnapshot: null,
    dragDirty: false,

    // Hover feedback
    hoveredMarkerId: null,
    cursorImagePos: null
  };

  // =========================================================================
  // Helpers
  // =========================================================================
  function notify(msg, type = 'info') {
    if (window.KonLabT3 && typeof window.KonLabT3.showToast === 'function') {
      window.KonLabT3.showToast(msg, type);
    }
  }

  function getActiveFile() {
    if (!state.activeFileId) return null;
    return state.files.find((f) => f.id === state.activeFileId) || null;
  }

  function cloneAnnotations(list) {
    return list.map((a) => ({ id: a.id, x: a.x, y: a.y, color: a.color }));
  }

  function getPaletteItem(color) {
    const lower = (color || '').toLowerCase();
    return state.palette.find((p) => p.color.toLowerCase() === lower) || null;
  }

  function clamp(val, min, max) {
    return Math.min(max, Math.max(min, val));
  }

  function dist(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  function escapeCsvCell(val) {
    const str = String(val == null ? '' : val);
    return `"${str.replace(/"/g, '""')}"`;
  }

  function disposeFileRecord(file) {
    if (!file || !file.bitmap) return;
    if (typeof ImageBitmap !== 'undefined' && file.bitmap instanceof ImageBitmap) {
      try { file.bitmap.close(); } catch (_) {}
    } else if (file.bitmap instanceof HTMLCanvasElement) {
      file.bitmap.width = 0;
      file.bitmap.height = 0;
    }
    file.bitmap = null;
  }

  // =========================================================================
  // Settings Persistence
  // =========================================================================
  function loadSettings() {
    try {
      const savedPalette = localStorage.getItem(STORAGE_PALETTE);
      if (savedPalette) {
        const parsed = JSON.parse(savedPalette);
        if (Array.isArray(parsed) && parsed.length > 0) {
          state.palette = parsed.map((p) => ({
            color: String(p.color || '#ff00ff').toLowerCase(),
            tag: String(p.tag || 'Tag'),
            isDefault: !!p.isDefault
          }));
          state.currentColor = state.palette[0].color;
        }
      }
      const savedOpts = localStorage.getItem(STORAGE_OPTS);
      if (savedOpts) {
        const opts = JSON.parse(savedOpts);
        state.exportWithLog = !!opts.log;
        state.exportWithSummary = !!opts.summary;
        state.showLabels = opts.showLabels !== undefined ? !!opts.showLabels : true;
        if (Number.isFinite(opts.radius)) state.radius = clamp(opts.radius, 2, 100);
        if (Number.isFinite(opts.thickness)) state.thickness = clamp(opts.thickness, 1, 20);
        if (Number.isFinite(opts.textSize)) state.textSize = clamp(opts.textSize, 10, 60);
      }
    } catch (_) {
      // ignore corrupted storage
    }

    dom.optLog.checked = state.exportWithLog;
    dom.optSummary.checked = state.exportWithSummary;
    dom.optShowLabels.checked = state.showLabels;

    dom.radiusSlider.value = String(state.radius);
    dom.radiusVal.textContent = String(state.radius);
    dom.thicknessSlider.value = String(state.thickness);
    dom.thicknessVal.textContent = String(state.thickness);
    dom.textsizeSlider.value = String(state.textSize);
    dom.textsizeVal.textContent = String(state.textSize);
  }

  function saveSettings() {
    try {
      localStorage.setItem(STORAGE_PALETTE, JSON.stringify(state.palette));
      localStorage.setItem(
        STORAGE_OPTS,
        JSON.stringify({
          log: state.exportWithLog,
          summary: state.exportWithSummary,
          showLabels: state.showLabels,
          radius: state.radius,
          thickness: state.thickness,
          textSize: state.textSize
        })
      );
    } catch (_) {
      // ignore storage quota errors
    }
  }

  // =========================================================================
  // Undo / Redo Stack (Per Image)
  // =========================================================================
  function pushHistory(file, snapshotBefore) {
    if (!file) return;
    const snap = snapshotBefore ? cloneAnnotations(snapshotBefore) : cloneAnnotations(file.annotations);
    file.history.undo.push(snap);
    if (file.history.undo.length > MAX_HISTORY) {
      file.history.undo.shift();
    }
    file.history.redo.length = 0;
    updateHistoryButtons();
  }

  function undo() {
    const file = getActiveFile();
    if (!file || file.history.undo.length === 0) return;
    file.history.redo.push(cloneAnnotations(file.annotations));
    file.annotations = file.history.undo.pop();
    if (file.selectedId != null && !file.annotations.some((a) => a.id === file.selectedId)) {
      file.selectedId = null;
    }
    updateHistoryButtons();
    updateStatsUI();
    updateFileListUI();
    scheduleRender();
  }

  function redo() {
    const file = getActiveFile();
    if (!file || file.history.redo.length === 0) return;
    file.history.undo.push(cloneAnnotations(file.annotations));
    file.annotations = file.history.redo.pop();
    if (file.selectedId != null && !file.annotations.some((a) => a.id === file.selectedId)) {
      file.selectedId = null;
    }
    updateHistoryButtons();
    updateStatsUI();
    updateFileListUI();
    scheduleRender();
  }

  function updateHistoryButtons() {
    const file = getActiveFile();
    dom.undoBtn.disabled = !file || file.history.undo.length === 0;
    dom.redoBtn.disabled = !file || file.history.redo.length === 0;
  }

  // =========================================================================
  // Image Decoding & Caching (Offscreen Canvas / ImageBitmap)
  // =========================================================================
  function createThumbnailDataUrl(source, srcW, srcH) {
    const maxDim = 72;
    const ratio = Math.min(maxDim / srcW, maxDim / srcH, 1);
    const w = Math.max(1, Math.round(srcW * ratio));
    const h = Math.max(1, Math.round(srcH * ratio));
    const tCanvas = document.createElement('canvas');
    tCanvas.width = w;
    tCanvas.height = h;
    const tCtx = tCanvas.getContext('2d');
    tCtx.drawImage(source, 0, 0, w, h);
    const dataUrl = tCanvas.toDataURL('image/jpeg', 0.72);
    tCanvas.width = 0;
    tCanvas.height = 0;
    return dataUrl;
  }

  function decodeTiffToCanvas(buffer) {
    if (typeof UTIF === 'undefined') {
      throw new Error('UTIF ライブラリが読み込まれていません。');
    }
    const ifds = UTIF.decode(buffer);
    if (!ifds || ifds.length === 0) {
      throw new Error('TIFF 画像データが見つかりません。');
    }
    UTIF.decodeImage(buffer, ifds[0]);
    const tiff = ifds[0];
    const rgba = UTIF.toRGBA8(tiff);
    const offscreen = document.createElement('canvas');
    offscreen.width = tiff.width;
    offscreen.height = tiff.height;
    const offCtx = offscreen.getContext('2d');
    const imgData = offCtx.createImageData(tiff.width, tiff.height);
    imgData.data.set(rgba);
    offCtx.putImageData(imgData, 0, 0);
    return { bitmap: offscreen, width: tiff.width, height: tiff.height };
  }

  async function decodeStandardImage(file) {
    if (typeof createImageBitmap === 'function') {
      try {
        const bitmap = await createImageBitmap(file);
        return { bitmap, width: bitmap.width, height: bitmap.height };
      } catch (_) {
        // fallback below
      }
    }
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const offscreen = document.createElement('canvas');
        offscreen.width = img.naturalWidth || img.width;
        offscreen.height = img.naturalHeight || img.height;
        offscreen.getContext('2d').drawImage(img, 0, 0);
        URL.revokeObjectURL(url);
        resolve({ bitmap: offscreen, width: offscreen.width, height: offscreen.height });
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error(`画像を読み込めませんでした: ${file.name}`));
      };
      img.src = url;
    });
  }

  async function loadSingleFile(file) {
    const isTiff = /\.tiff?$/i.test(file.name) || file.type === 'image/tiff';
    const isSupported = isTiff || /^image\/(jpeg|png|webp|bmp|gif)$/i.test(file.type) || /\.(jpe?g|png|webp|bmp)$/i.test(file.name);
    if (!isSupported) {
      throw new Error(`未対応のファイル形式です: ${file.name}`);
    }

    let decoded;
    if (isTiff) {
      const buffer = await file.arrayBuffer();
      decoded = decodeTiffToCanvas(buffer);
    } else {
      decoded = await decodeStandardImage(file);
    }

    const baseName = file.name.replace(/\.[^/.]+$/, '');
    const thumbUrl = createThumbnailDataUrl(decoded.bitmap, decoded.width, decoded.height);

    return {
      id: `file_${state.nextFileSeq++}`,
      name: baseName,
      originalName: file.name,
      width: decoded.width,
      height: decoded.height,
      bitmap: decoded.bitmap,
      thumbUrl,
      annotations: [],
      view: { scale: 1, panX: 0, panY: 0, initialized: false },
      history: { undo: [], redo: [] },
      selectedId: null
    };
  }

  async function handleFiles(fileList) {
    const filesArr = Array.from(fileList || []);
    if (filesArr.length === 0) return;

    let addedCount = 0;
    let skippedDup = 0;
    let firstAddedId = null;

    for (const file of filesArr) {
      if (state.files.some((f) => f.originalName === file.name)) {
        skippedDup++;
        continue;
      }
      try {
        const record = await loadSingleFile(file);
        state.files.push(record);
        if (!firstAddedId) firstAddedId = record.id;
        addedCount++;
      } catch (err) {
        console.error(err);
        notify(err.message || `読み込み失敗: ${file.name}`, 'error');
      }
    }

    if (addedCount > 0) {
      if (!state.activeFileId || filesArr.length === 1) {
        switchActiveFile(firstAddedId);
      } else {
        updateAllUI();
      }
      notify(
        addedCount === 1
          ? `「${state.files.find((f) => f.id === firstAddedId).originalName}」を読み込みました`
          : `${addedCount} 件の画像を読み込みました`,
        'success'
      );
    }
    if (skippedDup > 0) {
      notify(`同名の画像 ${skippedDup} 件はすでに読み込み済みのためスキップしました`, 'warn');
    }

    dom.fileInput.value = '';
  }

  function switchActiveFile(fileId) {
    const target = state.files.find((f) => f.id === fileId);
    if (!target) return;
    state.activeFileId = target.id;
    interaction.hoveredMarkerId = null;
    interaction.cursorImagePos = null;

    if (!target.view.initialized) {
      fitView(target);
    }

    updateAllUI();
    scheduleRender();
  }

  function removeFile(fileId) {
    const idx = state.files.findIndex((f) => f.id === fileId);
    if (idx === -1) return;
    const [removed] = state.files.splice(idx, 1);
    disposeFileRecord(removed);

    if (state.files.length === 0) {
      state.activeFileId = null;
    } else if (state.activeFileId === fileId) {
      const nextIdx = Math.min(idx, state.files.length - 1);
      state.activeFileId = state.files[nextIdx].id;
      const active = getActiveFile();
      if (active && !active.view.initialized) fitView(active);
    }

    interaction.hoveredMarkerId = null;
    updateAllUI();
    scheduleRender();
  }

  function clearAllFiles() {
    if (state.files.length === 0) return;
    state.files.forEach(disposeFileRecord);
    state.files = [];
    state.activeFileId = null;
    interaction.hoveredMarkerId = null;
    interaction.cursorImagePos = null;
    updateAllUI();
    scheduleRender();
    notify('すべての画像をクリアしました');
  }

  // =========================================================================
  // Viewport Transform & Coordinate Conversion
  // =========================================================================
  function fitView(file = getActiveFile()) {
    if (!file || viewport.width === 0 || viewport.height === 0) return;
    const pad = 40;
    const availW = Math.max(40, viewport.width - pad * 2);
    const availH = Math.max(40, viewport.height - pad * 2);
    const fitScale = clamp(Math.min(availW / file.width, availH / file.height), MIN_ZOOM, 1);
    file.view.scale = fitScale;
    file.view.panX = (viewport.width - file.width * fitScale) / 2;
    file.view.panY = (viewport.height - file.height * fitScale) / 2;
    file.view.initialized = true;
    updateZoomUI();
    scheduleRender();
  }

  function zoomAroundPoint(factor, screenX, screenY) {
    const file = getActiveFile();
    if (!file) return;
    const oldScale = file.view.scale;
    const newScale = clamp(oldScale * factor, MIN_ZOOM, MAX_ZOOM);
    if (newScale === oldScale) return;

    const ratio = newScale / oldScale;
    file.view.panX = screenX - (screenX - file.view.panX) * ratio;
    file.view.panY = screenY - (screenY - file.view.panY) * ratio;
    file.view.scale = newScale;
    updateZoomUI();
    scheduleRender();
  }

  function screenToImage(clientX, clientY) {
    const file = getActiveFile();
    if (!file) return null;
    const rect = dom.canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    return {
      x: (sx - file.view.panX) / file.view.scale,
      y: (sy - file.view.panY) / file.view.scale,
      sx,
      sy
    };
  }

  function findHitMarker(file, imgPos) {
    if (!file || !imgPos || file.annotations.length === 0) return null;
    const hitDist = Math.max(state.radius + Math.max(5, state.thickness), 10 / file.view.scale);
    let nearest = null;
    let best = Infinity;
    for (let i = file.annotations.length - 1; i >= 0; i--) {
      const a = file.annotations[i];
      const d = dist(imgPos, a);
      if (d < hitDist && d < best) {
        best = d;
        nearest = a;
      }
    }
    return nearest;
  }

  // =========================================================================
  // 60fps HiDPI Canvas Renderer
  // =========================================================================
  function resizeCanvas() {
    const rect = dom.mainView.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.floor(rect.width));
    const h = Math.max(1, Math.floor(rect.height));

    if (w !== viewport.width || h !== viewport.height || dpr !== viewport.dpr) {
      viewport.width = w;
      viewport.height = h;
      viewport.dpr = dpr;
      dom.canvas.width = Math.round(w * dpr);
      dom.canvas.height = Math.round(h * dpr);

      const file = getActiveFile();
      if (file && !file.view.initialized) {
        fitView(file);
      }
      scheduleRender();
    }
  }

  function scheduleRender() {
    viewport.dirty = true;
    if (viewport.rafId === null) {
      viewport.rafId = requestAnimationFrame(renderFrame);
    }
  }

  function renderFrame() {
    viewport.rafId = null;
    if (!viewport.dirty) return;
    viewport.dirty = false;

    const dpr = viewport.dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, dom.canvas.width, dom.canvas.height);

    const file = getActiveFile();
    if (!file || !file.bitmap) return;

    const { scale, panX, panY } = file.view;
    const drawW = file.width * scale;
    const drawH = file.height * scale;
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Subtle elevation frame behind image
    ctx.save();
    ctx.shadowColor = isDark ? 'rgba(0, 0, 0, 0.55)' : 'rgba(15, 23, 42, 0.14)';
    ctx.shadowBlur = 22;
    ctx.shadowOffsetY = 6;
    ctx.fillStyle = isDark ? '#18181c' : '#ffffff';
    ctx.fillRect(panX, panY, drawW, drawH);
    ctx.restore();

    // Cached bitmap draw
    ctx.imageSmoothingEnabled = scale < 4;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(file.bitmap, panX, panY, drawW, drawH);

    // Crisp hairline border around image
    ctx.strokeStyle = isDark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(24, 24, 27, 0.14)';
    ctx.lineWidth = 1;
    ctx.strokeRect(panX + 0.5, panY + 0.5, drawW - 1, drawH - 1);

    // Draw annotations in image coordinate space
    ctx.save();
    ctx.translate(panX, panY);
    ctx.scale(scale, scale);
    drawAnnotations(ctx, file.annotations, {
      selectedId: file.selectedId,
      hoveredId: interaction.hoveredMarkerId,
      deleteHighlight: state.toolMode === 'delete',
      invScale: 1 / scale
    });
    ctx.restore();

    ctx.restore();
  }

  function drawAnnotations(targetCtx, list, opts = {}) {
    if (!list || list.length === 0) return;

    const counters = Object.create(null);
    const lastIndices = Object.create(null);
    for (let i = 0; i < list.length; i++) {
      const c = list[i].color;
      counters[c] = (counters[c] || 0) + 1;
      lastIndices[c] = i;
    }

    const r = state.radius;
    const lw = state.thickness;
    const ts = state.textSize;
    const invScale = opts.invScale || 1;

    for (let i = 0; i < list.length; i++) {
      const ann = list[i];
      const isSelected = opts.selectedId != null && ann.id === opts.selectedId;
      const isHovered = opts.hoveredId != null && ann.id === opts.hoveredId;

      if (isHovered || isSelected) {
        targetCtx.beginPath();
        targetCtx.arc(ann.x, ann.y, r + lw * 0.5 + 3 * invScale, 0, Math.PI * 2);
        targetCtx.lineWidth = Math.max(1.5 * invScale, lw * 0.55);
        targetCtx.strokeStyle = isHovered && opts.deleteHighlight
          ? 'rgba(239, 68, 68, 0.92)'
          : isSelected
            ? 'rgba(59, 130, 246, 0.95)'
            : 'rgba(255, 255, 255, 0.85)';
        targetCtx.stroke();
      }

      targetCtx.beginPath();
      targetCtx.arc(ann.x, ann.y, r, 0, Math.PI * 2);
      targetCtx.lineWidth = lw;
      targetCtx.strokeStyle = ann.color;
      targetCtx.globalAlpha = 1.0;
      targetCtx.stroke();

      if (state.showLabels && i === lastIndices[ann.color]) {
        const num = String(counters[ann.color]);
        targetCtx.font = `700 ${ts}px Inter, Arial, sans-serif`;
        targetCtx.textAlign = 'left';
        targetCtx.textBaseline = 'middle';
        targetCtx.globalAlpha = 0.88;
        targetCtx.lineWidth = Math.max(2, ts * 0.16);
        targetCtx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
        targetCtx.strokeText(num, ann.x + r + 5, ann.y);
        targetCtx.fillStyle = ann.color;
        targetCtx.fillText(num, ann.x + r + 5, ann.y);
        targetCtx.globalAlpha = 1.0;
      }
    }
  }

  // =========================================================================
  // UI Rendering (File List, Color Palette, Stats Table, Status Bar)
  // =========================================================================
  function updateAllUI() {
    updateWorkspaceVisibility();
    updateFileListUI();
    updateStatsUI();
    updateHistoryButtons();
    updateZoomUI();
    updateStatusPill();
    updateCursor();
  }

  function updateWorkspaceVisibility() {
    const file = getActiveFile();
    const hasFiles = state.files.length > 0;
    const isMulti = state.files.length > 1;

    dom.emptyState.classList.toggle('hidden', hasFiles);
    dom.statusPill.classList.toggle('hidden', !file);
    dom.activeFileBadge.classList.toggle('hidden', !file);
    dom.clearAllFilesBtn.classList.toggle('hidden', !hasFiles);
    dom.statsScopeSeg.classList.toggle('hidden', !isMulti);
    dom.exportAllBtn.classList.toggle('hidden', !isMulti);

    dom.exportBtn.disabled = !file;
    dom.topbarExportBtn.disabled = !file;
    dom.exportAllBtn.disabled = !isMulti;
    dom.exportCsvBtn.disabled = !hasFiles;
    dom.topbarCsvBtn.disabled = !hasFiles;

    if (file) {
      dom.activeFileName.textContent = file.originalName;
      dom.activeFileDim.textContent = `${file.width}×${file.height}`;
    }
  }

  function updateZoomUI() {
    const file = getActiveFile();
    const pct = file ? Math.round(file.view.scale * 100) : 100;
    dom.zoomVal.textContent = `${pct}%`;
  }

  function updateStatusPill() {
    const file = getActiveFile();
    if (!file) return;
    const activePal = getPaletteItem(state.currentColor);
    dom.statusColorDot.style.backgroundColor = state.currentColor;
    dom.statusColorName.textContent = state.toolMode === 'delete'
      ? '削除モード'
      : (activePal ? activePal.tag : state.currentColor);
    dom.statusPointCount.textContent = `${file.annotations.length} 点`;
    if (interaction.cursorImagePos) {
      const ix = Math.round(interaction.cursorImagePos.x);
      const iy = Math.round(interaction.cursorImagePos.y);
      dom.statusCoords.textContent = `x: ${ix}, y: ${iy}`;
    } else {
      dom.statusCoords.textContent = 'x: —, y: —';
    }
  }

  function updateCursor() {
    const cls = dom.canvas.classList;
    cls.remove('cursor-grab', 'cursor-grabbing', 'cursor-move', 'cursor-delete');

    if (interaction.isPanning) {
      cls.add('cursor-grabbing');
    } else if (interaction.spacePressed) {
      cls.add('cursor-grab');
    } else if (interaction.isDraggingMarker) {
      cls.add('cursor-move');
    } else if (state.toolMode === 'delete') {
      cls.add('cursor-delete');
    } else if (interaction.hoveredMarkerId != null) {
      cls.add('cursor-move');
    }
  }

  function updateFileListUI() {
    dom.imageCount.textContent = String(state.files.length);
    const frag = document.createDocumentFragment();

    state.files.forEach((f) => {
      const item = document.createElement('div');
      item.className = `ta-file-item${f.id === state.activeFileId ? ' active' : ''}`;
      item.dataset.fileId = f.id;

      const img = document.createElement('img');
      img.className = 'ta-file-thumb';
      img.src = f.thumbUrl;
      img.alt = '';

      const meta = document.createElement('div');
      meta.className = 'ta-file-meta';

      const nameEl = document.createElement('span');
      nameEl.className = 'ta-file-name';
      nameEl.textContent = f.originalName;
      nameEl.title = f.originalName;

      const subEl = document.createElement('span');
      subEl.className = 'ta-file-sub';
      subEl.textContent = `${f.width} × ${f.height}`;

      meta.appendChild(nameEl);
      meta.appendChild(subEl);

      const countBadge = document.createElement('span');
      countBadge.className = 'ta-file-count';
      countBadge.textContent = String(f.annotations.length);
      countBadge.title = `マーカー数: ${f.annotations.length}`;

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'ta-file-remove';
      removeBtn.title = 'リストから削除';
      removeBtn.setAttribute('aria-label', `${f.originalName} を削除`);
      removeBtn.innerHTML = '&times;';
      removeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        removeFile(f.id);
      });

      item.appendChild(img);
      item.appendChild(meta);
      item.appendChild(countBadge);
      item.appendChild(removeBtn);

      item.addEventListener('click', () => {
        if (f.id !== state.activeFileId) {
          switchActiveFile(f.id);
        }
      });

      frag.appendChild(item);
    });

    dom.fileListContainer.innerHTML = '';
    dom.fileListContainer.appendChild(frag);
  }

  function updateStatsUI() {
    const activeFile = getActiveFile();
    const useAllScope = state.files.length > 1 && state.statsScope === 'all';

    let total = 0;
    const colorCounts = Object.create(null);

    if (useAllScope) {
      state.files.forEach((f) => {
        total += f.annotations.length;
        f.annotations.forEach((a) => {
          colorCounts[a.color] = (colorCounts[a.color] || 0) + 1;
        });
      });
    } else if (activeFile) {
      total = activeFile.annotations.length;
      activeFile.annotations.forEach((a) => {
        colorCounts[a.color] = (colorCounts[a.color] || 0) + 1;
      });
    }

    dom.totalCountBadge.textContent = `合計 ${total}`;

    const frag = document.createDocumentFragment();
    state.palette.forEach((p, idx) => {
      const count = colorCounts[p.color] || 0;
      const percent = total > 0 ? Math.round((count / total) * 100) : 0;

      const row = document.createElement('div');
      row.className = `ta-color-row${p.color === state.currentColor ? ' active' : ''}`;
      row.dataset.color = p.color;

      if (idx < 9) {
        const kbd = document.createElement('kbd');
        kbd.className = 't3-kbd';
        kbd.textContent = String(idx + 1);
        kbd.title = `キー ${idx + 1} で選択`;
        row.appendChild(kbd);
      }

      const swatch = document.createElement('span');
      swatch.className = 'ta-color-swatch';
      swatch.style.backgroundColor = p.color;
      row.appendChild(swatch);

      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'ta-tag-input';
      input.value = p.tag;
      input.placeholder = 'クラス名';
      input.setAttribute('aria-label', 'クラス名');
      input.addEventListener('click', (e) => e.stopPropagation());
      input.addEventListener('input', (e) => {
        p.tag = e.target.value;
        saveSettings();
        updateStatusPill();
        if (state.files.length > 1) renderStatsBreakdownTable();
      });
      row.appendChild(input);

      const vals = document.createElement('div');
      vals.className = 'ta-stat-values';

      const countSpan = document.createElement('span');
      countSpan.className = 'ta-stat-count';
      countSpan.textContent = String(count);

      const pctSpan = document.createElement('span');
      pctSpan.className = 'ta-stat-percent';
      pctSpan.textContent = `${percent}%`;

      vals.appendChild(countSpan);
      vals.appendChild(pctSpan);

      if (!p.isDefault && state.palette.length > 1) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'ta-delete-color-btn';
        delBtn.title = 'このカラークラスを削除';
        delBtn.innerHTML = '&times;';
        delBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          deletePaletteColor(p.color);
        });
        vals.appendChild(delBtn);
      }

      row.appendChild(vals);

      row.addEventListener('click', () => {
        selectColor(p.color);
      });

      frag.appendChild(row);
    });

    dom.statsContainer.innerHTML = '';
    dom.statsContainer.appendChild(frag);

    if (state.files.length > 1) {
      dom.multiStatsTableContainer.classList.remove('hidden');
      renderStatsBreakdownTable();
    } else {
      dom.multiStatsTableContainer.classList.add('hidden');
    }

    updateStatusPill();
  }

  function selectColor(color) {
    state.currentColor = color;
    if (state.toolMode === 'delete') {
      setToolMode('annotate');
    }
    updateStatsUI();
  }

  function deletePaletteColor(color) {
    if (state.palette.length <= 1) return;
    state.palette = state.palette.filter((p) => p.color !== color);
    state.files.forEach((f) => {
      if (f.annotations.some((a) => a.color === color)) {
        pushHistory(f);
        f.annotations = f.annotations.filter((a) => a.color !== color);
        if (f.selectedId != null && !f.annotations.some((a) => a.id === f.selectedId)) {
          f.selectedId = null;
        }
      }
    });
    if (state.currentColor === color) {
      state.currentColor = state.palette[0].color;
    }
    saveSettings();
    updateAllUI();
    scheduleRender();
  }

  function renderStatsBreakdownTable() {
    const thead = dom.statsTable.querySelector('thead');
    const tbody = dom.statsTable.querySelector('tbody');
    thead.innerHTML = '';
    tbody.innerHTML = '';

    const headTr = document.createElement('tr');
    const thFile = document.createElement('th');
    thFile.textContent = 'ファイル';
    thFile.style.textAlign = 'left';
    headTr.appendChild(thFile);

    state.palette.forEach((p) => {
      const th = document.createElement('th');
      th.style.textAlign = 'right';
      th.title = p.tag;
      const dot = document.createElement('span');
      dot.className = 'ta-table-dot';
      dot.style.backgroundColor = p.color;
      th.appendChild(dot);
      th.appendChild(document.createTextNode(p.tag.length > 6 ? p.tag.slice(0, 6) : p.tag));
      headTr.appendChild(th);
    });

    const thTotal = document.createElement('th');
    thTotal.textContent = '合計';
    thTotal.style.textAlign = 'right';
    headTr.appendChild(thTotal);
    thead.appendChild(headTr);

    const overallCounts = Object.create(null);
    let totalAll = 0;

    state.files.forEach((f) => {
      const counts = Object.create(null);
      f.annotations.forEach((a) => {
        counts[a.color] = (counts[a.color] || 0) + 1;
        overallCounts[a.color] = (overallCounts[a.color] || 0) + 1;
      });
      totalAll += f.annotations.length;

      const tr = document.createElement('tr');
      const tdName = document.createElement('td');
      tdName.textContent = f.name;
      tdName.title = f.originalName;
      tdName.style.maxWidth = '110px';
      tdName.style.overflow = 'hidden';
      tdName.style.textOverflow = 'ellipsis';
      tr.appendChild(tdName);

      state.palette.forEach((p) => {
        const td = document.createElement('td');
        const c = counts[p.color] || 0;
        td.textContent = String(c);
        td.style.textAlign = 'right';
        if (c === 0) td.style.color = 'var(--t3-text-muted)';
        tr.appendChild(td);
      });

      const tdTot = document.createElement('td');
      tdTot.textContent = String(f.annotations.length);
      tdTot.style.textAlign = 'right';
      tdTot.style.fontWeight = '700';
      tr.appendChild(tdTot);
      tbody.appendChild(tr);
    });

    // Summary row
    const sumTr = document.createElement('tr');
    sumTr.className = 'ta-total-row';
    const tdSumLabel = document.createElement('td');
    tdSumLabel.textContent = '合計';
    sumTr.appendChild(tdSumLabel);

    state.palette.forEach((p) => {
      const td = document.createElement('td');
      td.textContent = String(overallCounts[p.color] || 0);
      td.style.textAlign = 'right';
      sumTr.appendChild(td);
    });

    const tdGrand = document.createElement('td');
    tdGrand.textContent = String(totalAll);
    tdGrand.style.textAlign = 'right';
    sumTr.appendChild(tdGrand);
    tbody.appendChild(sumTr);
  }

  function setToolMode(mode) {
    state.toolMode = mode === 'delete' ? 'delete' : 'annotate';
    dom.modeAnnotateBtn.classList.toggle('active', state.toolMode === 'annotate');
    dom.modeDeleteBtn.classList.toggle('active', state.toolMode === 'delete');
    updateStatusPill();
    updateCursor();
    scheduleRender();
  }

  // =========================================================================
  // Export (High-Quality JPEG, Stats Log .txt, UTF-8 BOM CSV)
  // =========================================================================
  function triggerBlobDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function exportImageAndLog(file) {
    return new Promise((resolve) => {
      const anns = file.annotations;
      const total = anns.length;
      const colorCounts = Object.create(null);
      anns.forEach((a) => {
        colorCounts[a.color] = (colorCounts[a.color] || 0) + 1;
      });
      const activePalette = state.palette.filter((p) => (colorCounts[p.color] || 0) > 0);

      const expCanvas = document.createElement('canvas');
      expCanvas.width = file.width;
      const footerPadding = Math.round(state.textSize * 2.5);
      const includeFooter = state.exportWithSummary && activePalette.length > 0;
      expCanvas.height = file.height + (includeFooter ? footerPadding : 0);

      const expCtx = expCanvas.getContext('2d');
      expCtx.fillStyle = '#ffffff';
      expCtx.fillRect(0, 0, expCanvas.width, expCanvas.height);
      expCtx.drawImage(file.bitmap, 0, 0);

      drawAnnotations(expCtx, anns, { invScale: 1 });

      if (includeFooter) {
        expCtx.fillStyle = '#111114';
        expCtx.fillRect(0, file.height, expCanvas.width, footerPadding);

        let summaryX = 20;
        const summaryY = file.height + footerPadding / 2;
        expCtx.textAlign = 'left';
        expCtx.textBaseline = 'middle';
        expCtx.font = `700 ${state.textSize}px Inter, Arial, sans-serif`;

        activePalette.forEach((p) => {
          const count = colorCounts[p.color];
          const percent = Math.round((count / total) * 100);
          expCtx.fillStyle = p.color;
          const text = `${p.tag}: ${count} (${percent}%)`;
          expCtx.fillText(text, summaryX, summaryY);
          summaryX += expCtx.measureText(`${text}   `).width;
        });
      }

      expCanvas.toBlob(
        (blob) => {
          if (blob) {
            triggerBlobDownload(blob, `${file.name}_annotated.jpg`);
          }
          expCanvas.width = 0;
          expCanvas.height = 0;

          if (state.exportWithLog) {
            let logText = `ファイル名: ${file.originalName}\n出力日時: ${new Date().toLocaleString('ja-JP')}\n合計: ${total}\n\n`;
            activePalette.forEach((p) => {
              const count = colorCounts[p.color];
              const percent = Math.round((count / total) * 100);
              logText += `${p.tag}: ${count} (${percent}%)\n`;
            });
            const logBlob = new Blob([logText], { type: 'text/plain;charset=utf-8' });
            setTimeout(() => {
              triggerBlobDownload(logBlob, `${file.name}_stats.txt`);
              resolve();
            }, 120);
          } else {
            resolve();
          }
        },
        'image/jpeg',
        0.95
      );
    });
  }

  async function handleExportSingle() {
    const file = getActiveFile();
    if (!file) {
      notify('先に画像を読み込んでください', 'warn');
      return;
    }
    await exportImageAndLog(file);
    notify(`「${file.name}_annotated.jpg」を書き出しました`, 'success');
  }

  async function handleExportAll() {
    if (state.files.length === 0) {
      notify('画像が読み込まれていません', 'warn');
      return;
    }
    dom.exportAllBtn.disabled = true;
    notify(`${state.files.length} 件のJPEGを一括書き出し中...`, 'info');
    try {
      for (let i = 0; i < state.files.length; i++) {
        await exportImageAndLog(state.files[i]);
        if (i < state.files.length - 1) {
          await new Promise((r) => setTimeout(r, 380));
        }
      }
      notify(`${state.files.length} 件のJPEGを書き出しました`, 'success');
    } finally {
      dom.exportAllBtn.disabled = state.files.length <= 1;
    }
  }

  function handleExportCsv() {
    if (state.files.length === 0) {
      notify('画像が読み込まれていません', 'warn');
      return;
    }

    const headers = ['ファイル名'];
    state.palette.forEach((p) => {
      headers.push(`${p.tag} (件数)`);
      headers.push(`${p.tag} (%)`);
    });
    headers.push('合計');

    const lines = [headers.map(escapeCsvCell).join(',')];

    const overallCounts = Object.create(null);
    let totalAll = 0;

    state.files.forEach((f) => {
      const counts = Object.create(null);
      f.annotations.forEach((a) => {
        counts[a.color] = (counts[a.color] || 0) + 1;
        overallCounts[a.color] = (overallCounts[a.color] || 0) + 1;
      });
      const fileTotal = f.annotations.length;
      totalAll += fileTotal;

      const row = [escapeCsvCell(f.originalName)];
      state.palette.forEach((p) => {
        const c = counts[p.color] || 0;
        const pct = fileTotal > 0 ? Math.round((c / fileTotal) * 100) : 0;
        row.push(String(c));
        row.push(`${pct}%`);
      });
      row.push(String(fileTotal));
      lines.push(row.join(','));
    });

    if (state.files.length > 1) {
      const sumRow = [escapeCsvCell('合計')];
      state.palette.forEach((p) => {
        const c = overallCounts[p.color] || 0;
        const pct = totalAll > 0 ? Math.round((c / totalAll) * 100) : 0;
        sumRow.push(String(c));
        sumRow.push(`${pct}%`);
      });
      sumRow.push(String(totalAll));
      lines.push(sumRow.join(','));
    }

    const bom = new Uint8Array([0xef, 0xbb, 0xbf]);
    const blob = new Blob([bom, lines.join('\r\n') + '\r\n'], {
      type: 'text/csv;charset=utf-8;'
    });

    const filename = state.files.length === 1
      ? `${state.files[0].name}_counts.csv`
      : 'tiff_annotator_counts_summary.csv';

    triggerBlobDownload(blob, filename);
    notify(`CSV集計「${filename}」を書き出しました`, 'success');
  }

  // =========================================================================
  // Canvas Pointer Events
  // =========================================================================
  dom.canvas.addEventListener('mousedown', (e) => {
    const file = getActiveFile();
    if (!file) return;

    // Middle-click OR Space+Left OR Shift+Left => Pan
    if (e.button === 1 || (e.button === 0 && (interaction.spacePressed || e.shiftKey))) {
      e.preventDefault();
      interaction.isPanning = true;
      interaction.panStartClientX = e.clientX;
      interaction.panStartClientY = e.clientY;
      interaction.panOriginX = file.view.panX;
      interaction.panOriginY = file.view.panY;
      updateCursor();
      return;
    }

    // Right-button: defer between click (delete) and drag (pan)
    if (e.button === 2) {
      e.preventDefault();
      interaction.rightDown = true;
      interaction.rightMoved = false;
      interaction.rightStartX = e.clientX;
      interaction.rightStartY = e.clientY;
      interaction.panOriginX = file.view.panX;
      interaction.panOriginY = file.view.panY;
      return;
    }

    // Left-button: Annotate / Move / Delete
    if (e.button === 0) {
      const pos = screenToImage(e.clientX, e.clientY);
      if (!pos) return;
      const hit = findHitMarker(file, pos);

      if (state.toolMode === 'delete') {
        if (hit) {
          pushHistory(file);
          file.annotations = file.annotations.filter((a) => a.id !== hit.id);
          if (file.selectedId === hit.id) file.selectedId = null;
          interaction.hoveredMarkerId = null;
          updateStatsUI();
          updateFileListUI();
          scheduleRender();
        }
        return;
      }

      if (hit) {
        const snapshot = cloneAnnotations(file.annotations);
        let colorChanged = false;
        if (hit.color !== state.currentColor) {
          hit.color = state.currentColor;
          file.annotations = file.annotations.filter((a) => a.id !== hit.id);
          file.annotations.push(hit);
          colorChanged = true;
        }
        file.selectedId = hit.id;
        interaction.isDraggingMarker = true;
        interaction.draggedMarker = hit;
        interaction.dragSnapshot = snapshot;
        interaction.dragDirty = colorChanged;
        if (colorChanged) {
          updateStatsUI();
          updateFileListUI();
        }
        updateCursor();
        scheduleRender();
      } else {
        // Place new marker (ignore clicks far outside image? Allow slightly outside or inside image bounds)
        const snapshot = cloneAnnotations(file.annotations);
        const newMarker = {
          id: state.nextAnnSeq++,
          x: pos.x,
          y: pos.y,
          color: state.currentColor
        };
        file.annotations.push(newMarker);
        file.selectedId = newMarker.id;
        interaction.isDraggingMarker = true;
        interaction.draggedMarker = newMarker;
        interaction.dragSnapshot = snapshot;
        interaction.dragDirty = true;
        updateStatsUI();
        updateFileListUI();
        updateCursor();
        scheduleRender();
      }
    }
  });

  window.addEventListener('mousemove', (e) => {
    const file = getActiveFile();
    if (!file) return;

    if (interaction.isPanning) {
      file.view.panX = interaction.panOriginX + (e.clientX - interaction.panStartClientX);
      file.view.panY = interaction.panOriginY + (e.clientY - interaction.panStartClientY);
      scheduleRender();
      return;
    }

    if (interaction.rightDown) {
      const dx = e.clientX - interaction.rightStartX;
      const dy = e.clientY - interaction.rightStartY;
      if (!interaction.rightMoved && Math.hypot(dx, dy) > RIGHT_DRAG_THRESHOLD) {
        interaction.rightMoved = true;
        interaction.isPanning = true;
        interaction.panStartClientX = interaction.rightStartX;
        interaction.panStartClientY = interaction.rightStartY;
        updateCursor();
      }
      if (interaction.rightMoved) {
        file.view.panX = interaction.panOriginX + dx;
        file.view.panY = interaction.panOriginY + dy;
        scheduleRender();
      }
      return;
    }

    const pos = screenToImage(e.clientX, e.clientY);
    if (interaction.isDraggingMarker && interaction.draggedMarker && pos) {
      interaction.draggedMarker.x = pos.x;
      interaction.draggedMarker.y = pos.y;
      interaction.dragDirty = true;
      interaction.cursorImagePos = pos;
      updateStatusPill();
      scheduleRender();
      return;
    }

    // Hover feedback only when pointer is over the canvas
    if (e.target === dom.canvas && pos) {
      interaction.cursorImagePos = pos;
      const hit = findHitMarker(file, pos);
      const nextHoverId = hit ? hit.id : null;
      if (nextHoverId !== interaction.hoveredMarkerId) {
        interaction.hoveredMarkerId = nextHoverId;
        updateCursor();
        scheduleRender();
      }
      updateStatusPill();
    }
  });

  window.addEventListener('mouseup', (e) => {
    const file = getActiveFile();

    if (interaction.rightDown) {
      const wasClick = !interaction.rightMoved;
      interaction.rightDown = false;
      interaction.rightMoved = false;
      interaction.isPanning = false;
      updateCursor();

      if (wasClick && file && e.button === 2) {
        const pos = screenToImage(e.clientX, e.clientY);
        const hit = findHitMarker(file, pos);
        if (hit) {
          pushHistory(file);
          file.annotations = file.annotations.filter((a) => a.id !== hit.id);
          if (file.selectedId === hit.id) file.selectedId = null;
          interaction.hoveredMarkerId = null;
          updateStatsUI();
          updateFileListUI();
          scheduleRender();
        }
      }
      return;
    }

    if (interaction.isPanning) {
      interaction.isPanning = false;
      updateCursor();
    }

    if (interaction.isDraggingMarker) {
      if (file && interaction.dragDirty && interaction.dragSnapshot) {
        pushHistory(file, interaction.dragSnapshot);
      }
      interaction.isDraggingMarker = false;
      interaction.draggedMarker = null;
      interaction.dragSnapshot = null;
      interaction.dragDirty = false;
      updateCursor();
    }
  });

  dom.canvas.addEventListener('mouseleave', () => {
    if (!interaction.isDraggingMarker && !interaction.isPanning) {
      interaction.cursorImagePos = null;
      if (interaction.hoveredMarkerId !== null) {
        interaction.hoveredMarkerId = null;
        scheduleRender();
      }
      updateStatusPill();
    }
  });

  dom.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  dom.mainView.addEventListener(
    'wheel',
    (e) => {
      const file = getActiveFile();
      if (!file) return;
      e.preventDefault();
      const rect = dom.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.14 : 1 / 1.14;
      zoomAroundPoint(factor, sx, sy);
    },
    { passive: false }
  );

  // =========================================================================
  // Keyboard Shortcuts
  // =========================================================================
  function isEditableTarget(el) {
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  }

  window.addEventListener('keydown', (e) => {
    if (isEditableTarget(e.target)) return;

    const mod = e.ctrlKey || e.metaKey;

    // Undo / Redo
    if (mod && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
      return;
    }
    if (mod && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      redo();
      return;
    }

    // Space for pan
    if (e.code === 'Space' && !e.repeat) {
      e.preventDefault();
      interaction.spacePressed = true;
      updateCursor();
      return;
    }

    // Number keys 1-9: switch active color class
    if (!mod && !e.altKey && /^[1-9]$/.test(e.key)) {
      const idx = parseInt(e.key, 10) - 1;
      if (idx < state.palette.length) {
        e.preventDefault();
        selectColor(state.palette[idx].color);
      }
      return;
    }

    // 0: fit view
    if (!mod && !e.altKey && e.key === '0') {
      e.preventDefault();
      fitView();
      return;
    }

    // + / - zoom
    if (!mod && (e.key === '+' || e.key === '=')) {
      e.preventDefault();
      zoomAroundPoint(1.2, viewport.width / 2, viewport.height / 2);
      return;
    }
    if (!mod && (e.key === '-' || e.key === '_')) {
      e.preventDefault();
      zoomAroundPoint(1 / 1.2, viewport.width / 2, viewport.height / 2);
      return;
    }

    // Delete / Backspace: remove selected marker or last placed marker
    if (e.key === 'Delete' || e.key === 'Backspace') {
      const file = getActiveFile();
      if (!file || file.annotations.length === 0) return;
      e.preventDefault();
      pushHistory(file);
      if (file.selectedId != null && file.annotations.some((a) => a.id === file.selectedId)) {
        file.annotations = file.annotations.filter((a) => a.id !== file.selectedId);
        file.selectedId = null;
      } else {
        file.annotations.pop();
      }
      updateStatsUI();
      updateFileListUI();
      scheduleRender();
      return;
    }

    // Escape: deselect or exit delete mode
    if (e.key === 'Escape') {
      const file = getActiveFile();
      if (state.toolMode === 'delete') {
        setToolMode('annotate');
      } else if (file && file.selectedId != null) {
        file.selectedId = null;
        scheduleRender();
      }
    }
  });

  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') {
      interaction.spacePressed = false;
      updateCursor();
    }
  });

  window.addEventListener('blur', () => {
    interaction.spacePressed = false;
    interaction.isPanning = false;
    interaction.rightDown = false;
    interaction.isDraggingMarker = false;
    updateCursor();
  });

  // =========================================================================
  // UI Control Event Bindings
  // =========================================================================
  dom.fileInput.addEventListener('change', (e) => {
    if (e.target.files && e.target.files.length > 0) {
      handleFiles(e.target.files);
    }
  });

  dom.addFilesBtn.addEventListener('click', () => dom.fileInput.click());
  dom.emptyUploadBtn.addEventListener('click', () => dom.fileInput.click());
  dom.clearAllFilesBtn.addEventListener('click', clearAllFiles);

  dom.undoBtn.addEventListener('click', undo);
  dom.redoBtn.addEventListener('click', redo);

  dom.radiusSlider.addEventListener('input', (e) => {
    state.radius = parseInt(e.target.value, 10);
    dom.radiusVal.textContent = String(state.radius);
    saveSettings();
    scheduleRender();
  });

  dom.thicknessSlider.addEventListener('input', (e) => {
    state.thickness = parseInt(e.target.value, 10);
    dom.thicknessVal.textContent = String(state.thickness);
    saveSettings();
    scheduleRender();
  });

  dom.textsizeSlider.addEventListener('input', (e) => {
    state.textSize = parseInt(e.target.value, 10);
    dom.textsizeVal.textContent = String(state.textSize);
    saveSettings();
    scheduleRender();
  });

  dom.optShowLabels.addEventListener('change', (e) => {
    state.showLabels = e.target.checked;
    saveSettings();
    scheduleRender();
  });

  dom.optSummary.addEventListener('change', (e) => {
    state.exportWithSummary = e.target.checked;
    saveSettings();
  });

  dom.optLog.addEventListener('change', (e) => {
    state.exportWithLog = e.target.checked;
    saveSettings();
  });

  dom.toolModeSeg.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-mode]');
    if (!btn) return;
    setToolMode(btn.getAttribute('data-mode'));
  });

  dom.statsScopeSeg.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-scope]');
    if (!btn) return;
    state.statsScope = btn.getAttribute('data-scope');
    dom.statsScopeSeg.querySelectorAll('[data-scope]').forEach((el) => {
      el.classList.toggle('active', el.getAttribute('data-scope') === state.statsScope);
    });
    updateStatsUI();
  });

  // Add custom color
  dom.newColorPicker.addEventListener('input', (e) => {
    dom.newColorHex.value = e.target.value.toUpperCase();
  });

  dom.newColorHex.addEventListener('input', (e) => {
    const v = e.target.value.trim();
    if (/^#[0-9a-f]{6}$/i.test(v)) {
      dom.newColorPicker.value = v.toLowerCase();
    }
  });

  dom.confirmAddColorBtn.addEventListener('click', () => {
    const rawHex = dom.newColorHex.value.trim();
    const color = (/^#[0-9a-f]{6}$/i.test(rawHex) ? rawHex : dom.newColorPicker.value).toLowerCase();
    if (state.palette.some((p) => p.color === color)) {
      notify('このカラーはすでに登録されています', 'warn');
      return;
    }
    const labelNum = state.palette.length + 1;
    state.palette.push({ color, tag: `Class ${labelNum}`, isDefault: false });
    state.currentColor = color;
    saveSettings();
    updateStatsUI();
    notify(`カラー ${color.toUpperCase()} を追加しました`, 'success');
  });

  // Zoom bar controls
  dom.zoomOutBtn.addEventListener('click', () => {
    zoomAroundPoint(1 / 1.2, viewport.width / 2, viewport.height / 2);
  });
  dom.zoomInBtn.addEventListener('click', () => {
    zoomAroundPoint(1.2, viewport.width / 2, viewport.height / 2);
  });
  dom.zoomFitBtn.addEventListener('click', () => fitView());

  // Export buttons
  dom.exportBtn.addEventListener('click', handleExportSingle);
  dom.topbarExportBtn.addEventListener('click', handleExportSingle);
  dom.exportAllBtn.addEventListener('click', handleExportAll);
  dom.exportCsvBtn.addEventListener('click', handleExportCsv);
  dom.topbarCsvBtn.addEventListener('click', handleExportCsv);

  // Local dropzone visual feedback
  dom.dropZone.addEventListener('dragenter', () => dom.dropZone.classList.add('dragover'));
  dom.dropZone.addEventListener('dragleave', () => dom.dropZone.classList.remove('dragover'));
  dom.dropZone.addEventListener('drop', () => dom.dropZone.classList.remove('dragover'));

  // Theme change re-render (updates canvas frame shadow/border)
  document.addEventListener('konlab:themechange', () => scheduleRender());

  // =========================================================================
  // Boot Initialization
  // =========================================================================
  function init() {
    loadSettings();

    if (window.KonLabT3 && typeof window.KonLabT3.initWindowDropOverlay === 'function') {
      window.KonLabT3.initWindowDropOverlay((files) => handleFiles(files));
    }

    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(() => resizeCanvas());
      ro.observe(dom.mainView);
    }
    window.addEventListener('resize', resizeCanvas);

    resizeCanvas();
    updateAllUI();
  }

  init();
})();
