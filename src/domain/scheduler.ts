import { isSegmentEnabled } from './classify';
import type { ActiveRules, CountdownView, SegmentKind, Sighting, TickResult } from './types';

export const RETRY_AFTER_MS = 500;
export const MAX_ATTEMPTS = 3;
export const SKIPPED_COOLDOWN_MS = 5000;
const MEMORY_LIMIT = 60;
// Allow the controller to wake faded controls; the countdown pauses meanwhile.
export const HIDDEN_GRACE_MS = 750;

interface Pending {
  key: string;
  kind: SegmentKind;
  armedAt: number;
  fireAt: number;
  /** Last tick the control was seen visible; the countdown resumes with the time left here. */
  seenAt: number;
  /** First tick the control was seen hidden; the grace window is measured from here. */
  hiddenAt?: number;
}

interface SkipRecord {
  at: number;
  videoTime?: number;
}

export const SCRUB_BACK_S = 1;

interface ClickRecord {
  at: number;
  attempts: number;
}

const EMPTY: TickResult = { click: null, view: null };

export class SkipScheduler {
  private settings: ActiveRules;
  private pending: Pending | null = null;
  private cancelled = new Set<string>();
  private cancelledKinds = new Set<SegmentKind>();
  private skippedKinds = new Map<SegmentKind, SkipRecord>();
  private clicks = new Map<string, ClickRecord>();

  constructor(settings: ActiveRules) {
    this.settings = settings;
  }

  delayFor(kind: SegmentKind): number {
    if (kind === 'promo' && this.settings.promoInstant) return 0;
    return Math.max(0, this.settings.delaySeconds) * 1000;
  }

  updateSettings(settings: ActiveRules): void {
    this.settings = settings;
    if (this.pending) {
      this.pending.fireAt = this.pending.armedAt + this.delayFor(this.pending.kind);
    }
  }

  dropPending(): void {
    this.pending = null;
  }

  cancel(key: string, kind?: SegmentKind): void {
    this.cancelled.add(key);
    this.remember(this.cancelled);
    const cancelledKind = kind ?? (this.pending?.key === key ? this.pending.kind : undefined);
    if (cancelledKind) this.cancelledKinds.add(cancelledKind);
    if (this.pending?.key === key) this.pending = null;
  }

  reset(): void {
    this.pending = null;
    this.cancelled.clear();
    this.cancelledKinds.clear();
    this.skippedKinds.clear();
    this.clicks.clear();
  }

  peek(): Pending | null {
    return this.pending;
  }

  /** True while the pending prompt is briefly hidden and its countdown is paused. */
  isPaused(): boolean {
    return this.pending?.hiddenAt !== undefined;
  }

  countdown(now: number): CountdownView | null {
    const pending = this.pending;
    if (!pending || pending.hiddenAt !== undefined) return null;
    const totalMs = Math.max(0, pending.fireAt - pending.armedAt);
    return {
      key: pending.key,
      kind: pending.kind,
      phase: 'counting',
      progress: totalMs === 0 ? 1 : Math.min(1, Math.max(0, (now - pending.armedAt) / totalMs)),
      remainingMs: Math.max(0, pending.fireAt - now),
      totalMs,
    };
  }

  tick(
    sightings: readonly Sighting[],
    now: number,
    videoTime?: number,
    playing = true,
  ): TickResult {
    if (!this.settings.enabled) {
      this.pending = null;
      return EMPTY;
    }

    for (const sighting of sightings) {
      if (!sighting.visible) continue;
      const record = this.clicks.get(sighting.key);
      if (!record) continue;
      if (!playing || !this.canHandle(sighting, now, videoTime)) continue;
      if (record.attempts >= MAX_ATTEMPTS) continue;
      if (now - record.at < RETRY_AFTER_MS) continue;

      this.clicks.set(sighting.key, { at: now, attempts: record.attempts + 1 });
      if (this.pending?.key === sighting.key) this.pending = null;
      return {
        click: sighting.key,
        view: {
          key: sighting.key,
          kind: sighting.kind,
          phase: 'firing',
          progress: 1,
          remainingMs: 0,
          totalMs: this.delayFor(sighting.kind),
        },
      };
    }

    if (this.pending) {
      const pending = this.pending;
      const still = sightings.find((s) => s.key === pending.key && s.kind === pending.kind);
      const valid =
        still !== undefined &&
        this.canHandle(still, now, videoTime);
      const graceOver = pending.hiddenAt !== undefined && now - pending.hiddenAt >= HIDDEN_GRACE_MS;
      if (!valid || graceOver) {
        // A control that stayed hidden past the grace window arms a fresh countdown if it returns.
        this.pending = null;
      } else if (still.visible) {
        if (pending.hiddenAt !== undefined) {
          // Resume with the time left when it was last seen, so the skip never fires the moment
          // the control returns.
          const paused = now - pending.seenAt;
          pending.armedAt += paused;
          pending.fireAt += paused;
          delete pending.hiddenAt;
        }
        pending.seenAt = now;
      } else {
        pending.hiddenAt ??= now;
        if (now - pending.hiddenAt >= HIDDEN_GRACE_MS) this.pending = null;
      }
    }

    if (!this.pending && playing) {
      const next = sightings.find(
        (s) =>
          s.visible &&
          this.canHandle(s, now, videoTime) &&
          !this.clicks.has(s.key),
      );
      if (next) {
        this.pending = {
          key: next.key,
          kind: next.kind,
          armedAt: now,
          fireAt: now + this.delayFor(next.kind),
          seenAt: now,
        };
      }
    }

    const pending = this.pending;
    if (!pending || pending.hiddenAt !== undefined) return EMPTY;

    const totalMs = Math.max(0, pending.fireAt - pending.armedAt);

    if (now >= pending.fireAt) {
      this.pending = null;
      this.clicks.set(pending.key, { at: now, attempts: 1 });
      this.remember(this.clicks);
      return {
        click: pending.key,
        view: {
          key: pending.key,
          kind: pending.kind,
          phase: 'firing',
          progress: 1,
          remainingMs: 0,
          totalMs,
        },
      };
    }

    return {
      click: null,
      view: this.countdown(now),
    };
  }

  markSkipped(kind: SegmentKind, now: number, videoTime?: number): void {
    this.skippedKinds.set(kind, { at: now, videoTime });
    if (this.pending?.kind === kind) this.pending = null;
  }

  private canHandle(sighting: Sighting, now: number, videoTime?: number): boolean {
    if (!this.settings.enabled) return false;
    if (!isSegmentEnabled(sighting.kind, this.settings)) return false;
    return !this.isCancelled(sighting) && !this.isRetired(sighting, now, videoTime);
  }

  private isCancelled(sighting: Sighting): boolean {
    return this.cancelled.has(sighting.key) || this.cancelledKinds.has(sighting.kind);
  }

  private isRetired(sighting: Sighting, now: number, videoTime?: number): boolean {
    const record = this.skippedKinds.get(sighting.kind);
    if (!record) return false;
    if (record.videoTime !== undefined && videoTime !== undefined) {
      return videoTime >= record.videoTime - SCRUB_BACK_S;
    }
    return now - record.at < SKIPPED_COOLDOWN_MS;
  }

  private remember(store: Set<string> | Map<string, ClickRecord>): void {
    while (store.size > MEMORY_LIMIT) {
      const oldest = store.keys().next();
      if (oldest.done) break;
      store.delete(oldest.value);
    }
  }
}
