import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../domain/types';
import type { SeriesRef, Settings } from '../domain/types';
import { SkipController } from './controller';
import { SKIPPED_COOLDOWN_MS } from '../domain/scheduler';
import type { VisibilityProbe } from './scanner';

const PLAYER_HTML = `
<div class="video-player-wrapper">
  <div class="player-container" id="player-container" aria-label="Video Player">
    <video id="video"></video>
    <div>
      <div class="katamariDesktop">
        <div data-testid="player-controls-root">
          <button id="skip" aria-label="Skip Intro" style="opacity: 0; pointer-events: none;">
            <svg data-testid="skip-intro-icon"></svg>
            <span>Skip Intro</span>
          </button>
          <button aria-label="Next Episode"></button>
          <button aria-label="Enter Fullscreen"></button>
        </div>
      </div>
    </div>
  </div>
</div>
`;

const opacityVisibility: VisibilityProbe = (el) => {
  let node: HTMLElement | null = el;
  while (node) {
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    if (Number.parseFloat(style.opacity || '1') < 0.15) return false;
    node = node.parentElement;
  }
  return true;
};

let clock = 0;
const running: SkipController[] = [];
const cleanups: Array<() => void> = [];

async function advance(ms: number): Promise<void> {
  const step = 10;
  for (let done = 0; done < ms; done += step) {
    const slice = Math.min(step, ms - done);
    clock += slice;
    await vi.advanceTimersByTimeAsync(slice);
  }
}

function build(settings: Partial<Settings> = {}, series: SeriesRef | null = null) {
  document.body.innerHTML = PLAYER_HTML;
  const button = document.getElementById('skip') as HTMLButtonElement;
  const video = document.getElementById('video') as HTMLVideoElement;
  let readyState = 4;
  let paused = false;
  Object.defineProperty(video, 'readyState', { get: () => readyState, configurable: true });
  Object.defineProperty(video, 'paused', { get: () => paused, configurable: true });
  const stall = () => {
    readyState = 0;
    paused = true;
  };
  const resume = () => {
    readyState = 4;
    paused = false;
  };

  const clicks: string[] = [];
  button.addEventListener('click', () => {
    if (opacityVisibility(button)) clicks.push(button.getAttribute('aria-label') ?? '');
  });

  const wakes: string[] = [];
  let segmentActive = false;
  const onMove = () => {
    wakes.push('mousemove');
    if (segmentActive) button.style.opacity = '1';
  };
  document.addEventListener('mousemove', onMove);
  cleanups.push(() => document.removeEventListener('mousemove', onMove));

  const controller = new SkipController({
    doc: document,
    settings: { ...DEFAULT_SETTINGS, ...settings },
    series,
    now: () => clock,
    visibility: opacityVisibility,
  });
  controller.start();
  running.push(controller);

  const show = (label: string) => {
    segmentActive = true;
    button.setAttribute('aria-label', label);
    const span = button.querySelector('span');
    if (span) span.textContent = label;
    button.style.opacity = '1';
    button.style.pointerEvents = 'auto';
  };
  const hide = () => {
    button.style.opacity = '0';
    button.style.pointerEvents = 'none';
  };
  const endSegment = () => {
    segmentActive = false;
    hide();
  };

  const overlay = () => document.getElementById('crunchyroll-auto-skip-overlay')?.shadowRoot ?? null;
  const shell = () => overlay()?.querySelector('.shell') as HTMLElement | null;
  const overlayVisible = () => {
    const element = shell();
    return Boolean(element) && element!.hidden === false && element!.dataset.leaving !== 'true';
  };

  return {
    controller,
    button,
    video,
    stall,
    resume,
    clicks,
    wakes,
    show,
    hide,
    endSegment,
    overlay,
    shell,
    overlayVisible,
  };
}

