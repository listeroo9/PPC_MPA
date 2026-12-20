"""Builds the PDF report fonts (src/assets/fonts/NotoSansReport-*.ttf). Developer tool only: the application build never runs it.

Why: jsPDF and jspdf-autotable draw each text run in one font (no per-glyph fallback), and Noto Sans alone has no
U+2264/U+2265 (less/greater-than or equal), arrows or check marks. Each output weight is therefore Noto Sans (unhinted,
whole character map) plus the characters it lacks, taken from Noto Sans Math (arrows, mathematical operators) and Noto Sans
Symbols 2 (check and cross marks, ballot boxes, geometric shapes). The donor glyphs are regular weight in both outputs.

Licence: all three sources are SIL Open Font License 1.1 with no Reserved Font Name; the modified fonts stay under OFL 1.1
(src/assets/fonts/OFL.txt) and are renamed "Noto Sans Report" so they are not mistaken for the upstream fonts.

Usage (Python 3 with fontTools; run from the repository root):
  python -X utf8 scripts/report-font/build_report_font.py <directory with the upstream unhinted TTFs>
Inputs (https://github.com/notofonts/notofonts.github.io, fonts/<Family>/unhinted/ttf/):
  NotoSans-Regular.ttf, NotoSans-Bold.ttf, NotoSansMath-Regular.ttf, NotoSansSymbols2-Regular.ttf
Outputs: src/assets/fonts/NotoSansReport-Regular.ttf, NotoSansReport-Bold.ttf, src/app/lib/reportFontCoverage.ts
"""

import hashlib
import sys
from pathlib import Path

from fontTools import subset
from fontTools.merge import Merger
from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parents[2]
OUT_FONTS = ROOT / "src" / "assets" / "fonts"
OUT_COVERAGE = ROOT / "src" / "app" / "lib" / "reportFontCoverage.ts"

# Ranges taken from the donors, only for code points Noto Sans does not already have.
MATH_RANGES = [(0x2190, 0x21FF), (0x2200, 0x22FF), (0x2300, 0x23FF)]  # arrows, mathematical operators, misc technical
SYMBOL_RANGES = [(0x25A0, 0x25FF), (0x2600, 0x26FF), (0x2700, 0x27BF)]  # geometric shapes, misc symbols, dingbats
DROP_TABLES = ["GSUB", "GPOS", "GDEF", "MATH", "BASE", "JSTF", "DSIG", "fpgm", "prep", "cvt ", "gasp", "hdmx", "LTSH", "VDMX", "kern", "vhea", "vmtx"]


def options() -> subset.Options:
    opts = subset.Options()
    opts.layout_features = []  # jsPDF does not shape text (no GSUB/GPOS use)
    opts.hinting = False
    opts.drop_tables += DROP_TABLES
    opts.notdef_outline = True
    opts.name_IDs = ["*"]
    opts.name_languages = ["*"]
    opts.glyph_names = False
    opts.legacy_kern = False
    return opts


def subset_font(path: Path, unicodes: list[int]) -> TTFont:
    font = TTFont(path)
    sub = subset.Subsetter(options())
    sub.populate(unicodes=unicodes)
    sub.subset(font)
    return font


def ranges(spec: list[tuple[int, int]]) -> list[int]:
    return [cp for start, end in spec for cp in range(start, end + 1)]


def rename(font: TTFont, style: str) -> None:
    family = "Noto Sans Report"
    full = f"{family} {style}"
    ps = f"NotoSansReport-{style}"
    for record in font["name"].names:
        if record.nameID in (1, 16):
            record.string = family
        elif record.nameID in (4,):
            record.string = full
        elif record.nameID == 6:
            record.string = ps
        elif record.nameID == 3:
            record.string = f"{ps};derived from Noto Sans, Noto Sans Math and Noto Sans Symbols 2"


