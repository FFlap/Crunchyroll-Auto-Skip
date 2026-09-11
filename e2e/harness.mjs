import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const EXTENSION_DIR = path.join(ROOT, '.output', 'chrome-mv3');
const PROFILE_DIR = path.join(ROOT, '.e2e-profile');
const CDP_PORT = 9333;

const PLAYWRIGHT_DISABLED_FEATURES = [
  'AvoidUnnecessaryBeforeUnloadCheckSync',
  'BoundaryEventDispatchTracksNodeRemoval',
  'DestroyProfileOnBrowserClose',
  'DialMediaRouteProvider',
  'GlobalMediaControls',
  'HttpsUpgrades',
  'LensOverlay',
  'MediaRouter',
  'PaintHolding',
  'ThirdPartyStoragePartitioning',
  'BlockOriginHeaderModificationOnRedirect',
  'Translate',
  'AutoDeElevate',
  'OptimizationHints',
];

const DISABLED_FEATURES = [
  ...PLAYWRIGHT_DISABLED_FEATURES,
  'IsolateOrigins',
  'site-per-process',
];

async function waitForProfile({ timeoutMs = 30000 } = {}) {
  const { execSync } = await import('node:child_process');
  const held = () => {
    try {
      execSync(`pgrep -f "user-data-dir=${PROFILE_DIR}"`, { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  };
  const deadline = Date.now() + timeoutMs;
  while (held() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 500));
  if (held()) throw new Error(`Another Chrome still owns ${PROFILE_DIR}. Close it and retry.`);
  for (const lock of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
    try {
      rmSync(path.join(PROFILE_DIR, lock), { force: true });
    } catch {}
  }
}

async function loadUnpacked() {
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`);
  try {
    const session = await browser.newBrowserCDPSession();
    const { id } = await session.send('Extensions.loadUnpacked', { path: EXTENSION_DIR });
    return id;
  } finally {
    await browser.close();
  }
}

export async function launch({ headless = false, install = true } = {}) {
  await waitForProfile();
  const cdmSource = path.join(
    process.env.HOME ?? '',
    'Library/Application Support/Google/Chrome/WidevineCdm',
  );
  const cdmTarget = path.join(PROFILE_DIR, 'WidevineCdm');
  if (existsSync(cdmSource) && !existsSync(cdmTarget)) {
    mkdirSync(PROFILE_DIR, { recursive: true });
    cpSync(cdmSource, cdmTarget, { recursive: true });
  }

  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    channel: 'chrome',
    headless,
    viewport: null,
    ignoreDefaultArgs: [
      '--enable-automation',
      '--disable-component-update',
      '--disable-extensions',
      '--disable-features',
    ],
    args: [
      '--autoplay-policy=no-user-gesture-required',
      `--disable-features=${DISABLED_FEATURES.join(',')}`,
      '--enable-unsafe-extension-debugging',
      `--remote-debugging-port=${CDP_PORT}`,
      '--mute-audio',
      '--window-size=1400,900',
      '--disable-blink-features=AutomationControlled',
    ],
  });

  if (!existsSync(path.join(EXTENSION_DIR, 'manifest.json'))) {
    await context.close();
    throw new Error(`No build at ${EXTENSION_DIR}. Run \`npm run build\` first.`);
  }

  return {
    context,
    extensionId: install ? await loadUnpacked() : null,
    install: loadUnpacked,
  };
}

export async function assertExtensionLoaded(context, id) {
  const probe = await context.newPage();
  try {
    const response = await probe.goto(`chrome-extension://${id}/popup.html`, {
      waitUntil: 'domcontentloaded',
    });
    const ok = await probe
      .evaluate(() => typeof chrome !== 'undefined' && !!chrome.storage?.local)
      .catch(() => false);
    if (!response || !ok) throw new Error('popup did not load');
    return id;
  } catch (error) {
    throw new Error(`Extension ${id} is not usable: ${error.message}`);
  } finally {
    await probe.close();
  }
}

async function isSignedIn(page) {
  const cookies = await page.context().cookies('https://www.crunchyroll.com');
  return cookies.some((c) => c.name === 'etp_rt' && c.value.length > 10);
}

export async function ensureLoggedIn(page, email, password) {
  await page.goto('https://www.crunchyroll.com/', { waitUntil: 'domcontentloaded' });
  await dismissConsent(page);
  if (await isSignedIn(page)) return 'already';

  await page.goto('https://sso.crunchyroll.com/login', { waitUntil: 'domcontentloaded' });
  await dismissConsent(page);
  await page.fill('input[name="email"]', email);
  await page.fill('input[name="password"]', password);
  await page.click('button:has-text("Log In")');

  await waitFor(
    async () => {
      if (!page.url().includes('crunchyroll.com')) return false;
      return isSignedIn(page).catch(() => false);
    },
    { timeout: 90000, interval: 1500, label: 'Crunchyroll session' },
  );
  return 'logged-in';
}

