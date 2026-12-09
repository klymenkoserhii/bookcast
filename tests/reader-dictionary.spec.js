const { test, expect } = require('@playwright/test');
const { execFileSync } = require('node:child_process');
const { readFile } = require('node:fs/promises');
const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');

const pilot = '/scena-teatralna-trojki/chapter-02.html';
const sourceClip = '8a23f303b112e9b3329f1b24a0309380dcd7943b8c97affbc77f500afd58bf47';
const firebase = {
  app: 'export const initializeApp = () => ({});',
  auth: `
    export const getAuth = () => ({
      get currentUser() {
        return sessionStorage.getItem('dictionaryUser') ? { uid: 'reader' } : null;
      },
    });
    export function onAuthStateChanged(auth, listener) {
      const notify = () => listener(auth.currentUser);
      document.addEventListener('dictionary-auth-change', notify);
      notify();
    }
  `,
  firestore: `
    export const getFirestore = () => ({});
    export const doc = (_, collection, id) => collection + '/' + id;
    export const collection = (_, name) => name;
    export const serverTimestamp = () => '__timestamp__';
    export const documentId = () => '__id__';
    export const query = (collection, ...constraints) => ({ collection, constraints });
    export const where = (key, operator, value) => ({ type: 'where', key, operator, value });
    export const orderBy = key => ({ type: 'order', key });
    export const limit = value => ({ type: 'limit', value });
    export const startAt = value => ({ type: 'start', value });
    export const startAfter = value => ({ type: 'after', value });
    export const endAt = value => ({ type: 'end', value });
    const read = ref => JSON.parse(localStorage.getItem(ref));
    function snapshot(ref) {
      const value = read(ref);
      return {
        id: ref.split('/').at(-1),
        exists: () => Boolean(value),
        data: () => ({ ...value, updatedAt: { isEqual: () => true } }),
      };
    }
    export async function getDocsFromServer({ collection, constraints }) {
      const order = constraints.find(constraint => constraint.type === 'order');
      let docs = Object.keys(localStorage).filter(key => key.startsWith(collection + '/'))
        .sort().map(snapshot);
      if (order) {
        docs.sort((a, b) => a.data()[order.key].localeCompare(b.data()[order.key], 'pl'));
      }
      for (const item of constraints) {
        if (item.type === 'where') docs = docs.filter(doc => {
          const value = item.key === '__id__' ? doc.id : doc.data()[item.key];
          return item.operator === 'in' ? item.value.includes(value) : value === item.value;
        });
        if (item.type === 'start') docs = docs.filter(doc => doc.data()[order.key] >= item.value);
        if (item.type === 'end') docs = docs.filter(doc => doc.data()[order.key] <= item.value);
        if (item.type === 'after') docs = docs.slice(docs.findIndex(doc => doc.id === item.value.id) + 1);
      }
      const cap = constraints.find(item => item.type === 'limit');
      if (cap) docs = docs.slice(0, cap.value);
      return { docs, size: docs.length };
    }
    export function onSnapshot(query, options, next, error) {
      let active = true;
      async function notify() {
        const snapshots = await getDocsFromServer(query);
        if (active) next({
          ...snapshots,
          metadata: { fromCache: document.documentElement.hasAttribute('data-dictionary-offline') },
        });
      }
      const fail = () => error(new Error('Unavailable'));
      document.addEventListener('dictionary-entries-change', notify);
      document.addEventListener('dictionary-entries-error', fail);
      notify();
      return () => {
        active = false;
        document.removeEventListener('dictionary-entries-change', notify);
        document.removeEventListener('dictionary-entries-error', fail);
      };
    }
    export async function runTransaction(_, operation) {
      if (document.documentElement.dataset.failDictionarySave) throw new Error('Unavailable');
      const writes = [];
      const result = await operation({
        get: async ref => snapshot(ref),
        set: (ref, data) => writes.push([ref, data]),
        update: (ref, data) => writes.push([ref, { ...read(ref), ...data }]),
        delete: ref => writes.push([ref, null]),
      });
      for (const [ref, data] of writes) {
        if (data === null) localStorage.removeItem(ref);
        else localStorage.setItem(ref, JSON.stringify(data));
      }
      document.dispatchEvent(new Event('dictionary-entries-change'));
      return result;
    }
  `,
};

