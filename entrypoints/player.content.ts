import { SkipController } from '../src/dom/controller';
import { loadSettings, normaliseSettings } from '../src/domain/settings';
import { SETTINGS_KEY } from '../src/domain/types';

export default defineContentScript({
  matches: ['https://*.crunchyroll.com/*'],
  allFrames: true,
  runAt: 'document_start',

  async main() {
    const settings = await loadSettings(browser.storage.local);
    const controller = new SkipController({
      doc: document,
      settings,
    });

    browser.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes[SETTINGS_KEY]) return;
      controller.updateSettings(normaliseSettings(changes[SETTINGS_KEY].newValue));
    });

    await waitForPlayerFrame();
    controller.start();
  },
});

function waitForPlayerFrame(): Promise<void> {
  if (document.querySelector('video')) return Promise.resolve();

  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      observer.disconnect();
      resolve();
    };

    const check = () => {
      if (document.querySelector('video')) done();
    };

    const observer = new MutationObserver(check);
    const startObserving = () => {
      if (document.documentElement) {
        observer.observe(document.documentElement, { childList: true, subtree: true });
      }
    };
    startObserving();
    document.addEventListener('DOMContentLoaded', startObserving, { once: true });

    const poll = setInterval(check, 500);
    check();
  });
}
