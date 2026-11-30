import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { clearShowRules, listShows, resolveRules, setRules } from '../../src/domain/settings';
import type { SeriesRef, SkipRules } from '../../src/domain/types';
import { DelayControl, Rocker, SegmentRows } from '../../src/ui/controls';
import { seriesInOpenTabs } from '../../src/ui/series-tabs';
import { useSettings } from '../../src/ui/use-settings';

const LOOK_ATTEMPTS = 4;
const LOOK_GAP_MS = 700;

export function App() {
  const { settings, loaded, update } = useSettings();
  const [watching, setWatching] = useState<SeriesRef[]>([]);
  const [selected, setSelected] = useState<SeriesRef | null>(null);

  useEffect(() => {
    let generation = 0;

    const look = async () => {
      const mine = (generation += 1);
      for (let attempt = 0; attempt < LOOK_ATTEMPTS; attempt += 1) {
        const found = await seriesInOpenTabs();
        if (mine !== generation) return;
        setWatching((current) => (sameShows(current, found) ? current : found));
        if (found.length > 0) return;
        await new Promise((resolve) => setTimeout(resolve, LOOK_GAP_MS));
      }
    };

    const start = () => void look();
    start();
    window.addEventListener('focus', start);
    return () => {
      generation += 1;
      window.removeEventListener('focus', start);
    };
  }, []);

  const shows = useMemo(() => listShows(settings), [settings]);
  const defaults = resolveRules(settings, null).rules;
  const { rules: showRules, custom } = resolveRules(settings, selected?.id);

  const patchDefaults = useCallback(
    (next: Partial<SkipRules>) => update((current) => setRules(current, null, next)),
    [update],
  );

  const patchShow = useCallback(
    (next: Partial<SkipRules>) => {
      if (!selected) return;
      update((current) => setRules(current, selected, next));
    },
    [selected, update],
  );

  const off = !settings.enabled;

  return (
    <div className="page" style={{ opacity: loaded ? 1 : 0 }}>
      <header className="masthead">
        <div className="masthead-inner">
          <img src="/icon/white-icon.png" alt="" width={30} height={30} />
          <div>
            <h1>Crunchyroll Auto Skip</h1>
            <p className="tagline">Settings</p>
          </div>
          <div className="master" data-off={off ? '' : undefined}>
            <span className="legend master-label">{off ? 'Off' : 'On'}</span>
            <Rocker
              checked={settings.enabled}
              onChange={(enabled) => update((current) => ({ ...current, enabled }))}
              label={off ? 'Turn Crunchyroll Auto Skip on' : 'Turn Crunchyroll Auto Skip off'}
            />
          </div>
        </div>
      </header>

      <main className="column">
        <div className="stack" data-off={off ? '' : undefined} inert={off}>
          <section aria-labelledby="cras-defaults-title">
            <SectionHead
              id="cras-defaults-title"
              title="All Series Settings"
              hint="What every series does, unless you give it settings of its own."
            />
            <SegmentRows className="rules" rules={defaults} patch={patchDefaults} />
            <DelayControl className="delay" rules={defaults} patch={patchDefaults} />
          </section>

          <section aria-labelledby="cras-show-title">
            <SectionHead
              id="cras-show-title"
              title="Custom Series Settings"
              hint="Pick a series to give it settings that override the ones above."
            />

            <div className="picker-row">
              <ShowPicker
                shows={shows}
                watching={watching}
                selected={selected}
                onSelect={setSelected}
              />
              {selected && custom && (
                <button
                  type="button"
                  className="icon-button"
                  data-shape="square"
                  aria-label={`Delete the settings for ${selected.title}`}
                  title={`Delete the settings for ${selected.title}`}
                  onClick={() => update((current) => clearShowRules(current, selected.id))}
                >
                  <TrashIcon />
                </button>
              )}
            </div>

            {selected ? (
              <>
                {!custom && (
                  <p className="show-state">Follows All Series until you change something here.</p>
                )}
                <SegmentRows
                  className="rules"
                  rules={showRules}
                  baseline={custom ? defaults : null}
                  scopeLabel={selected.title}
                  patch={patchShow}
                />
                <DelayControl
                  className="delay"
                  rules={showRules}
                  baseline={custom ? defaults : null}
                  scopeLabel={selected.title}
                  patch={patchShow}
                />
              </>
            ) : (
              shows.length === 0 &&
              watching.length === 0 && (
                <p className="empty">
                  No series has its own settings yet. Open an episode on Crunchyroll and it will
                  show up here.
                </p>
              )
            )}
          </section>
        </div>
      </main>
    </div>
  );
}

function sameShows(a: readonly SeriesRef[], b: readonly SeriesRef[]): boolean {
  return a.length === b.length && a.every((show, index) => show.id === b[index]?.id);
}

