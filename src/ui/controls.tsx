import { useEffect, useRef } from 'react';
import { clampDelay } from '../domain/settings';
import { DELAY_MAX, DELAY_MIN, DELAY_STEP } from '../domain/types';
import type { SkipRules } from '../domain/types';

type SegmentField = 'skipRecap' | 'skipIntro' | 'skipOutro' | 'skipPreview' | 'skipPromo';

const HOLD_MS = 1100;

const SEGMENTS: ReadonlyArray<{ field: SegmentField; name: string }> = [
  { field: 'skipRecap', name: 'Recap' },
  { field: 'skipIntro', name: 'Intro' },
  { field: 'skipOutro', name: 'Credits' },
  { field: 'skipPreview', name: 'Preview' },
  { field: 'skipPromo', name: 'Ad' },
];

export function Rocker({
  checked,
  onChange,
  label,
  className,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
  className?: string;
}) {
  return (
    <label className={`relative inline-flex shrink-0 cursor-pointer ${className ?? ''}`}>
      <input
        type="checkbox"
        className="rocker-input absolute inset-0 size-full cursor-pointer opacity-0"
        checked={checked}
        aria-label={label}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="rocker" aria-hidden="true" />
    </label>
  );
}

export function SegmentRows({
  rules,
  baseline,
  scopeLabel,
  patch,
  className,
}: {
  rules: SkipRules;
  baseline?: SkipRules | null;
  scopeLabel?: string | null;
  patch: (next: Partial<SkipRules>) => void;
  className?: string;
}) {
  return (
    <ul aria-label="Segments" className={className}>
      {SEGMENTS.map((segment) => {
        const name = segment.name.toLowerCase();
        return (
          <li key={segment.field} className="rule-row">
            <span className="rule-name">{segment.name}</span>
            {baseline && baseline[segment.field] !== rules[segment.field] && (
              <span className="dot" title="Different from All Series" />
            )}
            <Rocker
              className="ml-auto"
              checked={rules[segment.field]}
              onChange={(value) => patch({ [segment.field]: value } as Partial<SkipRules>)}
              label={scopeLabel ? `Skip the ${name} on ${scopeLabel}` : `Skip the ${name}`}
            />
          </li>
        );
      })}
      <li className="rule-row rule-row--sub" data-off={rules.skipPromo ? undefined : 'true'}>
        <span className="rule-name">Skip ads instantly</span>
        {baseline && baseline.promoInstant !== rules.promoInstant && (
          <span className="dot" title="Different from All Series" />
        )}
        <Rocker
          className="ml-auto"
          checked={rules.promoInstant}
          onChange={(value) => patch({ promoInstant: value })}
          label={
            scopeLabel ? `Skip ads instantly on ${scopeLabel}` : 'Skip ads instantly, without waiting'
          }
        />
      </li>
    </ul>
  );
}

export function DelayControl({
  rules,
  baseline,
  scopeLabel,
  patch,
  className,
}: {
  rules: SkipRules;
  baseline?: SkipRules | null;
  scopeLabel?: string | null;
  patch: (next: Partial<SkipRules>) => void;
  className?: string;
}) {
  const { delaySeconds } = rules;
  const pct = (delaySeconds - DELAY_MIN) / (DELAY_MAX - DELAY_MIN);
  const instant = delaySeconds === 0;

  return (
    <section aria-label="Delay" className={className}>
      <div className="flex items-baseline gap-2">
        <h2 className="legend flex items-center gap-2">
          Wait
          {baseline && baseline.delaySeconds !== delaySeconds && (
            <span className="dot" title="Different from All Series" />
          )}
        </h2>
        <output
          className="readout ml-auto text-[length:var(--text-item)] leading-none"
          style={{ color: instant ? 'var(--color-paper-dim)' : 'var(--color-signal)' }}
        >
          {instant ? 'Instant' : `${delaySeconds.toFixed(1)}s`}
        </output>
      </div>

      <input
        type="range"
        className="scrubber mt-3.5"
        min={DELAY_MIN}
        max={DELAY_MAX}
        step={DELAY_STEP}
        value={delaySeconds}
        aria-label={
          scopeLabel
            ? `Seconds to wait before skipping on ${scopeLabel}`
            : 'Seconds to wait before skipping'
        }
        aria-valuetext={instant ? 'Skip instantly' : `${delaySeconds.toFixed(1)} seconds`}
        style={{ '--pct': String(pct) } as React.CSSProperties}
        onChange={(event) => patch({ delaySeconds: clampDelay(event.target.valueAsNumber) })}
      />

      <PreviewPill delaySeconds={delaySeconds} className="mt-5" />
    </section>
  );
}

function PreviewPill({
  delaySeconds,
  className,
}: {
  delaySeconds: number;
  className?: string;
}) {
  const pill = useRef<HTMLDivElement>(null);
  const instant = delaySeconds === 0;

  useEffect(() => {
    const root = pill.current;
    if (!root) return;

    const labels = root.querySelectorAll<HTMLElement>('.pill-label');
    const readouts = root.querySelectorAll<HTMLElement>('.pill-readout');

    const paint = (progress: number, firing: boolean) => {
      root.style.setProperty('--progress', String(progress));
      const label = firing ? (instant ? 'Intro skipped' : 'Skipping') : 'Cancel Skip';
      const left = Math.max(0, Math.ceil(delaySeconds * (1 - progress) * 10) / 10);
      const readout = firing ? '' : `${left.toFixed(1)}s`;
      for (const node of labels) node.textContent = label;
      for (const node of readouts) node.textContent = readout;
    };

    if (instant) {
      paint(1, true);
      return;
    }

    const durationMs = Math.max(600, delaySeconds * 1000);
    const cycle = durationMs + HOLD_MS;
    const start = performance.now();
    let frame = 0;

    const step = (now: number) => {
      const elapsed = (now - start) % cycle;
      const counting = elapsed < durationMs;
      paint(counting ? elapsed / durationMs : 1, !counting);
      frame = requestAnimationFrame(step);
    };

    paint(0, false);
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [delaySeconds, instant]);

  return (
    <div ref={pill} className={`pill ${className ?? ''}`} aria-hidden="true">
      <div className="pill-body">
        <span className="pill-fill" />
        <span className="pill-layer" data-role="base">
          <span className="pill-label" />
          <span className="pill-readout" />
        </span>
        <span className="pill-layer" data-role="invert">
          <span className="pill-label" />
          <span className="pill-readout" />
        </span>
      </div>
    </div>
  );
}
