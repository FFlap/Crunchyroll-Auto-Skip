import {
  assertExtensionLoaded,
  clickToggle,
  DEFAULT_SETTINGS,
  launch,
  readSettings,
  runCases,
  showRules,
  stubCrunchyrollTabs,
  writeSettings,
} from './harness.mjs';

const log = (...a) => console.log('   ', ...a);

const { context, extensionId: extId } = await launch();
const page = context.pages()[0] ?? (await context.newPage());

const ONE_PIECE = { id: 'GRMG8ZQZR', title: 'One Piece' };
const SOLO = { id: 'GDKHZEJ0K', title: 'Solo Leveling' };
const DEFAULTS = DEFAULT_SETTINGS;

const read = () => readSettings(page);
const write = (settings) => writeSettings(page, settings);
const watching = (...series) => stubCrunchyrollTabs(page, series);

async function reset(settings = DEFAULTS) {
  await page.goto(`chrome-extension://${extId}/options.html`, { waitUntil: 'domcontentloaded' });
  await write(settings);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('.page')?.style.opacity === '1');
}

const toggle = (name, options) => clickToggle(page, name, options);

const combo = () => page.locator('input[role="combobox"]');
const options = () => page.locator('.combo-option');

async function pickShow(text) {
  await combo().click();
  await combo().fill(text);
  await page.waitForTimeout(200);
  await combo().press('Enter');
  await page.waitForTimeout(300);
}

const CASES = [];
const test = (name, fn) => CASES.push({ name, fn });

test('the master switch turns the extension off everywhere, and back on', async () => {
  await reset();
  await toggle('Turn Crunchyroll Auto Skip off');
  if ((await read()).enabled !== false) throw new Error('enabled should be false');
  const label = await page.locator('.master-label').textContent();
  if (label.trim() !== 'Off') throw new Error(`the master switch reads "${label}"`);

  await toggle('Turn Crunchyroll Auto Skip on');
  if ((await read()).enabled !== true) throw new Error('enabled should be true again');
  log('enabled: true -> false -> true, with the label following');
});

test('the rules are inert while the extension is off', async () => {
  await reset({ ...DEFAULTS, enabled: false });
  await toggle('Skip the intro', { timeout: 1500 }).catch(() => {});
  if ((await read()).skipIntro !== true) throw new Error('an inert toggle still changed storage');
  log('rules ignored while off');
});

for (const [label, field] of [
  ['Skip the recap', 'skipRecap'],
  ['Skip the intro', 'skipIntro'],
  ['Skip the credits', 'skipOutro'],
]) {
  test(`the Everywhere "${label}" switch writes to storage`, async () => {
    await reset();
    await toggle(label);
    if ((await read())[field] !== false) throw new Error(`${field} should be false`);
    await toggle(label);
    if ((await read())[field] !== true) throw new Error(`${field} should be true again`);
    log(`${field}: true -> false -> true`);
  });
}

test('a picked show gets the countdown preview too', async () => {
  await reset({ ...DEFAULTS, shows: { [ONE_PIECE.id]: showRules('One Piece', {}) } });
  if ((await page.locator('.pill').count()) !== 1) throw new Error('expected one preview');
  await pickShow('One Piece');
  if ((await page.locator('.pill').count()) !== 2) {
    throw new Error('the show section has no preview of its own');
  }
  log('preview shown for Everywhere and for the picked show');
});

test('the Everywhere delay writes to storage', async () => {
  await reset();
  const slider = page.locator('.delay input[type="range"]').first();
  await slider.focus();
  await slider.press('Home');
  if ((await read()).delaySeconds !== 0) throw new Error('Home should give 0 (instant)');
  await slider.press('End');
  if ((await read()).delaySeconds !== 10) throw new Error('End should give 10');
  log('delaySeconds: 0 (instant) to 10');
});

test('the picker lists every saved show by name alone', async () => {
  await reset({
    ...DEFAULTS,
    shows: {
      [SOLO.id]: showRules('Solo Leveling', { delaySeconds: 1.5 }, 30),
      [ONE_PIECE.id]: showRules('One Piece', { skipRecap: false, delaySeconds: 0 }, 20),
    },
  });
  await combo().click();
  const labels = (await options().allTextContents()).map((text) => text.trim());
  if (labels.join('|') !== 'One Piece|Solo Leveling') {
    throw new Error(`unexpected list: ${JSON.stringify(labels)}`);
  }
  log(`options: ${labels.join(' | ')}`);
});

test('typing filters the list and Enter takes the match', async () => {
  await reset({
    ...DEFAULTS,
    shows: {
      [SOLO.id]: showRules('Solo Leveling', {}, 30),
      [ONE_PIECE.id]: showRules('One Piece', {}, 20),
    },
  });
  await combo().click();
  await combo().fill('lev');
  await page.waitForTimeout(200);
  const labels = (await options().allTextContents()).map((text) => text.trim());
  if (labels.join('|') !== 'Solo Leveling') throw new Error(`filtered to ${JSON.stringify(labels)}`);

  await combo().press('Enter');
  await page.waitForTimeout(200);
  if ((await combo().inputValue()) !== 'Solo Leveling') {
    throw new Error(`field reads "${await combo().inputValue()}"`);
  }
  log('typed "lev" -> Solo Leveling');
});