function SectionHead({ id, title, hint }: { id: string; title: string; hint: string }) {
  return (
    <div className="section-head">
      <h2 id={id}>{title}</h2>
      <p className="section-hint">{hint}</p>
    </div>
  );
}

function ShowPicker({
  shows,
  watching,
  selected,
  onSelect,
}: {
  shows: ReturnType<typeof listShows>;
  watching: readonly SeriesRef[];
  selected: SeriesRef | null;
  onSelect: (show: SeriesRef) => void;
}) {
  const choices = useMemo<SeriesRef[]>(() => {
    const byId = new Map<string, SeriesRef>();
    for (const show of watching) byId.set(show.id, { id: show.id, title: show.title });
    if (selected) byId.set(selected.id, selected);
    for (const show of shows) byId.set(show.id, { id: show.id, title: show.title });
    return [...byId.values()].sort((a, b) => a.title.localeCompare(b.title));
  }, [shows, watching, selected]);

  const [query, setQuery] = useState(selected?.title ?? '');
  const [open, setOpen] = useState(false);
  const [typing, setTyping] = useState(false);
  const [active, setActive] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const arriving = useRef(false);
  const picking = useRef(false);

  useEffect(() => {
    setQuery(selected?.title ?? '');
  }, [selected]);

  const needle = query.trim().toLowerCase();
  const matches =
    typing && needle
      ? choices.filter((choice) => choice.title.toLowerCase().includes(needle))
      : choices;

  useEffect(() => {
    if (open) list.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' });
  }, [active, open, matches.length]);

  const show = () => {
    const at = matches.findIndex((choice) => choice.id === selected?.id);
    setActive(at < 0 ? 0 : at);
    setOpen(true);
  };

  const dismiss = () => {
    arriving.current = false;
    setOpen(false);
    setTyping(false);
    setQuery(selected?.title ?? '');
  };

  const choose = (choice: SeriesRef) => {
    onSelect({ id: choice.id, title: choice.title });
    setQuery(choice.title);
    setOpen(false);
    setTyping(false);
    arriving.current = false;
    picking.current = true;
    field.current?.setSelectionRange(choice.title.length, choice.title.length);
    field.current?.blur();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    arriving.current = false;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) return show();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((at) => Math.min(matches.length - 1, Math.max(0, at + step)));
      return;
    }
    if (event.key === 'Enter') {
      const choice = matches[active];
      if (open && choice) {
        event.preventDefault();
        choose(choice);
      }
      return;
    }
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      dismiss();
    }
  };

  return (
    <div
      className="combo"
      onBlur={(event) => {
        if (picking.current) {
          picking.current = false;
          return;
        }
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) dismiss();
      }}
    >
      <input
        ref={field}
        type="text"
        role="combobox"
        aria-label="Series to edit"
        aria-expanded={open}
        aria-controls="cras-show-list"
        aria-autocomplete="list"
        aria-activedescendant={open && matches[active] ? `cras-show-${matches[active].id}` : undefined}
        autoComplete="off"
        spellCheck={false}
        placeholder={choices.length > 0 ? 'Type a series name…' : 'No series yet'}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setTyping(true);
          setActive(0);
          setOpen(true);
        }}
        onFocus={(event) => {
          arriving.current = true;
          show();
          event.target.select();
        }}
        onMouseUp={(event) => {
          if (!arriving.current) return;
          arriving.current = false;
          event.preventDefault();
        }}
        onClick={show}
        onKeyDown={onKeyDown}
      />
      <ChevronIcon />

      {open && (
        <ul id="cras-show-list" role="listbox" aria-label="Series" className="combo-list" ref={list}>
          {matches.length === 0 ? (
            <li className="combo-empty">No series matches that</li>
          ) : (
            matches.map((choice, index) => (
              <li
                key={choice.id}
                id={`cras-show-${choice.id}`}
                role="option"
                aria-selected={choice.id === selected?.id}
                data-active={index === active ? '' : undefined}
                className="combo-option"
                onMouseDown={(event) => {
                  event.preventDefault();
                  choose(choice);
                }}
                onMouseEnter={() => setActive(index)}
              >
                <span className="combo-title">{choice.title}</span>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}

function TrashIcon() {
  return (
    <svg width="15" height="16" viewBox="0 0 15 16" fill="none" aria-hidden="true">
      <path
        d="M1.6 3.6h11.8M5.6 1.6h3.8M3.2 3.6l.6 10.1a1 1 0 001 .9h5.4a1 1 0 001-.9l.6-10.1M6 6.4v5.2M9 6.4v5.2"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </svg>
  );
}

function ChevronIcon() {
  return (
    <svg width="10" height="7" viewBox="0 0 10 7" aria-hidden="true" fill="none">
      <path d="M1 1l4 4 4-4" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}
