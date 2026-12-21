#!/usr/bin/env python3
"""Extract the SCUBA catalogue from the source PDF.

Improvements over the first-pass extractor:
- Text lines are de-duplicated per page (overprinted labels no longer count twice).
- Hero / lifestyle images are found through clip paths instead of raw bounding
  boxes, so off-page spillover from neighbouring pages is ignored.
- A hero image is assigned to the code label(s) printed on the photo, not to
  whichever thumbnail happens to be nearest.
- Cutout matching excludes images already claimed as heroes and large unlabelled
  banners.
- Repeated codes keep the highest-resolution image (hero beats cutout).
- Images are always saved at their native embedded resolution; nothing is upscaled.

Usage:
    python scripts/extract_scuba_all.py --dry-run
    python scripts/extract_scuba_all.py --out-dir data/raw

Requires: pymupdf, pillow, numpy.
"""

from __future__ import annotations

import argparse
import collections
import csv
import datetime as dt
import io
import json
import math
import re
import statistics
import sys
from pathlib import Path

import fitz  # pymupdf
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_PDF = ROOT / "data" / "source" / "SCUBA 2.pdf"
DEFAULT_OUT = ROOT / "data" / "raw"
DEFAULT_REPORT = ROOT / "reports" / "extraction-report.json"
DEFAULT_BASELINE = ROOT / "data" / "baseline" / "scuba_all_products.csv"

CODE = re.compile(
    r"\b(SC|SV|TL|SLM)\s*-\s*(\d{2,6})(?:[ \t]*(D\s*-\s*\d+))?"
    r"(?:[ \t]*\(?((?!SIZE|SC\b|SV\b|WITH)[A-Z]{1,5}(?:/[A-Z]{1,4})?)\b\)?)?"
)
PRICE = re.compile(r"`\s*([\d,]+)\s*/-")
SIZE = re.compile(r"\d+\s*[”\"]?\s*[xX*]\s*\d+[^\n`]{0,14}|\d+\s*x\s*\d+\s*mm")
FIN = re.compile(
    r"\b((?:BRUSH(?:ED)? )?(?:ROSE ?GOLD|GOLD|BLACK|WHITE|CHROME(?: PLATED)?|GREY|CREAM|"
    r"BLUE|PINK|GREEN|BROWN|IVORY|SATIN)(?: MATT| GLOSSY| MARBLE)?)\b"
)

HERO_LABEL_COLOR = 5790043
THUMB_LABEL_COLORS = {4276290, 4342083, 4342082}
CSV_FIELDS = [
    "brand",
    "category",
    "code",
    "finish",
    "finish_code",
    "size",
    "mrp",
    "selling_price",
    "stock",
    "image_file",
    "image_width_px",
    "source_page",
    "review_flags",
]
HERO_MIN_WIDTH = 400
LOW_RES_LIMIT = 400
HERO_LABEL_CUTOUT_MIN = 100.0
SHADOW_MAX_COVERAGE = 0.03
FIRST_PRODUCT_PAGE = 8

_MASK_COVERAGE_CACHE: dict[int, float | None] = {}


def mask_coverage(doc: fitz.Document, xref: int) -> float | None:
    """Fraction of a masked image's alpha channel that is actually opaque."""
    if xref in _MASK_COVERAGE_CACHE:
        return _MASK_COVERAGE_CACHE[xref]
    smask = doc.extract_image(xref).get("smask")
    if not smask:
        _MASK_COVERAGE_CACHE[xref] = None
        return None
    mask = fitz.Pixmap(doc, smask)
    if mask.n > 1:
        mask = fitz.Pixmap(fitz.csGRAY, mask)
    samples = np.frombuffer(mask.samples, dtype=np.uint8)
    coverage = float((samples > 32).mean()) if samples.size else 0.0
    _MASK_COVERAGE_CACHE[xref] = coverage
    return coverage


def parse_toc(doc: fitz.Document) -> list[tuple[int, str]]:
    """Parse the printed index (PDF pages 2-3) into (pdf_page, category)."""
    toc: list[tuple[int, str]] = []
    for pno in (2, 3):
        rows = []
        for block in doc[pno - 1].get_text("dict")["blocks"]:
            for line in block.get("lines", []):
                text = "".join(s["text"] for s in line["spans"]).strip()
                if text:
                    rows.append((line["bbox"][1], line["bbox"][0], text))
        rows.sort()
        clusters: list[list] = []
        for y, x, text in rows:
            if clusters and abs(y - clusters[-1][0]) < 3:
                clusters[-1][1].append((x, text))
            else:
                clusters.append([y, [(x, text)]])
        for _y, items in clusters:
            items.sort()
            numbers = [t for x, t in items if x < 80 and re.fullmatch(r"\d\d\.", t)]
            pages = [t for x, t in items if x > 500 and re.fullmatch(r"\d{3}", t)]
            name = " ".join(t for x, t in items if 80 <= x <= 500)
            if numbers and pages and name:
                toc.append((int(pages[0]) + 3, " ".join(name.split())))
    return toc


