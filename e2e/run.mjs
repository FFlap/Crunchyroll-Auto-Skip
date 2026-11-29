import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertExtensionLoaded,
  ensureLoggedIn,
  launch,
  nativeSkipButton,
  overlayState,
  pickProfile,
  openEpisode,
  playFrom,
  setSettings,
  videoTime,
  waitFor,
  waitForPlayer,
} from './harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EPISODES = JSON.parse(readFileSync(path.join(HERE, 'episodes.json'), 'utf8'));
const FILTER = process.argv[2] ?? '';

const byNumber = (n) => EPISODES.find((e) => e.number === n);
const has = (episode, kind) => Boolean(episode?.segments?.[kind]);

const DEFAULTS = {
  enabled: true,
  skipRecap: true,
  skipIntro: true,
  skipOutro: true,
  delaySeconds: 3,
};

const log = (...a) => console.log('   ', ...a);

const { context, extensionId: extId } = await launch();
const page = context.pages()[0] ?? (await context.newPage());

async function open(episode) {
  await openEpisode(
    page,
    `https://www.crunchyroll.com/watch/${episode.id}/${episode.slug ?? 'x'}`,
  );
  await page.mouse.move(4, 4);
}

async function expectSkip(episode, kind, { timeout = 30000, startOffset = 2 } = {}) {
  const segment = episode.segments[kind];
  await playFrom(page, Math.max(0, segment.start - startOffset));
  await waitFor(async () => (await videoTime(page)).t >= segment.end - 1, {
    timeout,
    interval: 250,
    label: `${kind} skip on E${episode.number}`,
  });
  return (await videoTime(page)).t;
}

const CASES = [];
const test = (name, fn) => CASES.push({ name, fn });

for (const number of [500, 501, 502]) {
  const episode = byNumber(number);
  test(`E${number}: skips the intro after the configured delay`, async () => {
    await setSettings(page, extId, DEFAULTS);
    await open(episode);
    const landed = await expectSkip(episode, 'intro');
    log(`intro ${episode.segments.intro.start}-${episode.segments.intro.end} -> t=${landed.toFixed(1)}`);
  });
}

test('E500: skips the recap that starts one second after the intro', async () => {
  const episode = byNumber(500);
  await setSettings(page, extId, DEFAULTS);
  await open(episode);
  const landed = await expectSkip(episode, 'recap');
  log(`recap ${episode.segments.recap.start}-${episode.segments.recap.end} -> t=${landed.toFixed(1)}`);
});

test('E500: skips intro then recap back to back in one pass', async () => {
  const episode = byNumber(500);
  await setSettings(page, extId, DEFAULTS);
  await open(episode);
  await expectSkip(episode, 'intro');
  await waitFor(async () => (await videoTime(page)).t >= episode.segments.recap.end - 1, {
    timeout: 30000,
    interval: 250,
    label: 'recap skip immediately after the intro',
  });
  const landed = (await videoTime(page)).t;
  log(`intro then recap -> t=${landed.toFixed(1)} (recap ends ${episode.segments.recap.end})`);
});

test('E422: skips the outro (Skip Credits)', async () => {
  const episode = EPISODES.find((e) => has(e, 'credits') && e.number === 422) ??
    EPISODES.find((e) => has(e, 'credits'));
  await setSettings(page, extId, DEFAULTS);
  await open(episode);
  const landed = await expectSkip(episode, 'credits', { startOffset: 6, timeout: 90000 });
  log(`credits ${episode.segments.credits.start}-${episode.segments.credits.end} -> t=${landed.toFixed(1)}`);
});

test('delay 0 skips within a second, with no countdown', async () => {
  const episode = byNumber(501);
  await setSettings(page, extId, { ...DEFAULTS, delaySeconds: 0 });
  await open(episode);
  const segment = episode.segments.intro;
  await playFrom(page, segment.start - 2);
  await waitFor(async () => (await videoTime(page)).t >= segment.end - 1, {
    timeout: 20000,
    interval: 200,
    label: 'instant skip',
  });
  log(`instant skip landed at ${(await videoTime(page)).t.toFixed(1)}`);
});

