---
name: omnivoice-audio
description: Generate chapter narration with OmniVoice from either original text or its translation. Use whenever the user asks for chapter/book audio, narration of a translation (especially Ukrainian text in a PL/UA reader), OmniVoice, voice cloning, or a repeatable voice-consistent audio workflow. Produces reviewable per-unit audio and timestamps; requires explicit user listening approval before publishing audio or updating a reader.
---

# OmniVoice chapter narration

Generate narration from a chapter's original text or translation using OmniVoice, with one consistent voice across independently synthesized units. Keep generated audio reviewable and separate from published assets until the user approves it.

## Preconditions

- Identify the book/chapter folder, the authoritative Polish text, and where the user's OmniVoice Python environment is installed. Do not assume the environment is the neighboring `../OmniVoice`; inspect the workspace and ask if its location is unclear.
- For a PL/UA study chapter, use `bilingual-audio-reader`'s `extract_units.py` to prepare a JSON list of `{ "para": n, "pl": "..." }` units when narrating Polish. For Ukrainian or another language, provide `{ "para": n, "text": "..." }` units from the corresponding translation. Keep every source unit verbatim and preserve paragraph grouping.
- When narrating the Ukrainian translation in `chapter-NN.md`, use `scripts/extract_translation_units.py` to extract the `**UA:**` lines into `{ "para": n, "text": "..." }` units. It removes numbered `<sup>` footnote markers because they are editorial notation, not spoken text; it does not translate, rewrite, reorder, or modify the Markdown.
- Confirm the target language, preferred voice/gender/style, speed, and output location. Reuse an existing voice reference if the user supplied one; otherwise create one seed voice and clone it across the chapter.
- Use an isolated OmniVoice environment and its installed package versions. Do not install or upgrade packages without explaining the need.

## Generate a consistent voice

Use the bundled `scripts/generate_audio.py` from the OmniVoice environment. It synthesizes one unit per call, keeps one reusable voice-clone prompt for the entire chapter, inserts short pauses between units and longer pauses between paragraphs, and writes a WAV plus JavaScript unit-start array.

Example:

```bash
<OmniVoice-venv>/bin/python \
  .agents/skills/omnivoice-audio/scripts/generate_audio.py \
  --units src/<book>/work/chapter-05/units.json \
  --out src/<book>/work/chapter-05/chapter-05.candidate.wav \
  --times-out src/<book>/work/chapter-05/chapter-05.candidate.audio-times.js \
  --language pl \
  --speed 0.85 \
  --instruction "female, middle-aged, moderate pitch" \
  --seed 20261206
```

Without a supplied reference, the script designs a short seed voice in the target language (built-in seed text is available for Polish and Ukrainian) and converts it to a reusable voice-clone prompt before generating the chapter. For other languages, provide a short natural `--seed-text`. A supplied reference recording can be used instead by passing both `--ref-audio` and its exact `--ref-text`; set `--language` to the narrated language (for example `uk` for Ukrainian). Do not use an unrelated speaker or a reference without permission. `--seed-out` optionally saves the generated seed clip for inspection. Adjust speed/style only as requested or after discussing a quality tradeoff.

For translated narration, set the language to match the translated text and use the translation as the audio source—not the original-language column. If voice cloning is requested, the reference transcript must match the supplied recording and be in the model's expected reference language; obtain it from the user or transcribe and verify it against the recording rather than guessing.

Example extraction and Ukrainian narration:

```bash
python3 .agents/skills/omnivoice-audio/scripts/extract_translation_units.py \
  --input src/<book>/chapter-04.md \
  --out src/<book>/work/chapter-04/units-uk.json

<OmniVoice-venv>/bin/python \
  .agents/skills/omnivoice-audio/scripts/generate_audio.py \
  --units src/<book>/work/chapter-04/units-uk.json \
  --out src/<book>/work/chapter-04/chapter-04-uk.candidate.wav \
  --times-out src/<book>/work/chapter-04/chapter-04-uk.candidate.audio-times.js \
  --language uk --speed 0.85 \
  --ref-audio /path/to/authorized-reference.wav \
  --ref-text "<verified exact transcript of the reference>"
```

The script refuses to overwrite output files unless `--force` is supplied. Prefer new `.candidate` filenames, and never replace an approved or published audio file during generation.

## Check and present the candidate

1. Confirm the WAV is readable, mono, at the model's sample rate, non-empty, not clipped, and has the expected unit/timestamp count. Confirm timestamps are strictly increasing and within the audio duration. These checks detect file and timing faults, not audible quality.
2. Convert a candidate MP3 for convenient review, using the repository's existing FFmpeg setup when available. Run ASR/alignment against that MP3 as a speech-recognition cross-check. ASR confidence is not a substitute for listening and cannot rule out noise, voice changes, or unnatural prosody.
3. Open or link the candidate audio so the user can listen. State the synthesis settings and any objective checks, but do not claim the audio is clean based only on statistics or ASR.
4. Ask explicitly whether the user approves the audio. If they report noise, voice changes, or other defects, do not publish or build the reader. Diagnose and regenerate a separate candidate, then request approval again.
5. Only after explicit approval, copy/convert the exact approved candidate to the requested canonical MP3 and reader WebM/Opus path. Use the generated unit starts for section timing unless the user requests ASR-aligned times. Keep source MP3 and reader audio versions matched.
6. If requested, build the chapter reader and book index with the bilingual audio-reader workflow. Preserve existing authentication templates and assets. Verify unit/timestamp counts, audio duration, playback, and links.

## Report

Provide candidate/approved audio paths, duration and file sizes, synthesis speed/voice method, unit and timestamp counts, ASR results (if run) with the caveat above, whether the user approved it, and which reader/index outputs were built. Mention any checks that were not performed. Keep one chapter's work scoped to the user's request.