def linear_sum_assignment(cost: np.ndarray) -> list[tuple[int, int]]:
    """Rectangular Hungarian algorithm (replacement for scipy's helper)."""
    cost = np.asarray(cost, dtype=float)
    if cost.size == 0:
        return []
    n, m = cost.shape
    transposed = False
    if n > m:
        cost = cost.T
        n, m = m, n
        transposed = True
    u = np.zeros(n + 1)
    v = np.zeros(m + 1)
    p = np.zeros(m + 1, dtype=int)
    way = np.zeros(m + 1, dtype=int)
    for i in range(1, n + 1):
        p[0] = i
        j0 = 0
        minv = np.full(m + 1, np.inf)
        used = np.zeros(m + 1, dtype=bool)
        while True:
            used[j0] = True
            i0 = p[j0]
            delta = np.inf
            j1 = 0
            for j in range(1, m + 1):
                if not used[j]:
                    cur = cost[i0 - 1, j - 1] - u[i0] - v[j]
                    if cur < minv[j]:
                        minv[j] = cur
                        way[j] = j0
                    if minv[j] < delta:
                        delta = minv[j]
                        j1 = j
            for j in range(0, m + 1):
                if used[j]:
                    u[p[j]] += delta
                    v[j] -= delta
                else:
                    minv[j] -= delta
            j0 = j1
            if p[j0] == 0:
                break
        while True:
            j1 = way[j0]
            p[j0] = p[j1]
            j0 = j1
            if j0 == 0:
                break
    pairs = [(int(p[j]) - 1, j - 1) for j in range(1, m + 1) if p[j] != 0]
    if transposed:
        pairs = [(j, i) for i, j in pairs]
    pairs.sort()
    return pairs


def parse_codes(text: str) -> list[str]:
    out = []
    for m in CODE.finditer(text):
        suffix = m[4] or ""
        out.append(
            "-".join(
                x
                for x in [m[1], m[2], (m[3] or "").replace(" ", ""), suffix]
                if x
            )
        )
    return out


def rect_center_in(rect: fitz.Rect, region: fitz.Rect, pad: float = 1.0) -> bool:
    cx = (rect.x0 + rect.x1) / 2
    cy = (rect.y0 + rect.y1) / 2
    return (
        region.x0 - pad <= cx <= region.x1 + pad
        and region.y0 - pad <= cy <= region.y1 + pad
    )


def is_full_page(rect: fitz.Rect, page: fitz.Rect, tol: float = 2.0) -> bool:
    return (
        rect.x0 <= tol
        and rect.y0 <= tol
        and rect.x1 >= page.x1 - tol
        and rect.y1 >= page.y1 - tol
    )


def same_rect(a: fitz.Rect, b: fitz.Rect, tol: float = 2.0) -> bool:
    return (
        abs(a.x0 - b.x0) < tol
        and abs(a.y0 - b.y0) < tol
        and abs(a.x1 - b.x1) < tol
        and abs(a.y1 - b.y1) < tol
    )


def page_lines(page: fitz.Page) -> list[tuple[fitz.Rect, str, int]]:
    """Return unique text lines with their bbox and dominant span colour."""
    seen: set[tuple[str, int, int, int, int]] = set()
    out: list[tuple[fitz.Rect, str, int]] = []
    for block in page.get_text("dict")["blocks"]:
        for line in block.get("lines", []):
            text = "".join(s["text"] for s in line["spans"])
            if not text.strip():
                continue
            rect = fitz.Rect(line["bbox"])
            key = (
                text.strip(),
                round(rect.x0 * 2),
                round(rect.y0 * 2),
                round(rect.x1 * 2),
                round(rect.y1 * 2),
            )
            if key in seen:
                continue
            seen.add(key)
            spans = line["spans"]
            color = spans[0]["color"] if spans else 0
            out.append((rect, text, color))
    return out


