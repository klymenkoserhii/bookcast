function dictionaryAudioUrl(file) {
  return new URL(`../dictionary/audio/${file}`, location.href).href;
}

async function dictionaryClipKey(term, translation) {
  const pair = [term.normalize("NFC"), translation.normalize("NFC")];
  const bytes = new TextEncoder().encode(JSON.stringify(pair));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function resolveDictionaryAudioCues(matchesByUnit, available) {
  const keys = new Map();
  async function clipFor(pairs) {
    const candidates = await Promise.all(pairs.map(([term, translation]) => {
      const signature = JSON.stringify([term, translation]);
      if (!keys.has(signature)) keys.set(signature, dictionaryClipKey(term, translation));
      return keys.get(signature);
    }));
    return candidates.sort().find(key => available.has(key));
  }

  return Promise.all(matchesByUnit.map(async matches => {
    const cues = await Promise.all(matches.map(async ({ end, pairs }) => {
      const key = await clipFor(pairs);
      return key ? { end, key } : null;
    }));
    return cues.filter(Boolean).sort((a, b) => a.end - b.end);
  }));
}

async function loadDictionaryAudioManifest() {
  const response = await fetch(dictionaryAudioUrl("manifest.json"), { cache: "no-cache" });
  if (!response.ok) throw new Error("Dictionary audio manifest is unavailable");
  const { version, clips } = await response.json();
  if (version !== 1 || !Array.isArray(clips)) throw new Error("Unsupported dictionary audio manifest");
  return new Set(clips.filter(key => typeof key === "string" && /^[a-f0-9]{64}$/.test(key)));
}

function addDictionaryAudioControls(auth, authSdk) {
  if (!HAS_WORD_TIMES) return undefined;
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "ctl dictionary-audio-toggle";
  toggle.textContent = "Play dictionary clips";
  toggle.title = "Play saved Polish–Ukrainian clips after marked terms in the narration";
  toggle.hidden = true;
  toggle.setAttribute("aria-pressed", "false");
  continuousEl.insertAdjacentElement("afterend", toggle);
  let enabled = false;
  let uid;
  let manifest;
  let revision = 0;

  async function refreshCues() {
    const request = ++revision;
    state.dictionaryCues = [];
    if (!enabled) return;
    const loading = manifest ??= loadDictionaryAudioManifest();
    try {
      const available = await loading;
      if (request !== revision || !available.size) return;
      const cues = await resolveDictionaryAudioCues(els.map(entry => entry.dictionaryMatches ?? []), available);
      if (request === revision) state.dictionaryCues = cues;
    } catch {
      if (manifest === loading) manifest = undefined;
    }
  }

  function setEnabled(on) {
    enabled = on;
    toggle.setAttribute("aria-pressed", String(on));
    toggle.classList.toggle("is-on", on);
    refreshCues();
    if (state.dictionaryClip) finishDictionaryClip(state.dictionaryClip);
  }

  toggle.addEventListener("click", () => {
    if (!uid) return;
    setEnabled(!enabled);
    store.set(LS.dictionaryAudio, enabled ? "1" : "0");
  });
  authSdk.onAuthStateChanged(auth, user => {
    if (uid === user?.uid) return;
    uid = user?.uid;
    toggle.hidden = !uid;
    setEnabled(Boolean(uid) && store.get(LS.dictionaryAudio) === "1");
    setHdr();
  });
  return refreshCues;
}
