/**
 * N-in-1 PDF Obsidian-Inspired Explorer Tree Renderer (v2.4.0)
 * - In N-up mode (slotsPerSheet >= 2): 3-level hierarchy (PDF > Sheet > Page)
 * - In 1-up mode (slotsPerSheet === 1): Flat 2-level hierarchy (PDF > Page)
 * - Supports cross-PDF page drag-and-drop with source-origin pills
 */
(function (root) {
  'use strict';

  const ICONS = {
    chevron: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>',
    grip: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg>',
    pdf: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/><path d="M9 15h6"/><path d="M9 11h3"/></svg>',
    sheet: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 12h18"/><path d="M12 3v18"/></svg>',
    page: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/></svg>',
    duplicate: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="13" height="13" x="9" y="9" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    blank: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="3 2.5" stroke-linecap="round" stroke-linejoin="round"><rect width="16" height="18" x="4" y="3" rx="2"/></svg>',
    eyeOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/></svg>',
    eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>',
    up: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m18 15-6-6-6 6"/></svg>',
    down: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>',
    plusBlank: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="16" height="18" x="4" y="3" rx="2" stroke-dasharray="3 2"/><path d="M12 9v6"/><path d="M9 12h6"/></svg>',
    expandA3: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" x2="14" y1="3" y2="10"/><line x1="3" x2="10" y1="21" y2="14"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>'
  };

  let dragPayload = null;
  let dragCollapseSnapshot = null;

  function collapseForDrag(container, payload) {
    if (!container || !payload) return;
    if (payload.kind === 'doc') {
      const snap = [];
      container.querySelectorAll('.n1-exp-row.is-doc').forEach((row) => {
        const node = row.parentElement;
        const children = node ? node.querySelector(':scope > .n1-exp-children') : null;
        const chev = row.querySelector(':scope > .n1-exp-chevron');
        const wasOpen = children ? !children.classList.contains('collapsed') : false;
        snap.push({ row, children, chev, wasOpen });
        if (children) children.classList.add('collapsed');
        if (chev) chev.classList.remove('is-open');
        row.setAttribute('aria-expanded', 'false');
      });
      dragCollapseSnapshot = snap;
    } else if (payload.kind === 'sheet') {
      const snap = [];
      container.querySelectorAll(`.n1-exp-row.is-sheet[data-doc-id="${payload.docId}"]`).forEach((row) => {
        const node = row.parentElement;
        const children = node ? node.querySelector(':scope > .n1-exp-children') : null;
        const chev = row.querySelector(':scope > .n1-exp-chevron');
        const wasOpen = children ? !children.classList.contains('collapsed') : false;
        snap.push({ row, children, chev, wasOpen });
        if (children) children.classList.add('collapsed');
        if (chev) chev.classList.remove('is-open');
        row.setAttribute('aria-expanded', 'false');
      });
      dragCollapseSnapshot = snap;
    }
  }

  function restoreDragCollapse() {
    if (!dragCollapseSnapshot) return;
    for (const entry of dragCollapseSnapshot) {
      if (entry.children) entry.children.classList.toggle('collapsed', !entry.wasOpen);
      if (entry.chev) entry.chev.classList.toggle('is-open', entry.wasOpen);
      if (entry.row) entry.row.setAttribute('aria-expanded', String(entry.wasOpen));
    }
    dragCollapseSnapshot = null;
  }

  function formatShortSourceName(name, maxLen = 11) {
    const base = String(name || '').replace(/\.pdf$/i, '').trim() || 'PDF';
    if (base.length <= maxLen) return base;
    return `${base.slice(0, maxLen - 1)}…`;
  }

  function createActionButton(svg, title, className, onClick, disabled = false) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `n1-exp-act${className ? ` ${className}` : ''}`;
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.disabled = disabled;
    btn.innerHTML = svg;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick();
    });
    return btn;
  }

  function clearDropHighlights(container) {
    container.querySelectorAll('.drop-before, .drop-after, .drop-into').forEach((el) => {
      el.classList.remove('drop-before', 'drop-after', 'drop-into');
    });
  }

  function attachDragHandlers(container, rowEl, payload, canAcceptDrop, onDropAction, getDropMode) {
    rowEl.draggable = true;

    rowEl.addEventListener('dragstart', (e) => {
      dragPayload = payload;
      rowEl.classList.add('is-dragging');
      e.dataTransfer.effectAllowed = 'move';
      try {
        e.dataTransfer.setData('text/plain', JSON.stringify(payload));
      } catch (_) {
        // ignore
      }
      if (payload.kind === 'doc' || payload.kind === 'sheet') {
        requestAnimationFrame(() => {
          if (dragPayload === payload) collapseForDrag(container, payload);
        });
      }
    });

    rowEl.addEventListener('dragend', () => {
      dragPayload = null;
      rowEl.classList.remove('is-dragging');
      clearDropHighlights(container);
      restoreDragCollapse();
    });

    rowEl.addEventListener('dragover', (e) => {
      if (!dragPayload || !canAcceptDrop(dragPayload)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const mode = typeof getDropMode === 'function' ? getDropMode(dragPayload) : 'before-after';
      if (mode === 'into') {
        rowEl.classList.remove('drop-before', 'drop-after');
        rowEl.classList.add('drop-into');
      } else {
        rowEl.classList.remove('drop-into');
        const rect = rowEl.getBoundingClientRect();
        const pos = (e.clientY - rect.top) < rect.height / 2 ? 'before' : 'after';
        rowEl.classList.toggle('drop-before', pos === 'before');
        rowEl.classList.toggle('drop-after', pos === 'after');
      }
    });

    rowEl.addEventListener('dragleave', () => {
      rowEl.classList.remove('drop-before', 'drop-after', 'drop-into');
    });

    rowEl.addEventListener('drop', (e) => {
      if (!dragPayload || !canAcceptDrop(dragPayload)) return;
      e.preventDefault();
      e.stopPropagation();
      const mode = typeof getDropMode === 'function' ? getDropMode(dragPayload) : 'before-after';
      const activePayload = dragPayload;
      dragPayload = null;
      clearDropHighlights(container);
      restoreDragCollapse();
      if (mode === 'into') {
        onDropAction(activePayload, 'into');
      } else {
        const rect = rowEl.getBoundingClientRect();
        const pos = (e.clientY - rect.top) < rect.height / 2 ? 'before' : 'after';
        onDropAction(activePayload, pos);
      }
    });
  }

  function renderExplorerTree(ctx) {
    const {
      Model,
      container,
      documents,
      computedByDocId,
      slotsPerSheet = 4,
      a3Mode = false,
      searchQuery,
      selectedKey,
      formatBytes,
      callbacks
    } = ctx;

    if (documents.length === 0) {
      container.innerHTML = '<div class="n1-drawer-empty">PDFを読み込むとエクスプローラーに階層表示されます</div>';
      return;
    }

    const isFlat1Up = !a3Mode && Math.max(1, parseInt(slotsPerSheet, 10) || 1) === 1;
    const q = String(searchQuery || '').trim().toLowerCase();
    const frag = document.createDocumentFragment();
    let matchedAny = false;

    function buildItemRow(doc, entry, sheetIdxForSelect) {
      const it = entry.item;
      const itemRow = document.createElement('div');
      const rowClasses = ['n1-exp-row', 'is-item'];
      if (selectedKey === `item:${it.uid}`) rowClasses.push('is-selected');
      if (entry.isHidden || entry.isRangeExcluded) rowClasses.push('is-item-hidden');
      itemRow.className = rowClasses.join(' ');
      itemRow.setAttribute('role', 'treeitem');
      itemRow.tabIndex = 0;
      itemRow.dataset.nodeKind = 'item';
      itemRow.dataset.docId = doc.id;
      itemRow.dataset.itemUid = it.uid;

      const itemGrip = document.createElement('span');
      itemGrip.className = 'n1-exp-grip';
      itemGrip.innerHTML = ICONS.grip;
      itemGrip.title = 'ドラッグしてページ順序・所属PDFを変更';

      const itemIcon = document.createElement('span');
      const itemLabel = document.createElement('span');
      itemLabel.className = 'n1-exp-label';

      const pills = [];

      if (entry.isHidden) {
        itemIcon.className = 'n1-exp-icon is-hidden';
        itemIcon.innerHTML = ICONS.eyeOff;
        itemLabel.textContent = it.type === 'blank' ? '空白頁' : `P.${it.pageIndex + 1}`;
        const p = document.createElement('span');
        p.className = 'n1-exp-pill is-hidden';
        p.textContent = '除外';
        pills.push(p);
      } else if (it.type === 'blank') {
        itemIcon.className = 'n1-exp-icon is-blank';
        itemIcon.innerHTML = ICONS.blank;
        itemLabel.textContent = '空白頁';
        const p = document.createElement('span');
        p.className = 'n1-exp-pill is-blank';
        p.textContent = '空白';
        pills.push(p);
      } else if (it.isDuplicate || entry.copyNumber > 1) {
        itemIcon.className = 'n1-exp-icon is-duplicate';
        itemIcon.innerHTML = ICONS.duplicate;
        itemLabel.textContent = `P.${it.pageIndex + 1}`;
        const p = document.createElement('span');
        p.className = 'n1-exp-pill is-dup';
        p.textContent = entry.copyNumber > 1 ? `複製 [${entry.copyNumber}]` : '複製';
        pills.push(p);
      } else {
        itemIcon.className = 'n1-exp-icon is-page';
        itemIcon.innerHTML = ICONS.page;
        itemLabel.textContent = `P.${it.pageIndex + 1}`;
      }

      if (entry.isRangeExcluded && !entry.isHidden) {
        const p = document.createElement('span');
        p.className = 'n1-exp-pill is-hidden';
        p.textContent = '範囲外';
        pills.push(p);
      }

      if (a3Mode && it.type === 'page' && it.isA3Full && !entry.isHidden && !entry.isRangeExcluded) {
        const p = document.createElement('span');
        p.className = 'n1-exp-pill is-a3full';
        p.textContent = 'A3全画面';
        pills.push(p);
      }

      if (entry.isForeign && it.sourceDocName) {
        const srcPill = document.createElement('span');
        srcPill.className = 'n1-exp-pill is-source';
        srcPill.textContent = formatShortSourceName(it.sourceDocName);
        srcPill.title = `元PDF: ${it.sourceDocName} (P.${it.pageIndex + 1})`;
        itemLabel.title = `${it.sourceDocName} — P.${it.pageIndex + 1}`;
        pills.push(srcPill);
      }

      const itemActions = document.createElement('span');
      itemActions.className = 'n1-exp-actions';

      itemActions.appendChild(
        createActionButton(ICONS.up, '上に移動', '', () => callbacks.onMoveItemOffset(doc, it.uid, -1), entry.itemIndex === 0)
      );
      itemActions.appendChild(
        createActionButton(ICONS.down, '下に移動', '', () => callbacks.onMoveItemOffset(doc, it.uid, 1), entry.itemIndex === doc.items.length - 1)
      );

      if (it.type === 'page') {
        if (a3Mode && typeof callbacks.onToggleA3Full === 'function') {
          itemActions.appendChild(
            createActionButton(
              ICONS.expandA3,
              it.isA3Full ? 'A4 (2面) に戻す' : 'A3全画面に切替',
              it.isA3Full ? 'is-active' : '',
              () => callbacks.onToggleA3Full(doc, it.uid)
            )
          );
        }
        itemActions.appendChild(
          createActionButton(ICONS.duplicate, 'このページを複製', '', () => callbacks.onDuplicateItem(doc, it.uid))
        );
        itemActions.appendChild(
          createActionButton(ICONS.plusBlank, '前に空白頁を挿入', '', () => callbacks.onInsertBlank(doc, it.uid))
        );
        itemActions.appendChild(
          createActionButton(
            entry.isHidden ? ICONS.eye : ICONS.eyeOff,
            entry.isHidden ? 'このページを復元 (表示)' : 'このページを除外 (非表示)',
            entry.isHidden ? '' : 'is-danger',
            () => callbacks.onToggleHideItem(doc, it.uid)
          )
        );
        if (it.isDuplicate) {
          itemActions.appendChild(
            createActionButton(ICONS.trash, '複製ページを削除', 'is-danger', () => callbacks.onRemoveItem(doc, it.uid))
          );
        }
      } else if (it.type === 'blank') {
        itemActions.appendChild(
          createActionButton(ICONS.trash, '空白頁を削除', 'is-danger', () => callbacks.onRemoveItem(doc, it.uid))
        );
      }

      itemRow.append(itemGrip, itemIcon, itemLabel, ...pills, itemActions);
      itemRow.addEventListener('click', () => {
        const selector = (!entry.isHidden && !entry.isRangeExcluded)
          ? `[data-item-uid="${it.uid}"]`
          : `#sheet-${doc.id}-${sheetIdxForSelect}`;
        callbacks.onSelect(`item:${it.uid}`, selector);
      });

      attachDragHandlers(
        container,
        itemRow,
        { kind: 'item', docId: doc.id, uid: it.uid },
        (p) => p.kind === 'item' && p.uid !== it.uid,
        (p, pos) => {
          if (p.docId === doc.id) {
            callbacks.onMoveItem(doc, p.uid, it.uid, pos);
          } else if (typeof callbacks.onMoveItemAcrossDocs === 'function') {
            callbacks.onMoveItemAcrossDocs(p.docId, p.uid, doc.id, it.uid, pos);
          }
        }
      );

      return itemRow;
    }

    documents.forEach((doc, docIdx) => {
      const info = computedByDocId.get(doc.id);
      if (!info) return;

      const docMatchesQuery = !q || Model.matchesSearchQuery(doc.name, q);

      const visibleSheetDescriptors = [];
      info.sheets.forEach((sheet) => {
        const sheetLabel = `シート ${sheet.sheetIndexInDoc + 1}`;
        const rangeLabel = Model.formatPageRangeBadge(sheet.pageNums);
        const sheetMatches = docMatchesQuery || (!isFlat1Up && Model.matchesSearchQuery(`${sheetLabel} ${rangeLabel}`, q));

        const matchingEntries = sheet.items.filter((entry) => {
          if (sheetMatches) return true;
          const it = entry.item;
          const srcPart = entry.isForeign && it.sourceDocName ? ` ${it.sourceDocName}` : '';
          const label = it.type === 'blank'
            ? '空白頁 blank'
            : `P.${it.pageIndex + 1} ページ${it.pageIndex + 1}${srcPart}${entry.isHidden ? ' 除外 非表示' : ''}${it.isDuplicate || entry.copyNumber > 1 ? ' 複製' : ''}`;
          return Model.matchesSearchQuery(label, q);
        });

        if (matchingEntries.length > 0 || (sheetMatches && sheet.items.length === 0)) {
          visibleSheetDescriptors.push({ sheet, entries: matchingEntries });
        }
      });

      if (!docMatchesQuery && visibleSheetDescriptors.length === 0) {
        return;
      }
      matchedAny = true;

      const docNode = document.createElement('div');
      docNode.className = 'n1-exp-node';
      docNode.dataset.docId = doc.id;

      // Level 1: PDF Row
      const docRow = document.createElement('div');
      docRow.className = `n1-exp-row is-doc${selectedKey === `doc:${doc.id}` ? ' is-selected' : ''}`;
      docRow.setAttribute('role', 'treeitem');
      docRow.tabIndex = 0;
      docRow.setAttribute('aria-expanded', String(Boolean(doc.expanded || q)));
      docRow.dataset.nodeKind = 'doc';
      docRow.dataset.docId = doc.id;

      const docChevron = document.createElement('button');
      docChevron.type = 'button';
      docChevron.className = `n1-exp-chevron${(doc.expanded || q) ? ' is-open' : ''}`;
      docChevron.setAttribute('aria-label', 'PDFを展開/折りたたみ');
      docChevron.innerHTML = ICONS.chevron;
      docChevron.addEventListener('click', (e) => {
        e.stopPropagation();
        doc.expanded = !doc.expanded;
        callbacks.onTreeChanged();
      });

      const docGrip = document.createElement('span');
      docGrip.className = 'n1-exp-grip';
      docGrip.innerHTML = ICONS.grip;
      docGrip.title = 'ドラッグしてPDFの順序を変更';

      const docIcon = document.createElement('span');
      docIcon.className = 'n1-exp-icon is-pdf';
      docIcon.innerHTML = ICONS.pdf;

      const docLabel = document.createElement('span');
      docLabel.className = 'n1-exp-label';
      docLabel.textContent = doc.name;
      docLabel.title = `${doc.name} (${doc.numPages}頁 / ${formatBytes(doc.size)})`;

      const docMeta = document.createElement('span');
      docMeta.className = 'n1-exp-meta hide-on-hover';
      const activeSheetCount = info.sheets.filter((s) => s.visibleItems.length > 0).length;
      docMeta.textContent = isFlat1Up
        ? `${info.activePageCount}頁`
        : `${info.activePageCount}頁·${activeSheetCount}枚`;

      const docActions = document.createElement('span');
      docActions.className = 'n1-exp-actions';
      docActions.appendChild(
        createActionButton(ICONS.up, 'PDFを上に移動', '', () => callbacks.onMoveDoc(docIdx, docIdx - 1, 'before'), docIdx === 0)
      );
      docActions.appendChild(
        createActionButton(ICONS.down, 'PDFを下に移動', '', () => callbacks.onMoveDoc(docIdx, docIdx + 1, 'after'), docIdx === documents.length - 1)
      );
      docActions.appendChild(
        createActionButton(ICONS.trash, 'このPDFを削除', 'is-danger', () => callbacks.onRemoveDoc(doc.id))
      );

      docRow.append(docChevron, docGrip, docIcon, docLabel, docMeta, docActions);
      docRow.addEventListener('click', () => {
        callbacks.onSelect(`doc:${doc.id}`, `[data-doc-section="${doc.id}"], #sheet-${doc.id}-0`);
      });

      attachDragHandlers(
        container,
        docRow,
        { kind: 'doc', docId: doc.id },
        (p) => (p.kind === 'doc' && p.docId !== doc.id) || (p.kind === 'item' && p.docId !== doc.id),
        (p, pos) => {
          if (p.kind === 'doc') {
            const fromIdx = documents.findIndex((d) => d.id === p.docId);
            const toIdx = documents.findIndex((d) => d.id === doc.id);
            callbacks.onMoveDoc(fromIdx, toIdx, pos);
          } else if (p.kind === 'item' && typeof callbacks.onAppendItemToDoc === 'function') {
            callbacks.onAppendItemToDoc(p.docId, p.uid, doc.id);
          }
        },
        (p) => (p.kind === 'item' ? 'into' : 'before-after')
      );

      docNode.appendChild(docRow);

      // Level 2 Container: Pages directly (1-up) OR Sheets (N-up)
      const docChildren = document.createElement('div');
      docChildren.className = `n1-exp-children${(doc.expanded || q) ? '' : ' collapsed'}`;
      docChildren.setAttribute('role', 'group');

      if (isFlat1Up) {
        visibleSheetDescriptors.forEach(({ sheet, entries }) => {
          const sIdx = sheet.sheetIndexInDoc;
          entries.forEach((entry) => {
            docChildren.appendChild(buildItemRow(doc, entry, sIdx));
          });
        });
      } else {
        const totalSheetsInDoc = info.sheets.length;

        visibleSheetDescriptors.forEach(({ sheet, entries }) => {
          const sIdx = sheet.sheetIndexInDoc;
          const isSheetOpen = q ? true : doc.sheetExpanded[sIdx] !== false;

          const sheetNode = document.createElement('div');
          sheetNode.className = 'n1-exp-node';
          sheetNode.dataset.sheetIdx = String(sIdx);

          const sheetRow = document.createElement('div');
          sheetRow.className = `n1-exp-row is-sheet${selectedKey === `sheet:${doc.id}:${sIdx}` ? ' is-selected' : ''}`;
          sheetRow.setAttribute('role', 'treeitem');
          sheetRow.tabIndex = 0;
          sheetRow.setAttribute('aria-expanded', String(isSheetOpen));
          sheetRow.dataset.nodeKind = 'sheet';
          sheetRow.dataset.docId = doc.id;
          sheetRow.dataset.sheetIdx = String(sIdx);

          const sheetChevron = document.createElement('button');
          sheetChevron.type = 'button';
          sheetChevron.className = `n1-exp-chevron${isSheetOpen ? ' is-open' : ''}`;
          sheetChevron.setAttribute('aria-label', 'シートを展開/折りたたみ');
          sheetChevron.innerHTML = ICONS.chevron;
          sheetChevron.addEventListener('click', (e) => {
            e.stopPropagation();
            doc.sheetExpanded[sIdx] = !isSheetOpen;
            callbacks.onTreeChanged();
          });

          const sheetGrip = document.createElement('span');
          sheetGrip.className = 'n1-exp-grip';
          sheetGrip.innerHTML = ICONS.grip;
          sheetGrip.title = 'ドラッグしてシートの順序を変更';

          const sheetIcon = document.createElement('span');
          sheetIcon.className = 'n1-exp-icon is-sheet';
          sheetIcon.innerHTML = ICONS.sheet;

          const origNo = sheet.originalSheetNo || (sIdx + 1);
          const sheetLabel = document.createElement('span');
          sheetLabel.className = 'n1-exp-label';
          sheetLabel.textContent = `シート ${origNo}`;
          if (origNo !== sIdx + 1) {
            sheetLabel.title = `元のシート ${origNo}（現在の出力順 #${sIdx + 1}）`;
          }

          const hiddenInSheet = sheet.items.filter((e) => e.isHidden).length;
          const sheetMeta = document.createElement('span');
          sheetMeta.className = 'n1-exp-meta hide-on-hover';
          const baseRange = sheet.visibleItems.length > 0
            ? Model.formatPageRangeBadge(sheet.pageNums)
            : '全除外';
          sheetMeta.textContent = hiddenInSheet > 0 ? `${baseRange} · -${hiddenInSheet}` : baseRange;
          sheetMeta.title = hiddenInSheet > 0
            ? `表示 ${sheet.visibleItems.length}枠 / 除外 ${hiddenInSheet}頁`
            : `表示 ${sheet.visibleItems.length}枠`;

          const sheetActions = document.createElement('span');
          sheetActions.className = 'n1-exp-actions';
          sheetActions.appendChild(
            createActionButton(ICONS.up, 'シートを上に移動', '', () => callbacks.onMoveSheet(doc, sIdx, sIdx - 1, 'before'), sIdx === 0)
          );
          sheetActions.appendChild(
            createActionButton(ICONS.down, 'シートを下に移動', '', () => callbacks.onMoveSheet(doc, sIdx, sIdx + 1, 'after'), sIdx === totalSheetsInDoc - 1)
          );

          const sheetPills = [];
          if (a3Mode && sheet.isA3FullSheet) {
            const a3Pill = document.createElement('span');
            a3Pill.className = 'n1-exp-pill is-a3full';
            a3Pill.textContent = 'A3';
            a3Pill.title = 'A3全画面 (1面)';
            sheetPills.push(a3Pill);
          }
          if (origNo !== sIdx + 1) {
            const pill = document.createElement('span');
            pill.className = 'n1-exp-pill is-order';
            pill.textContent = `#${sIdx + 1}`;
            pill.title = `出力順 #${sIdx + 1}`;
            sheetPills.push(pill);
          }
          sheetRow.append(sheetChevron, sheetGrip, sheetIcon, sheetLabel, ...sheetPills, sheetMeta, sheetActions);
          sheetRow.addEventListener('click', () => {
            callbacks.onSelect(`sheet:${doc.id}:${sIdx}`, `#sheet-${doc.id}-${sIdx}`);
          });

          attachDragHandlers(
            container,
            sheetRow,
            { kind: 'sheet', docId: doc.id, sheetIdx: sIdx },
            (p) => p.kind === 'sheet' && p.docId === doc.id && p.sheetIdx !== sIdx,
            (p, pos) => callbacks.onMoveSheet(doc, p.sheetIdx, sIdx, pos)
          );

          sheetNode.appendChild(sheetRow);

          // Level 3 Container: Page / Blank / Hidden Items inside Sheet
          const sheetChildren = document.createElement('div');
          sheetChildren.className = `n1-exp-children${isSheetOpen ? '' : ' collapsed'}`;
          sheetChildren.setAttribute('role', 'group');

          entries.forEach((entry) => {
            sheetChildren.appendChild(buildItemRow(doc, entry, sIdx));
          });

          sheetNode.appendChild(sheetChildren);
          docChildren.appendChild(sheetNode);
        });
      }

      docNode.appendChild(docChildren);
      frag.appendChild(docNode);
    });

    if (!matchedAny) {
      container.innerHTML = '<div class="n1-drawer-empty">一致するファイルやページがありません</div>';
      return;
    }

    container.replaceChildren(frag);
  }

  root.N1ExplorerUI = {
    ICONS,
    formatShortSourceName,
    renderExplorerTree
  };
})(window);
