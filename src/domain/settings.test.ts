import { describe, expect, it, vi } from 'vitest';
import {
  activeRules,
  clampDelay,
  clearShowRules,
  listShows,
  loadSettings,
  normaliseSettings,
  resolveRules,
  saveSettings,
  setShowRules,
} from './settings';
import { DEFAULT_SETTINGS, MAX_SHOWS, SETTINGS_KEY } from './types';
import type { Settings } from './types';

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

const EXTRAS = { skipPreview: true, skipPromo: true, promoInstant: true };

describe('normaliseSettings', () => {
  it('turns every skip on by default', () => {
    const settings = normaliseSettings(undefined);
    expect(settings).toEqual({
      enabled: true,
      skipRecap: true,
      skipIntro: true,
      skipOutro: true,
      ...EXTRAS,
      delaySeconds: 3,
      shows: {},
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

const ONE_PIECE = { id: 'GRMG8ZQZR', title: 'One Piece' };
const FRIEREN = { id: 'GZJH3DJEJ', title: 'Frieren: Beyond Journey’s End' };

function base(overrides: Partial<Settings> = {}): Settings {
  return { ...DEFAULT_SETTINGS, shows: {}, ...overrides };
}

describe('per-show rules', () => {
  it('falls back to the defaults for a show with no rules of its own', () => {
    const settings = base({ skipIntro: false, delaySeconds: 5 });
    expect(resolveRules(settings, ONE_PIECE.id)).toEqual({
      rules: { skipRecap: true, skipIntro: false, skipOutro: true, ...EXTRAS, delaySeconds: 5 },
      custom: false,
    });
  });

  it('forks the defaults on the first change so the other rules stay put', () => {
    const settings = setShowRules(base({ skipRecap: false, delaySeconds: 6 }), ONE_PIECE, {
      skipIntro: false,
    });
    expect(resolveRules(settings, ONE_PIECE.id)).toEqual({
      rules: { skipRecap: false, skipIntro: false, skipOutro: true, ...EXTRAS, delaySeconds: 6 },
      custom: true,
    });
  });

  it('leaves the defaults and every other show alone', () => {
    const settings = setShowRules(base(), ONE_PIECE, { skipIntro: false, delaySeconds: 0 });
    expect(settings.skipIntro).toBe(true);
    expect(settings.delaySeconds).toBe(3);
    expect(resolveRules(settings, FRIEREN.id).rules.skipIntro).toBe(true);
  });

  it('remembers the show title and when it was last touched', () => {
    const settings = setShowRules(base(), ONE_PIECE, { skipOutro: false }, 1700);
    expect(settings.shows[ONE_PIECE.id]).toMatchObject({ title: 'One Piece', updatedAt: 1700 });
  });

  it('clamps a delay written for one show only', () => {
    const settings = setShowRules(base(), ONE_PIECE, { delaySeconds: 99 });
    expect(settings.shows[ONE_PIECE.id]?.delaySeconds).toBe(10);
    expect(settings.delaySeconds).toBe(3);
  });

  it('sends a show back to the defaults', () => {
    const custom = setShowRules(base(), ONE_PIECE, { skipIntro: false });
    const cleared = clearShowRules(custom, ONE_PIECE.id);
    expect(cleared.shows).toEqual({});
    expect(resolveRules(cleared, ONE_PIECE.id).custom).toBe(false);
  });

  it('ignores a series id that could not have come from Crunchyroll', () => {
    const settings = setShowRules(base(), { id: 'not a series id', title: 'Nope' }, {
      skipIntro: false,
    });
    expect(settings.shows).toEqual({});
  });

  it('lists custom shows with the most recently changed first', () => {
    let settings = setShowRules(base(), ONE_PIECE, { skipIntro: false }, 100);
    settings = setShowRules(settings, FRIEREN, { skipOutro: false }, 200);
    expect(listShows(settings).map((show) => show.id)).toEqual([FRIEREN.id, ONE_PIECE.id]);
  });
});

describe('activeRules', () => {
  it('keeps the master switch above any single show', () => {
    const settings = setShowRules(base({ enabled: false }), ONE_PIECE, { skipIntro: true });
    expect(activeRules(settings, ONE_PIECE.id).enabled).toBe(false);
  });

  it('runs the show rules when the show has them', () => {
    const settings = setShowRules(base(), ONE_PIECE, { skipIntro: false, delaySeconds: 0 });
    expect(activeRules(settings, ONE_PIECE.id)).toEqual({
      enabled: true,
      skipRecap: true,
      skipIntro: false,
      skipOutro: true,
      ...EXTRAS,
      delaySeconds: 0,
    });
    expect(activeRules(settings, null).skipIntro).toBe(true);
  });
});

describe('normaliseSettings: the show list comes from storage too', () => {
  it('drops entries that are not a series with a title', () => {
    const settings = normaliseSettings({
      shows: {
        GRMG8ZQZR: { title: 'One Piece', skipIntro: false, updatedAt: 5 },
        'javascript:alert(1)': { title: 'Bad', skipIntro: false },
        GZJH3DJEJ: { skipIntro: false },
        G0000000A: 'not an object',
      },
    });
    expect(Object.keys(settings.shows)).toEqual(['GRMG8ZQZR']);
  });

  it('turns the preview and ad skips on for settings saved before they existed', () => {
    const settings = normaliseSettings({
      skipIntro: false,
      shows: { GRMG8ZQZR: { title: 'One Piece', skipOutro: false, updatedAt: 5 } },
    });
    expect(settings).toMatchObject({ skipIntro: false, ...EXTRAS });
    expect(settings.shows.GRMG8ZQZR).toMatchObject({ skipOutro: false, ...EXTRAS });
  });

  it('keeps the ad toggles exactly as saved', () => {
    const settings = normaliseSettings({ skipPromo: false, promoInstant: false, skipPreview: 'no' });
    expect(settings).toMatchObject({ skipPromo: false, promoInstant: false, skipPreview: true });
  });

  it('fills a half-written show from the defaults it was forked from', () => {
    const settings = normaliseSettings({
      skipRecap: false,
      shows: { GRMG8ZQZR: { title: 'One Piece', delaySeconds: '1.5' } },
    });
    expect(settings.shows.GRMG8ZQZR).toMatchObject({
      skipRecap: true,
      skipIntro: true,
      skipOutro: true,
      delaySeconds: 1.5,
      updatedAt: 0,
    });
  });

  it('keeps the newest shows when storage holds more than the cap', () => {
    const shows: Record<string, unknown> = {};
    for (let i = 0; i < MAX_SHOWS + 10; i += 1) {
      shows[`G${String(i).padStart(8, '0')}`] = { title: `Show ${i}`, updatedAt: i };
    }
    const settings = normaliseSettings({ shows });
    expect(Object.keys(settings.shows)).toHaveLength(MAX_SHOWS);
    expect(settings.shows.G00000209).toBeDefined();
    expect(settings.shows.G00000000).toBeUndefined();
  });

  it('survives a shows field of the wrong shape', () => {
    expect(normaliseSettings({ shows: 'nope' }).shows).toEqual({});
    expect(normaliseSettings({ shows: null }).shows).toEqual({});
  });
});