beforeEach(() => {
  clock = 0;
  vi.useFakeTimers();
  document.body.innerHTML = '';
});

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups.length = 0;
  for (const controller of running) controller.stop();
  running.length = 0;
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('SkipController: the happy path', () => {
  it('waits the configured delay, then presses the real button once', async () => {
    const rig = build({ delaySeconds: 3 });

    await advance(300);
    expect(rig.clicks).toEqual([]);
    expect(rig.overlayVisible()).toBe(false);

    rig.show('Skip Intro');
    await advance(300);
    expect(rig.overlayVisible()).toBe(true);
    expect(rig.clicks).toEqual([]);

    await advance(2000);
    expect(rig.clicks).toEqual([]);

    await advance(1000);
    expect(rig.clicks).toEqual(['Skip Intro']);

    rig.controller.stop();
  });

  it('shows a countdown that runs down toward the skip', async () => {
    const rig = build({ delaySeconds: 4 });
    rig.show('Skip Intro');
    await advance(300);

    const readFirst = () => rig.overlay()?.querySelector('.readout')?.textContent ?? '';
    const early = readFirst();
    await advance(2000);
    const late = readFirst();

    expect(early).toMatch(/^\d\.\ds$/);
    expect(Number.parseFloat(late)).toBeLessThan(Number.parseFloat(early));

    rig.controller.stop();
  });

  it('skips instantly when the delay is zero', async () => {
    const rig = build({ delaySeconds: 0 });
    rig.show('Skip Recap');
    await advance(60);

    expect(rig.clicks).toEqual(['Skip Recap']);
    rig.controller.stop();
  });

  it('does nothing at all while the button stays hidden', async () => {
    const rig = build({ delaySeconds: 1 });
    await advance(10_000);
    expect(rig.clicks).toEqual([]);
    expect(rig.overlayVisible()).toBe(false);
    rig.controller.stop();
  });
});

describe('SkipController: cancelling', () => {
  it('cancel stops this skip and leaves the button alone', async () => {
    const rig = build({ delaySeconds: 5 });
    rig.show('Skip Intro');
    await advance(300);
    expect(rig.overlayVisible()).toBe(true);

    (rig.overlay()?.querySelector('.action') as HTMLElement).click();
    await advance(6000);

    expect(rig.clicks).toEqual([]);
    expect(rig.overlayVisible()).toBe(false);
    rig.controller.stop();
  });

  it('a cancelled intro does not suppress the outro later in the episode', async () => {
    const rig = build({ delaySeconds: 2 });

    rig.show('Skip Intro');
    await advance(300);
    (rig.overlay()?.querySelector('.action') as HTMLElement).click();
    await advance(3000);
    expect(rig.clicks).toEqual([]);

    rig.hide();
    await advance(300);
    rig.show('Skip Credits');
    await advance(300);
    await advance(2000);

    expect(rig.clicks).toEqual(['Skip Credits']);
    rig.controller.stop();
  });

  it('clicking the bar itself cancels, and never skips early', async () => {
    const rig = build({ delaySeconds: 8 });
    rig.show('Skip Intro');
    await advance(300);

    (rig.overlay()?.querySelector('.action') as HTMLElement).click();
    await advance(12000);

    expect(rig.clicks).toEqual([]);
    rig.controller.stop();
  });

  it('Escape cancels the countdown', async () => {
    const rig = build({ delaySeconds: 5 });
    rig.show('Skip Intro');
    await advance(300);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await advance(6000);

    expect(rig.clicks).toEqual([]);
    rig.controller.stop();
  });
});

