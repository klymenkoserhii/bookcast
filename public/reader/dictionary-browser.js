const dictionaryPageSize = 30;

function dictionaryTermKey(term) {
  return term.trim().replace(/\s+/g, " ").toLocaleLowerCase("pl").normalize("NFC");
}

async function dictionaryOwnerIds(db, firestore, uid) {
  const owners = firestore.collection(db, "dictionaryEntryOwners");
  const query = firestore.query(owners, firestore.where("uid", "==", uid));
  const snapshots = await firestore.getDocsFromServer(query);
  return new Set(snapshots.docs.map(snapshot => snapshot.id));
}

async function dictionarySharedPage(db, firestore, term, cursor) {
  const entries = firestore.collection(db, "dictionaryEntries");
  const constraints = [firestore.orderBy("termKey"), firestore.limit(dictionaryPageSize + 1)];
  if (cursor) constraints.push(firestore.startAfter(cursor));
  else if (term) constraints.push(firestore.startAt(term));
  if (term) constraints.push(firestore.endAt(`${term}\uf8ff`));
  const snapshots = await firestore.getDocsFromServer(firestore.query(entries, ...constraints));
  const docs = snapshots.docs.slice(0, dictionaryPageSize);
  return { docs, next: snapshots.size > docs.length ? docs.at(-1) : null };
}

async function dictionaryOwnedEntries(db, firestore, ownerIds) {
  const ids = [...ownerIds];
  const entries = firestore.collection(db, "dictionaryEntries");
  const batches = [];
  for (let i = 0; i < ids.length; i += dictionaryPageSize) {
    const query = firestore.query(entries,
      firestore.where(firestore.documentId(), "in", ids.slice(i, i + dictionaryPageSize)));
    batches.push(firestore.getDocsFromServer(query));
  }
  const pages = await Promise.all(batches);
  return pages.flatMap(page => page.docs)
    .sort((a, b) => a.data().termKey.localeCompare(b.data().termKey, "pl"));
}

async function changeDictionaryEntry(db, firestore, snapshot, translation) {
  const id = snapshot.id;
  const version = snapshot.data().updatedAt;
  const ref = firestore.doc(db, "dictionaryEntries", id);
  return firestore.runTransaction(db, async transaction => {
    const current = await transaction.get(ref);
    if (!current.exists() || !current.data().updatedAt.isEqual(version)) return false;

    if (translation === null) {
      transaction.delete(ref);
      transaction.delete(firestore.doc(db, "dictionaryEntryOwners", id));
    } else {
      transaction.update(ref, { translation, updatedAt: firestore.serverTimestamp() });
    }
    return true;
  });
}

function dictionarySource(entry, activeBook, activeChapter) {
  const { book, chapter, unit } = entry;
  const link = document.createElement("a");
  const sameChapter = book === activeBook && chapter === activeChapter;
  const title = sameChapter ? document.title : book.replaceAll("-", " ");
  link.className = "dictionary-source";
  link.textContent = sameChapter ? `${title} · §${unit}` : `${title} · Chapter ${chapter} · §${unit}`;
  const anchor = `#u-${unit}`;
  link.href = sameChapter ? anchor : `../${book}/chapter-${String(chapter).padStart(2, "0")}.html${anchor}`;
  return link;
}

