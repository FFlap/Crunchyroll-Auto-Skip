import { beforeEach, describe, expect, it } from 'vitest';
import {
  HIDDEN_GRACE_MS,
  MAX_ATTEMPTS,
  RETRY_AFTER_MS,
  SCRUB_BACK_S,
  SKIPPED_COOLDOWN_MS,
  SkipScheduler,
} from './scheduler';
import { DEFAULT_SETTINGS } from './types';
import type { Settings, Sighting } from './types';

const intro = (key = 'a#1'): Sighting => ({ key, kind: 'intro', visible: true });
const outro = (key = 'b#1'): Sighting => ({ key, kind: 'outro', visible: true });
const faded = (sighting: Sighting): Sighting => ({ ...sighting, visible: false });

function make(overrides: Partial<Settings> = {}) {
  return new SkipScheduler({ ...DEFAULT_SETTINGS, ...overrides });
}

describe('SkipScheduler countdown', () => {
  let scheduler: SkipScheduler;

  beforeEach(() => {
    scheduler = make({ delaySeconds: 3 });
  });

  it('arms on first sighting and does not click yet', () => {
    const result = scheduler.tick([intro()], 0);
    expect(result.click).toBeNull();
    expect(result.view).toMatchObject({ kind: 'intro', phase: 'counting', progress: 0 });
    expect(result.view?.totalMs).toBe(3000);
  });

  it('reports progress that tracks the wall clock', () => {
    scheduler.tick([intro()], 0);
    expect(scheduler.tick([intro()], 1500).view?.progress).toBeCloseTo(0.5);
    expect(scheduler.tick([intro()], 2400).view?.remainingMs).toBe(600);
  });

  it('clicks exactly once when the delay elapses', () => {
    scheduler.tick([intro()], 0);
    expect(scheduler.tick([intro()], 2999).click).toBeNull();
    expect(scheduler.tick([intro()], 3000).click).toBe('a#1');
    expect(scheduler.tick([intro()], 3100).click).toBeNull();
  });

  it('clicks immediately when the delay is zero', () => {
    const instant = make({ delaySeconds: 0 });
    const result = instant.tick([intro()], 0);
    expect(result.click).toBe('a#1');
    expect(result.view).toMatchObject({ phase: 'firing', totalMs: 0 });
  });
});

describe('SkipScheduler: ads', () => {
  const promo = (key = 'p#1'): Sighting => ({ key, kind: 'promo', visible: true });

  it('skips an ad at once while the countdown still applies to everything else', () => {
    const scheduler = make({ delaySeconds: 5 });
    expect(scheduler.tick([promo()], 0)).toMatchObject({
      click: 'p#1',
      view: { kind: 'promo', phase: 'firing', totalMs: 0 },
    });
    expect(scheduler.tick([intro()], 100)).toMatchObject({ click: null, view: { totalMs: 5000 } });
  });

  it('waits out the normal delay when instant ad skipping is off', () => {
    const scheduler = make({ delaySeconds: 2, promoInstant: false });
    expect(scheduler.tick([promo()], 0).click).toBeNull();
    expect(scheduler.tick([promo()], 2000).click).toBe('p#1');
  });

  it('leaves the ad alone when its toggle is off', () => {
    const scheduler = make({ skipPromo: false });
    expect(scheduler.tick([promo()], 0)).toEqual({ click: null, view: null });
  });

  it('treats the preview as its own segment with its own toggle', () => {
    const preview: Sighting = { key: 'v#1', kind: 'preview', visible: true };
    expect(make({ delaySeconds: 0 }).tick([preview], 0).click).toBe('v#1');
    expect(make({ delaySeconds: 0, skipPreview: false }).tick([preview], 0).click).toBeNull();
  });
});

describe('SkipScheduler cancellation', () => {
  it('suppresses the cancelled segment for the rest of the episode', () => {
    const scheduler = make({ delaySeconds: 3 });
    scheduler.tick([intro('a#1')], 0);
    scheduler.cancel('a#1');

    expect(scheduler.tick([intro('a#1')], 1000).click).toBeNull();
    expect(scheduler.tick([intro('a#1')], 9000).click).toBeNull();
    expect(scheduler.tick([intro('a#1')], 9000).view).toBeNull();

    scheduler.tick([intro('a#2')], 10_000);
    expect(scheduler.tick([intro('a#2')], 13_000).click).toBeNull();
    expect(scheduler.tick([intro('a#2')], 13_000).view).toBeNull();
  });

  it('cancelling the intro leaves the outro alone', () => {
    const scheduler = make({ delaySeconds: 2 });
    scheduler.tick([intro('a#1')], 0);
    scheduler.cancel('a#1');

    scheduler.tick([outro('b#1')], 5000);
    expect(scheduler.tick([outro('b#1')], 7000).click).toBe('b#1');
  });

  it('forgets cancellations when the episode changes', () => {
    const scheduler = make({ delaySeconds: 1 });
    scheduler.tick([intro('a#1')], 0);
    scheduler.cancel('a#1');
    scheduler.reset();

    scheduler.tick([intro('a#1')], 100);
    expect(scheduler.tick([intro('a#1')], 1100).click).toBe('a#1');
  });
});

