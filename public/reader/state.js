const audio = document.getElementById("audio");
const audioUa = document.getElementById("audioUa");
const cardsEl = document.getElementById("cards");
const banner = document.getElementById("audioBanner");
const uaAudioBanner = document.getElementById("uaAudioBanner");
const clockEl = document.getElementById("clock");
const statsEl = document.getElementById("stats");
const volumeEl = document.getElementById("volume");
const volumeOut = document.getElementById("volumeOut");
const rateEl = document.getElementById("rate");
const rateOut = document.getElementById("rateOut");
const continuousEl = document.getElementById("continuous");
const themeEl = document.getElementById("theme");
const progressEl = document.getElementById("progress");
const progressCtl = document.getElementById("progressCtl");
const playModeEl = document.getElementById("playMode");
const playModeCtl = document.getElementById("playModeCtl");
let footnoteTooltipIndex = 0;


// Theme, volume and speed are shared by every chapter. The reading position is NOT:
// "selected" and "last" are scoped to this page, otherwise a new chapter would open with
// the previous chapter's section number selected.
const PAGE = location.pathname;
const LS = { theme: "reader.theme", volume: "reader.volume", rate: "reader.rate",
             collapsed: "reader.collapsed",
             progress: "reader.progress",
             playMode: "reader.playMode",
             dictionaryAudio: "reader.dictionaryAudio",
             selected: "reader.selected:" + PAGE, last: "reader.last:" + PAGE };


const state = {
  index: null,        // unit currently playing (or null)
  playing: false,
  continuous: false,
  playMode: "both",
  endAt: 0,           // hard stop time of the current segment
  raf: 0,
  rate: 1,
  volume: 1,
  enOpen: false,
  uaOpen: false,
  progress: "section", // progress display mode: "section" hairline or "word" underline
  wordEl: null,        // <span class="w"> currently underlined
  dictionaryCues: [],  // timed dictionary clips by Polish unit, empty when disabled
  dictionaryTime: null,
  dictionaryClip: null,
  selected: null,     // card picked as the next starting point
  lastIndex: null,    // last section that was actually played
  uaIndex: null,      // Ukrainian narration unit currently playing
  uaPlaying: false,
  uaEndAt: 0,
  uaRaf: 0,
  uaToken: 0,
  uaContinuous: false,
};

/* Word timings exist only when the chapter was built from an alignment sidecar
   that carries the ASR word stream. */
const HAS_WORD_TIMES = Array.isArray(WORD_TIMES) && WORD_TIMES.some((u) => u && u.length);
const HAS_UA_AUDIO = !!audioUa
  && typeof UA_AUDIO_URL !== "undefined" && !!UA_AUDIO_URL
  && typeof UA_AUDIO_TIMES !== "undefined"
  && Array.isArray(UA_AUDIO_TIMES) && UA_AUDIO_TIMES.length === CHAPTER.length;

function uaStartOf(i) {
  const t = HAS_UA_AUDIO ? UA_AUDIO_TIMES[i] : null;
  return typeof t === "number" && Number.isFinite(t) ? t : null;
}

function uaEndOf(i) {
  for (let j = i + 1; j < CHAPTER.length; j++) {
    const t = uaStartOf(j);
    if (t != null) return t;
  }
  return audioUa && Number.isFinite(audioUa.duration) ? audioUa.duration : Infinity;
}

// CHAPTER[i].start comes from AUDIO_TIMES; keep one source of truth.
CHAPTER.forEach((u, i) => {
  const t = AUDIO_TIMES[i];
  u.start = (typeof t === "number" && isFinite(t)) ? t : null;
});

const els = []; // per-card DOM references, filled in render()
