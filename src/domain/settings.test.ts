import { describe, expect, it, vi } from 'vitest';
import { clampDelay, loadSettings, normaliseSettings, saveSettings } from './settings';
import { DEFAULT_SETTINGS, SETTINGS_KEY } from './types';

describe('clampDelay', () => {
  it('snaps to the half-second step the slider uses', () => {
    expect(clampDelay(3.2)).toBe(3);
    expect(clampDelay(3.3)).toBe(3.5);
    expect(clampDelay(0.3)).toBe(0.5);
  });

  it('keeps the value inside the slider range', () => {
    expect(clampDelay(-4)).toBe(0);
    expect(clampDelay(999)).toBe(10);
  });

  it('falls back to the default for junk', () => {
    expect(clampDelay('abc')).toBe(DEFAULT_SETTINGS.delaySeconds);
    expect(clampDelay(NaN)).toBe(DEFAULT_SETTINGS.delaySeconds);
    expect(clampDelay(undefined)).toBe(DEFAULT_SETTINGS.delaySeconds);
  });

  it('does not leak float drift into the readout', () => {
    expect(clampDelay(0.30000000000000004)).toBe(0.5);
    expect(String(clampDelay(2.5))).toBe('2.5');
  });
});

describe('normaliseSettings', () => {
  it('turns every skip on by default', () => {
    const settings = normaliseSettings(undefined);
    expect(settings).toEqual({
      enabled: true,
      skipRecap: true,
      skipIntro: true,
      skipOutro: true,
      delaySeconds: 3,
    });
  });

  it('fills the gaps in a partially written object', () => {
    expect(normaliseSettings({ skipIntro: false })).toEqual({
      ...DEFAULT_SETTINGS,
      skipIntro: false,
    });
  });

  it('rejects values of the wrong type rather than trusting storage', () => {
    const settings = normaliseSettings({ enabled: 'yes', skipRecap: 1, delaySeconds: '4' });
    expect(settings.enabled).toBe(true);
    expect(settings.skipRecap).toBe(true);
    expect(settings.delaySeconds).toBe(4);
  });

  it('survives a non-object payload', () => {
    expect(normaliseSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(normaliseSettings('nonsense')).toEqual(DEFAULT_SETTINGS);
    expect(normaliseSettings(42)).toEqual(DEFAULT_SETTINGS);
  });
});

describe('storage round trip', () => {
  it('reads what it wrote', async () => {
    const store: Record<string, unknown> = {};
    const area = {
      get: vi.fn(async (key: string | string[]) => {
        const keys = Array.isArray(key) ? key : [key];
        return Object.fromEntries(keys.map((k) => [k, store[k]]));
      }),
      set: vi.fn(async (items: Record<string, unknown>) => {
        Object.assign(store, items);
      }),
    };

    await saveSettings(area, { ...DEFAULT_SETTINGS, skipOutro: false, delaySeconds: 1.5 });
    expect(store[SETTINGS_KEY]).toMatchObject({ skipOutro: false, delaySeconds: 1.5 });

    const loaded = await loadSettings(area);
    expect(loaded.skipOutro).toBe(false);
    expect(loaded.delaySeconds).toBe(1.5);
  });

  it('falls back to defaults when storage throws', async () => {
    const area = {
      get: vi.fn(async () => {
        throw new Error('extension context invalidated');
      }),
      set: vi.fn(async () => {}),
    };
    await expect(loadSettings(area)).resolves.toEqual(DEFAULT_SETTINGS);
  });
});

describe('clampDelay: nothing but a real number may mean "instant"', () => {
  it.each([null, '', '   ', [], false, {}, undefined, Number.NaN])(
    'falls back to the default for %p rather than to instant',
    (value) => {
      expect(clampDelay(value)).toBe(DEFAULT_SETTINGS.delaySeconds);
    },
  );

  it('still honours a real zero, which does mean instant', () => {
    expect(clampDelay(0)).toBe(0);
    expect(clampDelay('0')).toBe(0);
  });

  it('accepts numeric strings, as storage round-trips can produce them', () => {
    expect(clampDelay('4.5')).toBe(4.5);
  });
});