describe('SkipScheduler settings changes', () => {
  it('stops counting when the segment is switched off mid-countdown', () => {
    const scheduler = make({ delaySeconds: 3 });
    scheduler.tick([intro()], 0);
    scheduler.updateSettings({ ...DEFAULT_SETTINGS, delaySeconds: 3, skipIntro: false });

    const result = scheduler.tick([intro()], 4000);
    expect(result.click).toBeNull();
    expect(result.view).toBeNull();
  });

  it('stops counting when the master switch goes off', () => {
    const scheduler = make({ delaySeconds: 3 });
    scheduler.tick([intro()], 0);
    scheduler.updateSettings({ ...DEFAULT_SETTINGS, delaySeconds: 3, enabled: false });
    expect(scheduler.tick([intro()], 9000)).toEqual({ click: null, view: null });
  });

  it('moves the deadline instead of restarting when the delay changes mid-count', () => {
    const scheduler = make({ delaySeconds: 6 });
    scheduler.tick([intro()], 0);
    scheduler.tick([intro()], 2000);

    scheduler.updateSettings({ ...DEFAULT_SETTINGS, delaySeconds: 3 });
    expect(scheduler.tick([intro()], 2900).click).toBeNull();
    expect(scheduler.tick([intro()], 3000).click).toBe('a#1');
  });

  it('fires immediately if the new delay is already behind us', () => {
    const scheduler = make({ delaySeconds: 10 });
    scheduler.tick([intro()], 0);
    scheduler.tick([intro()], 4000);
    scheduler.updateSettings({ ...DEFAULT_SETTINGS, delaySeconds: 1 });
    expect(scheduler.tick([intro()], 4001).click).toBe('a#1');
  });
});

