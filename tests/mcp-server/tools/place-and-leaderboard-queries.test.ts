/**
 * @fileoverview Wire contracts for place batches and leaderboard cohorts.
 * @module tests/mcp-server/tools/place-and-leaderboard-queries.test
 */
import { createFetchMock, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { inaturalistFindPlaces as places } from '@/mcp-server/tools/definitions/inaturalist-find-places.tool.js';
import { inaturalistGetLeaderboard as leaderboard } from '@/mcp-server/tools/definitions/inaturalist-get-leaderboard.tool.js';
import * as api from '@/services/inaturalist/inaturalist-service.js';

let response: unknown;
let http: ReturnType<typeof createFetchMock>;
beforeEach(() => {
  response = { results: [], total_results: 0 };
  vi.spyOn(api, 'getINaturalistService').mockReturnValue(
    new api.INaturalistService({
      userAgent: 'inaturalist-mcp-server/test',
      minRequestIntervalMs: 0,
      maxConcurrentRequests: 4,
      dailyRequestBudget: 1000,
    }),
  );
  http = createFetchMock([
    {
      match: () => true,
      respond: () => (response instanceof Response ? response : Response.json(response)),
    },
  ]);
  http.install();
});
afterEach(() => {
  http.restore();
  vi.restoreAllMocks();
});

it('keeps blank q unset on a complete box and applies per_page to each list', async () => {
  response = { results: { standard: [], community: [] } };
  const result = await runToolContract(places, {
    q: '',
    swlat: 1,
    swlng: 2,
    nelat: 3,
    nelng: 4,
    per_page: 3,
  });
  expect(result.structuredContent).toMatchObject({ standard: [], community: [], cap: 6 });
  expect(http.calls.map((call) => call.request.url)).toEqual([
    'https://api.inaturalist.org/v1/places/nearby?nelat=3&nelng=4&per_page=3&swlat=1&swlng=2',
  ]);
});

it('matches place IDs in caller order across the distinct attempt boundary', async () => {
  response = {
    results: [
      { id: 50, admin_level: 20 },
      { id: 1, admin_level: null },
    ],
  };
  const ids = Array.from({ length: 50 }, (_, i) => i + 1);
  const result = await runToolContract(places, {
    q: '',
    place_id: [1, ...ids, 1, 51, 51],
    per_page: 300,
  });
  expect(http.calls.map((call) => call.request.url)).toEqual([
    `https://api.inaturalist.org/v1/places/${ids.join(',')}`,
  ]);
  expect(result.structuredContent).toMatchObject({
    places: [
      { id: 1, admin_level: null },
      { id: 50, admin_level: 20 },
    ],
    unresolved: ids.slice(1, -1).map((place_id) => ({ place_id })),
    deferred: [{ place_id: 51 }],
    totalCount: 51,
    shown: 2,
    cap: 50,
    truncated: true,
    notice: expect.stringContaining('deferred'),
  });
  const text = JSON.stringify(result.content);
  expect(text).toMatch(/id 1 .*id 50 /);
  expect(text).toContain(ids.slice(1, -1).join(', '));
  expect(text).toMatch(/Deferred.*51/);
  expect(text).not.toContain('per_page');
});

it('accounts for missing IDs without truncation at the submission limit', async () => {
  const result = await runToolContract(places, { place_id: Array(100).fill(31) });
  expect(result.structuredContent).toMatchObject({
    places: [],
    unresolved: [{ place_id: 31 }],
    deferred: [],
    totalCount: 1,
    shown: 0,
    cap: 50,
    truncated: false,
  });
  expect(JSON.stringify(result.content)).toMatch(/Unresolved.*31.*Deferred.*none/);
});
it('rejects unsupported batches and conflicting selectors before I/O', async () => {
  for (const place_id of [[], [0], [1.5], Array(101).fill(1)])
    expect(places.input.safeParse({ place_id }).success).toBe(false);
  for (const selector of [
    { q: 'Ohio' },
    { q: ' ' },
    { nelat: 0 },
    { nelng: 0 },
    { swlat: 0 },
    { swlng: 0 },
  ]) {
    const result = await runToolContract(places, { place_id: [31], ...selector });
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'invalid_geography' } },
    });
  }
  expect(http.calls).toHaveLength(0);
});
it('rejects malformed results instead of reporting misses', async () => {
  for (response of [{}, { results: {} }, { results: [{}] }, { results: [{ id: '31' }] }]) {
    expect((await runToolContract(places, { place_id: [31] })).isError).toBe(true);
  }
  expect(http.calls).toHaveLength(4);
  response = Response.json({ error: 'Bad Request', status: 400 }, { status: 400 });
  const failed = await runToolContract(places, { place_id: [31] });
  expect(failed.isError).toBe(true);
  expect(failed.structuredContent).not.toHaveProperty('unresolved');
});
it('omits empty filters and skips the vocabulary request', async () => {
  const result = await runToolContract(leaderboard, {
    kind: 'identifiers',
    term_id: [],
    term_value_id: [],
    month: [],
    captive: null,
  });
  expect(http.calls.map((call) => call.request.url)).toEqual([
    'https://api.inaturalist.org/v1/observations/identifiers?page=1&per_page=25&quality_grade=research',
  ]);
  expect(result.structuredContent).toMatchObject({
    notice: expect.stringContaining('were empty and ignored'),
  });
  expect(JSON.stringify(result.content)).not.toContain('Set captive');
});
it.each(['observers', 'identifiers'] as const)(
  'sends %s cohort filters and renders the applied defaults',
  async (kind) => {
    for (const captive of [undefined, true, false, null]) {
      const result = await runToolContract(leaderboard, {
        kind,
        captive,
        month: [9, 10],
        term_id: [1],
        term_value_id: [6, 7],
      });
      const applied = captive === undefined ? false : captive;
      const url = new URL(http.calls.at(-2)!.request.url);
      expect(url.pathname).toBe(`/v1/observations/${kind}`);
      expect(Object.fromEntries(url.searchParams)).toEqual({
        page: '1',
        per_page: '25',
        quality_grade: 'research',
        term_id: '1',
        term_value_id: '6,7',
        month: '9,10',
        ...(applied === null ? {} : { captive: String(applied) }),
      });
      expect(result.structuredContent).toMatchObject({
        applied_filters: { quality_grade: ['research'], captive: applied },
        notice: expect.stringContaining('Multiple annotation'),
      });
      const text = JSON.stringify(result.content);
      expect(text).toContain(`quality_grade research · captive: ${applied}`);
      expect(text).toContain('Multiple annotation');
      expect(text).toContain('month');
    }
  },
);