async function dismissConsent(page) {
  for (const label of ['Allow All', 'Accept All', 'CONTINUE', 'Continue']) {
    const button = page.locator(`button:has-text("${label}")`).first();
    if (await button.isVisible().catch(() => false)) {
      await button.click().catch(() => {});
      await page.waitForTimeout(600);
    }
  }
}

async function dismissProfilePicker(page, name = 'test') {
  const tile = page.locator('[data-t="profile-button"]').filter({ hasText: name }).first();
  if (!(await tile.isVisible().catch(() => false))) return false;
  await tile.click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(3000);
  return true;
}

export async function pickProfile(page, name) {
  if (await dismissProfilePicker(page, name)) return true;
  const tile = page.locator(`text="${name}"`).last();
  if (await tile.isVisible().catch(() => false)) {
    await tile.click().catch(() => {});
    await page.waitForTimeout(2500);
    return true;
  }
  return false;
}

export async function skipEvents(page, episodeId) {
  const response = await page.context().request.get(
    `https://static.crunchyroll.com/skip-events/production/${episodeId}.json`,
  );
  if (!response.ok()) return { error: response.status() };
  return response.json();
}

export async function setSettings(page, extId, settings) {
  const optionsPage = page.context().pages().find((p) => p.url().startsWith(`chrome-extension://${extId}`));
  const target = optionsPage ?? page;
  if (!optionsPage) {
    await target.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: 'domcontentloaded' });
  }
  await target.evaluate(
    ([value]) => chrome.storage.local.set({ settings: value }),
    [settings],
  );
}

export async function waitForPlayer(page, timeout = 60000) {
  await page.waitForFunction(
    () => {
      const video = document.querySelector('video');
      return !!video && video.readyState >= 2 && Number.isFinite(video.duration);
    },
    undefined,
    { timeout },
  );
}

function playerError(page) {
  return page.evaluate(() => {
    const retry = document.querySelector('[data-testid="error-overlay-retry-button"]');
    if (!retry) return null;
    const text = document.querySelector('#player-container')?.innerText ?? '';
    return { code: (text.match(/KAT-\d+/) ?? ['unknown'])[0] };
  });
}

export async function openEpisode(page, url, { attempts = 6, profile = 'test' } = {}) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1500);
  await dismissProfilePicker(page, profile);

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await waitForPlayer(page, 25000);
      return;
    } catch {
      if (await dismissProfilePicker(page, profile)) continue;
      const error = await playerError(page).catch(() => null);
      if (attempt === attempts) {
        throw new Error(`Player never started (${error?.code ?? 'no error overlay'}) at ${url}`);
      }
      await page.waitForTimeout(Math.min(45000, 5000 * attempt * attempt));
      if (error) {
        await page
          .click('[data-testid="error-overlay-retry-button"]', { timeout: 5000 })
          .catch(() => {});
      } else {
        await page.reload({ waitUntil: 'domcontentloaded' });
      }
    }
  }
}

async function seekViaTimeline(page, seconds) {
  await page.mouse.move(700, 400);
  await page.waitForTimeout(400);

  const geometry = await page.evaluate(() => {
    const el = document.querySelector('[data-testid="timeline-controls-container"]');
    const video = document.querySelector('video');
    if (!el || !video || !Number.isFinite(video.duration)) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height, duration: video.duration };
  });
  if (!geometry) return false;

  const ratio = Math.min(0.999, Math.max(0, seconds / geometry.duration));
  await page.mouse.move(geometry.x + geometry.w * ratio, geometry.y + geometry.h / 2);
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForTimeout(800);
  await page.mouse.move(4, 4);
  return true;
}

const currentTime = (page) =>
  page.evaluate(() => document.querySelector('video')?.currentTime ?? -1);

const resume = (page) =>
  page.evaluate(() => {
    const video = document.querySelector('video');
    if (!video) return;
    video.muted = true;
    void video.play().catch(() => {});
  });

export async function playFrom(page, seconds, { timeout = 40000, tolerance = 8 } = {}) {
  const deadline = Date.now() + timeout;
  let attempt = 0;

  while (Date.now() < deadline) {
    const before = await currentTime(page);
    if (seconds !== null && Math.abs(before - seconds) > tolerance) {
      const seeked = attempt === 0 && (await seekViaTimeline(page, seconds));
      if (!seeked) {
        await page.evaluate((target) => {
          const video = document.querySelector('video');
          if (video) video.currentTime = target;
        }, seconds);
        await page.waitForTimeout(800);
      }
    }
    await resume(page);

    const from = await currentTime(page);
    await page.waitForTimeout(900);
    const to = await currentTime(page);
    if (to > from + 0.05 && (seconds === null || to >= seconds - tolerance)) return;
    attempt += 1;
  }
  throw new Error(`Video never resumed playing near ${seconds}s`);
}

