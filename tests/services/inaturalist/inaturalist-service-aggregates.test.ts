/**
 * @fileoverview Tests for the wave-2 INaturalistService methods —
 * getSpeciesCounts, getHistogram, getLeaderboard, getSimilarSpecies, and
 * getTaxon: each hits the expected endpoint path with the allowed parameter
 * set, and getTaxon is served from the six-hour TTL cache on a repeat id.
 * The network boundary is faked with `createFetchMock`.
 * @module tests/services/inaturalist/inaturalist-service-aggregates.test
 */

import { createFetchMock, createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { INaturalistService } from '@/services/inaturalist/inaturalist-service.js';
import { rawLeaderboardEntry, rawTaxonCount, rawTaxonDocument } from '../../helpers/fixtures.js';

function newService(): INaturalistService {
  return new INaturalistService({
    userAgent: 'inaturalist-mcp-server/test (+https://example.test)',
    minRequestIntervalMs: 0,
    maxConcurrentRequests: 4,
    dailyRequestBudget: 1000,
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('getSpeciesCounts', () => {
  it('sends exact species rank without substituting an equal-level band, omitting empty arrays', async () => {
    const http = createFetchMock([
      {
        match: /api\.inaturalist\.org/,
        respond: () => Response.json({ total_results: 0, results: [] }),
      },
    ]);
    http.install();
    try {
      await newService().getSpeciesCounts(
        { page: 1, per_page: 25, rank: 'species', csi: [], month: [] },
        createMockContext(),
      );
      expect(http.calls[0]?.request.url).toBe(
        'https://api.inaturalist.org/v1/observations/species_counts?page=1&per_page=25&rank=species',
      );
    } finally {
      http.restore();
    }
  });
  it('hits observations/species_counts with the allowed parameter set', async () => {
    const http = createFetchMock([
      {
        match: /\/observations\/species_counts/,
        respond: () =>
          Response.json({ total_results: 1, results: [rawTaxonCount({ count: 4200 })] }),
      },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();

      const { total, species } = await service.getSpeciesCounts(
        { place_id: 1, quality_grade: ['research'], captive: false, per_page: 25, page: 1 },
        ctx,
      );

      expect(total).toBe(1);
      expect(species).toEqual([
        expect.objectContaining({ taxon_id: 48662, observation_count: 4200 }),
      ]);
      expect(http.calls[0]?.request.url).toContain('/observations/species_counts');
    } finally {
      http.restore();
    }
  });

  it('filters out a row whose taxon carries no numeric id, keeping the reported total intact', async () => {
    const http = createFetchMock([
      {
        match: /\/observations\/species_counts/,
        respond: () =>
          Response.json({
            total_results: 500,
            results: [rawTaxonCount(), { count: 1, taxon: {} }],
          }),
      },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();

      const { total, species } = await service.getSpeciesCounts({ per_page: 25, page: 1 }, ctx);

      expect(species).toHaveLength(1);
      expect(total).toBe(500);
    } finally {
      http.restore();
    }
  });

  it('numbers rows absolutely from the page offset — page 3 at 3 per page is 7, 8, 9', async () => {
    const http = createFetchMock([
      {
        match: /\/observations\/species_counts/,
        respond: () =>
          Response.json({
            total_results: 99_891,
            results: [
              rawTaxonCount({ count: 314_499 }),
              rawTaxonCount({ count: 309_869 }),
              rawTaxonCount({ count: 289_232 }),
            ],
          }),
      },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();

      const { species } = await service.getSpeciesCounts(
        { place_id: 1, page: 3, per_page: 3 },
        ctx,
      );

      expect(species.map((row) => row.position)).toEqual([7, 8, 9]);
      // `rank` stays the taxonomic rank; the ranking position is its own field.
      expect(species.every((row) => row.rank === 'species')).toBe(true);
    } finally {
      http.restore();
    }
  });

  it('numbers page 1 from 1', async () => {
    const http = createFetchMock([
      {
        match: /\/observations\/species_counts/,
        respond: () =>
          Response.json({
            total_results: 3,
            results: [rawTaxonCount(), rawTaxonCount(), rawTaxonCount()],
          }),
      },
    ]);
    http.install();
    try {
      const { species } = await newService().getSpeciesCounts(
        { page: 1, per_page: 25 },
        createMockContext(),
      );

      expect(species.map((row) => row.position)).toEqual([1, 2, 3]);
    } finally {
      http.restore();
    }
  });

  it('leaves a gap where a taxonless row was dropped, rather than renumbering the rest', async () => {
    const http = createFetchMock([
      {
        match: /\/observations\/species_counts/,
        respond: () =>
          Response.json({
            total_results: 500,
            results: [rawTaxonCount(), { count: 5, taxon: {} }, rawTaxonCount(), rawTaxonCount()],
          }),
      },
    ]);
    http.install();
    try {
      const { species } = await newService().getSpeciesCounts(
        { page: 2, per_page: 4 },
        createMockContext(),
      );

      expect(species.map((row) => row.position)).toEqual([5, 7, 8]);
    } finally {
      http.restore();
    }
  });
});

describe('getHistogram', () => {
  it('separates observer/project histogram cache identities and reuses identical queries', async () => {
    const http = createFetchMock([
      {
        match: /api\.inaturalist\.org/,
        respond: (request) => {
          const query = new URL(request.url).searchParams;
          return Response.json({
            results: {
              year: { '2026': query.has('project_id') ? 4 : query.get('user_id') === '1' ? 2 : 3 },
            },
          });
        },
      },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();
      expect(await service.getHistogram({ interval: 'year', user_id: 1 }, ctx)).toEqual([
        { key: '2026', count: 2 },
      ]);
      expect(await service.getHistogram({ interval: 'year', user_id: 477 }, ctx)).toEqual([
        { key: '2026', count: 3 },
      ]);
      expect(await service.getHistogram({ interval: 'year', project_id: 185897 }, ctx)).toEqual([
        { key: '2026', count: 4 },
      ]);
      expect(await service.getHistogram({ interval: 'year', user_id: 1 }, ctx)).toEqual([
        { key: '2026', count: 2 },
      ]);
      expect(http.calls).toHaveLength(3);
    } finally {
      http.restore();
    }
  });
  it('hits observations/histogram and returns the ordered buckets for the requested interval', async () => {
    const http = createFetchMock([
      {
        match: /\/observations\/histogram/,
        respond: () => Response.json({ results: { month_of_year: { '2': 5, '1': 0 } } }),
      },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();

      const buckets = await service.getHistogram(
        { taxon_id: 48662, interval: 'month_of_year' },
        ctx,
      );

      expect(buckets).toEqual([
        { key: '1', count: 0 },
        { key: '2', count: 5 },
      ]);
      expect(http.calls[0]?.request.url).toContain('/observations/histogram');
    } finally {
      http.restore();
    }
  });
});

describe('observer/project aggregate service contracts', () => {
  for (const endpoint of ['histogram', 'observers', 'identifiers'] as const) {
    it.each([{ user_id: 1 }, { user_login: 'kueda' }, { project_id: 185897 }])(
      `forwards every observer/project selector to ${endpoint}: %j`,
      async (filter) => {
        const http = createFetchMock([
          {
            match: /api\.inaturalist\.org/,
            respond: () =>
              Response.json({
                total_results: 0,
                results: endpoint === 'histogram' ? { year: {} } : [],
              }),
          },
        ]);
        http.install();
        try {
          const service = newService();
          const ctx = createMockContext();
          if (endpoint === 'histogram')
            await service.getHistogram({ interval: 'year', ...filter }, ctx);
          else await service.getLeaderboard(endpoint, { page: 1, per_page: 25, ...filter }, ctx);
          const url = new URL(http.calls[0]!.request.url);
          expect(url.pathname).toBe(`/v1/observations/${endpoint}`);
          for (const [key, value] of Object.entries(filter))
            expect(url.searchParams.get(key)).toBe(String(value));
        } finally {
          http.restore();
        }
      },
    );

    it.each([
      [{ user_id: 999999999 }, 'Unknown user_id 999999999', 'unknown_user'],
      [{ user_login: 'missing-user' }, 'Unknown user_id missing-user', 'unknown_user'],
      [{ project_id: 999999999 }, 'Unknown project_id: [999999999]', 'unknown_project_id'],
    ] as const)(
      `maps nonretryable 422 selectors on ${endpoint}: %j`,
      async (filter, message, reason) => {
        const http = createFetchMock([
          {
            match: () => true,
            respond: () => Response.json({ error: message, status: 422 }, { status: 422 }),
          },
        ]);
        http.install();
        try {
          const service = newService();
          const ctx = createMockContext();
          const result =
            endpoint === 'histogram'
              ? service.getHistogram({ interval: 'year', ...filter }, ctx)
              : service.getLeaderboard(endpoint, { page: 1, per_page: 25, ...filter }, ctx);
          await expect(result).rejects.toMatchObject({ data: { reason, retryable: false } });
          expect(http.calls).toHaveLength(1);
        } finally {
          http.restore();
        }
      },
    );
  }
});

describe('getLeaderboard', () => {
  it('routes "observers" to observations/observers and offsets rank by the page', async () => {
    const http = createFetchMock([
      {
        match: /\/observations\/observers/,
        respond: () =>
          Response.json({
            total_results: 1000,
            results: [
              rawLeaderboardEntry({ observation_count: 50, species_count: 10 }),
              rawLeaderboardEntry({ observation_count: 40, species_count: 8 }),
            ],
          }),
      },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();

      const { total, entries } = await service.getLeaderboard(
        'observers',
        { page: 3, per_page: 100, quality_grade: ['research'] },
        ctx,
      );

      expect(total).toBe(1000);
      // page 3 at 100/page starts at absolute rank 201.
      expect(entries.map((e) => e.rank)).toEqual([201, 202]);
      expect(entries[0]).toMatchObject({ count: 50, species_count: 10 });
      expect(http.calls[0]?.request.url).toContain('/observations/observers');
    } finally {
      http.restore();
    }
  });

  it('routes "identifiers" to observations/identifiers with no species_count on the rows', async () => {
    const http = createFetchMock([
      {
        match: /\/observations\/identifiers/,
        respond: () =>
          Response.json({
            total_results: 10,
            results: [
              rawLeaderboardEntry({ observation_count: null, species_count: null, count: 30 }),
            ],
          }),
      },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();

      const { entries } = await service.getLeaderboard(
        'identifiers',
        { page: 1, per_page: 25 },
        ctx,
      );

      expect(entries).toEqual([{ rank: 1, login: 'top_observer', count: 30 }]);
      expect(http.calls[0]?.request.url).toContain('/observations/identifiers');
    } finally {
      http.restore();
    }
  });
});

describe('getSimilarSpecies', () => {
  it('hits identifications/similar_species and projects the confusion set', async () => {
    const http = createFetchMock([
      {
        match: /\/identifications\/similar_species/,
        respond: () =>
          Response.json({ total_results: 24, results: [rawTaxonCount({ count: 12 })] }),
      },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();

      const { total, similar } = await service.getSimilarSpecies({ taxon_id: 48662 }, ctx);

      expect(total).toBe(24);
      expect(similar).toEqual([expect.objectContaining({ misidentification_count: 12 })]);
      expect(http.calls[0]?.request.url).toContain('/identifications/similar_species');
    } finally {
      http.restore();
    }
  });
});

describe('getTaxon', () => {
  it('hits /taxa/{id} and returns the projected document', async () => {
    const http = createFetchMock([
      { match: /\/taxa\/48662/, respond: () => Response.json({ results: [rawTaxonDocument()] }) },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();

      const doc = await service.getTaxon(48662, ctx);

      expect(doc).toMatchObject({ id: 48662, name: 'Danaus plexippus' });
      expect(http.calls[0]?.request.url).toContain('/taxa/48662');
    } finally {
      http.restore();
    }
  });

  it('returns null when upstream answers an empty results array for that id', async () => {
    const http = createFetchMock([
      { match: /\/taxa\/999999999/, respond: () => Response.json({ results: [] }) },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();

      await expect(service.getTaxon(999_999_999, ctx)).resolves.toBeNull();
    } finally {
      http.restore();
    }
  });

  it('serves a repeat call from the six-hour TTL cache without a second fetch', async () => {
    const http = createFetchMock([
      { match: /\/taxa\/48662/, respond: () => Response.json({ results: [rawTaxonDocument()] }) },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();

      await service.getTaxon(48662, ctx);
      await service.getTaxon(48662, ctx);

      expect(http.calls).toHaveLength(1);
    } finally {
      http.restore();
    }
  });

  it('expires the cached taxon once the six-hour TTL elapses, issuing a fresh fetch', async () => {
    vi.useFakeTimers();
    const http = createFetchMock([
      { match: /\/taxa\/48662/, respond: () => Response.json({ results: [rawTaxonDocument()] }) },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();

      await service.getTaxon(48662, ctx);
      // taxa is cached 6h (21,600s).
      await vi.advanceTimersByTimeAsync(21_600_000 + 1_000);
      await service.getTaxon(48662, ctx);

      expect(http.calls).toHaveLength(2);
    } finally {
      http.restore();
    }
  });
});

describe('getAnnotationSeries & popular_field_values 1h cache (#106, F5)', () => {
  it('forwards every histogram cohort filter to observations/popular_field_values and rejects interval/date_field', async () => {
    const http = createFetchMock([
      {
        match: /\/observations\/popular_field_values/,
        respond: () => Response.json({ total_results: 0, page: 1, per_page: 0, results: [] }),
      },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();

      await service.getAnnotationSeries(
        {
          taxon_id: 48662,
          place_id: 31,
          d1: '2020-01-01',
          d2: '2020-12-31',
          created_d1: '2020-01-01',
          created_d2: '2021-01-01',
          quality_grade: ['research'],
          captive: false,
          user_login: 'kueda',
          project_id: 227779,
          iconic_taxa: ['Insecta'],
          term_id: [1],
          term_value_id: [6],
        },
        ctx,
      );
      await service.getAnnotationSeries({ lat: 40.0, lng: -83.0, radius: 50, user_id: 1 }, ctx);
      await service.getAnnotationSeries(
        { nelat: 34.5, nelng: -117.5, swlat: 33.5, swlng: -118.5 },
        ctx,
      );

      expect(http.calls).toHaveLength(3);
      const firstUrl = new URL(http.calls[0]!.request.url);
      expect(firstUrl.pathname).toBe('/v1/observations/popular_field_values');
      expect(Object.fromEntries(firstUrl.searchParams)).toEqual({
        captive: 'false',
        created_d1: '2020-01-01',
        created_d2: '2021-01-01',
        d1: '2020-01-01',
        d2: '2020-12-31',
        iconic_taxa: 'Insecta',
        place_id: '31',
        project_id: '227779',
        quality_grade: 'research',
        taxon_id: '48662',
        term_id: '1',
        term_value_id: '6',
        user_login: 'kueda',
      });
      expect(Object.fromEntries(new URL(http.calls[1]!.request.url).searchParams)).toEqual({
        lat: '40',
        lng: '-83',
        radius: '50',
        user_id: '1',
      });
      expect(Object.fromEntries(new URL(http.calls[2]!.request.url).searchParams)).toEqual({
        nelat: '34.5',
        nelng: '-117.5',
        swlat: '33.5',
        swlng: '-118.5',
      });

      await expect(service.getAnnotationSeries({ interval: 'month_of_year' }, ctx)).rejects.toThrow(
        /allowlist/,
      );
      await expect(service.getAnnotationSeries({ date_field: 'observed' }, ctx)).rejects.toThrow(
        /allowlist/,
      );
    } finally {
      http.restore();
    }
  });

  it('sorts series descending by total with deterministic term_id/term_value_id tie-breaking', async () => {
    // Tied rows modeled on 04-monarch-ohio-needs-id.json plus an out-of-order larger row
    const http = createFetchMock([
      {
        match: /\/observations\/popular_field_values/,
        respond: () =>
          Response.json({
            total_results: 4,
            results: [
              {
                count: 3,
                month_of_year: { '7': 1, '8': 2 },
                controlled_attribute: { id: 1, label: 'Life Stage' },
                controlled_value: { id: 7, label: 'Egg' },
              },
              {
                count: 3,
                month_of_year: { '8': 1, '9': 2 },
                controlled_attribute: { id: 1, label: 'Life Stage' },
                controlled_value: { id: 2, label: 'Adult' },
              },
              {
                count: 10,
                month_of_year: { '8': 10 },
                controlled_attribute: { id: 17, label: 'Alive or Dead' },
                controlled_value: { id: 18, label: 'Alive' },
              },
              {
                count: 3,
                month_of_year: { '6': 1, '8': 2 },
                controlled_attribute: { id: 1, label: 'Life Stage' },
                controlled_value: { id: 6, label: 'Larva' },
              },
            ],
          }),
      },
    ]);
    http.install();
    try {
      const series = await newService().getAnnotationSeries(
        { taxon_id: 48662 },
        createMockContext(),
      );
      expect(series.map((s) => [s.total, s.term_id, s.term_value_id])).toEqual([
        [10, 17, 18],
        [3, 1, 2],
        [3, 1, 6],
        [3, 1, 7],
      ]);
    } finally {
      http.restore();
    }
  });

  it('caches observations/popular_field_values for 1 hour across both getAnnotationSeries and getObservedUsage', async () => {
    vi.useFakeTimers();
    const http = createFetchMock([
      {
        match: /\/observations\/popular_field_values/,
        respond: () =>
          Response.json({
            total_results: 1,
            results: [
              {
                count: 42,
                month_of_year: { '8': 42 },
                controlled_attribute: { id: 1, label: 'Life Stage' },
                controlled_value: { id: 6, label: 'Larva' },
              },
            ],
          }),
      },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();

      // Same cohort query hits once and serves the repeat from the 1 h cache
      await service.getAnnotationSeries({ taxon_id: 48662, place_id: 31 }, ctx);
      await service.getAnnotationSeries({ taxon_id: 48662, place_id: 31 }, ctx);
      expect(http.calls).toHaveLength(1);

      // Different cohort gets a distinct cache key
      await service.getAnnotationSeries({ taxon_id: 48662, place_id: 14 }, ctx);
      expect(http.calls).toHaveLength(2);

      // getObservedUsage shares the same 1 h TTL on observations/popular_field_values
      await service.getObservedUsage(48662, ctx);
      await service.getObservedUsage(48662, ctx);
      expect(http.calls).toHaveLength(3);

      // After 1 h (3,600s) the cache entry expires and re-fetches
      await vi.advanceTimersByTimeAsync(3_600_000 + 1_000);
      await service.getAnnotationSeries({ taxon_id: 48662, place_id: 31 }, ctx);
      expect(http.calls).toHaveLength(4);
    } finally {
      http.restore();
    }
  });

  it.each([
    [{ taxon_id: 999999999 }, 'Unknown taxon_id 999999999', 'unknown_taxon_id'],
    [{ place_id: 999999999 }, 'Unknown place_id 999999999', 'unknown_place_id'],
    [{ user_id: 999999999 }, 'Unknown user_id 999999999', 'unknown_user'],
    [{ project_id: 999999999 }, 'Unknown project_id: [999999999]', 'unknown_project_id'],
  ] as const)(
    'maps nonretryable 422 errors on getAnnotationSeries: %j',
    async (filter, message, reason) => {
      const http = createFetchMock([
        {
          match: () => true,
          respond: () => Response.json({ error: message, status: 422 }, { status: 422 }),
        },
      ]);
      http.install();
      try {
        await expect(
          newService().getAnnotationSeries(filter, createMockContext()),
        ).rejects.toMatchObject({ data: { reason, retryable: false } });
        expect(http.calls).toHaveLength(1);
      } finally {
        http.restore();
      }
    },
  );

  it.each([
    ['null', () => Response.json(null)],
    ['non-array results', () => Response.json({ results: 123 })],
  ] as const)(
    'rejects malformed popular_field_values envelope (%s) with SerializationError',
    async (_label, respond) => {
      const http = createFetchMock([{ match: () => true, respond }]);
      http.install();
      try {
        await expect(
          newService().getAnnotationSeries({ taxon_id: 48662 }, createMockContext()),
        ).rejects.toMatchObject({ code: -32070 });
      } finally {
        http.restore();
      }
    },
  );
});