test('picking a show lets go of the text box', async () => {
  await reset({
    ...DEFAULTS,
    shows: {
      [ONE_PIECE.id]: showRules('One Piece', {}, 20),
      [SOLO.id]: showRules('Solo Leveling', {}, 10),
    },
  });
  await pickShow('One Piece');

  const state = await page.evaluate(() => {
    const input = document.querySelector('input[role="combobox"]');
    return {
      focused: document.activeElement === input,
      highlighted: input.selectionStart !== input.selectionEnd,
      value: input.value,
      open: input.getAttribute('aria-expanded'),
    };
  });
  if (state.focused) throw new Error('the field kept focus after the pick');
  if (state.highlighted) throw new Error('the text is still selected after the pick');
  if (state.open !== 'false') throw new Error('the list stayed open');
  if (state.value !== 'One Piece') throw new Error(`field reads "${state.value}"`);
  log('field released, nothing highlighted, list closed');
});

test('a pick made with the mouse also lets go of the text box', async () => {
  await reset({ ...DEFAULTS, shows: { [ONE_PIECE.id]: showRules('One Piece', {}) } });
  await combo().click();
  await page.locator('.combo-option').first().click();
  await page.waitForTimeout(300);

  const state = await page.evaluate(() => {
    const input = document.querySelector('input[role="combobox"]');
    return {
      focused: document.activeElement === input,
      highlighted: input.selectionStart !== input.selectionEnd,
      value: input.value,
    };
  });
  if (state.focused) throw new Error('the field kept focus after the click');
  if (state.highlighted) throw new Error('the text is still selected after the click');
  if (state.value !== 'One Piece') throw new Error(`field reads "${state.value}"`);
  log('clicked pick releases the field too');
});

test('Escape puts the show that was there back', async () => {
  await reset({ ...DEFAULTS, shows: { [ONE_PIECE.id]: showRules('One Piece', {}) } });
  await pickShow('One Piece');
  await combo().click();
  await combo().fill('zzz');
  await page.waitForTimeout(200);
  if ((await page.locator('.combo-empty').count()) !== 1) throw new Error('no empty message');
  await combo().press('Escape');
  await page.waitForTimeout(200);
  if ((await combo().inputValue()) !== 'One Piece') {
    throw new Error(`field reads "${await combo().inputValue()}"`);
  }
  log('unmatched text discarded on Escape');
});

test('the picker starts empty, with no show being edited', async () => {
  await reset({
    ...DEFAULTS,
    shows: {
      [ONE_PIECE.id]: showRules('One Piece', {}, 10),
      [SOLO.id]: showRules('Solo Leveling', {}, 99),
    },
  });
  if ((await combo().inputValue()) !== '') {
    throw new Error(`opened on "${await combo().inputValue()}"`);
  }
  if ((await page.locator('.rules').count()) !== 1) {
    throw new Error('a show\u2019s rules are on screen before one is picked');
  }
  log('no show selected on arrival');
});

test('choosing a show from the picker edits that show alone', async () => {
  await reset({
    ...DEFAULTS,
    shows: {
      [ONE_PIECE.id]: showRules('One Piece', {}, 20),
      [SOLO.id]: showRules('Solo Leveling', {}, 10),
    },
  });
  await pickShow('Solo Leveling');
  await toggle('Skip the credits on Solo Leveling');

  const after = await read();
  if (after.skipOutro !== true) throw new Error('the Everywhere rules changed too');
  if (after.shows[SOLO.id].skipOutro !== false) throw new Error('the show rule did not change');
  if (after.shows[ONE_PIECE.id].skipOutro !== true) throw new Error('the other show changed');
  log('Solo Leveling: skipOutro false; Everywhere and One Piece untouched');
});

test('a show open in a tab can be given rules before it has any', async () => {
  await watching(SOLO);
  await reset();
  await combo().click();
  const labels = (await options().allTextContents()).map((text) => text.trim());
  if (!labels.includes('Solo Leveling')) {
    throw new Error(`the watched show is missing: ${JSON.stringify(labels)}`);
  }

  await pickShow('Solo Leveling');
  await toggle('Skip the intro on Solo Leveling');

  const show = (await read()).shows[SOLO.id];
  if (!show || show.skipIntro !== false) throw new Error(`no rules written: ${JSON.stringify(show)}`);
  if (show.title !== 'Solo Leveling') throw new Error(`wrong title: ${show.title}`);
  log('picked the show playing in another tab and forked its rules');
});

test('the trash button clears a show\u2019s settings and keeps it on screen', async () => {
  await reset({
    ...DEFAULTS,
    shows: { [ONE_PIECE.id]: showRules('One Piece', { skipIntro: false }) },
  });
  await pickShow('One Piece');
  await page.click('button[aria-label="Delete the settings for One Piece"]');
  await page.waitForTimeout(300);

  if ((await read()).shows[ONE_PIECE.id]) throw new Error('the override survived');
  if ((await combo().inputValue()) !== 'One Piece') throw new Error('the show was deselected');
  const intro = await page.locator('input[aria-label="Skip the intro on One Piece"]').isChecked();
  if (!intro) throw new Error('the controls did not fall back to the defaults');
  log('settings deleted, One Piece still selected and following Everywhere');
});

test('with nothing saved the page explains where shows come from', async () => {
  await watching();
  await reset();
  const empty = await page.locator('.empty').textContent();
  if (!empty.includes('No series has its own settings yet')) throw new Error(`empty state: ${empty}`);
  log(`empty state: "${empty.trim().slice(0, 48)}…"`);
});

test('a change made in the popup shows up here without a reload', async () => {
  await reset({ ...DEFAULTS, shows: { [ONE_PIECE.id]: showRules('One Piece', {}) } });
  await write({ ...DEFAULTS, skipRecap: false, shows: { [ONE_PIECE.id]: showRules('One Piece', {}) } });
  await page.waitForFunction(
    () => !document.querySelector('input[aria-label="Skip the recap"]').checked,
    undefined,
    { timeout: 4000 },
  );
  log('storage change picked up live');
});

await assertExtensionLoaded(context, extId);
await runCases(CASES, { label: 'options', page, shots: 'fail-options' });
await context.close();
