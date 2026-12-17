import { SkipScheduler } from '../domain/scheduler';
import { activeRules } from '../domain/settings';
import type { SeriesRef, SegmentKind, Settings } from '../domain/types';
import { SkipOverlay } from '../ui/overlay';
import type { OverlayRect } from '../ui/overlay';
import { keepControlsAwake, pressElement } from './click';
import { domVisibility, SkipScanner } from './scanner';
import type { ScanHit, VisibilityProbe } from './scanner';

const HEARTBEAT_MS = 250;
const MUTATION_DEBOUNCE_MS = 16;
const PRESS_SETTLED_MS = 4000;
const MEANINGFUL_SEEK_S = 1;
const WAKE_INTERVAL_MS = 500;
const PAUSED_WAKE_INTERVAL_MS = 100;
const MASK_HOLD_AFTER_PRESS_MS = 500;
/** A skip that lands this close to the end has skipped to the end of the episode. */
const END_SLACK_S = 1.5;
const PLAYED_ON_S = 0.25;

interface ControllerDeps {
  doc: Document;
  settings: Settings;
  series?: SeriesRef | null;
  now?(): number;
  visibility?: VisibilityProbe;
}

export class SkipController {
  private scanner: SkipScanner;
  private scheduler: SkipScheduler;
  private overlay: SkipOverlay | null = null;
  private observer: MutationObserver | null = null;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private debounce: ReturnType<typeof setTimeout> | undefined;
  private feedbackTimer: ReturnType<typeof setTimeout> | undefined;
  private raf = 0;
  private hits: ScanHit[] = [];
  private activeTarget: HTMLElement | null = null;
  private lastUrl: string;
  private pressed: { kind: SegmentKind; at: number; from: number; playing: boolean } | null = null;
  private masked: { target: HTMLElement; clip: string; priority: string } | null = null;
  private lastWakeAt = -Infinity;
  private skippedToEnd: { at: number; landed: number } | null = null;
  private readonly visible: VisibilityProbe;
  private video: HTMLVideoElement | null = null;
  private stopped = true;
  private seriesId: string | null;
  private readonly now: () => number;

