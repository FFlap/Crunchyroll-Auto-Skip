import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureLoggedIn, launch, pickProfile, skipEvents } from './harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERIES = 'GRMG8ZQZR';
const WANTED_SEASONS = [/^East Blue/, /^Impel Down/, /^Marineford/, /^Fish-Man Island/];

const log = (...a) => console.log('[harvest]', ...a);

const { context, extensionId: extId } = await launch();
const page = context.pages()[0] ?? (await context.newPage());

let auth = null;
page.on('request', (request) => {
  if (auth) return;
  if (!request.url().includes('/content/v2/')) return;
  const header = request.headers()['authorization'];
  if (header?.startsWith('Bearer ')) auth = header;
});

try {
  log('auth:', await ensureLoggedIn(page, process.env.CR_EMAIL, process.env.CR_PASS));
  await pickProfile(page, 'test');

  await page.goto(`https://www.crunchyroll.com/series/${SERIES}/one-piece`, {
    waitUntil: 'domcontentloaded',
  });
  await page.waitForTimeout(6000);
  if (!auth) throw new Error('never saw an authenticated content API request');
  log('captured bearer token');

  const api = async (url) => {
    const result = await page.evaluate(
      async ([target, token]) => {
        const response = await fetch(target, {
          credentials: 'include',
          headers: { authorization: token },
        });
        return { status: response.status, body: await response.text() };
      },
      [url, auth],
    );
    if (result.status !== 200) throw new Error(`${result.status} for ${url}`);
    return JSON.parse(result.body);
  };

  const seasons = (
    await api(
      `https://www.crunchyroll.com/content/v2/cms/series/${SERIES}/seasons?preferred_audio_language=en-US&locale=en-US`,
    )
  ).data;
  log('seasons:', seasons.length);

  const picked = seasons.filter((s) => WANTED_SEASONS.some((re) => re.test(s.title)));
  const episodes = [];
  for (const season of picked) {
    const list = (
      await api(
        `https://www.crunchyroll.com/content/v2/cms/seasons/${season.id}/episodes?preferred_audio_language=en-US&locale=en-US`,
      )
    ).data;
    log(`${season.title}: ${list.length} episodes`);
    for (const ep of list) {
      episodes.push({
        id: ep.id,
        number: ep.episode_number ?? (Number(ep.episode) || null),
        title: ep.title,
        slug: ep.slug_title,
        season: season.title,
      });
    }
  }

  log(`fetching skip markers for ${episodes.length} episodes...`);
  let withRecap = 0;
  for (const ep of episodes) {
    const events = await skipEvents(page, ep.id);
    ep.segments = events?.error
      ? {}
      : Object.fromEntries(
          ['recap', 'intro', 'credits']
            .filter((k) => events[k] && Number.isFinite(events[k].start))
            .map((k) => [k, { start: events[k].start, end: events[k].end }]),
        );
    if (ep.segments.recap) withRecap += 1;
  }

  const out = path.join(HERE, 'episodes.json');
  writeFileSync(out, `${JSON.stringify(episodes, null, 2)}\n`);
  log(`wrote ${episodes.length} episodes (${withRecap} with a recap marker) -> ${out}`);
} finally {
  await context.close();
}
