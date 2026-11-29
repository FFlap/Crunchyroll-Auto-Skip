import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SkipOverlay } from './overlay';

describe('overlay dismissal', () => {
  let overlay: SkipOverlay;
  let shell: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    overlay = new SkipOverlay(document, { onCancel: vi.fn() });
    shell = document.getElementById('crunchyroll-auto-skip-overlay')!
      .shadowRoot!.querySelector<HTMLElement>('.shell')!;
    overlay.render({
      key: 'intro', kind: 'intro', phase: 'counting',
      remainingMs: 3000, totalMs: 3000, progress: 0,
    }, { top: 100, left: 100, width: 140, height: 40 });
  });

  afterEach(() => {
    overlay.destroy();
    vi.useRealTimers();
  });

  it('finishes hiding even when repeated scans request dismissal', () => {
    overlay.hide();
    for (let index = 0; index < 10; index += 1) {
      vi.advanceTimersByTime(20);
      overlay.hide();
    }
    expect(shell.hidden).toBe(true);
  });

  it('does not let an old dismissal hide a new countdown', () => {
    overlay.hide();
    vi.advanceTimersByTime(100);
    overlay.render({
      key: 'recap', kind: 'recap', phase: 'counting',
      remainingMs: 3000, totalMs: 3000, progress: 0,
    }, { top: 100, left: 100, width: 140, height: 40 });
    vi.advanceTimersByTime(100);
    expect(shell.hidden).toBe(false);
  });
});
