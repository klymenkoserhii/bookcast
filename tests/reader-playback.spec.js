const { test, expect } = require('@playwright/test');

const readers = [
  { name: 'bilingual', path: '/lalka-2/chapter-02.html' },
  { name: 'trilingual', path: '/conrad-tajny-agent/chapter-01.html' },
];

for (const reader of readers) {
  test(`${reader.name}: section boundaries and continuous playback`, async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(reader.path);
    const audio = page.locator('#audio');
    const cards = page.locator('.unit');
    await expect(cards.first()).toBeVisible();
    await expect.poll(() => audio.evaluate(el => ({
      ready: el.readyState,
      src: el.currentSrc,
    })), { timeout: 45_000 }).toMatchObject({
      ready: expect.any(Number),
      src: expect.stringMatching(/^blob:/),
    });
    await expect.poll(() => audio.evaluate(el => el.readyState)).toBeGreaterThanOrEqual(1);

    const times = await page.evaluate(() => ({
      start: CHAPTER[0].start,
      boundary: endOf(0),
    }));
    await cards.nth(0).locator('.play').click();
    await expect.poll(() => audio.evaluate(el => !el.paused)).toBe(true);
    const playingAt = await audio.evaluate(el => el.currentTime);
    expect(playingAt).toBeGreaterThanOrEqual(times.start - 0.3);
    expect(playingAt).toBeLessThan(times.boundary);

    await audio.evaluate((el, boundary) => { el.currentTime = boundary - 0.3; }, times.boundary);
    await expect.poll(() => audio.evaluate(el => el.paused), { timeout: 5_000 }).toBe(true);
    const stoppedAt = await audio.evaluate(el => el.currentTime);
    expect(stoppedAt).toBeGreaterThanOrEqual(times.boundary - 0.3);
    expect(stoppedAt).toBeLessThanOrEqual(times.boundary + 0.4);

    await cards.nth(0).locator('.pl').click();
    const continuous = page.locator('#continuous');
    await continuous.click();
    await expect(continuous).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => audio.evaluate(el => !el.paused)).toBe(true);
    await audio.evaluate((el, boundary) => { el.currentTime = boundary - 0.3; }, times.boundary);
    await expect(cards.nth(1)).toHaveClass(/is-playing/, { timeout: 5_000 });
    await expect.poll(() => audio.evaluate(el => !el.paused)).toBe(true);
    await continuous.click();
    await expect.poll(() => audio.evaluate(el => el.paused)).toBe(true);
    expect(errors).toEqual([]);
  });
}

const clipKey = '1'.repeat(64);
// One second of silence in a real media file, so these exercise browser media
// events without requiring the local synthesis tools or shipping a clip.
const clipFixture = Buffer.alloc(44 + 16000);
clipFixture.write('RIFF', 0);
clipFixture.writeUInt32LE(clipFixture.length - 8, 4);
clipFixture.write('WAVEfmt ', 8);
clipFixture.writeUInt32LE(16, 16);
clipFixture.writeUInt16LE(1, 20); // PCM
clipFixture.writeUInt16LE(1, 22); // mono
clipFixture.writeUInt32LE(8000, 24);
clipFixture.writeUInt32LE(16000, 28);
clipFixture.writeUInt16LE(2, 32);
clipFixture.writeUInt16LE(16, 34);
clipFixture.write('data', 36);
clipFixture.writeUInt32LE(clipFixture.length - 44, 40);

for (const outcome of ['resume Polish', 'resume after failure', 'stop', 'then play Ukrainian']) {
  test(`dictionary clip: ${outcome}`, async ({ page }) => {
    await page.route('https://www.gstatic.com/firebasejs/**', route => route.abort());
    await page.route(`**/dictionary/audio/${clipKey}.webm`, route => outcome === 'resume after failure'
      ? route.fulfill({ status: 404 }) : route.fulfill({ body: clipFixture, contentType: 'audio/wav' }));
    await page.goto('/scena-teatralna-trojki/chapter-02.html');
    const audio = page.locator('#audio');
    await expect.poll(() => audio.evaluate(element => element.readyState)).toBeGreaterThanOrEqual(1);
    const atSectionEnd = outcome === 'then play Ukrainian';
    const cue = await page.evaluate(({ atSectionEnd, clipKey }) => {
      const end = atSectionEnd ? endOf(0) - 0.015 : startOf(0) + 1;
      state.dictionaryCues[0] = [{ end, key: clipKey }];
      return end;
    }, { atSectionEnd, clipKey });
    const request = page.waitForRequest(`**/dictionary/audio/${clipKey}.webm`);
    const play = page.locator('#u-1 .pl-row .play');
    await (atSectionEnd ? page.locator('#continuous') : play).click();
    await expect.poll(() => audio.evaluate(el => !el.paused)).toBe(true);
    await audio.evaluate((el, cue) => { el.currentTime = cue - 0.3; }, cue);
    await request;

    if (outcome === 'resume after failure') {
      await expect.poll(() => page.evaluate(() => audio.currentTime > state.dictionaryCues[0][0].end + 0.15
        && !audio.paused && !state.dictionaryClip)).toBe(true);
      return;
    }

    await expect.poll(() => page.evaluate(() => {
      const player = state.dictionaryClip?.player;
      return !!player && player.currentTime > 0 && audio.paused && audioUa.paused;
    })).toBe(true);
    const pausedAt = await audio.evaluate(el => el.currentTime);
    expect(pausedAt).toBeGreaterThanOrEqual(cue);

    if (outcome === 'stop') {
      const clip = await page.evaluateHandle(() => state.dictionaryClip.player);
      await play.click();
      await clip.evaluate(player => player.dispatchEvent(new Event('ended')));
      expect(await page.evaluate(() => [state.playing, audio.paused, state.dictionaryClip])).toEqual([false, true, null]);
    } else {
      if (atSectionEnd) {
        await expect.poll(() => page.evaluate(() => !audioUa.paused && audio.paused && !state.dictionaryClip))
          .toBe(true);
      } else {
        await expect.poll(() => audio.evaluate(el => !el.paused)).toBe(true);
        const resumedAt = await audio.evaluate(el => el.currentTime);
        expect(resumedAt).toBeGreaterThanOrEqual(pausedAt);
        expect(resumedAt).toBeLessThan(pausedAt + 1);
      }
    }
  });
}