function addDictionaryBrowser(book, chapter, db, firestore, auth, authSdk) {
  const opener = document.createElement("button");
  opener.type = "button";
  opener.className = "ctl dictionary-open";
  opener.textContent = "Shared dictionary";
  opener.hidden = true;
  opener.setAttribute("aria-haspopup", "dialog");
  continuousEl.insertAdjacentElement("afterend", opener);

  const dialog = document.createElement("dialog");
  dialog.className = "dictionary-dialog dictionary-browser";
  dialog.setAttribute("aria-labelledby", "dictionary-browser-title");
  dialog.innerHTML = `
    <header class="dictionary-browser-header">
      <h2 id="dictionary-browser-title">Shared dictionary</h2>
      <button class="ctl dictionary-export" type="button">Export audio list</button>
      <button class="ctl dictionary-close" type="button">Close</button>
    </header>
    <form class="dictionary-filters" role="search">
      <label>Search Polish terms
        <input name="term" type="search" lang="pl" maxlength="120" autofocus>
      </label>
      <div class="dictionary-actions">
        <button class="ctl" type="submit">Search</button>
      </div>
      <fieldset>
        <legend>Show entries</legend>
        <label><input type="radio" name="entries" value="all" checked> All entries</label>
        <label><input type="radio" name="entries" value="mine"> My entries</label>
      </fieldset>
    </form>
    <p class="dictionary-status dictionary-export-status" role="status"></p>
    <p class="dictionary-status dictionary-results-status" role="status"></p>
    <div class="dictionary-results"></div>
    <button class="ctl dictionary-more" type="button" hidden>Load more</button>
    <button class="ctl dictionary-retry" type="button" hidden>Retry</button>`;
  document.body.appendChild(dialog);

  const filters = dialog.querySelector(".dictionary-filters");
  const search = filters.elements.namedItem("term");
  const results = dialog.querySelector(".dictionary-results");
  const status = dialog.querySelector(".dictionary-results-status");
  const exportButton = dialog.querySelector(".dictionary-export");
  const exportStatus = dialog.querySelector(".dictionary-export-status");
  const more = dialog.querySelector(".dictionary-more");
  const retry = dialog.querySelector(".dictionary-retry");
  let activeView = null;
  let ownerIds = null;
  let myEntries = null;
  let exportRequest = null;

  function resetView() {
    activeView = null;
    ownerIds = myEntries = null;
    results.replaceChildren();
    status.textContent = "";
    exportRequest = null;
    exportButton.disabled = false;
    exportStatus.textContent = "";
  }

  exportButton.addEventListener("click", async () => {
    const uid = auth.currentUser?.uid;
    if (!uid || !dialog.open || exportRequest) return;
    const request = exportRequest = {};
    const isCurrentExport = () => exportRequest === request && dialog.open && auth.currentUser?.uid === uid;
    exportButton.disabled = true;
    exportStatus.textContent = "Exporting audio list…";
    try {
      const pairs = new Map();
      let cursor = null;
      do {
        const { docs, next } = await dictionarySharedPage(db, firestore, "", cursor);
        if (!isCurrentExport()) return;
        for (const snapshot of docs) {
          const { term, translation } = snapshot.data();
          pairs.set(JSON.stringify([term, translation]), { term, translation });
        }
        cursor = next;
      } while (cursor);
      const blob = new Blob([JSON.stringify([...pairs.values()], null, 2) + "\n"], { type: "application/json" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = "dictionary-pairs.json";
      dialog.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      exportStatus.textContent = `Exported ${pairs.size} pairs.`;
    } catch {
      if (isCurrentExport()) exportStatus.textContent = "Couldn’t export the audio list. Please try again.";
    } finally {
      if (exportRequest === request) {
        exportRequest = null;
        exportButton.disabled = false;
      }
    }
  });

  function refresh(message = "") {
    const uid = auth.currentUser?.uid;
    if (!uid || !dialog.open) return;
    activeView = {
      uid, mine: filters.elements.namedItem("entries").value === "mine",
      term: dictionaryTermKey(search.value), cursor: null, groups: new Map(), message,
    };
    results.replaceChildren();
    dialog.scrollTop = 0;
    loadPage(activeView);
  }

  function isCurrent(view) {
    return activeView === view && dialog.open && auth.currentUser?.uid === view.uid;
  }

  async function loadPage(view) {
    more.hidden = retry.hidden = true;
    status.textContent = "Loading entries…";
    try {
      const ownership = ownerIds ??= dictionaryOwnerIds(db, firestore, view.uid);
      let page;
      if (view.mine) {
        myEntries ??= ownership.then(ids => dictionaryOwnedEntries(db, firestore, ids));
        const matches = (await myEntries).filter(snapshot => snapshot.data().termKey.startsWith(view.term));
        const offset = view.cursor ?? 0;
        const end = offset + dictionaryPageSize;
        page = { docs: matches.slice(offset, end), next: end < matches.length ? end : null };
      } else {
        [page] = await Promise.all([dictionarySharedPage(db, firestore, view.term, view.cursor), ownership]);
      }
      const owners = await ownership;
      if (!isCurrent(view)) return;
      for (const snapshot of page.docs) appendEntry(view, snapshot, owners.has(snapshot.id));
      view.cursor = page.next;
      more.hidden = page.next === null;
      status.textContent = view.message || (view.groups.size ? "" : "No matching entries.");
      view.message = "";
    } catch {
      if (!isCurrent(view)) return;
      ownerIds = myEntries = null;
      status.textContent = "Couldn’t load dictionary entries.";
      retry.hidden = false;
    }
  }

  function appendEntry(view, snapshot, owned) {
    const entry = snapshot.data();
    let group = view.groups.get(entry.termKey);
    if (!group) {
      group = document.createElement("section");
      const term = document.createElement("h3");
      term.lang = "pl";
      term.textContent = entry.term;
      group.append(term);
      results.append(group);
      view.groups.set(entry.termKey, group);
    }
    const row = document.createElement("div");
    row.className = "dictionary-entry";
    const gloss = document.createElement("p");
    gloss.lang = "uk";
    gloss.textContent = entry.translation;
    const source = dictionarySource(entry, book, chapter);
    source.addEventListener("click", event => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      dialog.close();
      if (entry.book === book && entry.chapter === chapter) selectCard(entry.unit - 1, { scroll: true });
    });
    row.append(gloss, source);
    if (owned) appendOwnerActions(view, row, snapshot, entry);
    group.append(row);
  }

  function appendOwnerActions(view, row, snapshot, entry) {
    const actions = document.createElement("div");
    actions.className = "dictionary-actions";
    actions.innerHTML = `
      <button class="ctl" type="button">Edit</button>
      <button class="ctl" type="button">Delete</button>`;
    const [edit, remove] = actions.querySelectorAll("button");
    edit.setAttribute("aria-label", `Edit entry for ${entry.term}`);
    remove.setAttribute("aria-label", `Delete entry for ${entry.term}`);

    const form = document.createElement("form");
    form.hidden = true;
    form.innerHTML = `
      <label>Ukrainian translation <textarea lang="uk" maxlength="500" required></textarea></label>
      <div class="dictionary-actions">
        <button class="ctl" type="button">Cancel</button>
        <button class="ctl" type="submit">Save</button>
      </div>`;
    const textarea = form.querySelector("textarea");
    const [cancel, save] = form.querySelectorAll("button");

    async function change(translation) {
      if (!isCurrent(view)) return;
      edit.disabled = remove.disabled = cancel.disabled = save.disabled = textarea.readOnly = true;
      status.textContent = translation === null ? "Deleting…" : "Saving…";
      try {
        const changed = await changeDictionaryEntry(db, firestore, snapshot, translation);
        if (!changed) {
          if (isCurrent(view)) status.textContent = "This entry changed. Search again to load the latest version.";
          return;
        }
        if (auth.currentUser?.uid !== view.uid || !dialog.open) return;
        ownerIds = myEntries = null;
        search.focus();
        refresh(translation === null ? "Entry deleted." : "Entry updated.");
      } catch {
        if (isCurrent(view)) status.textContent = translation === null
          ? "Couldn’t delete the entry. Please try again."
          : "Couldn’t save. Your draft is still here. Please try again.";
      } finally {
        edit.disabled = remove.disabled = cancel.disabled = save.disabled = textarea.readOnly = false;
      }
    }

    edit.addEventListener("click", () => {
      textarea.setCustomValidity("");
      textarea.value = entry.translation;
      actions.hidden = true;
      form.hidden = false;
      textarea.focus();
    });
    cancel.addEventListener("click", () => {
      form.hidden = true;
      actions.hidden = false;
      edit.focus();
    });
    textarea.addEventListener("input", () => textarea.setCustomValidity(""));
    form.addEventListener("submit", event => {
      event.preventDefault();
      const translation = textarea.value.trim().normalize("NFC");
      textarea.setCustomValidity(translation ? "" : "Enter a Ukrainian translation.");
      if (!save.disabled && form.reportValidity()) change(translation);
    });
    remove.addEventListener("click", () => {
      if (window.confirm(`Delete your entry for “${entry.term}”?`)) change(null);
    });
    row.append(actions, form);
  }

  opener.addEventListener("click", () => {
    if (!auth.currentUser || dialog.open) return;
    dialog.showModal();
    refresh();
  });
  dialog.querySelector(".dictionary-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    resetView();
    if (!opener.hidden) opener.focus();
  });
  filters.addEventListener("submit", event => {
    event.preventDefault();
    refresh();
  });
  filters.querySelector("fieldset").addEventListener("change", () => refresh());
  for (const button of [more, retry]) {
    button.addEventListener("click", () => {
      if (activeView) loadPage(activeView);
    });
  }
  authSdk.onAuthStateChanged(auth, user => {
    opener.hidden = !user;
    if (activeView && activeView.uid !== user?.uid) {
      resetView();
      dialog.close();
    }
  });
}
