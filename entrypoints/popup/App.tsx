import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { clampDelay, normaliseSettings, saveSettings } from '../../src/domain/settings';
import {
  DEFAULT_SETTINGS,
  DELAY_MAX,
  DELAY_MIN,
  DELAY_STEP,
  SETTINGS_KEY,
} from '../../src/domain/types';
import type { SegmentKind, Settings } from '../../src/domain/types';

const SEGMENTS: ReadonlyArray<{
  kind: SegmentKind;
  field: 'skipRecap' | 'skipIntro' | 'skipOutro';
  name: string;
}> = [
  { kind: 'recap', field: 'skipRecap', name: 'Recap' },
  { kind: 'intro', field: 'skipIntro', name: 'Intro' },
  { kind: 'outro', field: 'skipOutro', name: 'Credits' },
];

type StorageArea = typeof browser.storage.local;

export function App() {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let alive = true;
    const area = browser.storage.local as StorageArea;
    void area.get(SETTINGS_KEY).then((stored) => {
      if (!alive) return;
      setSettings(normaliseSettings(stored[SETTINGS_KEY]));
      setLoaded(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  const patch = useCallback((next: Partial<Settings>) => {
    setSettings((current) => {
      const merged = normaliseSettings({ ...current, ...next });
      void saveSettings(browser.storage.local as StorageArea, merged);
      return merged;
    });
  }, []);

  return (
    <main
      className="bg-ink text-paper"
      data-idle={settings.enabled ? undefined : 'true'}
      style={{ opacity: loaded ? 1 : 0, transition: 'opacity 220ms var(--ease-out-quart)' }}
    >
      <Header settings={settings} onToggle={(enabled) => patch({ enabled })} />

      <div
        className="transition-opacity duration-200"
        style={{ opacity: settings.enabled ? 1 : 0.38 }}
        aria-disabled={!settings.enabled}
      >
        <Segments settings={settings} patch={patch} />
        <Delay settings={settings} patch={patch} />
      </div>

    </main>
  );
}

function Header({
  settings,
  onToggle,
}: {
  settings: Settings;
  onToggle: (enabled: boolean) => void;
}) {
  return (
    <header className="flex items-center gap-3 border-b border-hairline-soft px-5 py-4">
      <img
        src="/icon/logo-no-bookmark.png"
        alt=""
        width={26}
        height={26}
        className="shrink-0"
        style={{ imageRendering: 'auto' }}
      />
      <h1 className="min-w-0 flex-1 text-[length:var(--text-title)] leading-none font-semibold tracking-[-0.021em]">
        Crunchyroll Auto Skip
      </h1>
      <Rocker
        checked={settings.enabled}
        onChange={onToggle}
        label={
          settings.enabled
            ? 'Turn Crunchyroll Auto Skip off'
            : 'Turn Crunchyroll Auto Skip on'
        }
      />
    </header>
  );
}

function Segments({
  settings,
  patch,
}: {
  settings: Settings;
  patch: (next: Partial<Settings>) => void;
}) {
  return (
    <ul aria-label="Segments" className="border-t border-hairline-soft">
      {SEGMENTS.map((segment) => (
        <li
          key={segment.kind}
          className="flex items-center justify-between gap-3 border-b border-hairline-soft px-5 py-3.5"
        >
          <span className="text-[length:var(--text-item)] leading-none tracking-[-0.012em]">
            {segment.name}
          </span>
          <Rocker
            checked={settings[segment.field]}
            disabled={!settings.enabled}
            onChange={(value) => patch({ [segment.field]: value } as Partial<Settings>)}
            label={`Skip the ${segment.name.toLowerCase()}`}
          />
        </li>
      ))}
    </ul>
  );
}

function Delay({
  settings,
  patch,
}: {
  settings: Settings;
  patch: (next: Partial<Settings>) => void;
}) {
  const { delaySeconds } = settings;
  const pct = (delaySeconds - DELAY_MIN) / (DELAY_MAX - DELAY_MIN);
  const instant = delaySeconds === 0;

  return (
    <section aria-label="Delay" className="px-5 pt-4 pb-5">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="legend">Wait</h2>
        <output
          className="readout text-[length:var(--text-item)] leading-none"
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
        aria-label="Seconds to wait before skipping"
        aria-valuetext={instant ? 'Skip instantly' : `${delaySeconds.toFixed(1)} seconds`}
        style={{ '--pct': String(pct) } as React.CSSProperties}
        onChange={(event) => patch({ delaySeconds: clampDelay(event.target.valueAsNumber) })}
      />

      <PreviewPill delaySeconds={delaySeconds} className="mt-5" />
    </section>
  );
}

function PreviewPill({ delaySeconds, className }: { delaySeconds: number; className?: string }) {
  const [progress, setProgress] = useState(0);
  const [firing, setFiring] = useState(false);
  const frame = useRef(0);

  // Keep short delays visible in the preview.
  const durationMs = useMemo(() => Math.max(600, delaySeconds * 1000), [delaySeconds]);
  const instant = delaySeconds === 0;
  const HOLD_MS = 1100;

  useEffect(() => {
    if (instant) {
      setProgress(1);
      setFiring(true);
      return;
    }

    setFiring(false);
    setProgress(0);
    const start = performance.now();
    const cycle = durationMs + HOLD_MS;

    const step = (now: number) => {
      const elapsed = (now - start) % cycle;
      const counting = elapsed < durationMs;
      setProgress(counting ? elapsed / durationMs : 1);
      setFiring(!counting);
      frame.current = requestAnimationFrame(step);
    };
    frame.current = requestAnimationFrame(step);

    return () => cancelAnimationFrame(frame.current);
  }, [durationMs, instant]);

  const remaining = Math.max(0, Math.ceil((delaySeconds * (1 - progress)) * 10) / 10);
  const label = firing ? (instant ? 'Intro skipped' : 'Skipping') : 'Cancel Skip';
  const readout = firing ? '' : `${remaining.toFixed(1)}s`;

  return (
    <div
      className={`pill ${className ?? ''}`}
      style={{ '--progress': String(progress) } as React.CSSProperties}
      aria-hidden="true"
    >
      <div className="pill-body">
        <span className="pill-fill" />
        <span className="pill-layer" data-role="base">
          <span className="pill-label">{label}</span>
          <span className="pill-readout">{readout}</span>
        </span>
        <span className="pill-layer" data-role="invert">
          <span className="pill-label">{label}</span>
          <span className="pill-readout">{readout}</span>
        </span>
      </div>
    </div>
  );
}

function Rocker({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <label className="relative inline-flex shrink-0 cursor-pointer">
      <input
        type="checkbox"
        className="rocker-input absolute inset-0 size-full cursor-pointer opacity-0"
        checked={checked}
        disabled={disabled}
        aria-label={label}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="rocker" aria-hidden="true" />
    </label>
  );
}