describe('SkipController: the flaky cases', () => {
  it('can start twice and stop without leaving listeners or timers behind', async () => {
    const rig = build({ delaySeconds: 3 });
    rig.controller.start();
    expect(document.querySelectorAll('#crunchyroll-auto-skip-overlay')).toHaveLength(1);
    rig.show('Skip Intro');
    await advance(300);
    const remove = vi.spyOn(rig.video, 'removeEventListener');
    rig.controller.stop();
    expect(remove.mock.calls.map(([name]) => name)).toEqual([
      'loadstart', 'emptied', 'ended', 'seeking', 'seeked',
    ]);
    expect(vi.getTimerCount()).toBe(0);
    await advance(4000);
    expect(rig.clicks).toEqual([]);
  });

  it('clears the previous press before the next episode restores its playhead', async () => {
    const rig = build({ delaySeconds: 0 });
    rig.video.currentTime = 1400;
    rig.show('Skip Credits');
    await advance(100);
    rig.endSegment();
    rig.video.dispatchEvent(new Event('loadstart'));
    rig.video.currentTime = 0;
    rig.video.dispatchEvent(new Event('seeked'));
    await advance(200);

    rig.video.currentTime = 1400;
    rig.show('Skip Credits');
    await advance(100);
    expect(rig.clicks).toEqual(['Skip Credits', 'Skip Credits']);
  });

  it('cancels a queued firing overlay when the player changes episodes synchronously', async () => {
    const rig = build({ delaySeconds: 0 });
    rig.button.addEventListener('click', () => {
      rig.endSegment();
      rig.video.dispatchEvent(new Event('loadstart'));
    });
    rig.show('Skip Credits');
    await advance(100);
    expect(rig.overlayVisible()).toBe(false);
    expect(rig.button.style.clipPath).toBe('');
    await advance(1000);
    expect(rig.clicks).toEqual(['Skip Credits']);
  });

  it('drops a stale prompt that briefly appears while resuming mid-episode', async () => {
    const rig = build({ delaySeconds: 3 });
    rig.video.currentTime = 600;
    rig.show('Skip Intro');
    await advance(100);
    rig.endSegment();
    await advance(800);

    expect(rig.overlayVisible()).toBe(false);
    await advance(4000);
    expect(rig.clicks).toEqual([]);
  });

  it('does not carry credits into an autoplayed episode with a later intro', async () => {
    const rig = build({ delaySeconds: 3 });
    rig.show('Skip Credits');
    await advance(200);
    rig.video.dispatchEvent(new Event('loadstart'));
    rig.video.currentTime = 0;
    await advance(100);
    rig.endSegment();
    await advance(800);

    expect(rig.overlayVisible()).toBe(false);
    await advance(4000);
    expect(rig.clicks).toEqual([]);

    rig.show('Skip Intro');
    await advance(3300);
    expect(rig.clicks).toEqual(['Skip Intro']);
  });

  it('releases the native button when click retries are exhausted', async () => {
    const rig = build({ delaySeconds: 0 });
    rig.show('Skip Intro');
    await advance(3000);

    expect(rig.clicks).toHaveLength(3);
    expect(rig.button.style.clipPath).toBe('');
  });

  it('restores the player’s original clip style after cancellation', async () => {
    const rig = build({ delaySeconds: 3 });
    rig.button.style.setProperty('clip-path', 'inset(0px)', 'important');
    rig.show('Skip Intro');
    await advance(300);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

    expect(rig.button.style.clipPath).toBe('inset(0px)');
    expect(rig.button.style.getPropertyPriority('clip-path')).toBe('important');
  });

  it('handles the same button being re-shown for the next segment', async () => {
    const rig = build({ delaySeconds: 1 });

    rig.show('Skip Intro');
    await advance(1300);
    expect(rig.clicks).toEqual(['Skip Intro']);

    rig.hide();
    await advance(400);

    rig.show('Skip Credits');
    await advance(1300);

    expect(rig.clicks).toEqual(['Skip Intro', 'Skip Credits']);
    rig.controller.stop();
  });

  it('re-arms after the player swaps streams for the next episode', async () => {
    const rig = build({ delaySeconds: 2 });

    rig.show('Skip Intro');
    await advance(300);
    (rig.overlay()?.querySelector('.action') as HTMLElement).click();
    await advance(2500);
    expect(rig.clicks).toEqual([]);

    rig.video.dispatchEvent(new Event('loadstart'));
    await advance(100);

    rig.hide();
    await advance(300);
    rig.show('Skip Intro');
    await advance(2300);

    expect(rig.clicks).toEqual(['Skip Intro']);
    rig.controller.stop();
  });

  it('retries when the player swallows the first click', async () => {
    const rig = build({ delaySeconds: 0 });

    rig.show('Skip Intro');
    await advance(60);
    expect(rig.clicks).toHaveLength(1);

    await advance(500);
    expect(rig.clicks).toHaveLength(2);

    await advance(1000);
    expect(rig.clicks).toHaveLength(3);

    await advance(5000);
    expect(rig.clicks).toHaveLength(3);
    rig.controller.stop();
  });

  it('never touches the next-episode button', async () => {
    const rig = build({ delaySeconds: 0 });
    const next = document.querySelector('[aria-label="Next Episode"]') as HTMLElement;
    let nextClicks = 0;
    next.addEventListener('click', () => (nextClicks += 1));

    await advance(3000);
    expect(nextClicks).toBe(0);
    expect(rig.clicks).toEqual([]);
    rig.controller.stop();
  });

  it('stops mid-countdown when the user switches the segment off', async () => {
    const rig = build({ delaySeconds: 4 });
    rig.show('Skip Intro');
    await advance(500);
    expect(rig.overlayVisible()).toBe(true);

    rig.controller.updateSettings({ ...DEFAULT_SETTINGS, delaySeconds: 4, skipIntro: false });
    await advance(5000);

    expect(rig.clicks).toEqual([]);
    expect(rig.overlayVisible()).toBe(false);
    rig.controller.stop();
  });

  it('stops mid-countdown when the master switch goes off', async () => {
    const rig = build({ delaySeconds: 4 });
    rig.show('Skip Intro');
    await advance(500);

    rig.controller.updateSettings({ ...DEFAULT_SETTINGS, delaySeconds: 4, enabled: false });
    await advance(5000);

    expect(rig.clicks).toEqual([]);
    rig.controller.stop();
  });

  it('honours a shorter delay set while the countdown is already running', async () => {
    const rig = build({ delaySeconds: 8 });
    rig.show('Skip Intro');
    await advance(1000);
    expect(rig.clicks).toEqual([]);

    rig.controller.updateSettings({ ...DEFAULT_SETTINGS, delaySeconds: 2 });
    await advance(1500);

    expect(rig.clicks).toEqual(['Skip Intro']);
    rig.controller.stop();
  });

  it('holds the player control open for the length of the countdown', async () => {
    const rig = build({ delaySeconds: 5 });
    rig.show('Skip Intro');
    await advance(1500);
    expect(rig.wakes.length).toBeGreaterThan(0);
    rig.controller.stop();
  });

  it('does not poke the player when nothing is counting down', async () => {
    const rig = build({ delaySeconds: 5 });
    await advance(3000);
    expect(rig.wakes).toEqual([]);
    rig.controller.stop();
  });

  it('presses successfully even when the control faded mid-countdown', async () => {
    const rig = build({ delaySeconds: 1 });
    rig.show('Skip Intro');
    await advance(100);
    rig.hide();

    await advance(1100);
    expect(rig.clicks).toEqual(['Skip Intro']);
    rig.controller.stop();
  });

  it('keeps counting when the player fades its own button out', async () => {
    const rig = build({ delaySeconds: 5 });
    rig.show('Skip Intro');
    await advance(400);
    expect(rig.overlayVisible()).toBe(true);

    rig.hide();
    await advance(400);
    expect(rig.overlayVisible()).toBe(true);

    await advance(4500);
    expect(rig.clicks).toEqual(['Skip Intro']);
    rig.controller.stop();
  });

  it('restarts a new countdown on a small seek soon after the previous press', async () => {
    const rig = build({ delaySeconds: 1 });
    rig.show('Skip Recap');
    await advance(1100);
    expect(rig.clicks).toEqual(['Skip Recap']);

    rig.show('Skip Intro');
    await advance(300);
    rig.video.currentTime += 0.5;
    rig.video.dispatchEvent(new Event('seeking'));
    await advance(800);
    expect(rig.clicks).toEqual(['Skip Recap']);

    await advance(400);
    expect(rig.clicks).toEqual(['Skip Recap', 'Skip Intro']);
    rig.controller.stop();
  });

  it('drops the countdown if the user skips manually first', async () => {
    const rig = build({ delaySeconds: 5 });
    rig.show('Skip Intro');
    await advance(400);
    expect(rig.overlayVisible()).toBe(true);

    rig.endSegment();
    rig.video.dispatchEvent(new Event('seeked'));
    await advance(400);

    expect(rig.overlayVisible()).toBe(false);
    await advance(6000);
    expect(rig.clicks).toEqual([]);
    rig.controller.stop();
  });

  it.each(['Skip Intro', 'Skip Recap', 'Skip Credits'])(
    'does not press %s again when the skip lands inside the segment',
    async (label) => {
      const rig = build({ delaySeconds: 0 });
      rig.show(label);
      await advance(300);
      expect(rig.clicks).toEqual([label]);

      rig.video.currentTime = 149;
      rig.video.dispatchEvent(new Event('seeked'));

      await advance(SKIPPED_COOLDOWN_MS - 500);
      expect(rig.clicks).toEqual([label]);

      rig.endSegment();
      await advance(4000);
      expect(rig.clicks).toEqual([label]);
      rig.controller.stop();
    },
  );

  it('shows nothing while the player is still mounting a stream', async () => {
    const rig = build({ delaySeconds: 3 });
    rig.stall();
    rig.show('Skip Credits');
    await advance(1200);
    expect(rig.overlayVisible()).toBe(false);

    await advance(4000);
    expect(rig.clicks).toEqual([]);

    rig.resume();
    rig.show('Skip Intro');
    await advance(3500);
    expect(rig.clicks).toEqual(['Skip Intro']);
    rig.controller.stop();
  });

  it('does not restart the bar when the player stalls mid-countdown', async () => {
    const rig = build({ delaySeconds: 6 });
    rig.show('Skip Intro');
    await advance(2000);
    expect(rig.overlayVisible()).toBe(true);

    rig.stall();
    await advance(500);
    rig.resume();
    await advance(4000);
    expect(rig.clicks).toEqual(['Skip Intro']);
    rig.controller.stop();
  });

  it('re-arms after a scrub back into the same segment', async () => {
    const rig = build({ delaySeconds: 3 });
    rig.show('Skip Intro');
    await advance(1000);

    rig.video.dispatchEvent(new Event('seeked'));
    await advance(100);
    expect(rig.clicks).toEqual([]);

    await advance(3200);
    expect(rig.clicks).toEqual(['Skip Intro']);
    rig.controller.stop();
  });

  it('cleans up after itself on stop', async () => {
    const rig = build({ delaySeconds: 1 });
    rig.show('Skip Intro');
    await advance(300);
    rig.controller.stop();

    expect(document.getElementById('crunchyroll-auto-skip-overlay')).toBeNull();
    await advance(5000);
    expect(rig.clicks).toEqual([]);
  });
});

