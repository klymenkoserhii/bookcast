const { test, expect } = require('@playwright/test');
const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');

const pilot = '/scena-teatralna-trojki/chapter-02.html';
const firebase = {
  app: 'export const initializeApp = () => ({});',
  auth: `
    export const getAuth = () => ({
      currentUser: sessionStorage.getItem('dictionaryUser') ? { uid: 'reader' } : null,
    });
    export const onAuthStateChanged = (auth, listener) => listener(auth.currentUser);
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
      return result;
    }
  `,
};

async function mockFirebase(page, signedIn) {
  if (signedIn) {
    await page.addInitScript(() => sessionStorage.setItem('dictionaryUser', 'reader'));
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
  await add.focus();
  await page.keyboard.press('Space');
  await expect(polish).toHaveValue('');
  await polish.fill('ROZGRYŹĆ');
  await ukrainian.fill('збагнути');
  await save.click();
  await expect(dialog.getByRole('status')).toHaveText('You already saved this term: розкусити; збагнути');
  await dialog.getByRole('button', { name: 'Update my entry' }).click();
  await expect(dialog.getByRole('status')).toHaveText('Saved to the shared dictionary.');
});

test('signed-out readers see no dictionary controls', async ({ page }) => {
  await mockFirebase(page, false);
  await page.goto(pilot);
  await expect(page.locator('#u-1 .dictionary-add')).toBeAttached();
  await expect(page.getByRole('button', { name: 'Add word' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Shared dictionary' })).toHaveCount(0);
});

test('only opted-in hosted chapters load Firebase for the dictionary', async ({ page }) => {
  const requests = await mockFirebase(page, true);
  await page.goto('/scena-teatralna-trojki/chapter-01.html');
  await expect(page.locator('#u-1 .play')).toBeEnabled();
  await expect(page.locator('.dictionary-add')).toHaveCount(0);

  await page.goto(pathToFileURL(resolve('public', `.${pilot}`)).href);
  await expect(page.locator('#u-1 .play')).toBeEnabled();
  await expect(page.locator('.dictionary-add')).toHaveCount(0);
  expect(requests).toEqual([]);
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
    localStorage.setItem('dictionaryEntries/tlo', JSON.stringify({
      ...entry, term: 'tło', termKey: 'tło', translation: 'тло', book: 'lalka-2',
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
    'href', '../lalka-2/chapter-02.html#u-145');

  await search.fill('ROZGRY');
  await search.press('Enter');
  await expect(panel.getByText('тло', { exact: true })).toHaveCount(0);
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
});
