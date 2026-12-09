function selectedDictionaryText() {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  const ancestor = range.commonAncestorContainer;
  const paragraph = (ancestor.nodeType === Node.ELEMENT_NODE ? ancestor : ancestor.parentElement)
    ?.closest(".pl");
  if (!paragraph || !cardsEl.contains(paragraph)) return null;
  const text = range.cloneContents();
  text.querySelectorAll("sup, .footnote-tooltip").forEach(node => node.remove());
  const term = text.textContent.normalize("NFC").trim().replace(/\s+/g, " ");
  return term && term.length <= 120 ? { card: paragraph.closest(".unit"), term } : null;
}

async function saveDictionaryWord(db, firestore, uid, entry, previous) {
  const bytes = new TextEncoder().encode(JSON.stringify([uid, entry.termKey]));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const id = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
  const ref = firestore.doc(db, "dictionaryEntries", id);

  return firestore.runTransaction(db, async transaction => {
    const snapshot = await transaction.get(ref);
    if (snapshot.exists()) {
      const existing = snapshot.data();
      if (!previous || previous.id !== id || !existing.updatedAt.isEqual(previous.updatedAt)) {
        return { id, translation: existing.translation, updatedAt: existing.updatedAt };
      }
      transaction.update(ref, {
        term: entry.term,
        translation: entry.translation,
        updatedAt: firestore.serverTimestamp(),
      });
    } else if (!previous) {
      transaction.set(ref, {
        ...entry,
        createdAt: firestore.serverTimestamp(),
        updatedAt: firestore.serverTimestamp(),
      });
      transaction.set(firestore.doc(db, "dictionaryEntryOwners", id), { uid });
    } else {
      throw new Error("Entry was removed before update");
    }
    return null;
  });
}

