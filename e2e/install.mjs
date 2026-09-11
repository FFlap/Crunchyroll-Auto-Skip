import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { askSeries, ensureLoggedIn, launch, pickProfile, waitFor } from './harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHOWS = JSON.parse(readFileSync(path.join(HERE, 'shows.json'), 'utf8'));
const SERIES = SHOWS.find((show) => show.seriesTitle === 'One Piece');
const SERIES_URL = `https://www.crunchyroll.com/series/${SERIES.seriesId}/one-piece`;
const log = (...a) => console.log('   ', ...a);

let failure = null;
const { context, install } = await launch({ install: false });

try {
  const page = context.pages()[0] ?? (await context.newPage());
  await ensureLoggedIn(page, process.env.CR_EMAIL, process.env.CR_PASS);
  await pickProfile(page, 'test');

  console.log('\n▶ a tab open since before the install is adopted, with no reload');
  await page.goto(SERIES_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);
  log('One Piece is open in a tab, with no extension installed');

  const extensionId = await install();
  log(`installed ${extensionId} while the tab stayed exactly where it was`);

  const probe = await context.newPage();
  try {
    await probe.goto(`chrome-extension://${extensionId}/popup.html`, {
      waitUntil: 'domcontentloaded',
    });
    const answer = await waitFor(
      async () => {
        const result = await askSeries(probe);
        return result.reply?.id ? result.reply : null;
      },
      { timeout: 20000, interval: 750, label: 'the adopted tab to name its show' },
    );
    if (answer.id !== SERIES.seriesId || answer.title !== SERIES.seriesTitle) {
      throw new Error(`wrong show: ${JSON.stringify(answer)}`);
    }
    log(`the tab answered ${answer.title} (${answer.id}) without ever being reloaded`);
  } finally {
    await probe.close().catch(() => {});
  }

  console.log('  ✓ passed');
} catch (error) {
  failure = error;
  console.log(`  ✗ FAILED: ${String(error).split('\n')[0]}`);
} finally {
  await context.close();
  console.log(`\n${'='.repeat(64)}`);
  console.log(failure ? '0/1 passed' : '1/1 passed');
  process.exitCode = failure ? 1 : 0;
}