describe('SkipController: skipping to the end of the episode', () => {
  function atCredits(rig: ReturnType<typeof build>, { landAt = 1419.95, pauseOnSkip = true } = {}) {
    let paused = false;
    const plays: number[] = [];
    Object.defineProperty(rig.video, 'duration', { get: () => 1420.03, configurable: true });
    Object.defineProperty(rig.video, 'paused', { get: () => paused, configurable: true });
    rig.video.play = () => {
      plays.push(rig.video.currentTime);
      paused = false;
      return Promise.resolve();
    };
    rig.video.currentTime = 1330;
    // Crunchyroll's own Skip Credits pauses, seeks to the last frame, and stays paused there.
    rig.button.addEventListener('click', () => {
      paused ||= pauseOnSkip;
      rig.video.currentTime = landAt;
      rig.video.dispatchEvent(new Event('seeking'));
      rig.video.dispatchEvent(new Event('seeked'));
    });
    const setPaused = (value: boolean) => {
      paused = value;
    };
    return { plays, setPaused };
  }

  it('plays out the last frame so autoplay can start the next episode', async () => {
    const rig = build({ delaySeconds: 0 });
    const { plays } = atCredits(rig);
    rig.show('Skip Credits');
    await advance(600);

    expect(rig.clicks).toEqual(['Skip Credits']);
    expect(plays).toEqual([1419.95]);
    rig.controller.stop();
  });

  it('leaves a paused video alone when the skip lands mid-episode', async () => {
    const rig = build({ delaySeconds: 0 });
    const { plays } = atCredits(rig, { landAt: 1400 });
    rig.show('Skip Credits');
    await advance(600);

    expect(rig.clicks).toEqual(['Skip Credits']);
    expect(plays).toEqual([]);
    rig.controller.stop();
  });

  it('stays paused when the user paused before the countdown ran out', async () => {
    const rig = build({ delaySeconds: 2 });
    const { plays, setPaused } = atCredits(rig);
    rig.show('Skip Credits');
    await advance(300);
    setPaused(true);
    await advance(2500);

    expect(rig.clicks).toEqual(['Skip Credits']);
    expect(plays).toEqual([]);
    rig.controller.stop();
  });

  it('respects a pause the user makes after playback carried on from the skip', async () => {
    const rig = build({ delaySeconds: 0 });
    const { plays, setPaused } = atCredits(rig, { landAt: 1418.8, pauseOnSkip: false });
    rig.show('Skip Credits');
    await advance(300);
    expect(rig.clicks).toEqual(['Skip Credits']);

    rig.video.currentTime = 1419.3;
    setPaused(true);
    await advance(600);

    expect(plays).toEqual([]);
    rig.controller.stop();
  });

  it('does nothing once the extension is switched off', async () => {
    const rig = build({ delaySeconds: 0 });
    const { plays } = atCredits(rig);
    rig.button.addEventListener('click', () => {
      rig.controller.updateSettings({ ...DEFAULT_SETTINGS, enabled: false });
    });
    rig.show('Skip Credits');
    await advance(600);

    expect(rig.clicks).toEqual(['Skip Credits']);
    expect(plays).toEqual([]);
    rig.controller.stop();
  });
});

