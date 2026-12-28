/**
 * @fileoverview Tests for INaturalistService's own mechanics — the parameter
 * allowlist, the base64url cache key, the response cache and its TTL, the
 * start-interval pacer, the in-flight concurrency cap, the daily request
 * budget, outbound headers, and upstream error mapping. The network boundary
 * is faked with `createFetchMock`; nothing here reaches the real API.
 * @module tests/services/inaturalist/inaturalist-service.test
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { createFetchMock, createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Endpoint, QueryParams } from '@/services/inaturalist/inaturalist-service.js';
import {
  INaturalistService,
  isNumericTaxonQuery,
} from '@/services/inaturalist/inaturalist-service.js';
import {
  rawControlledTerm,
  rawObservation,
  rawSearchResult,
  rawTaxon,
} from '../../helpers/fixtures.js';

/** Matches the private `buildUrl`/`cacheKey` methods for direct invocation in tests. */
type ServiceInternals = {
  buildUrl(spec: { endpoint: Endpoint; path?: string; params?: QueryParams }): string;
  cacheKey(spec: { endpoint: Endpoint; path?: string; params?: QueryParams }): string;
};

function internals(service: INaturalistService): ServiceInternals {
  return service as unknown as ServiceInternals;
}

function newService(
  overrides: {
    userAgent?: string;
    minRequestIntervalMs?: number;
    maxConcurrentRequests?: number;
    dailyRequestBudget?: number;
  } = {},
): INaturalistService {
  return new INaturalistService({
    userAgent: 'inaturalist-mcp-server/test (+https://example.test)',
    minRequestIntervalMs: 0,
    maxConcurrentRequests: 4,
    dailyRequestBudget: 1000,
    ...overrides,
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('project search projection', () => {
  const project = {
    id: 263462,
    title: 'City Nature Challenge 2026',
    slug: 'city-nature-challenge-2026',
    project_type: 'umbrella',
    search_parameters: [{ field: 'project_id', value: [1, 2] }],
    description: 'City <b>challenge</b>',
  };

  it('preserves scored title and slug without loading a profile or exposing HTML', async () => {
    const http = createFetchMock([
      {
        match: /\/search\?/,
        respond: () => Response.json({ results: [{ type: 'Project', score: 4, record: project }] }),
      },
    ]);
    http.install();
    try {
      const result = await newService().searchRecords(
        { q: 'City', limit: 10 },
        createMockContext(),
      );
      expect(result.candidates[0]).toMatchObject({
        kind: 'project',
        id: 263462,
        name: 'City Nature Challenge 2026',
        slug: 'city-nature-challenge-2026',
        score: 4,
      });
      expect(result.candidates[0]).not.toHaveProperty('description');
      expect(http.calls).toHaveLength(1);
      expect(result.candidates[0]).toMatchObject({
        project_type: 'umbrella',
        subproject_count: 2,
        criteria: [],
        url: 'https://www.inaturalist.org/projects/city-nature-challenge-2026',
      });
    } finally {
      http.restore();
    }
  });
});

describe('parameter allowlist', () => {
  it.each(['observations', 'observations/species_counts'] as const)(
    'keeps the assigned taxon independent and rejects the any-identification parameter on %s',
    (endpoint) => {
      const service = internals(newService());
      expect(service.buildUrl({ endpoint, params: { taxon_id: 5097 } })).toBe(
        `https://api.inaturalist.org/v1/${endpoint}?taxon_id=5097`,
      );
      expect(() => service.buildUrl({ endpoint, params: { ident_taxon_id: [5097] } })).toThrow(
        McpError,
      );
    },
  );

  it.each(['observations', 'observations/species_counts'] as const)(
    'sends every identification taxon and preserves explicit score booleans on %s',
    (endpoint) => {
      const service = internals(newService());
      for (const expected_nearby of [true, false]) {
        const params = {
          expected_nearby,
          ident_taxon_id_exclusive: [1579017, 5097],
          taxon_id: 5097,
        };
        expect(service.buildUrl({ endpoint, params })).toBe(
          `https://api.inaturalist.org/v1/${endpoint}?expected_nearby=${expected_nearby}&ident_taxon_id_exclusive=1579017%2C5097&taxon_id=5097`,
        );
      }
      expect(service.buildUrl({ endpoint, params: { ident_taxon_id_exclusive: [5097] } })).toBe(
        `https://api.inaturalist.org/v1/${endpoint}?ident_taxon_id_exclusive=5097`,
      );
      expect(
        service.buildUrl({
          endpoint,
          params: { ident_taxon_id_exclusive: [], expected_nearby: undefined, taxon_id: 5097 },
        }),
      ).toBe(`https://api.inaturalist.org/v1/${endpoint}?taxon_id=5097`);
    },
  );

  it.each([
    'observations/histogram',
    'observations/observers',
    'observations/identifiers',
    'observations/popular_field_values',
    'identifications/similar_species',
  ] as const)('rejects identification taxon and score filters on %s', (endpoint) => {
    const service = internals(newService());
    for (const params of [{ ident_taxon_id_exclusive: [5097] }, { expected_nearby: false }]) {
      expect(() => service.buildUrl({ endpoint, params })).toThrow(McpError);
    }
  });

  it('browses taxon names in ID order with rank and preserves sparse projection', async () => {
    const http = createFetchMock([
      {
        match: /api\.inaturalist\.org/,
        respond: () => Response.json({ total_results: 1, results: [{ id: 7, name: 'Example' }] }),
      },
    ]);
    http.install();
    try {
      const result = await newService().autocompleteTaxa(
        { q: 'example', rank: 'species', limit: 2, page: 2 },
        createMockContext(),
      );
      const url = new URL(http.calls[0]!.request.url);
      expect(url.pathname).toBe('/v1/taxa');
      expect(Object.fromEntries(url.searchParams)).toEqual({
        q: 'example',
        rank: 'species',
        per_page: '2',
        page: '2',
        order_by: 'id',
        order: 'asc',
      });
      expect(result.candidates).toMatchObject([{ id: 7, name: 'Example', kind: 'taxon' }]);
      expect(http.calls).toHaveLength(1);
    } finally {
      http.restore();
    }
  });
  it('keeps numeric taxon lookup on autocomplete and forwards page only on cross-kind search', async () => {
    const http = createFetchMock([
      {
        match: /api\.inaturalist\.org/,
        respond: () => Response.json({ total_results: 0, results: [] }),
      },
    ]);
    http.install();
    try {
      const service = newService();
      await service.autocompleteTaxa({ q: '48662', limit: 10, page: 2 }, createMockContext());
      await service.searchRecords(
        { q: 'monarch', sources: 'users', limit: 2, page: 2 },
        createMockContext(),
      );
      await service.autocompletePlaces('Seattle', 20, createMockContext());
      const urls = http.calls.map((call) => new URL(call.request.url));
      expect(urls[0]?.pathname).toBe('/v1/taxa/autocomplete');
      expect(urls[0]?.searchParams.has('page')).toBe(false);
      expect(urls[1]?.searchParams.get('page')).toBe('2');
      expect(urls[2]?.searchParams.get('per_page')).toBe('20');
      expect(urls[2]?.searchParams.has('page')).toBe(false);
      expect(http.calls).toHaveLength(3);
    } finally {
      http.restore();
    }
  });
  it('forwards creation bounds for histograms/search and sounds only for search', () => {
    const service = internals(newService());
    expect(
      service.buildUrl({
        endpoint: 'observations/histogram',
        params: { created_d1: '2020-05-01', created_d2: '2020-05-02' },
      }),
    ).toContain('created_d1=2020-05-01&created_d2=2020-05-02');
    for (const sounds of [true, false]) {
      expect(service.buildUrl({ endpoint: 'observations', params: { sounds } })).toContain(
        `sounds=${sounds}`,
      );
    }
    expect(
      service.buildUrl({ endpoint: 'observations', params: { sounds: undefined } }),
    ).not.toContain('sounds');
    for (const endpoint of [
      'observations/species_counts',
      'observations/observers',
      'observations/identifiers',
      'identifications/similar_species',
    ] as const) {
      expect(() => service.buildUrl({ endpoint, params: { sounds: true } })).toThrow(McpError);
      expect(() => service.buildUrl({ endpoint, params: { created_d1: '2020-05-01' } })).toThrow(
        McpError,
      );
    }
  });
  it('rejects a parameter name not on the endpoint allowlist', () => {
    const service = newService();
    // controlled_terms publishes no query parameters at all; any key is unlisted.
    expect(() =>
      internals(service).buildUrl({ endpoint: 'controlled_terms', params: { taxon_id: 1 } }),
    ).toThrow(McpError);
  });

  it('builds an allowed parameter into the URL, sorted for a stable cache key', () => {
    const service = newService();
    const url = internals(service).buildUrl({
      endpoint: 'taxa/autocomplete',
      params: { q: 'monarch', per_page: 10 },
    });
    expect(url).toBe('https://api.inaturalist.org/v1/taxa/autocomplete?per_page=10&q=monarch');
  });

  it('allows observer/project filters on search, counts, histogram and both leaderboards', () => {
    const service = newService();
    const params = { user_id: 1, user_login: 'kueda', project_id: 227779 };
    for (const endpoint of [
      'observations',
      'observations/species_counts',
      'observations/histogram',
      'observations/observers',
      'observations/identifiers',
    ] as const) {
      expect(internals(service).buildUrl({ endpoint, params })).toContain(
        '?project_id=227779&user_id=1&user_login=kueda',
      );
    }
    for (const endpoint of ['identifications/similar_species'] as const) {
      for (const key of Object.keys(params)) {
        expect(() => internals(service).buildUrl({ endpoint, params: { [key]: 1 } })).toThrow(
          McpError,
        );
      }
    }
  });

  it('allows the identifier and unobserved-by user filters on search and species counts alone', () => {
    const service = internals(newService());
    for (const endpoint of ['observations', 'observations/species_counts'] as const) {
      expect(
        service.buildUrl({
          endpoint,
          params: { ident_user_id: 205278, unobserved_by_user_id: 'natureguy' },
        }),
      ).toContain('?ident_user_id=205278&unobserved_by_user_id=natureguy');
    }
    for (const endpoint of [
      'observations/histogram',
      'observations/observers',
      'observations/identifiers',
      'identifications/similar_species',
    ] as const) {
      for (const key of ['ident_user_id', 'unobserved_by_user_id']) {
        expect(() => service.buildUrl({ endpoint, params: { [key]: 1 } })).toThrow(McpError);
      }
    }
  });

  it('allows the licence-code filters on observations alone', () => {
    const service = newService();
    expect(
      internals(service).buildUrl({
        endpoint: 'observations',
        params: { license: ['cc-by', 'cc0'], photo_license: ['cc0'] },
      }),
    ).toBe('https://api.inaturalist.org/v1/observations?license=cc-by%2Ccc0&photo_license=cc0');
    for (const endpoint of ['observations/species_counts', 'observations/histogram'] as const) {
      expect(() => internals(service).buildUrl({ endpoint, params: { license: ['cc0'] } })).toThrow(
        McpError,
      );
    }
  });

  it('drops an undefined parameter and an empty array rather than sending them', () => {
    const service = newService();
    const url = internals(service).buildUrl({
      endpoint: 'observations',
      params: { taxon_id: undefined, quality_grade: [], per_page: 20 },
    });
    expect(url).toBe('https://api.inaturalist.org/v1/observations?per_page=20');
  });
});

describe('cache key', () => {
  it('produces a base64url key scoped to the endpoint', () => {
    const service = newService();
    const key = internals(service).cacheKey({ endpoint: 'controlled_terms' });
    expect(key).toMatch(/^inat\/controlled_terms\/[A-Za-z0-9_-]+$/);
  });

  it('produces distinct keys for distinct request specs', () => {
    const service = newService();
    const a = internals(service).cacheKey({ endpoint: 'taxa/autocomplete', params: { q: 'a' } });
    const b = internals(service).cacheKey({ endpoint: 'taxa/autocomplete', params: { q: 'b' } });
    expect(a).not.toBe(b);
  });
});

describe('response cache', () => {
  it('serves a repeat call from the TTL cache without a second fetch', async () => {
    const http = createFetchMock([
      {
        match: /\/controlled_terms/,
        respond: () => Response.json({ results: [rawControlledTerm()] }),
      },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();

      await service.getControlledTerms(ctx);
      await service.getControlledTerms(ctx);

      expect(http.calls).toHaveLength(1);
    } finally {
      http.restore();
    }
  });

  it('expires a cached response once its TTL elapses, issuing a fresh fetch', async () => {
    vi.useFakeTimers();
    const http = createFetchMock([
      {
        match: /\/controlled_terms/,
        respond: () => Response.json({ results: [rawControlledTerm()] }),
      },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();

      await service.getControlledTerms(ctx);
      // controlled_terms is cached 24h (86,400s).
      await vi.advanceTimersByTimeAsync(86_400_000 + 1_000);
      await service.getControlledTerms(ctx);

      expect(http.calls).toHaveLength(2);
    } finally {
      http.restore();
    }
  });

  it('does not cache an endpoint absent from the TTL table', async () => {
    const http = createFetchMock([
      { match: /\/taxa\/autocomplete/, respond: () => Response.json({ results: [] }) },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();

      await service.autocompleteTaxa({ q: 'monarch', limit: 5 }, ctx);
      await service.autocompleteTaxa({ q: 'monarch', limit: 5 }, ctx);

      expect(http.calls).toHaveLength(2);
    } finally {
      http.restore();
    }
  });
});

describe('supplemental taxon status', () => {
  const profile = 'https://api.inaturalist.org/v1/taxa/5112';
  const record = rawTaxon({ id: 5112, is_active: false, current_synonymous_taxon_ids: [1579017] });
  const status = { is_active: false, current_synonymous_taxon_ids: [1579017] };

  it('keeps malformed listing IDs out of the profile cache on lifecycle lookups', async () => {
    const http = createFetchMock([
      {
        match: profile,
        once: true,
        respond: () =>
          Response.json({ results: [{ ...record, conservation_status: { place: { id: '29' } } }] }),
      },
      {
        match: profile,
        respond: () =>
          Response.json({ results: [{ ...record, conservation_status: { place: { id: 29 } } }] }),
      },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();
      await service.getTaxonLifecycle(5112, ctx);
      const fresh = await service.getTaxon(5112, ctx);
      expect(http.calls).toHaveLength(2);
      expect(fresh?.conservation.global_status?.place_id).toBe(29);
    } finally {
      http.restore();
    }
  });

  it.each(['profile', 'status'])(
    'shares the raw six-hour cache with %s requested first',
    async (first) => {
      vi.useFakeTimers();
      const http = createFetchMock([
        { match: profile, respond: () => Response.json({ results: [record] }) },
      ]);
      http.install();
      try {
        const service = newService();
        const ctx = createMockContext();
        if (first === 'profile') await service.getTaxon(5112, ctx);
        expect(await service.getTaxonLifecycle(5112, ctx)).toEqual(status);
        expect(await service.getTaxon(5112, ctx)).toMatchObject({
          ...status,
          name: 'Danaus plexippus',
        });
        expect(http.calls).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(21_600_001);
        const next = { ...createMockContext(), state: ctx.state };
        expect(await service.getTaxonLifecycle(5112, next)).toEqual(status);
        expect(http.calls).toHaveLength(2);
      } finally {
        http.restore();
      }
    },
  );

  it('leaves an occupied slot and the remaining primary budget alone', async () => {
    const pending = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<void>();
    const http = createFetchMock([
      {
        once: true,
        match: /observations/,
        respond: () => {
          started.resolve();
          return pending.promise;
        },
      },
      { match: /observations/, respond: () => Response.json({ results: [] }) },
    ]);
    http.install();
    try {
      const service = newService({ maxConcurrentRequests: 1, dailyRequestBudget: 2 });
      const ctx = createMockContext();
      const primary = service.searchObservations({}, new Set(), ctx);
      await started.promise;
      expect(await service.getTaxonLifecycle(5112, ctx)).toEqual({});
      pending.resolve(Response.json({ results: [] }));
      await primary;
      await service.searchObservations({}, new Set(), ctx);
      expect(await service.getTaxonLifecycle(5112, ctx)).toEqual({});
      expect(http.calls).toHaveLength(2);
    } finally {
      http.restore();
    }
  });

  it('does not reserve a start while a primary arrives during pacing', async () => {
    vi.useFakeTimers();
    const http = createFetchMock([
      { match: /observations/, respond: () => Response.json({ results: [] }) },
      { match: profile, respond: () => Response.json({ results: [record] }) },
    ]);
    http.install();
    try {
      const service = newService({ minRequestIntervalMs: 1100 });
      const ctx = createMockContext();
      await service.searchObservations({}, new Set(), ctx);
      const followup = service.getTaxonLifecycle(5112, ctx);
      await vi.advanceTimersByTimeAsync(100);
      const primary = service.searchObservations({}, new Set(), ctx);
      await vi.advanceTimersByTimeAsync(1000);
      await primary;
      expect(http.calls).toHaveLength(2);
      expect(http.calls[1]!.request.url).toBe('https://api.inaturalist.org/v1/observations');
      await vi.advanceTimersByTimeAsync(1100);
      expect(await followup).toEqual(status);
      expect(http.calls).toHaveLength(3);
      expect(http.calls[2]!.request.url).toBe(profile);
    } finally {
      http.restore();
    }
  });

  it('resolves three parallel active taxon status checks in strict FIFO order', async () => {
    vi.useFakeTimers();
    const t0 = Date.now();
    const starts: Array<{ url: string; at: number }> = [];
    const delayed = (body: unknown) =>
      new Promise<Response>((resolve) => {
        setTimeout(() => resolve(Response.json(body)), 300);
      });
    const http = createFetchMock([
      {
        match: /\/observations\/species_counts\?/,
        respond: (req) => {
          starts.push({ url: req.url, at: Date.now() - t0 });
          return delayed({ total_results: 0, results: [] });
        },
      },
      {
        match: /\/v1\/taxa\/(48662|12727|47219)$/,
        respond: (req) => {
          starts.push({ url: req.url, at: Date.now() - t0 });
          const id = Number(new URL(req.url).pathname.split('/').at(-1));
          return delayed({
            results: [rawTaxon({ id, is_active: true, current_synonymous_taxon_ids: null })],
          });
        },
      },
    ]);
    http.install();
    try {
      const service = newService({ minRequestIntervalMs: 1100, maxConcurrentRequests: 4 });
      const ctx = createMockContext();
      const ids = [48662, 12727, 47219] as const;
      const run = Promise.all(
        ids.map(async (id) => {
          await service.getSpeciesCounts({ taxon_id: id, place_id: 46, page: 1, per_page: 1 }, ctx);
          return service.getTaxonLifecycle(id, ctx);
        }),
      );
      await vi.advanceTimersByTimeAsync(6000);
      expect(await run).toEqual([{ is_active: true }, { is_active: true }, { is_active: true }]);
      expect(http.calls).toHaveLength(6);
      expect(starts.slice(3)).toEqual([
        { url: 'https://api.inaturalist.org/v1/taxa/48662', at: 3300 },
        { url: 'https://api.inaturalist.org/v1/taxa/12727', at: 4400 },
        { url: 'https://api.inaturalist.org/v1/taxa/47219', at: 5500 },
      ]);
    } finally {
      http.restore();
    }
  });

  it('resolves staggered calls 500 ms apart after the second primary jumps ahead', async () => {
    vi.useFakeTimers();
    const delayed = (body: unknown) =>
      new Promise<Response>((resolve) => {
        setTimeout(() => resolve(Response.json(body)), 300);
      });
    const http = createFetchMock([
      {
        match: /\/observations\/species_counts\?/,
        respond: () => delayed({ total_results: 0, results: [] }),
      },
      {
        match: profile,
        respond: () => delayed({ results: [record] }),
      },
      {
        match: 'https://api.inaturalist.org/v1/taxa/48662',
        respond: () =>
          delayed({
            results: [rawTaxon({ id: 48662, is_active: true, current_synonymous_taxon_ids: null })],
          }),
      },
    ]);
    http.install();
    try {
      const service = newService({ minRequestIntervalMs: 1100, maxConcurrentRequests: 4 });
      const ctx = createMockContext();
      const first = (async () => {
        await service.getSpeciesCounts({ taxon_id: 5112, place_id: 46, page: 1, per_page: 1 }, ctx);
        return service.getTaxonLifecycle(5112, ctx);
      })();
      await vi.advanceTimersByTimeAsync(500);
      const second = (async () => {
        await service.getSpeciesCounts(
          { taxon_id: 48662, place_id: 46, page: 1, per_page: 1 },
          ctx,
        );
        return service.getTaxonLifecycle(48662, ctx);
      })();
      await vi.advanceTimersByTimeAsync(3500);
      expect(await Promise.all([first, second])).toEqual([status, { is_active: true }]);
      expect(http.calls.map((c) => new URL(c.request.url).pathname)).toEqual([
        '/v1/observations/species_counts',
        '/v1/observations/species_counts',
        '/v1/taxa/5112',
        '/v1/taxa/48662',
      ]);
    } finally {
      http.restore();
    }
  });

  it('re-reads the cache after waiting and hands the open start window to the next FIFO waiter', async () => {
    vi.useFakeTimers();
    const active48662 = rawTaxon({
      id: 48662,
      is_active: true,
      current_synonymous_taxon_ids: null,
    });
    const http = createFetchMock([
      { match: /observations/, respond: () => Response.json({ results: [] }) },
      { match: profile, respond: () => Response.json({ results: [record] }) },
      {
        match: 'https://api.inaturalist.org/v1/taxa/48662',
        respond: () => Response.json({ results: [active48662] }),
      },
    ]);
    http.install();
    try {
      const service = newService({ minRequestIntervalMs: 1100, maxConcurrentRequests: 4 });
      const ctx = createMockContext();
      await service.searchObservations({}, new Set(), ctx);
      const wait5112 = service.getTaxonLifecycle(5112, ctx);
      const wait48662 = service.getTaxonLifecycle(48662, ctx);
      await vi.advanceTimersByTimeAsync(100);
      // Primary getTaxon claims the 1100 ms window and warms 5112 in ctx.state.
      const primaryProfile = service.getTaxon(5112, ctx);
      await vi.advanceTimersByTimeAsync(1000);
      await primaryProfile;
      // At the 2200 ms window, 5112 hits the warmed cache (0 extra requests) and hands 2200 ms straight to 48662.
      await vi.advanceTimersByTimeAsync(1100);
      expect(await Promise.all([wait5112, wait48662])).toEqual([status, { is_active: true }]);
      expect(http.calls.map((c) => c.request.url)).toEqual([
        'https://api.inaturalist.org/v1/observations',
        profile,
        'https://api.inaturalist.org/v1/taxa/48662',
      ]);
    } finally {
      http.restore();
    }
  });

  it.each([
    ['zero spacing', 0, 50],
    ['fetch slower than spacing', 1100, 1500],
  ] as const)(
    'coalesces concurrent same-tenant uncached lookups under %s',
    async (_case, minRequestIntervalMs, fetchDelayMs) => {
      vi.useFakeTimers();
      const http = createFetchMock([
        {
          match: profile,
          respond: () =>
            new Promise<Response>((resolve) => {
              setTimeout(() => resolve(Response.json({ results: [record] })), fetchDelayMs);
            }),
        },
      ]);
      http.install();
      try {
        const service = newService({ minRequestIntervalMs, maxConcurrentRequests: 4 });
        const ctx1 = createMockContext({ tenantId: 'tenant-a' });
        const ctx2 = { ...createMockContext({ tenantId: 'tenant-a' }), state: ctx1.state };
        const pending = Promise.all([
          service.getTaxonLifecycle(5112, ctx1),
          service.getTaxonLifecycle(5112, ctx2),
        ]);
        await vi.advanceTimersByTimeAsync(fetchDelayMs + minRequestIntervalMs + 100);
        expect(await pending).toEqual([status, status]);
        expect(http.calls).toHaveLength(1);
        // The single fetch also warmed the 6-hour profile cache.
        expect(await service.getTaxon(5112, ctx1)).toMatchObject({ id: 5112, is_active: false });
        expect(http.calls).toHaveLength(1);
      } finally {
        http.restore();
      }
    },
  );

  it('isolates one caller aborting from a coalesced sibling waiter', async () => {
    vi.useFakeTimers();
    const http = createFetchMock([
      {
        match: profile,
        respond: () =>
          new Promise<Response>((resolve) => {
            setTimeout(() => resolve(Response.json({ results: [record] })), 600);
          }),
      },
    ]);
    http.install();
    try {
      const service = newService({ minRequestIntervalMs: 1100 });
      const abortA = new AbortController();
      const abortB = new AbortController();
      const ctxA = createMockContext({ tenantId: 'shared', signal: abortA.signal });
      const ctxB = {
        ...createMockContext({ tenantId: 'shared', signal: abortB.signal }),
        state: ctxA.state,
      };

      const callA = expect(service.getTaxonLifecycle(5112, ctxA)).rejects.toMatchObject({
        name: 'AbortError',
      });
      const callB = service.getTaxonLifecycle(5112, ctxB);
      await vi.advanceTimersByTimeAsync(100);
      expect(http.calls).toHaveLength(1);
      abortA.abort();
      await callA;
      expect(http.calls[0]!.request.signal.aborted).toBe(false);

      await vi.advanceTimersByTimeAsync(600);
      expect(await callB).toEqual(status);
      expect(http.calls).toHaveLength(1);
    } finally {
      http.restore();
    }
  });

  it('evicts the shared in-flight entry before aborting and wakes the next FIFO waiter when all waiters cancel', async () => {
    vi.useFakeTimers();
    let reentrantCallDuringAbort: Promise<unknown> | undefined;
    let firstFetchSeen = false;
    const active48662 = rawTaxon({
      id: 48662,
      is_active: true,
      current_synonymous_taxon_ids: null,
    });
    const http = createFetchMock([
      { match: /observations/, respond: () => Response.json({ results: [] }) },
      {
        match: profile,
        respond: (req) => {
          if (!firstFetchSeen) {
            firstFetchSeen = true;
            return new Promise<Response>((resolve) => {
              req.signal.addEventListener(
                'abort',
                () => {
                  reentrantCallDuringAbort = service.getTaxonLifecycle(5112, freshCtx);
                },
                { once: true },
              );
              setTimeout(() => resolve(Response.json({ results: [record] })), 800);
            });
          }
          return Response.json({ results: [record] });
        },
      },
      {
        match: 'https://api.inaturalist.org/v1/taxa/48662',
        respond: () => Response.json({ results: [active48662] }),
      },
    ]);
    const service = newService({ minRequestIntervalMs: 1100 });
    const freshCtx = createMockContext({ tenantId: 'shared' });
    http.install();
    try {
      // Phase 1: queued entry cancelled while waiting in FIFO queue wakes the next waiter.
      const qAbort1 = new AbortController();
      const qAbort2 = new AbortController();
      const qCtx1 = {
        ...createMockContext({ tenantId: 'shared', signal: qAbort1.signal }),
        state: freshCtx.state,
      };
      const qCtx2 = {
        ...createMockContext({ tenantId: 'shared', signal: qAbort2.signal }),
        state: freshCtx.state,
      };
      await service.searchObservations({}, new Set(), freshCtx);
      const q1 = expect(service.getTaxonLifecycle(5112, qCtx1)).rejects.toMatchObject({
        name: 'AbortError',
      });
      const q2 = expect(service.getTaxonLifecycle(5112, qCtx2)).rejects.toMatchObject({
        name: 'AbortError',
      });
      const nextWaiter = service.getTaxonLifecycle(48662, freshCtx);
      await vi.advanceTimersByTimeAsync(200);
      qAbort1.abort();
      qAbort2.abort();
      await Promise.all([q1, q2]);
      await vi.advanceTimersByTimeAsync(900);
      expect(await nextWaiter).toEqual({ is_active: true });

      // Phase 2: in-flight HTTP entry cancelled by last waiter evicts map entry BEFORE controller.abort().
      await vi.advanceTimersByTimeAsync(1100);
      const fAbort = new AbortController();
      const fCtx = {
        ...createMockContext({ tenantId: 'shared', signal: fAbort.signal }),
        state: freshCtx.state,
      };
      const inFlight = expect(service.getTaxonLifecycle(5112, fCtx)).rejects.toMatchObject({
        name: 'AbortError',
      });
      await vi.advanceTimersByTimeAsync(100);
      expect(firstFetchSeen).toBe(true);
      fAbort.abort();
      await inFlight;
      expect(reentrantCallDuringAbort).toBeDefined();
      await vi.advanceTimersByTimeAsync(1100);
      expect(await reentrantCallDuringAbort).toEqual(status);
    } finally {
      http.restore();
    }
  });

  it('times out an earlier 55 s cutoff caller without cancelling a coalesced waiter with remaining budget', async () => {
    vi.useFakeTimers();
    const http = createFetchMock([
      {
        match: profile,
        respond: () =>
          new Promise<Response>((resolve) => {
            setTimeout(() => resolve(Response.json({ results: [record] })), 1800);
          }),
      },
    ]);
    http.install();
    try {
      const service = newService({ minRequestIntervalMs: 1100 });
      const nearCutoffCtx = createMockContext({ tenantId: 'shared' });
      await vi.advanceTimersByTimeAsync(54_000);
      const freshBudgetCtx = {
        ...createMockContext({ tenantId: 'shared' }),
        state: nearCutoffCtx.state,
      };

      const shortCall = service.getTaxonLifecycle(5112, nearCutoffCtx);
      const fullCall = service.getTaxonLifecycle(5112, freshBudgetCtx);

      await vi.advanceTimersByTimeAsync(1000);
      expect(await shortCall).toEqual({});
      expect(http.calls).toHaveLength(1);
      expect(http.calls[0]!.request.signal.aborted).toBe(false);

      await vi.advanceTimersByTimeAsync(900);
      expect(await fullCall).toEqual(status);
      expect(http.calls).toHaveLength(1);
    } finally {
      http.restore();
    }
  });

  it('waits across pacing when slots are held by sleeping primaries that drain before nextStartAt', async () => {
    vi.useFakeTimers();
    const delayed = (body: unknown) =>
      new Promise<Response>((resolve) => {
        setTimeout(() => resolve(Response.json(body)), 300);
      });
    const http = createFetchMock([
      { match: /observations/, respond: () => delayed({ results: [] }) },
      { match: profile, respond: () => delayed({ results: [record] }) },
    ]);
    http.install();
    try {
      const service = newService({ minRequestIntervalMs: 1100, maxConcurrentRequests: 2 });
      const ctx = createMockContext();
      const p1 = (async () => {
        await service.searchObservations({}, new Set(), ctx);
        // At t=300, p2 (1100 ms) and p3 (2200 ms) hold both slots, but drain by 2500 ms < 3300 ms.
        return service.getTaxonLifecycle(5112, ctx);
      })();
      const p2 = service.searchObservations({}, new Set(), ctx);
      const p3 = service.searchObservations({}, new Set(), ctx);

      await vi.advanceTimersByTimeAsync(3700);
      await Promise.all([p2, p3]);
      expect(await p1).toEqual(status);
      expect(http.calls).toHaveLength(4);
    } finally {
      http.restore();
    }
  });

  it('propagates programmer errors outside the transport boundary', async () => {
    const ctx = createMockContext();
    const error = new TypeError('invalid cache invocation');
    vi.spyOn(ctx.state, 'get').mockRejectedValueOnce(error);
    const http = createFetchMock([]);
    http.install();
    try {
      await expect(newService().getTaxonLifecycle(5112, ctx)).rejects.toBe(error);
      expect(http.calls).toHaveLength(0);
    } finally {
      http.restore();
    }
  });

  it.each([499, 500])(
    'checks the remaining fetch allowance at dispatch (%i ms)',
    async (remainingMs) => {
      vi.useFakeTimers();
      const http = createFetchMock([
        { match: /observations/, respond: () => Response.json({ results: [] }) },
        { match: profile, respond: () => Response.json({ results: [record] }) },
        {
          match: /controlled_terms/,
          respond: () => Response.json({ results: [rawControlledTerm()] }),
        },
      ]);
      http.install();
      try {
        const service = newService({ minRequestIntervalMs: 1100, dailyRequestBudget: 3 });
        const older = createMockContext();
        await vi.advanceTimersByTimeAsync(55_000 - 2200 - remainingMs);
        const fresh = createMockContext();
        await service.searchObservations({}, new Set(), fresh);
        const taxon = service.getTaxonLifecycle(5112, older);
        const terms = service.getControlledTermsSupplemental(fresh);
        await vi.advanceTimersByTimeAsync(100);
        // A new primary takes the first window after both checks have queued.
        const primary = service.searchObservations({}, new Set(), fresh);
        await vi.advanceTimersByTimeAsync(2100);
        await primary;
        expect(http.calls).toHaveLength(3);
        const fits = remainingMs === 500;
        expect(new URL(http.calls[2]!.request.url).pathname).toBe(
          fits ? '/v1/taxa/5112' : '/v1/controlled_terms',
        );
        await vi.advanceTimersByTimeAsync(1100);
        expect(await taxon).toEqual(fits ? status : {});
        expect((await terms)?.[0]?.id).toBe(fits ? undefined : 1);
      } finally {
        http.restore();
      }
    },
  );

  it('uses the remaining deadline for the body after the primary and pacing', async () => {
    vi.useFakeTimers();
    const http = createFetchMock([
      { match: /observations/, respond: () => Response.json({ results: [] }) },
      {
        match: profile,
        respond: (request) =>
          new Response(
            new ReadableStream({
              start(controller) {
                request.signal.addEventListener(
                  'abort',
                  () => controller.error(request.signal.reason),
                  { once: true },
                );
              },
            }),
          ),
      },
    ]);
    http.install();
    try {
      const service = newService({ minRequestIntervalMs: 1100, maxConcurrentRequests: 1 });
      const ctx = createMockContext();
      await vi.advanceTimersByTimeAsync(53_000);
      await service.searchObservations({}, new Set(), ctx);
      const followup = service.getTaxonLifecycle(5112, ctx);
      await vi.advanceTimersByTimeAsync(1099);
      expect(http.calls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(http.calls[1]!.request.signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(900);
      expect(http.calls[1]!.request.signal.aborted).toBe(true);
      expect(await followup).toEqual({});
      expect(await service.getTaxonLifecycle(5112, ctx)).toEqual({});
      expect(http.calls).toHaveLength(2);
    } finally {
      http.restore();
    }
  });

  it.each(['pacing', 'fetch'])('propagates cancellation during %s', async (phase) => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const http = createFetchMock([
      { match: /observations/, respond: () => Response.json({ results: [] }) },
      {
        match: profile,
        respond: () => {
          controller.abort();
          throw controller.signal.reason;
        },
      },
    ]);
    http.install();
    try {
      const service = newService({ minRequestIntervalMs: 1100 });
      const ctx = createMockContext({ signal: controller.signal });
      if (phase === 'pacing') await service.searchObservations({}, new Set(), ctx);
      const result = expect(service.getTaxonLifecycle(5112, ctx)).rejects.toMatchObject({
        name: 'AbortError',
      });
      await vi.advanceTimersByTimeAsync(0);
      if (phase === 'pacing') controller.abort();
      await result;
      expect(http.calls).toHaveLength(1);
    } finally {
      http.restore();
    }
  });

  it('degrades to unknown status without caching when the daily budget is already spent', async () => {
    const http = createFetchMock([
      { match: /observations/, respond: () => Response.json({ results: [] }) },
      { match: profile, respond: () => Response.json({ results: [record] }) },
    ]);
    http.install();
    try {
      const limited = newService({ dailyRequestBudget: 1 });
      const ctx = createMockContext();
      await limited.searchObservations({}, new Set(), ctx);
      expect(await limited.getTaxonLifecycle(5112, ctx)).toEqual({});
      expect(http.calls).toHaveLength(1);
      // The degraded miss did not write a negative entry into ctx.state.
      expect(await newService().getTaxonLifecycle(5112, ctx)).toEqual(status);
      expect(http.calls).toHaveLength(2);
    } finally {
      http.restore();
    }
  });

  it('keeps cached taxon status isolated across tenants', async () => {
    const http = createFetchMock([
      { match: profile, respond: () => Response.json({ results: [record] }) },
    ]);
    http.install();
    try {
      const service = newService();
      const tenantA = createMockContext({ tenantId: 'tenant-a' });
      const tenantB = createMockContext({ tenantId: 'tenant-b' });
      expect(await service.getTaxonLifecycle(5112, tenantA)).toEqual(status);
      expect(await service.getTaxonLifecycle(5112, tenantB)).toEqual(status);
      expect(http.calls).toHaveLength(2);
    } finally {
      http.restore();
    }
  });
});

describe('supplemental controlled terms and search reuse', () => {
  const endpointUrl = 'https://api.inaturalist.org/v1/controlled_terms';

  it.each(['primary', 'supplemental'] as const)(
    'shares the 24-hour controlled_terms cache with %s requested first',
    async (first) => {
      vi.useFakeTimers();
      const http = createFetchMock([
        {
          match: endpointUrl,
          respond: () => Response.json({ results: [rawControlledTerm()] }),
        },
      ]);
      http.install();
      try {
        const service = newService();
        const ctx = createMockContext();
        if (first === 'primary') {
          const primary = await service.getControlledTerms(ctx);
          expect(primary).toHaveLength(1);
        }
        const supplemental = await service.getControlledTermsSupplemental(ctx);
        expect(supplemental).toEqual([
          {
            id: 1,
            label: 'Life Stage',
            multivalued: false,
            values: [
              { id: 2, label: 'Adult', blocking: false },
              { id: 6, label: 'Larva', blocking: false },
            ],
          },
        ]);
        const primaryAfter = await service.getControlledTerms(ctx);
        expect(primaryAfter).toEqual(supplemental);
        expect(http.calls).toHaveLength(1);

        // Expires after 24 hours (86,400,000 ms).
        await vi.advanceTimersByTimeAsync(86_400_001);
        const nextCtx = { ...createMockContext(), state: ctx.state };
        expect(await service.getControlledTermsSupplemental(nextCtx)).toEqual(supplemental);
        expect(http.calls).toHaveLength(2);
      } finally {
        http.restore();
      }
    },
  );

  it('refuses to warm the 24-hour cache on malformed controlled_terms payloads and recovers once upstream heals', async () => {
    let valid = false;
    const http = createFetchMock([
      {
        match: endpointUrl,
        respond: () =>
          valid
            ? Response.json({ results: [rawControlledTerm()] })
            : Response.json({ results: [{ id: 'not-an-int', values: 'broken' }] }),
      },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();
      expect(await service.getControlledTermsSupplemental(ctx)).toBeUndefined();
      expect(http.calls).toHaveLength(1);

      valid = true;
      const healed = await service.getControlledTermsSupplemental(ctx);
      expect(healed?.[0]?.id).toBe(1);
      expect(http.calls).toHaveLength(2);

      // Now warmed in ctx.state: third call makes 0 requests.
      expect(await service.getControlledTerms(ctx)).toEqual(healed);
      expect(http.calls).toHaveLength(2);
    } finally {
      http.restore();
    }
  });

  it('yields an occupied slot and degrades 5xx, HTML, invalid JSON, and budget exhaustion without negative caching', async () => {
    const pending = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<void>();
    let mode: '500' | 'html' | 'badjson' | 'ok' = '500';
    const http = createFetchMock([
      {
        once: true,
        match: /\/observations\?/,
        respond: () => {
          started.resolve();
          return pending.promise;
        },
      },
      {
        match: endpointUrl,
        respond: () => {
          if (mode === '500') return new Response('upstream fault', { status: 500 });
          if (mode === 'html') return new Response('<!DOCTYPE html><html>maintenance</html>');
          if (mode === 'badjson') return new Response('{broken');
          return Response.json({ results: [rawControlledTerm()] });
        },
      },
    ]);
    http.install();
    try {
      const service = newService({ maxConcurrentRequests: 1, dailyRequestBudget: 4 });
      const ctx = createMockContext();
      const primary = service.searchObservations({ place_id: 31 }, new Set(), ctx);
      await started.promise;
      // Occupied slot yields immediately without spending budget or making a second request.
      expect(await service.getControlledTermsSupplemental(ctx)).toBeUndefined();
      expect(http.calls).toHaveLength(1);
      pending.resolve(Response.json({ results: [] }));
      await primary;

      expect(await service.getControlledTermsSupplemental(ctx)).toBeUndefined();
      mode = 'html';
      expect(await service.getControlledTermsSupplemental(ctx)).toBeUndefined();
      mode = 'badjson';
      expect(await service.getControlledTermsSupplemental(ctx)).toBeUndefined();
      // Daily budget of 4 is now spent (1 primary + 3 unretried supplemental attempts): degrades cleanly.
      mode = 'ok';
      expect(await service.getControlledTermsSupplemental(ctx)).toBeUndefined();
      expect(http.calls).toHaveLength(4);

      // None of the degraded misses poisoned ctx.state: a fresh service instance fetches and caches cleanly.
      const recovered = await newService().getControlledTermsSupplemental(ctx);
      expect(recovered?.[0]?.id).toBe(1);
      expect(http.calls).toHaveLength(5);
    } finally {
      http.restore();
    }
  });

  it.each(['pacing', 'fetch'] as const)(
    'propagates ctx.signal cancellation during %s',
    async (phase) => {
      vi.useFakeTimers();
      const controller = new AbortController();
      const http = createFetchMock([
        { match: /\/observations/, respond: () => Response.json({ results: [] }) },
        {
          match: endpointUrl,
          respond: () => {
            controller.abort();
            throw controller.signal.reason;
          },
        },
      ]);
      http.install();
      try {
        const service = newService({ minRequestIntervalMs: 1100 });
        const ctx = createMockContext({ signal: controller.signal });
        if (phase === 'pacing') await service.searchObservations({}, new Set(), ctx);
        const pending = expect(service.getControlledTermsSupplemental(ctx)).rejects.toMatchObject({
          name: 'AbortError',
        });
        await vi.advanceTimersByTimeAsync(0);
        if (phase === 'pacing') controller.abort();
        await pending;
        expect(http.calls).toHaveLength(1);
      } finally {
        http.restore();
      }
    },
  );

  it('returns controlledTerms from searchObservations only when include contains annotations', async () => {
    const http = createFetchMock([
      {
        match: /\/observations/,
        respond: () => Response.json({ total_results: 1, results: [rawObservation({ id: 1 })] }),
      },
      {
        match: endpointUrl,
        respond: () => Response.json({ results: [rawControlledTerm()] }),
      },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();
      const withoutAnnotations = await service.searchObservations({}, new Set(), ctx);
      expect(withoutAnnotations).not.toHaveProperty('controlledTerms');
      expect(http.calls).toHaveLength(1);

      const withAnnotations = await service.searchObservations({}, new Set(['annotations']), ctx);
      expect(withAnnotations.controlledTerms).toHaveLength(1);
      expect(withAnnotations.observations[0]?.annotations?.[0]).toMatchObject({
        attribute: 'Life Stage',
        value: 'Larva',
      });
      expect(http.calls).toHaveLength(3);

      // Warmed cache serves subsequent supplemental check with 0 extra HTTP requests.
      expect(await service.getControlledTermsSupplemental(ctx)).toEqual(
        withAnnotations.controlledTerms,
      );
      expect(http.calls).toHaveLength(3);
    } finally {
      http.restore();
    }
  });
});

describe('start-interval pacer', () => {
  it('spaces the start of successive outbound requests by minRequestIntervalMs', async () => {
    vi.useFakeTimers();
    const starts: number[] = [];
    const http = createFetchMock([
      {
        match: /\/taxa\/autocomplete/,
        respond: () => {
          starts.push(Date.now());
          return Response.json({ results: [] });
        },
      },
    ]);
    http.install();
    try {
      const service = newService({ minRequestIntervalMs: 1000 });
      const ctx = createMockContext();

      const first = service.autocompleteTaxa({ q: 'a', limit: 5 }, ctx);
      const second = service.autocompleteTaxa({ q: 'b', limit: 5 }, ctx);

      await vi.advanceTimersByTimeAsync(1500);
      await Promise.all([first, second]);

      expect(starts).toHaveLength(2);
      expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(1000);
    } finally {
      http.restore();
    }
  });
});

describe('in-flight concurrency cap', () => {
  it('holds a second request until a slot frees once the cap is reached', async () => {
    const pendingResolvers: Array<() => void> = [];
    const http = createFetchMock([
      {
        match: /\/taxa\/autocomplete/,
        respond: () =>
          new Promise<Response>((resolve) => {
            pendingResolvers.push(() => resolve(Response.json({ results: [] })));
          }),
      },
    ]);
    http.install();
    try {
      const service = newService({ maxConcurrentRequests: 1 });
      const ctx = createMockContext();

      const first = service.autocompleteTaxa({ q: 'a', limit: 5 }, ctx);
      const second = service.autocompleteTaxa({ q: 'b', limit: 5 }, ctx);

      await vi.waitFor(() => expect(pendingResolvers).toHaveLength(1));
      expect(pendingResolvers).toHaveLength(1);

      pendingResolvers[0]?.();
      await first;

      await vi.waitFor(() => expect(pendingResolvers).toHaveLength(2));
      pendingResolvers[1]?.();
      await second;
    } finally {
      http.restore();
    }
  });
});

describe('daily request budget', () => {
  it('fails loudly with rate_budget_exhausted once the daily budget is spent', async () => {
    const http = createFetchMock([
      { match: /\/taxa\/autocomplete/, respond: () => Response.json({ results: [] }) },
    ]);
    http.install();
    try {
      const service = newService({ dailyRequestBudget: 1 });
      const ctx = createMockContext();

      await service.autocompleteTaxa({ q: 'a', limit: 5 }, ctx);
      await expect(service.autocompleteTaxa({ q: 'b', limit: 5 }, ctx)).rejects.toMatchObject({
        data: { reason: 'rate_budget_exhausted', retryable: false },
      });

      expect(http.calls).toHaveLength(1);
    } finally {
      http.restore();
    }
  });

  it('fails immediately pre-queue when budget is already spent and resets after UTC midnight', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-25T23:59:59.500Z'));
    const pending = Promise.withResolvers<Response>();
    const http = createFetchMock([
      {
        once: true,
        match: /\/observations/,
        respond: () => pending.promise,
      },
      {
        match: /\/observations/,
        respond: () => Response.json({ total_results: 0, results: [] }),
      },
    ]);
    http.install();
    try {
      const service = newService({
        minRequestIntervalMs: 1100,
        maxConcurrentRequests: 1,
        dailyRequestBudget: 1,
      });
      const first = service.searchObservations({ place_id: 1 }, new Set(), createMockContext());
      // Slot is occupied and pacing window is closed, yet budget exhaustion fails immediately.
      await expect(
        service.searchObservations({ place_id: 2 }, new Set(), createMockContext()),
      ).rejects.toMatchObject({
        data: { reason: 'rate_budget_exhausted', retryable: false },
      });
      expect(http.calls).toHaveLength(1);

      pending.resolve(Response.json({ total_results: 0, results: [] }));
      await first;

      // Advance past UTC midnight and past the 1100 ms start window.
      await vi.advanceTimersByTimeAsync(1100);
      await service.searchObservations({ place_id: 3 }, new Set(), createMockContext());
      expect(http.calls).toHaveLength(2);
    } finally {
      http.restore();
    }
  });
});

describe('primary queue cancellation and fairness', () => {
  it('leaves nextStartAt and daily budget untouched after 20 cancelled queued calls at default pacing', async () => {
    vi.useFakeTimers();
    const t0 = Date.now();
    const starts: number[] = [];
    const http = createFetchMock([
      {
        match: /\/observations/,
        respond: (req) => {
          starts.push(Date.now() - t0);
          return new Promise<Response>((resolve, reject) => {
            const timer = setTimeout(
              () => resolve(Response.json({ total_results: 0, results: [] })),
              700,
            );
            req.signal.addEventListener(
              'abort',
              () => {
                clearTimeout(timer);
                reject(req.signal.reason);
              },
              { once: true },
            );
          });
        },
      },
    ]);
    http.install();
    try {
      const service = newService({
        minRequestIntervalMs: 1100,
        maxConcurrentRequests: 4,
        dailyRequestBudget: 20,
      });

      const controllers = Array.from({ length: 20 }, () => new AbortController());
      const cancelledCalls = controllers.map((c, idx) =>
        service
          .searchObservations(
            { place_id: 31, page: idx + 1 },
            new Set(),
            createMockContext({ signal: c.signal }),
          )
          .then(
            () => 'resolved',
            (err: unknown) => err,
          ),
      );

      await vi.advanceTimersByTimeAsync(600);
      expect(starts).toEqual([0]);

      for (const c of controllers) c.abort(new DOMException('Cancelled', 'AbortError'));
      const outcomes = await Promise.all(cancelledCalls);
      for (const outcome of outcomes) {
        expect(outcome).not.toBe('resolved');
      }
      // Only the 1 call already in flight reached fetch; 19 queued calls never did.
      expect(http.calls).toHaveLength(1);

      // Call #21 enters at t=600 and must dispatch at t=1100 (1 interval after call 1), not t=22000.
      const call21 = service.searchObservations({ place_id: 31 }, new Set(), createMockContext());
      await vi.advanceTimersByTimeAsync(500);
      expect(starts).toEqual([0, 1100]);
      await vi.advanceTimersByTimeAsync(700);
      await call21;

      // Remaining 18 units of the 20-request budget succeed (1 in-flight abort + 19 completed = 20).
      for (let i = 0; i < 18; i++) {
        const next = service.searchObservations({ place_id: 31 }, new Set(), createMockContext());
        await vi.advanceTimersByTimeAsync(1100 + 700);
        await next;
      }
      expect(http.calls).toHaveLength(20);

      await expect(
        service.searchObservations({ place_id: 31 }, new Set(), createMockContext()),
      ).rejects.toMatchObject({
        data: { reason: 'rate_budget_exhausted', retryable: false },
      });
      expect(http.calls).toHaveLength(20);
    } finally {
      http.restore();
    }
  });

  it('rejects aborted slot waiters immediately while at maxConcurrentRequests and hands off on releaseSlot', async () => {
    vi.useFakeTimers();
    const t0 = Date.now();
    const starts: number[] = [];
    const firstPending = Promise.withResolvers<Response>();
    const http = createFetchMock([
      {
        once: true,
        match: /\/observations/,
        respond: () => {
          starts.push(Date.now() - t0);
          return firstPending.promise;
        },
      },
      {
        match: /\/observations/,
        respond: () => {
          starts.push(Date.now() - t0);
          return Response.json({ total_results: 0, results: [] });
        },
      },
    ]);
    http.install();
    try {
      const service = newService({
        minRequestIntervalMs: 100,
        maxConcurrentRequests: 1,
        dailyRequestBudget: 2,
      });

      const p1 = service.searchObservations({ place_id: 1 }, new Set(), createMockContext());
      const c2 = new AbortController();
      const c3 = new AbortController();
      const p2 = expect(
        service.searchObservations(
          { place_id: 2 },
          new Set(),
          createMockContext({ signal: c2.signal }),
        ),
      ).rejects.toMatchObject({ name: 'AbortError' });
      const p3 = expect(
        service.searchObservations(
          { place_id: 3 },
          new Set(),
          createMockContext({ signal: c3.signal }),
        ),
      ).rejects.toMatchObject({ name: 'AbortError' });
      const p4 = service.searchObservations({ place_id: 4 }, new Set(), createMockContext());

      // Abort middle (p3) and head (p2) while p1 still holds the sole slot.
      c3.abort(new DOMException('Cancelled p3', 'AbortError'));
      c2.abort(new DOMException('Cancelled p2', 'AbortError'));
      await Promise.all([p2, p3]);
      expect(starts).toEqual([0]);

      // Advance past minRequestIntervalMs (100 ms), then release p1's slot.
      await vi.advanceTimersByTimeAsync(150);
      firstPending.resolve(Response.json({ total_results: 0, results: [] }));
      await Promise.all([p1, p4]);

      // p4 dispatched immediately on releaseSlot without any delay from aborted p2/p3.
      expect(starts).toEqual([0, 150]);
      // Only p1 and p4 spent budget (2 of 2); a 5th call hits rate_budget_exhausted.
      await expect(
        service.searchObservations({ place_id: 5 }, new Set(), createMockContext()),
      ).rejects.toMatchObject({
        data: { reason: 'rate_budget_exhausted', retryable: false },
      });
    } finally {
      http.restore();
    }
  });

  it('yields supplemental timer ticks to ready primaries without dropping while slots are free', async () => {
    vi.useFakeTimers();
    const t0 = Date.now();
    const starts: Array<{ path: string; at: number }> = [];
    const inactive5112 = rawTaxon({
      id: 5112,
      is_active: false,
      current_synonymous_taxon_ids: [1579017],
    });
    const http = createFetchMock([
      {
        match: /\/observations/,
        respond: (req) => {
          starts.push({ path: new URL(req.url).pathname, at: Date.now() - t0 });
          return Response.json({ total_results: 0, results: [] });
        },
      },
      {
        match: /\/taxa\/5112$/,
        respond: (req) => {
          starts.push({ path: new URL(req.url).pathname, at: Date.now() - t0 });
          return Response.json({ results: [inactive5112] });
        },
      },
    ]);
    http.install();
    try {
      const service = newService({
        minRequestIntervalMs: 1100,
        maxConcurrentRequests: 4,
        dailyRequestBudget: 10,
      });
      const ctx = createMockContext();

      await service.searchObservations({ place_id: 1 }, new Set(), ctx);
      // Queue supplemental FIRST so its timer registers ahead of primaryTimer for t=1100.
      const supplemental = service.getTaxonLifecycle(5112, ctx);
      await vi.advanceTimersByTimeAsync(100);
      const p2 = service.searchObservations({ place_id: 2 }, new Set(), ctx);
      const p3 = service.searchObservations({ place_id: 3 }, new Set(), ctx);

      await vi.advanceTimersByTimeAsync(3300);
      await Promise.all([p2, p3]);
      expect(await supplemental).toEqual({
        is_active: false,
        current_synonymous_taxon_ids: [1579017],
      });
      expect(starts).toEqual([
        { path: '/v1/observations', at: 0 },
        { path: '/v1/observations', at: 1100 },
        { path: '/v1/observations', at: 2200 },
        { path: '/v1/taxa/5112', at: 3300 },
      ]);
    } finally {
      http.restore();
    }
  });

  it('accounts for waiting primaries in supplemental deadlines across 4 parallel calls at default pacing', async () => {
    vi.useFakeTimers();
    const t0 = Date.now();
    const starts: Array<{ path: string; at: number }> = [];
    const ids = [5112, 9135, 7428, 13632] as const;
    const delayed = (body: unknown, ms: number) =>
      new Promise<Response>((resolve) => {
        setTimeout(() => resolve(Response.json(body)), ms);
      });
    const http = createFetchMock([
      {
        match: /\/observations\/species_counts\?/,
        respond: (req) => {
          starts.push({ path: new URL(req.url).pathname, at: Date.now() - t0 });
          return delayed({ total_results: 0, results: [] }, 500);
        },
      },
      {
        match: /\/taxa\/\d+$/,
        respond: (req) => {
          starts.push({ path: new URL(req.url).pathname, at: Date.now() - t0 });
          const id = Number(new URL(req.url).pathname.split('/').at(-1));
          return delayed(
            {
              results: [
                rawTaxon(
                  id === 5112
                    ? { id: 5112, is_active: false, current_synonymous_taxon_ids: [1579017] }
                    : { id, is_active: true, current_synonymous_taxon_ids: null },
                ),
              ],
            },
            300,
          );
        },
      },
    ]);
    http.install();
    try {
      const service = newService({
        minRequestIntervalMs: 1100,
        maxConcurrentRequests: 4,
        dailyRequestBudget: 20,
      });
      const ctx = createMockContext();
      const pending = Promise.all(
        ids.map(async (id) => {
          await service.getSpeciesCounts({ taxon_id: id, place_id: 46, page: 1, per_page: 1 }, ctx);
          return service.getTaxonLifecycle(id, ctx);
        }),
      );

      await vi.advanceTimersByTimeAsync(9000);
      expect(await pending).toEqual([
        { is_active: false, current_synonymous_taxon_ids: [1579017] },
        { is_active: true },
        { is_active: true },
        { is_active: true },
      ]);
      expect(starts).toEqual([
        { path: '/v1/observations/species_counts', at: 0 },
        { path: '/v1/observations/species_counts', at: 1100 },
        { path: '/v1/observations/species_counts', at: 2200 },
        { path: '/v1/observations/species_counts', at: 3300 },
        { path: '/v1/taxa/5112', at: 4400 },
        { path: '/v1/taxa/9135', at: 5500 },
        { path: '/v1/taxa/7428', at: 6600 },
        { path: '/v1/taxa/13632', at: 7700 },
      ]);
    } finally {
      http.restore();
    }
  });

  it('wakes a waiting supplemental lookup cleanly when the last queued primary aborts', async () => {
    vi.useFakeTimers();
    const t0 = Date.now();
    const starts: Array<{ path: string; at: number }> = [];
    const inactive5112 = rawTaxon({
      id: 5112,
      is_active: false,
      current_synonymous_taxon_ids: [1579017],
    });
    const http = createFetchMock([
      {
        match: /\/observations/,
        respond: (req) => {
          starts.push({ path: new URL(req.url).pathname, at: Date.now() - t0 });
          return Response.json({ total_results: 0, results: [] });
        },
      },
      {
        match: /\/taxa\/5112$/,
        respond: (req) => {
          starts.push({ path: new URL(req.url).pathname, at: Date.now() - t0 });
          return Response.json({ results: [inactive5112] });
        },
      },
    ]);
    http.install();
    try {
      const service = newService({
        minRequestIntervalMs: 1100,
        maxConcurrentRequests: 4,
      });
      const ctx = createMockContext();
      await service.searchObservations({ place_id: 1 }, new Set(), ctx);

      const abortP2 = new AbortController();
      const p2 = expect(
        service.searchObservations(
          { place_id: 2 },
          new Set(),
          createMockContext({ signal: abortP2.signal }),
        ),
      ).rejects.toMatchObject({ name: 'AbortError' });
      const supplemental = service.getTaxonLifecycle(5112, ctx);

      await vi.advanceTimersByTimeAsync(300);
      abortP2.abort(new DOMException('Cancelled p2', 'AbortError'));
      await p2;

      // Supplemental takes the freed t=1100 window rather than waiting until t=2200.
      await vi.advanceTimersByTimeAsync(800);
      expect(await supplemental).toEqual({
        is_active: false,
        current_synonymous_taxon_ids: [1579017],
      });
      expect(starts).toEqual([
        { path: '/v1/observations', at: 0 },
        { path: '/v1/taxa/5112', at: 1100 },
      ]);
    } finally {
      http.restore();
    }
  });

  it('handles cancellation during retry backoff and while a retry is queued while preserving retry budget charges', async () => {
    vi.useFakeTimers();

    // 1. Cancel during retry backoff: only attempt 1 spends budget and nextStartAt.
    {
      const t0 = Date.now();
      const starts: number[] = [];
      const http = createFetchMock([
        {
          once: true,
          match: /\/observations/,
          respond: () => {
            starts.push(Date.now() - t0);
            return new Response('unavailable', { status: 503 });
          },
        },
        {
          match: /\/observations/,
          respond: () => {
            starts.push(Date.now() - t0);
            return Response.json({ total_results: 0, results: [] });
          },
        },
      ]);
      http.install();
      try {
        const service = newService({ minRequestIntervalMs: 100, dailyRequestBudget: 2 });
        const controller = new AbortController();
        const failing = expect(
          service.searchObservations(
            { place_id: 1 },
            new Set(),
            createMockContext({ signal: controller.signal }),
          ),
        ).rejects.toMatchObject({ name: 'AbortError' });

        await vi.advanceTimersByTimeAsync(500);
        controller.abort(new DOMException('Cancelled during backoff', 'AbortError'));
        await failing;
        expect(starts).toEqual([0]);

        // Next call dispatches immediately at t=500 (past t=100) using unit 2 of 2.
        await service.searchObservations({ place_id: 2 }, new Set(), createMockContext());
        expect(starts).toEqual([0, 500]);
        await expect(
          service.searchObservations({ place_id: 3 }, new Set(), createMockContext()),
        ).rejects.toMatchObject({
          data: { reason: 'rate_budget_exhausted', retryable: false },
        });
      } finally {
        http.restore();
      }
    }

    // 2. Retry queued behind an active call and aborted spends no 2nd unit; dispatched retry does.
    {
      const blocker = Promise.withResolvers<Response>();
      let attempt = 0;
      const http = createFetchMock([
        {
          match: /place_id=10/,
          respond: () => {
            attempt += 1;
            if (attempt === 1) return new Response('unavailable', { status: 503 });
            return Response.json({ total_results: 0, results: [] });
          },
        },
        {
          once: true,
          match: /place_id=20/,
          respond: () => blocker.promise,
        },
        {
          match: /\/observations/,
          respond: () => Response.json({ total_results: 0, results: [] }),
        },
      ]);
      http.install();
      try {
        const service = newService({
          minRequestIntervalMs: 100,
          maxConcurrentRequests: 1,
          dailyRequestBudget: 3,
        });
        const retryController = new AbortController();
        const retrying = expect(
          service.searchObservations(
            { place_id: 10 },
            new Set(),
            createMockContext({ signal: retryController.signal }),
          ),
        ).rejects.toMatchObject({ name: 'AbortError' });

        // Attempt 1 returned 503 (unit 1) and entered backoff (~2000 ms).
        await vi.advanceTimersByTimeAsync(200);
        const holding = service.searchObservations(
          { place_id: 20 },
          new Set(),
          createMockContext(),
        );
        // Advance past retry backoff so attempt 2 is queued behind `holding`.
        await vi.advanceTimersByTimeAsync(3000);
        retryController.abort(new DOMException('Cancelled queued retry', 'AbortError'));
        await retrying;

        blocker.resolve(Response.json({ total_results: 0, results: [] }));
        await holding;

        // Unit 3 is still available because the aborted retry attempt never dispatched.
        await service.searchObservations({ place_id: 30 }, new Set(), createMockContext());
        expect(http.calls).toHaveLength(3);
      } finally {
        http.restore();
      }
    }

    // 3. A completed retry still charges one daily budget unit per dispatched attempt.
    {
      let attempt = 0;
      const http = createFetchMock([
        {
          match: /\/observations/,
          respond: () => {
            attempt += 1;
            if (attempt === 1) return new Response('unavailable', { status: 503 });
            return Response.json({ total_results: 0, results: [] });
          },
        },
      ]);
      http.install();
      try {
        const service = newService({ minRequestIntervalMs: 100, dailyRequestBudget: 2 });
        const recovered = service.searchObservations(
          { place_id: 40 },
          new Set(),
          createMockContext(),
        );
        await vi.advanceTimersByTimeAsync(3000);
        await recovered;
        expect(http.calls).toHaveLength(2);
        await expect(
          service.searchObservations({ place_id: 41 }, new Set(), createMockContext()),
        ).rejects.toMatchObject({
          data: { reason: 'rate_budget_exhausted', retryable: false },
        });
      } finally {
        http.restore();
      }
    }
  });
});

describe('outbound request headers', () => {
  it('sends the configured User-Agent and never sends an Authorization header', async () => {
    const http = createFetchMock([
      { match: /\/controlled_terms/, respond: () => Response.json({ results: [] }) },
    ]);
    http.install();
    try {
      const service = newService({
        userAgent: 'inaturalist-mcp-server/test (+https://example.test)',
      });
      const ctx = createMockContext();

      await service.getControlledTerms(ctx);

      const request = http.calls[0]?.request;
      expect(request?.headers.get('User-Agent')).toBe(
        'inaturalist-mcp-server/test (+https://example.test)',
      );
      expect(request?.headers.get('Authorization')).toBeNull();
    } finally {
      http.restore();
    }
  });
});

describe('upstream error mapping', () => {
  it('maps an unknown place without exposing the upstream body or URL', async () => {
    const http = createFetchMock([
      {
        match: /\/observations/,
        respond: () =>
          Response.json({ error: 'Unknown place_id 99999999', status: 422 }, { status: 422 }),
      },
    ]);
    http.install();
    try {
      await expect(
        newService().searchObservations({ place_id: 99999999 }, new Set(), createMockContext()),
      ).rejects.toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        data: { reason: 'unknown_place_id', retryable: false },
      });
      expect(http.calls).toHaveLength(1);
    } finally {
      http.restore();
    }
  });
  it('maps a 422 "Unknown taxon_id" body to a typed unknown_taxon_id error', async () => {
    const http = createFetchMock([
      {
        match: /\/observations\?/,
        respond: () =>
          new Response(JSON.stringify({ error: 'Unknown taxon_id 999999999', status: 422 }), {
            status: 422,
          }),
      },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();

      await expect(
        service.searchObservations(
          { taxon_id: 999_999_999, per_page: 20, page: 1 },
          new Set(),
          ctx,
        ),
      ).rejects.toMatchObject({ data: { reason: 'unknown_taxon_id' } });
    } finally {
      http.restore();
    }
  });

  it('keeps the upstream path out of the caller-facing unknown_taxon_id data', async () => {
    // error.data reaches structuredContent.error.data on the wire. The recovery
    // hint already names the fix, so the internal REST path adds nothing a
    // caller can act on.
    const http = createFetchMock([
      {
        match: /\/identifications\/similar_species/,
        respond: () =>
          new Response(JSON.stringify({ error: 'Unknown taxon_id 999999999', status: 422 }), {
            status: 422,
          }),
      },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();

      const error = await service
        .getSimilarSpecies({ taxon_id: 999_999_999 }, ctx)
        .then(() => undefined)
        .catch((err: unknown) => err);

      expect(error).toMatchObject({ data: { reason: 'unknown_taxon_id' } });
      expect((error as McpError).data).not.toHaveProperty('endpoint');
    } finally {
      http.restore();
    }
  });

  it("leaves the recovery hint to the calling tool's error contract", async () => {
    // The service throws the reason alone; the tool handler factory fills the
    // hint from whichever tool's errors[] declares that reason.
    const http = createFetchMock([
      {
        match: /\/observations\/popular_field_values/,
        respond: () =>
          new Response(JSON.stringify({ error: 'Unknown taxon_id 999999999', status: 422 }), {
            status: 422,
          }),
      },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();

      const error = await service
        .getObservedUsage(999_999_999, ctx)
        .then(() => undefined)
        .catch((err: unknown) => err);

      expect(error).toMatchObject({ data: { reason: 'unknown_taxon_id', retryable: false } });
      expect((error as McpError).data).not.toHaveProperty('recovery');
    } finally {
      http.restore();
    }
  });

  it('maps a 422 "is not genus or finer" body to a typed taxon_rank_too_coarse error with no upstream path', async () => {
    // The body is the one upstream returned live for taxon_id=3 (Aves, class).
    const http = createFetchMock([
      {
        match: /\/identifications\/similar_species\?taxon_id=3$/,
        respond: () =>
          new Response(JSON.stringify({ error: 'Taxon 3 is not genus or finer', status: 422 }), {
            status: 422,
          }),
      },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();

      const error = await service
        .getSimilarSpecies({ taxon_id: 3 }, ctx)
        .then(() => undefined)
        .catch((err: unknown) => err);

      expect(error).toBeInstanceOf(McpError);
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        data: { reason: 'taxon_rank_too_coarse', retryable: false },
      });
      expect((error as McpError).data).not.toHaveProperty('endpoint');
      expect((error as McpError).data).not.toHaveProperty('body');
      // A 422 is an expected status, so the mapped error settles in one attempt.
      expect(http.calls).toHaveLength(1);
    } finally {
      http.restore();
    }
  });

  it('still maps "Unknown taxon_id" to unknown_taxon_id on the similar-species endpoint beside the rank-floor case', async () => {
    const http = createFetchMock([
      {
        match: /\/identifications\/similar_species/,
        respond: () =>
          new Response(JSON.stringify({ error: 'Unknown taxon_id 999999999', status: 422 }), {
            status: 422,
          }),
      },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();

      await expect(service.getSimilarSpecies({ taxon_id: 999_999_999 }, ctx)).rejects.toMatchObject(
        { code: JsonRpcErrorCode.ValidationError, data: { reason: 'unknown_taxon_id' } },
      );
    } finally {
      http.restore();
    }
  });

  it.each([
    ['an unknown user id', 'Unknown user_id 999999999'],
    [
      'an unknown login, which upstream also reports as user_id',
      'Unknown user_id zz-no-such-login-xq9',
    ],
  ])('maps a 422 naming %s to unknown_user', async (_label, body) => {
    const http = createFetchMock([
      {
        match: /\/observations\/species_counts\?/,
        respond: () => new Response(JSON.stringify({ error: body, status: 422 }), { status: 422 }),
      },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();

      const error = await service
        .getSpeciesCounts({ user_login: 'x', page: 1, per_page: 25 }, ctx)
        .then(() => undefined)
        .catch((err: unknown) => err);

      expect(error).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        data: { reason: 'unknown_user', retryable: false },
      });
      expect((error as McpError).data).not.toHaveProperty('body');
      expect(http.calls).toHaveLength(1);
    } finally {
      http.restore();
    }
  });

  /** Bodies upstream returned live for an unknown login and a whitespace-only value. */
  it.each([
    ['observations', 'ident_user_id', 'Unknown ident_user_id: [zz-no-such-login-xq9]'],
    ['observations', 'ident_user_id', 'Unknown ident_user_id: [ ]'],
    ['observations/species_counts', 'ident_user_id', 'Unknown ident_user_id: [999999999]'],
    ['observations', 'unobserved_by_user_id', 'Unknown unobserved_by_user_id 999999999'],
    [
      'observations/species_counts',
      'unobserved_by_user_id',
      'Unknown unobserved_by_user_id zz-no-such-login-xq9',
    ],
    ['observations/species_counts', 'unobserved_by_user_id', 'Unknown unobserved_by_user_id  '],
  ] as const)(
    'maps a 422 from %s naming an unknown %s to unknown_user, naming the field',
    async (endpoint, field, body) => {
      const http = createFetchMock([
        {
          match: (request) => new URL(request.url).pathname === `/v1/${endpoint}`,
          respond: () =>
            new Response(JSON.stringify({ error: body, status: 422 }), { status: 422 }),
        },
      ]);
      http.install();
      try {
        const service = newService();
        const params = { [field]: 'zz-no-such-login-xq9', page: 1, per_page: 10 };
        const call =
          endpoint === 'observations'
            ? service.searchObservations(params, new Set(), createMockContext())
            : service.getSpeciesCounts(params, createMockContext());
        const error = await call.then(() => undefined).catch((err: unknown) => err);

        expect(error).toBeInstanceOf(McpError);
        expect(error).toMatchObject({
          code: JsonRpcErrorCode.ValidationError,
          data: { reason: 'unknown_user', retryable: false },
        });
        expect((error as McpError).message).toContain(field);
        expect((error as McpError).data).not.toHaveProperty('body');
        expect(http.calls).toHaveLength(1);
      } finally {
        http.restore();
      }
    },
  );

  it('maps a 422 "Unknown project_id" body to unknown_project_id', async () => {
    const http = createFetchMock([
      {
        match: /\/observations\?/,
        respond: () =>
          new Response(JSON.stringify({ error: 'Unknown project_id: [999999999]', status: 422 }), {
            status: 422,
          }),
      },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();

      await expect(
        service.searchObservations({ project_id: 999_999_999, per_page: 10 }, new Set(), ctx),
      ).rejects.toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        data: { reason: 'unknown_project_id', retryable: false },
      });
      expect(http.calls).toHaveLength(1);
    } finally {
      http.restore();
    }
  });

  it('leaves an unrelated upstream error unchanged (a 422 whose body does not name an unknown taxon_id)', async () => {
    const http = createFetchMock([
      {
        match: /\/observations\?/,
        respond: () =>
          new Response(JSON.stringify({ error: 'Some other validation problem', status: 422 }), {
            status: 422,
          }),
      },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();

      // 422 is expected/non-retried regardless of body, so this settles in one
      // attempt without needing to fake the retry backoff clock.
      await expect(
        service.searchObservations({ per_page: 20, page: 1 }, new Set(), ctx),
      ).rejects.not.toMatchObject({ data: { reason: 'unknown_taxon_id' } });
    } finally {
      http.restore();
    }
  });
});

describe('getObservations id resolution', () => {
  it('reports a requested id upstream did not return as unresolved, per id', async () => {
    const http = createFetchMock([
      {
        match: /\/observations\/1,2,999999999999/,
        respond: () =>
          Response.json({
            total_results: 2,
            results: [
              { id: 1, taxon: null },
              { id: 2, taxon: null },
            ],
          }),
      },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();

      const { observations, unresolved } = await service.getObservations(
        [1, 2, 999_999_999_999],
        new Set(),
        ctx,
      );

      expect(observations.map((o) => o.id)).toEqual([1, 2]);
      expect(unresolved).toEqual([999_999_999_999]);
    } finally {
      http.restore();
    }
  });

  it('fetches the observation and the controlled-term vocabulary concurrently when annotations are included', async () => {
    // Both requests are independent, so they run through Promise.all rather
    // than one after the other — this exercises that the vocabulary from the
    // second request still lands in the decoded annotation.
    const http = createFetchMock([
      {
        match: /\/observations\/1$/,
        respond: () => Response.json({ total_results: 1, results: [rawObservation({ id: 1 })] }),
      },
      {
        match: /\/controlled_terms/,
        respond: () => Response.json({ results: [rawControlledTerm()] }),
      },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();

      const { observations } = await service.getObservations([1], new Set(['annotations']), ctx);

      expect(observations[0]?.annotations).toEqual([
        expect.objectContaining({ attribute: 'Life Stage', value: 'Larva' }),
      ]);
      expect(http.calls).toHaveLength(2);
    } finally {
      http.restore();
    }
  });
});

describe('name resolution field mapping', () => {
  it('maps a user record to its display name and its login separately', async () => {
    const http = createFetchMock([
      {
        match: /\/search\?/,
        respond: () =>
          Response.json({
            total_results: 1,
            results: [
              rawSearchResult({
                type: 'User',
                score: 9.750655,
                matches: ['kueda'],
                record: {
                  id: 1,
                  login: 'kueda',
                  name: 'Ken-ichi Ueda',
                  observations_count: 56317,
                },
              }),
            ],
          }),
      },
    ]);
    http.install();
    try {
      const { candidates } = await newService().searchRecords(
        { q: 'kueda', sources: 'users', limit: 10 },
        createMockContext(),
      );

      expect(candidates).toEqual([
        {
          kind: 'user',
          id: 1,
          name: 'Ken-ichi Ueda',
          login: 'kueda',
          matched_term: 'kueda',
          score: 9.750655,
          observations_count: 56317,
        },
      ]);
    } finally {
      http.restore();
    }
  });

  /**
   * Upstream sends a missing display name both ways — `/search?q=xx&sources=users`
   * returned `name: null` on some members and `name: ""` on others (2026-09-22).
   */
  it.each([
    ['null', null],
    ['an empty string', ''],
  ])('falls back to the login for name when the display name is %s', async (_label, name) => {
    const http = createFetchMock([
      {
        match: /\/search\?/,
        respond: () =>
          Response.json({
            total_results: 1,
            results: [rawSearchResult({ type: 'User', record: { id: 7, login: 'solo', name } })],
          }),
      },
    ]);
    http.install();
    try {
      const { candidates } = await newService().searchRecords(
        { q: 'solo', sources: 'users', limit: 10 },
        createMockContext(),
      );

      expect(candidates[0]).toMatchObject({ kind: 'user', name: 'solo', login: 'solo' });
    } finally {
      http.restore();
    }
  });

  it('carries no login on a taxon, place, or project candidate', async () => {
    const http = createFetchMock([
      {
        match: /\/search\?/,
        respond: () =>
          Response.json({
            total_results: 3,
            results: [
              rawSearchResult(),
              rawSearchResult({
                type: 'Place',
                record: { id: 14, name: 'California', display_name: 'California, US' },
              }),
              rawSearchResult({
                type: 'Project',
                record: { id: 5, title: 'City Nature Challenge', slug: 'cnc' },
              }),
            ],
          }),
      },
    ]);
    http.install();
    try {
      const { candidates } = await newService().searchRecords(
        { q: 'c', limit: 10 },
        createMockContext(),
      );

      expect(candidates.map((candidate) => candidate.kind)).toEqual(['taxon', 'place', 'project']);
      for (const candidate of candidates) expect(candidate).not.toHaveProperty('login');
    } finally {
      http.restore();
    }
  });

  /**
   * Place, project, and user records reach the same candidate builder as taxa,
   * so whatever lifecycle keys their raw records happen to carry must not leak
   * onto them.
   */
  it('projects place, project, and user candidates without any taxon lifecycle field', async () => {
    const http = createFetchMock([
      {
        match: /\/search\?/,
        respond: () =>
          Response.json({
            total_results: 3,
            results: [
              rawSearchResult({
                type: 'Place',
                score: 4.5,
                matches: ['California'],
                record: {
                  id: 14,
                  name: 'California',
                  display_name: 'California, US',
                  slug: 'california-us',
                  is_active: true,
                  current_synonymous_taxon_ids: null,
                },
              }),
              rawSearchResult({
                type: 'Project',
                score: 3.25,
                matches: ['City Nature Challenge'],
                record: {
                  id: 5,
                  title: 'City Nature Challenge',
                  slug: 'cnc',
                  is_active: false,
                  current_synonymous_taxon_ids: [1],
                },
              }),
              rawSearchResult({
                type: 'User',
                score: 2,
                matches: ['kueda'],
                record: { id: 1, login: 'kueda', name: 'Ken-ichi Ueda', is_active: true },
              }),
            ],
          }),
      },
    ]);
    http.install();
    try {
      const { candidates } = await newService().searchRecords(
        { q: 'c', limit: 10 },
        createMockContext(),
      );

      expect(candidates).toEqual([
        {
          kind: 'place',
          id: 14,
          name: 'California',
          display_name: 'California, US',
          slug: 'california-us',
          matched_term: 'California',
          score: 4.5,
        },
        {
          kind: 'project',
          id: 5,
          name: 'City Nature Challenge',
          slug: 'cnc',
          url: 'https://www.inaturalist.org/projects/cnc',
          matched_term: 'City Nature Challenge',
          score: 3.25,
        },
        {
          kind: 'user',
          id: 1,
          name: 'Ken-ichi Ueda',
          login: 'kueda',
          matched_term: 'kueda',
          score: 2,
        },
      ]);
    } finally {
      http.restore();
    }
  });

  /**
   * After a taxonomic change the old id is inactive. Upstream name matching
   * ranks active taxa only, so an inactive candidate arrives through a numeric
   * id: 21373 (Bufo bufo, split into 134693 and 326296) and 1522336 (Datura
   * innoxia, no recorded successor), as /v1/taxa/autocomplete returned them.
   */
  it.each([
    ['a split', 21373, [134693, 326296]],
    ['no recorded successor', 1522336, []],
  ])(
    'relays is_active false and the successor array on an inactive taxon with %s',
    async (_label, id, successors) => {
      const http = createFetchMock([
        {
          match: /\/taxa\/autocomplete\?/,
          respond: () =>
            Response.json({
              total_results: 1,
              results: [
                rawTaxon({ id, is_active: false, current_synonymous_taxon_ids: successors }),
              ],
            }),
        },
      ]);
      http.install();
      try {
        const { candidates } = await newService().autocompleteTaxa(
          { q: String(id), limit: 10 },
          createMockContext(),
        );

        expect(candidates).toHaveLength(1);
        expect(candidates[0]).toMatchObject({
          kind: 'taxon',
          id,
          is_active: false,
          current_synonymous_taxon_ids: successors,
        });
      } finally {
        http.restore();
      }
    },
  );

  it('relays is_active true and no successor key on an active taxon, on both taxon routes', async () => {
    const active = rawTaxon({ id: 326296, is_active: true, current_synonymous_taxon_ids: null });
    const http = createFetchMock([
      {
        match: /\/taxa\/autocomplete\?/,
        respond: () => Response.json({ total_results: 1, results: [active] }),
      },
      {
        match: /\/search\?/,
        respond: () =>
          Response.json({ total_results: 1, results: [rawSearchResult({ record: active })] }),
      },
    ]);
    http.install();
    try {
      const service = newService();
      const autocomplete = await service.autocompleteTaxa(
        { q: 'Bufo bufo', limit: 10 },
        createMockContext(),
      );
      const search = await service.searchRecords(
        { q: 'Bufo bufo', limit: 10 },
        createMockContext(),
      );

      for (const candidate of [autocomplete.candidates[0], search.candidates[0]]) {
        expect(candidate).toMatchObject({ kind: 'taxon', id: 326296, is_active: true });
        expect(candidate).not.toHaveProperty('current_synonymous_taxon_ids');
      }
    } finally {
      http.restore();
    }
  });

  it('omits is_active on a taxon candidate whose record carries none, rather than inventing one', async () => {
    const http = createFetchMock([
      {
        match: /\/taxa\/autocomplete\?/,
        respond: () => Response.json({ total_results: 1, results: [rawTaxon()] }),
      },
    ]);
    http.install();
    try {
      const { candidates } = await newService().autocompleteTaxa(
        { q: 'monarch', limit: 10 },
        createMockContext(),
      );
      expect(candidates[0]).not.toHaveProperty('is_active');
      expect(candidates[0]).not.toHaveProperty('current_synonymous_taxon_ids');
    } finally {
      http.restore();
    }
  });

  /**
   * /taxa/autocomplete returns related taxa past the requested per_page, and
   * the service relays what it is given — the tool applies limit itself.
   */
  it('relays every taxon autocomplete result, without slicing to limit', async () => {
    const http = createFetchMock([
      {
        match: /\/taxa\/autocomplete\?/,
        respond: () =>
          Response.json({
            total_results: 198,
            results: [1, 2, 3, 4].map((id) => rawTaxon({ id })),
          }),
      },
    ]);
    http.install();
    try {
      const { total, candidates } = await newService().autocompleteTaxa(
        { q: 'monarch', limit: 1 },
        createMockContext(),
      );

      expect(http.calls[0]?.request.url).toContain('per_page=1');
      expect(total).toBe(198);
      expect(candidates.map((candidate) => candidate.id)).toEqual([1, 2, 3, 4]);
    } finally {
      http.restore();
    }
  });

  it('recognizes positive decimal taxon IDs in isNumericTaxonQuery', () => {
    for (const id of ['1', '7', '48662', '999999999']) {
      expect(isNumericTaxonQuery(id)).toBe(true);
    }
  });

  it('rejects whitespace, zero, negative, leading-zero, padded, hex, and scientific strings in isNumericTaxonQuery and routes explicit pages to /taxa', async () => {
    for (const nonId of [
      '',
      ' ',
      '\t',
      '\u00a0',
      '0',
      '-1',
      '+48662',
      '048662',
      ' 48662 ',
      '0x10',
      '1e3',
      '48662.0',
    ]) {
      expect(isNumericTaxonQuery(nonId)).toBe(false);
    }

    const http = createFetchMock([
      {
        match: (req) => new URL(req.url).origin === 'https://api.inaturalist.org',
        respond: () => Response.json({ total_results: 0, results: [] }),
      },
    ]);
    http.install();
    try {
      const service = newService();
      const ctx = createMockContext();
      for (const q of ['048662', ' 48662 ', '0', '-1']) {
        await service.autocompleteTaxa({ q, limit: 10, page: 1 }, ctx);
      }
      expect(http.calls).toHaveLength(4);
      for (const call of http.calls) {
        const url = new URL(call.request.url);
        expect(url.pathname).toBe('/v1/taxa');
        expect(url.searchParams.get('page')).toBe('1');
        expect(url.searchParams.get('order_by')).toBe('id');
        expect(url.searchParams.get('order')).toBe('asc');
      }
    } finally {
      http.restore();
    }
  });
});

describe('isNumericTaxonQuery timing', () => {
  const SIZES = [5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 320_000];
  const SIZE_CPU_BOUND_MICROS = 2_000_000;
  const NO_WALL_CLOCK_TIMEOUT = 0;
  const shapes = [
    { build: (size: number) => '9'.repeat(size), expected: true },
    { build: (size: number) => '!'.repeat(size), expected: false },
    {
      build: (size: number) => `${'§1 x'.repeat(Math.ceil(size / 4)).slice(0, size)}\ny`,
      expected: false,
    },
    {
      build: (size: number) => '  \r\n'.repeat(Math.ceil(size / 4)).slice(0, size),
      expected: false,
    },
  ];

  it.each(shapes.map((entry, index) => ({ ...entry, index })))(
    'bounds work across doubling input sizes, shape $index',
    ({ build, expected }) => {
      const timings: number[] = [];
      for (const size of SIZES) {
        const value = build(size);
        isNumericTaxonQuery(value);
        const start = process.threadCpuUsage();
        for (let run = 0; run < 200; run++) {
          expect(isNumericTaxonQuery(value)).toBe(expected);
        }
        const cpu = process.threadCpuUsage(start);
        const micros = cpu.user + cpu.system;
        expect(micros).toBeLessThan(SIZE_CPU_BOUND_MICROS);
        timings.push(micros);
      }
      expect(timings.at(-1)! / Math.max(timings[0]!, 50)).toBeLessThan(256);
    },
    NO_WALL_CLOCK_TIMEOUT,
  );
});

describe('searchIdentifications two-tier taxon resolution, taxon_change, filters, and sighting context', () => {
  it('resolves stripped proposal taxa in Tier 1 order (exact oi.id > page embedded > page observation.taxon) with 0 extra requests', async () => {
    const http = createFetchMock([
      {
        match: /\/v1\/identifications\?/,
        respond: () =>
          Response.json({
            total_results: 3,
            results: [
              // Row 1: exact oi.id === row.id match takes precedence over another embedded entry for the same taxon.id.
              {
                id: 940222575,
                user: { login: 'id_one' },
                current: false,
                category: 'maverick',
                disagreement: null,
                vision: false,
                own_observation: false,
                taxon_change: null,
                taxon: { id: 5085, rank: 'genus', is_active: true },
                observation: {
                  id: 300001,
                  observed_on: '2026-08-01',
                  user: { login: 'obs_one' },
                  place_guess: 'Seattle, WA',
                  quality_grade: 'research',
                  taxon: {
                    id: 1579017,
                    name: 'Astur cooperii',
                    rank: 'species',
                    preferred_common_name: "Cooper's Hawk",
                    iconic_taxon_name: 'Aves',
                    is_active: true,
                  },
                  identifications: [
                    {
                      id: 940000000,
                      taxon: {
                        id: 5085,
                        name: 'Other Embedded Copy',
                        rank: 'genus',
                        preferred_common_name: 'Other Common',
                        iconic_taxon_name: 'Aves',
                        is_active: false,
                      },
                    },
                    {
                      id: 940222575,
                      taxon: {
                        id: 5085,
                        name: 'Accipiter',
                        rank: 'genus',
                        preferred_common_name: 'True Accipiters',
                        iconic_taxon_name: 'Aves',
                        is_active: true,
                      },
                    },
                  ],
                },
              },
              // Row 2: no observation.identifications, resolves from page embedded taxon 5085.
              {
                id: 940222576,
                user: { login: 'id_two' },
                current: true,
                category: 'supporting',
                own_observation: true,
                taxon_change: { id: 147312, type: 'TaxonSwap' },
                taxon: { id: 5085, rank: 'genus', is_active: false },
                observation: null,
              },
              // Row 3: resolves from page observation.taxon 1579017 (preserving row.taxon.rank/is_active).
              {
                id: 940222577,
                user: { login: 'id_three' },
                current: true,
                category: 'improving',
                own_observation: null,
                taxon_change: null,
                taxon: { id: 1579017, rank: 'species', is_active: true },
                observation: null,
              },
            ],
          }),
      },
    ]);
    http.install();
    try {
      const result = await newService().searchIdentifications(
        { is_change: false, taxon_active: true },
        { page: 1, per_page: 3 },
        createMockContext(),
      );
      expect(http.calls).toHaveLength(1);
      const params = Object.fromEntries(new URL(http.calls[0]!.request.url).searchParams);
      expect(params).toMatchObject({ is_change: 'false', taxon_active: 'true' });

      expect(result.identifications[0]).toMatchObject({
        id: 940222575,
        own_observation: false,
        taxon_change: null,
        taxon: {
          id: 5085,
          name: 'Accipiter',
          common_name: 'True Accipiters',
          iconic_taxon_name: 'Aves',
          rank: 'genus',
          is_active: true,
        },
        observation: {
          id: 300001,
          observed_on: '2026-08-01',
          observer: 'obs_one',
          place_guess: 'Seattle, WA',
        },
      });
      // Row 2 keeps its own row.taxon.is_active (false) while pulling name from page embedded taxa.
      expect(result.identifications[1]).toMatchObject({
        id: 940222576,
        own_observation: true,
        taxon_change: { id: 147312, type: 'TaxonSwap' },
        taxon: { id: 5085, name: 'Other Embedded Copy', rank: 'genus', is_active: false },
      });
      // Row 3 resolves from page observation.taxon 1579017.
      expect(result.identifications[2]).toMatchObject({
        id: 940222577,
        own_observation: null,
        taxon: {
          id: 1579017,
          name: 'Astur cooperii',
          common_name: "Cooper's Hawk",
          iconic_taxon_name: 'Aves',
          rank: 'species',
          is_active: true,
        },
      });
    } finally {
      http.restore();
    }
  });

  it('uses /v1/taxa/{id} cache first, batches remaining IDs via supplemental /v1/taxa?id=...&is_active=any, and never writes into /v1/taxa/{id} keys', async () => {
    const http = createFetchMock([
      {
        match: /\/v1\/identifications\?/,
        respond: () =>
          Response.json({
            total_results: 4,
            results: [
              { id: 1, taxon: { id: 118970, rank: 'species', is_active: true }, observation: null },
              { id: 2, taxon: { id: 5112, rank: 'species', is_active: false }, observation: null },
              { id: 3, taxon: { id: 121519, rank: 'species', is_active: true }, observation: null },
              // Duplicate uncached ID 5112 should be deduplicated in the batch query.
              { id: 4, taxon: { id: 5112, rank: 'species', is_active: false }, observation: null },
            ],
          }),
      },
      {
        match: /\/v1\/taxa\?/,
        respond: () =>
          Response.json({
            total_results: 2,
            results: [
              {
                id: 5112,
                name: 'Accipiter cooperii',
                rank: 'species',
                preferred_common_name: "Cooper's Hawk",
                iconic_taxon_name: 'Aves',
                is_active: false,
              },
              {
                id: 121519,
                name: 'Bombus affinis',
                rank: 'species',
                preferred_common_name: 'Rusty-patched Bumble Bee',
                iconic_taxon_name: 'Insecta',
                is_active: true,
              },
            ],
          }),
      },
    ]);
    http.install();
    try {
      const ctx = createMockContext();
      const keyFor = (id: number) =>
        `inat/taxa/${Buffer.from(`https://api.inaturalist.org/v1/taxa/${id}`, 'utf8').toString('base64url')}`;
      await ctx.state.set(keyFor(118970), {
        results: [
          {
            id: 118970,
            name: 'Bombus impatiens',
            rank: 'species',
            preferred_common_name: 'Common Eastern Bumble Bee',
            iconic_taxon_name: 'Insecta',
            is_active: true,
          },
        ],
      });

      const result = await newService().searchIdentifications({}, { page: 1, per_page: 4 }, ctx);
      expect(http.calls).toHaveLength(2);
      const batchUrl = new URL(http.calls[1]!.request.url);
      expect(batchUrl.pathname).toBe('/v1/taxa');
      expect(Object.fromEntries(batchUrl.searchParams)).toEqual({
        id: '5112,121519',
        is_active: 'any',
        per_page: '2',
      });

      expect(result.identifications.map((r) => r.taxon?.name)).toEqual([
        'Bombus impatiens',
        'Accipiter cooperii',
        'Bombus affinis',
        'Accipiter cooperii',
      ]);
      // Partial batch records MUST NOT be written into single-taxon /v1/taxa/{id} profile cache keys.
      expect(await ctx.state.get(keyFor(5112))).toBeNull();
      expect(await ctx.state.get(keyFor(121519))).toBeNull();
    } finally {
      http.restore();
    }
  });

  it('fails soft when Tier 2 skips on exhausted budget, and forwards is_change/taxon_active to identificationCategories', async () => {
    const http = createFetchMock([
      {
        match: /\/v1\/identifications\?/,
        respond: () =>
          Response.json({
            total_results: 1,
            results: [
              { id: 10, taxon: { id: 5112, rank: 'species', is_active: false }, observation: null },
            ],
          }),
      },
      {
        match: /\/v1\/identifications\/categories\?/,
        respond: () => Response.json({ results: [{ category: 'maverick', count: 5 }] }),
      },
    ]);
    http.install();
    try {
      // Budget = 1: primary /v1/identifications succeeds; Tier 2 degrades cleanly without failing primary.
      const tight = new INaturalistService({
        userAgent: 'inaturalist-mcp-server/test',
        minRequestIntervalMs: 0,
        maxConcurrentRequests: 4,
        dailyRequestBudget: 1,
      });
      const result = await tight.searchIdentifications(
        {},
        { page: 1, per_page: 1 },
        createMockContext(),
      );
      expect(http.calls).toHaveLength(1);
      expect(result.identifications[0]?.taxon).toEqual({
        id: 5112,
        name: null,
        rank: 'species',
        common_name: null,
        iconic_taxon_name: null,
        is_active: false,
      });

      const categories = await newService().identificationCategories(
        { is_change: true, taxon_active: false },
        createMockContext(),
      );
      expect(categories).toEqual([{ category: 'maverick', count: 5 }]);
      const catParams = Object.fromEntries(new URL(http.calls[1]!.request.url).searchParams);
      expect(catParams).toEqual({ is_change: 'true', taxon_active: 'false' });
    } finally {
      http.restore();
    }
  });
});
