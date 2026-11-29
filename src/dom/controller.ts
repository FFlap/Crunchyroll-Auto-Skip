import { SkipScheduler } from '../domain/scheduler';
import { activeRules } from '../domain/settings';
import type { SeriesRef, SegmentKind, Settings, Sighting } from '../domain/types';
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
const MASK_HOLD_AFTER_PRESS_MS = 500;
const WAKE_SETTLE_MS = 220;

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
  private raf = 0;
  private hits: ScanHit[] = [];
  private activeTarget: HTMLElement | null = null;
  private lastRect: OverlayRect | null = null;
  private lastUrl: string;
  private pressedKind: SegmentKind | null = null;
  private pressedAt = 0;
  private pressedFrom = 0;
  private pressedVideo: HTMLVideoElement | null = null;
  private masked: HTMLElement | null = null;
  private maskSuppressed = false;
  private lastWakeAt = -Infinity;
  private readonly visible: VisibilityProbe;
  private videos = new WeakSet<HTMLVideoElement>();
  private stopped = false;
  private seriesId: string | null;

  private readonly now: () => number;

  constructor(private deps: ControllerDeps) {
    this.now = deps.now ?? (() => Date.now());
    this.visible = deps.visibility ?? domVisibility;
    this.scanner = new SkipScanner(this.visible);
    this.seriesId = deps.series?.id ?? null;
    this.scheduler = new SkipScheduler(activeRules(deps.settings, this.seriesId));
    this.lastUrl = deps.doc.defaultView?.location.href ?? '';
  }

  start(): void {
    const { doc } = this.deps;
    this.overlay = new SkipOverlay(doc, { onCancel: (key) => this.cancel(key) });

    this.observer = new MutationObserver(() => this.schedulePump());
    this.observer.observe(doc.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['class', 'style', 'hidden', 'aria-hidden', 'data-testid'],
    });

    this.heartbeat = setInterval(() => this.pump(), HEARTBEAT_MS);
    doc.addEventListener('fullscreenchange', () => this.schedulePump(), true);
    this.pump();
  }

  stop(): void {
    this.stopped = true;
    this.forgetPress();
    this.maskSuppressed = false;
    this.unmask();
    this.observer?.disconnect();
    clearInterval(this.heartbeat);
    clearTimeout(this.debounce);
    if (this.raf) cancelAnimationFrame(this.raf);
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
    if (this.scheduler.peek()) this.pump();
  }

  private schedulePump(): void {
    if (this.stopped) return;
    clearTimeout(this.debounce);
    this.debounce = setTimeout(() => this.pump(), MUTATION_DEBOUNCE_MS);
  }

  private detectEpisodeChange(): void {
    const view = this.deps.doc.defaultView;
    const href = view?.location.href ?? '';
    if (href !== this.lastUrl) {
      this.lastUrl = href;
      this.resetEpisode();
    }

    for (const video of this.deps.doc.querySelectorAll('video')) {
      if (this.videos.has(video)) continue;
      this.videos.add(video);
      const reset = () => this.resetEpisode();
      video.addEventListener('loadstart', reset);
      video.addEventListener('emptied', reset);
      video.addEventListener('seeking', this.handleSeek);
      video.addEventListener('seeked', this.handleSeek);
    }
  }

  private handleSeek = (event: Event): void => {
    if (this.stopped) return;
    const pressed = this.pressedKind;
    const video = event.target as HTMLVideoElement | null;
    if (pressed && video === this.pressedVideo && this.now() - this.pressedAt <= PRESS_SETTLED_MS) {
      const landed = video?.currentTime ?? 0;
      const moved = Math.abs(landed - this.pressedFrom);
      if (moved >= MEANINGFUL_SEEK_S) {
        this.forgetPress();
        if (video && landed < this.pressedFrom) {
          // The player can flash a stale prompt on load; a skip must never rewind.
          this.scheduler.markSkipped(pressed, this.now(), this.pressedFrom);
          video.currentTime = this.pressedFrom;
        } else {
          this.scheduler.markSkipped(pressed, this.now(), landed);
        }
        this.overlay?.hide();
        this.syncRaf();
        return;
      }
    }

    if (!this.scheduler.peek()) return;
    this.scheduler.dropPending();
    this.overlay?.hide();
    this.syncRaf();
  };

  private resetEpisode(): void {
    // A press from the last episode must not steer the next one's resume seek.
    this.forgetPress();
    this.maskSuppressed = false;
    this.unmask();
    this.scheduler.reset();
    this.scanner.reset();
    this.overlay?.hide();
    this.activeTarget = null;
    this.lastRect = null;
    this.lastWakeAt = -Infinity;
  }

  private pump(): void {
    if (this.stopped) return;
    this.detectEpisodeChange();

    this.hits = this.scanner.scan(this.deps.doc, this.now());
    const sightings: Sighting[] = this.hits.map(({ key, kind, visible }) => ({
      key,
      kind,
      visible,
    }));
    const video = this.deps.doc.querySelector('video');
    const videoTime = video?.currentTime;
    const result = this.scheduler.tick(sightings, this.now(), videoTime, isPlaying(video));

    const ours = this.hits.find((hit) => this.scheduler.isHandling(hit, this.now(), videoTime));
    const fadingAfterPress =
      this.masked !== null && this.now() - this.pressedAt < MASK_HOLD_AFTER_PRESS_MS;
    if (this.maskSuppressed) {
      if (!fadingAfterPress) this.maskSuppressed = false;
      this.unmask();
    } else if (ours) {
      this.mask(ours.target);
    } else if (!fadingAfterPress) {
      this.unmask();
    }

    if (result.click) {
      const hit = this.hits.find((h) => h.key === result.click);
      if (hit) {
        this.lastRect = rectOf(hit.target);
        this.activeTarget = hit.target;
        if (result.view && result.view.totalMs > 0) {
          this.overlay?.render(result.view, this.lastRect);
        }
        this.notePress(hit.kind);
        this.press(hit.target);
        if (result.view && result.view.totalMs === 0) {
          this.overlay?.flash(hit.kind, this.lastRect);
        } else {
          setTimeout(() => {
            if (!this.scheduler.peek()) this.overlay?.hide();
          }, 220);
        }
      }
      this.syncRaf();
      return;
    }

    if (!result.view) {
      this.activeTarget = null;
      this.overlay?.hide();
      this.syncRaf();
      return;
    }

    const hit = this.hits.find((h) => h.key === result.view!.key);
    if (!hit) {
      this.syncRaf();
      return;
    }
    if (result.view.phase === 'counting') this.wake(hit.target);
    this.activeTarget = hit.target;
    this.lastRect = rectOf(hit.target);
    this.overlay?.render(result.view, this.lastRect);
    this.syncRaf();
  }

  private wake(target: HTMLElement): void {
    const now = this.now();
    if (now - this.lastWakeAt < WAKE_INTERVAL_MS) return;
    this.lastWakeAt = now;
    keepControlsAwake(target);
  }

  private mask(el: HTMLElement): void {
    if (this.masked === el) return;
    this.unmask();
    el.style.setProperty('clip-path', 'inset(100%)', 'important');
    this.masked = el;
  }

  private unmask(): void {
    this.masked?.style.removeProperty('clip-path');
    this.masked = null;
  }

  private notePress(kind: SegmentKind): void {
    this.pressedKind = kind;
    this.pressedAt = this.now();
    this.pressedVideo = this.deps.doc.querySelector('video');
    this.pressedFrom = this.pressedVideo?.currentTime ?? 0;
  }

  private forgetPress(): void {
    this.pressedKind = null;
    this.pressedVideo = null;
  }

  private press(target: HTMLElement): void {
    if (this.visible(target)) {
      pressElement(target);
      return;
    }
    keepControlsAwake(target);
    this.lastWakeAt = this.now();
    setTimeout(() => {
      if (this.stopped || !target.isConnected) return;
      pressElement(target);
    }, WAKE_SETTLE_MS);
  }

  private syncRaf(): void {
    const counting = this.scheduler.peek() !== null;
    if (counting && !this.raf) {
      const frame = () => {
        this.raf = 0;
        if (this.stopped) return;
        const pending = this.scheduler.peek();
        if (!pending || !this.activeTarget?.isConnected) return;
        const total = Math.max(0, pending.fireAt - pending.armedAt);
        const now = this.now();
        if (now >= pending.fireAt) {
          this.pump();
          return;
        }
        this.lastRect = rectOf(this.activeTarget);
        this.overlay?.render(
          {
            key: pending.key,
            kind: pending.kind,
            phase: 'counting',
            progress: total === 0 ? 1 : Math.min(1, (now - pending.armedAt) / total),
            remainingMs: pending.fireAt - now,
            totalMs: total,
          },
          this.lastRect,
        );
        this.raf = requestAnimationFrame(frame);
      };
      this.raf = requestAnimationFrame(frame);
    } else if (!counting && this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
  }

  private cancel(key: string): void {
    this.maskSuppressed = true;
    this.unmask();
    this.scheduler.cancel(key, this.hits.find((h) => h.key === key)?.kind);
    this.overlay?.hide();
    this.syncRaf();
  }
}

function isPlaying(video: HTMLVideoElement | null): boolean {
  if (!video) return false;
  return video.readyState >= 2 && !video.paused && !video.ended;
}

function rectOf(el: HTMLElement): OverlayRect {
  const r = el.getBoundingClientRect();
  return { top: r.top, left: r.left, width: r.width, height: r.height };
}