describe('SkipScheduler resilience', () => {
  it('drops the countdown when the button vanishes (user skipped manually)', () => {
    const scheduler = make({ delaySeconds: 3 });
    scheduler.tick([intro()], 0);
    expect(scheduler.tick([], 1000)).toEqual({ click: null, view: null });
    expect(scheduler.peek()).toBeNull();
  });

  it('re-arms from scratch when a new appearance follows a vanished one', () => {
    const scheduler = make({ delaySeconds: 2 });
    scheduler.tick([intro('a#1')], 0);
    scheduler.tick([], 500);

    scheduler.tick([intro('a#2')], 1000);
    expect(scheduler.tick([intro('a#2')], 2500).click).toBeNull();
    expect(scheduler.tick([intro('a#2')], 3000).click).toBe('a#2');
  });

  it('retries when a click did not take, then gives up', () => {
    const scheduler = make({ delaySeconds: 0 });
    expect(scheduler.tick([intro()], 0).click).toBe('a#1');

    expect(scheduler.tick([intro()], RETRY_AFTER_MS - 1).click).toBeNull();

    expect(scheduler.tick([intro()], RETRY_AFTER_MS).click).toBe('a#1');
    expect(scheduler.tick([intro()], RETRY_AFTER_MS * 2).click).toBe('a#1');
    expect(scheduler.tick([intro()], RETRY_AFTER_MS * 3).click).toBeNull();
    expect(scheduler.tick([intro()], RETRY_AFTER_MS * 10).click).toBeNull();
  });

  it('does not retry an appearance the user cancelled', () => {
    const scheduler = make({ delaySeconds: 0 });
    expect(scheduler.tick([intro()], 0).click).toBe('a#1');
    scheduler.cancel('a#1');
    expect(scheduler.tick([intro()], RETRY_AFTER_MS * 2).click).toBeNull();
  });

  it('caps retries at MAX_ATTEMPTS', () => {
    const scheduler = make({ delaySeconds: 0 });
    let clicks = 0;
    for (let t = 0; t <= RETRY_AFTER_MS * 10; t += RETRY_AFTER_MS) {
      if (scheduler.tick([intro()], t).click) clicks += 1;
    }
    expect(clicks).toBe(MAX_ATTEMPTS);
  });

  it('handles recap and intro appearing back to back', () => {
    const scheduler = make({ delaySeconds: 1 });
    const recap: Sighting = { key: 'r#1', kind: 'recap', visible: true };

    scheduler.tick([recap], 0);
    expect(scheduler.tick([recap], 1000).click).toBe('r#1');

    scheduler.tick([intro('i#1')], 2000);
    expect(scheduler.tick([intro('i#1')], 3000).click).toBe('i#1');
  });

  it('hides the countdown and never clicks a control that stays faded', () => {
    const scheduler = make({ delaySeconds: 3 });
    scheduler.tick([intro()], 0);
    expect(scheduler.tick([faded(intro())], 2000)).toEqual({ click: null, view: null });
    expect(scheduler.tick([faded(intro())], 3000)).toEqual({ click: null, view: null });
    expect(scheduler.peek()).toBeNull();
  });

  it('pauses the countdown while a briefly faded control wakes', () => {
    const scheduler = make({ delaySeconds: 8 });
    scheduler.tick([intro()], 0);
    scheduler.tick([intro()], 2000);
    scheduler.tick([faded(intro())], 2010);
    expect(scheduler.isPaused()).toBe(true);
    const resumed = scheduler.tick([intro()], 2000 + HIDDEN_GRACE_MS - 1).view;
    expect(scheduler.isPaused()).toBe(false);
    expect(resumed?.totalMs).toBe(8000);
    expect(resumed?.remainingMs).toBe(6000);
    expect(scheduler.tick([intro()], 8000 + HIDDEN_GRACE_MS - 2).click).toBeNull();
    expect(scheduler.tick([intro()], 8000 + HIDDEN_GRACE_MS - 1).click).toBe('a#1');
  });

  it('never fires the moment a control returns after fading near its deadline', () => {
    const scheduler = make({ delaySeconds: 3 });
    scheduler.tick([intro()], 0);
    scheduler.tick([intro()], 2900);
    expect(scheduler.tick([faded(intro())], 2910).click).toBeNull();
    expect(scheduler.tick([intro()], 3500).click).toBeNull();
    expect(scheduler.tick([intro()], 3500).view?.remainingMs).toBe(100);
    expect(scheduler.tick([intro()], 3600).click).toBe('a#1');
  });

  it('times a fade from the last visible tick so the deadline cannot pass between samples', () => {
    const scheduler = make({ delaySeconds: 3 });
    scheduler.tick([intro()], 0);
    scheduler.tick([intro()], 2990);
    expect(scheduler.tick([faded(intro())], 3005).click).toBeNull();
    expect(scheduler.tick([intro()], 3200).click).toBeNull();
    expect(scheduler.tick([intro()], 3200).view?.remainingMs).toBe(10);
    expect(scheduler.tick([intro()], 3210).click).toBe('a#1');
  });

  it('restarts the countdown when a control returns after the grace window, even unsampled', () => {
    const scheduler = make({ delaySeconds: 3 });
    scheduler.tick([intro()], 0);
    scheduler.tick([intro()], 2890);
    scheduler.tick([faded(intro())], 2900);
    expect(scheduler.isPaused()).toBe(true);
    const view = scheduler.tick([intro()], 2900 + HIDDEN_GRACE_MS + 60).view;
    expect(view?.remainingMs).toBe(3000);
    expect(scheduler.isPaused()).toBe(false);
  });

  it('measures the grace window from the first hidden check, not the last visible one', () => {
    const scheduler = make({ delaySeconds: 3 });
    scheduler.tick([intro()], 0);
    scheduler.tick([intro()], 1000);
    scheduler.tick([faded(intro())], 1250);
    // Hidden for 500 ms by the checks, though 750 ms passed since it was last seen.
    expect(scheduler.tick([intro()], 1750).view?.remainingMs).toBe(2000);
    expect(scheduler.tick([intro()], 3749).click).toBeNull();
    expect(scheduler.tick([intro()], 3750).click).toBe('a#1');
  });

  it('drops a hidden prompt whose label changed underneath its stable key', () => {
    const scheduler = make({ delaySeconds: 3 });
    scheduler.tick([intro()], 0);
    expect(scheduler.tick([faded(outro('a#1'))], 1000).view).toBeNull();
    expect(scheduler.peek()).toBeNull();
  });

  it('does not retry while the next stream is still loading', () => {
    const scheduler = make({ delaySeconds: 0 });
    scheduler.tick([intro()], 0);
    expect(scheduler.tick([intro()], RETRY_AFTER_MS, 0, false).click).toBeNull();
  });

  it('never arms from a control that is only ever faded out', () => {
    const scheduler = make({ delaySeconds: 1 });
    expect(scheduler.tick([faded(intro())], 0).view).toBeNull();
    expect(scheduler.tick([faded(intro())], 5000).click).toBeNull();
  });

  it('does not retry against a faded control', () => {
    const scheduler = make({ delaySeconds: 0 });
    expect(scheduler.tick([intro()], 0).click).toBe('a#1');
    expect(scheduler.tick([faded(intro())], RETRY_AFTER_MS * 2).click).toBeNull();
    expect(scheduler.tick([faded(intro())], RETRY_AFTER_MS * 4).click).toBeNull();
  });

  it('cancel during the faded stretch still suppresses the skip', () => {
    const scheduler = make({ delaySeconds: 5 });
    scheduler.tick([intro()], 0);
    scheduler.tick([faded(intro())], 2000);
    scheduler.cancel('a#1');
    expect(scheduler.tick([faded(intro())], 5000).click).toBeNull();
    expect(scheduler.peek()).toBeNull();
  });

  it('picks one control when two are somehow visible at once', () => {
    const scheduler = make({ delaySeconds: 1 });
    const both = [intro('i#1'), outro('o#1')];
    scheduler.tick(both, 0);
    const result = scheduler.tick(both, 1000);
    expect(result.click).toBe('i#1');
    expect(scheduler.peek()).toBeNull();
  });

  it('ignores a disabled segment entirely', () => {
    const scheduler = make({ delaySeconds: 1, skipOutro: false });
    expect(scheduler.tick([outro()], 0).view).toBeNull();
    expect(scheduler.tick([outro()], 5000).click).toBeNull();
  });
});