test('the countdown bar advances left to right while it waits', async () => {
  const episode = byNumber(502);
  await setSettings(page, extId, { ...DEFAULTS, delaySeconds: 8 });
  await open(episode);
  await playFrom(page, episode.segments.intro.start - 2);

  await waitFor(async () => (await overlayState(page)).phase === 'counting', {
    timeout: 20000,
    interval: 150,
    label: 'countdown to appear',
  });
  const first = await overlayState(page);
  await page.waitForTimeout(3000);
  const later = await overlayState(page);

  if (!(later.progress > first.progress)) {
    throw new Error(`progress did not advance: ${first.progress} -> ${later.progress}`);
  }
  if (!/^CANCEL SKIP$/i.test(later.label.trim())) {
    throw new Error(`unexpected label ${JSON.stringify(later.label)}`);
  }
  log(
    `progress ${first.progress.toFixed(2)} -> ${later.progress.toFixed(2)}, ` +
      `readout "${later.readout}", native button now ${JSON.stringify(
        (await nativeSkipButton(page)).opacity,
      )}`,
  );
});

test("Crunchyroll's own button never shows through", async () => {
  const episode = byNumber(500);
  await setSettings(page, extId, { ...DEFAULTS, delaySeconds: 6 });
  await open(episode);
  await playFrom(page, episode.segments.intro.start - 3);

  await page.evaluate(() => {
    window.__bleed = 0;
    setInterval(() => {
      const button = [...document.querySelectorAll('button')].find((b) =>
        /^skip /i.test(b.getAttribute('aria-label') ?? ''),
      );
      if (!button) return;
      const style = getComputedStyle(button);
      if (style.clipPath === 'inset(100%)') return;
      if (Number(style.opacity) <= 0.15) return;
      const shell = document
        .getElementById('crunchyroll-auto-skip-overlay')
        ?.shadowRoot?.querySelector('.shell');
      const showing = shell && !shell.hidden && Number(getComputedStyle(shell).opacity) > 0.5;
      if (!showing) return void (window.__bleed += 1);
      const b = button.getBoundingClientRect();
      const s = shell.getBoundingClientRect();
      const covers =
        s.left <= b.left + 0.5 && s.right >= b.right - 0.5 &&
        s.top <= b.top + 0.5 && s.bottom >= b.bottom - 0.5;
      if (!covers) window.__bleed += 1;
    }, 50);
  });

  await waitFor(async () => (await videoTime(page)).t >= episode.segments.intro.end - 1, {
    timeout: 40000,
    interval: 300,
    label: 'intro skip',
  });

  const bleed = await page.evaluate(() => window.__bleed);
  if (bleed > 0) throw new Error(`native button was exposed in ${bleed} samples (~${bleed * 50}ms)`);
  log('native button never exposed across the whole countdown and skip');
});

test('presses each segment exactly once, and retires the pill after', async () => {
  const episode = byNumber(500);
  await setSettings(page, extId, { ...DEFAULTS, delaySeconds: 2 });
  await open(episode);
  await playFrom(page, Math.max(0, episode.segments.intro.start - 3));

  await page.evaluate(() => {
    window.__presses = {};
    window.__lingered = 0;
    document.addEventListener(
      'click',
      (event) => {
        const button = event.target instanceof Element ? event.target.closest('button') : null;
        const label = button?.getAttribute('aria-label') ?? '';
        if (/^skip /i.test(label)) window.__presses[label] = (window.__presses[label] ?? 0) + 1;
      },
      true,
    );
    setInterval(() => {
      const video = document.querySelector('video');
      const shell = document
        .getElementById('crunchyroll-auto-skip-overlay')
        ?.shadowRoot?.querySelector('.shell');
      const showing = shell && !shell.hidden && Number(getComputedStyle(shell).opacity) > 0.05;
      if (showing && video && video.currentTime > 233 && video.currentTime < 1300) {
        window.__lingered += 1;
      }
    }, 100);
  });

  await waitFor(async () => (await videoTime(page)).t >= episode.segments.recap.end + 4, {
    timeout: 60000,
    interval: 250,
    label: 'intro and recap both skipped',
  });

  const { presses, lingered } = await page.evaluate(() => ({
    presses: window.__presses,
    lingered: window.__lingered,
  }));

  for (const [label, count] of Object.entries(presses)) {
    if (count !== 1) throw new Error(`${label} was pressed ${count} times, expected exactly 1`);
  }
  if (Object.keys(presses).length !== 2) {
    throw new Error(`expected one press for intro and one for recap, got ${JSON.stringify(presses)}`);
  }
  if (lingered > 0) {
    throw new Error(`pill stayed up for ~${(lingered * 0.1).toFixed(1)}s after the segment ended`);
  }
  log(`presses ${JSON.stringify(presses)}, no leftover pill`);
});

