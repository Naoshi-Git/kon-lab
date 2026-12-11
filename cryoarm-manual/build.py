#!/usr/bin/env python3
"""
CryoARM Manual HTML Generator (Kon-Lab T3 Design System)
--------------------------------------------------------
Reads canonical `cryoarm-manual/manual.md` and builds a single self-contained
HTML file at `dist/cryoarm-manual/index.html` with zero external CDN dependencies.
"""
from __future__ import annotations

import hashlib
import html
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

from markdown_it import MarkdownIt

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / "manual.md"
OUTPUT = ROOT.parent / "dist" / "cryoarm-manual" / "index.html"

PART_SHORT_LABELS = {
    "Part I": "Part I. 起動と Atlas",
    "Part II": "Part II. Grid Load・Square Map",
    "Part III": "Part III. Low Dose・beam・slit・Z",
    "Part IV": "Part IV. Screening・撮影点",
    "Part V": "Part V. Coma/Stig・Dose・Camera",
    "Part VI": "Part VI. Final Data Collection",
}

SVG_ICONS = {
    "sidebar": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/></svg>',
    "search": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>',
    "calc": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="16" height="20" x="4" y="2" rx="2"/><line x1="8" x2="16" y1="6" y2="6"/><line x1="16" x2="16" y1="14" y2="18"/><path d="M16 10h.01"/><path d="M12 10h.01"/><path d="M8 10h.01"/><path d="M12 14h.01"/><path d="M8 14h.01"/><path d="M12 18h.01"/><path d="M8 18h.01"/></svg>',
    "print": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><path d="M6 9V3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v6"/><rect x="6" y="14" width="12" height="8" rx="1"/></svg>',
    "ext": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>',
    "close": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>',
    "reset": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>',
    "check": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
    "info": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>',
    "warn": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
    "up": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m18 15-6-6-6 6"/></svg>',
    "down": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>',
    "home": '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>',
}


def split_frontmatter(text: str) -> tuple[dict[str, str], str]:
    meta: dict[str, str] = {}
    if not text.startswith("---\n"):
        return meta, text
    end = text.find("\n---\n", 4)
    if end == -1:
        return meta, text
    front = text[4:end]
    body = text[end + 5 :]
    for line in front.splitlines():
        if ":" in line and not line.startswith(" ") and not line.startswith("-"):
            k, v = line.split(":", 1)
            meta[k.strip()] = v.strip()
    return meta, body


def slug(text: str, used: set[str], fallback: str) -> str:
    s = re.sub(r"<[^>]+>", "", text)
    s = re.sub(r"[^0-9A-Za-zぁ-んァ-ヶ一-龠々ー]+", "-", s).strip("-").lower()
    if not s:
        s = fallback
    base = s
    n = 2
    while s in used:
        s = f"{base}-{n}"
        n += 1
    used.add(s)
    return s


def resolve_part_group_label(h1_text: str) -> str:
    m = re.match(r"^(Part\s+[IVX]+)", h1_text.strip())
    if m and m.group(1) in PART_SHORT_LABELS:
        return PART_SHORT_LABELS[m.group(1)]
    return h1_text.strip()


def enhance_article_html(raw_html: str) -> str:
    """
    Enhances rendered Markdown HTML with T3 semantic structure without altering
    any canonical Markdown text.
    """
    # 1. Remove the top document title <h1> (rendered in Hero card)
    out = re.sub(
        r"^\s*<h1[^>]*>CryoARM 撮影一気通貫マニュアル</h1>\s*",
        "",
        raw_html,
        count=1,
    )

    # 2. Wrap tables in responsive container
    out = re.sub(r"(<table\b[^>]*>.*?</table>)", r'<div class="t3-table-wrap">\1</div>', out, flags=re.S)

    # 3. Wrap <pre> code blocks with copy button
    out = re.sub(
        r"(<pre\b[^>]*>.*?</pre>)",
        r'<div class="t3-code-block"><button type="button" class="t3-code-copy" data-copy-code>コピー</button>\1</div>',
        out,
        flags=re.S,
    )

    # 4. Split by Part <h1> dividers and <h2> sections to wrap cleanly
    # First, convert Part <h1> elements into structured dividers
    def repl_part_h1(match: re.Match[str]) -> str:
        hid = match.group(1)
        inner = match.group(2).strip()
        m = re.match(r"^(Part\s+[IVX]+)\.\s*(.+)$", inner)
        if m:
            part_badge = m.group(1).upper()
            part_title = m.group(2)
        else:
            part_badge = "PART"
            part_title = inner
        return (
            f'<div class="t3-part-divider" id="{hid}" data-part-heading="{html.escape(inner)}">'
            f'<span class="t3-part-badge">{part_badge}</span>'
            f'<div class="t3-part-title">{part_title}</div>'
            f"</div>"
        )

    out = re.sub(r'<h1 id="([^"]+)">(.*?)</h1>', repl_part_h1, out, flags=re.S)

    # 5. Group each <h2> and its content into <section class="manual-section" ...>
    # Split on <h2 id="...">, <div class="t3-part-divider", or <hr>
    token_pattern = re.compile(
        r'(<h2 id="[^"]+">.*?</h2>|<div class="t3-part-divider"[^>]*>.*?</div>|<hr\s*/?>)',
        flags=re.S,
    )
    parts = token_pattern.split(out)

    rebuilt: list[str] = []
    current_sec_id: str | None = None
    current_sec_num: str | None = None
    current_sec_title: str = ""
    current_buf: list[str] = []

    def flush_section() -> None:
        nonlocal current_sec_id, current_sec_num, current_sec_title, current_buf
        if current_sec_id is None:
            if current_buf:
                rebuilt.append("".join(current_buf))
                current_buf = []
            return
        body_html = "".join(current_buf)
        body_html = apply_semantic_callouts(body_html, current_sec_title)
        sec_attr = f' data-section-num="{current_sec_num}"' if current_sec_num else ""
        rebuilt.append(
            f'<section class="manual-section" id="sec-wrap-{current_sec_id}" data-section-id="{current_sec_id}"{sec_attr}>'
            f"{body_html}</section>"
        )
        current_sec_id = None
        current_sec_num = None
        current_sec_title = ""
        current_buf = []

    for chunk in parts:
        if not chunk:
            continue
        m_h2 = re.match(r'^<h2 id="([^"]+)">(.*?)</h2>$', chunk, flags=re.S)
        if m_h2:
            flush_section()
            hid = m_h2.group(1)
            raw_title = m_h2.group(2)
            plain_title = re.sub(r"<[^>]+>", "", raw_title).strip()
            m_num = re.match(r"^(\d+)\.\s*(.+)$", raw_title)
            if m_num:
                sec_num = m_num.group(1)
                display_title = f'<span class="sec-num-badge">§{sec_num}</span><span class="sec-title-text">{m_num.group(2)}</span>'
                check_html = (
                    f'<button type="button" class="sec-check-pill" data-sec-check="{hid}" aria-pressed="false" title="この手順を完了として記録">'
                    f'<span class="sec-check-box">{SVG_ICONS["check"]}</span>'
                    f'<span class="sec-check-label">完了</span>'
                    f"</button>"
                )
            else:
                sec_num = None
                display_title = f'<span class="sec-title-text">{raw_title}</span>'
                check_html = ""

            header_html = (
                f'<div class="sec-header">'
                f'<h2 id="{hid}" class="sec-h2">{display_title}'
                f'<a class="sec-anchor" href="#{hid}" aria-label="このセクションへのリンク">#</a></h2>'
                f"{check_html}"
                f"</div>"
            )
            current_sec_id = hid
            current_sec_num = sec_num
            current_sec_title = plain_title
            current_buf.append(header_html)
        elif chunk.startswith('<div class="t3-part-divider"') or re.match(r"^<hr\s*/?>$", chunk.strip()):
            flush_section()
            if chunk.startswith('<div class="t3-part-divider"'):
                rebuilt.append(chunk)
            else:
                rebuilt.append('<div class="t3-section-sep" aria-hidden="true"></div>')
        else:
            current_buf.append(chunk)

    flush_section()
    return "\n".join(rebuilt)


def apply_semantic_callouts(section_html: str, section_title: str) -> str:
    """
    Wraps key operational notes (操作を止める場面, AF failed, 2026-12-08 現場教示)
    in crisp T3 callout cards while preserving canonical Markdown text verbatim.
    """
    # A. §3 操作を止める場面 -> wrap body after .sec-header in a warning callout
    if "操作を止める場面" in section_title:
        m = re.match(r'^(<div class="sec-header">.*?</div>)(.*)$', section_html, flags=re.S)
        if m:
            head, rest = m.group(1), m.group(2).strip()
            if rest:
                return (
                    f"{head}"
                    f'<div class="t3-callout t3-callout-warn">'
                    f'<div class="t3-callout-head">{SVG_ICONS["warn"]}<span>停止基準 — 異常時は先へ進まない</span></div>'
                    f'<div class="t3-callout-body">{rest}</div>'
                    f"</div>"
                )

    # B. <h3>AF failed ...</h3> block -> wrap h3 + following paragraphs until next h3/end
    af_pattern = re.compile(
        r'(<h3 id="[^"]+">[^<]*AF failed[^<]*</h3>)(.*?)(?=<h3\b|$)',
        flags=re.S,
    )

    def repl_af(m: re.Match[str]) -> str:
        h3_html = m.group(1)
        body_part = m.group(2).strip()
        return (
            f'<div class="t3-callout t3-callout-warn t3-callout-block">'
            f'<div class="t3-callout-head">{SVG_ICONS["warn"]}<span>トラブルシューティング・現場教示</span></div>'
            f"{h3_html}"
            f'<div class="t3-callout-body">{body_part}</div>'
            f"</div>"
        )

    section_html = af_pattern.sub(repl_af, section_html)

    # C. Standalone <p> mentioning 2026-12-08 (outside already-wrapped AF failed callout)
    # Split around callout blocks so we don't double-wrap
    callout_split = re.split(r'(<div class="t3-callout\b.*?</div>\s*</div>)', section_html, flags=re.S)
    for idx, piece in enumerate(callout_split):
        if piece.startswith('<div class="t3-callout'):
            continue

        def repl_2026_p(pm: re.Match[str]) -> str:
            p_html = pm.group(0)
            label = "2026-12-08 現場メモ" if "現場メモ" in p_html else "2026-12-08 現場教示"
            return (
                f'<div class="t3-callout t3-callout-info">'
                f'<div class="t3-callout-head">{SVG_ICONS["info"]}<span>{label}</span></div>'
                f'<div class="t3-callout-body">{p_html}</div>'
                f"</div>"
            )

        callout_split[idx] = re.sub(
            r"<p>(?:(?!</p>).)*2026-12-08(?:(?!</p>).)*</p>",
            repl_2026_p,
            piece,
            flags=re.S,
        )

    return "".join(callout_split)


