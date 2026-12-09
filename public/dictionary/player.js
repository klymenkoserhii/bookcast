(() => {
  const header = document.querySelector(".topbar");
  const list = document.getElementById("dictionary-entries");
  const player = document.getElementById("clip");
  const playAll = document.getElementById("play-all");
  const theme = document.getElementById("theme");
  const status = document.getElementById("playlist-status");

  function applyTheme(value) {
    const dark = value === "dark";
    document.documentElement.dataset.theme = value;
    theme.textContent = dark ? "☀️" : "🌙";
    theme.setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
  }
  applyTheme(store.get("reader.theme") || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
  theme.addEventListener("click", () => {
    const value = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    applyTheme(value);
    store.set("reader.theme", value);
  });
  new ResizeObserver(() => {
    document.documentElement.style.setProperty("--hdr", `${header.offsetHeight}px`);
  }).observe(header);

  if (typeof DICTIONARY_AUDIO_ENTRIES === "undefined") {
    status.textContent = "The dictionary audio catalog couldn’t be loaded.";
    return;
  }

  let active = null;
  let playingAll = false;
  let skipped = 0;
  let request = 0;
  const entries = DICTIONARY_AUDIO_ENTRIES.map(({ key, term, translation }, index) => {
    const card = document.createElement("li");
    card.className = "unit pl-row";
    const button = document.createElement("button");
    button.className = "play";
    button.type = "button";
    button.textContent = "▶";
    button.setAttribute("aria-label", `Play ${term}`);
    const labels = document.createElement("div");
    labels.className = "dictionary-labels";
    const heading = document.createElement("h2");
    heading.className = "pl";
    heading.lang = "pl";
    heading.textContent = term;
    const gloss = document.createElement("p");
    gloss.id = `translation-${index + 1}`;
    gloss.className = "dictionary-translation";
    gloss.lang = "uk";
    gloss.textContent = translation;
    button.setAttribute("aria-describedby", gloss.id);
    labels.append(heading, gloss);
    card.append(button, labels);
    list.append(card);

    button.addEventListener("click", () => {
      if (active === index) stop(`${term} stopped.`);
      else {
        setPlayingAll(false);
        play(index);
      }
    });
    return { key, term, card, button };
  });

  const count = entries.length;
  playAll.disabled = !count;
  status.textContent = count ? `${count} dictionary clips` : "There are no dictionary clips yet.";

  function setPlayingAll(value) {
    playingAll = value;
    playAll.textContent = value ? "■ Stop all" : "▶ Play all";
    playAll.classList.toggle("is-on", value);
  }

  function markActive(value) {
    if (active !== null) {
      const { term, card, button } = entries[active];
      card.classList.remove("is-playing");
      button.classList.remove("is-playing");
      button.textContent = "▶";
      button.setAttribute("aria-label", `Play ${term}`);
    }
    active = value;
    if (active !== null) {
      const { term, card, button } = entries[active];
      card.classList.add("is-playing");
      button.classList.add("is-playing");
      button.textContent = "■";
      button.setAttribute("aria-label", `Stop ${term}`);
    }
  }

  function stop(message) {
    request++;
    setPlayingAll(false);
    markActive(null);
    player.pause();
    player.removeAttribute("src");
    player.load();
    status.textContent = message;
  }

  function next() {
    if (playingAll && active + 1 < count) {
      play(active + 1);
    } else {
      const message = skipped && playingAll
        ? `Playlist finished. ${skipped} of ${count} clips couldn’t be played.`
        : "Playback finished.";
      stop(message);
    }
  }

  function failed() {
    if (!playingAll) {
      stop(`Couldn’t play ${entries[active].term}.`);
    } else {
      skipped++;
      next();
    }
  }

  function play(index) {
    const id = ++request;
    const { card, key, term } = entries[index];
    markActive(index);
    status.textContent = `Playing ${index + 1} of ${count}: ${term}.`;
    if (playingAll) card.scrollIntoView({ block: "nearest" });
    player.src = `audio/${key}.webm`;
    player.play().catch(error => {
      if (id !== request) return;
      if (error.name === "NotAllowedError") stop("Playback was blocked. Press Play to try again.");
      else failed();
    });
  }

  playAll.addEventListener("click", () => {
    if (playingAll) stop("Playlist stopped.");
    else {
      skipped = 0;
      setPlayingAll(true);
      play(0);
    }
  });
  player.addEventListener("ended", () => {
    if (active !== null && player.ended) next();
  });
  player.addEventListener("error", () => {
    if (active !== null && player.error) failed();
  });
  player.addEventListener("pause", () => {
    if (active !== null && player.paused && !player.ended && !player.error) stop("Playback stopped.");
  });
})();
