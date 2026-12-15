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
import { INaturalistService } from '@/services/inaturalist/inaturalist-service.js';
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
      expect(await followup).toEqual({});
      await primary;
      expect(http.calls).toHaveLength(2);
      expect(http.calls[1]!.request.url).toBe('https://api.inaturalist.org/v1/observations');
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
});
