import { SkipController } from '../src/dom/controller';
import { isShowPage, parseSeries } from '../src/domain/series';
import { loadSettings, normaliseSettings } from '../src/domain/settings';
import { SERIES_MESSAGE, SETTINGS_KEY } from '../src/domain/types';
import type { SeriesRef } from '../src/domain/types';

const SEARCHING_MS = 300;
const SETTLED_MS = 1200;

const TAKEOVER = 'crunchyroll-auto-skip:takeover';

export default defineContentScript({
  matches: ['https://*.crunchyroll.com/*'],
  allFrames: true,
  runAt: 'document_start',

  async main() {
    const me = `${Date.now()}:${Math.random()}`;
    const lifetime = new AbortController();
    let watchTimer: ReturnType<typeof setTimeout> | undefined;
    let retired = false;
    let controller: SkipController | null = null;
    let onStorage: ((changes: Record<string, { newValue?: unknown }>, area: string) => void) | null =
      null;
    let onMessage: ((message: unknown) => Promise<SeriesRef | null> | undefined) | null = null;

    const retire = () => {
      retired = true;
      lifetime.abort();
      clearTimeout(watchTimer);
      controller?.stop();
      controller = null;
      try {
        if (onStorage) browser.storage.onChanged.removeListener(onStorage);
        if (onMessage) browser.runtime.onMessage.removeListener(onMessage);
      } catch {}
    };

    window.addEventListener(TAKEOVER, (event) => {
      if ((event as CustomEvent<string>).detail !== me) retire();
    }, { signal: lifetime.signal });
    window.dispatchEvent(new CustomEvent(TAKEOVER, { detail: me }));

    const settings = await loadSettings(browser.storage.local);
    if (retired) return;

    let series = readSeries();
    const live = new SkipController({ doc: document, settings, series });
    controller = live;

    onStorage = (changes, area) => {
      if (area !== 'local' || !changes[SETTINGS_KEY]) return;
      live.updateSettings(normaliseSettings(changes[SETTINGS_KEY].newValue));
    };
    onMessage = (message) => {
      if ((message as { type?: string } | null)?.type !== SERIES_MESSAGE) return undefined;
      return Promise.resolve(series);
    };

    browser.storage.onChanged.addListener(onStorage);
    if (window.top === window) browser.runtime.onMessage.addListener(onMessage);

    let href = location.href;
    const watch = () => {
      if (retired) return;
      const navigated = location.href !== href;
      href = location.href;

      let hunting = false;
      if (navigated || !series) {
        const next = readSeries();
        if (next?.id !== series?.id || next?.title !== series?.title) {
          series = next;
          live.setSeries(next);
        }
        hunting = !series && isShowPage(location.pathname);
      }

      watchTimer = setTimeout(watch, navigated || hunting ? SEARCHING_MS : SETTLED_MS);
    };
    if (metaSource()) watchTimer = setTimeout(watch, SEARCHING_MS);

    await waitForPlayerFrame(lifetime.signal);
    if (retired) return;
    // Page metadata often lands while the player loads; pick up this show's rules before the
    // first (possibly instant) skip.
    const latest = readSeries();
    if (latest && (latest.id !== series?.id || latest.title !== series?.title)) {
      series = latest;
      live.setSeries(latest);
    }
    live.start();
  },
});

function metaSource(): { doc: Document; href: string } | null {
  const top = window.top;
  if (top && top !== window) {
    try {
      return { doc: top.document, href: top.location.href };
    } catch {
      return null;
    }
  }
  return { doc: document, href: location.href };
}

function readSeries(): SeriesRef | null {
  const source = metaSource();
  if (!source) return null;
  try {
    return parseSeries(source.doc, new URL(source.href));
  } catch {
    return null;
  }
}

function waitForPlayerFrame(signal: AbortSignal): Promise<void> {
  if (signal.aborted || document.querySelector('video')) return Promise.resolve();

  return new Promise((resolve) => {
    const done = () => {
      observer.disconnect();
      signal.removeEventListener('abort', done);
      resolve();
    };

    const check = () => {
      if (document.querySelector('video')) done();
    };

    const observer = new MutationObserver(check);
    observer.observe(document, { childList: true, subtree: true });
    signal.addEventListener('abort', done, { once: true });
    check();
  });
}