def hero_regions(page: fitz.Page) -> list[tuple[fitz.Rect, int, int, int, int]]:
    """Find hero clips on a page and the image that fills them.

    Returns (clip, xref, width, height, page_number) tuples.
    """
    pr = page.rect
    page_area = pr.width * pr.height
    clips: list[fitz.Rect] = []
    for item in page.get_drawings(extended=True):
        if item.get("type") != "clip" or item.get("scissor") is None:
            continue
        rect = fitz.Rect(item["scissor"]) & pr
        if rect.is_empty or is_full_page(rect, pr):
            continue
        if rect.width < 150 or rect.height < 100:
            continue
        if rect.get_area() < 0.20 * page_area:
            continue
        if any(same_rect(rect, c) for c in clips):
            continue
        clips.append(rect)
    if not clips:
        return []

    images = []
    seen = set()
    for info in page.get_image_info(xrefs=True):
        if not info["xref"] or info["width"] < HERO_MIN_WIDTH:
            continue
        bbox = fitz.Rect(info["bbox"])
        key = (
            info["xref"],
            round(bbox.x0),
            round(bbox.y0),
            round(bbox.x1),
            round(bbox.y1),
        )
        if key in seen:
            continue
        seen.add(key)
        images.append((bbox, info["xref"], info["width"], info["height"]))

    found = []
    for clip in clips:
        best = None
        best_overlap = 0.0
        for bbox, xref, width, height in images:
            overlap = (bbox & clip).get_area()
            if overlap > best_overlap:
                best_overlap = overlap
                best = (xref, width, height)
        if best is None or best_overlap < 0.5 * clip.get_area():
            continue
        found.append((clip, best[0], best[1], best[2], page.number + 1))
    return found


