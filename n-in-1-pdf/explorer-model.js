/**
 * N-in-1 PDF Explorer & Sheet Grouping Data Model (v2.4.0)
 * Pure, framework-free state helpers shared by the browser UI and Node unit tests.
 *
 * Design invariant:
 * - Each loaded PDF owns a flat ordered `items` array (`page` or `blank`).
 * - Every `page` item tracks its origin (`sourceDocId`, `sourceDocName`) so pages
 *   can be moved or duplicated across PDFs while retaining their source identity.
 * - Hidden (`isHidden: true`) items stay in `items` at their original position.
 * - Sheets are derived views partitioning `items` contiguously into slices `[startIdx..endIdx]`:
 *   each sheet collects up to `slotsPerSheet` visible items, while any hidden/range-excluded
 *   items encountered within that span remain anchored inside that sheet.
 * - Reordering a sheet moves its entire `[startIdx..endIdx]` slice (including anchored hidden items).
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
    const docName = String(name || 'document.pdf');
    const items = [];
    for (let i = 0; i < numPages; i++) {
      items.push({
        uid: nextUid('pg'),
        type: 'page',
        pageIndex: i,
        originalOrder: i,
        sourceDocId: docId,
        sourceDocName: docName,
        isHidden: false,
        isDuplicate: false,
        isA3Full: false
      });
    }
    return {
      id: docId,
      name: docName,
      size,
      numPages,
      pdfDoc,
      buffer,
      items,
      expanded: true,
      sheetExpanded: {}, // sheetIndexInDoc -> boolean (defaults to true)
      _originSlots: null,
      _originSheetByUid: {}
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

  function isForeignItem(doc, item) {
    return Boolean(item && item.type === 'page' && item.sourceDocId && item.sourceDocId !== doc.id);
  }

  function getPageIdentityKey(doc, item) {
    return `${item.sourceDocId || doc.id}:${item.pageIndex}`;
  }

  /**
   * Partition `doc.items` into sheets of `slotsPerSheet` visible slots.
   * Hidden / range-excluded items stay anchored inside the sheet where they appear.
   * Pages moved from another PDF (`sourceDocId !== doc.id`) are not range-excluded by the host's page range,
   * and duplicate numbering is tracked per `(sourceDocId, pageIndex)` pair.
   */
  function computeDocSheets(doc, slotsPerSheet, pageRangeStr = '', opts = {}) {
    const a3Mode = Boolean(opts && opts.a3Mode);
    const slots = a3Mode ? 2 : Math.max(1, parseInt(slotsPerSheet, 10) || 1);
    const originModeKey = a3Mode ? 'a3' : String(slots);
    const allowedSet = parsePageRange(pageRangeStr, doc.numPages);

    // Pre-compute visible occurrence counts per (sourceDocId, pageIndex) for duplicate numbering
    const visibleSeenCounts = new Map();
    const copyNumberByUid = new Map();
    const totalVisibleByKey = new Map();

    for (let i = 0; i < doc.items.length; i++) {
      const item = doc.items[i];
      if (item.type !== 'page' || item.isHidden) continue;
      const foreign = isForeignItem(doc, item);
      if (!allowedSet || foreign || allowedSet.has(item.pageIndex)) {
        const key = getPageIdentityKey(doc, item);
        const next = (visibleSeenCounts.get(key) || 0) + 1;
        visibleSeenCounts.set(key, next);
        copyNumberByUid.set(item.uid, next);
        totalVisibleByKey.set(key, next);
      }
    }

    const sheets = [];
    let current = null;
    let activeVisibleCount = 0;
    let activePageCount = 0;
    let hiddenCount = 0;
    let blankCount = 0;
    let a3FullCount = 0;

    for (let idx = 0; idx < doc.items.length; idx++) {
      const item = doc.items[idx];
      const foreign = isForeignItem(doc, item);
      const isRangeExcluded = item.type === 'page' && !foreign && allowedSet !== null && !allowedSet.has(item.pageIndex);
      const isHidden = Boolean(item.isHidden);
      const isVisible = !isHidden && !isRangeExcluded;
      const itemIsA3Full = a3Mode && isVisible && item.type === 'page' && Boolean(item.isA3Full);

      if (isHidden) hiddenCount++;
      if (isVisible) {
        activeVisibleCount++;
        if (item.type === 'page') {
          activePageCount++;
          if (itemIsA3Full) a3FullCount++;
        } else if (item.type === 'blank') {
          blankCount++;
        }
      }

      if (!current) {
        current = {
          docId: doc.id,
          sheetIndexInDoc: sheets.length,
          items: [],
          visibleItems: [],
          startIdx: idx,
          endIdx: idx,
          pageNums: [],
          isA3FullSheet: itemIsA3Full
        };
      } else if (
        isVisible &&
        (current.isA3FullSheet || (itemIsA3Full && current.visibleItems.length > 0) || current.visibleItems.length >= slots)
      ) {
        current.endIdx = idx - 1;
        sheets.push(current);
        current = {
          docId: doc.id,
          sheetIndexInDoc: sheets.length,
          items: [],
          visibleItems: [],
          startIdx: idx,
          endIdx: idx,
          pageNums: [],
          isA3FullSheet: itemIsA3Full
        };
      }

      const key = item.type === 'page' ? getPageIdentityKey(doc, item) : '';
      const copyNumber = copyNumberByUid.get(item.uid) || 1;
      const totalCopies = item.type === 'page' ? (totalVisibleByKey.get(key) || 0) : 0;
      const entry = {
        item,
        itemIndex: idx,
        isVisible,
        isHidden,
        isRangeExcluded,
        isForeign: foreign,
        copyNumber,
        hasMultipleCopies: totalCopies > 1
      };

      current.items.push(entry);
      current.endIdx = idx;
      if (isVisible) {
        if (itemIsA3Full) current.isA3FullSheet = true;
        current.visibleItems.push(entry);
        if (item.type === 'page') {
          current.pageNums.push(item.pageIndex + 1);
        }
      }
    }

    if (current && current.items.length > 0) {
      sheets.push(current);
    }

    // Track original sheet numbers per layout mode so reordering sheets visibly shows original Sheet No
    if (doc._originSlots !== originModeKey || !doc._originSheetByUid) {
      doc._originSlots = originModeKey;
      doc._originSheetByUid = {};
    }
    const originMap = doc._originSheetByUid;
    const usedNumbers = new Set();
    let nextFallbackNo = 1;
    for (const v of Object.values(originMap)) {
      if (Number.isFinite(v) && v >= nextFallbackNo) nextFallbackNo = v + 1;
    }
    for (let sIdx = 0; sIdx < sheets.length; sIdx++) {
      const sh = sheets[sIdx];
      let assignedNo = null;
      for (const e of sh.visibleItems) {
        const cand = originMap[e.item.uid];
        if (cand && !usedNumbers.has(cand)) {
          assignedNo = cand;
          break;
        }
      }
      if (!assignedNo) {
        for (const e of sh.items) {
          const cand = originMap[e.item.uid];
          if (cand && !usedNumbers.has(cand)) {
            assignedNo = cand;
            break;
          }
        }
      }
      if (!assignedNo) {
        while (usedNumbers.has(nextFallbackNo)) nextFallbackNo++;
        assignedNo = nextFallbackNo++;
      }
      usedNumbers.add(assignedNo);
      sh.originalSheetNo = assignedNo;
      for (const e of sh.items) {
        originMap[e.item.uid] = assignedNo;
      }
    }

    return {
      sheets,
      activeVisibleCount,
      activePageCount,
      hiddenCount,
      blankCount,
      a3FullCount,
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
  function reorderSheetInDoc(doc, slotsPerSheet, pageRangeStr, fromSheetIdx, toSheetIdx, position = 'before', opts = {}) {
    if (!doc || !Array.isArray(doc.items)) return false;
    const { sheets } = computeDocSheets(doc, slotsPerSheet, pageRangeStr, opts);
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

  /**
   * Move a single item across documents (or within the same document if fromDocId === toDocId),
   * placing it before or after `toUid` in `toDoc`.
   */
  function moveItemAcrossDocs(documents, fromDocId, fromUid, toDocId, toUid, position = 'before') {
    if (!Array.isArray(documents)) return false;
    const fromDoc = documents.find((d) => d.id === fromDocId);
    const toDoc = documents.find((d) => d.id === toDocId);
    if (!fromDoc || !toDoc) return false;
    if (fromDoc.id === toDoc.id) {
      return moveItemInDoc(fromDoc, fromUid, toUid, position);
    }

    const fromIdx = fromDoc.items.findIndex((it) => it.uid === fromUid);
    const toIdx = toDoc.items.findIndex((it) => it.uid === toUid);
    if (fromIdx === -1 || toIdx === -1) return false;

    const [moved] = fromDoc.items.splice(fromIdx, 1);
    if (moved.type === 'page') {
      if (!moved.sourceDocId) moved.sourceDocId = fromDoc.id;
      if (!moved.sourceDocName) moved.sourceDocName = fromDoc.name;
    }

    let insertAt = position === 'after' ? toIdx + 1 : toIdx;
    insertAt = Math.max(0, Math.min(toDoc.items.length, insertAt));
    toDoc.items.splice(insertAt, 0, moved);
    return true;
  }

  /**
   * Move a single item from `fromDoc` to the end of `toDoc`.
   */
  function appendItemToDoc(documents, fromDocId, fromUid, toDocId) {
    if (!Array.isArray(documents)) return false;
    if (fromDocId === toDocId) return false;
    const fromDoc = documents.find((d) => d.id === fromDocId);
    const toDoc = documents.find((d) => d.id === toDocId);
    if (!fromDoc || !toDoc) return false;

    const fromIdx = fromDoc.items.findIndex((it) => it.uid === fromUid);
    if (fromIdx === -1) return false;

    const [moved] = fromDoc.items.splice(fromIdx, 1);
    if (moved.type === 'page') {
      if (!moved.sourceDocId) moved.sourceDocId = fromDoc.id;
      if (!moved.sourceDocName) moved.sourceDocName = fromDoc.name;
    }
    toDoc.items.push(moved);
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

  function toggleA3FullItem(doc, uid) {
    if (!doc || !Array.isArray(doc.items)) return null;
    const item = doc.items.find((it) => it.uid === uid);
    if (!item || item.type !== 'page') return null;
    item.isA3Full = !item.isA3Full;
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
      sourceDocId: src.sourceDocId || doc.id,
      sourceDocName: src.sourceDocName || doc.name,
      isHidden: false,
      isDuplicate: true,
      isA3Full: Boolean(src.isA3Full)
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
    moveItemAcrossDocs,
    appendItemToDoc,
    moveItemByOffset,
    toggleHideItem,
    toggleA3FullItem,
    restoreAllHiddenInDoc,
    restoreAllHidden,
    insertBlankBefore,
    duplicateItem,
    removeItem,
    matchesSearchQuery
  };
});
