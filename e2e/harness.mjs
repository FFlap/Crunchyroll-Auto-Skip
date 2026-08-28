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
    } catch {
      /* nothing to clear */
    }
  }
}

export async function launch({ headless = false } = {}) {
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

  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`);
  let id;
  try {
    const session = await browser.newBrowserCDPSession();
    ({ id } = await session.send('Extensions.loadUnpacked', { path: EXTENSION_DIR }));
  } finally {
    await browser.close();
  }

  return { context, extensionId: id };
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

export async function pickProfile(page, name) {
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

export async function openEpisode(page, url, { attempts = 6 } = {}) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      await waitForPlayer(page, 25000);
      return;
    } catch {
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

export async function playFrom(page, seconds, { timeout = 30000 } = {}) {
  const kick = (target) =>
    page.evaluate(async (t) => {
      const video = document.querySelector('video');
      if (!video) return;
      video.muted = true;
      if (t !== null) video.currentTime = t;
      await video.play().catch(() => {});
    }, target);

  await kick(seconds);

  const sample = () => page.evaluate(() => document.querySelector('video')?.currentTime ?? -1);
  let last = await sample();
  const deadline = Date.now() + timeout;
  let usedTimeline = false;

  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 500));
    const now = await sample();
    if (now > last + 0.05) return;
    last = now;

    if (!usedTimeline) {
      usedTimeline = true;
      if (await seekViaTimeline(page, seconds)) continue;
    }
    await kick(null);
  }
  throw new Error(`Video never resumed playing after seeking to ${seconds}s`);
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
