import { beforeEach, describe, expect, it } from 'vitest';
import { domVisibility, SkipScanner } from './scanner';
import type { VisibilityProbe } from './scanner';

const fakeVisibility: VisibilityProbe = (el) => el.dataset.visible !== 'false';

function mount(html: string) {
  document.body.innerHTML = html;
}

describe('SkipScanner', () => {
  let scanner: SkipScanner;

  beforeEach(() => {
    scanner = new SkipScanner(fakeVisibility);
    document.body.innerHTML = '';
  });

  it('finds the skip control the player actually renders', () => {
    mount('<div class="skip-button-wrapper"><button class="skip">Skip Intro</button></div>');
    const hits = scanner.scan(document);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.kind).toBe('intro');
    expect(hits[0]?.target.tagName).toBe('BUTTON');
  });

  it('still reports a mounted control that has faded out, marked not visible', () => {
    mount('<button data-visible="false">Skip Intro</button>');
    const hits = scanner.scan(document);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.visible).toBe(false);
  });

  it('marks an on-screen control visible', () => {
    mount('<button>Skip Intro</button>');
    expect(scanner.scan(document)[0]?.visible).toBe(true);
  });

  it('never reports the next-episode control', () => {
    mount('<button>Next Episode</button><button>Skip to next episode</button>');
    expect(scanner.scan(document)).toHaveLength(0);
  });

  it('does not treat a reused next-episode button as an intro because of stale tokens', () => {
    mount('<button class="skip-intro" aria-label="Next Episode"><span data-testid="skip-intro-icon"></span></button>');
    expect(scanner.scan(document)).toHaveLength(0);
  });

  it('never presses a Next Episode button that wraps a stale Skip Intro label', () => {
    mount('<button aria-label="Next episode"><span class="skip-intro">Skip Intro</span></button>');
    expect(scanner.scan(document)).toHaveLength(0);
    mount('<button aria-label="Next episode"><span class="skip-intro" tabindex="-1">Skip Intro</span></button>');
    expect(scanner.scan(document)).toHaveLength(0);
  });

  it('keeps token fallback for translated labels', () => {
    mount('<button data-testid="skip-intro-button">Passer le générique</button>');
    expect(scanner.scan(document)[0]?.kind).toBe('intro');
  });

  it('resolves an inner label up to the element that takes the click', () => {
    mount('<div role="button" id="ctl"><span class="label">Skip Recap</span></div>');
    const hits = scanner.scan(document);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.target.id).toBe('ctl');
  });

  it('reports one hit when wrapper and label both match', () => {
    mount(
      '<div class="skip-intro-wrapper" role="button" id="ctl">' +
        '<span class="skip-intro-label">Skip Intro</span></div>',
    );
    expect(scanner.scan(document)).toHaveLength(1);
  });

  it('classifies from attributes while the label is still empty', () => {
    mount('<button data-testid="skip_credits_button"></button>');
    const hits = scanner.scan(document);
    expect(hits[0]?.kind).toBe('outro');
  });

  // Markup as Crunchyroll's player renders its skip pill, icon test id included.
  const pill = (label: string) =>
    `<div id="player-container"><video></video><button aria-label="${label}" class="kat:rounded-full">` +
    `<svg data-testid="skip-intro-icon"></svg><span>${label}</span></button></div>`;

  it('reads a promo pill as an ad, not the intro its icon is named after', () => {
    mount(pill('Skip'));
    const hits = scanner.scan(document);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.kind).toBe('promo');
    expect(hits[0]?.target.tagName).toBe('BUTTON');
  });

  it.each([
    ['Skip Preview', 'preview'],
    ['Skip Credits', 'outro'],
    ['Skip Recap', 'recap'],
  ] as const)('names the %s pill from its label despite the shared icon', (label, kind) => {
    mount(pill(label));
    expect(scanner.scan(document).map((hit) => hit.kind)).toEqual([kind]);
  });

  it('ignores a bare Skip outside the video player, even under a shared app root', () => {
    mount(
      `<div id="app">${pill('Skip Intro')}` +
        '<div role="dialog" class="onboarding"><button>Skip</button></div></div>',
    );
    expect(scanner.scan(document).map((hit) => hit.kind)).toEqual(['intro']);
  });

  it.each([
    ['オープニングをスキップ', 'intro'],
    ['Salta', 'promo'],
  ] as const)('reads the translated %s pill from its label, not the shared icon', (label, kind) => {
    mount(pill(label));
    expect(scanner.scan(document).map((hit) => hit.kind)).toEqual([kind]);
  });

  it('never reads the shared intro icon as the name of an unlabelled-language pill', () => {
    mount(pill('Пропустить титры'));
    expect(scanner.scan(document)).toHaveLength(0);
  });

  it('ignores a Skip Ad pill even though its icon says intro', () => {
    mount(pill('Skip Ad'));
    expect(scanner.scan(document)).toHaveLength(0);
  });

  it('sees controls inside a shadow root', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    host.attachShadow({ mode: 'open' }).innerHTML = '<button>Skip Intro</button>';

    const hits = scanner.scan(document, 0);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.kind).toBe('intro');
  });

  it('ignores cached shadow roots once their host is removed', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    host.attachShadow({ mode: 'open' }).innerHTML = '<button>Skip Intro</button>';
    expect(scanner.scan(document, 0)).toHaveLength(1);
    host.remove();
    expect(scanner.scan(document, 100)).toHaveLength(0);
  });
});

