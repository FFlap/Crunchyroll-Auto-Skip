import { normaliseTitle } from './settings';
import type { SeriesRef } from './types';

const WATCH_PATH = /^\/watch\/([A-Z0-9]+)(?:\/|$)/i;
const SERIES_PATH = /^\/series\/([A-Z0-9]+)(?:\/|$)/i;

function clean(value: unknown): string {
  return normaliseTitle(value, '');
}

function parseWatchPath(pathname: string): string | null {
  return WATCH_PATH.exec(pathname)?.[1] ?? null;
}

function parseSeriesPath(pathname: string): string | null {
  return SERIES_PATH.exec(pathname)?.[1] ?? null;
}

function fromStructuredData(doc: Document, url: URL): SeriesRef | null {
  for (const script of doc.querySelectorAll<HTMLScriptElement>(
    'script[type="application/ld+json"]',
  )) {
    let data: unknown;
    try {
      data = JSON.parse(script.textContent ?? '');
    } catch {
      continue;
    }
    for (const entry of Array.isArray(data) ? data : [data]) {
      if (!entry || typeof entry !== 'object') continue;
      const record = entry as Record<string, unknown>;

      if (record['@type'] === 'TVSeries') {
        const id = idFromUrl(record['@id'] ?? record.url, url);
        const title = clean(record.name);
        if (id && title) return { id, title };
      }

      if (record['@type'] !== 'TVEpisode') continue;
      const series = (
        record.partOfSeries && typeof record.partOfSeries === 'object'
          ? record.partOfSeries
          : {}
      ) as Record<string, unknown>;
      const id = idFromUrl(series['@id'] ?? series.url, url);
      const title = clean(series.name);
      if (id && title) return { id, title };
    }
  }
  return null;
}

function idFromUrl(value: unknown, base: URL): string | null {
  if (typeof value !== 'string' || !value) return null;
  try {
    return parseSeriesPath(new URL(value, base.origin).pathname);
  } catch {
    return null;
  }
}

function fromSeriesLink(doc: Document, url: URL): SeriesRef | null {
  for (const link of doc.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    const href = link.getAttribute('href');
    if (!href) continue;
    const id = idFromUrl(href, url);
    if (!id) continue;
    const title = clean(link.textContent);
    if (title) return { id, title };
  }
  return null;
}

const TITLE_SUFFIX = /\s*[|\-–]\s*(watch on crunchyroll|crunchyroll).*$/i;
const TITLE_PREFIX = /^watch\s+/i;

function fromSeriesPage(doc: Document, url: URL): SeriesRef | null {
  const id = parseSeriesPath(url.pathname);
  if (!id) return null;
  const heading = clean(doc.querySelector('h1')?.textContent);
  const raw = heading || clean(doc.title).replace(TITLE_SUFFIX, '');
  const title = raw.replace(TITLE_PREFIX, '').trim();
  return title ? { id, title } : null;
}

export function isShowPage(pathname: string): boolean {
  return parseWatchPath(pathname) !== null || parseSeriesPath(pathname) !== null;
}

export function parseSeries(doc: Document, url: URL): SeriesRef | null {
  if (parseWatchPath(url.pathname)) {
    return fromStructuredData(doc, url) ?? fromSeriesLink(doc, url);
  }
  if (parseSeriesPath(url.pathname)) {
    const found = fromStructuredData(doc, url) ?? fromSeriesPage(doc, url);
    if (!found) return null;
    const title = found.title.replace(TITLE_PREFIX, '').trim();
    return title ? { ...found, title } : found;
  }
  return null;
}
