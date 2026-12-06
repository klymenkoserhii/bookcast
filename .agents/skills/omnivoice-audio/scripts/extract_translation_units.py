#!/usr/bin/env python3
"""Extract translated-language units from bilingual chapter Markdown.

For the default UA label, converts each ``**UA:** ...`` line into
``{"para": n, "text": "..."}`` JSON for the OmniVoice audio generator.
Paragraph IDs advance at Markdown ``---`` separators. Numbered HTML
superscript footnote markers are omitted from spoken text.
"""
from __future__ import annotations

import argparse
import json
import re
from pathlib import Path


def extract_units(markdown: str, label: str) -> list[dict[str, object]]:
    units: list[dict[str, object]] = []
    para = 0
    pattern = re.compile(rf"^\*\*{re.escape(label)}:\*\*\s*(.*)$")
    for line_no, line in enumerate(markdown.splitlines(), start=1):
        if line.strip() == "---":
            para += 1
            continue
        match = pattern.match(line)
        if not match:
            continue
        text = re.sub(r"<sup>\s*\d+\s*</sup>", "", match.group(1)).strip()
        if not text:
            raise SystemExit(f"line {line_no}: empty {label} translation unit")
        units.append({"para": para, "text": text})
    if not units:
        raise SystemExit(f"no **{label}:** translation units found")
    return units


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path, help="bilingual chapter Markdown")
    parser.add_argument("--out", required=True, type=Path, help="output JSON path")
    parser.add_argument("--label", default="UA", help="Markdown language label (default: UA)")
    args = parser.parse_args()

    units = extract_units(args.input.read_text(encoding="utf-8"), args.label)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(units, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Extracted {len(units)} {args.label} units to {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