def extract_page(page: fitz.Page, page_number: int, category: str):
    """Parse one PDF page into candidate rows plus claimed hero placements."""
    lines = page_lines(page)
    codes = []  # (rect, code, suffix, colour)
    prices = []
    sizes = []
    finishes = []
    for rect, text, color in lines:
        matches = list(CODE.finditer(text))
        for k, m in enumerate(matches):
            w = rect.width / len(matches)
            sub = fitz.Rect(rect.x0 + k * w, rect.y0, rect.x0 + (k + 1) * w, rect.y1)
            suffix = m[4] or ""
            code = "-".join(
                x
                for x in [m[1], m[2], (m[3] or "").replace(" ", ""), suffix]
                if x
            )
            codes.append((sub, code, suffix, color))
        for rx, bucket in ((PRICE, prices), (SIZE, sizes), (FIN, finishes)):
            hits = list(rx.finditer(text))
            for k, m in enumerate(hits):
                w = rect.width / len(hits)
                sub = fitz.Rect(
                    rect.x0 + k * w, rect.y0, rect.x0 + (k + 1) * w, rect.y1
                )
                bucket.append((sub, m[1] if m.groups() else m[0].strip()))
    if not codes:
        return [], []

    # --- Candidate cutout placements (on-page, not hero images) --------------
    pr = page.rect
    page_area = pr.width * pr.height
    heroes = hero_regions(page)
    hero_xrefs = {xref for _clip, xref, *_ in heroes}
    claimed_images: set[tuple[int, int, int, int, int]] = set()
    for info in page.get_image_info(xrefs=True):
        if info["xref"] not in hero_xrefs:
            continue
        b = fitz.Rect(info["bbox"])
        claimed_images.add(
            (info["xref"], round(b.x0), round(b.y0), round(b.x1), round(b.y1))
        )

    cutouts = []
    seen = set()
    for info in page.get_image_info(xrefs=True):
        if not info["xref"]:
            continue
        bbox = fitz.Rect(info["bbox"])
        key = (
            info["xref"],
            round(bbox.x0),
            round(bbox.y0),
            round(bbox.x1),
            round(bbox.y1),
        )
        if key in seen:
            continue
        seen.add(key)
        if key in claimed_images:
            continue
        # Ignore images that belong to the facing page and only spill a sliver
        # into this page.
        if bbox.get_area() > 0 and (bbox & pr).get_area() < 0.5 * bbox.get_area():
            continue
        visible = bbox & pr
        if visible.width <= 12 or visible.height <= 12:
            continue
        coverage = mask_coverage(page.parent, info["xref"])
        if coverage is not None and coverage < SHADOW_MAX_COVERAGE:
            # Drop shadows / reflections are masked images that are almost
            # entirely transparent.
            continue
        # Skip large unlabelled banners / full-page photos that are not tied to a
        # product label; they are not thumbnails.
        if (
            not info.get("has-mask")
            and info["width"] >= HERO_MIN_WIDTH
            and visible.get_area() >= 0.20 * page_area
        ):
            continue
        cutouts.append((visible, info["xref"], info["width"], info["height"]))

    # Composite products are often drawn as several overlapping images (body +
    # handle/accessory). Group overlapping pieces and keep the largest piece as
    # the product photo, so a label never grabs a handle instead of the body.
    clusters: list[list] = []
    for item in sorted(cutouts, key=lambda c: c[0].get_area(), reverse=True):
        rect = item[0]
        hit = None
        for cluster in clusters:
            primary_rect = cluster[0][0]
            if (rect & primary_rect).get_area() >= 0.4 * rect.get_area():
                hit = cluster
                break
        if hit is None:
            clusters.append([item])
        else:
            hit.append(item)
    cutouts = [cluster[0] for cluster in clusters]

    def cutout_distance(code_rect: fitz.Rect, item_rect: fitz.Rect) -> float:
        x, y = (code_rect.x0 + code_rect.x1) / 2, (code_rect.y0 + code_rect.y1) / 2
        return (
            max(item_rect.x0 - x, 0, x - item_rect.x1)
            + max(item_rect.y0 - y, 0, y - item_rect.y1)
            + 0.2 * abs((item_rect.x0 + item_rect.x1) / 2 - x)
        )

    # --- Hero images: label(s) printed on the clipped hero photo ------------
    # A label inside a hero clip is either printed on the photo (hero) or sits
    # on an overlaid cutout tile (close to its own cutout image). Text colour
    # is not reliable for this, so use distance to the nearest cutout image.
    hero_codes: dict[str, dict] = {}
    hero_label_keys: set[tuple[str, int, int, int]] = set()
    for clip, xref, width, height, pno in heroes:
        inside = [
            (rect, code)
            for rect, code, _suffix, _color in codes
            if rect_center_in(rect, clip)
        ]
        for rect, code in inside:
            nearest = min(
                (cutout_distance(rect, item[0]) for item in cutouts), default=1e9
            )
            if nearest < HERO_LABEL_CUTOUT_MIN:
                continue
            hero_label_keys.add((code, round(rect.x0), round(rect.y0), pno))
            prev = hero_codes.get(code)
            if prev is None or width > prev["width"]:
                hero_codes[code] = {
                    "xref": xref,
                    "width": width,
                    "height": height,
                    "page": pno,
                    "clip": clip,
                }

    C = [c[0] for c in codes]

    def item_cost(code_rect: fitz.Rect, item_rect: fitz.Rect, below: bool) -> float:
        dx = abs((item_rect.x0 + item_rect.x1) / 2 - (code_rect.x0 + code_rect.x1) / 2)
        dy = (item_rect.y0 + item_rect.y1 - code_rect.y0 - code_rect.y1) / 2
        wrong = dy < -6 if below else dy > 6
        return 1.5 * dx + 0.6 * abs(dy) + (300 if wrong else 0)

    def assign(items, below: bool, limit: float, indices=None):
        idx = list(range(len(C))) if indices is None else indices
        if not idx or not items:
            return {}, 0.0
        matrix = np.array(
            [[item_cost(C[i], r, below) for r, _ in items] for i in idx]
        )
        res = {}
        for row, j in linear_sum_assignment(matrix):
            if matrix[row, j] < limit:
                res[idx[row]] = (items[j][1], float(matrix[row, j]))
        total = sum(v[1] for v in res.values()) + limit * (len(idx) - len(res))
        return res, total

    up = assign(prices, True, 330)
    down = assign(prices, False, 330)
    below = up[1] <= down[1]
    P = (up if below else down)[0]
    other = (down if below else up)[0]
    S = assign(sizes, below, 200)[0]
    F = assign(finishes, below, 110)[0]

    cutout_idx = [
        i
        for i, (rect, code, _suffix, _color) in enumerate(codes)
        if (code, round(rect.x0), round(rect.y0), page_number) not in hero_label_keys
    ]
    I: dict[int, tuple[int, float, int, int]] = {}
    if cutouts and cutout_idx:
        matrix = np.array(
            [[cutout_distance(C[i], b) for b, *_ in cutouts] for i in cutout_idx]
        )
        for row, j in linear_sum_assignment(matrix):
            if matrix[row, j] < 200:
                _vis, xref, iw, ih = cutouts[j]
                I[cutout_idx[row]] = (xref, float(matrix[row, j]), iw, ih)

    multi = len(prices) >= 2 * len(codes)
    rows = []
    for k, (rect, code, suffix, _color) in enumerate(codes):
        flags: list[str] = []
        price = P[k][0].replace(",", "") if k in P else ""
        if multi:
            price = ""
            flags.append("several prices on page: enter by hand")
        elif not price:
            flags.append("no price matched")
        elif k in other and other[k][0].replace(",", "") != price:
            flags.append("check price")

        hero = hero_codes.get(code)
        is_hero_instance = bool(
            hero and (code, round(rect.x0), round(rect.y0), page_number) in hero_label_keys
        )
        image_xref = None
        image_kind = ""
        image_width = 0
        image_height = 0
        if is_hero_instance and hero:
            image_xref = hero["xref"]
            image_kind = "hero"
            image_width = hero["width"]
            image_height = hero["height"]
        elif k in I:
            image_xref = I[k][0]
            image_kind = "cutout"
            image_width = I[k][2]
            image_height = I[k][3]
            if I[k][1] > 110:
                flags.append("check photo")
        if image_xref is None:
            flags.append("no photo")

        rows.append(
            {
                "brand": "SCUBA",
                "category": category,
                "code": code,
                "finish": F[k][0] if k in F else "",
                "finish_code": suffix,
                "size": S[k][0] if k in S else "",
                "mrp": price,
                "selling_price": "",
                "stock": "",
                "image_file": "",
                "image_width_px": "",
                "source_page": page_number,
                "review_flags": flags,
                "_xref": image_xref,
                "_kind": image_kind,
                "_width": image_width,
                "_height": image_height,
            }
        )
    return rows, []