async function mockFirebase(page, signedIn) {
  if (signedIn) {
    await page.addInitScript(() => {
      if (location.protocol !== 'file:') sessionStorage.setItem('dictionaryUser', 'reader');
    });
  }
  const requests = [];
  await page.route(/\/firebase-(app|auth|firestore)\.js$/, route => {
    const module = /firebase-(\w+)\.js$/.exec(route.request().url())[1];
    requests.push(module);
    return route.fulfill({
      body: firebase[module], contentType: 'text/javascript',
      headers: { 'access-control-allow-origin': '*' },
    });
  });
  return requests;
}

test('the signed-in pilot saves selected Polish text, retries failures and reopens the existing entry', async ({ page }) => {
  await mockFirebase(page, true);
  await page.goto(`${pilot}#u-145`);
  const card = page.locator('#u-145');
  const add = card.getByRole('button', { name: 'Add word' });
  await expect(add).toBeVisible();

  // Simulate a native selection being dismissed before the opener receives focus.
  await card.locator('.pl .w').filter({ hasText: /^rozgryzły$/ }).evaluate(node => {
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(node);
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    selection.removeAllRanges();
  });
  await add.click();
  const dialog = page.getByRole('dialog', { name: 'Add word' });
  const polish = dialog.getByLabel('Polish term');
  const ukrainian = dialog.getByLabel('Ukrainian translation');
  await expect(polish).toHaveValue('rozgryzły');
  await expect(dialog.getByText(/Niebo nad lotniskiem · §145/)).toBeVisible();
  await polish.fill('rozgryźć');
  await ukrainian.fill('розкусити; збагнути');
  const save = dialog.getByRole('button', { name: 'Save', exact: true });
  await page.evaluate(() => { document.documentElement.dataset.failDictionarySave = 'true'; });
  await save.click();
  await expect(dialog.getByRole('status')).toContainText('Your draft is still here');
  await expect(polish).toHaveValue('rozgryźć');
  await expect(ukrainian).toHaveValue('розкусити; збагнути');
  await page.evaluate(() => { delete document.documentElement.dataset.failDictionarySave; });
  await save.click();
  await expect(dialog.getByRole('status')).toHaveText('Saved to the shared dictionary.');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(add).toBeFocused();

  await page.reload();
  await expect(add).toBeVisible();
  const mark = card.locator('.pl .dictionary-mark').filter({ hasText: /^rozgryzły$/ });
  await mark.hover();
  await expect(page.getByRole('tooltip')).toHaveText('розкусити; збагнути');
  await add.focus();
  await page.keyboard.press('Space');
  await expect(polish).toHaveValue('');
  await polish.fill('ROZGRYŹĆ');
  await ukrainian.fill('збагнути');
  await save.click();
  await expect(dialog.getByRole('status')).toHaveText('You already saved this term: розкусити; збагнути');
  await dialog.getByRole('button', { name: 'Update my entry' }).click();
  await expect(dialog.getByRole('status')).toHaveText('Saved to the shared dictionary.');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await mark.hover();
  await expect(page.getByRole('tooltip')).toHaveText('збагнути');
});