def build_toc_html(groups: list[dict]) -> str:
    blocks: list[str] = []
    for g in groups:
        if not g["items"]:
            continue
        items_html: list[str] = []
        for item in g["items"]:
            level = item["level"]
            hid = item["id"]
            title = item["title"]
            sec_num = item.get("sec_num")
            if level == 2 and sec_num:
                short_title = re.sub(r"^\d+\.\s*", "", title)
                items_html.append(
                    f'<a class="t3-nav-item toc-link level-2" href="#{hid}" '
                    f'data-toc-id="{hid}" data-title="{html.escape(title.lower())}">'
                    f'<span class="toc-check-dot" data-toc-check="{hid}" aria-hidden="true">{SVG_ICONS["check"]}</span>'
                    f'<span class="toc-sec-num">§{sec_num}</span>'
                    f'<span class="toc-label">{html.escape(short_title)}</span>'
                    f"</a>"
                )
            else:
                items_html.append(
                    f'<a class="t3-nav-item toc-link level-{level}" href="#{hid}" '
                    f'data-toc-id="{hid}" data-title="{html.escape(title.lower())}">'
                    f'<span class="toc-label">{html.escape(title)}</span>'
                    f"</a>"
                )
        blocks.append(
            f'<div class="toc-group" data-toc-group="{html.escape(g["key"])}">'
            f'<div class="t3-nav-group-label">{html.escape(g["label"])}</div>'
            f'<div class="t3-nav-list">{"".join(items_html)}</div>'
            f"</div>"
        )
    return "\n".join(blocks)