def extract_image(doc: fitz.Document, xref: int) -> tuple[bytes, int, int]:
    px = fitz.Pixmap(doc, xref)
    if px.colorspace and px.colorspace.n != 3:
        px = fitz.Pixmap(fitz.csRGB, px)
    smask = doc.extract_image(xref).get("smask")
    if smask:
        mask = fitz.Pixmap(doc, smask)
        if (mask.width, mask.height) == (px.width, px.height):
            px = fitz.Pixmap(px, mask)
    im = Image.open(io.BytesIO(px.tobytes("png"))).convert("RGBA")
    bg = Image.new("RGB", im.size, "white")
    bg.paste(im, (0, 0), im)
    buf = io.BytesIO()
    bg.save(buf, "JPEG", quality=88)
    return buf.getvalue(), im.width, im.height


def publishable(row: dict) -> bool:
    flags = [f for f in row["review_flags"].split("; ") if f]
    if not str(row.get("mrp", "")).strip():
        return False
    return all(f == "low-res photo" for f in flags)


def summarise(rows: list[dict]) -> dict:
    widths = [int(r["image_width_px"]) for r in rows if str(r.get("image_width_px", "")).strip()]
    with_photo = sum(1 for r in rows if r.get("image_file"))
    with_price = sum(1 for r in rows if str(r.get("mrp", "")).strip())
    pub = sum(1 for r in rows if publishable(r))
    no_flags = sum(1 for r in rows if not r["review_flags"])
    low_res_only = sum(
        1 for r in rows if r["review_flags"] == "low-res photo"
    )
    flag_counts = collections.Counter()
    for r in rows:
        for f in r["review_flags"].split("; "):
            if f:
                flag_counts[re.sub(r"\d+ times", "N times", f)] += 1
    return {
        "rows": len(rows),
        "unique_codes": len({r["code"] for r in rows}),
        "with_price": with_price,
        "blank_price": len(rows) - with_price,
        "with_photo": with_photo,
        "missing_photo": len(rows) - with_photo,
        "clean_no_flags": no_flags,
        "low_res_only": low_res_only,
        "publishable": pub,
        "unpublished": len(rows) - pub,
        "image_widths": {
            "lt_400": sum(1 for w in widths if w < LOW_RES_LIMIT),
            "400_to_799": sum(1 for w in widths if 400 <= w < 800),
            "gte_800": sum(1 for w in widths if w >= 800),
            "gte_400": sum(1 for w in widths if w >= LOW_RES_LIMIT),
            "min": min(widths) if widths else None,
            "median": statistics.median(widths) if widths else None,
            "max": max(widths) if widths else None,
        },
        "flags": dict(flag_counts.most_common()),
    }


def load_baseline(path: Path) -> dict[str, dict]:
    if not path.exists():
        return {}
    with path.open(encoding="utf-8-sig", newline="") as fh:
        return {r["code"]: r for r in csv.DictReader(fh)}


