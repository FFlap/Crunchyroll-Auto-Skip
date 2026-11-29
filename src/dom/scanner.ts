import { classifyLabel, classifyTokens } from '../domain/classify';
import type { SegmentKind, Sighting } from '../domain/types';

export interface ScanHit extends Sighting {
  target: HTMLElement;
}

const CANDIDATE_SELECTOR = [
  'button',
  '[role="button"]',
  '[class*="skip" i]',
  '[data-testid*="skip" i]',
  '[id*="skip" i]',
  '[aria-label*="skip" i]',
].join(',');

const CLICKABLE_SELECTOR = 'button,[role="button"],a,[tabindex]';

export type VisibilityProbe = (el: HTMLElement) => boolean;

export const domVisibility: VisibilityProbe = (el) => {
  const rect = el.getBoundingClientRect();
  if (rect.width < 8 || rect.height < 8) return false;

  const view = el.ownerDocument.defaultView;
  if (!view) return false;
  if (rect.bottom <= 0 || rect.right <= 0) return false;
  if (rect.top >= view.innerHeight || rect.left >= view.innerWidth) return false;

  let node: HTMLElement | null = el;
  let depth = 0;
  while (node && depth < 12) {
    const style = view.getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    if (Number.parseFloat(style.opacity || '1') < 0.15) return false;
    if (node.getAttribute('aria-hidden') === 'true') return false;
    if (node.hasAttribute('inert')) return false;
    node = node.parentElement;
    depth += 1;
  }
  return true;
};

const SHADOW_REFRESH_MS = 2000;

/** Brief visibility changes belong to the same prompt. */
const REAPPEAR_MS = 1200;

function findShadowRoots(root: ParentNode, out: ShadowRoot[], depth = 0): void {
  if (depth > 4) return;
  for (const el of root.querySelectorAll<HTMLElement>('*')) {
    const shadow = el.shadowRoot;
    if (!shadow) continue;
    out.push(shadow);
    findShadowRoots(shadow, out, depth + 1);
  }
}

/** A bare "Skip" only means a promo when it sits in Crunchyroll's player with the video. */
function insidePlayer(el: HTMLElement): boolean {
  return el.closest('#player-container')?.querySelector('video') != null;
}

function labelOf(el: HTMLElement): string {
  const aria = el.getAttribute('aria-label');
  if (aria && aria.trim()) return aria;
  const text = (el.textContent ?? '').trim();
  if (text) return text;
  return el.getAttribute('title') ?? '';
}

function tokensOf(el: HTMLElement): string[] {
  return [
    typeof el.className === 'string' ? el.className : '',
    el.getAttribute('data-testid') ?? '',
    el.getAttribute('data-test') ?? '',
    el.id,
  ];
}

/** Finds skip controls and assigns a stable key to each prompt. */
export class SkipScanner {
  private ids = new WeakMap<HTMLElement, number>();
  private appearances = new WeakMap<HTMLElement, number>();
  private wasVisible = new WeakMap<HTMLElement, boolean>();
  private kinds = new WeakMap<HTMLElement, SegmentKind>();
  private hiddenSince = new WeakMap<HTMLElement, number>();
  private nextId = 1;
  private probe: VisibilityProbe;
  private shadowRoots: ShadowRoot[] = [];
  private shadowCheckedAt = 0;

  constructor(probe: VisibilityProbe = domVisibility) {
    this.probe = probe;
  }

  reset(): void {
    this.ids = new WeakMap();
    this.appearances = new WeakMap();
    this.wasVisible = new WeakMap();
    this.kinds = new WeakMap();
    this.hiddenSince = new WeakMap();
    this.shadowRoots = [];
    this.shadowCheckedAt = 0;
  }

  scan(root: Document | ShadowRoot, now = Date.now()): ScanHit[] {
    if (now - this.shadowCheckedAt >= SHADOW_REFRESH_MS) {
      this.shadowCheckedAt = now;
      const found: ShadowRoot[] = [];
      findShadowRoots(root, found);
      this.shadowRoots = found;
    }

    const candidates: HTMLElement[] = [];
    for (const el of root.querySelectorAll<HTMLElement>(CANDIDATE_SELECTOR)) candidates.push(el);
    for (const shadow of this.shadowRoots) {
      for (const el of shadow.querySelectorAll<HTMLElement>(CANDIDATE_SELECTOR)) candidates.push(el);
    }

    const hits: ScanHit[] = [];
    const seen = new Set<HTMLElement>();

    for (const el of candidates) {
      const target = this.resolveTarget(el);
      if (seen.has(target)) continue;
      // The player puts one "skip-intro" icon on every pill, so tokens nested inside the
      // control never name it; only the control itself or a wrapper around it can.
      const label = labelOf(target);
      const tokens = target.contains(el) ? tokensOf(target) : tokensOf(el);
      const kind = classifyLabel(label) ?? classifyLabel(labelOf(el)) ?? classifyTokens(tokens, label);
      if (!kind) continue;
      if (kind === 'promo' && !insidePlayer(target)) continue;

      const visible = this.probe(target);
      const key = this.keyFor(target, visible, kind, now);

      seen.add(target);
      hits.push({ key, kind, target, visible });
    }

    // Prefer the innermost match, which owns the click handler.
    return hits.filter(
      (hit) => !hits.some((other) => other !== hit && hit.target.contains(other.target)),
    );
  }

  private resolveTarget(el: HTMLElement): HTMLElement {
    const ancestor = el.closest?.(CLICKABLE_SELECTOR) as HTMLElement | null;
    if (ancestor) return ancestor;
    const descendant = el.querySelector?.(CLICKABLE_SELECTOR) as HTMLElement | null;
    return descendant ?? el;
  }

  private keyFor(el: HTMLElement, visible: boolean, kind: SegmentKind, now: number): string {
    let id = this.ids.get(el);
    if (id === undefined) {
      id = this.nextId++;
      this.ids.set(el, id);
      this.appearances.set(el, 0);
    }

    const previously = this.wasVisible.get(el) ?? false;
    // A reused element with a new label is a new prompt.
    const kindChanged = this.kinds.get(el) !== kind;

    if (!visible && previously) this.hiddenSince.set(el, now);

    if (visible) {
      const returning = !previously;
      const hiddenAt = this.hiddenSince.get(el);
      const flicker = returning && hiddenAt !== undefined && now - hiddenAt < REAPPEAR_MS;
      if (kindChanged || (returning && !flicker)) {
        this.appearances.set(el, (this.appearances.get(el) ?? 0) + 1);
      }
    }

    this.wasVisible.set(el, visible);
    // Hidden controls can retain a stale label.
    if (visible) this.kinds.set(el, kind);

    return `${id}#${this.appearances.get(el) ?? 0}`;
  }
}
