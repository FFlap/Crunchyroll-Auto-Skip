import { browser } from 'wxt/browser';

export const CRUNCHYROLL_TABS = 'https://*.crunchyroll.com/*';
export const CONTENT_SCRIPT = '/content-scripts/player.js';

const SETTLE_MS = 150;

export function isCrunchyroll(url: string | undefined): boolean {
  return typeof url === 'string' && /^https:\/\/[^/]*\.?crunchyroll\.com\//.test(url);
}

export async function injectInto(tabId: number): Promise<boolean> {
  try {
    await browser.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: [CONTENT_SCRIPT],
    });
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    return true;
  } catch {
    return false;
  }
}
