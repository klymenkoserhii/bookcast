#!/usr/bin/env python3
"""Transcribe generated dictionary clips and build an ear-review page.

Splits each clip at the pause between the Polish term and the Ukrainian
translation, transcribes both halves with OmniVoice's Whisper ASR, and writes
`audio-checks.json` plus `review.html` into the review directory.
"""

import argparse
import json
import re
import subprocess
import sys
import unicodedata
from pathlib import Path

from build_dictionary_audio import ROOT, read_pairs


def normalized(text):
    text = unicodedata.normalize("NFKD", text.casefold())
    text = "".join(char for char in text if not unicodedata.combining(char))
    return re.sub(r"[^\w]+", " ", text, flags=re.UNICODE).strip()


def silence_split(path, duration):
    result = subprocess.run(
        ["ffmpeg", "-nostdin", "-hide_banner", "-i", str(path), "-af",
         "silencedetect=noise=-35dB:d=0.25", "-f", "null", "-"],
        capture_output=True, text=True, check=True,
    )
    ends = [float(value) for value in re.findall(r"silence_end: ([\d.]+)", result.stderr)]
    if not ends:
        return duration / 2, duration
    boundary = max(ends, key=lambda end: min(end, duration - end))
    return boundary, duration - boundary


def probe(path):
    duration = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration",
         "-of", "default=noprint_wrappers=1:nokey=1", str(path)],
        capture_output=True, text=True, check=True,
    ).stdout.strip()
    return float(duration)


def check_clips(pairs, output, transcriber, skip=frozenset()):
    manifest = json.loads((output / "manifest.json").read_text(encoding="utf-8"))
    checks = []
    todo = [key for key in manifest["clips"] if key not in skip]
    for position, key in enumerate(todo, start=1):
        term, translation = pairs[key]
        clip = output / f"{key}.webm"
        duration = probe(clip)
        pl_end, uk_start = silence_split(clip, duration)
        parts = {}
        for language, text, start, end in (
            ("pl", term, 0, pl_end),
            ("uk", translation, uk_start, duration),
        ):
            piece = output / f".check-{key}-{language}.wav"
            subprocess.run(
                ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
                 "-i", str(clip), "-ss", f"{start:.3f}", "-to", f"{end:.3f}",
                 "-ac", "1", str(piece)],
                check=True,
            )
            try:
                # Force Whisper's language per half: auto-detection often
                # reads Ukrainian as Russian spelling (ы/и), which flags
                # otherwise correct clips.
                asr = transcriber(str(piece), language).strip()
            finally:
                piece.unlink(missing_ok=True)
            parts[language] = {
                "asr": asr,
                "match": normalized(asr) == normalized(text)
                         or normalized(asr).replace(" ", "") == normalized(text).replace(" ", ""),
            }
        checks.append({
            "key": key, "term": term, "translation": translation,
            "duration": round(duration, 3), "bytes": clip.stat().st_size,
            "parts": parts,
        })
        print(f"[{position}/{len(todo)}] {term} → {translation}", flush=True)
    return checks


def write_review(checks, output, profile):
    flagged = [entry for entry in checks if not all(part["match"] for part in entry["parts"].values())]
    rows = []
    for index, entry in enumerate(checks, start=1):
        marks = "".join(
            f'<strong>Check by ear</strong><small>Automatic transcript: '
            f'<span lang="{language}">{entry["parts"][language]["asr"]}</span></small>'
            for language in ("pl", "uk") if not entry["parts"][language]["match"]
        )
        rows.append(
            f'<li><div><span lang="pl">{entry["term"]}</span> → '
            f'<span lang="uk">{entry["translation"]}</span> {marks}</div>'
            f'<audio controls preload="none" aria-label="Clip {index}: {entry["term"]} — '
            f'{entry["translation"]}" src="{entry["key"]}.webm"></audio>'
            f'<small>{entry["duration"]:.2f} s</small></li>'
        )
    note = (
        f'<p>{len(flagged)} of {len(checks)} clips are marked for a closer listen because '
        'automatic speech recognition returned a different word. Please listen to the full '
        'batch before approving it.</p>' if flagged else
        f'<p>Automatic speech recognition matched all {len(checks)} clips. '
        'Please listen to the full batch before approving it.</p>'
    )
    (output / "review.html").write_text(
        '<!doctype html>\n<html lang="en"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
        '<title>Bookcast — Dictionary audio review</title>\n<style>\n'
        ':root { color-scheme: light dark; } body { max-width: 46rem; margin: 2rem auto; '
        'padding: 0 1rem; font: 1rem/1.5 system-ui, sans-serif; }\n'
        'li { padding: .8rem 0; border-bottom: 1px solid GrayText; } '
        'audio { display: block; max-width: 100%; margin-top: .35rem; }\n'
        'small { display: block; color: GrayText; } strong { margin-inline-start: .5rem; }\n'
        '</style></head><body><h1>Dictionary audio review</h1>\n'
        f'<p>{len(checks)} clips · {profile}</p>\n{note}\n<ol>' + "".join(rows) + '</ol>\n'
        '</body></html>\n',
        encoding="utf-8",
    )
    return flagged


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pairs", type=Path, help="full dictionary-pairs.json for the review folder")
    parser.add_argument("--output", type=Path, default=ROOT / "work" / "dictionary-audio")
    parser.add_argument("--only-new", action="store_true",
                        help="check only clips missing from the previous audio-checks.json")
    args = parser.parse_args()
    try:
        output = args.output.resolve()
        pairs = read_pairs(args.pairs)
        manifest = json.loads((output / "manifest.json").read_text(encoding="utf-8"))
        checks_file = output / "audio-checks.json"
        previous = json.loads(checks_file.read_text(encoding="utf-8")) if checks_file.exists() else []
        done = {entry["key"] for entry in previous} if args.only_new else set()

        from omnivoice import OmniVoice
        model = OmniVoice.from_pretrained(
            "k2-fsa/OmniVoice", device_map="cpu", dtype="float32")
        model.load_asr_model()

        def transcribe(path, language):
            return model._asr_pipe(
                path, generate_kwargs={"language": language, "task": "transcribe"}
            )["text"].strip()

        fresh = check_clips(pairs, output, transcribe, done)
        merged = {entry["key"]: entry for entry in previous}
        merged.update({entry["key"]: entry for entry in fresh if entry["key"] not in done})
        checks = [merged[key] for key in manifest["clips"] if key in merged]
        checks_file.write_text(json.dumps(checks, ensure_ascii=False, indent=2) + "\n",
                               encoding="utf-8")
        flagged = write_review(checks, output, manifest.get("voiceProfile", "unknown voice profile"))
    except (OSError, ValueError, subprocess.CalledProcessError, KeyError) as error:
        print(f"Dictionary audio check: {error}", file=sys.stderr)
        return 1
    print(f"Checked {len(fresh)} clips; {len(flagged)} flagged for review: {output / 'review.html'}")
    for entry in flagged:
        parts = ", ".join(
            f'{language}: "{entry["parts"][language]["asr"]}"'
            for language in ("pl", "uk") if not entry["parts"][language]["match"]
        )
        print(f'  {entry["term"]} → {entry["translation"]} ({parts})')
    return 0


if __name__ == "__main__":
    sys.exit(main())
