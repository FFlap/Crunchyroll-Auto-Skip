import { useCallback, useEffect, useRef, useState } from 'react';
import { resolveRules, setRules } from '../../src/domain/settings';
import type { SeriesRef, SkipRules } from '../../src/domain/types';
import { DelayControl, SegmentRows } from '../../src/ui/controls';
import { seriesInFrontTab } from '../../src/ui/series-tabs';
import { useSettings } from '../../src/ui/use-settings';

type Scope = 'all' | 'show';

const RETRY_MS = 400;
const ATTEMPTS = 7;
const DETECT_GRACE_MS = 250;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function App() {
  const { settings, loaded: haveSettings, update } = useSettings();
  const [playing, setPlaying] = useState<SeriesRef | null>(null);
  const [scope, setScope] = useState<Scope>('all');
  const [asked, setAsked] = useState(false);
  const chose = useRef(false);

  useEffect(() => {
    let alive = true;
    const grace = setTimeout(() => setAsked(true), DETECT_GRACE_MS);

    void (async () => {
      for (let attempt = 0; alive && attempt < ATTEMPTS; attempt += 1) {
        const series = await seriesInFrontTab({ revive: attempt === 0 });
        if (!alive) return;
        if (series) setPlaying(series);
        setAsked(true);
        if (series) return;
        await wait(RETRY_MS);
      }
    })();

    return () => {
      alive = false;
      clearTimeout(grace);
    };
  }, []);

  const loaded = haveSettings && asked;

  useEffect(() => {
    if (!haveSettings || !playing || chose.current) return;
    if (settings.shows[playing.id]) setScope('show');
  }, [haveSettings, playing, settings]);

  const editing = scope === 'show' ? playing : null;
  const { rules, custom } = resolveRules(settings, editing?.id);
  const defaults = resolveRules(settings, null).rules;

  const patch = useCallback(
    (next: Partial<SkipRules>) => update((current) => setRules(current, editing, next)),
    [editing, update],
  );

  const choose = useCallback((next: Scope) => {
    chose.current = true;
    setScope(next);
  }, []);

  return (
    <main
      className="bg-ink text-paper"
      style={{ opacity: loaded ? 1 : 0, transition: 'opacity 220ms var(--ease-out-quart)' }}
    >
      <Header />

      {!settings.enabled && <Paused />}

      <div
        className="transition-opacity duration-200"
        style={{ opacity: settings.enabled ? 1 : 0.38 }}
        aria-hidden={!settings.enabled}
        inert={!settings.enabled}
      >
        {playing && (
          <ScopeRail
            show={playing}
            scope={scope}
            custom={Boolean(settings.shows[playing.id])}
            onScope={choose}
          />
        )}

        <div
          key={editing ? `show:${editing.id}` : 'all'}
          className="scope-panel"
          id="cras-scope-panel"
          role={playing ? 'tabpanel' : undefined}
          aria-labelledby={playing ? (editing ? 'cras-tab-show' : 'cras-tab-all') : undefined}
        >
          {editing && !custom && <ScopeNote />}

          <SegmentRows
            className={playing ? 'mt-3 border-t border-hairline-soft' : undefined}
            rules={rules}
            baseline={custom ? defaults : null}
            scopeLabel={editing ? editing.title : null}
            patch={patch}
          />
          <DelayControl
            className="px-5 pt-4 pb-5"
            rules={rules}
            baseline={custom ? defaults : null}
            scopeLabel={editing ? editing.title : null}
            patch={patch}
          />
        </div>
      </div>
    </main>
  );
}

function openSettings(): void {
  void browser.runtime.openOptionsPage();
  window.close();
}

function Header() {
  return (
    <header className="flex items-center gap-3 border-b border-hairline-soft px-5 py-4">
      <img
        src="/icon/white-icon.png"
        alt=""
        width={26}
        height={26}
        className="shrink-0"
        style={{ imageRendering: 'auto' }}
      />
      <h1 className="min-w-0 flex-1 text-[length:var(--text-title)] leading-none font-semibold tracking-[-0.021em]">
        Crunchyroll Auto Skip
      </h1>
      <button type="button" className="icon-button" aria-label="Open settings" onClick={openSettings}>
        <SlidersIcon />
      </button>
    </header>
  );
}

function SlidersIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" fill="none">
      <path d="M1 5.5h16M1 12.5h16" stroke="currentColor" strokeWidth="1.3" />
      <path d="M6 2.5v6M12.5 9.5v6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function Paused() {
  return (
    <p className="flex items-center gap-2 border-b border-hairline-soft bg-ink-sunken px-5 py-3 text-[length:var(--text-note)] leading-none">
      <span className="dot" aria-hidden="true" />
      <span className="text-paper-dim">Off everywhere.</span>
      <button type="button" className="ghost ml-auto" onClick={openSettings}>
        Turn back on
      </button>
    </p>
  );
}

function ScopeRail({
  show,
  scope,
  custom,
  onScope,
}: {
  show: SeriesRef;
  scope: Scope;
  custom: boolean;
  onScope: (scope: Scope) => void;
}) {
  const move = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowRight') onScope('show');
    else if (event.key === 'ArrowLeft') onScope('all');
    else return;
    event.preventDefault();
    const next = event.currentTarget.querySelector<HTMLButtonElement>(
      `#cras-tab-${event.key === 'ArrowRight' ? 'show' : 'all'}`,
    );
    next?.focus();
  };

  return (
    <div className="px-5 pt-4 pb-1">
      <div
        role="tablist"
        aria-label="Which series these rules apply to"
        className="rail"
        data-scope={scope}
        onKeyDown={move}
      >
        <span className="rail-indicator" aria-hidden="true" />
        <button
          type="button"
          role="tab"
          id="cras-tab-all"
          aria-selected={scope === 'all'}
          aria-controls="cras-scope-panel"
          tabIndex={scope === 'all' ? 0 : -1}
          className="rail-tab"
          onClick={() => onScope('all')}
        >
          All Series
        </button>
        <button
          type="button"
          role="tab"
          id="cras-tab-show"
          aria-selected={scope === 'show'}
          aria-controls="cras-scope-panel"
          tabIndex={scope === 'show' ? 0 : -1}
          className="rail-tab"
          title={show.title}
          onClick={() => onScope('show')}
        >
          <span className="truncate">{show.title}</span>
          {custom && <span className="dot" aria-hidden="true" />}
        </button>
      </div>
    </div>
  );
}

function ScopeNote() {
  return (
    <p className="px-5 pt-2.5 pb-0.5 text-[length:var(--text-note)] leading-none text-paper-faint">
      Same as All Series until you change it.
    </p>
  );
}
