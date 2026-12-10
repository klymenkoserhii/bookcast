# Bookcast

Bookcast is a collection of books to read, listen to, and study. Each book has a published reader and contents page, with chapter audio and vocabulary materials where available.

## Books

- **Baśnie** — bilingual study edition (PL → UA)
- **The Hound of the Baskervilles** — trilingual study edition (EN → PL → UA)
- **Lalka** — bilingual study edition (PL → UA)
- **Tajny agent** — trilingual study edition (EN → PL → UA)

Open the library at [`public/index.html`](public/index.html).

## Repository layout

- `src/<book-slug>/` — chapter Markdown, book metadata, vocabulary sources, audio-alignment data, and book-specific build tools.
- `public/<book-slug>/` — published chapter readers, vocabulary pages, book contents page, and browser-ready audio.
- `public/reader/` — shared chapter-reader scripts and stylesheet, required by published chapter pages.
- `public/index.html` — main library catalog.

The source and published directories use the same book slug.

After changing a JavaScript source in `public/reader/`, run
`python3 scripts/build_reader_bundle.py` to rebuild the classic-script bundle
and refresh its versioned references. Use `python3 scripts/build_reader_bundle.py --check`
to check that the bundle and references are current.

## Preview locally

From the repository root, serve the published files over HTTP:

```bash
python3 -m http.server 8000 --directory public
```

Then open <http://localhost:8000>.

Serving the site over HTTP lets readers load chapter audio as a Blob. Readers also support direct relative audio loading when opened from `file://`.

## Reader regression tests

Install Node.js and Python 3, then install the test dependencies and Chromium:

```bash
npm ci
npx playwright install chromium
```

Run the suite with `npm run test:reader`. It starts a local HTTP server and tests
bilingual and trilingual playback, study controls, local-file loading, and bundle
freshness. The tests use the published chapter audio already in `public/`; they do
not require a Firebase account.

## Updating a book

Use the scripts and instructions in that book’s `src/<book-slug>/` directory. After changing chapter content or adding materials:

1. Rebuild the affected chapter reader(s) and any vocabulary pages.
2. Rebuild the book’s contents page so its links and chapter details are current.
3. Check the chapter links and audio paths, then preview the updated pages locally.

Published readers and audio belong under `public/`; keep working files and build inputs under `src/`.

## Audio

Published readers use WebM audio assets stored in each book’s `public/<book-slug>/audio/` directory. Where original MP3s are present as local build inputs, note that MP3 files are ignored by Git; the published WebM assets are the files used by the site.

### Dictionary audio

#### 1. Prepare the input

On the signed-in chapter reader, open **Shared dictionary → Export audio list**.
This downloads `dictionary-pairs.json` with all shared term–translation pairs.
To test a single clip or prepare a small batch manually, use the same UTF-8 JSON format:

```json
[
  {"term": "ciągle", "translation": "весь час"}
]
```

Use the exact text saved in the dictionary, including accents, punctuation, and case.
The reader derives each WebM filename from that pair; editing either field requires a new clip.

#### 2. Generate or rebuild the clips

From the Bookcast repository root, use the Python interpreter in your existing
OmniVoice environment and FFmpeg with `libopus` (`ffmpeg -encoders | grep libopus`).
Set the interpreter path here if your OmniVoice checkout is elsewhere:

```bash
OMNIVOICE_PY="../OmniVoice/.venv/bin/python"
PAIRS="$HOME/Downloads/dictionary-pairs.json"

# Build missing clips; keep completed clips made with the selected voices.
"$OMNIVOICE_PY" scripts/build_dictionary_audio.py "$PAIRS" --skip-existing

# Rebuild every pair in the input, replacing its copy in the review folder.
"$OMNIVOICE_PY" scripts/build_dictionary_audio.py "$PAIRS" --overwrite
```

Skip is the default when you omit both flags. The default voices are **Piotr**
for Polish and **male_ukr_001** for Ukrainian, at 0.85× speed. The script looks
for their original recordings in `../voices/final_cut/`; use `--voices-dir`
if you keep byte-for-byte copies elsewhere.