function addDictionaryControls(book, chapter, db, firestore, auth, authSdk) {
  const dialog = document.createElement("dialog");
  dialog.className = "dictionary-dialog";
  dialog.setAttribute("aria-labelledby", "dictionary-add-title");
  dialog.innerHTML = `
    <form>
      <h2 id="dictionary-add-title">Add word</h2>
      <label>Polish term <input name="term" lang="pl" maxlength="120" required autofocus></label>
      <label>Ukrainian translation <textarea name="translation" lang="uk" maxlength="500" required></textarea></label>
      <p class="dictionary-source"><strong>Source passage:</strong> <span></span></p>
      <p class="dictionary-status" role="status"></p>
      <div class="dictionary-actions">
        <button class="ctl" type="button">Cancel</button>
        <button class="ctl" type="submit">Save</button>
      </div>
    </form>`;
  document.body.appendChild(dialog);

  const form = dialog.querySelector("form");
  const term = form.elements.namedItem("term");
  const translation = form.elements.namedItem("translation");
  const status = form.querySelector(".dictionary-status");
  const save = form.querySelector('[type="submit"]');
  const cancel = form.querySelector('[type="button"]');
  let captured = null;
  let session = null;

  document.addEventListener("selectionchange", () => {
    if (!dialog.open && !window.getSelection()?.isCollapsed) captured = selectedDictionaryText();
  });
  document.addEventListener("pointerdown", event => {
    if (!event.target.closest(".dictionary-add")) captured = null;
  }, true);

  const buttons = els.map(({ card }, i) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "chip dictionary-add";
    button.textContent = "Add word";
    button.hidden = true;
    button.setAttribute("aria-haspopup", "dialog");
    button.addEventListener("click", () => {
      const uid = auth.currentUser?.uid;
      if (!uid || dialog.open) return;
      const selected = selectedDictionaryText() ?? captured;
      const sourceText = selected?.card === card ? selected.term : "";
      session = { uid, button, unit: i + 1, sourceText, previous: null };
      captured = null;
      form.reset();
      term.value = sourceText;
      term.setCustomValidity("");
      translation.setCustomValidity("");
      term.readOnly = translation.readOnly = false;
      save.hidden = save.disabled = cancel.disabled = false;
      save.textContent = "Save";
      cancel.textContent = "Cancel";
      status.textContent = "";
      form.querySelector(".dictionary-source span").textContent = `${document.title} · §${i + 1}`;
      dialog.showModal();
    });
    card.querySelector(".toggles").appendChild(button);
    return button;
  });

  cancel.addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", event => {
    if (cancel.disabled) event.preventDefault();
  });
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    if (session && !session.button.hidden) session.button.focus();
    session = null;
  });
  term.addEventListener("input", () => {
    term.setCustomValidity("");
    if (!session?.previous) return;
    session.previous = null;
    save.textContent = "Save";
    status.textContent = "";
  });
  translation.addEventListener("input", () => translation.setCustomValidity(""));
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const draft = session;
    if (!draft || auth.currentUser?.uid !== draft.uid || save.disabled || save.hidden) return;
    const polish = term.value.normalize("NFC").trim().replace(/\s+/g, " ");
    const ukrainian = translation.value.normalize("NFC").trim();
    term.setCustomValidity(polish ? "" : "Enter a Polish term.");
    translation.setCustomValidity(ukrainian ? "" : "Enter a Ukrainian translation.");
    if (!form.reportValidity()) return;

    save.disabled = cancel.disabled = term.readOnly = translation.readOnly = true;
    status.textContent = "Saving…";
    try {
      const entry = {
        term: polish, termKey: dictionaryTermKey(polish),
        translation: ukrainian, book, chapter, unit: draft.unit,
      };
      if (draft.sourceText && dictionaryTermKey(draft.sourceText) !== entry.termKey) {
        entry.sourceText = draft.sourceText;
      }
      const existing = await saveDictionaryWord(db, firestore, draft.uid, entry, draft.previous);
      if (session !== draft) return;
      if (existing) {
        draft.previous = existing;
        save.textContent = "Update my entry";
        status.textContent = `You already saved this term: ${existing.translation}`;
      } else {
        save.hidden = true;
        cancel.textContent = "Close";
        status.textContent = "Saved to the shared dictionary.";
      }
    } catch (error) {
      if (session !== draft) return;
      status.textContent = "Couldn’t save. Your draft is still here. Please try again.";
    } finally {
      if (session === draft) {
        save.disabled = cancel.disabled = false;
        term.readOnly = translation.readOnly = save.hidden;
        (save.hidden ? cancel : save).focus();
      }
    }
  });

  authSdk.onAuthStateChanged(auth, user => {
    buttons.forEach(button => { button.hidden = !user; });
    if (!session || session.uid === user?.uid) return;
    session = null;
    captured = null;
    form.reset();
    dialog.close();
  });
}

async function initDictionary() {
  if (!/^https?:$/.test(location.protocol) || !window.isSecureContext) return;
  const path = /\/([a-z0-9-]+)\/chapter-(\d+)(?:\.html)?$/.exec(location.pathname);
  if (!path) return;
  const [, book, chapterNumber] = path;
  const chapter = Number(chapterNumber);
  try {
    const [{ initializeApp }, authSdk, firestore] = await Promise.all([
      import("https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js"),
      import("https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js"),
      import("https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js"),
    ]);
    // Use the same default Firebase app and auth persistence as login.html.
    const app = initializeApp({
      apiKey: "AIzaSyC4ZCg4k2bnMJmwUqGefe4cX8DeHKFcFAM",
      authDomain: "bookcast-serhii.firebaseapp.com",
      projectId: "bookcast-serhii",
      storageBucket: "bookcast-serhii.firebasestorage.app",
      messagingSenderId: "367024278867",
      appId: "1:367024278867:web:42ba8c6841215113a7e5a6",
      measurementId: "G-EWG7LF2QYG",
    });
    const db = firestore.getFirestore(app);
    const auth = authSdk.getAuth(app);
    addDictionaryControls(book, chapter, db, firestore, auth, authSdk);
    addDictionaryBrowser(book, chapter, db, firestore, auth, authSdk);
    const refreshCues = addDictionaryAudioControls(auth, authSdk);
    addDictionaryMarks(book, chapter, db, firestore, auth, authSdk, refreshCues);
  } catch (error) {
    console.warn("Shared dictionary is unavailable.", error);
  }
}