describe('a skip that lands inside its own segment', () => {
  it.each(['intro', 'recap', 'outro'] as const)(
    'does not press %s again once the playhead has moved',
    (kind) => {
      const scheduler = make({ delaySeconds: 0 });
      expect(scheduler.tick([{ key: 'a#1', kind, visible: true }], 0).click).toBe('a#1');
      scheduler.markSkipped(kind, 0);

      for (const now of [600, 1200, 2400, 4800]) {
        expect(scheduler.tick([{ key: `a#${now}`, kind, visible: true }], now).click).toBeNull();
      }
    },
  );

  it.each(['intro', 'recap', 'outro'] as const)(
    'lets %s arm again once the cooldown has passed',
    (kind) => {
      const scheduler = make({ delaySeconds: 0 });
      scheduler.markSkipped(kind, 0);
      const key = { key: 'a#9', kind, visible: true };
      expect(scheduler.tick([key], SKIPPED_COOLDOWN_MS - 1).click).toBeNull();
      expect(scheduler.tick([key], SKIPPED_COOLDOWN_MS + 1).click).toBe('a#9');
    },
  );

  it('still lets a different segment through immediately', () => {
    const scheduler = make({ delaySeconds: 0 });
    expect(scheduler.tick([{ key: 'a#1', kind: 'intro', visible: true }], 0).click).toBe('a#1');
    scheduler.markSkipped('intro', 0);

    const recap = [{ key: 'a#2', kind: 'recap' as const, visible: true }];
    expect(scheduler.tick(recap, 1000).click).toBe('a#2');
  });
});

describe('a skip that lands inside its own segment does not re-offer it', () => {
  it.each(['intro', 'recap', 'outro'] as const)(
    'never re-arms %s while the playhead keeps moving forward',
    (kind) => {
      const scheduler = make({ delaySeconds: 0 });
      scheduler.markSkipped(kind, 0, 1483);

      for (const [now, videoTime] of [
        [SKIPPED_COOLDOWN_MS + 1, 1484],
        [SKIPPED_COOLDOWN_MS * 2, 1484.5],
        [60_000, 1600],
      ] as const) {
        const seen = [{ key: `a#${now}`, kind, visible: true }];
        expect(scheduler.tick(seen, now, videoTime).click).toBeNull();
      }
    },
  );

  it.each(['intro', 'recap', 'outro'] as const)(
    'offers %s again after a scrub back before where the skip landed',
    (kind) => {
      const scheduler = make({ delaySeconds: 0 });
      scheduler.markSkipped(kind, 0, 1483);

      const seen = (key: string) => [{ key, kind, visible: true }];
      expect(scheduler.tick(seen('a#2'), 9000, 1483 - SCRUB_BACK_S + 0.1).click).toBeNull();
      expect(scheduler.tick(seen('a#3'), 9000, 1400).click).toBe('a#3');
    },
  );

  it('falls back to the wall clock when there is no video time to consult', () => {
    const scheduler = make({ delaySeconds: 0 });
    scheduler.markSkipped('intro', 0);
    const seen = (key: string) => [{ key, kind: 'intro' as const, visible: true }];
    expect(scheduler.tick(seen('a#2'), SKIPPED_COOLDOWN_MS - 1).click).toBeNull();
    expect(scheduler.tick(seen('a#3'), SKIPPED_COOLDOWN_MS + 1).click).toBe('a#3');
  });
});