test('cancel stops the skip and the episode keeps playing', async () => {
  const episode = byNumber(502);
  await setSettings(page, extId, { ...DEFAULTS, delaySeconds: 8 });
  await open(episode);
  const segment = episode.segments.intro;
  await playFrom(page, segment.start - 2);

  await waitFor(async () => (await overlayState(page)).phase === 'counting', {
    timeout: 20000,
    interval: 150,
    label: 'countdown to appear',
  });
  await page.evaluate(() => {
    document
      .getElementById('crunchyroll-auto-skip-overlay')
      ?.shadowRoot?.querySelector('.action')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });

  await page.waitForTimeout(6000);
  const after = await videoTime(page);
  if (after.t >= segment.end - 1) {
    throw new Error(`cancel did not hold: video reached ${after.t}`);
  }
  log(`cancelled; still inside the intro at t=${after.t.toFixed(1)} (intro ends ${segment.end})`);
});

test('a cancelled intro stays cancelled while the intro runs', async () => {
  const episode = byNumber(502);
  await setSettings(page, extId, { ...DEFAULTS, delaySeconds: 4 });
  await open(episode);
  const segment = episode.segments.intro;
  await playFrom(page, segment.start - 2);

  await waitFor(async () => (await overlayState(page)).phase === 'counting', {
    timeout: 20000,
    interval: 150,
    label: 'countdown to appear',
  });
  await page.evaluate(() => {
    document
      .getElementById('crunchyroll-auto-skip-overlay')
      ?.shadowRoot?.querySelector('.action')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });

  for (let i = 0; i < 6; i += 1) {
    await page.mouse.move(700 + i * 12, 400 + i * 7);
    await page.waitForTimeout(900);
  }
  const after = await videoTime(page);
  if (after.t >= segment.end - 1) {
    throw new Error(`cancel was undone by mouse movement: video reached ${after.t}`);
  }
  log(`still cancelled after mouse movement, t=${after.t.toFixed(1)}`);
});

test('the intro toggle switched off means no skip at all', async () => {
  const episode = byNumber(503);
  await setSettings(page, extId, { ...DEFAULTS, skipIntro: false, delaySeconds: 1 });
  await open(episode);
  const segment = episode.segments.intro;
  await playFrom(page, segment.start - 2);
  await page.waitForTimeout(9000);

  const after = await videoTime(page);
  if (after.t >= segment.end - 1) {
    throw new Error(`skipped despite skipIntro:false (t=${after.t})`);
  }
  const overlay = await overlayState(page);
  if (overlay.present && overlay.hidden === false) {
    throw new Error(`overlay shown despite skipIntro:false: ${JSON.stringify(overlay)}`);
  }
  log(`left alone, t=${after.t.toFixed(1)}`);
});

test('master switch off means the extension does nothing', async () => {
  const episode = byNumber(503);
  await setSettings(page, extId, { ...DEFAULTS, enabled: false, delaySeconds: 1 });
  await open(episode);
  const segment = episode.segments.intro;
  await playFrom(page, segment.start - 2);
  await page.waitForTimeout(9000);

  const after = await videoTime(page);
  if (after.t >= segment.end - 1) throw new Error(`skipped while disabled (t=${after.t})`);
  log(`disabled, t=${after.t.toFixed(1)}`);
});

test('still works after a page reload mid-episode', async () => {
  const episode = byNumber(504);
  await setSettings(page, extId, DEFAULTS);
  await open(episode);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitForPlayer(page, 90000);
  await page.mouse.move(4, 4);
  const landed = await expectSkip(episode, 'intro');
  log(`after reload, intro -> t=${landed.toFixed(1)}`);
});

async function expectNoCountdown() {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const overlay = await overlayState(page);
    if (overlay.hidden === false && overlay.phase === 'counting' && Number(overlay.opacity) > 0.15) {
      throw new Error(`countdown outside a segment: ${JSON.stringify(overlay)}`);
    }
    await page.waitForTimeout(100);
  }
}

test('no phantom countdown after a reload outside every skip segment', async () => {
  const episode = byNumber(515);
  await setSettings(page, extId, DEFAULTS);
  await open(episode);
  await playFrom(page, 600);
  await page.waitForTimeout(3000);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitForPlayer(page, 90000);
  await playFrom(page, null);
  const { t } = await videoTime(page);
  const insideSegment = Object.values(episode.segments).some(
    (segment) => t >= segment.start - 5 && t <= segment.end + 5,
  );
  if (t < episode.segments.intro.end + 5 || insideSegment) {
    throw new Error(`reload did not resume outside the skip segments (t=${t})`);
  }
  await expectNoCountdown();
  log(`resumed mid-episode at t=${t.toFixed(1)} without a countdown`);
});