export function overlayState(page) {
  return page.evaluate(() => {
    const host = document.getElementById('crunchyroll-auto-skip-overlay');
    const shell = host?.shadowRoot?.querySelector('.shell');
    if (!shell) return { present: false };
    const style = getComputedStyle(shell);
    const rect = shell.getBoundingClientRect();
    return {
      present: true,
      hidden: shell.hidden,
      phase: shell.dataset.phase ?? null,
      progress: Number(shell.style.getPropertyValue('--progress') || 0),
      label: shell.querySelector('.label')?.textContent ?? '',
      readout: shell.querySelector('.readout')?.textContent ?? '',
      opacity: style.opacity,
      rect: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
    };
  });
}

export function nativeSkipButton(page) {
  return page.evaluate(() => {
    const button = [...document.querySelectorAll('button')].find((b) =>
      /^skip /i.test((b.getAttribute('aria-label') ?? '').trim()),
    );
    if (!button) return { present: false };
    const style = getComputedStyle(button);
    const rect = button.getBoundingClientRect();
    return {
      present: true,
      label: button.getAttribute('aria-label'),
      opacity: Number(style.opacity),
      pointerEvents: style.pointerEvents,
      rect: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
    };
  });
}

export function videoTime(page) {
  return page.evaluate(() => {
    const video = document.querySelector('video');
    return { t: video?.currentTime ?? -1, paused: video?.paused ?? true, dur: video?.duration ?? 0 };
  });
}

export async function waitFor(fn, { timeout = 20000, interval = 100, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await new Promise((r) => setTimeout(r, interval));
  }
  throw new Error(`Timed out waiting for ${label}. Last value: ${JSON.stringify(last)}`);
}

export const SERIES_MESSAGE = 'crunchyroll-auto-skip:series';

export const DEFAULT_SETTINGS = {
  enabled: true,
  skipRecap: true,
  skipIntro: true,
  skipOutro: true,
  delaySeconds: 3,
  shows: {},
};

export const showRules = (title, rules = {}, updatedAt = 10) => ({
  skipRecap: true,
  skipIntro: true,
  skipOutro: true,
  delaySeconds: 3,
  ...rules,
  title,
  updatedAt,
});

export const readSettings = (page) =>
  page.evaluate(async () => (await chrome.storage.local.get('settings')).settings);

export const writeSettings = (page, settings) =>
  page.evaluate(async (value) => chrome.storage.local.set({ settings: value }), settings);

export function stubCrunchyrollTabs(page, series) {
  return page.addInitScript((shows) => {
    chrome.tabs.query = async () => shows.map((_, index) => ({ id: index + 1 }));
    chrome.tabs.sendMessage = async (tabId) => shows[tabId - 1] ?? null;
  }, series);
}

export function clickToggle(page, name, { timeout = 5000 } = {}) {
  return page
    .locator(`input[aria-label="${name}"]`)
    .locator('xpath=following-sibling::span[@class="rocker"]')
    .click({ timeout });
}

export function askSeries(extensionPage) {
  return extensionPage.evaluate(async (message) => {
    const [tab] = await chrome.tabs.query({ url: 'https://*.crunchyroll.com/*' });
    if (!tab) return { error: 'no crunchyroll tab' };
    try {
      return { reply: await chrome.tabs.sendMessage(tab.id, { type: message }, { frameId: 0 }) };
    } catch (error) {
      return { error: String(error).slice(0, 120) };
    }
  }, SERIES_MESSAGE);
}

export async function runCases(cases, { label, page, filter = '', pause = 0, shots } = {}) {
  const results = [];
  const shot = async () => {
    const target = typeof page === 'function' ? page() : page;
    if (!shots || !target || target.isClosed()) return;
    await target.screenshot({ path: `e2e/${shots}-${results.length}.png` }).catch(() => {});
  };

  console.log(`[${label}] ${cases.length} cases`);
  let first = true;
  for (const testCase of cases) {
    if (filter && !testCase.name.includes(filter)) continue;
    if (!first && pause) {
      const target = typeof page === 'function' ? page() : page;
      await target.waitForTimeout(pause);
    }
    first = false;

    const started = Date.now();
    process.stdout.write(`\n▶ ${testCase.name}\n`);
    try {
      await testCase.fn();
      results.push({ name: testCase.name, ok: true });
      console.log(`  ✓ passed (${((Date.now() - started) / 1000).toFixed(1)}s)`);
    } catch (error) {
      results.push({ name: testCase.name, ok: false, error: String(error).slice(0, 300) });
      console.log(`  ✗ FAILED: ${String(error).split('\n')[0]}`);
      await shot();
    }
  }

  console.log(`\n${'='.repeat(64)}`);
  for (const r of results) {
    console.log(`${r.ok ? '✓' : '✗'} ${r.name}${r.ok ? '' : `\n    ${r.error}`}`);
  }
  const passed = results.filter((r) => r.ok).length;
  console.log(`${passed}/${results.length} passed`);
  process.exitCode = passed === results.length ? 0 : 1;
  return results;
}
