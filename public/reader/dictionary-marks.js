function dictionaryTokens(text) {
  const words = /[\p{L}\p{M}\p{N}]+(?:[-’'][\p{L}\p{M}\p{N}]+)*|[^\s]/gu;
  return Array.from(text.matchAll(words), match => {
    const [word] = match;
    return { key: dictionaryTermKey(word), start: match.index, end: match.index + word.length };
  });
}

function dictionaryMatchIndex(entries) {
  const terms = new Map();

  function add(text, pair, unit) {
    const keys = dictionaryTokens(text).map(token => token.key);
    if (!keys.length) return;
    const signature = keys.join(" ");
    if (!terms.has(signature)) terms.set(signature, { keys, pairsByUnit: new Map() });
    const { pairsByUnit } = terms.get(signature);
    if (!pairsByUnit.has(unit)) pairsByUnit.set(unit, new Map());
    pairsByUnit.get(unit).set(JSON.stringify(pair), pair);
  }

  for (const entry of entries) {
    const pair = [entry.term, entry.translation];
    add(entry.term, pair, null);
    if (entry.sourceText) add(entry.sourceText, pair, entry.unit);
  }
  const byFirstWord = new Map();
  for (const match of terms.values()) {
    const first = match.keys[0];
    if (!byFirstWord.has(first)) byFirstWord.set(first, []);
    byFirstWord.get(first).push(match);
  }
  for (const candidates of byFirstWord.values()) {
    candidates.sort((a, b) => b.keys.length - a.keys.length);
  }
  return byFirstWord;
}

function markDictionaryParagraph(entry, i, byFirstWord, attachTooltip) {
  const paragraph = entry.card.querySelector(".pl");
  const unit = i + 1;
  const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT, {
    acceptNode: node => node.parentElement.closest("sup") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
  });
  const segments = [];
  let text = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    segments.push({ node, start: text.length, end: text.length + node.length });
    text += node.data;
  }

  const tokens = dictionaryTokens(text);
  const matches = [];
  for (let i = 0; i < tokens.length;) {
    const match = byFirstWord.get(tokens[i].key)?.find(({ keys, pairsByUnit }) =>
      (pairsByUnit.has(null) || pairsByUnit.has(unit))
        && keys.every((key, offset) => tokens[i + offset]?.key === key));
    if (match) {
      const { keys, pairsByUnit } = match;
      const pairs = [...new Map([
        ...(pairsByUnit.get(null) ?? []),
        ...(pairsByUnit.get(unit) ?? []),
      ]).values()];
      matches.push({ start: tokens[i].start, end: tokens[i + keys.length - 1].end, pairs });
      i += keys.length;
    } else {
      i++;
    }
  }

  // Work backwards so splitting a text node cannot move the offsets of earlier
  // matches. Only wrap text; the reader's timed .w spans stay in place.
  const timedMatches = [];
  let segmentIndex = segments.length - 1;
  for (const { start, end, pairs } of matches.reverse()) {
    while (segmentIndex >= 0 && segments[segmentIndex].start >= end) segmentIndex--;
    const marks = [];
    for (let i = segmentIndex; i >= 0 && segments[i].end > start; i--) {
      const segment = segments[i];
      const from = Math.max(start - segment.start, 0);
      const to = Math.min(end - segment.start, segment.node.length);
      if (from >= to) continue;
      if (to < segment.node.length) segment.node.splitText(to);
      const textNode = from ? segment.node.splitText(from) : segment.node;
      const mark = document.createElement("span");
      mark.className = "dictionary-mark";
      textNode.replaceWith(mark);
      mark.append(textNode);
      marks.push(mark);
    }
    marks.reverse();
    attachTooltip(marks, new Set(pairs.map(([, translation]) => translation)));
    if (!entry.words || startOf(i) == null) continue;
    const lastWord = entry.words.indexOf(marks.at(-1).closest(".w"));
    const timing = entry.wordTimes[lastWord];
    if (!timing) continue;
    const [wordStart, wordEnd] = timing;
    if (Number.isFinite(wordStart) && Number.isFinite(wordEnd) && wordEnd > wordStart
        && wordEnd > startOf(i) && wordEnd <= endOf(i)) {
      timedMatches.push({ end: wordEnd, pairs });
    }
  }
  return timedMatches;
}

