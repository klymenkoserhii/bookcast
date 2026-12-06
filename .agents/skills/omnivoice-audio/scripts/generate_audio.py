#!/usr/bin/env python3
"""Generate a chapter WAV with one reusable OmniVoice voice-clone prompt.

Input JSON is a list of {"text": "...", "para": 0} records. For backward
compatibility, {"pl": "...", "para": 0} records are also accepted. The `para`
field is optional; a pause is inserted between adjacent units with different
paragraph IDs.
"""
from __future__ import annotations

import argparse
import json
import re
from pathlib import Path
from typing import Any


DEFAULT_SEED_TEXTS = {
    "pl": "Dzień dobry. Opowiem ci piękną historię.",
    "uk": "Доброго дня. Я розповім тобі цікаву історію.",
    "ukrainian": "Доброго дня. Я розповім тобі цікаву історію.",
}
DEFAULT_INSTRUCTION = "female, middle-aged, moderate pitch"


def read_units(path: Path) -> list[dict[str, Any]]:
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, list) or not data:
        raise SystemExit(f"{path}: expected a non-empty JSON list of text units")
    units = []
    for i, item in enumerate(data):
        if isinstance(item, str):
            unit = {"text": item, "para": i}
        elif isinstance(item, dict) and isinstance(item.get("text", item.get("pl")), str):
            unit = {"text": item.get("text", item.get("pl")), "para": item.get("para", i)}
        else:
            raise SystemExit(f"{path}: unit {i + 1} must be a string or have a string 'text' field")
        if not unit["text"].strip():
            raise SystemExit(f"{path}: unit {i + 1} is empty")
        units.append(unit)
    return units


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--units", required=True, type=Path, help="JSON list of narration text units")
    ap.add_argument("--out", required=True, type=Path, help="candidate WAV output")
    ap.add_argument("--times-out", required=True, type=Path, help="candidate AUDIO_TIMES JavaScript")
    ap.add_argument("--device", choices=("auto", "mps", "cuda", "cpu"), default="auto")
    ap.add_argument("--language", default="pl", help="OmniVoice language code or name (for example: pl, uk)")
    ap.add_argument("--speed", type=float, default=0.85, help="speaking speed; below 1 is slower")
    ap.add_argument("--instruction", default=DEFAULT_INSTRUCTION, help="voice-design instruction for the seed")
    ap.add_argument("--seed-text", default=None, help="exact transcript for the generated seed in --language")
    ap.add_argument("--seed-out", type=Path, default=None, help="optional WAV copy of generated voice seed")
    ap.add_argument("--ref-audio", type=Path, default=None, help="authorized reference recording to clone")
    ap.add_argument("--ref-text", default=None, help="exact transcript of --ref-audio")
    ap.add_argument("--seed", type=int, default=20261206, help="random seed")
    ap.add_argument("--num-step", type=int, default=32)
    ap.add_argument("--unit-pause", type=float, default=0.35)
    ap.add_argument("--paragraph-pause", type=float, default=0.7)
    ap.add_argument("--force", action="store_true", help="allow replacing the explicitly named output files")
    args = ap.parse_args()

    if not 0 < args.speed <= 2:
        ap.error("--speed must be greater than 0 and no greater than 2")
    if args.unit_pause < 0 or args.paragraph_pause < 0:
        ap.error("pause durations cannot be negative")
    if (args.ref_audio is None) != (args.ref_text is None):
        ap.error("provide both --ref-audio and --ref-text, or neither")
    if args.ref_audio is not None and not args.ref_audio.is_file():
        ap.error(f"reference audio does not exist: {args.ref_audio}")
    seed_text = args.seed_text or DEFAULT_SEED_TEXTS.get(args.language.lower())
    if args.ref_audio is None and not seed_text:
        ap.error(f"provide --seed-text for language {args.language!r}, or supply a reference recording")

    units = read_units(args.units)
    outputs = [args.out, args.times_out] + ([args.seed_out] if args.seed_out else [])
    existing = [str(p) for p in outputs if p.exists()]
    if existing and not args.force:
        raise SystemExit("refusing to overwrite existing output(s): " + ", ".join(existing) + "; use new candidate paths or --force")

    # Import after argument/file validation so --help and bad-input checks work
    # even outside the OmniVoice environment.
    import numpy as np
    import soundfile as sf
    import torch
    from omnivoice import OmniVoice

    if args.device == "auto":
        if torch.backends.mps.is_available():
            device = "mps"
        elif torch.cuda.is_available():
            device = "cuda"
        else:
            device = "cpu"
    else:
        device = args.device
    dtype = torch.float32 if device == "cpu" else torch.float16
    torch.manual_seed(args.seed)

    model = OmniVoice.from_pretrained("k2-fsa/OmniVoice", device_map=device, dtype=dtype)
    sample_rate = model.sampling_rate

    if args.ref_audio is not None:
        voice_prompt = model.create_voice_clone_prompt(
            ref_audio=str(args.ref_audio),
            ref_text=args.ref_text,
        )
    else:
        seed_audio = model.generate(
            text=seed_text,
            language=args.language,
            instruct=args.instruction,
            speed=args.speed,
            num_step=args.num_step,
        )[0]
        voice_prompt = model.create_voice_clone_prompt(
            ref_audio=(torch.from_numpy(seed_audio), sample_rate),
            ref_text=seed_text,
        )
        if args.seed_out:
            args.seed_out.parent.mkdir(parents=True, exist_ok=True)
            sf.write(args.seed_out, seed_audio, sample_rate, subtype="PCM_16")

    silence_unit = np.zeros(round(sample_rate * args.unit_pause), dtype=np.float32)
    silence_paragraph = np.zeros(round(sample_rate * args.paragraph_pause), dtype=np.float32)
    chunks: list[np.ndarray] = []
    starts: list[float] = []
    cursor = 0

    for i, unit in enumerate(units):
        generated = model.generate(
            text=unit["text"],
            language=args.language,
            voice_clone_prompt=voice_prompt,
            speed=args.speed,
            num_step=args.num_step,
        )
        samples = np.asarray(generated[0], dtype=np.float32).reshape(-1)
        if not len(samples) or not np.isfinite(samples).all():
            raise RuntimeError(f"OmniVoice produced empty or non-finite audio for unit {i + 1}")
        starts.append(cursor / sample_rate)
        chunks.append(samples)
        cursor += len(samples)
        if i + 1 < len(units):
            pause = silence_paragraph if unit["para"] != units[i + 1]["para"] else silence_unit
            chunks.append(pause)
            cursor += len(pause)
        print(f"Generated unit {i + 1}/{len(units)}", flush=True)

    audio = np.concatenate(chunks)
    duration = len(audio) / sample_rate
    if len(starts) != len(units) or any(a >= b for a, b in zip(starts, starts[1:])):
        raise RuntimeError("generated timestamps are not one-per-unit and strictly increasing")

    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.times_out.parent.mkdir(parents=True, exist_ok=True)
    sf.write(args.out, audio, sample_rate, subtype="PCM_16")
    lines = ["const AUDIO_TIMES = ["]
    for i, start in enumerate(starts):
        comment = re.sub(r"[\r\n]+", " ", units[i]["text"])[:72]
        lines.append(f"  {start:.2f}, // [{i}] {comment}")
    lines.append("];")
    args.times_out.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"Saved candidate WAV: {args.out} ({sample_rate} Hz, {duration:.2f}s)")
    print(f"Saved unit start times: {args.times_out} ({len(starts)} entries)")
    if args.seed_out:
        print(f"Saved voice seed: {args.seed_out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