test('no phantom countdown before a delayed intro after autoplay', async () => {
  const from = byNumber(514);
  const to = byNumber(515);
  await setSettings(page, extId, DEFAULTS);
  await open(from);
  await playFrom(page, Math.max(0, (await videoTime(page)).dur - 6));
  await waitFor(async () => page.url().includes(to.id), {
    timeout: 120000,
    interval: 500,
    label: `autoplay to E${to.number}`,
  });
  await waitForPlayer(page, 90000);
  await playFrom(page, null);
  const { t } = await videoTime(page);
  if (t >= to.segments.intro.start - 5) throw new Error(`autoplay did not land before the intro (t=${t})`);
  await expectNoCountdown();
  const landed = await expectSkip(to, 'intro');
  log(`autoplay starts without a countdown; later intro skips to t=${landed.toFixed(1)}`);
});

test('still works after Crunchyroll\'s own Next Episode button', async () => {
  const from = byNumber(504);
  const to = byNumber(505);
  await setSettings(page, extId, DEFAULTS);
  await open(from);

  await page.evaluate(() => {
    document.querySelector('[data-testid="next-episode-button"]')?.click();
  });
  await waitFor(async () => page.url().includes(to.id), {
    timeout: 30000,
    interval: 500,
    label: `navigation to E${to.number}`,
  });
  await waitForPlayer(page);
  await page.mouse.move(4, 4);

  const landed = await expectSkip(to, 'intro');
  log(`E${from.number} -> E${to.number} via Next Episode, intro -> t=${landed.toFixed(1)}`);
});

test('still works when Crunchyroll autoplays the next episode itself', async () => {
  const from = byNumber(503);
  const to = byNumber(504);
  await setSettings(page, extId, DEFAULTS);
  await open(from);

  const duration = (await videoTime(page)).dur;
  await playFrom(page, Math.max(0, duration - 6));

  await waitFor(async () => page.url().includes(to.id), {
    timeout: 120000,
    interval: 750,
    label: `autoplay from E${from.number} to E${to.number}`,
  });
  await waitForPlayer(page, 90000);
  await page.mouse.move(4, 4);

  const landed = await expectSkip(to, 'intro');
  log(`E${from.number} autoplayed into E${to.number}, intro -> t=${landed.toFixed(1)}`);
});

test('two episodes in a row each get their intro skipped', async () => {
  await setSettings(page, extId, DEFAULTS);
  for (const number of [506, 507]) {
    const episode = byNumber(number);
    if (!has(episode, 'intro')) continue;
    await open(episode);
    const landed = await expectSkip(episode, 'intro');
    log(`E${number} intro -> t=${landed.toFixed(1)}`);
  }
});

const results = [];
try {
  await assertExtensionLoaded(context, extId);
  const auth = await ensureLoggedIn(page, process.env.CR_EMAIL, process.env.CR_PASS);
  console.log(`[e2e] auth: ${auth}, extension ${extId}`);
  await pickProfile(page, 'test');

  let first = true;
  for (const testCase of CASES) {
    if (FILTER && !testCase.name.includes(FILTER)) continue;
    if (!first) {
      try {
        await page.waitForTimeout(6000);
      } catch {
        console.log('\n  browser closed; stopping early');
        break;
      }
    }
    first = false;
    const started = Date.now();
    process.stdout.write(`\n▶ ${testCase.name}\n`);
    try {
      await testCase.fn();
      results.push({ name: testCase.name, ok: true, ms: Date.now() - started });
      console.log(`  ✓ passed (${((Date.now() - started) / 1000).toFixed(1)}s)`);
    } catch (error) {
      results.push({ name: testCase.name, ok: false, error: String(error).slice(0, 300) });
      console.log(`  ✗ FAILED: ${String(error).split('\n')[0]}`);
      await page
        .screenshot({ path: path.join(HERE, `fail-${results.length}.png`) })
        .catch(() => {});
    }
  }
} finally {
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n${'='.repeat(64)}`);
  for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.name}${r.ok ? '' : `\n    ${r.error}`}`);
  console.log(`${passed}/${results.length} passed`);
  await context.close();
  process.exitCode = passed === results.length ? 0 : 1;
}