function dictionaryTooltips() {
  const container = document.createElement("div");
  document.body.append(container);
  let active;
  let closeTimer;

  function close() {
    clearTimeout(closeTimer);
    if (active) active.tooltip.hidden = true;
    active = null;
  }

  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !active || event.target.closest?.("dialog[open]")) return;
    event.stopPropagation();
    close();
  }, true);

  const reposition = () => {
    if (active) positionReaderTooltip(active.anchor, active.tooltip);
  };
  window.addEventListener("resize", reposition);
  document.addEventListener("scroll", reposition, true);

  function attach(marks, translations) {
    const tooltip = document.createElement("div");
    tooltip.className = "dictionary-tooltip";
    tooltip.id = `dictionary-tooltip-${container.childElementCount + 1}`;
    tooltip.lang = "uk";
    tooltip.hidden = true;
    tooltip.setAttribute("role", "tooltip");
    for (const translation of translations) {
      const gloss = document.createElement("div");
      gloss.textContent = translation;
      tooltip.append(gloss);
    }
    container.append(tooltip);

    const [first] = marks;
    first.tabIndex = 0;
    first.setAttribute("aria-describedby", tooltip.id);
    function open(anchor) {
      close();
      active = { anchor, tooltip };
      tooltip.hidden = false;
      reposition();
    }
    function scheduleClose() {
      if (active?.tooltip !== tooltip) return;
      clearTimeout(closeTimer);
      closeTimer = setTimeout(() => {
        if (document.activeElement !== first && !tooltip.matches(":hover")
            && !marks.some(mark => mark.matches(":hover"))) close();
      }, 180);
    }
    for (const mark of marks) {
      mark.addEventListener("pointerenter", () => open(mark));
      mark.addEventListener("pointerleave", scheduleClose);
    }
    first.addEventListener("focus", () => open(first));
    first.addEventListener("blur", scheduleClose);
    tooltip.addEventListener("pointerleave", scheduleClose);
  }

  return {
    attach,
    clear() {
      close();
      container.replaceChildren();
    },
  };
}

function addDictionaryMarks(book, chapter, db, firestore, auth, authSdk, refreshCues) {
  const entries = firestore.collection(db, "dictionaryEntries");
  const query = firestore.query(entries, firestore.where("book", "==", book),
    firestore.where("chapter", "==", chapter));
  const tooltips = dictionaryTooltips();
  let unsubscribe;
  let session;

  function clearMarks() {
    tooltips.clear();
    for (const entry of els) entry.dictionaryMatches = [];
    const parents = new Set();
    for (const mark of cardsEl.querySelectorAll(".dictionary-mark")) {
      parents.add(mark.parentNode);
      mark.replaceWith(...mark.childNodes);
    }
    for (const parent of parents) parent.normalize();
  }

  authSdk.onAuthStateChanged(auth, user => {
    unsubscribe?.();
    unsubscribe = undefined;
    clearMarks();
    refreshCues?.();
    session = user ? { uid: user.uid } : null;
    if (!session) return;
    const current = session;
    const isCurrent = () => current === session && auth.currentUser?.uid === current.uid;
    unsubscribe = firestore.onSnapshot(query, { includeMetadataChanges: true }, snapshot => {
      if (!isCurrent()) return;
      clearMarks();
      if (!snapshot.metadata.fromCache) {
        const index = dictionaryMatchIndex(snapshot.docs.map(doc => doc.data()));
        if (index.size) {
          for (const [i, entry] of els.entries()) {
            entry.dictionaryMatches = markDictionaryParagraph(entry, i, index, tooltips.attach);
          }
        }
      }
      refreshCues?.();
    }, () => {
      if (!isCurrent()) return;
      clearMarks();
      refreshCues?.();
    });
  });
}
