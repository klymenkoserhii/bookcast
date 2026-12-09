const { test, expect } = require('@playwright/test');
const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');

const dictionary = '/dictionary/index.html';

test('the library links to dictionary audio and single playback ends without advancing', async ({ page }) => {
  await page.route(/\/firebase-(app|auth)\.js$/, route => route.fulfill({
    contentType: 'text/javascript',
    headers: { 'Access-Control-Allow-Origin': '*' },
    body: route.request().url().endsWith('firebase-app.js')
      ? 'export const initializeApp = () => ({});'
      : 'export const getAuth = () => ({}); export const onAuthStateChanged = (_, callback) => callback({ uid: "reader" });',
  }));
  const requests = [];
  page.on('request', request => {
    if (request.url().includes('/dictionary/audio/')) requests.push(request.url());
  });
  await page.goto('/');
  await page.getByRole('link', { name: 'Dictionary audio' }).click();
  await expect(page).toHaveURL(dictionary);
  const cards = page.getByRole('listitem');
  await expect(cards.first().locator('[lang="uk"]')).toBeVisible();
  await expect(page.getByRole('status')).toContainText('dictionary clips');
  expect(requests).toEqual([]);

  const play = cards.first().getByRole('button', { name: /^Play / });
  await play.click();
  await expect(cards.first()).toHaveClass(/is-playing/);
  await expect.poll(() => page.locator('#clip').evaluate(audio => audio.currentTime)).toBeGreaterThan(0);
  await expect(page.getByRole('status')).toHaveText('Playback finished.');
  await expect(page.locator('.unit.is-playing')).toHaveCount(0);
  expect(new Set(requests).size).toBe(1);
});

test('play all advances past an unavailable clip and can be stopped', async ({ page }) => {
  await page.goto(dictionary);
  const cards = page.getByRole('listitem');
  const unavailable = await page.evaluate(() => DICTIONARY_AUDIO_ENTRIES[1].key);
  await page.route(`**/dictionary/audio/${unavailable}.webm`, route => route.fulfill({ status: 404 }));
  const playAll = page.getByRole('button', { name: 'Play all' });
  await playAll.click();
  await expect(cards.first()).toHaveClass(/is-playing/);
  await expect(cards.nth(2)).toHaveClass(/is-playing/);
  await expect.poll(() => page.locator('#clip').evaluate(audio => audio.currentTime)).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Stop all' }).click();
  await expect(page.getByRole('status')).toHaveText('Playlist stopped.');
  await expect(playAll).toBeEnabled();
  await expect(page.locator('.unit.is-playing')).toHaveCount(0);
  expect(await page.locator('#clip').evaluate(audio => audio.paused && !audio.hasAttribute('src'))).toBe(true);
});

test('the dictionary audio page plays local files', async ({ page }) => {
  const externalRequests = [];
  page.on('request', request => {
    if (/^https?:/.test(request.url())) externalRequests.push(request.url());
  });
  await page.goto(pathToFileURL(resolve('public', `.${dictionary}`)).href);
  await page.getByRole('listitem').first().getByRole('button', { name: /^Play / }).click();
  await expect.poll(() => page.locator('#clip').evaluate(audio => !audio.paused && audio.currentTime > 0)).toBe(true);
  expect(externalRequests).toEqual([]);
});
