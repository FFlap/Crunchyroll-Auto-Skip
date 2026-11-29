import {
  DEFAULT_SETTINGS,
  DELAY_MAX,
  DELAY_MIN,
  DELAY_STEP,
  MAX_SHOWS,
  MAX_TITLE_LENGTH,
  SETTINGS_KEY,
} from './types';
import type { ActiveRules, SeriesRef, Settings, ShowRules, SkipRules } from './types';

const SERIES_ID = /^[A-Z0-9]{4,24}$/i;

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

export function clampDelay(value: unknown): number {
  let raw: number;
  if (typeof value === 'number') {
    raw = value;
  } else if (typeof value === 'string' && value.trim() !== '') {
    raw = Number(value);
  } else {
    return DEFAULT_SETTINGS.delaySeconds;
  }
  if (!Number.isFinite(raw)) return DEFAULT_SETTINGS.delaySeconds;
  const stepped = Math.round(raw / DELAY_STEP) * DELAY_STEP;
  const clamped = Math.min(DELAY_MAX, Math.max(DELAY_MIN, stepped));
  return Math.round(clamped * 10) / 10;
}

function isSeriesId(value: unknown): value is string {
  return typeof value === 'string' && SERIES_ID.test(value);
}

export function normaliseTitle(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (!trimmed) return fallback;
  return trimmed.slice(0, MAX_TITLE_LENGTH);
}

function normaliseRules(raw: unknown, base: SkipRules): SkipRules {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof SkipRules, unknown>>;
  return {
    skipRecap: bool(value.skipRecap, base.skipRecap),
    skipIntro: bool(value.skipIntro, base.skipIntro),
    skipOutro: bool(value.skipOutro, base.skipOutro),
    skipPreview: bool(value.skipPreview, base.skipPreview),
    skipPromo: bool(value.skipPromo, base.skipPromo),
    promoInstant: bool(value.promoInstant, base.promoInstant),
    delaySeconds: value.delaySeconds === undefined ? base.delaySeconds : clampDelay(value.delaySeconds),
  };
}

function trimShows(shows: Record<string, ShowRules>): Record<string, ShowRules> {
  const entries = Object.entries(shows);
  if (entries.length <= MAX_SHOWS) return shows;
  entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
  return Object.fromEntries(entries.slice(0, MAX_SHOWS));
}

function normaliseShows(raw: unknown, defaults: SkipRules): Record<string, ShowRules> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, ShowRules> = {};
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isSeriesId(id)) continue;
    if (!value || typeof value !== 'object') continue;
    const record = value as Record<string, unknown>;
    const title = normaliseTitle(record.title, '');
    if (!title) continue;
    const updatedAt =
      typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt)
        ? record.updatedAt
        : 0;
    out[id] = { ...normaliseRules(record, defaults), title, updatedAt };
  }
  return trimShows(out);
}

export function freshSettings(): Settings {
  return { ...DEFAULT_SETTINGS, shows: {} };
}

export function normaliseSettings(raw: unknown): Settings {
  if (!raw || typeof raw !== 'object') return freshSettings();
  const value = raw as Partial<Record<keyof Settings, unknown>>;
  const defaults = normaliseRules(value, DEFAULT_SETTINGS);
  return {
    enabled: bool(value.enabled, DEFAULT_SETTINGS.enabled),
    ...defaults,
    shows: normaliseShows(value.shows, DEFAULT_SETTINGS),
  };
}

export function resolveRules(
  settings: Settings,
  seriesId?: string | null,
): { rules: SkipRules; custom: boolean } {
  const show = seriesId ? settings.shows[seriesId] : undefined;
  if (show) {
    const { title: _title, updatedAt: _updatedAt, ...rules } = show;
    return { rules, custom: true };
  }
  const { enabled: _enabled, shows: _shows, ...rules } = settings;
  return { rules, custom: false };
}

export function activeRules(settings: Settings, seriesId?: string | null): ActiveRules {
  return { enabled: settings.enabled, ...resolveRules(settings, seriesId).rules };
}

export function setShowRules(
  settings: Settings,
  series: SeriesRef,
  patch: Partial<SkipRules>,
  now = Date.now(),
): Settings {
  if (!isSeriesId(series.id)) return settings;
  const title = normaliseTitle(series.title, settings.shows[series.id]?.title ?? '');
  if (!title) return settings;
  const { rules } = resolveRules(settings, series.id);
  const next: ShowRules = {
    ...normaliseRules({ ...rules, ...patch }, rules),
    title,
    updatedAt: now,
  };
  return { ...settings, shows: trimShows({ ...settings.shows, [series.id]: next }) };
}

export function setRules(
  settings: Settings,
  series: SeriesRef | null,
  patch: Partial<SkipRules>,
  now = Date.now(),
): Settings {
  if (!series) return { ...settings, ...patch };
  return setShowRules(settings, series, patch, now);
}

export function clearShowRules(settings: Settings, seriesId: string): Settings {
  if (!settings.shows[seriesId]) return settings;
  const shows = { ...settings.shows };
  delete shows[seriesId];
  return { ...settings, shows };
}

export function listShows(settings: Settings): Array<SeriesRef & ShowRules> {
  return Object.entries(settings.shows)
    .map(([id, show]) => ({ id, ...show }))
    .sort((a, b) => b.updatedAt - a.updatedAt || a.title.localeCompare(b.title));
}

type AreaLike = {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
};

export async function loadSettings(area: AreaLike): Promise<Settings> {
  try {
    const stored = await area.get(SETTINGS_KEY);
    return normaliseSettings(stored?.[SETTINGS_KEY]);
  } catch {
    return freshSettings();
  }
}

export async function saveSettings(area: AreaLike, settings: Settings): Promise<void> {
  await area.set({ [SETTINGS_KEY]: normaliseSettings(settings) });
}
