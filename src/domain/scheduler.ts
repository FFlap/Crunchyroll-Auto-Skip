import { isSegmentEnabled } from './classify';
import type { SegmentKind, Settings, Sighting, TickResult } from './types';

export const RETRY_AFTER_MS = 500;
export const MAX_ATTEMPTS = 3;
export const SKIPPED_COOLDOWN_MS = 5000;
const MEMORY_LIMIT = 60;

interface Pending {
  key: string;
  kind: SegmentKind;
  armedAt: number;
  fireAt: number;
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

/** Pure state machine for countdowns, cancellation, and click retries. */
export class SkipScheduler {
  private settings: Settings;
  private pending: Pending | null = null;
  private cancelled = new Set<string>();
  private cancelledKinds = new Set<SegmentKind>();
  private skippedKinds = new Map<SegmentKind, SkipRecord>();
  private clicks = new Map<string, ClickRecord>();

  constructor(settings: Settings) {
    this.settings = settings;
  }

  get delayMs(): number {
    return Math.max(0, this.settings.delaySeconds) * 1000;
  }

  updateSettings(settings: Settings): void {
    this.settings = settings;
    if (this.pending) {
      this.pending.fireAt = this.pending.armedAt + this.delayMs;
    }
  }

  dropPending(): void {
    this.pending = null;
  }

  /** Cancels every appearance of this segment until the episode changes. */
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

    // Retry only visible controls; hidden controls can retain stale labels.
    for (const sighting of sightings) {
      if (!sighting.visible) continue;
      const record = this.clicks.get(sighting.key);
      if (!record) continue;
      if (!isSegmentEnabled(sighting.kind, this.settings)) continue;
      if (this.isCancelled(sighting)) continue;
      if (this.isRetired(sighting, now, videoTime)) continue;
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
          totalMs: this.delayMs,
        },
      };
    }

    // A live countdown survives the native control fading out.
    if (this.pending) {
      const still = sightings.find((s) => s.key === this.pending!.key);
      const valid =
        still !== undefined &&
        isSegmentEnabled(still.kind, this.settings) &&
        !this.isCancelled(still);
      if (!valid) this.pending = null;
    }

    // Only visible controls have a trustworthy current label.
    if (!this.pending && playing) {
      const next = sightings.find(
        (s) =>
          s.visible &&
          isSegmentEnabled(s.kind, this.settings) &&
          !this.isCancelled(s) &&
          !this.isRetired(s, now, videoTime) &&
          !this.clicks.has(s.key),
      );
      if (next) {
        this.pending = { key: next.key, kind: next.kind, armedAt: now, fireAt: now + this.delayMs };
      }
    }

    const pending = this.pending;
    if (!pending) return EMPTY;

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

    const elapsed = now - pending.armedAt;
    return {
      click: null,
      view: {
        key: pending.key,
        kind: pending.kind,
        phase: 'counting',
        progress: totalMs === 0 ? 1 : Math.min(1, Math.max(0, elapsed / totalMs)),
        remainingMs: Math.max(0, pending.fireAt - now),
        totalMs,
      },
    };
  }

  markSkipped(kind: SegmentKind, now: number, videoTime?: number): void {
    this.skippedKinds.set(kind, { at: now, videoTime });
    if (this.pending?.kind === kind) this.pending = null;
  }

  isHandling(sighting: Sighting, now: number, videoTime?: number): boolean {
    if (!this.settings.enabled) return false;
    if (!isSegmentEnabled(sighting.kind, this.settings)) return false;
    return !this.isCancelled(sighting) && !this.isRetired(sighting, now, videoTime);
  }

  private isCancelled(sighting: Sighting): boolean {
    return this.cancelled.has(sighting.key) || this.cancelledKinds.has(sighting.kind);
  }

  /** Keeps a skipped segment retired unless the viewer scrubs back into it. */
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
