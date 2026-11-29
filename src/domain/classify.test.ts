import { describe, expect, it } from 'vitest';
import { classifyLabel, classifyTokens, isSegmentEnabled, normaliseLabel } from './classify';

describe('normaliseLabel', () => {
  it('collapses the separators Crunchyroll uses in test ids', () => {
    expect(normaliseLabel('  Skip   Intro ')).toBe('skip intro');
    expect(normaliseLabel('skip-intro-button')).toBe('skip intro button');
    expect(normaliseLabel('skip_credits')).toBe('skip credits');
    expect(normaliseLabel('skipRecap')).toBe('skip recap');
  });

  it('is safe on empty input', () => {
    expect(normaliseLabel(null)).toBe('');
    expect(normaliseLabel(undefined)).toBe('');
  });
});

describe('classifyLabel', () => {
  it.each([
    ['Skip Intro', 'intro'],
    ['SKIP INTRO', 'intro'],
    ['  skip   intro  ', 'intro'],
    ['Skip Opening', 'intro'],
    ['Skip Recap', 'recap'],
    ['Skip Outro', 'outro'],
    ['Skip Ending', 'outro'],
    ['Skip Credits', 'outro'],
  ] as const)('reads %s as %s', (label, kind) => {
    expect(classifyLabel(label)).toBe(kind);
  });

  it.each([
    'Next Episode',
    'Skip to next episode',
    'Skip Ad',
    'Skip Ads',
    'Play',
    'Sign in to continue',
    'Go Premium',
    '',
  ])('refuses to treat %s as a skip control', (label) => {
    expect(classifyLabel(label)).toBeNull();
  });

  it('reads the next-episode preview at the end of an episode', () => {
    expect(classifyLabel('Skip Preview')).toBe('preview');
    expect(classifyLabel('Saltar avance')).toBe('preview');
  });

  it('reads the bare Skip on a Crunchyroll promo as an ad', () => {
    expect(classifyLabel('Skip')).toBe('promo');
    expect(classifyLabel('  SKIP ')).toBe('promo');
    expect(classifyLabel('Saltar')).toBe('promo');
  });

  it('does not mistake recap wording for a preview', () => {
    expect(classifyLabel('Skip Previously On')).toBe('recap');
  });

  it('ignores absurdly long text, which is never a button label', () => {
    expect(classifyLabel(`Skip Intro ${'x'.repeat(80)}`)).toBeNull();
  });

  it('handles the localised labels the player ships', () => {
    expect(classifyLabel('Saltar intro')).toBe('intro');
    expect(classifyLabel('Saltar resumen')).toBe('recap');
    expect(classifyLabel('Pular abertura')).toBe('intro');
  });

  it.each([
    ['オープニングをスキップ', 'intro'],
    ['エンディングをスキップ', 'outro'],
    ['予告をスキップ', 'preview'],
    ['Salta sigla', 'intro'],
    ['Salta sigla finale', 'outro'],
    ['Salta anteprima', 'preview'],
    ['Abspann überspringen', 'outro'],
    ['Rückblick überspringen', 'recap'],
    ['Passer le générique de fin', 'outro'],
    ['Passer le récap', 'recap'],
    ['Salta', 'promo'],
  ] as const)('reads the translated label %s as %s', (label, kind) => {
    expect(classifyLabel(label)).toBe(kind);
  });
});

describe('classifyTokens', () => {
  it('names the segment from class names and test ids', () => {
    expect(classifyTokens(['btn skip-intro', '', ''])).toBe('intro');
    expect(classifyTokens(['', 'skip_credits_button', ''])).toBe('outro');
    expect(classifyTokens(['', '', 'skipRecap'])).toBe('recap');
  });

  it('does not fire on unrelated markup', () => {
    expect(classifyTokens(['playable-card-mini', 'episode-card', 'ep-1'])).toBeNull();
    expect(classifyTokens(['skip-ad-button', '', ''])).toBeNull();
    expect(classifyTokens([null, undefined, ''])).toBeNull();
  });

  it('never lets a shared icon token rename a labelled skip control', () => {
    // The player puts data-testid="skip-intro-icon" on every skip pill.
    expect(classifyTokens(['', 'skip-intro-icon', ''], 'Skip')).toBeNull();
    expect(classifyTokens(['', 'skip-intro-icon', ''], 'Skip Ad')).toBeNull();
    expect(classifyTokens(['', 'skip-intro-icon', ''], '')).toBe('intro');
  });
});

describe('isSegmentEnabled', () => {
  const settings = {
    skipRecap: true,
    skipIntro: false,
    skipOutro: true,
    skipPreview: false,
    skipPromo: true,
  };

  it('maps each kind to its own toggle', () => {
    expect(isSegmentEnabled('recap', settings)).toBe(true);
    expect(isSegmentEnabled('intro', settings)).toBe(false);
    expect(isSegmentEnabled('outro', settings)).toBe(true);
    expect(isSegmentEnabled('preview', settings)).toBe(false);
    expect(isSegmentEnabled('promo', settings)).toBe(true);
  });
});
