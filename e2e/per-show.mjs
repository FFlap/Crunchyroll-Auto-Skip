import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  askSeries,
  assertExtensionLoaded,
  DEFAULT_SETTINGS,
  ensureLoggedIn,
  launch,
  openEpisode,
  overlayState,
  pickProfile,
  playFrom,
  runCases,
  setSettings,
  videoTime,
  waitFor,
} from './harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHOWS = JSON.parse(readFileSync(path.join(HERE, 'shows.json'), 'utf8'));
const FILTER = process.argv[2] ?? '';

const show = (title) => SHOWS.find((s) => s.seriesTitle.startsWith(title));
const ONE_PIECE = show('One Piece');
const SOLO = show('Solo Leveling');

const DEFAULTS = DEFAULT_SETTINGS;

const rulesFor = (series, rules, updatedAt = 1) => ({
  [series.seriesId]: {
    skipRecap: DEFAULTS.skipRecap,
    skipIntro: DEFAULTS.skipIntro,
    skipOutro: DEFAULTS.skipOutro,
    delaySeconds: DEFAULTS.delaySeconds,
    ...rules,
    title: series.seriesTitle,
    updatedAt,
  },
});

const log = (...a) => console.log('   ', ...a);

const { context, extensionId: extId } = await launch();
const page = context.pages()[0] ?? (await context.newPage());

async function open(series, index = 0) {
  const episode = series.episodes[index];
  await openEpisode(
    page,
    `https://www.crunchyroll.com/watch/${episode.id}/${episode.slug}`,
  );
  await page.mouse.move(4, 4);
  return episode;
}

function justBeforeIntro(episode) {
  return Math.max(0, episode.segments.intro.start - 12);
}

async function expectSkip(episode, { timeout = 60000 } = {}) {
  const intro = episode.segments.intro;
  await playFrom(page, justBeforeIntro(episode));

  let reached = null;
  await waitFor(
    async () => {
      const { t } = await videoTime(page);
      if (reached === null && t >= intro.start) reached = Date.now();
      return t >= intro.end - 1;
    },
    { timeout, interval: 200, label: `intro skip on E${episode.number}` },
  );
  return {
    landed: (await videoTime(page)).t,
    waited: reached === null ? 0 : (Date.now() - reached) / 1000,
  };
}

async function expectNoSkip(episode) {
  const intro = episode.segments.intro;
  await playFrom(page, justBeforeIntro(episode));
  await waitFor(async () => (await videoTime(page)).t >= intro.start + 10, {
    timeout: 60000,
    interval: 500,
    label: `playback to reach the intro of E${episode.number}`,
  });
  await page.waitForTimeout(2000);
  const after = await videoTime(page);
  if (after.t >= intro.end - 1) {
    throw new Error(`the intro was skipped anyway (t=${after.t})`);
  }
  const overlay = await overlayState(page);
  if (overlay.present && overlay.hidden === false) {
    throw new Error(`a countdown appeared anyway: ${JSON.stringify(overlay)}`);
  }
  return after.t;
}

function detectedSeries(extensionPage) {
  return extensionPage.evaluate(async (message) => {
    const [tab] = await chrome.tabs.query({ url: 'https://www.crunchyroll.com/*' });
    if (!tab) return { error: 'no crunchyroll tab' };
    return chrome.tabs.sendMessage(tab.id, { type: message }, { frameId: 0 });
  }, SERIES_MESSAGE);
}

const CASES = [];
const test = (name, fn) => CASES.push({ name, fn });

test('a show with its own rules is left alone while the defaults still skip', async () => {
  await setSettings(page, extId, {
    ...DEFAULTS,
    shows: rulesFor(ONE_PIECE, { skipIntro: false }),
  });
  const episode = await open(ONE_PIECE);
  const stopped = await expectNoSkip(episode);
  log(`One Piece E${episode.number}: still inside the intro at t=${stopped.toFixed(1)}`);
});

test('every other show keeps following the defaults', async () => {
  await setSettings(page, extId, {
    ...DEFAULTS,
    shows: rulesFor(ONE_PIECE, { skipIntro: false }),
  });
  const episode = await open(SOLO);
  const { landed, waited } = await expectSkip(episode);
  log(
    `${SOLO.seriesTitle} E${episode.number}: intro -> t=${landed.toFixed(1)} ` +
      `after the default ${DEFAULTS.delaySeconds}s wait (${waited.toFixed(1)}s)`,
  );
});

test('a delay set for one show only is the delay that runs', async () => {
  await setSettings(page, extId, {
    ...DEFAULTS,
    delaySeconds: 8,
    shows: rulesFor(SOLO, { delaySeconds: 0 }),
  });
  const episode = await open(SOLO, 1);
  const { landed, waited } = await expectSkip(episode);
  if (waited > 4) {
    throw new Error(`the skip waited ${waited.toFixed(1)}s, so the 8s default ran, not the show's 0s`);
  }
  log(
    `${SOLO.seriesTitle} E${episode.number}: skipped ${waited.toFixed(1)}s into the intro ` +
      `while the default wait is 8s -> t=${landed.toFixed(1)}`,
  );
});

test('the popup is told which show the tab is playing', async () => {
  const extensionPage = await context.newPage();
  try {
    await extensionPage.goto(`chrome-extension://${extId}/popup.html`, {
      waitUntil: 'domcontentloaded',
    });
    const series = await waitFor(
      async () => {
        const { reply } = await askSeries(extensionPage);
        return reply?.id ? reply : null;
      },
      { timeout: 15000, interval: 500, label: 'the series behind the current tab' },
    );
    if (series.id !== SOLO.seriesId || series.title !== SOLO.seriesTitle) {
      throw new Error(`wrong show: ${JSON.stringify(series)}`);
    }
    log(`detected ${series.title} (${series.id})`);
  } finally {
    await extensionPage.close();
  }
});

test('a show can switch a skip back on that the defaults turned off', async () => {
  await setSettings(page, extId, {
    ...DEFAULTS,
    skipIntro: false,
    shows: rulesFor(ONE_PIECE, { skipIntro: true }),
  });
  const episode = await open(ONE_PIECE, 1);
  const { landed } = await expectSkip(episode);
  log(`One Piece E${episode.number}: intro -> t=${landed.toFixed(1)} with skipIntro off everywhere else`);
});

test('the settings page lists the show playing in another tab', async () => {
  const settingsPage = await context.newPage();
  try {
    await settingsPage.goto(`chrome-extension://${extId}/options.html`, {
      waitUntil: 'domcontentloaded',
    });
    const labels = await waitFor(
      async () => {
        await settingsPage.locator('input[role="combobox"]').click().catch(() => {});
        const options = await settingsPage.locator('.combo-option').allTextContents();
        return options.some((text) => text.includes(ONE_PIECE.seriesTitle)) ? options : null;
      },
      { timeout: 20000, interval: 1000, label: 'the watched show to reach the settings page' },
    );
    log(`dropdown offers: ${labels.map((text) => text.trim()).join(' | ')}`);
  } finally {
    await settingsPage.close();
  }
});

try {
  await assertExtensionLoaded(context, extId);
  const auth = await ensureLoggedIn(page, process.env.CR_EMAIL, process.env.CR_PASS);
  console.log(`[per-show] auth: ${auth}, extension ${extId}`);
  await pickProfile(page, 'test');

  await runCases(CASES, {
    label: 'per-show',
    page,
    filter: FILTER,
    pause: 6000,
    shots: 'fail-per-show',
  });
} finally {
  await context.close();
}
