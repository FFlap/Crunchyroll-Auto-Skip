import { CRUNCHYROLL_TABS, injectInto } from '../src/ui/inject';

export default defineBackground(() => {
  browser.runtime.onInstalled.addListener(() => {
    void adoptOpenTabs();
  });
});

async function adoptOpenTabs(): Promise<void> {
  const tabs = await browser.tabs.query({ url: CRUNCHYROLL_TABS }).catch(() => []);
  await Promise.all(tabs.map((tab) => (tab.id === undefined ? null : injectInto(tab.id))));
}
