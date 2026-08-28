export type SegmentKind = 'recap' | 'intro' | 'outro';

export interface Settings {
  enabled: boolean;
  skipRecap: boolean;
  skipIntro: boolean;
  skipOutro: boolean;
  delaySeconds: number;
}

export const DEFAULT_SETTINGS: Settings = {
  enabled: true,
  skipRecap: true,
  skipIntro: true,
  skipOutro: true,
  delaySeconds: 3,
};

export const DELAY_MIN = 0;
export const DELAY_MAX = 10;
export const DELAY_STEP = 0.5;

export const SETTINGS_KEY = 'settings';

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
