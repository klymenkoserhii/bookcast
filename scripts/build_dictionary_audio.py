#!/usr/bin/env python3
"""Build reviewable OmniVoice WebM clips from the shared dictionary's audio-list export."""

import argparse
import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
import unicodedata
from dataclasses import dataclass
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_OUTPUT = ROOT / "work" / "dictionary-audio"
DEFAULT_VOICES_DIR = ROOT.parent / "voices" / "final_cut"
VOICE_PROFILE = "omnivoice-piotr-male_ukr_001-v1"
SPEED = 0.85
SEED = 20261206

# These transcripts match the exact excerpts prepared below. Validate the
# original files so a different recording cannot silently reuse the text.
REFERENCES = {
    "pl": {
        "name": "Piotr.mp3",
        "sha256": "010d3f9210e530621309672e83db23bb2054e56ee4460af586a379f94eb5b695",
        "duration": "7.75",
        "gain": "1",
        "transcript": (
            "Wtedy myślę o jakimś wysiłku. A dla mnie to nie jest wysiłek. "
            "Nie chcę, żeby dla was to był wysiłek."
        ),
    },
    "uk": {
        "name": "male_ukr_001.wav",
        "sha256": "68952960d7616cff17e20f8eaf518822cee5d82887196ebb92dfe53808e8998b",
        "duration": "6.05",
        "gain": "0.4",
        "transcript": (
            "Зусиллям волі відірвав себе від ліжка та автопілотом із напівзаплющеними "
            "очима побрів до ванної."
        ),
    },
}


@dataclass(frozen=True)
class VoiceReference:
    path: Path
    sha256: str
    transcript: str
    duration: str = ""
    gain: str = "1"


def voice_references(voices_dir, overrides):
    references = {}
    for language, default in REFERENCES.items():
        if language in overrides:
            path, transcript_file = overrides[language]
            transcript = unicodedata.normalize("NFC", transcript_file.read_text(encoding="utf-8-sig").strip())
            if not transcript:
                raise ValueError(f"{transcript_file}: enter the exact transcript of the reference recording.")
            references[language] = VoiceReference(path, hashlib.sha256(path.read_bytes()).hexdigest(), transcript)
        else:
            references[language] = VoiceReference(
                path=voices_dir / default["name"],
                sha256=default["sha256"],
                transcript=default["transcript"],
                duration=default["duration"],
                gain=default["gain"],
            )
    if not overrides:
        return references, VOICE_PROFILE
    # Key on the recordings and their preparation, not the user's local paths.
    config = [
        (language, ref.sha256, ref.transcript, ref.duration, ref.gain)
        for language, ref in references.items()
    ]
    profile_key = hashlib.sha256(json.dumps([VOICE_PROFILE, config]).encode("utf-8")).hexdigest()
    return references, f"omnivoice-custom-{profile_key}"