def build(src: Path, style: str) -> set[int]:
    base_path = src / f"NotoSans-{style}.ttf"
    base_cmap = set(TTFont(base_path).getBestCmap())
    tmp = OUT_FONTS / ".build"
    tmp.mkdir(parents=True, exist_ok=True)
    parts = []
    base = subset_font(base_path, sorted(base_cmap))
    base_out = tmp / f"base-{style}.ttf"
    base.save(base_out)
    parts.append(base_out)
    covered = set(base_cmap)
    for donor, spec in (("NotoSansMath-Regular.ttf", MATH_RANGES), ("NotoSansSymbols2-Regular.ttf", SYMBOL_RANGES)):
        donor_cmap = set(TTFont(src / donor).getBestCmap())
        wanted = [cp for cp in ranges(spec) if cp in donor_cmap and cp not in covered]
        font = subset_font(src / donor, wanted)
        out = tmp / f"{Path(donor).stem}-{style}.ttf"
        font.save(out)
        parts.append(out)
        covered.update(wanted)
    merged = Merger(options=subset.Options()).merge([str(p) for p in parts])
    rename(merged, style)
    # OFL 1.1 requires every source's copyright notice to travel with the font; the merge keeps only the base font's
    notices = []
    for path in (base_path, src / "NotoSansMath-Regular.ttf", src / "NotoSansSymbols2-Regular.ttf"):
        notice = TTFont(path)["name"].getDebugName(0)
        if notice and notice not in notices:
            notices.append(notice)
    for record in merged["name"].names:
        if record.nameID == 0:
            record.string = " ".join(notices)
    # reproducible output: keep the upstream font's timestamps instead of the build time
    merged.recalcTimestamp = False
    upstream_font = TTFont(base_path)
    upstream = upstream_font["head"]
    merged["head"].created = upstream.created
    merged["head"].modified = upstream.modified
    # Noto Sans's own vertical metrics (the merge keeps the largest of the donors: Symbols 2 descends to -630 units), so PDF
    # viewers size selection and text boxes as for Noto Sans
    for attribute in ("ascent", "descent", "lineGap"):
        setattr(merged["hhea"], attribute, getattr(upstream_font["hhea"], attribute))
    for attribute in ("sTypoAscender", "sTypoDescender", "sTypoLineGap", "usWinAscent", "usWinDescent"):
        setattr(merged["OS/2"], attribute, getattr(upstream_font["OS/2"], attribute))
    final = OUT_FONTS / f"NotoSansReport-{style}.ttf"
    merged.save(final)
    for p in parts:
        p.unlink()
    tmp.rmdir()
    result = set(TTFont(final).getBestCmap())
    missing = covered - result
    if missing:
        raise SystemExit(f"{style}: merge lost {len(missing)} code points, e.g. {sorted(missing)[:5]}")
    return result


def compact_ranges(cps: list[int]) -> list[tuple[int, int]]:
    out: list[tuple[int, int]] = []
    for cp in cps:
        if out and cp == out[-1][1] + 1:
            out[-1] = (out[-1][0], cp)
        else:
            out.append((cp, cp))
    return out


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    src = Path(sys.argv[1])
    OUT_FONTS.mkdir(parents=True, exist_ok=True)
    regular = build(src, "Regular")
    bold = build(src, "Bold")
    # jsPDF reads only the Basic Multilingual Plane character map (cmap format 4): supplementary-plane glyphs cannot be drawn
    shared = sorted(cp for cp in regular & bold if cp <= 0xFFFF)
    pairs = compact_ranges(shared)
    body = ",\n".join(f"  [0x{a:04X}, 0x{b:04X}]" for a, b in pairs)
    OUT_COVERAGE.write_text(
        "// Generated by scripts/report-font/build_report_font.py: do not edit by hand.\n"
        "/** Code points both PDF report fonts (Noto Sans Report Regular and Bold) can draw with jsPDF (BMP only), as inclusive [first, last] ranges. */\n"
        f"export const REPORT_FONT_COVERAGE: ReadonlyArray<readonly [number, number]> = [\n{body},\n];\n",
        encoding="utf-8",
        newline="\n",
    )
    for style in ("Regular", "Bold"):
        path = OUT_FONTS / f"NotoSansReport-{style}.ttf"
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        print(f"{path.name}: {path.stat().st_size} bytes, sha256 {digest}")
    for name in ("NotoSans-Regular.ttf", "NotoSans-Bold.ttf", "NotoSansMath-Regular.ttf", "NotoSansSymbols2-Regular.ttf"):
        print(f"input {name}: sha256 {hashlib.sha256((src / name).read_bytes()).hexdigest()}")
    print(f"{len(shared)} code points in {len(pairs)} ranges -> {OUT_COVERAGE.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
