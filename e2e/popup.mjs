import { assertExtensionLoaded, launch } from './harness.mjs';

const log = (...a) => console.log('   ', ...a);

const { context, extensionId: extId } = await launch();
const page = context.pages()[0] ?? (await context.newPage());

const read = () => page.evaluate(async () => (await chrome.storage.local.get('settings')).settings);
const write = (settings) =>
  page.evaluate(async (value) => chrome.storage.local.set({ settings: value }), settings);

const DEFAULTS = {
  enabled: true,
  skipRecap: true,
  skipIntro: true,
  skipOutro: true,
  delaySeconds: 3,
};

async function reset(settings = DEFAULTS) {
  await page.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: 'domcontentloaded' });
  await write(settings);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('main')?.style.opacity === '1');
}

async function clickToggle(name, { timeout = 5000 } = {}) {
  const input = page.locator(`input[aria-label="${name}"]`);
  await input.locator('xpath=following-sibling::span[@class="rocker"]').click({ timeout });
}

const CASES = [];
const test = (name, fn) => CASES.push({ name, fn });

for (const [label, field] of [
  ['Skip the recap', 'skipRecap'],
  ['Skip the intro', 'skipIntro'],
  ['Skip the credits', 'skipOutro'],
]) {
  test(`toggling "${label}" writes to storage`, async () => {
    await reset();
    await clickToggle(label);
    const off = await read();
    if (off[field] !== false) throw new Error(`${field} should be false, got ${off[field]}`);

    await clickToggle(label);
    const on = await read();
    if (on[field] !== true) throw new Error(`${field} should be true again, got ${on[field]}`);
    log(`${field}: true -> false -> true`);
  });
}

test('the master switch writes to storage', async () => {
  await reset();
  await clickToggle('Turn Crunchyroll Auto Skip off');
  const off = await read();
  if (off.enabled !== false) throw new Error(`enabled should be false, got ${off.enabled}`);

  await clickToggle('Turn Crunchyroll Auto Skip on');
  if ((await read()).enabled !== true) throw new Error('enabled should be true again');
  log('enabled: true -> false -> true');
});

test('the toggles visibly move, not just the stored value', async () => {
  await reset();
  const knob = () =>
    page.evaluate(() => {
      const input = document.querySelector('input[aria-label="Skip the intro"]');
      const rocker = input.nextElementSibling;
      return getComputedStyle(rocker, '::after').transform;
    });
  const before = await knob();
  await clickToggle('Skip the intro');
  await page.waitForTimeout(350);
  const after = await knob();
  if (before === after) throw new Error(`knob did not move (${before})`);
  log(`knob ${before} -> ${after}`);
});

test('segment toggles are inert while the master switch is off', async () => {
  await reset({ ...DEFAULTS, enabled: false });
  await clickToggle('Skip the intro', { timeout: 1500 }).catch(() => {});
  const after = await read();
  if (after.skipIntro !== true) throw new Error('a disabled toggle still changed storage');
  log('disabled toggle ignored, as intended');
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

const results = [];
try {
  await assertExtensionLoaded(context, extId);
  console.log(`[popup] extension ${extId}\n`);

  for (const testCase of CASES) {
    console.log(`▶ ${testCase.name}`);
    const started = Date.now();
    try {
      await testCase.fn();
      console.log(`  ✓ passed (${((Date.now() - started) / 1000).toFixed(1)}s)\n`);
      results.push({ name: testCase.name, ok: true });
    } catch (error) {
      console.log(`  ✗ FAILED: ${error.message}\n`);
      await page.screenshot({ path: `e2e/fail-popup-${results.length}.png` }).catch(() => {});
      results.push({ name: testCase.name, ok: false });
    }
  }
} finally {
  console.log('='.repeat(64));
  for (const r of results) console.log(`${r.ok ? '✓' : '✗'} ${r.name}`);
  const passed = results.filter((r) => r.ok).length;
  console.log(`${passed}/${results.length} passed`);
  process.exitCode = passed === results.length ? 0 : 1;
  await context.close();
}
