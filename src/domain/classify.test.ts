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

  it('ignores the preview segment Crunchyroll also marks up', () => {
    expect(classifyLabel('Skip Preview')).toBeNull();
  });

  it('ignores absurdly long text, which is never a button label', () => {
    expect(classifyLabel(`Skip Intro ${'x'.repeat(80)}`)).toBeNull();
  });

  it('handles the localised labels the player ships', () => {
    expect(classifyLabel('Saltar intro')).toBe('intro');
    expect(classifyLabel('Saltar resumen')).toBe('recap');
    expect(classifyLabel('Pular abertura')).toBe('intro');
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
});

describe('isSegmentEnabled', () => {
  const settings = { skipRecap: true, skipIntro: false, skipOutro: true };

  it('maps each kind to its own toggle', () => {
    expect(isSegmentEnabled('recap', settings)).toBe(true);
    expect(isSegmentEnabled('intro', settings)).toBe(false);
    expect(isSegmentEnabled('outro', settings)).toBe(true);
  });
});