def clip_key(term, translation):
    pair = [unicodedata.normalize("NFC", text) for text in (term, translation)]
    data = json.dumps(pair, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(data).hexdigest()


def read_pairs(path):
    entries = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(entries, list):
        raise ValueError("Expected a JSON array from Export audio list.")
    pairs = {}
    for i, entry in enumerate(entries, start=1):
        if not isinstance(entry, dict):
            raise ValueError(f"Entry {i} must contain a term and translation.")
        term, translation = entry.get("term"), entry.get("translation")
        if not all(isinstance(text, str) and text.strip() for text in (term, translation)):
            raise ValueError(f"Entry {i} must contain a nonempty term and translation.")
        pair = tuple(unicodedata.normalize("NFC", text) for text in (term, translation))
        pairs[clip_key(*pair)] = pair
    return pairs


def make_synthesizer(ffmpeg, references, work):
    try:
        import numpy as np
        import soundfile as sf
        import torch
        from omnivoice import OmniVoice
    except ImportError as error:
        raise ValueError("Run the script with the Python interpreter from your OmniVoice environment.") from error

    for reference in references.values():
        if hashlib.sha256(reference.path.read_bytes()).hexdigest() != reference.sha256:
            raise ValueError(f"{reference.path} does not match the recording selected for its transcript.")

    if torch.backends.mps.is_available():
        device = "mps"
    elif torch.cuda.is_available():
        device = "cuda"
    else:
        device = "cpu"
    dtype = torch.float32 if device == "cpu" else torch.float16
    torch.manual_seed(SEED)
    model = OmniVoice.from_pretrained("k2-fsa/OmniVoice", device_map=device, dtype=dtype)

    prompts = {}
    for language, reference in references.items():
        excerpt = work / f"reference-{language}.wav"
        trim = ["-t", reference.duration] if reference.duration else []
        subprocess.run([
            ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error",
            "-i", str(reference.path), "-map", "0:a:0", "-ac", "1",
            "-ar", str(model.sampling_rate), *trim,
            "-af", f"volume={reference.gain}", str(excerpt),
        ], check=True)
        prompts[language] = model.create_voice_clone_prompt(
            ref_audio=str(excerpt), ref_text=reference.transcript,
        )

    def synthesize(text, language):
        # A very short prompt can occasionally decode to no audible samples.
        for seed in range(SEED, SEED + 3):
            torch.manual_seed(seed)
            generated = model.generate(
                text=text, language=language, voice_clone_prompt=prompts[language],
                speed=SPEED, num_step=32,
            )
            samples = np.asarray(generated[0], dtype=np.float32).reshape(-1)
            if len(samples) and np.isfinite(samples).all() and np.any(samples):
                break
        else:
            raise ValueError(f"OmniVoice produced unusable {language} audio for {text!r}.")
        peak = np.max(np.abs(samples))
        if peak > 0.95:
            samples = samples * (0.95 / peak)
        path = work / f"{language}.wav"
        sf.write(path, samples, model.sampling_rate, subtype="PCM_16")
        return path

    return synthesize


def write_manifest(work, output, profile, keys, cached):
    manifest = work / "manifest.json"
    data = {"version": 1, "voiceProfile": profile, "clips": sorted(keys), "cachedClips": sorted(cached)}
    manifest.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    manifest.replace(output / manifest.name)


def build_clips(pairs, output, references, profile, *, overwrite=False):
    import fcntl

    output = output.resolve()
    if output.is_relative_to(ROOT / "public"):
        raise ValueError("Generate clips outside public/ so they can be reviewed before publishing.")
    output.mkdir(parents=True, exist_ok=True)
    with (output / ".build.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise ValueError(f"Another dictionary audio build is using {output}.") from error
        return build_review_batch(pairs, output, references, profile, overwrite)


def build_review_batch(pairs, output, references, profile, overwrite):
    manifest = output / "manifest.json"
    existing = json.loads(manifest.read_text(encoding="utf-8")) if manifest.exists() else {}
    existing_clips = {path.stem for path in output.glob("*.webm") if path.is_file() and path.stat().st_size}
    same_profile = (isinstance(existing, dict) and existing.get("version") == 1
                    and existing.get("voiceProfile") == profile and isinstance(existing.get("clips"), list))
    if not overwrite and not same_profile and (manifest.exists() or existing_clips):
        raise ValueError("This review directory has a different or unknown voice profile. Use --output or --overwrite.")
    listed = set()
    cached = set()
    if same_profile:
        listed = {key for key in existing["clips"] if isinstance(key, str)}
        cache_keys = existing.get("cachedClips", list(listed))
        if not isinstance(cache_keys, list):
            raise ValueError(f"{manifest}: the cached clip list must be an array.")
        cached = existing_clips.intersection(key for key in cache_keys if isinstance(key, str))
    to_build = {key: pair for key, pair in pairs.items() if overwrite or key not in cached}
    ffmpeg = shutil.which("ffmpeg")
    if to_build and not ffmpeg:
        raise ValueError("Generating clips requires FFmpeg with libopus.")

    with tempfile.TemporaryDirectory(prefix=".build-", dir=output) as temp:
        work = Path(temp)
        if to_build:
            synthesize = make_synthesizer(ffmpeg, references, work)
        for key, (term, translation) in to_build.items():
            pl = synthesize(term, "pl")
            uk = synthesize(translation, "uk")
            clip = work / f"{key}.webm"
            subprocess.run([
                ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
                "-i", str(pl), "-i", str(uk),
                "-filter_complex",
                "[0:a]aformat=sample_rates=48000:channel_layouts=mono,apad=pad_dur=0.35[pl];"
                "[1:a]aformat=sample_rates=48000:channel_layouts=mono[uk];"
                "[pl][uk]concat=n=2:v=0:a=1[out]",
                "-map", "[out]", "-c:a", "libopus", "-b:a", "32k", str(clip),
            ], check=True)
        if overwrite and to_build:
            # Only install after synthesis succeeds. Invalidate replaced entries
            # first so an interrupted copy cannot leave old audio tagged as new.
            unaffected = cached.difference(to_build)
            write_manifest(work, output, profile, listed.intersection(unaffected), unaffected)
        for key in to_build:
            filename = f"{key}.webm"
            (work / filename).replace(output / filename)
        write_manifest(work, output, profile, pairs, cached.union(to_build))
    return len(to_build)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pairs", type=Path, help="dictionary-pairs.json from Export audio list")
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT, help="review directory for clips and manifest")
    parser.add_argument("--voices-dir", type=Path, default=DEFAULT_VOICES_DIR, help="directory with the original Piotr and male_ukr_001 recordings")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--skip-existing", dest="overwrite", action="store_false", help="reuse clips with the same voices (default)")
    mode.add_argument("--overwrite", action="store_true", help="regenerate every pair in the input, replacing review copies")
    parser.set_defaults(overwrite=False)
    for language, label in (("pl", "Polish"), ("uk", "Ukrainian")):
        parser.add_argument(f"--{language}-reference", type=Path, help=f"custom {label} reference audio file")
        parser.add_argument(f"--{language}-transcript-file", type=Path, help=f"exact {label} transcript in UTF-8")
    args = parser.parse_args()
    overrides = {}
    for language in REFERENCES:
        path = getattr(args, f"{language}_reference")
        transcript = getattr(args, f"{language}_transcript_file")
        if (path is None) != (transcript is None):
            parser.error(f"--{language}-reference and --{language}-transcript-file must be used together")
        if path is not None:
            overrides[language] = (path, transcript)
    try:
        pairs = read_pairs(args.pairs)
        references, profile = voice_references(args.voices_dir, overrides)
        built = build_clips(pairs, args.output, references, profile, overwrite=args.overwrite)
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as error:
        print(f"Dictionary audio: {error}", file=sys.stderr)
        return 1
    print(f"{built} built, {len(pairs) - built} reused; manifest: {args.output / 'manifest.json'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