def build_report(
    rows: list[dict],
    baseline_rows: dict[str, dict],
    toc: list[tuple[int, str]],
    pdf_path: Path,
    pages_scanned: int,
    hero_audit: dict,
    duplicate_conflicts: list[dict] | None = None,
) -> dict:
    counts = summarise(rows)
    baseline_counts = summarise(list(baseline_rows.values())) if baseline_rows else {}
    by_code = {r["code"]: r for r in rows}

    width_changes = []
    flag_changes = []
    field_changes = []
    for code in sorted(set(by_code) | set(baseline_rows)):
        new = by_code.get(code)
        old = baseline_rows.get(code)
        if old and not new:
            continue
        if new and not old:
            continue
        old_w = int(old["image_width_px"]) if str(old["image_width_px"]).strip() else 0
        new_w = int(new["image_width_px"]) if str(new["image_width_px"]).strip() else 0
        if old_w != new_w:
            width_changes.append(
                {
                    "code": code,
                    "old_width": old_w,
                    "new_width": new_w,
                    "kind": new.get("_kind", ""),
                    "old_page": old.get("source_page", ""),
                    "new_page": new.get("source_page", ""),
                }
            )
        if old["review_flags"] != new["review_flags"]:
            flag_changes.append(
                {
                    "code": code,
                    "old_flags": old["review_flags"],
                    "new_flags": new["review_flags"],
                }
            )
        for field in ("mrp", "finish", "finish_code", "size", "category", "source_page"):
            if old.get(field, "") != str(new.get(field, "")):
                field_changes.append(
                    {
                        "code": code,
                        "field": field,
                        "old": old.get(field, ""),
                        "new": str(new.get(field, "")),
                    }
                )

    def pub_map(source):
        return {c: publishable(r) for c, r in source.items()}

    old_pub = pub_map(baseline_rows) if baseline_rows else {}
    new_pub = pub_map(by_code)
    newly_pub = sorted(c for c in new_pub if new_pub[c] and not old_pub.get(c, False))
    newly_unpub = sorted(c for c in new_pub if not new_pub[c] and old_pub.get(c, False))

    kind_counts = collections.Counter(r.get("_kind") or "missing" for r in rows)
    return {
        "generated_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "pdf": str(pdf_path.relative_to(ROOT)) if pdf_path.is_relative_to(ROOT) else str(pdf_path),
        "pages_scanned": pages_scanned,
        "toc_entries": len(toc),
        "source_categories_used": len({r["category"] for r in rows}),
        "counts": counts,
        "image_kinds": dict(kind_counts),
        "baseline": baseline_counts,
        "delta": {
            "publishable": counts["publishable"] - baseline_counts.get("publishable", 0),
            "unpublished": counts["unpublished"] - baseline_counts.get("unpublished", 0),
            "rows_added": sorted(set(by_code) - set(baseline_rows)),
            "rows_removed": sorted(set(baseline_rows) - set(by_code)),
            "image_width_changes": width_changes,
            "flag_changes": flag_changes,
            "field_changes": field_changes,
            "newly_publishable": newly_pub,
            "newly_unpublished": newly_unpub,
        },
        "hero_audit": hero_audit,
        "duplicate_conflicts": duplicate_conflicts or [],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pdf", type=Path, default=DEFAULT_PDF)
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--report", type=Path, default=DEFAULT_REPORT)
    parser.add_argument("--baseline", type=Path, default=DEFAULT_BASELINE)
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Analyse and write the report only; do not write CSV or images.",
    )
    args = parser.parse_args()

    doc = fitz.open(args.pdf)
    toc = parse_toc(doc)
    if not toc:
        print("ERROR: could not parse the index pages", file=sys.stderr)
        return 1

    def category_for(page_number: int) -> str:
        found = [name for pdf_page, name in toc if pdf_page <= page_number]
        return found[-1] if found else ""

    all_rows: list[dict] = []
    hero_audit = {
        "hero_clips": 0,
        "hero_codes": 0,
        "hero_pages": 0,
        "multi_label_hero_clips": 0,
        "recovered_heroes": [],
        "hero_to_cutout": [],
    }
    hero_codes_seen: dict[str, dict] = {}
    for index in range(FIRST_PRODUCT_PAGE - 1, doc.page_count):
        page = doc[index]
        page_number = index + 1
        for clip, xref, width, height, _pno in hero_regions(page):
            hero_audit["hero_clips"] += 1
        rows, _ = extract_page(page, page_number, category_for(page_number))
        for row in rows:
            if row["_kind"] == "hero" and row["code"] not in hero_codes_seen:
                hero_codes_seen[row["code"]] = row
        all_rows.extend(rows)

    # Count every label instance of a code across the catalogue (after per-page
    # de-duplication of overprinted text).
    code_counts = collections.Counter(r["code"] for r in all_rows)

    # Merge repeated codes. If the code is listed several times with the same
    # product details (duplicate listing), keep the best instance (hero image).
    # If the listings genuinely conflict (different product / finish / size, or
    # different prices on the same page), keep the instance that matches the
    # baseline row so catalogue data is never silently replaced, and report it.
    baseline_rows = load_baseline(args.baseline)
    by_code: dict[str, list[dict]] = collections.defaultdict(list)
    for row in all_rows:
        by_code[row["code"]].append(row)

    def norm(value: str) -> str:
        return " ".join(str(value or "").lower().replace("(", " ").replace(")", " ").split())

    def row_score(row: dict):
        return (
            bool(str(row["mrp"]).strip()),
            int(row["_width"] or 0),
            bool(row["_xref"]),
            -len(row["review_flags"]),
        )

    def baseline_match(row: dict, old: dict) -> int:
        return sum(
            1
            for field in ("mrp", "finish", "finish_code", "size", "category", "source_page")
            if str(row.get(field, "")).strip() == str(old.get(field, "")).strip()
        )

    def same_listing(anchor: dict, other: dict) -> bool:
        if anchor is other:
            return True
        a, b = norm(anchor["category"]), norm(other["category"])
        if not a or not b or not (a in b or b in a):
            return False
        if norm(anchor["size"]) != norm(other["size"]):
            return False
        if anchor["finish_code"] and other["finish_code"]:
            if anchor["finish_code"] != other["finish_code"]:
                return False
        else:
            fa, fb = anchor["finish"], other["finish"]
            if fa and fb and fa != fb:
                return False
        if (
            anchor["source_page"] == other["source_page"]
            and str(anchor["mrp"]).strip()
            and str(other["mrp"]).strip()
            and str(anchor["mrp"]).strip() != str(other["mrp"]).strip()
        ):
            return False
        return True

    best: dict[str, dict] = {}
    duplicate_conflicts = []
    for code, instances in sorted(by_code.items()):
        old = baseline_rows.get(code)
        if len(instances) == 1:
            best[code] = dict(instances[0])
            continue
        if old:
            anchor = max(instances, key=lambda r: (baseline_match(r, old), row_score(r)))
        else:
            anchor = max(instances, key=row_score)
        compatible = [r for r in instances if same_listing(anchor, r)]
        chosen = dict(max(compatible, key=row_score))
        best[code] = chosen
        signature = lambda r: (
            str(r.get("mrp", "")).strip(),
            str(r.get("finish", "")).strip(),
            str(r.get("finish_code", "")).strip(),
            str(r.get("size", "")).strip(),
            str(r.get("category", "")).strip(),
        )
        variants = []
        for sig in sorted({signature(r) for r in instances}):
            variants.append(dict(zip(("mrp", "finish", "finish_code", "size", "category"), sig)))
        if len(variants) > 1:
            duplicate_conflicts.append(
                {
                    "code": code,
                    "chosen_page": chosen["source_page"],
                    "chosen": signature(chosen),
                    "instances": variants,
                    "kept_baseline": bool(old)
                    and baseline_match(chosen, old) > 0
                    and str(chosen.get("source_page")) == str(old.get("source_page")),
                }
            )

    final_rows = list(best.values())
    for row in final_rows:
        flags = list(row["review_flags"])
        if code_counts[row["code"]] > 1:
            flags.append(f"code appears {code_counts[row['code']]} times")
        row["review_flags"] = "; ".join(flags)

    # Audit hero coverage against the baseline.
    hero_audit["hero_codes"] = len(hero_codes_seen)
    hero_audit["hero_pages"] = len(
        {r["source_page"] for r in hero_codes_seen.values()}
    )
    for code, row in sorted(hero_codes_seen.items()):
        old = baseline_rows.get(code)
        if not old:
            continue
        old_w = int(old["image_width_px"]) if str(old["image_width_px"]).strip() else 0
        new_w = int(best[code]["_width"] or 0)
        if old_w < LOW_RES_LIMIT and new_w >= HERO_MIN_WIDTH:
            hero_audit["recovered_heroes"].append(
                {"code": code, "old_width": old_w, "new_width": new_w, "page": row["source_page"]}
            )
    for code, old in baseline_rows.items():
        old_w = int(old["image_width_px"]) if str(old["image_width_px"]).strip() else 0
        new = best.get(code)
        if old_w >= HERO_MIN_WIDTH and new and int(new["_width"] or 0) < HERO_MIN_WIDTH:
            hero_audit["hero_to_cutout"].append(
                {"code": code, "old_width": old_w, "new_width": int(new["_width"] or 0), "page": new["source_page"]}
            )

    # Write images (unless dry run) and finish rows.
    out_dir: Path = args.out_dir
    img_dir = out_dir / "images"
    if not args.dry_run:
        img_dir.mkdir(parents=True, exist_ok=True)
        # Remove stale jpgs from a previous extraction so the folder matches the CSV.
        for old_file in img_dir.glob("*.jpg"):
            old_file.unlink()
        cache: dict[int, tuple[bytes, int, int]] = {}
        manifest_images = []
        for row in final_rows:
            xref = row.get("_xref")
            if not xref:
                row["image_file"] = ""
                row["image_width_px"] = ""
                continue
            if xref not in cache:
                cache[xref] = extract_image(doc, xref)
            data, width, height = cache[xref]
            name = re.sub(r"[^\w-]", "_", row["code"]) + ".jpg"
            (img_dir / name).write_bytes(data)
            row["image_file"] = name
            row["image_width_px"] = str(width)
            row["_height"] = height
            if width < LOW_RES_LIMIT and "low-res photo" not in row["review_flags"]:
                row["review_flags"] = "; ".join(
                    [f for f in [row["review_flags"], "low-res photo"] if f]
                )
            manifest_images.append(
                {
                    "code": row["code"],
                    "file": name,
                    "width": width,
                    "height": height,
                    "kind": row.get("_kind") or "cutout",
                    "source_page": row["source_page"],
                    "xref": xref,
                }
            )
        with (out_dir / "image_manifest.json").open("w", encoding="utf-8") as fh:
            json.dump(
                {
                    "generated_at": dt.datetime.now(dt.timezone.utc).isoformat(),
                    "pdf": "data/source/SCUBA 2.pdf",
                    "images": manifest_images,
                },
                fh,
                indent=2,
            )
    else:
        # Dry run: width is already known from the PDF; low-res flags were set
        # while parsing based on that width.
        for row in final_rows:
            if row.get("_xref"):
                row["image_width_px"] = str(row["_width"])
                row["image_file"] = re.sub(r"[^\w-]", "_", row["code"]) + ".jpg"
                if int(row["_width"]) < LOW_RES_LIMIT and "low-res photo" not in row["review_flags"]:
                    row["review_flags"] = "; ".join(
                        [f for f in [row["review_flags"], "low-res photo"] if f]
                    )

    report = build_report(
        final_rows,
        baseline_rows,
        toc,
        args.pdf,
        doc.page_count,
        hero_audit,
        duplicate_conflicts,
    )
    args.report.parent.mkdir(parents=True, exist_ok=True)
    with args.report.open("w", encoding="utf-8") as fh:
        json.dump(report, fh, indent=2, ensure_ascii=False)

    if not args.dry_run:
        out_dir.mkdir(parents=True, exist_ok=True)
        with (out_dir / "scuba_all_products.csv").open(
            "w", newline="", encoding="utf-8-sig"
        ) as fh:
            writer = csv.DictWriter(fh, fieldnames=CSV_FIELDS)
            writer.writeheader()
            for row in sorted(final_rows, key=lambda r: (r["source_page"], r["code"])):
                writer.writerow({k: row.get(k, "") for k in CSV_FIELDS})

    c = report["counts"]
    b = report["baseline"]
    print(
        f"{'DRY RUN' if args.dry_run else 'EXTRACTED'}: rows={c['rows']} "
        f"unique={c['unique_codes']} price={c['with_price']} photo={c['with_photo']} "
        f"publishable={c['publishable']} unpublished={c['unpublished']}"
    )
    print(
        f"images: hero={report['image_kinds'].get('hero', 0)} "
        f"cutout={report['image_kinds'].get('cutout', 0)} "
        f"missing={report['image_kinds'].get('missing', 0)} "
        f"gte400={c['image_widths']['gte_400']} lt400={c['image_widths']['lt_400']}"
    )
    if b:
        print(
            f"baseline: publishable={b['publishable']} unpublished={b['unpublished']} "
            f"gte400={b['image_widths']['gte_400']} lt400={b['image_widths']['lt_400']}"
        )
    print(
        f"delta: publishable={report['delta']['publishable']:+d} "
        f"width_changes={len(report['delta']['image_width_changes'])} "
        f"flag_changes={len(report['delta']['flag_changes'])} "
        f"recovered_heroes={len(hero_audit['recovered_heroes'])} "
        f"hero_to_cutout={len(hero_audit['hero_to_cutout'])}"
    )
    print(f"report: {args.report}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
