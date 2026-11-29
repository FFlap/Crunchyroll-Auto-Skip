import type { SegmentKind, SkipRules } from './types';

const NORMALISE = /[\s_\-.]+/g;
const CAMEL_BOUNDARY = /([a-z0-9])([A-Z])/g;

export function normaliseLabel(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .replace(CAMEL_BOUNDARY, '$1 $2')
    .toLowerCase()
    .replace(NORMALISE, ' ')
    .trim();
}

const DENY = [
  /\bads?\b|advert|commercial/,
  /next episode/,
  /skip to/,
  /\bsign in\b|\blog ?in\b|subscribe|premium|upgrade|maturity|continue watching/,
];

const PATTERNS: ReadonlyArray<readonly [SegmentKind, RegExp]> = [
  ['recap', /\brecap\b|previously on|\bpreviously\b|\bresumen\b|\bréca?p|\brückblick\b|\briassunto\b|あらすじ|前回/],
  ['outro', /\boutro\b|\bending\b|\bed\b|\bcredits\b|\bcr[ée]ditos\b|\bgénérique de fin\b|\babspann\b|\bsigla finale\b|\btitoli di coda\b|エンディング/],
  ['intro', /\bintro(duction)?\b|\bopening\b|\bop\b|\ba?bertura\b|\bgénérique\b|\bvorspann\b|\bsigla\b|オープニング/],
  ['preview', /\bpreview\b|\bnext time\b|\bavance\b|\bpr[ée]via\b|\bvorschau\b|\baperçu\b|\banteprima\b|予告/],
];

const SKIP_VERB = /\bskip\b|\bsaltar\b|\bsalta\b|\bpular\b|\bpasser\b|überspringen|スキップ/;
const SKIP_VERBS = new RegExp(SKIP_VERB.source, 'g');

/** True for labels of actions that must never be pressed, such as Next Episode or ads. */
export function isDeniedLabel(raw: string | null | undefined): boolean {
  const label = normaliseLabel(raw);
  return DENY.some((deny) => deny.test(label));
}

export function classifyLabel(raw: string | null | undefined): SegmentKind | null {
  const label = normaliseLabel(raw);
  if (!label || label.length > 60) return null;
  if (isDeniedLabel(label)) return null;
  if (!SKIP_VERB.test(label)) return null;

  for (const [kind, pattern] of PATTERNS) {
    if (pattern.test(label)) return kind;
  }
  // Crunchyroll labels its in-player promos with a bare "Skip".
  if (label.replace(SKIP_VERBS, '').trim() === '') return 'promo';
  return null;
}

/**
 * Falls back to class and test-id tokens for empty or translated labels. A label the
 * classifier rejects wins, because the player reuses one "skip-intro" icon on every pill.
 */
export function classifyTokens(
  tokens: readonly (string | null | undefined)[],
  label = '',
): SegmentKind | null {
  if (SKIP_VERB.test(normaliseLabel(label)) || isDeniedLabel(label)) return null;
  const joined = normaliseLabel(tokens.filter(Boolean).join(' '));
  if (!joined) return null;
  if (!/\bskip\b/.test(joined)) return null;
  if (/\bads?\b|advert/.test(joined)) return null;
  if (/next episode/.test(joined)) return null;

  for (const [kind, pattern] of PATTERNS) {
    if (pattern.test(joined)) return kind;
  }
  return null;
}

export function isSegmentEnabled(
  kind: SegmentKind,
  settings: Pick<SkipRules, 'skipRecap' | 'skipIntro' | 'skipOutro' | 'skipPreview' | 'skipPromo'>,
): boolean {
  switch (kind) {
    case 'recap':
      return settings.skipRecap;
    case 'intro':
      return settings.skipIntro;
    case 'outro':
      return settings.skipOutro;
    case 'preview':
      return settings.skipPreview;
    case 'promo':
      return settings.skipPromo;
  }
}
