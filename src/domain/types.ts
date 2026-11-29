export type SegmentKind = 'recap' | 'intro' | 'outro' | 'preview' | 'promo';

export interface SkipRules {
  skipRecap: boolean;
  skipIntro: boolean;
  skipOutro: boolean;
  skipPreview: boolean;
  skipPromo: boolean;
  /** Promos skip without waiting for the countdown. */
  promoInstant: boolean;
  delaySeconds: number;
}

export interface ActiveRules extends SkipRules {
  enabled: boolean;
}

export interface ShowRules extends SkipRules {
  title: string;
  updatedAt: number;
}

export interface Settings extends ActiveRules {
  shows: Record<string, ShowRules>;
}

export interface SeriesRef {
  id: string;
  title: string;
}

export const DEFAULT_SETTINGS: Settings = {
  enabled: true,
  skipRecap: true,
  skipIntro: true,
  skipOutro: true,
  skipPreview: true,
  skipPromo: true,
  promoInstant: true,
  delaySeconds: 3,
  shows: {},
};

export const DELAY_MIN = 0;
export const DELAY_MAX = 10;
export const DELAY_STEP = 0.5;

export const MAX_SHOWS = 200;
export const MAX_TITLE_LENGTH = 200;

export const SETTINGS_KEY = 'settings';
export const SERIES_MESSAGE = 'crunchyroll-auto-skip:series';

export interface Sighting {
  key: string;
  kind: SegmentKind;
  visible: boolean;
}

type SkipPhase = 'counting' | 'firing';

export interface CountdownView {
  key: string;
  kind: SegmentKind;
  phase: SkipPhase;
  progress: number;
  remainingMs: number;
  totalMs: number;
}

export interface TickResult {
  click: string | null;
  view: CountdownView | null;
}
