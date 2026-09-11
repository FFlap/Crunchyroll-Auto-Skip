import { describe, expect, it } from 'vitest';
import { parseSeries } from './series';

const WATCH = new URL('https://www.crunchyroll.com/watch/GRVNKN9K1/nothing-happened');
const SERIES_PAGE = new URL('https://www.crunchyroll.com/series/GRMG8ZQZR/one-piece');

function page(body: string, title = 'Watch on Crunchyroll'): Document {
  const doc = document.implementation.createHTMLDocument(title);
  doc.body.innerHTML = body;
  return doc;
}

function ld(data: unknown): string {
  return `<script type="application/ld+json">${JSON.stringify(data)}</script>`;
}

const EPISODE = {
  '@type': 'TVEpisode',
  name: 'One Piece | E1131 - Nothing Happened',
  episodeNumber: 1131,
  partOfSeries: {
    '@type': 'TVSeries',
    '@id': 'https://www.crunchyroll.com/series/GRMG8ZQZR/one-piece',
    name: 'One Piece',
  },
};

describe('parseSeries', () => {
  it('reads the show a watch page belongs to from its structured data', () => {
    expect(parseSeries(page(ld([EPISODE])), WATCH)).toEqual({
      id: 'GRMG8ZQZR',
      title: 'One Piece',
    });
  });

  it('accepts structured data written as a single object', () => {
    expect(parseSeries(page(ld(EPISODE)), WATCH)?.id).toBe('GRMG8ZQZR');
  });

  it('falls back to the series link while the structured data is missing', () => {
    const doc = page(
      '<a href="/series/GZJH3DJEJ/frieren-beyond-journeys-end">Frieren: Beyond Journey&rsquo;s End</a>',
    );
    expect(parseSeries(doc, WATCH)).toEqual({
      id: 'GZJH3DJEJ',
      title: 'Frieren: Beyond Journey’s End',
    });
  });

  it('ignores a half-written structured data script rather than throwing', () => {
    const doc = page(
      `<script type="application/ld+json">{"@type":"TVEpi</script>
       <a href="/series/GRMG8ZQZR/one-piece">One Piece</a>`,
    );
    expect(parseSeries(doc, WATCH)?.id).toBe('GRMG8ZQZR');
  });

  it('collapses whitespace in a title split across lines', () => {
    const doc = page('<a href="/series/GRMG8ZQZR/one-piece">\n  One   Piece\n</a>');
    expect(parseSeries(doc, WATCH)?.title).toBe('One Piece');
  });

  it('returns nothing while a watch page is still empty', () => {
    expect(parseSeries(page(''), WATCH)).toBeNull();
  });

  it('reads the show from the series page itself', () => {
    expect(parseSeries(page('<h1>One Piece</h1>'), SERIES_PAGE)).toEqual({
      id: 'GRMG8ZQZR',
      title: 'One Piece',
    });
  });

  it('drops the "Watch" a series page leads with, in markup or structured data', () => {
    expect(parseSeries(page('<h1>Watch One Piece</h1>'), SERIES_PAGE)?.title).toBe('One Piece');

    const structured = ld({
      '@type': 'TVSeries',
      '@id': 'https://www.crunchyroll.com/series/GRMG8ZQZR/one-piece',
      name: 'Watch One Piece',
    });
    expect(parseSeries(page(structured), SERIES_PAGE)?.title).toBe('One Piece');
  });

  it('uses the document title when a series page has no heading', () => {
    const doc = page('', 'One Piece - Watch on Crunchyroll');
    expect(parseSeries(doc, SERIES_PAGE)?.title).toBe('One Piece');
  });

  it('has no opinion about the rest of Crunchyroll', () => {
    const home = new URL('https://www.crunchyroll.com/');
    expect(parseSeries(page(ld([EPISODE])), home)).toBeNull();
  });

  it('ignores a link that points somewhere other than a series', () => {
    const doc = page('<a href="/watch/GRVNKN9K2/next">Next episode</a>');
    expect(parseSeries(doc, WATCH)).toBeNull();
  });
});