def build() -> None:
    source_text = SOURCE.read_text(encoding="utf-8")
    meta, body = split_frontmatter(source_text)
    digest = hashlib.sha256(source_text.encode("utf-8")).hexdigest()[:12]

    md = MarkdownIt("commonmark", {"html": True, "linkify": True, "typographer": False}).enable("table")
    tokens = md.parse(body)

    used: set[str] = set()
    heading_index = 0
    toc_groups: list[dict] = [{"key": "overview", "label": "概要", "items": []}]
    current_group = toc_groups[0]
    checklist_ids: list[str] = []
    seen_part_vi = False

    for i, tok in enumerate(tokens):
        if tok.type == "heading_open" and tok.tag in {"h1", "h2", "h3"}:
            heading_index += 1
            title_text = tokens[i + 1].content if i + 1 < len(tokens) else f"Section {heading_index}"
            hid = slug(title_text, used, f"section-{heading_index}")
            tok.attrSet("id", hid)

            if tok.tag == "h1":
                if title_text.strip().startswith("Part "):
                    label = resolve_part_group_label(title_text)
                    if title_text.strip().startswith("Part VI"):
                        seen_part_vi = True
                    current_group = {"key": hid, "label": label, "items": []}
                    toc_groups.append(current_group)
                continue

            if tok.tag == "h2":
                m_num = re.match(r"^(\d+)\.\s*", title_text.strip())
                sec_num = m_num.group(1) if m_num else None
                if sec_num and int(sec_num) >= 33 and current_group["key"] != "records":
                    current_group = {"key": "records", "label": "記録・根拠", "items": []}
                    toc_groups.append(current_group)
                if sec_num:
                    checklist_ids.append(hid)
                current_group["items"].append(
                    {"level": 2, "id": hid, "title": title_text.strip(), "sec_num": sec_num}
                )
            elif tok.tag == "h3":
                current_group["items"].append(
                    {"level": 3, "id": hid, "title": title_text.strip(), "sec_num": None}
                )
        elif tok.type == "hr" and seen_part_vi:
            # Section separator after Part VI precedes 記録・根拠
            pass

    raw_article = md.renderer.render(tokens, md.options, {})
    article_html = enhance_article_html(raw_article)
    toc_html = build_toc_html(toc_groups)
    total_sections = len(checklist_ids)

    title = meta.get("title", "CryoARM 撮影一気通貫マニュアル")
    status = meta.get("status", "draft")
    updated = meta.get("updated", "")
    basis = meta.get("basis", "")
    scope = meta.get("scope", "Sample 名登録から自動撮影開始後の初期確認まで")
    machine_scope = meta.get("machine_scope", "")
    source_pr = meta.get("source_pr", "Naoshi-Git/Git-dir#40")
    built = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")

    pr_url = "https://github.com/Naoshi-Git/Git-dir/pull/40"
    md_url = "https://github.com/Naoshi-Git/kon-lab/blob/main/cryoarm-manual/manual.md"

    checklist_ids_js = ",".join(f'"{cid}"' for cid in checklist_ids)

    page = f'''<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>{html.escape(title)} | Kon-Lab</title>
<script>
(function(){{
  try {{
    var mode = localStorage.getItem('konlab-theme') || 'system';
    var resolved = (mode === 'light' || mode === 'dark') ? mode
      : (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    document.documentElement.setAttribute('data-theme', resolved);
    document.documentElement.setAttribute('data-theme-mode', mode);
  }} catch (e) {{}}
}})();
</script>
<style>
/* ==========================================================================
   Kon-Lab Unified T3 Design System Tokens & Components (Self-Contained)
   ========================================================================== */
:root,
[data-theme="light"] {{
  --t3-bg: #ffffff;
  --t3-bg-subtle: #fafafa;
  --t3-sidebar-bg: #f7f7f8;
  --t3-surface: #ffffff;
  --t3-surface-muted: #f4f4f5;
  --t3-surface-hover: #f0f0f2;
  --t3-surface-active: #ffffff;
  --t3-border: #e4e4e7;
  --t3-border-strong: #d4d4d8;
  --t3-border-subtle: #f0f0f2;

  --t3-text: #18181b;
  --t3-text-secondary: #52525b;
  --t3-text-muted: #71717a;

  --t3-accent: #2563eb;
  --t3-accent-hover: #1d4ed8;
  --t3-accent-soft: rgba(37, 99, 235, 0.08);
  --t3-accent-ring: rgba(37, 99, 235, 0.25);

  --t3-success: #16a34a;
  --t3-success-soft: rgba(22, 163, 74, 0.1);
  --t3-warn: #d97706;
  --t3-warn-soft: rgba(217, 119, 6, 0.1);
  --t3-danger: #dc2626;
  --t3-danger-soft: rgba(220, 38, 38, 0.09);

  --t3-shadow-xs: 0 1px 2px rgba(0, 0, 0, 0.04);
  --t3-shadow-sm: 0 1px 3px rgba(0, 0, 0, 0.06), 0 1px 2px rgba(0, 0, 0, 0.03);
  --t3-shadow-md: 0 4px 12px rgba(0, 0, 0, 0.07), 0 1px 3px rgba(0, 0, 0, 0.04);
  --t3-shadow-lg: 0 12px 32px rgba(0, 0, 0, 0.10), 0 2px 6px rgba(0, 0, 0, 0.05);

  --t3-code-bg: #f1f1f4;
  --t3-backdrop: rgba(255, 255, 255, 0.84);
  --t3-overlay-bg: rgba(24, 24, 27, 0.36);
  --t3-mark-bg: rgba(250, 204, 21, 0.38);
  --t3-mark-active: rgba(249, 115, 22, 0.36);

  --t3-radius-sm: 6px;
  --t3-radius-md: 8px;
  --t3-radius-lg: 12px;
  --t3-radius-xl: 16px;
  --t3-radius-pill: 9999px;

  --t3-font-sans: "Inter", -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", "Segoe UI", sans-serif;
  --t3-font-mono: "SFMono-Regular", ui-monospace, Menlo, Monaco, Consolas, monospace;

  --t3-sidebar-w: 286px;
  --t3-topbar-h: 52px;
  color-scheme: light;
}}

[data-theme="dark"] {{
  --t3-bg: #0c0c0e;
  --t3-bg-subtle: #111114;
  --t3-sidebar-bg: #121215;
  --t3-surface: #18181c;
  --t3-surface-muted: #1e1e24;
  --t3-surface-hover: #25252c;
  --t3-surface-active: #27272f;
  --t3-border: #2a2a32;
  --t3-border-strong: #3a3a45;
  --t3-border-subtle: #202027;

  --t3-text: #f4f4f5;
  --t3-text-secondary: #a1a1aa;
  --t3-text-muted: #71717a;

  --t3-accent: #3b82f6;
  --t3-accent-hover: #60a5fa;
  --t3-accent-soft: rgba(59, 130, 246, 0.16);
  --t3-accent-ring: rgba(59, 130, 246, 0.35);

  --t3-success: #22c55e;
  --t3-success-soft: rgba(34, 197, 94, 0.14);
  --t3-warn: #f59e0b;
  --t3-warn-soft: rgba(245, 158, 11, 0.14);
  --t3-danger: #ef4444;
  --t3-danger-soft: rgba(239, 68, 68, 0.15);

  --t3-shadow-xs: 0 1px 2px rgba(0, 0, 0, 0.25);
  --t3-shadow-sm: 0 1px 3px rgba(0, 0, 0, 0.35), 0 1px 2px rgba(0, 0, 0, 0.2);
  --t3-shadow-md: 0 6px 18px rgba(0, 0, 0, 0.42);
  --t3-shadow-lg: 0 16px 36px rgba(0, 0, 0, 0.55);

  --t3-code-bg: #23232a;
  --t3-backdrop: rgba(12, 12, 14, 0.84);
  --t3-overlay-bg: rgba(0, 0, 0, 0.65);
  --t3-mark-bg: rgba(250, 204, 21, 0.26);
  --t3-mark-active: rgba(249, 115, 22, 0.45);

  color-scheme: dark;
}}

*, *::before, *::after {{ box-sizing: border-box; }}
html {{
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  text-rendering: optimizeLegibility;
}}
body {{
  margin: 0;
  background: var(--t3-bg);
  color: var(--t3-text);
  font-family: var(--t3-font-sans);
  font-size: 14px;
  line-height: 1.65;
  transition: background-color 0.15s ease, color 0.15s ease;
}}
button, input, select, textarea {{
  font-family: inherit;
  font-size: inherit;
  color: inherit;
}}
a {{ color: var(--t3-accent); text-decoration: none; }}
a:hover {{ text-decoration: underline; }}

code {{
  font-family: var(--t3-font-mono);
  font-size: 0.87em;
  background: var(--t3-code-bg);
  padding: 2px 6px;
  border-radius: 5px;
  overflow-wrap: anywhere;
}}
pre {{
  margin: 0;
  overflow-x: auto;
  background: var(--t3-code-bg);
  padding: 14px 16px;
  border-radius: var(--t3-radius-md);
  border: 1px solid var(--t3-border);
  font-family: var(--t3-font-mono);
  font-size: 12.5px;
  line-height: 1.55;
}}
pre code {{ background: transparent; padding: 0; font-size: inherit; }}

::-webkit-scrollbar {{ width: 7px; height: 7px; }}
::-webkit-scrollbar-track {{ background: transparent; }}
::-webkit-scrollbar-thumb {{ background: var(--t3-border-strong); border-radius: 99px; }}
::-webkit-scrollbar-thumb:hover {{ background: var(--t3-text-muted); }}

/* ==========================================================================
   App Shell
   ========================================================================== */
.t3-shell {{
  display: flex;
  height: 100vh;
  width: 100vw;
  overflow: hidden;
  background: var(--t3-bg);
}}

.t3-sidebar {{
  width: var(--t3-sidebar-w);
  min-width: var(--t3-sidebar-w);
  background: var(--t3-sidebar-bg);
  border-right: 1px solid var(--t3-border);
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
  transition: width 0.2s ease, min-width 0.2s ease, transform 0.2s ease;
  z-index: 40;
}}
.t3-sidebar.collapsed {{
  width: 0;
  min-width: 0;
  border-right-color: transparent;
}}

.t3-sidebar-header {{
  height: var(--t3-topbar-h);
  min-height: var(--t3-topbar-h);
  padding: 0 12px 0 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  border-bottom: 1px solid var(--t3-border-subtle);
}}

.t3-brand {{
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 700;
  font-size: 13.5px;
  letter-spacing: -0.01em;
  color: var(--t3-text);
  text-decoration: none;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}}
.t3-brand:hover {{ text-decoration: none; }}

.t3-brand-mark {{
  width: 22px;
  height: 22px;
  border-radius: 6px;
  background: var(--t3-text);
  color: var(--t3-bg);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 800;
  flex-shrink: 0;
}}

.t3-sidebar-top {{
  padding: 10px 10px 8px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  border-bottom: 1px solid var(--t3-border-subtle);
  background: var(--t3-sidebar-bg);
}}

.t3-sidebar-body {{
  flex: 1;
  overflow-y: auto;
  padding: 8px 10px 24px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}}

.t3-sidebar-footer {{
  padding: 10px 12px;
  border-top: 1px solid var(--t3-border);
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: var(--t3-sidebar-bg);
}}

.t3-main {{
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
  background: var(--t3-bg);
  position: relative;
}}

.t3-read-progress {{
  position: absolute;
  top: var(--t3-topbar-h);
  left: 0;
  height: 2px;
  width: 0;
  background: var(--t3-accent);
  z-index: 32;
  transition: width 0.08s linear;
  pointer-events: none;
}}

.t3-topbar {{
  height: var(--t3-topbar-h);
  min-height: var(--t3-topbar-h);
  padding: 0 14px;
  border-bottom: 1px solid var(--t3-border);
  background: var(--t3-backdrop);
  backdrop-filter: blur(12px);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  z-index: 30;
}}

.t3-topbar-left,
.t3-topbar-right {{
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}}

.t3-breadcrumb {{
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13.5px;
  color: var(--t3-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}}
.t3-breadcrumb a {{
  color: var(--t3-text-muted);
  font-weight: 500;
  text-decoration: none;
}}
.t3-breadcrumb a:hover {{ color: var(--t3-text); }}
.t3-breadcrumb-sep {{ color: var(--t3-border-strong); user-select: none; }}
.t3-breadcrumb-current {{ color: var(--t3-text); font-weight: 600; }}

/* ==========================================================================
   Search Box & Match Navigation
   ========================================================================== */
.t3-search-wrap {{
  position: relative;
  display: flex;
  align-items: center;
}}
.t3-search-wrap > svg {{
  position: absolute;
  left: 10px;
  width: 14px;
  height: 14px;
  color: var(--t3-text-muted);
  pointer-events: none;
}}
.t3-search-input {{
  width: 100%;
  height: 34px;
  padding: 0 32px 0 30px;
  border-radius: var(--t3-radius-md);
  border: 1px solid var(--t3-border);
  background: var(--t3-surface);
  color: var(--t3-text);
  font-size: 13px;
  outline: none;
  transition: border-color 0.15s, box-shadow 0.15s;
}}
.t3-search-input:focus {{
  border-color: var(--t3-accent);
  box-shadow: 0 0 0 3px var(--t3-accent-ring);
}}
.t3-search-input::placeholder {{ color: var(--t3-text-muted); }}
.t3-search-wrap .t3-kbd {{
  position: absolute;
  right: 7px;
  pointer-events: none;
}}
.t3-search-clear {{
  position: absolute;
  right: 6px;
  width: 22px;
  height: 22px;
  border-radius: 5px;
  border: none;
  background: transparent;
  color: var(--t3-text-muted);
  cursor: pointer;
  display: none;
  align-items: center;
  justify-content: center;
  padding: 0;
}}
.t3-search-clear:hover {{ background: var(--t3-surface-hover); color: var(--t3-text); }}
.t3-search-clear svg {{ width: 13px; height: 13px; }}
.t3-search-wrap.has-query .t3-kbd {{ display: none; }}
.t3-search-wrap.has-query .t3-search-clear {{ display: inline-flex; }}

.t3-search-meta {{
  display: none;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 4px 6px;
  border-radius: var(--t3-radius-sm);
  background: var(--t3-surface);
  border: 1px solid var(--t3-border);
  font-size: 11.5px;
  color: var(--t3-text-secondary);
}}
.t3-search-meta.visible {{ display: flex; }}
.t3-search-nav {{ display: inline-flex; align-items: center; gap: 2px; }}
.t3-search-nav button {{
  width: 22px;
  height: 22px;
  border-radius: 5px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--t3-text-secondary);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
}}
.t3-search-nav button:hover {{ background: var(--t3-surface-hover); color: var(--t3-text); }}
.t3-search-nav button svg {{ width: 13px; height: 13px; }}

/* ==========================================================================
   Sidebar Navigation & Progress
   ========================================================================== */
.t3-nav-group-label {{
  font-size: 11px;
  font-weight: 600;
  color: var(--t3-text-muted);
  padding: 4px 8px 3px;
  letter-spacing: 0.01em;
}}
.t3-nav-list {{
  display: flex;
  flex-direction: column;
  gap: 1.5px;
}}
.t3-nav-item {{
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 6px 8px;
  border-radius: var(--t3-radius-md);
  color: var(--t3-text-secondary);
  font-size: 12.5px;
  font-weight: 500;
  text-decoration: none;
  border: 1px solid transparent;
  background: transparent;
  cursor: pointer;
  width: 100%;
  text-align: left;
  line-height: 1.35;
  transition: background-color 0.12s, color 0.12s, box-shadow 0.12s, border-color 0.12s;
}}
.t3-nav-item:hover {{
  background: var(--t3-surface-hover);
  color: var(--t3-text);
  text-decoration: none;
}}
.t3-nav-item.active {{
  background: var(--t3-surface-active);
  color: var(--t3-text);
  font-weight: 600;
  border-color: var(--t3-border);
  box-shadow: var(--t3-shadow-xs);
}}
.t3-nav-item.level-3 {{
  padding-left: 28px;
  font-size: 12px;
  color: var(--t3-text-muted);
}}
.t3-nav-item.level-3.active {{
  color: var(--t3-text);
}}
.toc-sec-num {{
  font-family: var(--t3-font-mono);
  font-size: 11px;
  color: var(--t3-text-muted);
  flex-shrink: 0;
  min-width: 22px;
}}
.toc-label {{
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}}
.toc-check-dot {{
  width: 15px;
  height: 15px;
  border-radius: 50%;
  border: 1.5px solid var(--t3-border-strong);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  color: transparent;
  transition: background-color 0.14s, border-color 0.14s, color 0.14s;
}}
.toc-check-dot svg {{ width: 9px; height: 9px; }}
.t3-nav-item.completed .toc-check-dot {{
  background: var(--t3-success);
  border-color: var(--t3-success);
  color: #ffffff;
}}
.t3-nav-item.completed .toc-label {{
  color: var(--t3-text-muted);
}}
.t3-nav-item.completed.active .toc-label {{
  color: var(--t3-text);
}}

.t3-progress-box {{
  display: flex;
  flex-direction: column;
  gap: 6px;
}}
.t3-progress-head {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
}}
.t3-progress-title {{ font-weight: 600; color: var(--t3-text); }}
.t3-progress-count {{
  font-family: var(--t3-font-mono);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--t3-text-secondary);
}}
.t3-progress-bar {{
  height: 6px;
  width: 100%;
  border-radius: 99px;
  background: var(--t3-border);
  overflow: hidden;
}}
.t3-progress-fill {{
  height: 100%;
  width: 0;
  border-radius: 99px;
  background: var(--t3-success);
  transition: width 0.25s cubic-bezier(0.22, 1, 0.36, 1);
}}
.t3-sidebar-footer-actions {{
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}}

/* Topbar Progress Pill */
.topbar-progress-pill {{
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 30px;
  padding: 0 10px;
  border-radius: var(--t3-radius-pill);
  border: 1px solid var(--t3-border);
  background: var(--t3-surface-muted);
  font-size: 12px;
  font-weight: 600;
  color: var(--t3-text-secondary);
  white-space: nowrap;
}}
.topbar-progress-mini {{
  width: 44px;
  height: 5px;
  border-radius: 99px;
  background: var(--t3-border-strong);
  overflow: hidden;
}}
.topbar-progress-mini > span {{
  display: block;
  height: 100%;
  width: 0;
  background: var(--t3-success);
  transition: width 0.25s ease;
}}

/* ==========================================================================
   Buttons, Badges, Kbd, Steppers, Segmented Controls
   ========================================================================== */
.t3-btn {{
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 32px;
  padding: 0 11px;
  border-radius: var(--t3-radius-md);
  border: 1px solid var(--t3-border);
  background: var(--t3-surface);
  color: var(--t3-text);
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  text-decoration: none;
  box-shadow: var(--t3-shadow-xs);
  transition: background-color 0.12s, border-color 0.12s, color 0.12s;
}}
.t3-btn:hover:not(:disabled) {{
  background: var(--t3-surface-hover);
  border-color: var(--t3-border-strong);
  text-decoration: none;
}}
.t3-btn svg {{ width: 14px; height: 14px; flex-shrink: 0; }}
.t3-btn-sm {{ height: 28px; padding: 0 9px; font-size: 12px; border-radius: 7px; }}
.t3-btn-ghost {{
  background: transparent;
  border-color: transparent;
  box-shadow: none;
  color: var(--t3-text-secondary);
}}
.t3-btn-ghost:hover:not(:disabled) {{
  background: var(--t3-surface-hover);
  border-color: transparent;
  color: var(--t3-text);
}}
.t3-btn-accent {{
  background: var(--t3-accent-soft);
  border-color: transparent;
  color: var(--t3-accent);
  box-shadow: none;
  font-weight: 600;
}}
.t3-btn-accent:hover:not(:disabled) {{
  background: var(--t3-accent);
  color: #ffffff;
}}

.t3-icon-btn {{
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border-radius: var(--t3-radius-md);
  border: 1px solid transparent;
  background: transparent;
  color: var(--t3-text-secondary);
  cursor: pointer;
  transition: background-color 0.12s, color 0.12s;
}}
.t3-icon-btn:hover {{ background: var(--t3-surface-hover); color: var(--t3-text); }}
.t3-icon-btn svg {{ width: 16px; height: 16px; }}

.t3-kbd {{
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 5px;
  border-radius: 5px;
  border: 1px solid var(--t3-border);
  background: var(--t3-surface-muted);
  color: var(--t3-text-muted);
  font-family: var(--t3-font-mono);
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
  box-shadow: 0 1px 0 var(--t3-border);
}}

.t3-badge {{
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: var(--t3-radius-pill);
  font-size: 11.5px;
  font-weight: 600;
  border: 1px solid var(--t3-border);
  background: var(--t3-surface-muted);
  color: var(--t3-text-secondary);
  white-space: nowrap;
}}
.t3-badge-accent {{ background: var(--t3-accent-soft); border-color: transparent; color: var(--t3-accent); }}
.t3-badge-success {{ background: var(--t3-success-soft); border-color: transparent; color: var(--t3-success); }}
.t3-badge-warn {{ background: var(--t3-warn-soft); border-color: transparent; color: var(--t3-warn); }}

.t3-segmented {{
  display: inline-flex;
  align-items: center;
  padding: 3px;
  border-radius: 9px;
  background: var(--t3-surface-muted);
  border: 1px solid var(--t3-border-subtle);
  gap: 2px;
  width: 100%;
}}
.t3-seg-btn {{
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border-radius: 6px;
  border: none;
  background: transparent;
  color: var(--t3-text-secondary);
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.14s, color 0.14s, box-shadow 0.14s;
}}
.t3-seg-btn:hover {{ color: var(--t3-text); }}
.t3-seg-btn.active {{
  background: var(--t3-surface-active);
  color: var(--t3-text);
  font-weight: 600;
  box-shadow: var(--t3-shadow-xs);
}}

.t3-stepper-wrap {{
  display: inline-flex;
  align-items: center;
  gap: 7px;
}}
.t3-stepper {{
  display: inline-flex;
  align-items: center;
  height: 32px;
  border-radius: var(--t3-radius-md);
  border: 1px solid var(--t3-border);
  background: var(--t3-surface);
  overflow: hidden;
  box-shadow: var(--t3-shadow-xs);
}}
.t3-stepper-btn {{
  width: 30px;
  height: 100%;
  border: none;
  background: transparent;
  color: var(--t3-text-secondary);
  font-size: 15px;
  font-weight: 500;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background-color 0.1s, color 0.1s;
}}
.t3-stepper-btn:hover {{ background: var(--t3-surface-hover); color: var(--t3-text); }}
.t3-stepper input[type="number"] {{
  width: 66px;
  height: 100%;
  border: none;
  background: transparent;
  text-align: center;
  font-size: 13px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  outline: none;
  -moz-appearance: textfield;
}}
.t3-stepper input[type="number"]::-webkit-outer-spin-button,
.t3-stepper input[type="number"]::-webkit-inner-spin-button {{
  -webkit-appearance: none;
  margin: 0;
}}
.t3-stepper-unit {{ font-size: 12px; color: var(--t3-text-muted); }}

/* ==========================================================================
   Main Scrollable Document Container
   ========================================================================== */
.t3-content-scroll {{
  flex: 1;
  overflow-y: auto;
  scroll-behavior: smooth;
  background: var(--t3-bg-subtle);
}}

.manual-container {{
  max-width: 860px;
  margin: 0 auto;
  padding: 24px 28px 88px;
}}

/* Hero Card */
.hero-card {{
  background: var(--t3-surface);
  border: 1px solid var(--t3-border);
  border-radius: var(--t3-radius-xl);
  padding: 24px 26px;
  box-shadow: var(--t3-shadow-xs);
  margin-bottom: 20px;
}}
.hero-top {{
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 10px;
}}
.hero-card h1 {{
  margin: 0 0 8px;
  font-size: clamp(22px, 3.2vw, 30px);
  line-height: 1.25;
  letter-spacing: -0.02em;
  color: var(--t3-text);
}}
.hero-lead {{
  margin: 0 0 18px;
  font-size: 14px;
  color: var(--t3-text-secondary);
}}
.meta-grid {{
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}}
.meta-item {{
  background: var(--t3-bg-subtle);
  border: 1px solid var(--t3-border);
  border-radius: var(--t3-radius-md);
  padding: 9px 11px;
}}
.meta-k {{
  display: block;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--t3-text-muted);
  text-transform: uppercase;
}}
.meta-v {{
  display: block;
  margin-top: 2px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--t3-text);
  overflow-wrap: anywhere;
}}
.meta-v.mono {{ font-family: var(--t3-font-mono); font-size: 12px; }}

.hero-links {{
  margin-top: 12px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--t3-text-muted);
}}
.hero-links a {{
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--t3-text-secondary);
  font-weight: 500;
}}
.hero-links a:hover {{ color: var(--t3-accent); }}
.hero-links svg {{ width: 12px; height: 12px; }}

.hero-notice {{
  margin-top: 14px;
  padding: 10px 13px;
  border-radius: var(--t3-radius-md);
  border: 1px solid var(--t3-border);
  border-left: 3px solid var(--t3-warn);
  background: var(--t3-warn-soft);
  font-size: 12.5px;
  color: var(--t3-text);
  line-height: 1.5;
}}

/* ==========================================================================
   Manual Article Typography & T3 Semantic Enhancements
   ========================================================================== */
article.manual-article {{
  background: var(--t3-surface);
  border: 1px solid var(--t3-border);
  border-radius: var(--t3-radius-xl);
  padding: 28px clamp(20px, 4.5vw, 44px);
  box-shadow: var(--t3-shadow-xs);
}}

.t3-part-divider {{
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 40px 0 18px;
  padding: 12px 14px;
  border-radius: var(--t3-radius-lg);
  background: var(--t3-bg-subtle);
  border: 1px solid var(--t3-border);
  scroll-margin-top: 16px;
}}
.t3-part-badge {{
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 3px 9px;
  border-radius: var(--t3-radius-pill);
  background: var(--t3-accent);
  color: #ffffff;
  font-family: var(--t3-font-mono);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  flex-shrink: 0;
}}
.t3-part-title {{
  font-size: 16px;
  font-weight: 700;
  color: var(--t3-text);
  letter-spacing: -0.01em;
}}

.t3-section-sep {{
  height: 1px;
  background: var(--t3-border);
  margin: 28px 0;
}}

.manual-section {{
  padding: 18px 0;
  border-top: 1px solid var(--t3-border-subtle);
  transition: opacity 0.15s ease;
}}
.manual-section:first-child,
.t3-part-divider + .manual-section,
.t3-section-sep + .manual-section {{
  border-top: none;
  padding-top: 8px;
}}
.manual-section.is-completed .sec-num-badge {{
  background: var(--t3-success-soft);
  color: var(--t3-success);
  border-color: transparent;
}}

.sec-header {{
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}}
.sec-h2 {{
  margin: 0;
  font-size: 19px;
  line-height: 1.35;
  font-weight: 700;
  letter-spacing: -0.015em;
  color: var(--t3-text);
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  scroll-margin-top: 18px;
}}
.sec-num-badge {{
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 2px 8px;
  border-radius: 6px;
  background: var(--t3-surface-muted);
  border: 1px solid var(--t3-border);
  color: var(--t3-text-secondary);
  font-family: var(--t3-font-mono);
  font-size: 12px;
  font-weight: 700;
  flex-shrink: 0;
}}
.sec-anchor {{
  color: var(--t3-text-muted);
  font-weight: 500;
  font-size: 15px;
  opacity: 0;
  transition: opacity 0.12s, color 0.12s;
  text-decoration: none;
}}
.sec-header:hover .sec-anchor,
.sec-anchor:focus {{ opacity: 1; }}
.sec-anchor:hover {{ color: var(--t3-accent); text-decoration: none; }}

.sec-check-pill {{
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px 0 7px;
  border-radius: var(--t3-radius-pill);
  border: 1px solid var(--t3-border);
  background: var(--t3-surface);
  color: var(--t3-text-secondary);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  flex-shrink: 0;
  box-shadow: var(--t3-shadow-xs);
  transition: background-color 0.14s, border-color 0.14s, color 0.14s;
}}
.sec-check-pill:hover {{
  background: var(--t3-surface-hover);
  border-color: var(--t3-border-strong);
  color: var(--t3-text);
}}
.sec-check-box {{
  width: 16px;
  height: 16px;
  border-radius: 50%;
  border: 1.5px solid var(--t3-border-strong);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: transparent;
  transition: background-color 0.14s, border-color 0.14s, color 0.14s;
}}
.sec-check-box svg {{ width: 10px; height: 10px; }}
.sec-check-pill[aria-pressed="true"] {{
  background: var(--t3-success-soft);
  border-color: transparent;
  color: var(--t3-success);
  box-shadow: none;
}}
.sec-check-pill[aria-pressed="true"] .sec-check-box {{
  background: var(--t3-success);
  border-color: var(--t3-success);
  color: #ffffff;
}}

article.manual-article h3 {{
  font-size: 15.5px;
  font-weight: 700;
  margin: 20px 0 8px;
  color: var(--t3-text);
  scroll-margin-top: 18px;
}}
article.manual-article p {{
  margin: 0 0 12px;
  font-size: 14.5px;
  line-height: 1.78;
  color: var(--t3-text);
}}
article.manual-article p:last-child {{ margin-bottom: 0; }}
article.manual-article ul,
article.manual-article ol {{
  margin: 0 0 14px;
  padding-left: 1.5em;
  font-size: 14.5px;
  line-height: 1.75;
}}
article.manual-article li {{ margin: 4px 0; }}
article.manual-article strong {{ font-weight: 700; color: var(--t3-text); }}
article.manual-article blockquote {{
  margin: 14px 0;
  padding: 12px 16px;
  border-left: 3px solid var(--t3-accent);
  background: var(--t3-accent-soft);
  border-radius: 0 var(--t3-radius-md) var(--t3-radius-md) 0;
}}

/* Semantic Callout Cards */
.t3-callout {{
  margin: 14px 0;
  padding: 13px 15px;
  border-radius: var(--t3-radius-lg);
  border: 1px solid var(--t3-border);
  border-left-width: 3.5px;
  background: var(--t3-bg-subtle);
}}
.t3-callout-info {{
  border-left-color: var(--t3-accent);
  background: var(--t3-accent-soft);
  border-color: color-mix(in srgb, var(--t3-accent) 22%, var(--t3-border));
  border-left-color: var(--t3-accent);
}}
.t3-callout-warn {{
  border-left-color: var(--t3-warn);
  background: var(--t3-warn-soft);
  border-color: color-mix(in srgb, var(--t3-warn) 26%, var(--t3-border));
  border-left-color: var(--t3-warn);
}}
.t3-callout-head {{
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 700;
  margin-bottom: 6px;
}}
.t3-callout-head svg {{ width: 14px; height: 14px; flex-shrink: 0; }}
.t3-callout-info .t3-callout-head {{ color: var(--t3-accent); }}
.t3-callout-warn .t3-callout-head {{ color: var(--t3-warn); }}
.t3-callout-block h3 {{ margin-top: 2px !important; }}
.t3-callout-body p {{ font-size: 14px !important; }}

/* Responsive Tables & Code Blocks */
.t3-table-wrap {{
  overflow-x: auto;
  margin: 14px 0 18px;
  border: 1px solid var(--t3-border);
  border-radius: var(--t3-radius-md);
}}
.t3-table-wrap table {{
  width: 100%;
  border-collapse: collapse;
  font-size: 13.5px;
}}
.t3-table-wrap th,
.t3-table-wrap td {{
  text-align: left;
  padding: 9px 12px;
  border-bottom: 1px solid var(--t3-border);
  vertical-align: top;
}}
.t3-table-wrap th {{
  background: var(--t3-surface-muted);
  font-weight: 600;
  color: var(--t3-text);
}}
.t3-table-wrap tr:last-child td {{ border-bottom: none; }}

.t3-code-block {{
  position: relative;
  margin: 14px 0;
}}
.t3-code-copy {{
  position: absolute;
  top: 8px;
  right: 8px;
  height: 24px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--t3-border);
  background: var(--t3-surface);
  color: var(--t3-text-secondary);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}}
.t3-code-copy:hover {{ background: var(--t3-surface-hover); color: var(--t3-text); }}

mark.t3-search-mark {{
  background: var(--t3-mark-bg);
  color: inherit;
  border-radius: 3px;
  padding: 0 1px;
}}
mark.t3-search-mark.is-current {{
  background: var(--t3-mark-active);
  outline: 2px solid var(--t3-warn);
}}

/* Footer */
.manual-footer {{
  margin-top: 20px;
  padding: 14px 6px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--t3-text-muted);
}}
.manual-footer code {{ font-size: 11.5px; }}

/* ==========================================================================
   Lab Calculator Drawer (T3 Slide-Over Panel)
   ========================================================================== */
.t3-drawer-backdrop {{
  display: none;
  position: fixed;
  inset: 0;
  background: var(--t3-overlay-bg);
  z-index: 60;
}}
.t3-drawer-backdrop.open {{ display: block; }}

.t3-drawer {{
  position: fixed;
  top: 0;
  right: 0;
  bottom: 0;
  width: min(400px, 94vw);
  background: var(--t3-surface);
  border-left: 1px solid var(--t3-border);
  box-shadow: var(--t3-shadow-lg);
  z-index: 70;
  display: flex;
  flex-direction: column;
  transform: translateX(100%);
  transition: transform 0.22s cubic-bezier(0.22, 1, 0.36, 1);
}}
.t3-drawer.open {{ transform: translateX(0); }}

.t3-drawer-header {{
  height: var(--t3-topbar-h);
  min-height: var(--t3-topbar-h);
  padding: 0 14px 0 16px;
  border-bottom: 1px solid var(--t3-border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}}
.t3-drawer-title {{
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 700;
  color: var(--t3-text);
}}
.t3-drawer-title svg {{ width: 16px; height: 16px; color: var(--t3-accent); }}

.t3-drawer-body {{
  flex: 1;
  overflow-y: auto;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}}

.calc-card {{
  background: var(--t3-bg-subtle);
  border: 1px solid var(--t3-border);
  border-radius: var(--t3-radius-lg);
  overflow: hidden;
}}
.calc-row {{
  padding: 11px 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}}
.calc-row + .calc-row {{ border-top: 1px solid var(--t3-border-subtle); }}
.calc-label-group {{ display: flex; flex-direction: column; gap: 2px; }}
.calc-label {{ font-size: 13px; font-weight: 600; color: var(--t3-text); }}
.calc-sub {{ font-size: 11.5px; color: var(--t3-text-muted); }}

.calc-result-card {{
  background: var(--t3-surface);
  border: 1px solid var(--t3-border);
  border-radius: var(--t3-radius-lg);
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  box-shadow: var(--t3-shadow-xs);
}}
.calc-kpi-grid {{
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}}
.calc-kpi {{
  background: var(--t3-bg-subtle);
  border: 1px solid var(--t3-border);
  border-radius: var(--t3-radius-md);
  padding: 10px 12px;
}}
.calc-kpi.primary {{
  grid-column: 1 / -1;
  background: var(--t3-accent-soft);
  border-color: color-mix(in srgb, var(--t3-accent) 25%, var(--t3-border));
}}
.calc-kpi-k {{ font-size: 11px; font-weight: 600; color: var(--t3-text-muted); }}
.calc-kpi-v {{
  margin-top: 2px;
  font-family: var(--t3-font-mono);
  font-size: 20px;
  font-weight: 700;
  color: var(--t3-text);
  font-variant-numeric: tabular-nums;
}}
.calc-kpi.primary .calc-kpi-v {{ color: var(--t3-accent); font-size: 24px; }}

.defocus-seq {{
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  max-height: 190px;
  overflow-y: auto;
  padding-top: 4px;
}}
.defocus-chip {{
  font-family: var(--t3-font-mono);
  font-size: 11.5px;
  font-weight: 600;
  padding: 3px 7px;
  border-radius: 6px;
  background: var(--t3-surface-muted);
  border: 1px solid var(--t3-border);
  color: var(--t3-text);
}}
.calc-presets {{
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}}
.calc-note {{
  font-size: 11.5px;
  color: var(--t3-text-muted);
  line-height: 1.5;
  margin: 0;
}}

/* Toast */
.t3-toast-container {{
  position: fixed;
  bottom: 18px;
  right: 18px;
  z-index: 120;
  display: flex;
  flex-direction: column;
  gap: 8px;
  pointer-events: none;
}}
.t3-toast {{
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 9px 13px;
  border-radius: var(--t3-radius-lg);
  background: var(--t3-surface);
  border: 1px solid var(--t3-border);
  box-shadow: var(--t3-shadow-lg);
  color: var(--t3-text);
  font-size: 12.5px;
  font-weight: 500;
}}
.t3-toast-dot {{
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--t3-accent);
  flex-shrink: 0;
}}
.t3-toast[data-type="success"] .t3-toast-dot {{ background: var(--t3-success); }}
.t3-toast[data-type="warn"] .t3-toast-dot {{ background: var(--t3-warn); }}

/* Mobile Sidebar Drawer */
.t3-sidebar-backdrop {{
  display: none;
  position: fixed;
  inset: 0;
  background: var(--t3-overlay-bg);
  z-index: 35;
}}
.hidden {{ display: none !important; }}

@media (max-width: 860px) {{
  .t3-sidebar {{
    position: fixed;
    top: 0;
    left: 0;
    bottom: 0;
    width: min(306px, 86vw);
    min-width: 0;
    transform: translateX(-100%);
    box-shadow: var(--t3-shadow-lg);
  }}
  .t3-sidebar.mobile-open {{ transform: translateX(0); }}
  .t3-sidebar-backdrop.visible {{ display: block; }}
  .manual-container {{ padding: 16px 14px 68px; }}
  .meta-grid {{ grid-template-columns: repeat(2, minmax(0, 1fr)); }}
  .hide-md {{ display: none !important; }}
}}

@media (max-width: 560px) {{
  .hide-sm {{ display: none !important; }}
  .hero-card, article.manual-article {{ padding: 18px 16px; border-radius: var(--t3-radius-lg); }}
  .sec-h2 {{ font-size: 17px; }}
  .t3-part-title {{ font-size: 14.5px; }}
}}

/* ==========================================================================
   Print Stylesheet
   ========================================================================== */
@media print {{
  .t3-sidebar,
  .t3-sidebar-backdrop,
  .t3-topbar,
  .t3-read-progress,
  .t3-drawer,
  .t3-drawer-backdrop,
  .t3-toast-container,
  .sec-check-pill,
  .sec-anchor,
  .t3-code-copy,
  .hero-notice {{
    display: none !important;
  }}
  html, body, .t3-shell, .t3-main, .t3-content-scroll {{
    height: auto !important;
    width: auto !important;
    overflow: visible !important;
    display: block !important;
    background: #ffffff !important;
    color: #000000 !important;
  }}
  .manual-container {{
    max-width: none !important;
    padding: 0 !important;
  }}
  .hero-card, article.manual-article, .t3-part-divider, .t3-callout {{
    box-shadow: none !important;
    border-color: #cccccc !important;
    background: #ffffff !important;
  }}
  .sec-header, .t3-part-divider, h3 {{ break-after: avoid; page-break-after: avoid; }}
  a {{ color: #000000 !important; text-decoration: none !important; }}
}}
</style>
</head>
<body>
<div class="t3-shell">
  <div class="t3-sidebar-backdrop" id="sidebarBackdrop"></div>

  <aside class="t3-sidebar" id="sidebar" aria-label="目次ナビゲーション">
    <div class="t3-sidebar-header">
      <a class="t3-brand" href="../index.html" title="Kon-Lab トップへ戻る">
        <span class="t3-brand-mark">KL</span>
        <span>CryoARM マニュアル</span>
      </a>
      <button type="button" class="t3-icon-btn" data-t3-sidebar-toggle aria-label="サイドバーを閉じる" title="サイドバーを閉じる">
        {SVG_ICONS["sidebar"]}
      </button>
    </div>

    <div class="t3-sidebar-top">
      <div class="t3-search-wrap" id="searchWrap">
        {SVG_ICONS["search"]}
        <input id="manualSearch" class="t3-search-input" type="search" placeholder="目次・本文を検索…" autocomplete="off" aria-label="マニュアル内検索">
        <kbd class="t3-kbd">/</kbd>
        <button type="button" class="t3-search-clear" id="searchClear" aria-label="検索をクリア">{SVG_ICONS["close"]}</button>
      </div>
      <div class="t3-search-meta" id="searchMeta">
        <span id="searchCount">0 件一致</span>
        <div class="t3-search-nav">
          <button type="button" id="searchPrev" aria-label="前の一致箇所">{SVG_ICONS["up"]}</button>
          <button type="button" id="searchNext" aria-label="次の一致箇所">{SVG_ICONS["down"]}</button>
        </div>
      </div>
    </div>

    <nav class="t3-sidebar-body" id="tocNav">
      {toc_html}
    </nav>

    <div class="t3-sidebar-footer">
      <div class="t3-progress-box">
        <div class="t3-progress-head">
          <span class="t3-progress-title">操作チェックリスト</span>
          <span class="t3-progress-count" id="sidebarProgressCount">0 / {total_sections} 完了</span>
        </div>
        <div class="t3-progress-bar">
          <div class="t3-progress-fill" id="sidebarProgressFill"></div>
        </div>
      </div>
      <div class="t3-sidebar-footer-actions">
        <button type="button" class="t3-btn t3-btn-sm t3-btn-ghost" id="openCalcSidebar">
          {SVG_ICONS["calc"]}<span>現場計算ツール</span>
        </button>
        <button type="button" class="t3-btn t3-btn-sm t3-btn-ghost" id="resetProgressBtn" title="進捗をリセット">
          {SVG_ICONS["reset"]}<span>進捗をリセット</span>
        </button>
      </div>
    </div>
  </aside>

  <div class="t3-main">
    <div class="t3-read-progress" id="readProgress"></div>

    <header class="t3-topbar">
      <div class="t3-topbar-left">
        <button type="button" class="t3-icon-btn" data-t3-sidebar-toggle aria-label="サイドバー切替" title="サイドバー切替">
          {SVG_ICONS["sidebar"]}
        </button>
        <nav class="t3-breadcrumb" aria-label="パンくずリスト">
          <a href="../index.html">Kon-Lab</a>
          <span class="t3-breadcrumb-sep">/</span>
          <span class="t3-breadcrumb-current">CryoARM マニュアル</span>
        </nav>
      </div>

      <div class="t3-topbar-right">
        <div class="topbar-progress-pill hide-sm" title="操作チェックリスト進捗">
          <span id="topbarProgressCount">0 / {total_sections} 完了</span>
          <span class="topbar-progress-mini"><span id="topbarProgressFill"></span></span>
        </div>
        <button type="button" class="t3-btn t3-btn-sm t3-btn-accent" id="openCalcBtn">
          {SVG_ICONS["calc"]}<span class="hide-sm">計算ツール</span>
        </button>
        <a class="t3-btn t3-btn-sm hide-md" href="{md_url}" target="_blank" rel="noopener">
          <span>MD正本</span>{SVG_ICONS["ext"]}
        </a>
        <a class="t3-btn t3-btn-sm hide-md" href="{pr_url}" target="_blank" rel="noopener">
          <span>PR #40</span>{SVG_ICONS["ext"]}
        </a>
        <button type="button" class="t3-icon-btn hide-sm" id="printBtn" aria-label="印刷" title="印刷">
          {SVG_ICONS["print"]}
        </button>
        <button type="button" class="t3-icon-btn" data-t3-theme-toggle aria-label="テーマ切替" title="テーマ切替">
          <span data-theme-icon></span>
        </button>
      </div>
    </header>

    <div class="t3-content-scroll" id="contentScroll">
      <div class="manual-container">
        <section class="hero-card">
          <div class="hero-top">
            <span class="t3-badge t3-badge-accent">Cryo-EM SOP</span>
            <span class="t3-badge">{html.escape(status.upper())}</span>
            <span class="t3-badge">更新 {html.escape(updated)}</span>
          </div>
          <h1>{html.escape(title)}</h1>
          <p class="hero-lead">{html.escape(scope)}{(' — ' + html.escape(machine_scope)) if machine_scope else ''}</p>
          <div class="meta-grid">
            <div class="meta-item">
              <span class="meta-k">Updated</span>
              <span class="meta-v">{html.escape(updated or '-')}</span>
            </div>
            <div class="meta-item">
              <span class="meta-k">Basis</span>
              <span class="meta-v">{html.escape(basis or '-')}</span>
            </div>
            <div class="meta-item">
              <span class="meta-k">Source SHA-256</span>
              <span class="meta-v mono">{digest}</span>
            </div>
            <div class="meta-item">
              <span class="meta-k">Built (UTC)</span>
              <span class="meta-v mono">{built}</span>
            </div>
          </div>
          <div class="hero-links">
            <a href="{md_url}" target="_blank" rel="noopener">Markdown 正本 (manual.md) {SVG_ICONS["ext"]}</a>
            <span>·</span>
            <a href="{pr_url}" target="_blank" rel="noopener">レビュー元 ({html.escape(source_pr)}) {SVG_ICONS["ext"]}</a>
            <span>·</span>
            <a href="../index.html">{SVG_ICONS["home"]} Kon-Lab トップ</a>
          </div>
          <div class="hero-notice">
            <strong>公開範囲:</strong> このURLは GitHub Pages 上の公開サイトです。個人情報、認証情報、未公開研究データ、施設外秘情報は <code>manual.md</code> に記載しないでください。
          </div>
        </section>

        <article class="manual-article" id="manualArticle">
          {article_html}
        </article>

        <footer class="manual-footer">
          <div>Markdown is canonical · built <code>{built}</code> · SHA-256 <code>{digest}</code></div>
          <div><a href="{md_url}" target="_blank" rel="noopener">manual.md</a> · <a href="{pr_url}" target="_blank" rel="noopener">{html.escape(source_pr)}</a></div>
        </footer>
      </div>
    </div>
  </div>
</div>

<!-- Lab Calculator Drawer -->
<div class="t3-drawer-backdrop" id="calcBackdrop"></div>
<aside class="t3-drawer" id="calcDrawer" aria-label="現場計算ツール" aria-hidden="true">
  <div class="t3-drawer-header">
    <div class="t3-drawer-title">
      {SVG_ICONS["calc"]}
      <span>CryoARM 現場計算ツール</span>
    </div>
    <button type="button" class="t3-icon-btn" id="closeCalcBtn" aria-label="閉じる">
      {SVG_ICONS["close"]}
    </button>
  </div>

  <div class="t3-drawer-body">
    <div class="t3-segmented" role="tablist" aria-label="計算ツール切替">
      <button type="button" class="t3-seg-btn active" role="tab" aria-selected="true" data-calc-tab="defocus">Defocus Step</button>
      <button type="button" class="t3-seg-btn" role="tab" aria-selected="false" data-calc-tab="multishot">Multi-shot Movie</button>
    </div>

    <!-- Tab 1: Defocus Step Calculator -->
    <div id="calcTabDefocus" class="calc-pane">
      <div class="calc-card">
        <div class="calc-row">
          <div class="calc-label-group">
            <span class="calc-label">From</span>
            <span class="calc-sub">開始 Defocus</span>
          </div>
          <div class="t3-stepper-wrap">
            <div class="t3-stepper">
              <button type="button" class="t3-stepper-btn" data-step-target="dfFrom" data-step-delta="-0.1">−</button>
              <input id="dfFrom" type="number" step="0.1" value="-0.7">
              <button type="button" class="t3-stepper-btn" data-step-target="dfFrom" data-step-delta="0.1">+</button>
            </div>
            <span class="t3-stepper-unit">µm</span>
          </div>
        </div>
        <div class="calc-row">
          <div class="calc-label-group">
            <span class="calc-label">To</span>
            <span class="calc-sub">終了 Defocus</span>
          </div>
          <div class="t3-stepper-wrap">
            <div class="t3-stepper">
              <button type="button" class="t3-stepper-btn" data-step-target="dfTo" data-step-delta="-0.1">−</button>
              <input id="dfTo" type="number" step="0.1" value="-2.2">
              <button type="button" class="t3-stepper-btn" data-step-target="dfTo" data-step-delta="0.1">+</button>
            </div>
            <span class="t3-stepper-unit">µm</span>
          </div>
        </div>
        <div class="calc-row">
          <div class="calc-label-group">
            <span class="calc-label">Interval</span>
            <span class="calc-sub">刻み幅（正の値）</span>
          </div>
          <div class="t3-stepper-wrap">
            <div class="t3-stepper">
              <button type="button" class="t3-stepper-btn" data-step-target="dfStep" data-step-delta="-0.05">−</button>
              <input id="dfStep" type="number" step="0.05" min="0.01" value="0.1">
              <button type="button" class="t3-stepper-btn" data-step-target="dfStep" data-step-delta="0.05">+</button>
            </div>
            <span class="t3-stepper-unit">µm</span>
          </div>
        </div>
      </div>

      <div class="calc-result-card" style="margin-top:12px">
        <div class="calc-kpi-grid">
          <div class="calc-kpi primary">
            <div class="calc-kpi-k">Defocus Cycle Step数 — (|to − from| / interval) + 1</div>
            <div class="calc-kpi-v" id="dfStepsOut">16 steps</div>
          </div>
          <div class="calc-kpi">
            <div class="calc-kpi-k">幅 (|to − from|)</div>
            <div class="calc-kpi-v" id="dfSpanOut">1.50 µm</div>
          </div>
          <div class="calc-kpi">
            <div class="calc-kpi-k">割り切れ状態</div>
            <div class="calc-kpi-v" id="dfExactOut" style="font-size:14px">一致</div>
          </div>
        </div>
        <div>
          <div class="calc-kpi-k" style="margin-bottom:4px">Defocus シーケンス (µm)</div>
          <div class="defocus-seq" id="dfSeqOut"></div>
        </div>
      </div>
      <p class="calc-note" style="margin-top:10px">※ §29 準拠。両端を含めるため <code>(|to - from| / interval) + 1</code> で計算します。Defocus範囲は試料固有のため、初期表示例をそのまま既定値にしないでください。</p>
    </div>

    <!-- Tab 2: Multi-shot Movie Calculator -->
    <div id="calcTabMultishot" class="calc-pane hidden">
      <div class="calc-card">
        <div class="calc-row">
          <div class="calc-label-group">
            <span class="calc-label">Square数</span>
            <span class="calc-sub">撮影対象 Square</span>
          </div>
          <div class="t3-stepper-wrap">
            <div class="t3-stepper">
              <button type="button" class="t3-stepper-btn" data-step-target="msSquares" data-step-delta="-1">−</button>
              <input id="msSquares" type="number" step="1" min="1" value="20">
              <button type="button" class="t3-stepper-btn" data-step-target="msSquares" data-step-delta="1">+</button>
            </div>
            <span class="t3-stepper-unit">Sq</span>
          </div>
        </div>
        <div class="calc-row">
          <div class="calc-label-group">
            <span class="calc-label">平均 Group数 / Square</span>
            <span class="calc-sub">Combine Points 後</span>
          </div>
          <div class="t3-stepper-wrap">
            <div class="t3-stepper">
              <button type="button" class="t3-stepper-btn" data-step-target="msGroups" data-step-delta="-1">−</button>
              <input id="msGroups" type="number" step="1" min="1" value="8">
              <button type="button" class="t3-stepper-btn" data-step-target="msGroups" data-step-delta="1">+</button>
            </div>
            <span class="t3-stepper-unit">Grp</span>
          </div>
        </div>
        <div class="calc-row">
          <div class="calc-label-group">
            <span class="calc-label">Holes / Group</span>
            <span class="calc-sub">5×5 = 25, 3×3 = 9</span>
          </div>
          <div class="t3-stepper-wrap">
            <div class="t3-stepper">
              <button type="button" class="t3-stepper-btn" data-step-target="msHoles" data-step-delta="-1">−</button>
              <input id="msHoles" type="number" step="1" min="1" value="25">
              <button type="button" class="t3-stepper-btn" data-step-target="msHoles" data-step-delta="1">+</button>
            </div>
            <span class="t3-stepper-unit">Hole</span>
          </div>
        </div>
        <div class="calc-row">
          <div class="calc-label-group">
            <span class="calc-label">Shots / Hole</span>
            <span class="calc-sub">現行基準: 3 shots</span>
          </div>
          <div class="t3-stepper-wrap">
            <div class="t3-stepper">
              <button type="button" class="t3-stepper-btn" data-step-target="msShots" data-step-delta="-1">−</button>
              <input id="msShots" type="number" step="1" min="1" value="3">
              <button type="button" class="t3-stepper-btn" data-step-target="msShots" data-step-delta="1">+</button>
            </div>
            <span class="t3-stepper-unit">Shot</span>
          </div>
        </div>
        <div class="calc-row">
          <div class="calc-label-group">
            <span class="calc-label">撮影速度目安</span>
            <span class="calc-sub">時間推計用 (movies/時)</span>
          </div>
          <div class="t3-stepper-wrap">
            <div class="t3-stepper">
              <button type="button" class="t3-stepper-btn" data-step-target="msRate" data-step-delta="-50">−</button>
              <input id="msRate" type="number" step="50" min="10" value="300">
              <button type="button" class="t3-stepper-btn" data-step-target="msRate" data-step-delta="50">+</button>
            </div>
            <span class="t3-stepper-unit">/h</span>
          </div>
        </div>
      </div>

      <div class="calc-presets" style="margin-top:10px">
        <button type="button" class="t3-btn t3-btn-sm" data-ms-preset="25,3">5×5 / 3 shots (75/Grp)</button>
        <button type="button" class="t3-btn t3-btn-sm" data-ms-preset="9,3">3×3 / 3 shots (27/Grp)</button>
        <button type="button" class="t3-btn t3-btn-sm" data-ms-preset="25,1">5×5 / 1 shot (25/Grp)</button>
      </div>

      <div class="calc-result-card" style="margin-top:12px">
        <div class="calc-kpi-grid">
          <div class="calc-kpi primary">
            <div class="calc-kpi-k">推定総 Movie 数</div>
            <div class="calc-kpi-v" id="msTotalMovies">12,000</div>
          </div>
          <div class="calc-kpi">
            <div class="calc-kpi-k">推定撮影時間</div>
            <div class="calc-kpi-v" id="msHours">40.0 h</div>
          </div>
          <div class="calc-kpi">
            <div class="calc-kpi-k">1 Group あたり</div>
            <div class="calc-kpi-v" id="msPerGroup">75</div>
          </div>
          <div class="calc-kpi">
            <div class="calc-kpi-k">総 Group 数</div>
            <div class="calc-kpi-v" id="msTotalGroups">160</div>
          </div>
          <div class="calc-kpi">
            <div class="calc-kpi-k">総 Hole 数</div>
            <div class="calc-kpi-v" id="msTotalHoles">4,000</div>
          </div>
        </div>
      </div>
      <p class="calc-note" style="margin-top:10px">※ §20・§30 準拠。欠損・除外がある場合は <code>Count Movie records</code> 等の実測ログを正本としてください。</p>
    </div>
  </div>
</aside>

<div class="t3-toast-container" id="toastContainer" aria-live="polite"></div>

<script>
(function () {{
  'use strict';

  var THEME_KEY = 'konlab-theme';
  var PROGRESS_KEY = 'cryoarm-progress-v1';
  var CHECKLIST_IDS = [{checklist_ids_js}];
  var TOTAL_SECTIONS = CHECKLIST_IDS.length;

  var SUN_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>';
  var MOON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>';

  /* ========================================================================
     1. Toast Notification
     ======================================================================== */
  function showToast(message, type) {{
    var container = document.getElementById('toastContainer');
    if (!container) return;
    var el = document.createElement('div');
    el.className = 't3-toast';
    if (type) el.setAttribute('data-type', type);
    el.innerHTML = '<span class="t3-toast-dot"></span><span></span>';
    el.lastChild.textContent = message;
    container.appendChild(el);
    setTimeout(function () {{
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.18s ease';
      setTimeout(function () {{ el.remove(); }}, 200);
    }}, 2200);
  }}

  /* ========================================================================
     2. Theme Management (`konlab-theme` localStorage + system fallback)
     ======================================================================== */
  function resolveTheme(mode) {{
    if (mode === 'light' || mode === 'dark') return mode;
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }}

  function getSavedThemeMode() {{
    try {{ return localStorage.getItem(THEME_KEY) || 'system'; }} catch (e) {{ return 'system'; }}
  }}

  function applyTheme(mode) {{
    var resolved = resolveTheme(mode);
    document.documentElement.setAttribute('data-theme', resolved);
    document.documentElement.setAttribute('data-theme-mode', mode);
    document.querySelectorAll('[data-t3-theme-toggle]').forEach(function (btn) {{
      var label = resolved === 'dark' ? 'ライトモードに切替' : 'ダークモードに切替';
      btn.setAttribute('aria-label', label);
      btn.setAttribute('title', label);
      var iconHost = btn.querySelector('[data-theme-icon]') || btn;
      iconHost.innerHTML = resolved === 'dark' ? SUN_SVG : MOON_SVG;
    }});
  }}

  function toggleTheme() {{
    var cur = document.documentElement.getAttribute('data-theme') || resolveTheme(getSavedThemeMode());
    var next = cur === 'dark' ? 'light' : 'dark';
    try {{ localStorage.setItem(THEME_KEY, next); }} catch (e) {{}}
    applyTheme(next);
  }}

  applyTheme(getSavedThemeMode());
  document.querySelectorAll('[data-t3-theme-toggle]').forEach(function (btn) {{
    btn.addEventListener('click', toggleTheme);
  }});
  if (window.matchMedia) {{
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function () {{
      if (getSavedThemeMode() === 'system') applyTheme('system');
    }});
  }}

  /* ========================================================================
     3. Sidebar Toggle (Desktop Collapse & Mobile Drawer)
     ======================================================================== */
  var sidebar = document.getElementById('sidebar');
  var sidebarBackdrop = document.getElementById('sidebarBackdrop');
  var mqMobile = window.matchMedia('(max-width: 860px)');

  function closeMobileSidebar() {{
    sidebar.classList.remove('mobile-open');
    sidebarBackdrop.classList.remove('visible');
  }}

  document.querySelectorAll('[data-t3-sidebar-toggle]').forEach(function (btn) {{
    btn.addEventListener('click', function () {{
      if (mqMobile.matches) {{
        var open = sidebar.classList.toggle('mobile-open');
        sidebarBackdrop.classList.toggle('visible', open);
      }} else {{
        sidebar.classList.toggle('collapsed');
      }}
    }});
  }});
  sidebarBackdrop.addEventListener('click', closeMobileSidebar);

  document.getElementById('printBtn').addEventListener('click', function () {{
    window.print();
  }});

  /* ========================================================================
     4. Checklist Progress Tracker (`cryoarm-progress-v1`)
     ======================================================================== */
  function loadProgress() {{
    try {{
      var raw = localStorage.getItem(PROGRESS_KEY);
      if (!raw) return {{}};
      var parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object') ? parsed : {{}};
    }} catch (e) {{
      return {{}};
    }}
  }}

  function saveProgress(state) {{
    try {{ localStorage.setItem(PROGRESS_KEY, JSON.stringify(state)); }} catch (e) {{}}
  }}

  var progressState = loadProgress();

  function renderProgress() {{
    var done = 0;
    CHECKLIST_IDS.forEach(function (id) {{
      var isDone = Boolean(progressState[id]);
      if (isDone) done++;
      var btn = document.querySelector('[data-sec-check="' + id + '"]');
      if (btn) btn.setAttribute('aria-pressed', isDone ? 'true' : 'false');
      var secWrap = document.getElementById('sec-wrap-' + id);
      if (secWrap) secWrap.classList.toggle('is-completed', isDone);
      var tocLink = document.querySelector('.toc-link[data-toc-id="' + id + '"]');
      if (tocLink) tocLink.classList.toggle('completed', isDone);
    }});

    var pct = TOTAL_SECTIONS ? Math.round((done / TOTAL_SECTIONS) * 100) : 0;
    var label = done + ' / ' + TOTAL_SECTIONS + ' 完了';
    var sbCount = document.getElementById('sidebarProgressCount');
    var sbFill = document.getElementById('sidebarProgressFill');
    var tbCount = document.getElementById('topbarProgressCount');
    var tbFill = document.getElementById('topbarProgressFill');
    if (sbCount) sbCount.textContent = label;
    if (sbFill) sbFill.style.width = pct + '%';
    if (tbCount) tbCount.textContent = label;
    if (tbFill) tbFill.style.width = pct + '%';
  }}

  document.querySelectorAll('[data-sec-check]').forEach(function (btn) {{
    btn.addEventListener('click', function () {{
      var id = btn.getAttribute('data-sec-check');
      progressState[id] = !progressState[id];
      if (!progressState[id]) delete progressState[id];
      saveProgress(progressState);
      renderProgress();
    }});
  }});

  document.getElementById('resetProgressBtn').addEventListener('click', function () {{
    var doneCount = CHECKLIST_IDS.filter(function (id) {{ return Boolean(progressState[id]); }}).length;
    if (doneCount === 0) {{
      showToast('リセットする進捗がありません');
      return;
    }}
    if (!window.confirm('操作チェックリストの進捗（' + doneCount + '件）をすべてリセットしますか？')) return;
    progressState = {{}};
    saveProgress(progressState);
    renderProgress();
    showToast('進捗をリセットしました', 'success');
  }});

  renderProgress();

  /* ========================================================================
     5. Active TOC Tracking & Reading Progress Bar
     ======================================================================== */
  var contentScroll = document.getElementById('contentScroll');
  var readProgress = document.getElementById('readProgress');
  var tocLinks = Array.prototype.slice.call(document.querySelectorAll('.toc-link'));
  var trackedHeadings = tocLinks
    .map(function (a) {{ return document.getElementById(a.getAttribute('data-toc-id')); }})
    .filter(Boolean);

  function setActiveToc(id) {{
    tocLinks.forEach(function (a) {{
      var isAct = a.getAttribute('data-toc-id') === id;
      a.classList.toggle('active', isAct);
      if (isAct && a.scrollIntoView) {{
        var nav = document.getElementById('tocNav');
        var aRect = a.getBoundingClientRect();
        var nRect = nav.getBoundingClientRect();
        if (aRect.top < nRect.top + 16 || aRect.bottom > nRect.bottom - 16) {{
          a.scrollIntoView({{ block: 'nearest' }});
        }}
      }}
    }});
  }}

  if ('IntersectionObserver' in window && trackedHeadings.length) {{
    var obs = new IntersectionObserver(
      function (entries) {{
        entries.forEach(function (entry) {{
          if (entry.isIntersecting) setActiveToc(entry.target.id);
        }});
      }},
      {{ root: contentScroll, rootMargin: '-8% 0px -76% 0px', threshold: 0 }}
    );
    trackedHeadings.forEach(function (h) {{ obs.observe(h); }});
  }}

  tocLinks.forEach(function (a) {{
    a.addEventListener('click', function () {{
      if (mqMobile.matches) closeMobileSidebar();
    }});
  }});

  contentScroll.addEventListener('scroll', function () {{
    var max = contentScroll.scrollHeight - contentScroll.clientHeight;
    var pct = max > 0 ? Math.min(100, Math.max(0, (contentScroll.scrollTop / max) * 100)) : 0;
    readProgress.style.width = pct + '%';
  }}, {{ passive: true }});

  /* ========================================================================
     6. Search (TOC Filter + Body Highlight & Jump + `/` Shortcut)
     ======================================================================== */
  var searchInput = document.getElementById('manualSearch');
  var searchWrap = document.getElementById('searchWrap');
  var searchClear = document.getElementById('searchClear');
  var searchMeta = document.getElementById('searchMeta');
  var searchCount = document.getElementById('searchCount');
  var searchPrev = document.getElementById('searchPrev');
  var searchNext = document.getElementById('searchNext');
  var manualArticle = document.getElementById('manualArticle');

  var currentMarks = [];
  var currentMarkIdx = -1;

  function clearMarks() {{
    var marks = manualArticle.querySelectorAll('mark.t3-search-mark');
    marks.forEach(function (m) {{
      var parent = m.parentNode;
      if (!parent) return;
      parent.replaceChild(document.createTextNode(m.textContent), m);
      parent.normalize();
    }});
    currentMarks = [];
    currentMarkIdx = -1;
  }}

  function highlightBody(query) {{
    clearMarks();
    if (!query) return;
    var lowerQ = query.toLowerCase();
    var walker = document.createTreeWalker(manualArticle, NodeFilter.SHOW_TEXT, {{
      acceptNode: function (node) {{
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        var p = node.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        if (p.closest('.sec-check-pill, .sec-anchor, .t3-code-copy, script, style')) return NodeFilter.FILTER_REJECT;
        return node.nodeValue.toLowerCase().indexOf(lowerQ) !== -1
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_REJECT;
      }}
    }});

    var nodes = [];
    var n;
    while ((n = walker.nextNode())) nodes.push(n);

    nodes.forEach(function (textNode) {{
      var text = textNode.nodeValue;
      var lower = text.toLowerCase();
      var frag = document.createDocumentFragment();
      var pos = 0;
      var idx;
      while ((idx = lower.indexOf(lowerQ, pos)) !== -1) {{
        if (idx > pos) frag.appendChild(document.createTextNode(text.slice(pos, idx)));
        var mark = document.createElement('mark');
        mark.className = 't3-search-mark';
        mark.textContent = text.slice(idx, idx + query.length);
        frag.appendChild(mark);
        currentMarks.push(mark);
        pos = idx + query.length;
      }}
      if (pos < text.length) frag.appendChild(document.createTextNode(text.slice(pos)));
      textNode.parentNode.replaceChild(frag, textNode);
    }});
  }}

  function jumpToMark(index) {{
    if (!currentMarks.length) return;
    currentMarks.forEach(function (m) {{ m.classList.remove('is-current'); }});
    currentMarkIdx = (index + currentMarks.length) % currentMarks.length;
    var target = currentMarks[currentMarkIdx];
    target.classList.add('is-current');
    target.scrollIntoView({{ behavior: 'smooth', block: 'center' }});
    searchCount.textContent = (currentMarkIdx + 1) + ' / ' + currentMarks.length + ' 件';
  }}

  function runSearch() {{
    var q = searchInput.value.trim();
    var lowerQ = q.toLowerCase();
    searchWrap.classList.toggle('has-query', Boolean(q));

    highlightBody(q);

    // Filter TOC items by heading title OR section body text
    document.querySelectorAll('.toc-group').forEach(function (group) {{
      var anyVisible = false;
      group.querySelectorAll('.toc-link').forEach(function (link) {{
        if (!lowerQ) {{
          link.classList.remove('hidden');
          anyVisible = true;
          return;
        }}
        var id = link.getAttribute('data-toc-id');
        var titleMatch = (link.getAttribute('data-title') || '').indexOf(lowerQ) !== -1;
        var secWrap = document.getElementById('sec-wrap-' + id);
        var bodyMatch = secWrap ? secWrap.textContent.toLowerCase().indexOf(lowerQ) !== -1 : false;
        var matched = titleMatch || bodyMatch;
        link.classList.toggle('hidden', !matched);
        if (matched) anyVisible = true;
      }});
      group.classList.toggle('hidden', !anyVisible);
    }});

    if (q) {{
      searchMeta.classList.add('visible');
      if (currentMarks.length > 0) {{
        jumpToMark(0);
      }} else {{
        searchCount.textContent = '0 件一致';
      }}
    }} else {{
      searchMeta.classList.remove('visible');
    }}
  }}

  var searchTimer = null;
  searchInput.addEventListener('input', function () {{
    clearTimeout(searchTimer);
    searchTimer = setTimeout(runSearch, 120);
  }});
  searchInput.addEventListener('keydown', function (e) {{
    if (e.key === 'Enter' && currentMarks.length) {{
      e.preventDefault();
      jumpToMark(e.shiftKey ? currentMarkIdx - 1 : currentMarkIdx + 1);
    }} else if (e.key === 'Escape') {{
      searchInput.value = '';
      runSearch();
      searchInput.blur();
    }}
  }});
  searchClear.addEventListener('click', function () {{
    searchInput.value = '';
    runSearch();
    searchInput.focus();
  }});
  searchPrev.addEventListener('click', function () {{ jumpToMark(currentMarkIdx - 1); }});
  searchNext.addEventListener('click', function () {{ jumpToMark(currentMarkIdx + 1); }});

  document.addEventListener('keydown', function (e) {{
    if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {{
      var tag = (document.activeElement && document.activeElement.tagName) || '';
      if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {{
        e.preventDefault();
        if (mqMobile.matches) {{
          sidebar.classList.add('mobile-open');
          sidebarBackdrop.classList.add('visible');
        }} else {{
          sidebar.classList.remove('collapsed');
        }}
        searchInput.focus();
        searchInput.select();
      }}
    }} else if (e.key === 'Escape') {{
      if (calcDrawer.classList.contains('open')) closeCalc();
    }}
  }});

  /* ========================================================================
     7. Copy Code Buttons
     ======================================================================== */
  document.querySelectorAll('[data-copy-code]').forEach(function (btn) {{
    btn.addEventListener('click', function () {{
      var pre = btn.nextElementSibling;
      if (!pre) return;
      var text = pre.textContent || '';
      if (navigator.clipboard && navigator.clipboard.writeText) {{
        navigator.clipboard.writeText(text).then(function () {{
          showToast('コードをコピーしました', 'success');
        }});
      }}
    }});
  }});

  /* ========================================================================
     8. Lab Calculator Drawer (Defocus Step & Multi-shot Movie)
     ======================================================================== */
  var calcDrawer = document.getElementById('calcDrawer');
  var calcBackdrop = document.getElementById('calcBackdrop');

  function openCalc() {{
    calcDrawer.classList.add('open');
    calcDrawer.setAttribute('aria-hidden', 'false');
    calcBackdrop.classList.add('open');
  }}
  function closeCalc() {{
    calcDrawer.classList.remove('open');
    calcDrawer.setAttribute('aria-hidden', 'true');
    calcBackdrop.classList.remove('open');
  }}

  document.getElementById('openCalcBtn').addEventListener('click', openCalc);
  document.getElementById('openCalcSidebar').addEventListener('click', function () {{
    if (mqMobile.matches) closeMobileSidebar();
    openCalc();
  }});
  document.getElementById('closeCalcBtn').addEventListener('click', closeCalc);
  calcBackdrop.addEventListener('click', closeCalc);

  document.querySelectorAll('[data-calc-tab]').forEach(function (tabBtn) {{
    tabBtn.addEventListener('click', function () {{
      var tab = tabBtn.getAttribute('data-calc-tab');
      document.querySelectorAll('[data-calc-tab]').forEach(function (b) {{
        var active = b === tabBtn;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', active ? 'true' : 'false');
      }});
      document.getElementById('calcTabDefocus').classList.toggle('hidden', tab !== 'defocus');
      document.getElementById('calcTabMultishot').classList.toggle('hidden', tab !== 'multishot');
    }});
  }});

  /* Defocus Step Calculator */
  var dfFrom = document.getElementById('dfFrom');
  var dfTo = document.getElementById('dfTo');
  var dfStep = document.getElementById('dfStep');

  function updateDefocus() {{
    var fromVal = parseFloat(dfFrom.value);
    var toVal = parseFloat(dfTo.value);
    var stepVal = parseFloat(dfStep.value);
    var stepsOut = document.getElementById('dfStepsOut');
    var spanOut = document.getElementById('dfSpanOut');
    var exactOut = document.getElementById('dfExactOut');
    var seqOut = document.getElementById('dfSeqOut');

    if (isNaN(fromVal) || isNaN(toVal) || isNaN(stepVal) || stepVal <= 0) {{
      stepsOut.textContent = '入力を確認';
      spanOut.textContent = '-';
      exactOut.textContent = '-';
      seqOut.innerHTML = '';
      return;
    }}

    var span = Math.abs(toVal - fromVal);
    var rawDiv = span / stepVal;
    var nearestInt = Math.round(rawDiv);
    var isExact = Math.abs(rawDiv - nearestInt) < 1e-6;
    var steps = (isExact ? nearestInt : Math.floor(rawDiv + 1e-9)) + 1;

    stepsOut.textContent = steps + ' steps';
    spanOut.textContent = span.toFixed(2) + ' µm';
    exactOut.textContent = isExact ? 'ちょうど一致' : '端数あり (' + (rawDiv + 1).toFixed(2) + ')';

    var dir = toVal >= fromVal ? 1 : -1;
    var maxRender = Math.min(steps, 120);
    var chips = [];
    for (var i = 0; i < maxRender; i++) {{
      var val = fromVal + dir * stepVal * i;
      if (Math.abs(val) < 1e-9) val = 0;
      chips.push('<span class="defocus-chip">' + val.toFixed(2) + '</span>');
    }}
    if (steps > maxRender) {{
      chips.push('<span class="defocus-chip">… +' + (steps - maxRender) + '</span>');
    }}
    seqOut.innerHTML = chips.join('');
  }}

  /* Multi-shot Movie Calculator */
  var msSquares = document.getElementById('msSquares');
  var msGroups = document.getElementById('msGroups');
  var msHoles = document.getElementById('msHoles');
  var msShots = document.getElementById('msShots');
  var msRate = document.getElementById('msRate');

  function updateMultishot() {{
    var sq = Math.max(0, parseInt(msSquares.value, 10) || 0);
    var grp = Math.max(0, parseInt(msGroups.value, 10) || 0);
    var holes = Math.max(0, parseInt(msHoles.value, 10) || 0);
    var shots = Math.max(0, parseInt(msShots.value, 10) || 0);
    var rate = Math.max(1, parseInt(msRate.value, 10) || 300);

    var perGroup = holes * shots;
    var totalGroups = sq * grp;
    var totalHoles = totalGroups * holes;
    var totalMovies = totalHoles * shots;
    var hours = totalMovies / rate;

    document.getElementById('msTotalMovies').textContent = totalMovies.toLocaleString('ja-JP');
    document.getElementById('msPerGroup').textContent = perGroup.toLocaleString('ja-JP');
    document.getElementById('msTotalGroups').textContent = totalGroups.toLocaleString('ja-JP');
    document.getElementById('msTotalHoles').textContent = totalHoles.toLocaleString('ja-JP');
    document.getElementById('msHours').textContent = hours.toFixed(1) + ' h';
  }}

  /* Bind T3 Steppers */
  document.querySelectorAll('[data-step-target]').forEach(function (btn) {{
    btn.addEventListener('click', function () {{
      var input = document.getElementById(btn.getAttribute('data-step-target'));
      var delta = parseFloat(btn.getAttribute('data-step-delta'));
      if (!input || isNaN(delta)) return;
      var cur = parseFloat(input.value);
      if (isNaN(cur)) cur = 0;
      var next = Math.round((cur + delta) * 1000) / 1000;
      if (input.min !== '' && next < parseFloat(input.min)) next = parseFloat(input.min);
      input.value = next;
      input.dispatchEvent(new Event('input', {{ bubbles: true }}));
    }});
  }});

  document.querySelectorAll('[data-ms-preset]').forEach(function (btn) {{
    btn.addEventListener('click', function () {{
      var parts = btn.getAttribute('data-ms-preset').split(',');
      msHoles.value = parts[0];
      msShots.value = parts[1];
      updateMultishot();
    }});
  }});

  [dfFrom, dfTo, dfStep].forEach(function (el) {{ el.addEventListener('input', updateDefocus); }});
  [msSquares, msGroups, msHoles, msShots, msRate].forEach(function (el) {{ el.addEventListener('input', updateMultishot); }});

  updateDefocus();
  updateMultishot();
}})();
</script>
</body>
</html>
'''

    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(page, encoding="utf-8")
    print(f"built {OUTPUT} from {SOURCE} sha256={digest} sections={total_sections}")


if __name__ == "__main__":
    try:
        build()
    except Exception as exc:
        print(f"build failed: {exc}", file=sys.stderr)
        raise
