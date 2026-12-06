#!/usr/bin/env python3
"""Generate the Polish chapter narration with the neighboring OmniVoice install."""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import soundfile as sf
import torch
from omnivoice import OmniVoice


ROOT = Path(__file__).resolve().parents[2]
WORK = Path(__file__).resolve().parent
UNITS = json.loads((WORK / "units.json").read_text(encoding="utf-8"))
OUT = WORK / "chapter-05.wav"
OUT_TMP = WORK / "chapter-05.voice-clone.wav"
TIMES_OUT = ROOT / "chapter-05.audio-times.js"
TIMES_TMP = WORK / "chapter-05.voice-clone.audio-times.js"
BATCH_SIZE = 1
SPEAKING_SPEED = 0.85
SAMPLE_RATE = 24_000
PAUSE_UNIT_SECONDS = 0.35
PAUSE_PARAGRAPH_SECONDS = 0.7
INSTRUCT = "female, middle-aged, moderate pitch"
VOICE_SEED_TEXT = "Dzień dobry. Opowiem ci piękną historię."


def main() -> None:
    torch.manual_seed(20261206)
    model = OmniVoice.from_pretrained(
        "k2-fsa/OmniVoice", device_map="mps", dtype=torch.float16
    )
    seed_audio = model.generate(
        text=VOICE_SEED_TEXT,
        language="pl",
        instruct=INSTRUCT,
        speed=SPEAKING_SPEED,
        num_step=32,
    )[0]
    voice_prompt = model.create_voice_clone_prompt(
        ref_audio=(torch.from_numpy(seed_audio), SAMPLE_RATE),
        ref_text=VOICE_SEED_TEXT,
    )
    chunks: list[np.ndarray] = []
    starts: list[float] = []
    cursor = 0
    silence_unit = np.zeros(round(SAMPLE_RATE * PAUSE_UNIT_SECONDS), dtype=np.float32)
    silence_paragraph = np.zeros(
        round(SAMPLE_RATE * PAUSE_PARAGRAPH_SECONDS), dtype=np.float32
    )

    for start in range(0, len(UNITS), BATCH_SIZE):
        batch = UNITS[start : start + BATCH_SIZE]
        generated = model.generate(
            text=[unit["pl"] for unit in batch],
            language="pl",
            voice_clone_prompt=voice_prompt,
            speed=SPEAKING_SPEED,
            num_step=32,
        )
        for offset, (unit, audio) in enumerate(zip(batch, generated)):
            samples = np.asarray(audio, dtype=np.float32).reshape(-1)
            starts.append(cursor / SAMPLE_RATE)
            chunks.append(samples)
            cursor += len(samples)
            absolute_index = start + offset
            if absolute_index + 1 < len(UNITS):
                next_unit = UNITS[absolute_index + 1]
                pause = (
                    silence_paragraph
                    if next_unit["para"] != unit["para"]
                    else silence_unit
                )
                chunks.append(pause)
                cursor += len(pause)
        print(f"Generated units {start + 1}-{start + len(batch)}/{len(UNITS)}", flush=True)

    audio = np.concatenate(chunks)
    sf.write(OUT_TMP, audio, SAMPLE_RATE, subtype="PCM_16")
    TIMES_TMP.write_text(
        "const AUDIO_TIMES = [\n"
        + "".join(f"  {start:.2f}, // [{i}] {UNITS[i]['pl'][:72]}\n"
                  for i, start in enumerate(starts))
        + "];\n",
        encoding="utf-8",
    )
    print(f"Saved candidate audio {OUT_TMP} ({len(audio) / SAMPLE_RATE:.1f}s)")
    print(f"Saved candidate unit start times {TIMES_TMP} ({len(starts)} entries)")


if __name__ == "__main__":
    main()
