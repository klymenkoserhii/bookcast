#!/usr/bin/env python3
"""build_pl_source.py — turn the raw ASR transcript into the Polish source text.

Input : mp3/uprzejmie-napadam.asr.txt   (faster-whisper output, one segment per line)
Output: scena-teatralna-trojki.txt      (source for book.config.json, kind "txt")
        work/low-confidence-review.md   (items to spot-check against the audio)

The ASR text stays authoritative: this script only (a) drops the timestamps,
(b) groups segments into paragraphs, (c) applies a short list of reviewed
corrections (mishearings / grammar / punctuation), and (d) normalises the
pani/pani casing. Anything uncertain is kept verbatim and listed in the review
file instead of being guessed.

Only the "Rozdział 1: ..." section of the source txt is written, so future
episodes appended as Rozdział 2+ are never clobbered.

Usage: ./.venv-asr/bin/python build_pl_source.py   (or python3)
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
RAW = HERE / "mp3" / "uprzejmie-napadam.asr.txt"
OUT = HERE / "scena-teatralna-trojki.txt"
REVIEW = HERE / "work" / "low-confidence-review.md"

HEADING = "Rozdział 1: Uprzejmie napadam"

# Paragraph grouping: 1-based inclusive line ranges of the raw transcript.
# Lines outside any range become their own paragraph.
MERGES = [
    (2, 5), (6, 8), (9, 14), (15, 17), (18, 24), (25, 28), (29, 31),
    (48, 49), (55, 57), (63, 65), (68, 69), (73, 74), (80, 84), (85, 86),
    (87, 89), (93, 94), (97, 98), (102, 103), (109, 110), (122, 124),
    (133, 135), (136, 138), (141, 143), (144, 146), (149, 150), (151, 157),
    (158, 161), (172, 173), (180, 181), (185, 186), (210, 212), (213, 214),
    (216, 217), (222, 223), (227, 228), (234, 236), (240, 242), (247, 248),
    (253, 254), (268, 269), (270, 271), (272, 273), (275, 276), (282, 284),
    (290, 291), (293, 294), (300, 301), (302, 304), (311, 313), (314, 315),
    (317, 321), (324, 325), (326, 327), (344, 345), (352, 353), (359, 361),
    (362, 365), (370, 371), (372, 375), (376, 377), (379, 380), (384, 385),
    (387, 388), (397, 398), (402, 408), (409, 410), (413, 414), (419, 420),
    (421, 422), (440, 442), (447, 448), (451, 453), (454, 455), (457, 460),
    (467, 470), (475, 478), (479, 483), (488, 489), (491, 493), (497, 499),
    (509, 511), (514, 516), (525, 526), (529, 531), (549, 552), (554, 555),
    (556, 558), (559, 561), (563, 565), (566, 568), (570, 571), (572, 573),
    (575, 576), (577, 578), (579, 583), (584, 595),
]

# Pairs where the second line continues the first line's sentence (no period
# should be inserted between them). All other merged joins get ". " when the
# first line has no terminal punctuation.
CONT = {
    (9, 10), (87, 88), (88, 89), (160, 161), (379, 380),
    (402, 403), (403, 404), (405, 406), (406, 407), (413, 414),
    (525, 526), (570, 571), (577, 578),
    # end credits are one run-on list; rewritten explicitly below
    (587, 588), (591, 592), (592, 593), (593, 594), (594, 595),
}

# Reviewed corrections: exact strings from the transcript -> accepted text.
CORRECTIONS = [
    ("Reżyseria Julia Mark.\n", None),  # handled by credits block below
    ("po prostu samknij oczka", "po prostu zamknij oczka"),
    ("i nie krzyczę.", "i nie krzyczeć."),
    ("No przefie panu.", "No przecież panu…"),
    ("nie rozmuchuje.", "nie rozdmuchuje."),
    ("Niech mnie pan rozłoży.", "Niech mnie pan rozwiąże."),
    ("jak to dopiero panią związała.", "jak to, dopiero panią związałem."),
    ("Ja to wypłacze, to czterolatek.", "Ja to wypłaczę, to czterolatek."),
    ("A nie mogło pan związać", "A nie mógł pan związać"),
    ("Bardzo, Pana proszę, no.", "Bardzo pana proszę, no."),
    ("zobaczy jakąś wartość tej kupie łachów",
     "zobaczy jakąś wartość w tej kupie łachów"),
    ("czuję się prawie mającno", "czuję się prawie majętna"),
    ("Może wpadnie pani w jakiś świetny pomysł",
     "Może wpadnie pani na jakiś świetny pomysł"),
    ("pod tym zdanie?", "pod tym zdaniem?"),
    ("I związek.", "I związać."),
    ("Ale ubudzi pani dziecko.", "Ale obudzi pani dziecko."),
    ("że kieruję tobą ambicja", "że kieruje tobą ambicja"),
    ("jak w jakimś śniegu.", "jak w jakimś śnie."),
    ("a pan zdejmuje kominiark?", "a pan zdejmuje kominiarkę?"),
    ("Prosił pan, żeby mnie krzyczała", "Prosił pan, żebym nie krzyczała"),
    ("Oj, chłopce i te wasze zabawki.", "Oj, chłopcy i te wasze zabawki."),
    ("Wiem, ale to pani powtórzyło, to zdanie o zegarku.",
     "Wiem, ale to pani powtórzyła to zdanie o zegarku."),
    ("Znaczy obezwładnienie go tak chciała.",
     "Znaczy, obezwładnić go — tak chciałam."),
    ("Nie w kich dmuchał i nie ze mną takie",
     "Nie w tego dmucha, i nie ze mną takie"),
    ("w tej tak stresującej i niecodziennej, jak nasza sytuacja jest szczególnie ważny.",
     "w tej, tak stresującej i niecodziennej, jak nasza sytuacja, jest szczególnie ważny."),
    # continuation joins must not leave mid-sentence capitals
    ("proszę iść Po niego powoli Bez żadnych gwałtownych ruchów.",
     "proszę iść po niego powoli bez żadnych gwałtownych ruchów."),
]

# Credits rewrite (paragraph 584-595, after joins).
CREDITS = [
    ("Wystąpili Samotna Matka. Agnieszka Więdłocha. Zbir Antoni Pawlicki.",
     "Wystąpili: Samotna Matka — Agnieszka Więdłocha. Zbir — Antoni Pawlicki."),
    ("Muzyka Szymon Burnos Reżyseria dźwięku Andrzej Brzoska "
     "Realizacja nagrania Maciek Mucha, Paweł Lipiec "
     "Kierownictwo produkcji Beata Jankowska Reżyseria Julia Mark.",
     "Muzyka: Szymon Burnos. Reżyseria dźwięku: Andrzej Brzoska. "
     "Realizacja nagrania: Maciek Mucha, Paweł Lipiec. "
     "Kierownictwo produkcji: Beata Jankowska. Reżyseria: Julia Mark."),
    ("Reżyseria Julia Mark.", "Reżyseria: Julia Mark."),
]

# Uncertain items kept verbatim (reported for an ear-check).
REVIEW_ITEMS = [
    (144, "Śpij, proszę cię, płakam cię już, śpina.",
     "nieczytelne — possible misspeak or baby-talk; verify wording"),
    (305, "Ja wiele widziałem i naprawdę mam do pani częściowej na gości w pełni profesjonalne podejście.",
     "all words ≥0.95 prob — likely verbatim (comic stumble?), verify"),
    (323, "Prosił pan, żebym nie krzyczała. (ASR: „żeby mnie krzyczała”)",
     "corrected from context; confirm against audio"),
    (590, "Rady, dzięki.", "unclear opening word (prob 0.56)"),
    (842, "Cholera, na podwójna ksemka.", "„ksemka” prob 0.57 — verify the word"),
    (1198, "Cia.", "prob 0.48 — single interjection, verify"),
    (1336, "Sugeruje pan…", "truncated line, verify intended ending"),
    (1760, "na najbardziej żadnej z żadnych ulic",
     "all words ≥0.99 — likely verbatim comic phrasing, verify"),
    (519, "Mistrz? Rabunku w wadze M3.", "„w wadze M3” unclear, verify"),
    (788, "Tu stale.", "unclear fragment, verify"),
]


def load_lines() -> list[str]:
    out = []
    for raw in RAW.read_text(encoding="utf-8").splitlines():
        m = re.match(r"^\[\s*[\d.]+-\s*[\d.]+\]\s*(.*)$", raw)
        if not m:
            raise SystemExit(f"unexpected transcript line: {raw!r}")
        out.append(m.group(1).strip())
    if len(out) != 595:
        raise SystemExit(f"expected 595 segments, got {len(out)}")
    return out


def join(lines: list[str], a: int, b: int) -> str:
    """Join 1-based lines [a..b] into one paragraph."""
    text = lines[a - 1]
    for i in range(a + 1, b + 1):
        nxt = lines[i - 1]
        if (i - 1, i) in CONT or text.endswith((",", ";", ":", "…")) \
                or text.endswith((".", "!", "?")):
            text += " " + nxt
        else:
            text += ". " + nxt
    return text


def finish(text: str) -> str:
    text = re.sub(r"\s+", " ", text).strip()
    if text.endswith((",", ";", ":")):
        text = text[:-1] + "."
    elif text and text[-1] not in ".!?…":
        text += "."
    return text


def main() -> int:
    lines = load_lines()
    starts = {a: b for a, b in MERGES}
    covered = set()
    for a, b in MERGES:
        covered.update(range(a, b + 1))
    for i in range(1, len(lines) + 1):
        if i in covered and i not in starts and not any(a < i <= b for a, b in MERGES):
            raise SystemExit(f"line {i} inside a merge but not a start")

    paragraphs: list[str] = []
    i = 1
    while i <= len(lines):
        if i in starts:
            paragraphs.append(finish(join(lines, i, starts[i])))
            i = starts[i] + 1
        else:
            paragraphs.append(finish(lines[i - 1]))
            i += 1

    text = "\n\n".join(paragraphs)

    for old, new in CORRECTIONS:
        if new is None:
            continue
        n = text.count(old)
        if n != 1:
            raise SystemExit(f"correction matched {n}x (expected 1): {old[:60]!r}")
        text = text.replace(old, new)

    for old, new in CREDITS:
        n = text.count(old)
        if n != 1:
            raise SystemExit(f"credits matched {n}x (expected 1): {old[:60]!r}")
        text = text.replace(old, new)

    # Polish dialogue uses lowercase pan/pani/cię — except at a sentence start.
    text = re.sub(r"\bPani\b", "pani", text)
    text = re.sub(r"\bPan\b", "pan", text)
    text = re.sub(r"\bCię\b", "cię", text)
    text = re.sub(r"\bCiebie\b", "ciebie", text)
    text = re.sub(r"\bPana\b", "pana", text)
    text = re.sub(r"(^|[.!?…]\s+)(pan\b)", r"\1Pan", text, flags=re.M)
    text = re.sub(r"(^|[.!?…]\s+)(pani\b)", r"\1Pani", text, flags=re.M)

    section = f"{HEADING}\n\n{text}\n"
    # Only replace our own chapter section; never clobber future Rozdział N+.
    if OUT.exists():
        whole = OUT.read_text(encoding="utf-8")
        heads = list(re.finditer(r"^Rozdział \d+:.*$", whole, flags=re.M))
        own = next((m for m in heads if m.group(0) == HEADING), None)
        if own and len(heads) > 1:
            start = own.start()
            nxt = next((m.start() for m in heads if m.start() > start), len(whole))
            while nxt > start and whole[nxt - 1] == "\n":
                nxt -= 1
            OUT.write_text(whole[:start] + section + whole[nxt:].lstrip("\n"), encoding="utf-8")
            print(f"[out] replaced section {HEADING!r} in {OUT.name}")
        else:
            OUT.write_text(section, encoding="utf-8")
    else:
        OUT.write_text(section, encoding="utf-8")

    mid = re.findall(r"[a-ząćęłńóśźż] [A-Z][a-ząćęłńóśźż]", text)
    if mid:
        print(f"[warn] {len(mid)} mid-sentence capital(s): {sorted(set(mid))}")

    paras = text.split("\n\n")
    words = len(re.findall(r"\S+", text))
    print(f"[out] {OUT.name}: {len(paras)} paragraphs, {words} words, "
          f"{len(text)} chars")

    REVIEW.parent.mkdir(exist_ok=True)
    rows = ["# Low-confidence review (ASR vs cleaned source)",
            "",
            "Timestamps are from `mp3/uprzejmie-napadam.asr.json`. Items kept verbatim "
            "or corrected on context — spot-check against the audio.", ""]
    for t, what, why in REVIEW_ITEMS:
        rows.append(f"- [{t // 60}:{t % 60:02d}] {what} — *{why}*")
    rows.append("")
    REVIEW.write_text("\n".join(rows), encoding="utf-8")
    print(f"[out] {REVIEW.relative_to(HERE)}: {len(REVIEW_ITEMS)} items")
    return 0


if __name__ == "__main__":
    sys.exit(main())