  constructor(private deps: ControllerDeps) {
    this.now = deps.now ?? Date.now;
    this.visible = deps.visibility ?? domVisibility;
    this.scanner = new SkipScanner(this.visible);
    this.seriesId = deps.series?.id ?? null;
    this.scheduler = new SkipScheduler(activeRules(deps.settings, this.seriesId));
    this.lastUrl = deps.doc.defaultView?.location.href ?? '';
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    const { doc } = this.deps;
    this.overlay = new SkipOverlay(doc, { onCancel: (key) => this.cancel(key) });
    this.observer = new MutationObserver(() => this.schedulePump());
    this.observer.observe(doc.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: [
        'class', 'style', 'hidden', 'aria-hidden', 'aria-label', 'aria-disabled',
        'disabled', 'inert', 'data-testid',
      ],
    });
    this.heartbeat = setInterval(() => this.pump(), HEARTBEAT_MS);
    doc.addEventListener('fullscreenchange', this.schedulePump, true);
    this.pump();
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.observer?.disconnect();
    clearInterval(this.heartbeat);
    clearTimeout(this.debounce);
    this.debounce = undefined;
    this.deps.doc.removeEventListener('fullscreenchange', this.schedulePump, true);
    this.detachVideo();
    this.resetEpisode();
    this.overlay?.destroy();
    this.overlay = null;
  }

  updateSettings(settings: Settings): void {
    this.deps.settings = settings;
    this.applyRules();
  }

  setSeries(series: SeriesRef | null): void {
    const id = series?.id ?? null;
    if (id === this.seriesId) return;
    this.seriesId = id;
    this.applyRules();
  }

  private applyRules(): void {
    this.scheduler.updateSettings(activeRules(this.deps.settings, this.seriesId));
    this.clearFeedback();
    this.pump();
  }

  private schedulePump = (): void => {
    if (this.stopped || this.debounce !== undefined) return;
    this.debounce = setTimeout(() => {
      this.debounce = undefined;
      this.pump();
    }, MUTATION_DEBOUNCE_MS);
  };

  private detectEpisodeChange(): void {
    const href = this.deps.doc.defaultView?.location.href ?? '';
    const video = this.deps.doc.querySelector('video');
    if (href !== this.lastUrl || (this.video && video !== this.video)) this.resetEpisode();
    this.lastUrl = href;
    if (video === this.video) return;
    this.detachVideo();
    this.video = video;
    video?.addEventListener('loadstart', this.resetEpisode);
    video?.addEventListener('emptied', this.resetEpisode);
    video?.addEventListener('ended', this.resetEpisode);
    video?.addEventListener('seeking', this.handleSeek);
    video?.addEventListener('seeked', this.handleSeek);
  }

  private detachVideo(): void {
    this.video?.removeEventListener('loadstart', this.resetEpisode);
    this.video?.removeEventListener('emptied', this.resetEpisode);
    this.video?.removeEventListener('ended', this.resetEpisode);
    this.video?.removeEventListener('seeking', this.handleSeek);
    this.video?.removeEventListener('seeked', this.handleSeek);
    this.video = null;
  }

  private handleSeek = (): void => {
    if (this.stopped) return;
    const pressed = this.pressed;
    const video = this.video;
    const now = this.now();
    const landed = video?.currentTime ?? 0;
    if (!pressed || !video || now - pressed.at > PRESS_SETTLED_MS) {
      this.pressed = null;
    } else if (Math.abs(landed - pressed.from) >= MEANINGFUL_SEEK_S) {
      this.pressed = null;
      if (landed < pressed.from) {
        // The player can flash a stale prompt on load; a skip must never rewind.
        this.scheduler.markSkipped(pressed.kind, now, pressed.from);
        video.currentTime = pressed.from;
      } else {
        this.scheduler.markSkipped(pressed.kind, now, landed);
        if (pressed.playing && nearEnd(video, landed)) this.skippedToEnd = { at: now, landed };
      }
    }
    // A small seek keeps the press for its later `seeked`, but any seek restarts the countdown.
    this.scheduler.dropPending();
    this.clearFeedback();
    this.activeTarget = null;
    this.syncRaf();
  };

  private resetEpisode = (): void => {
    this.pressed = null;
    this.skippedToEnd = null;
    this.scheduler.reset();
    this.scanner.reset();
    this.hits = [];
    this.activeTarget = null;
    this.lastWakeAt = -Infinity;
    this.clearFeedback();
    this.syncRaf();
  };

  private pump(): void {
    if (this.stopped) return;
    this.detectEpisodeChange();
    const now = this.now();
    this.playOutEnding(now);
    this.hits = this.scanner.scan(this.deps.doc, now);
    const result = this.scheduler.tick(this.hits, now, this.video?.currentTime, isPlaying(this.video));
    this.wakePendingControl(now);
    const hit = this.hits.find((hit) => hit.key === result.view?.key && hit.visible);
    this.activeTarget = hit?.target ?? null;

    if (!result.view || !hit) {
      if (this.feedbackTimer === undefined) this.clearFeedback();
      this.syncRaf();
      return;
    }

    clearTimeout(this.feedbackTimer);
    this.feedbackTimer = undefined;
    this.mask(hit.target);
    const rect = rectOf(hit.target);
    if (result.click) {
      if (result.view.totalMs === 0) this.overlay?.flash(hit.kind, rect);
      else this.overlay?.render(result.view, rect);
      // Install cleanup before dispatching: the player's click handler may reset the episode.
      this.feedbackTimer = setTimeout(() => this.clearFeedback(), MASK_HOLD_AFTER_PRESS_MS);
      this.pressed = {
        kind: hit.kind,
        at: now,
        from: this.video?.currentTime ?? 0,
        playing: isPlaying(this.video),
      };
      pressElement(hit.target);
    } else {
      this.overlay?.render(result.view, rect);
    }
    this.syncRaf();
  }

  /**
   * Crunchyroll pauses a skip that lands on the episode's last frame, so the video never ends
   * and autoplay never starts. Playing that frame out lets the player move on as usual.
   */
  private playOutEnding(now: number): void {
    const skipped = this.skippedToEnd;
    const video = this.video;
    if (!skipped) return;
    if (
      !video ||
      video.ended ||
      !this.deps.settings.enabled ||
      now - skipped.at > PRESS_SETTLED_MS ||
      !nearEnd(video, video.currentTime) ||
      // Playback carried on past the landing, so any pause from here on is the user's.
      video.currentTime > skipped.landed + PLAYED_ON_S
    ) {
      this.skippedToEnd = null;
      return;
    }
    if (!video.paused || video.seeking) return;
    this.skippedToEnd = null;
    try {
      void video.play()?.catch(() => {});
    } catch {
      // Autoplay is the player's job; a refused play only leaves the episode paused.
    }
  }

  private wakePendingControl(now: number): void {
    const pending = this.scheduler.peek();
    const target = this.hits.find((hit) => hit.key === pending?.key)?.target;
    // A faded control is woken right away so its paused countdown resumes without a gap.
    const interval = this.scheduler.isPaused() ? PAUSED_WAKE_INTERVAL_MS : WAKE_INTERVAL_MS;
    if (!target?.isConnected || now - this.lastWakeAt < interval) return;
    this.lastWakeAt = now;
    keepControlsAwake(target);
  }

  private mask(target: HTMLElement): void {
    if (this.masked?.target === target) return;
    this.unmask();
    this.masked = {
      target,
      clip: target.style.getPropertyValue('clip-path'),
      priority: target.style.getPropertyPriority('clip-path'),
    };
    target.style.setProperty('clip-path', 'inset(100%)', 'important');
  }

  private unmask(): void {
    if (!this.masked) return;
    const { target, clip, priority } = this.masked;
    // Do not undo a newer style supplied by the player.
    if (target.style.getPropertyValue('clip-path') === 'inset(100%)') {
      if (clip) target.style.setProperty('clip-path', clip, priority);
      else target.style.removeProperty('clip-path');
    }
    this.masked = null;
  }

  private clearFeedback(): void {
    clearTimeout(this.feedbackTimer);
    this.feedbackTimer = undefined;
    this.unmask();
    this.overlay?.hide();
  }

  private syncRaf(): void {
    const counting = this.scheduler.countdown(this.now()) !== null && this.activeTarget !== null;
    if (counting && !this.raf) {
      this.raf = requestAnimationFrame(this.frame);
    } else if (!counting && this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
  }

  private frame = (): void => {
    this.raf = 0;
    if (this.stopped) return;
    const view = this.scheduler.countdown(this.now());
    if (!view || !this.activeTarget?.isConnected || !this.visible(this.activeTarget) || view.remainingMs === 0) {
      this.pump();
      return;
    }
    this.overlay?.render(view, rectOf(this.activeTarget));
    this.raf = requestAnimationFrame(this.frame);
  };

  private cancel(key: string): void {
    this.scheduler.cancel(key, this.hits.find((hit) => hit.key === key)?.kind);
    this.clearFeedback();
    this.activeTarget = null;
    this.syncRaf();
  }
}

function isPlaying(video: HTMLVideoElement | null): boolean {
  return !!video && video.readyState >= 2 && !video.paused && !video.ended && !video.seeking;
}

function nearEnd(video: HTMLVideoElement, time: number): boolean {
  return Number.isFinite(video.duration) && video.duration - time <= END_SLACK_S;
}

function rectOf(el: HTMLElement): OverlayRect {
  const { top, left, width, height } = el.getBoundingClientRect();
  return { top, left, width, height };
}