test('signed-out readers see no dictionary controls', async ({ page }) => {
  await mockFirebase(page, false);
  await page.goto(pilot);
  await expect(page.locator('#u-1 .dictionary-add')).toBeAttached();
  await expect(page.getByRole('button', { name: 'Add word' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Shared dictionary' })).toHaveCount(0);
  await expect(page.locator('.dictionary-mark')).toHaveCount(0);
});

test('audio export includes unique pairs across shared dictionary pages regardless of search', async ({ page }) => {
  await mockFirebase(page, true);
  const pairs = Array.from({ length: 35 }, (_, i) => ({
    term: `słowo ${String(i).padStart(2, '0')}`,
    translation: `переклад ${i}`,
  }));
  pairs.push({ term: pairs[29].term, translation: 'інший переклад' });
  await page.addInitScript(pairs => {
    [...pairs, pairs[29]].forEach((pair, i) => {
      localStorage.setItem(`dictionaryEntries/${i}`, JSON.stringify({
        ...pair, termKey: pair.term, book: 'scena-teatralna-trojki', chapter: 2, unit: 4,
      }));
    });
  }, pairs);
  await page.goto(pilot);
  await page.getByRole('button', { name: 'Shared dictionary' }).click();
  const dialog = page.getByRole('dialog', { name: 'Shared dictionary' });
  const search = dialog.getByRole('searchbox');
  await search.fill('nieznane');
  await search.press('Enter');
  await expect(dialog.getByText('No matching entries.')).toBeVisible();
  const downloaded = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Export audio list' }).click();
  const file = await downloaded;
  expect(file.suggestedFilename()).toBe('dictionary-pairs.json');
  const exported = JSON.parse(await readFile(await file.path(), 'utf8'));
  expect(exported).toHaveLength(pairs.length);
  expect(exported).toEqual(expect.arrayContaining(pairs));
});

test('timed dictionary matches use the same pair keys as the local clip builder', async ({ page }) => {
  const pairs = [
    ['rozgryźć', 'збагнути'],
    ['rozgryźć'.normalize('NFD'), 'збагнути'],
    ['rozgryźć', 'розкусити'],
    ['"Czyżby?"', '«Невже?»'],
  ];
  const pythonKeys = JSON.parse(execFileSync('python3', ['-c', [
    'import json, sys',
    'from scripts.build_dictionary_audio import clip_key',
    'print(json.dumps([clip_key(*pair) for pair in json.load(sys.stdin)]))',
  ].join('\n')], { input: JSON.stringify(pairs), encoding: 'utf8' }));

  await mockFirebase(page, true);
  await page.addInitScript(() => {
    localStorage.setItem('dictionaryEntries/alias', JSON.stringify({
      term: 'rozgryźć', termKey: 'rozgryźć', translation: 'збагнути', sourceText: 'rozgryzły',
      book: 'scena-teatralna-trojki', chapter: 2, unit: 145,
    }));
  });
  await page.goto(`${pilot}#u-145`);
  const mark = page.locator('#u-145 .dictionary-mark').filter({ hasText: /^rozgryzły$/ });
  await expect(mark).toBeVisible();
  const result = await mark.evaluate(async (node, { pairs, available }) => {
    const entry = els[144];
    const end = entry.wordTimes[entry.words.indexOf(node.closest('.w'))][1];
    const index = dictionaryMatchIndex([{ term: 'rozgryzły', translation: 'збагнути' }]);
    const untimed = document.createElement('article');
    untimed.innerHTML = '<p class="pl">rozgryzły</p>';
    return {
      keys: await Promise.all(pairs.map(pair => dictionaryClipKey(...pair))),
      end,
      resolved: await resolveDictionaryAudioCues([entry.dictionaryMatches], new Set([available])),
      missing: await resolveDictionaryAudioCues([entry.dictionaryMatches], new Set()),
      untimed: markDictionaryParagraph({ card: untimed }, 144, index, () => {}),
    };
  }, { pairs, available: sourceClip });
  expect(result.keys).toEqual(pythonKeys);
  expect(result.keys.slice(0, 2)).toEqual([sourceClip, sourceClip]);
  expect(result.keys[2]).not.toBe(sourceClip);
  expect(result.resolved).toEqual([[{ end: result.end, key: sourceClip }]]);
  expect(result.missing).toEqual([[]]);
  expect(result.untimed).toEqual([]);
});

test('dictionary clips are opt-in, play the published pair and remember the setting', async ({ page }) => {
  await mockFirebase(page, true);
  await page.addInitScript(() => {
    localStorage.setItem('dictionaryEntries/alias', JSON.stringify({
      term: 'rozgryźć', termKey: 'rozgryźć', translation: 'збагнути', sourceText: 'rozgryzły',
      book: 'scena-teatralna-trojki', chapter: 2, unit: 145,
    }));
  });
  const requests = [];
  await page.route('**/dictionary/audio/**', route => {
    const file = new URL(route.request().url()).pathname.split('/').at(-1);
    requests.push(file);
    return file === 'manifest.json'
      ? route.fulfill({ json: { version: 1, clips: [sourceClip] } })
      : route.fulfill({
        path: resolve('public/andersen-basnie/audio/chapter-15.webm'), contentType: 'audio/webm',
      });
  });
  await page.goto(`${pilot}#u-145`);
  const toggle = page.getByRole('button', { name: 'Play dictionary clips' });
  const audio = page.locator('#audio');
  const play = page.locator('#u-145 .pl-row .play');
  const mark = page.locator('#u-145 .dictionary-mark').filter({ hasText: /^rozgryzły$/ });
  await expect(mark).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(() => audio.evaluate(element => element.readyState)).toBeGreaterThanOrEqual(1);
  const end = await page.evaluate(() => els[144].dictionaryMatches[0].end);
  async function approachTerm() {
    await play.click();
    await expect.poll(() => audio.evaluate(el => !el.paused)).toBe(true);
    await audio.evaluate((el, end) => { el.currentTime = end - 0.3; }, end);
  }
  await approachTerm();
  await expect.poll(() => audio.evaluate(el => el.currentTime)).toBeGreaterThan(end + 0.1);
  expect(requests).toEqual([]);
  await play.click();

  await toggle.focus();
  await page.keyboard.press('Space');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => page.evaluate(() => state.dictionaryCues[144]?.[0]?.key)).toBe(sourceClip);
  await approachTerm();
  await expect.poll(() => page.evaluate(() => {
    const player = state.dictionaryClip?.player;
    return Boolean(player && player.currentTime > 0 && audio.paused);
  })).toBe(true);
  expect(requests).toEqual(['manifest.json', `${sourceClip}.webm`]);

  await page.evaluate(() => {
    sessionStorage.removeItem('dictionaryUser');
    document.dispatchEvent(new Event('dictionary-auth-change'));
  });
  await expect(toggle).toBeHidden();
  await expect.poll(() => page.evaluate(() => !state.dictionaryClip && !audio.paused)).toBe(true);
  await page.reload();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
});

test('all hosted books offer the dictionary; vocabulary pages and local files do not load Firebase', async ({ page }) => {
  const requests = await mockFirebase(page, true);
  const books = [
    'andersen-basnie', 'conrad-tajny-agent', 'lalka', 'lalka-2',
    'pies-baskervilleow', 'poe-zloty-zuk', 'scena-teatralna-trojki',
  ];
  for (const book of books) {
    await page.goto(`/${book}/chapter-01.html`);
    await expect(page.getByRole('button', { name: 'Shared dictionary' })).toBeVisible();
    await expect(page.locator('#u-1').getByRole('button', { name: 'Add word' })).toBeVisible();
  }
  expect(new Set(requests)).toEqual(new Set(['app', 'auth', 'firestore']));
  requests.length = 0;

  await page.goto('/scena-teatralna-trojki/chapter-02.vocab.html');
  await expect(page.getByRole('button', { name: 'Shared dictionary' })).toHaveCount(0);

  await page.goto(pathToFileURL(resolve('public', `.${pilot}`)).href);
  await expect(page.locator('#u-1 .pl-row .play')).toBeEnabled();
  await expect(page.locator('.dictionary-add')).toHaveCount(0);
  expect(requests).toEqual([]);
});

test('chapter dictionary marks track signed-in entries, matching whole words and longest phrases', async ({ page }) => {
  await mockFirebase(page, true);
  await page.addInitScript(() => {
    for (const [term, book, translation = 'переклад'] of [
      ['CHECKLISTA', 'scena-teatralna-trojki'],
      ['check', 'scena-teatralna-trojki'],
      ['kawka', 'scena-teatralna-trojki'],
      ['kawka, checklista', 'scena-teatralna-trojki', 'кава, контрольний список'],
      ['leży', 'another-book'],
      ['lezy', 'scena-teatralna-trojki'],
    ]) {
      localStorage.setItem('dictionaryEntries/' + term, JSON.stringify({
        term, termKey: term.toLowerCase(), book, chapter: 2, unit: 4, translation,
      }));
    }
  });
  await page.goto(`${pilot}#u-4`);
  const marks = page.locator('.dictionary-mark');
  const checklist = marks.filter({ hasText: /^checklista$/ });
  const atStart = page.locator('#u-4 .pl');
  await expect(checklist).toHaveCount(2);
  await expect(atStart.locator('.dictionary-mark').filter({ hasText: /^kawka,$/ })).toHaveCount(1);
  await expect(marks.filter({ hasText: /^(check|leży)$/ })).toHaveCount(0);
  await atStart.locator('.dictionary-mark').filter({ hasText: /^checklista$/ }).hover();
  await expect(page.getByRole('tooltip')).toHaveText('кава, контрольний список');

  await page.evaluate(() => {
    localStorage.removeItem('dictionaryEntries/CHECKLISTA');
    localStorage.removeItem('dictionaryEntries/kawka, checklista');
    localStorage.setItem('dictionaryEntries/paszporcik', JSON.stringify({
      term: 'paszporcik', termKey: 'paszporcik', book: 'scena-teatralna-trojki',
      chapter: 2, unit: 4, translation: 'паспорт',
    }));
    document.dispatchEvent(new Event('dictionary-entries-change'));
  });
  await expect(checklist).toHaveCount(0);
  await expect(atStart.locator('.dictionary-mark').filter({ hasText: /^paszporcik$/ })).toBeVisible();
  await expect(atStart).toContainText('kawka, checklista, paszporcik leży');

  await page.evaluate(() => {
    localStorage.setItem('dictionaryEntries/lista', JSON.stringify({
      term: 'lista kontrolna', termKey: 'lista kontrolna', sourceText: 'checklista',
      book: 'scena-teatralna-trojki', chapter: 2, unit: 4, translation: 'контрольний список',
    }));
    document.dispatchEvent(new Event('dictionary-entries-change'));
  });
  await expect(checklist).toHaveCount(1);
  await expect(atStart.locator('.dictionary-mark').filter({ hasText: /^checklista$/ })).toBeVisible();

  await page.evaluate(() => {
    document.documentElement.setAttribute('data-dictionary-offline', '');
    document.dispatchEvent(new Event('dictionary-entries-change'));
  });
  await expect(marks).toHaveCount(0);
  await page.evaluate(() => {
    document.documentElement.removeAttribute('data-dictionary-offline');
    document.dispatchEvent(new Event('dictionary-entries-change'));
  });
  await expect(atStart.locator('.dictionary-mark').filter({ hasText: /^paszporcik$/ })).toBeVisible();
  await page.evaluate(() => {
    sessionStorage.removeItem('dictionaryUser');
    document.dispatchEvent(new Event('dictionary-auth-change'));
  });
  await expect(marks).toHaveCount(0);
  await page.evaluate(() => {
    sessionStorage.setItem('dictionaryUser', 'reader');
    document.dispatchEvent(new Event('dictionary-auth-change'));
  });
  await expect(checklist).toHaveCount(1);
  await page.evaluate(() => document.dispatchEvent(new Event('dictionary-entries-error')));
  await expect(marks).toHaveCount(0);
});

test('dictionary tooltips show distinct Ukrainian glosses without affecting selection or timed words', async ({ page }) => {
  await mockFirebase(page, true);
  await page.addInitScript(() => {
    ['контрольний список', 'перелік перевірок', 'контрольний список'].forEach((translation, i) => {
      localStorage.setItem(`dictionaryEntries/tooltip-${i}`, JSON.stringify({
        term: 'checklista', termKey: 'checklista', translation,
        book: 'scena-teatralna-trojki', chapter: 2, unit: 4,
      }));
    });
  });
  await page.goto(`${pilot}#u-4`);
  const card = page.locator('#u-4');
  const mark = card.locator('.pl .dictionary-mark').filter({ hasText: /^checklista$/ });
  await expect(mark).toBeVisible();
  const tooltip = page.locator(`#${await mark.getAttribute('aria-describedby')}`);

  await mark.hover();
  await expect(tooltip).toBeVisible();
  await expect(tooltip.locator('div')).toHaveText(['контрольний список', 'перелік перевірок']);
  await expect(card.locator('.pl')).not.toContainText('контрольний список');
  await page.mouse.move(0, 0);
  await expect(tooltip).toBeHidden();

  await mark.focus();
  await expect(tooltip).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tooltip).toBeHidden();
  await expect(mark).toBeFocused();

  await mark.evaluate(node => {
    const word = node.closest('.w');
    const unit = els[3];
    updateWord(3, unit.wordTimes[unit.words.indexOf(word)][0]);
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(node);
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  });
  await expect(card.locator('.w.is-current .dictionary-mark')).toHaveText('checklista');
  await card.getByRole('button', { name: 'Add word' }).click();
  await expect(page.getByRole('dialog', { name: 'Add word' }).getByLabel('Polish term')).toHaveValue('checklista');
});

test('signed-in readers can browse shared glosses, manage their own, and return to a passage', async ({ page }) => {
  await mockFirebase(page, true);
  // Cloudflare serves the chapter at its extensionless URL.
  const cleanPilot = pilot.replace(/\.html$/, '');
  await page.route(`**${cleanPilot}`, route => route.fulfill({
    path: resolve('public', `.${pilot}`),
  }));
  await page.goto(cleanPilot);
  await expect(page).toHaveURL(url => url.pathname === cleanPilot);
  await page.evaluate(() => {
    const entry = {
      term: 'rozgryźć', termKey: 'rozgryźć', book: 'scena-teatralna-trojki', chapter: 2, unit: 145,
    };
    for (const [id, uid, translation, unit] of [
      ['own', 'reader', 'розкусити', 145],
      ['shared', 'other', 'збагнути', 144],
    ]) {
      localStorage.setItem(`dictionaryEntries/${id}`, JSON.stringify({ ...entry, translation, unit }));
      localStorage.setItem(`dictionaryEntryOwners/${id}`, JSON.stringify({ uid }));
    }
    localStorage.setItem('dictionaryEntries/wokulski', JSON.stringify({
      ...entry, term: 'Wokulski', termKey: 'wokulski', translation: 'Вокульський', book: 'lalka-2', unit: 1,
    }));
  });

  const open = page.getByRole('button', { name: 'Shared dictionary' });
  await expect(open).toBeVisible();
  await open.focus();
  await page.keyboard.press('Space');
  const panel = page.getByRole('dialog', { name: 'Shared dictionary' });
  const search = panel.getByRole('searchbox', { name: 'Search Polish terms' });
  await expect(panel.getByRole('heading', { name: 'rozgryźć' })).toHaveCount(1);
  expect((await panel.boundingBox()).width).toBeLessThan(page.viewportSize().width);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => (await panel.boundingBox()).width).toBe(390);
  const mine = panel.locator('.dictionary-entry').filter({ hasText: 'розкусити' });
  const shared = panel.locator('.dictionary-entry').filter({ hasText: 'збагнути' });
  await expect(shared).toBeVisible();
  await expect(shared.getByRole('button')).toHaveCount(0);
  await expect(panel.getByRole('link', { name: /lalka 2/ })).toHaveAttribute(
    'href', '../lalka-2/chapter-02.html#u-1');

  await search.fill('ROZGRY');
  await search.press('Enter');
  await expect(panel.getByText('Вокульський', { exact: true })).toHaveCount(0);
  await expect(shared).toBeVisible();
  await panel.getByLabel('My entries').check();
  await expect(shared).toHaveCount(0);

  await mine.getByRole('button', { name: 'Edit entry for rozgryźć' }).click();
  await mine.getByLabel('Ukrainian translation').fill('розгадати');
  await mine.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(panel.getByText('Entry updated.')).toBeVisible();
  const edited = panel.locator('.dictionary-entry').filter({ hasText: 'розгадати' });
  page.once('dialog', prompt => prompt.accept());
  await edited.getByRole('button', { name: 'Delete entry for rozgryźć' }).click();
  await expect(panel.getByText('Entry deleted.')).toBeVisible();
  await expect(panel.locator('.dictionary-entry')).toHaveCount(0);

  await panel.getByLabel('All entries').check();
  await expect(shared).toBeVisible();
  await shared.getByRole('link').click();
  await expect(page).toHaveURL(url => url.pathname === cleanPilot && url.hash === '#u-144');
  await expect(page.locator('#u-144')).toHaveClass(/is-selected/);
  await expect(panel).toBeHidden();
  await expect(open).toBeFocused();

  await open.click();
  await search.fill('');
  await search.press('Enter');
  await panel.getByRole('link', { name: /lalka 2/ }).click();
  await expect(page).toHaveURL(/\/lalka-2\/chapter-02\.html#u-1$/);
  const first = page.locator('#u-1');
  await expect(first).toHaveClass(/is-selected/);
  await first.locator('.dictionary-mark').filter({ hasText: /^Wokulski$/ }).hover();
  await expect(page.getByRole('tooltip')).toHaveText('Вокульський');
});
