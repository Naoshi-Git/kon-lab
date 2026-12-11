/**
 * N-in-1 PDF Explorer & Sheet Grouping Data Model
 * Pure, framework-free state helpers shared by the browser UI and Node unit tests.
 *
 * Design invariant:
 * - Each loaded PDF owns a flat ordered `items` array (`page` or `blank`).
 * - Hidden (`isHidden: true`) items stay in `items` at their original position.
 * - Sheets are derived views partitioning `items` contiguously into slices `[startIdx..endIdx]`:
 *   each sheet collects up to `slotsPerSheet` visible items, while any hidden/range-excluded
 *   items encountered within that span remain anchored inside that sheet.
 * - Reordering a sheet moves its entire `[startIdx..endIdx]` slice (including anchored hidden items).
 * - Cross-PDF imposition is disallowed: every PDF produces its own independent sheets.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.N1ExplorerModel = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window, function () {
  'use strict';

  let uidCounter = 1;

  function nextUid(prefix = 'item') {
    uidCounter += 1;
    return `${prefix}_${Date.now().toString(36)}_${uidCounter.toString(36)}`;
  }

  function createDocument({ id, name, size = 0, numPages = 0, pdfDoc = null, buffer = null }) {
    const docId = id || nextUid('doc');
    const items = [];
    for (let i = 0; i < numPages; i++) {
      items.push({
        uid: nextUid('pg'),
        type: 'page',
        pageIndex: i,
        originalOrder: i,
        isHidden: false,
        isDuplicate: false
      });
    }
    return {
      id: docId,
      name: String(name || 'document.pdf'),
      size,
      numPages,
      pdfDoc,
      buffer,
      items,
      expanded: true,
      sheetExpanded: {} // sheetIndexInDoc -> boolean (defaults to true)
    };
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

  function formatPageRangeBadge(pageNums) {
    if (!pageNums || !pageNums.length) return '空白のみ';
    const min = Math.min(...pageNums);
    const max = Math.max(...pageNums);
    if (pageNums.length === 1) return `P.${pageNums[0]}`;
    let contiguous = true;
    for (let i = 1; i < pageNums.length; i++) {
      if (pageNums[i] !== pageNums[i - 1] + 1) {
        contiguous = false;
        break;
      }
    }
    if (contiguous) return `P.${pageNums[0]}–${pageNums[pageNums.length - 1]}`;
    return `P.${min}–${max} (${pageNums.length}頁)`;
  }

  /**
   * Partition `doc.items` into sheets of `slotsPerSheet` visible slots.
   * Hidden / range-excluded items stay anchored inside the sheet where they appear.
   */
  function computeDocSheets(doc, slotsPerSheet, pageRangeStr = '') {
    const slots = Math.max(1, parseInt(slotsPerSheet, 10) || 1);
    const allowedSet = parsePageRange(pageRangeStr, doc.numPages);

    // Pre-compute visible occurrence counts per pageIndex for duplicate numbering
    const visibleSeenCounts = new Map();
    const copyNumberByUid = new Map();
    const totalVisibleByPageIndex = new Map();

    for (let i = 0; i < doc.items.length; i++) {
      const item = doc.items[i];
      if (item.type === 'page' && !item.isHidden && (!allowedSet || allowedSet.has(item.pageIndex))) {
        const next = (visibleSeenCounts.get(item.pageIndex) || 0) + 1;
        visibleSeenCounts.set(item.pageIndex, next);
        copyNumberByUid.set(item.uid, next);
        totalVisibleByPageIndex.set(item.pageIndex, next);
      }
    }

    const sheets = [];
    let current = null;
    let activeVisibleCount = 0;
    let activePageCount = 0;
    let hiddenCount = 0;
    let blankCount = 0;

    for (let idx = 0; idx < doc.items.length; idx++) {
      const item = doc.items[idx];
      const isRangeExcluded = item.type === 'page' && allowedSet !== null && !allowedSet.has(item.pageIndex);
      const isHidden = Boolean(item.isHidden);
      const isVisible = !isHidden && !isRangeExcluded;

      if (isHidden) hiddenCount++;
      if (isVisible) {
        activeVisibleCount++;
        if (item.type === 'page') activePageCount++;
        else if (item.type === 'blank') blankCount++;
      }

      if (!current) {
        current = {
          docId: doc.id,
          sheetIndexInDoc: sheets.length,
          items: [],
          visibleItems: [],
          startIdx: idx,
          endIdx: idx,
          pageNums: []
        };
      } else if (isVisible && current.visibleItems.length >= slots) {
        current.endIdx = idx - 1;
        sheets.push(current);
        current = {
          docId: doc.id,
          sheetIndexInDoc: sheets.length,
          items: [],
          visibleItems: [],
          startIdx: idx,
          endIdx: idx,
          pageNums: []
        };
      }

      const copyNumber = copyNumberByUid.get(item.uid) || 1;
      const totalCopies = item.type === 'page' ? (totalVisibleByPageIndex.get(item.pageIndex) || 0) : 0;
      const entry = {
        item,
        itemIndex: idx,
        isVisible,
        isHidden,
        isRangeExcluded,
        copyNumber,
        hasMultipleCopies: totalCopies > 1
      };

      current.items.push(entry);
      current.endIdx = idx;
      if (isVisible) {
        current.visibleItems.push(entry);
        if (item.type === 'page') {
          current.pageNums.push(item.pageIndex + 1);
        }
      }
    }

    if (current && current.items.length > 0) {
      sheets.push(current);
    }

    return {
      sheets,
      activeVisibleCount,
      activePageCount,
      hiddenCount,
      blankCount,
      totalItems: doc.items.length
    };
  }

  function reorderDocuments(documents, fromIdx, toIdx, position = 'before') {
    if (!Array.isArray(documents)) return false;
    if (fromIdx < 0 || fromIdx >= documents.length) return false;
    if (toIdx < 0 || toIdx >= documents.length) return false;
    if (fromIdx === toIdx) return false;

    const [moved] = documents.splice(fromIdx, 1);
    let insertAt = toIdx > fromIdx ? toIdx - 1 : toIdx;
    if (position === 'after') insertAt += 1;
    insertAt = Math.max(0, Math.min(documents.length, insertAt));
    documents.splice(insertAt, 0, moved);
    return true;
  }

  /**
   * Reorder a whole sheet (including any hidden items anchored inside its slice)
   * within the same document.
   */
  function reorderSheetInDoc(doc, slotsPerSheet, pageRangeStr, fromSheetIdx, toSheetIdx, position = 'before') {
    if (!doc || !Array.isArray(doc.items)) return false;
    const { sheets } = computeDocSheets(doc, slotsPerSheet, pageRangeStr);
    if (fromSheetIdx < 0 || fromSheetIdx >= sheets.length) return false;
    if (toSheetIdx < 0 || toSheetIdx >= sheets.length) return false;
    if (fromSheetIdx === toSheetIdx) return false;

    const slices = sheets.map((s) => doc.items.slice(s.startIdx, s.endIdx + 1));
    const [movedSlice] = slices.splice(fromSheetIdx, 1);
    let insertAt = toSheetIdx > fromSheetIdx ? toSheetIdx - 1 : toSheetIdx;
    if (position === 'after') insertAt += 1;
    insertAt = Math.max(0, Math.min(slices.length, insertAt));
    slices.splice(insertAt, 0, movedSlice);

    doc.items = slices.flat();
    return true;
  }

  /**
   * Move a single item (page, duplicate, blank, or hidden) before or after another item
   * within the same document.
   */
  function moveItemInDoc(doc, fromUid, toUid, position = 'before') {
    if (!doc || !Array.isArray(doc.items)) return false;
    const fromIdx = doc.items.findIndex((it) => it.uid === fromUid);
    const toIdx = doc.items.findIndex((it) => it.uid === toUid);
    if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return false;

    const [moved] = doc.items.splice(fromIdx, 1);
    let insertAt = toIdx > fromIdx ? toIdx - 1 : toIdx;
    if (position === 'after') insertAt += 1;
    insertAt = Math.max(0, Math.min(doc.items.length, insertAt));
    doc.items.splice(insertAt, 0, moved);
    return true;
  }

  function moveItemByOffset(doc, uid, delta) {
    if (!doc || !Array.isArray(doc.items)) return false;
    const idx = doc.items.findIndex((it) => it.uid === uid);
    if (idx === -1) return false;
    const targetIdx = idx + delta;
    if (targetIdx < 0 || targetIdx >= doc.items.length) return false;
    const [moved] = doc.items.splice(idx, 1);
    doc.items.splice(targetIdx, 0, moved);
    return true;
  }

  function toggleHideItem(doc, uid) {
    if (!doc || !Array.isArray(doc.items)) return null;
    const item = doc.items.find((it) => it.uid === uid);
    if (!item) return null;
    item.isHidden = !item.isHidden;
    return item;
  }

  function restoreAllHiddenInDoc(doc) {
    if (!doc || !Array.isArray(doc.items)) return 0;
    let count = 0;
    for (const item of doc.items) {
      if (item.isHidden) {
        item.isHidden = false;
        count++;
      }
    }
    return count;
  }

  function restoreAllHidden(documents) {
    let total = 0;
    for (const doc of documents) {
      total += restoreAllHiddenInDoc(doc);
    }
    return total;
  }

  function insertBlankBefore(doc, uid) {
    if (!doc || !Array.isArray(doc.items)) return null;
    const idx = doc.items.findIndex((it) => it.uid === uid);
    if (idx === -1) return null;
    const blank = {
      uid: nextUid('blk'),
      type: 'blank',
      isHidden: false,
      isDuplicate: false
    };
    doc.items.splice(idx, 0, blank);
    return blank;
  }

  function duplicateItem(doc, uid) {
    if (!doc || !Array.isArray(doc.items)) return null;
    const idx = doc.items.findIndex((it) => it.uid === uid);
    if (idx === -1) return null;
    const src = doc.items[idx];
    if (src.type !== 'page') return null;
    const copy = {
      uid: nextUid('dup'),
      type: 'page',
      pageIndex: src.pageIndex,
      originalOrder: src.originalOrder,
      isHidden: false,
      isDuplicate: true
    };
    doc.items.splice(idx + 1, 0, copy);
    return copy;
  }

  function removeItem(doc, uid) {
    if (!doc || !Array.isArray(doc.items)) return null;
    const idx = doc.items.findIndex((it) => it.uid === uid);
    if (idx === -1) return null;
    const [removed] = doc.items.splice(idx, 1);
    return removed;
  }

  function matchesSearchQuery(text, query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return true;
    return String(text || '').toLowerCase().includes(q);
  }

  return {
    nextUid,
    createDocument,
    parsePageRange,
    formatPageRangeBadge,
    computeDocSheets,
    reorderDocuments,
    reorderSheetInDoc,
    moveItemInDoc,
    moveItemByOffset,
    toggleHideItem,
    restoreAllHiddenInDoc,
    restoreAllHidden,
    insertBlankBefore,
    duplicateItem,
    removeItem,
    matchesSearchQuery
  };
});