describe('real DOM visibility', () => {
  let button: HTMLButtonElement;

  beforeEach(() => {
    mount('<div id="parent"><button>Skip Intro</button></div>');
    button = document.querySelector('button')!;
    button.getBoundingClientRect = () => ({
      top: 20, left: 20, right: 140, bottom: 60, width: 120, height: 40,
      x: 20, y: 20, toJSON: () => ({}),
    });
  });

  it('accepts an available skip control', () => {
    expect(domVisibility(button)).toBe(true);
  });

  it.each([
    'pointer-events: none', 'opacity: 0', 'visibility: collapse', 'display: none',
    'content-visibility: hidden',
  ])('rejects a control with %s', (style) => {
    button.style.cssText = style;
    expect(domVisibility(button)).toBe(false);
  });

  it.each(['hidden', 'disabled', 'aria-disabled', 'inert'])('rejects %s controls', (attribute) => {
    button.setAttribute(attribute, 'true');
    expect(domVisibility(button)).toBe(false);
  });

  it('rejects a disconnected control even if its geometry is stale', () => {
    button.remove();
    expect(domVisibility(button)).toBe(false);
  });

  it('checks ancestors beyond the former twelve-level limit', () => {
    for (let index = 0; index < 14; index += 1) {
      const wrapper = document.createElement('div');
      button.replaceWith(wrapper);
      wrapper.appendChild(button);
    }
    document.getElementById('parent')!.hidden = true;
    expect(domVisibility(button)).toBe(false);
  });

  it('checks visibility across shadow hosts', () => {
    const parent = document.getElementById('parent')!;
    parent.attachShadow({ mode: 'open' }).appendChild(button);
    parent.style.opacity = '0';
    expect(domVisibility(button)).toBe(false);
  });

  it('combines opacity from the control and its ancestors', () => {
    button.style.opacity = '0.3';
    document.getElementById('parent')!.style.opacity = '0.3';
    expect(domVisibility(button)).toBe(false);
  });
});

describe('SkipScanner appearance keys', () => {
  let scanner: SkipScanner;

  beforeEach(() => {
    scanner = new SkipScanner(fakeVisibility);
    document.body.innerHTML = '';
  });

  it('keeps the key stable for the length of one appearance', () => {
    mount('<button id="b">Skip Intro</button>');
    const first = scanner.scan(document)[0]?.key;
    const second = scanner.scan(document)[0]?.key;
    expect(first).toBeDefined();
    expect(second).toBe(first);
  });

  it('issues a new key when the same element hides and stays gone', () => {
    mount('<button id="b">Skip Intro</button>');
    const button = document.getElementById('b')!;

    const first = scanner.scan(document, 0)[0]?.key;

    button.dataset.visible = 'false';
    expect(scanner.scan(document, 100)[0]?.visible).toBe(false);

    delete button.dataset.visible;
    const second = scanner.scan(document, 5000)[0]?.key;

    expect(second).toBeDefined();
    expect(second).not.toBe(first);
  });

  it('treats a brief flicker as the same appearance', () => {
    mount('<button id="b">Skip Intro</button>');
    const button = document.getElementById('b')!;

    const first = scanner.scan(document, 0)[0]?.key;
    button.dataset.visible = 'false';
    scanner.scan(document, 100);
    delete button.dataset.visible;

    expect(scanner.scan(document, 400)[0]?.key).toBe(first);
  });

  it('gives the intro and outro of one episode different keys', () => {
    mount('<button id="b">Skip Intro</button>');
    const button = document.getElementById('b')!;
    const introKey = scanner.scan(document)[0]?.key;

    button.dataset.visible = 'false';
    scanner.scan(document, 100);

    button.textContent = 'Skip Outro';
    delete button.dataset.visible;
    const outroHit = scanner.scan(document, 200)[0];

    expect(outroHit?.kind).toBe('outro');
    expect(outroHit?.key).not.toBe(introKey);
  });

  it('re-keys when the label changes without the control ever hiding', () => {
    mount('<button id="b">Skip Intro</button>');
    const button = document.getElementById('b')!;
    const introKey = scanner.scan(document)[0]?.key;

    button.textContent = 'Skip Recap';
    const recapHit = scanner.scan(document)[0];

    expect(recapHit?.kind).toBe('recap');
    expect(recapHit?.key).not.toBe(introKey);
  });

  it('does not re-key off the stale label left behind after a fade-out', () => {
    mount('<button id="b">Skip Intro</button>');
    const button = document.getElementById('b')!;
    const key = scanner.scan(document)[0]?.key;

    button.dataset.visible = 'false';
    expect(scanner.scan(document)[0]?.key).toBe(key);
    button.textContent = 'Skip Recap';
    expect(scanner.scan(document)[0]?.key).toBe(key);
  });

  it('forgets appearance history on reset, as after an episode change', () => {
    mount('<button id="b">Skip Intro</button>');
    const before = scanner.scan(document)[0]?.key;
    scanner.reset();
    document.body.innerHTML = '<button id="b">Skip Intro</button>';
    const after = scanner.scan(document)[0]?.key;
    expect(after).toBeDefined();
    expect(after).not.toBe(before);
  });
});