describe('SkipController: segment toggles', () => {
  it.each([
    ['Skip Recap', 'skipRecap'],
    ['Skip Intro', 'skipIntro'],
    ['Skip Credits', 'skipOutro'],
    ['Skip Preview', 'skipPreview'],
    ['Skip', 'skipPromo'],
  ] as const)('leaves %s alone when %s is off', async (label, field) => {
    const rig = build({ delaySeconds: 1, [field]: false });
    rig.show(label);
    await advance(3000);
    expect(rig.clicks).toEqual([]);
    rig.controller.stop();
  });

  it.each(['Skip Recap', 'Skip Intro', 'Skip Credits', 'Skip Preview'])('skips %s when its toggle is on', async (label) => {
    const rig = build({ delaySeconds: 1 });
    rig.show(label);
    await advance(1300);
    expect(rig.clicks).toEqual([label]);
    rig.controller.stop();
  });

  it('skips a finale promo at once and still counts down the real intro after it', async () => {
    const rig = build({ delaySeconds: 3 });
    rig.show('Skip');
    await advance(200);
    expect(rig.clicks).toEqual(['Skip']);
    rig.endSegment();
    await advance(2000);

    rig.show('Skip Intro');
    await advance(1000);
    expect(rig.clicks).toEqual(['Skip']);
    await advance(2500);
    expect(rig.clicks).toEqual(['Skip', 'Skip Intro']);
    rig.controller.stop();
  });

  it('undoes a promo skip that would rewind playback, and does not press it again', async () => {
    const rig = build({ delaySeconds: 3 });
    rig.video.currentTime = 48;
    rig.show('Skip');
    await advance(200);
    expect(rig.clicks).toEqual(['Skip']);

    // Crunchyroll flashed the promo pill on load past the promo; its skip goes back to 18s.
    rig.video.currentTime = 18;
    rig.video.dispatchEvent(new Event('seeked'));
    expect(rig.video.currentTime).toBe(48);

    rig.hide();
    await advance(1500);
    rig.show('Skip');
    await advance(1500);
    expect(rig.clicks).toEqual(['Skip']);
    rig.controller.stop();
  });

  it('does not drag the next episode back to where the preview was skipped', async () => {
    const rig = build({ delaySeconds: 0 });
    rig.video.currentTime = 1452;
    rig.show('Skip Preview');
    await advance(200);
    expect(rig.clicks).toEqual(['Skip Preview']);

    // Autoplay loads the next episode, which resumes from its own watch history.
    rig.endSegment();
    rig.video.dispatchEvent(new Event('loadstart'));
    rig.video.currentTime = 300;
    rig.video.dispatchEvent(new Event('seeked'));
    expect(rig.video.currentTime).toBe(300);
    rig.controller.stop();
  });

  it('counts the promo down like any other skip when instant ad skipping is off', async () => {
    const rig = build({ delaySeconds: 2, promoInstant: false });
    rig.show('Skip');
    await advance(1000);
    expect(rig.clicks).toEqual([]);
    await advance(1500);
    expect(rig.clicks).toEqual(['Skip']);
    rig.controller.stop();
  });
});

