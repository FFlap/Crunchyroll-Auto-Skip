import { browser } from 'wxt/browser';
import { SERIES_MESSAGE } from '../domain/types';
import type { SeriesRef } from '../domain/types';
import { CRUNCHYROLL_TABS, injectInto, isCrunchyroll } from './inject';

const SILENT = Symbol('silent');
type Answer = SeriesRef | null | typeof SILENT;

function clean(reply: unknown): SeriesRef | null {
  const series = reply as SeriesRef | null | undefined;
  return series?.id && series.title ? { id: series.id, title: series.title } : null;
}

async function ask(tabId: number): Promise<Answer> {
  try {
    return clean(await browser.tabs.sendMessage(tabId, { type: SERIES_MESSAGE }, { frameId: 0 }));
  } catch {
    return SILENT;
  }
}

async function askOrRevive(tab: { id?: number; url?: string }): Promise<SeriesRef | null> {
  if (tab.id === undefined) return null;
  const answer = await ask(tab.id);
  if (answer !== SILENT) return answer;
  if (!isCrunchyroll(tab.url)) return null;
  if (!(await injectInto(tab.id))) return null;
  const retry = await ask(tab.id);
  return retry === SILENT ? null : retry;
}

export async function seriesInFrontTab({ revive = true } = {}): Promise<SeriesRef | null> {
  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (!tab) return null;
    if (!revive) {
      const answer = tab.id === undefined ? SILENT : await ask(tab.id);
      return answer === SILENT ? null : answer;
    }
    return await askOrRevive(tab);
  } catch {
    return null;
  }
}

export async function seriesInOpenTabs(): Promise<SeriesRef[]> {
  try {
    const tabs = await browser.tabs.query({ url: CRUNCHYROLL_TABS });
    const replies = await Promise.all(tabs.map((tab) => askOrRevive(tab)));
    const byId = new Map<string, SeriesRef>();
    for (const series of replies) {
      if (series) byId.set(series.id, series);
    }
    return [...byId.values()];
  } catch {
    return [];
  }
}
