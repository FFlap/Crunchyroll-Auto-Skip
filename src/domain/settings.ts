import { DEFAULT_SETTINGS, DELAY_MAX, DELAY_MIN, DELAY_STEP, SETTINGS_KEY } from './types';
import type { Settings } from './types';

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

export function clampDelay(value: unknown): number {
  // Avoid coercing missing values to the valid instant-skip value of zero.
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

export function normaliseSettings(raw: unknown): Settings {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_SETTINGS };
  const value = raw as Partial<Record<keyof Settings, unknown>>;
  return {
    enabled: bool(value.enabled, DEFAULT_SETTINGS.enabled),
    skipRecap: bool(value.skipRecap, DEFAULT_SETTINGS.skipRecap),
    skipIntro: bool(value.skipIntro, DEFAULT_SETTINGS.skipIntro),
    skipOutro: bool(value.skipOutro, DEFAULT_SETTINGS.skipOutro),
    delaySeconds: clampDelay(value.delaySeconds),
  };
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
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveSettings(area: AreaLike, settings: Settings): Promise<void> {
  await area.set({ [SETTINGS_KEY]: normaliseSettings(settings) });
}
