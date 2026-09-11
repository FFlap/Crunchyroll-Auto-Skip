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
let page = context.pages()[0] ?? (await context.newPage());

const ONE_PIECE = { id: 'GRMG8ZQZR', title: 'One Piece' };
const DEFAULTS = DEFAULT_SETTINGS;

const read = () => readSettings(page);
const playing = (series) => stubCrunchyrollTabs(page, [series]);

async function reset(settings = DEFAULTS) {
  if (page.isClosed()) page = await context.newPage();
  await page.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: 'domcontentloaded' });
  await writeSettings(page, settings);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('main')?.style.opacity === '1');
}

const toggle = (name, options) => clickToggle(page, name, options);

const CASES = [];
const test = (name, fn) => CASES.push({ name, fn });

for (const [label, field] of [
  ['Skip the recap', 'skipRecap'],
  ['Skip the intro', 'skipIntro'],
  ['Skip the credits', 'skipOutro'],
]) {
  test(`toggling "${label}" writes to storage`, async () => {
    await reset();
    await toggle(label);
    const off = await read();
    if (off[field] !== false) throw new Error(`${field} should be false, got ${off[field]}`);

    await toggle(label);
    const on = await read();
    if (on[field] !== true) throw new Error(`${field} should be true again, got ${on[field]}`);
    log(`${field}: true -> false -> true`);
  });
}

test('the toggles visibly move, not just the stored value', async () => {
  await reset();
  const knob = () =>
    page.evaluate(() => {
      const input = document.querySelector('input[aria-label="Skip the intro"]');
      const rocker = input.nextElementSibling;
      return getComputedStyle(rocker, '::after').transform;
    });
  const before = await knob();
  await toggle('Skip the intro');
  await page.waitForTimeout(350);
  const after = await knob();
  if (before === after) throw new Error(`knob did not move (${before})`);
  log(`knob ${before} -> ${after}`);
});

test('the delay slider writes to storage', async () => {
  await reset();
  const slider = page.locator('input[type="range"]');
  await slider.focus();
  for (let i = 0; i < 4; i += 1) await slider.press('ArrowRight');
  const after = await read();
  if (after.delaySeconds !== 5) throw new Error(`expected 5, got ${after.delaySeconds}`);
  log(`delaySeconds: 3 -> ${after.delaySeconds}`);
});

test('the slider reaches both ends', async () => {
  await reset();
  const slider = page.locator('input[type="range"]');
  await slider.focus();
  await slider.press('Home');
  if ((await read()).delaySeconds !== 0) throw new Error('Home should give 0 (instant)');
  await slider.press('End');
  if ((await read()).delaySeconds !== 10) throw new Error('End should give 10');
  log('slider spans 0 (instant) to 10');
});

test('the header carries a settings button and no master switch', async () => {
  await reset();
  const settings = page.locator('button[aria-label="Open settings"]');
  if (!(await settings.isVisible())) throw new Error('no settings button in the header');
  const masters = await page.locator('input[aria-label^="Turn Crunchyroll Auto Skip"]').count();
  if (masters !== 0) throw new Error('the master switch is still in the popup');
  log('settings button present, master switch gone');
});

test('the settings button opens the settings page', async () => {
  await reset();
  const opened = context.waitForEvent('page', { timeout: 10000 });
  await page.click('button[aria-label="Open settings"]');
  const settingsPage = await opened;
  await settingsPage.waitForLoadState('domcontentloaded');
  const url = settingsPage.url();
  if (!url.endsWith('/options.html')) throw new Error(`opened ${url}`);
  await settingsPage.close();
  log(`opened ${url.split('/').pop()}`);
});

test('a popup with the extension off says so and stays inert', async () => {
  await reset({ ...DEFAULTS, enabled: false });
  const banner = page.locator('text=Off everywhere.');
  if (!(await banner.isVisible())) throw new Error('no paused banner');

  await toggle('Skip the intro', { timeout: 1500 }).catch(() => {});
  if ((await read()).skipIntro !== true) throw new Error('an inert toggle still changed storage');
  log('paused banner shown, toggles ignored');
});

test('the show in front of the popup gets its own tab in the rail', async () => {
  await playing(ONE_PIECE);
  await reset();
  await page.click('#cras-tab-show');
  await page.waitForTimeout(300);
  await toggle('Skip the intro on One Piece');

  const after = await read();
  if (after.skipIntro !== true) throw new Error('the Everywhere rules changed too');
  if (after.shows[ONE_PIECE.id].skipIntro !== false) throw new Error('the show rule did not change');
  log('One Piece: skipIntro false, Everywhere: skipIntro true');
});

test('the popup opens on the show when that show already has rules', async () => {
  await playing(ONE_PIECE);
  await reset({
    ...DEFAULTS,
    shows: { [ONE_PIECE.id]: showRules('One Piece', { skipOutro: false }) },
  });
  const selected = await page.getAttribute('#cras-tab-show', 'aria-selected');
  if (selected !== 'true') throw new Error('the popup did not open on the show');
  const outro = await page
    .locator('input[aria-label="Skip the credits on One Piece"]')
    .isChecked();
  if (outro) throw new Error("the show's own rules are not the ones shown");
  log('opened on One Piece, showing its rules');
});

test('a change on an inherited show forks all of the Everywhere rules', async () => {
  await playing(ONE_PIECE);
  await reset({ ...DEFAULTS, skipRecap: false, delaySeconds: 6 });
  await page.click('#cras-tab-show');
  await page.waitForTimeout(300);
  await toggle('Skip the intro on One Piece');

  const show = (await read()).shows[ONE_PIECE.id];
  if (!show || show.skipIntro !== false || show.skipRecap !== false || show.delaySeconds !== 6) {
    throw new Error(`the fork did not copy the defaults: ${JSON.stringify(show)}`);
  }
  log(`forked to ${JSON.stringify({ ...show, title: undefined, updatedAt: undefined })}`);
});

test('a show with its own settings shows a dot and no reset link', async () => {
  await playing(ONE_PIECE);
  await reset({
    ...DEFAULTS,
    shows: { [ONE_PIECE.id]: showRules('One Piece', { skipIntro: false }) },
  });
  if ((await page.locator('#cras-tab-show .dot').count()) !== 1) {
    throw new Error('the show tab is not marked as having its own settings');
  }
  if ((await page.locator('button.ghost').count()) !== 0) {
    throw new Error('the popup still carries a reset link');
  }
  if ((await page.locator('text=Its own rules.').count()) !== 0) {
    throw new Error('the popup still carries the "Its own rules." label');
  }
  log('dot on the tab, no reset link, no label');
});

test('switching back to Everywhere edits the defaults again', async () => {
  await playing(ONE_PIECE);
  await reset({ ...DEFAULTS, shows: { [ONE_PIECE.id]: showRules('One Piece', {}) } });
  await page.click('#cras-tab-all');
  await page.waitForTimeout(300);
  await toggle('Skip the credits');

  const after = await read();
  if (after.skipOutro !== false) throw new Error('the Everywhere rules did not change');
  if (after.shows[ONE_PIECE.id].skipOutro !== true) throw new Error('the show rules changed as well');
  log('Everywhere: skipOutro false, One Piece: skipOutro true');
});

await assertExtensionLoaded(context, extId);
await runCases(CASES, { label: 'popup', page: () => page, shots: 'fail-popup' });
await context.close();