Each clip contains the Polish term, a short pause, and the Ukrainian translation.
Clips and `manifest.json` go to `work/dictionary-audio/` unless you pass
`--output <directory>`. The generator cannot write under `public/`. If synthesis
fails, it leaves the previous review files and manifest in place.

#### 3. Use different voices

For each language you want to change, supply an authorized reference recording and
a matching UTF-8 text file. Use a short, clean excerpt of one speaker (about
3–10 seconds). The transcript must contain exactly what that excerpt says.
Omit both flags for a language to keep its default voice.

```bash
"$OMNIVOICE_PY" scripts/build_dictionary_audio.py "$PAIRS" \
  --pl-reference "$HOME/voices/polish.wav" \
  --pl-transcript-file "$HOME/voices/polish.txt" \
  --uk-reference "$HOME/voices/ukrainian.wav" \
  --uk-transcript-file "$HOME/voices/ukrainian.txt" \
  --output work/dictionary-audio/alternate
```

Use a separate output directory to compare voices side by side. To switch voices
in an existing review directory, run the command with that directory and `--overwrite`.
Skip mode will ask you to do one of these if the recordings or transcripts change,
so a batch cannot accidentally reuse clips from a different voice profile.

#### 4. Review and publish

Automatically transcribe every clip before listening: it splits each WebM at the
pause between the languages, runs Whisper with the forced `pl`/`uk` languages, and
regenerates `audio-checks.json` plus `review.html` in the review folder:

```bash
"$OMNIVOICE_PY" scripts/check_dictionary_audio.py "$PAIRS" --only-new
```

Open `work/dictionary-audio/review.html` in a browser to listen to the batch.
Whisper often mis-spells short phrases, so treat a mismatch as a prompt to listen,
not as proof of a bad clip. Regenerate anything that sounds wrong with `--overwrite`.

Open the generated WebMs in a browser or media player and listen before publishing.
To identify a single clip from a small input, look at the `clips` list in the
generated `manifest.json`. Use a full dictionary export for site releases: the
manifest lists only the pairs in that run's input, even if the review folder
contains older clips.

Once the batch is approved, copy only the clips listed in its manifest along with
the manifest itself. For the default review folder, run this from the repository root
(change `review` if you used `--output`):

```bash
python3 - <<'PY'
import json
import shutil
from pathlib import Path

review = Path("work/dictionary-audio")
published = Path("public/dictionary/audio")
manifest = review / "manifest.json"
files = [review / f"{key}.webm" for key in json.loads(manifest.read_text())["clips"]]
missing = [str(file) for file in files if not file.is_file() or file.stat().st_size == 0]
if missing:
    raise SystemExit("Missing or empty approved clips:\n" + "\n".join(missing))
published.mkdir(parents=True, exist_ok=True)
for file in files:
    shutil.copyfile(file, published / file.name)
shutil.copyfile(manifest, published / "manifest.json")
PY
```

Rebuild the library’s **Dictionary audio** page after copying the clips and manifest:

```bash
python3 scripts/build_dictionary_page.py "$PAIRS"
```

Use the same full export you used to prepare the audio. The builder includes only
pairs listed in the published audio manifest, in export order. It updates
`public/dictionary/entries.js`, which lets the page play one item or the whole list
even when opened from local files. Run the same command with `--check` to verify
that the catalog is current.

Publish the updated `public/dictionary/` through the usual site deploy.
The page and clips are public by URL; keep the voice reference recordings and
transcripts outside `public/`.

In a signed-in chapter with word timings, turn on **Play dictionary clips**. The reader plays a published clip after a marked Polish term or phrase, then resumes the chapter. The setting is off by default and remembered in the browser.

## Deployment

The site is deployed automatically on push to GitHub:

- [Cloudflare](https://bookcast.klimenkoserg.workers.dev/)
- [GitHub Pages](https://klymenkoserhii.github.io/bookcast/public)