describe('SkipController: rules set for one show', () => {
  const ONE_PIECE: SeriesRef = { id: 'GRMG8ZQZR', title: 'One Piece' };
  const FRIEREN: SeriesRef = { id: 'GZJH3DJEJ', title: 'Frieren: Beyond Journey’s End' };

  const withShow = (id: string, rules: Partial<Settings>): Partial<Settings> => ({
    shows: {
      [id]: {
        skipRecap: true,
        skipIntro: true,
        skipOutro: true,
        skipPreview: true,
        skipPromo: true,
        promoInstant: true,
        delaySeconds: DEFAULT_SETTINGS.delaySeconds,
        ...rules,
        title: 'Show',
        updatedAt: 1,
      },
    },
  });

  it("runs the show's own rules in place of the defaults", async () => {
    const rig = build(
      { delaySeconds: 1, ...withShow(ONE_PIECE.id, { skipIntro: false }) },
      ONE_PIECE,
    );
    rig.show('Skip Intro');
    await advance(3000);
    expect(rig.clicks).toEqual([]);
    rig.controller.stop();
  });

  it('leaves every other show on the defaults', async () => {
    const rig = build(
      { delaySeconds: 1, ...withShow(ONE_PIECE.id, { skipIntro: false }) },
      FRIEREN,
    );
    rig.show('Skip Intro');
    await advance(1300);
    expect(rig.clicks).toEqual(['Skip Intro']);
    rig.controller.stop();
  });

  it('picks up the new rules when the page moves to another show', async () => {
    const rig = build(
      { delaySeconds: 1, ...withShow(ONE_PIECE.id, { skipIntro: false }) },
      FRIEREN,
    );
    rig.controller.setSeries(ONE_PIECE);
    rig.show('Skip Intro');
    await advance(3000);
    expect(rig.clicks).toEqual([]);

    rig.controller.setSeries(FRIEREN);
    await advance(1300);
    expect(rig.clicks).toEqual(['Skip Intro']);
    rig.controller.stop();
  });

  it('honours a delay that only this show uses', async () => {
    const rig = build(
      { delaySeconds: 8, ...withShow(ONE_PIECE.id, { delaySeconds: 0 }) },
      ONE_PIECE,
    );
    rig.show('Skip Intro');
    await advance(400);
    expect(rig.clicks).toEqual(['Skip Intro']);
    rig.controller.stop();
  });

  it('still obeys the master switch on a show with its own rules', async () => {
    const rig = build(
      { enabled: false, delaySeconds: 1, ...withShow(ONE_PIECE.id, { skipIntro: true }) },
      ONE_PIECE,
    );
    rig.show('Skip Intro');
    await advance(3000);
    expect(rig.clicks).toEqual([]);
    rig.controller.stop();
  });
});
