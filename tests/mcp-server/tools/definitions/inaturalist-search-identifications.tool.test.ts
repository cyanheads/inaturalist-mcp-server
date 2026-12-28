/** @fileoverview Identification search across transport, projection and both MCP surfaces. */
import {
  createFetchMock,
  createMockContext,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { inaturalistSearchIdentifications as tool } from '@/mcp-server/tools/definitions/inaturalist-search-identifications.tool.js';
import {
  getINaturalistService,
  INaturalistService,
} from '@/services/inaturalist/inaturalist-service.js';
import { markdownNodes, markdownText } from '../../../helpers/rendering-commonmark.js';

vi.mock('@/services/inaturalist/inaturalist-service.js', async (original) => ({
  ...(await original<typeof import('@/services/inaturalist/inaturalist-service.js')>()),
  getINaturalistService: vi.fn(),
}));

function useBudget(dailyRequestBudget: number) {
  vi.mocked(getINaturalistService).mockReturnValue(
    new INaturalistService({
      userAgent: 'inaturalist-mcp-server/test',
      minRequestIntervalMs: 0,
      maxConcurrentRequests: 4,
      dailyRequestBudget,
    }),
  );
}

let page: Response;
let categories: () => Response;
let http: ReturnType<typeof createFetchMock>;
beforeEach(() => {
  http = createFetchMock([
    { match: /\/identifications\?/, respond: () => page },
    { match: /\/identifications\/categories\?/, respond: () => categories() },
    {
      match: /\/taxa\/1$/,
      respond: () => Response.json({ results: [{ id: 1, is_active: false }] }),
    },
    { match: /\/taxa\/2$/, respond: () => Response.json({ results: [] }) },
  ]);
  useBudget(100);
  page = Response.json({ total_results: 1, results: [{ id: 9 }] });
  categories = () => Response.json({ results: [] });
  http.install();
});
afterEach(() => {
  http.restore();
});

it('sends the same filters on both routes and excludes the ID cursor from buckets', async () => {
  const body = `*x* <a> [url](https://example.test)\r\n${'z'.repeat(12000)}`;
  page = Response.json({
    total_results: 3,
    results: [
      {
        id: 9,
        user: { login: 'Ada' },
        current: false,
        category: 'maverick',
        vision: true,
        disagreement: false,
        hidden: true,
        body,
        created_at: '2024-02-29T23:00:00Z',
        taxon: { id: 11, rank: 'species', is_active: true },
        taxon_change: null,
        own_observation: false,
        observation: {
          id: 88,
          observed_on: '2024-02-28',
          user: { login: 'ObserverOne' },
          place_guess: 'Seattle, WA',
          taxon: { id: 22, name: 'Assigned', is_active: true },
          quality_grade: 'research',
          identifications: [
            {
              id: 9,
              taxon: {
                id: 11,
                name: 'Proposal',
                rank: 'species',
                preferred_common_name: 'Proposed Species',
                iconic_taxon_name: 'Insecta',
                is_active: true,
              },
            },
          ],
        },
      },
      { id: 7, hidden: false, body: '' },
    ],
  });
  categories = () => Response.json({ results: [{ category: 'maverick', count: 18 }] });
  const result = await runToolContract(tool, {
    taxon_id: 1,
    observation_taxon_id: 2,
    user_login: 'Ada',
    current: false,
    category: 'maverick',
    own_observation: false,
    place_id: 31,
    quality_grade: 'research',
    d1: '2024-02-29',
    d2: '2024-02-29',
    observed_d1: '2019-01-01',
    observed_d2: '2019-04-30',
    cursor: '10',
    per_page: 2,
    include_category_counts: true,
  });
  const wire = {
    taxon_id: '1',
    observation_taxon_id: '2',
    user_login: 'Ada',
    current: 'false',
    category: 'maverick',
    own_observation: 'false',
    place_id: '31',
    quality_grade: 'research',
    d1: '2024-02-29',
    d2: '2024-02-29T23:59:59Z',
    observed_d1: '2019-01-01',
    observed_d2: '2019-04-30',
  };
  const requests = new Map(
    http.calls.map(({ request }) => {
      const url = new URL(request.url);
      return [url.pathname, Object.fromEntries(url.searchParams)];
    }),
  );
  expect(requests.get('/v1/identifications')).toEqual({
    ...wire,
    id_below: '10',
    order_by: 'id',
    order: 'desc',
    per_page: '2',
  });
  expect(requests.get('/v1/identifications/categories')).toEqual(wire);
  expect(result.structuredContent).toMatchObject({
    identifications: [
      {
        id: 9,
        by: 'Ada',
        current: false,
        category: 'maverick',
        from_vision: true,
        disagreement: false,
        hidden: true,
        body,
        taxon: {
          id: 11,
          name: 'Proposal',
          common_name: 'Proposed Species',
          iconic_taxon_name: 'Insecta',
          rank: 'species',
          is_active: true,
        },
        taxon_change: null,
        own_observation: false,
        observation: {
          id: 88,
          taxon: { id: 22 },
          quality_grade: 'research',
          observed_on: '2024-02-28',
          observer: 'ObserverOne',
          place_guess: 'Seattle, WA',
        },
      },
      {
        id: 7,
        observation: null,
        taxon_change: null,
        own_observation: null,
        hidden: false,
        category: null,
        current: null,
        from_vision: null,
        body: '',
      },
    ],
    next_cursor: '7',
    has_more: true,
    total_results: 3,
    category_counts: [{ category: 'maverick', count: 18 }],
  });
  const markdown = result.content.map((block) => ('text' in block ? block.text : '')).join('\n');
  const text = markdownText(markdown);
  for (const value of [
    body,
    'maverick: 18',
    'Observation 88',
    'Assigned',
    'Proposal',
    'research',
    'Ada',
    '2024-02-29T23:00:00Z',
    'hidden: false',
    'hidden: true',
    'category not recorded',
    'current: false',
    'from image classifier: true',
    'Empty note',
    'next_cursor: 7',
    'taxon_id 1 is inactive',
    'observation_taxon_id 2 is unknown',
  ])
    expect(text).toContain(value);
  expect(markdownNodes(markdown).some((n) => n.type === 'block_quote')).toBe(true);
  expect(markdownNodes(markdown).some((n) => n.type === 'link')).toBe(false);
});
it('defaults to current across grades, without inventing hidden flags or counts', async () => {
  const result = await runToolContract(tool, {});
  expect(http.calls).toHaveLength(1);
  expect(Object.fromEntries(new URL(http.calls[0]!.request.url).searchParams)).toEqual({
    current: 'true',
    order_by: 'id',
    order: 'desc',
    per_page: '10',
    page: '1',
  });
  expect(result.structuredContent).toMatchObject({
    applied_filters: { current: true, page: 1, per_page: 10, include_category_counts: false },
    has_more: false,
    identifications: [{ id: 9, body: null }],
  });
  for (const surface of [result.structuredContent, result.content]) {
    expect(JSON.stringify(surface)).not.toContain('hidden');
    expect(JSON.stringify(surface)).not.toContain('Category counts');
  }
  expect(result.structuredContent).not.toHaveProperty('category_counts');
  expect(JSON.stringify(result.content)).toContain('No note recorded');
});
it.each([
  [{ page: 2 }, 1, 'past the last'],
  [{ cursor: '1' }, 0, 'walk is complete'],
  [{ observation_taxon_id: 2 }, 0, 'No matching'],
] as const)(
  'reports empty page %o separately from unavailable buckets',
  async (input, total_results, phrase) => {
    page = Response.json({ total_results, results: [] });
    const result = await runToolContract(tool, { ...input, include_category_counts: true });
    expect(result.structuredContent).toMatchObject({
      has_more: false,
      identifications: [],
      category_counts: [],
      notice: expect.stringContaining(phrase),
    });
    expect(JSON.stringify(result.content)).toContain(phrase);
    expect(JSON.stringify(result.content)).toContain('No buckets returned');
  },
);
it.each([503, 200])('preserves the primary page on unavailable buckets (%i)', async (status) => {
  categories = () => Response.json({ results: [{}] }, { status });
  const result = await runToolContract(tool, { include_category_counts: true });
  expect(result.structuredContent).toMatchObject({
    category_counts: null,
    identifications: [{ id: 9 }],
    notice: expect.stringContaining('unavailable'),
  });
  expect(JSON.stringify(result.content)).toContain('unavailable');
});
it('propagates cancellation while reading counts', async () => {
  const controller = new AbortController();
  categories = () => {
    controller.abort();
    return Response.json({ results: [] });
  };
  await expect(
    tool.handler(
      tool.input.parse({ include_category_counts: true }),
      createMockContext({ signal: controller.signal, errors: tool.errors }),
    ),
  ).rejects.toMatchObject({ name: 'AbortError' });
});
it('uses applied size at the window boundary and stops on a full last page', async () => {
  page = Response.json({
    total_results: 10000,
    results: Array.from({ length: 200 }, (_, i) => ({ id: 200 - i })),
  });
  const result = await runToolContract(tool, {
    per_page: 201,
    page: 50,
    user_id: 17,
    own_observation: true,
    include_category_counts: true,
  });
  expect(result.structuredContent).toMatchObject({
    shown: 200,
    has_more: false,
    cap: 200,
    notice: expect.stringContaining('clamped'),
  });
  expect(result.structuredContent).not.toHaveProperty('next_cursor');
  expect(JSON.stringify(result.content)).toContain('clamped');
  expect(Object.fromEntries(new URL(http.calls[1]!.request.url).searchParams)).toEqual({
    current: 'true',
    user_id: '17',
    own_observation: 'true',
  });
});
it.each([
  [{ user_id: 1, user_login: 'Ada' }, 'conflicting_identifier'],
  [{ page: 1, cursor: '4' }, 'conflicting_pagination'],
  [{ page: 51, per_page: 201 }, 'result_window_exceeded'],
  [{ d1: '2020-01-02', d2: '2020-01-01' }, 'inverted_date_range'],
  [{ observed_d1: '2020-01-02', observed_d2: '2020-01-01' }, 'inverted_date_range'],
] as const)('rejects %o before I/O', async (input, reason) => {
  const result = await runToolContract(tool, input);
  expect(result.structuredContent).toMatchObject({
    error: { data: { reason, recovery: { hint: expect.any(String) } } },
  });
  expect(JSON.stringify(result.content)).toContain(reason);
  expect(http.calls).toHaveLength(0);
});
it.each([
  { cursor: '0' },
  { cursor: '2147483648' },
  { category: 'bad' },
  { observed_d1: '2023-02-29' },
  { d2: '2024-02-30' },
  { user_login: ' ' },
  { user_login: 'any' },
  { user_login: 'a,b' },
  { per_page: 0 },
  { user_id: 0 },
  { place_id: -1 },
])('rejects invalid %o', (input) => {
  expect(tool.input.safeParse(input).success).toBe(false);
});
it.each([
  ['user_id', 'unknown_user', 'identifier'],
  ['taxon_id', 'unknown_taxon_id', 'proposed taxon'],
  ['place_id', 'unknown_place_id', 'inaturalist_find_places'],
] as const)('maps unknown %s', async (field, reason, hint) => {
  page = Response.json({ error: `Unknown ${field} 55`, status: 422 }, { status: 422 });
  const result = await runToolContract(tool, { [field]: 55 });
  expect(result.structuredContent).toMatchObject({
    error: { data: { reason, recovery: { hint: expect.stringContaining(hint) } } },
  });
  expect(JSON.stringify(result.content)).toContain(hint);
  expect(JSON.stringify(result)).not.toContain('observer');
});
it('preserves budget recovery', async () => {
  useBudget(0);
  const result = await runToolContract(tool, {});
  expect(result.structuredContent).toMatchObject({
    error: { data: { reason: 'rate_budget_exhausted' } },
  });
  expect(JSON.stringify(result.content)).toContain('UTC midnight');
});
it('rejects malformed pages without fabricating totals', async () => {
  page = Response.json({ results: [] });
  const result = await runToolContract(tool, {});
  expect(result.isError).toBe(true);
  expect(JSON.stringify(result.content)).toContain('invalid identification page');
});

it('resolves stripped proposal taxa via embedded observation.identifications with 0 extra requests and relays sighting context + taxon_change', async () => {
  page = Response.json({
    total_results: 2,
    results: [
      {
        id: 871031119,
        user: { login: 'jcbuck' },
        current: false,
        category: 'maverick',
        vision: false,
        disagreement: null,
        own_observation: true,
        taxon_change: null,
        body: null,
        created_at: '2026-08-14T20:15:00Z',
        taxon: {
          id: 118970,
          rank: 'species',
          rank_level: 10,
          iconic_taxon_id: 47158,
          is_active: true,
          min_species_taxon_id: 118970,
        },
        observation: {
          id: 391222438,
          observed_on: '2026-08-14',
          user: { login: 'jcbuck' },
          place_guess: 'Third St N, Stillwater, MN, US',
          quality_grade: 'research',
          taxon: {
            id: 121519,
            name: 'Bombus affinis',
            rank: 'species',
            preferred_common_name: 'Rusty-patched Bumble Bee',
            iconic_taxon_name: 'Insecta',
            is_active: true,
          },
          identifications: [
            {
              id: 871031119,
              taxon: {
                id: 118970,
                name: 'Bombus impatiens',
                rank: 'species',
                preferred_common_name: 'Common Eastern Bumble Bee',
                iconic_taxon_name: 'Insecta',
                is_active: true,
              },
            },
          ],
        },
      },
      {
        id: 558876062,
        user: { login: 'obs_two' },
        current: true,
        category: 'supporting',
        vision: false,
        disagreement: false,
        own_observation: false,
        taxon_change: { id: 147312, type: 'TaxonSwap' },
        body: null,
        created_at: '2024-11-01T10:00:00Z',
        taxon: {
          id: 1579017,
          rank: 'species',
          is_active: true,
        },
        observation: {
          id: 249553734,
          observed_on: '2024-10-30',
          user: { login: 'other_user' },
          place_guess: '',
          quality_grade: 'research',
          taxon: {
            id: 1579017,
            name: 'Astur cooperii',
            rank: 'species',
            preferred_common_name: "Cooper's Hawk",
            iconic_taxon_name: 'Aves',
            is_active: true,
          },
          identifications: [],
        },
      },
    ],
  });

  const result = await runToolContract(tool, {
    is_change: true,
    taxon_active: true,
    include_category_counts: true,
  });
  expect(result.isError).toBeFalsy();
  // Only /v1/identifications and /v1/identifications/categories — zero /v1/taxa calls!
  expect(http.calls.map(({ request }) => new URL(request.url).pathname)).toEqual([
    '/v1/identifications',
    '/v1/identifications/categories',
  ]);
  for (const call of http.calls) {
    const params = Object.fromEntries(new URL(call.request.url).searchParams);
    expect(params).toMatchObject({ is_change: 'true', taxon_active: 'true' });
  }
  expect(result.structuredContent).toMatchObject({
    identifications: [
      {
        id: 871031119,
        own_observation: true,
        taxon_change: null,
        taxon: {
          id: 118970,
          name: 'Bombus impatiens',
          common_name: 'Common Eastern Bumble Bee',
          iconic_taxon_name: 'Insecta',
          rank: 'species',
          is_active: true,
        },
        observation: {
          id: 391222438,
          observed_on: '2026-08-14',
          observer: 'jcbuck',
          place_guess: 'Third St N, Stillwater, MN, US',
        },
      },
      {
        id: 558876062,
        own_observation: false,
        taxon_change: { id: 147312, type: 'TaxonSwap' },
        taxon: {
          id: 1579017,
          name: 'Astur cooperii',
          common_name: "Cooper's Hawk",
          iconic_taxon_name: 'Aves',
          rank: 'species',
          is_active: true,
        },
        observation: {
          id: 249553734,
          observed_on: '2024-10-30',
          observer: 'other_user',
          place_guess: '',
        },
      },
    ],
  });
  const appliedFilters = (result.structuredContent as { applied_filters: Record<string, unknown> })
    .applied_filters;
  expect(appliedFilters).not.toHaveProperty('is_change');
  expect(appliedFilters).not.toHaveProperty('taxon_active');
  const markdown = result.content.map((block) => ('text' in block ? block.text : '')).join('\n');
  const text = markdownText(markdown);
  expect(text).toContain('Common Eastern Bumble Bee (Bombus impatiens)');
  expect(text).toContain('TaxonSwap #147312');
  expect(text).toContain('own_observation: true');
  expect(text).toContain('own_observation: false');
  expect(text).toContain('2026-08-14');
  expect(text).toContain('jcbuck');
  expect(text).toContain('Third St N, Stillwater, MN, US');
  expect(text).toContain('empty string');
  expect(markdown).toContain('> Third St N, Stillwater, MN, US');
});

it('falls back to supplemental /v1/taxa?id=...&is_active=any for uncached unnamed proposals and surfaces notice + name unavailable on soft failure', async () => {
  http.restore();
  let taxaStatus = 200;
  let taxaResults: unknown[] = [
    {
      id: 5112,
      name: 'Accipiter cooperii',
      rank: 'species',
      preferred_common_name: "Cooper's Hawk",
      iconic_taxon_name: 'Aves',
      is_active: false,
    },
  ];
  http = createFetchMock([
    {
      match: /\/identifications\?/,
      respond: () =>
        Response.json({
          total_results: 1,
          results: [
            {
              id: 558049093,
              user: { login: 'krack' },
              current: false,
              category: 'maverick',
              own_observation: true,
              taxon_change: null,
              taxon: { id: 5112, rank: 'species', is_active: false },
              observation: null,
            },
          ],
        }),
    },
    {
      match: /\/taxa\?/,
      respond: () => Response.json({ results: taxaResults }, { status: taxaStatus }),
    },
  ]);
  http.install();

  const resolved = await runToolContract(tool, {});
  expect(resolved.isError).toBeFalsy();
  expect(http.calls).toHaveLength(2);
  const taxaUrl = new URL(http.calls[1]!.request.url);
  expect(taxaUrl.pathname).toBe('/v1/taxa');
  expect(Object.fromEntries(taxaUrl.searchParams)).toEqual({
    id: '5112',
    is_active: 'any',
    per_page: '1',
  });
  expect(resolved.structuredContent).toMatchObject({
    identifications: [
      {
        id: 558049093,
        taxon: {
          id: 5112,
          name: 'Accipiter cooperii',
          common_name: "Cooper's Hawk",
          iconic_taxon_name: 'Aves',
          is_active: false,
        },
      },
    ],
  });
  expect(resolved.structuredContent).not.toHaveProperty('notice');

  // Soft-fail on 503 leaves taxon.name null, renders "name unavailable", and emits notice.
  taxaStatus = 503;
  taxaResults = [];
  const failed = await runToolContract(tool, {});
  expect(failed.isError).toBeFalsy();
  expect(failed.structuredContent).toMatchObject({
    identifications: [
      {
        id: 558049093,
        taxon: { id: 5112, name: null, rank: 'species', is_active: false },
      },
    ],
    notice: expect.stringContaining('proposed taxon names'),
  });
  const failText = failed.content.map((block) => ('text' in block ? block.text : '')).join('\n');
  expect(failText).toContain('name unavailable');
  expect(failText).not.toContain('name not recorded');
});

it('resolves unnamed proposals from pre-populated /v1/taxa/{id} cache with 0 extra requests and propagates caller abort', async () => {
  http.restore();
  const controller = new AbortController();
  let allowTaxa = false;
  http = createFetchMock([
    {
      match: /\/identifications\?/,
      respond: () =>
        Response.json({
          total_results: 1,
          results: [
            {
              id: 901,
              taxon: { id: 5112, rank: 'species', is_active: false },
              observation: null,
            },
          ],
        }),
    },
    {
      match: /\/taxa\?/,
      respond: () => {
        if (!allowTaxa) throw new Error('should not hit /v1/taxa on cache hit');
        controller.abort();
        return Response.json({ results: [] });
      },
    },
  ]);
  http.install();

  const ctx = createMockContext({ errors: tool.errors });
  const cacheKey = `inat/taxa/${Buffer.from('https://api.inaturalist.org/v1/taxa/5112', 'utf8').toString('base64url')}`;
  await ctx.state.set(cacheKey, {
    results: [
      {
        id: 5112,
        name: 'Accipiter cooperii',
        rank: 'species',
        preferred_common_name: "Cooper's Hawk",
        iconic_taxon_name: 'Aves',
        is_active: false,
      },
    ],
  });

  const cachedResult = await tool.handler(tool.input.parse({}), ctx);
  expect(http.calls).toHaveLength(1);
  expect(cachedResult.identifications[0]?.taxon).toEqual({
    id: 5112,
    name: 'Accipiter cooperii',
    rank: 'species',
    common_name: "Cooper's Hawk",
    iconic_taxon_name: 'Aves',
    is_active: false,
  });

  // Caller abort during Tier 2 supplemental lookup propagates AbortError.
  allowTaxa = true;
  await expect(
    tool.handler(
      tool.input.parse({}),
      createMockContext({ signal: controller.signal, errors: tool.errors }),
    ),
  ).rejects.toMatchObject({ name: 'AbortError' });
});

it('round-trips special characters in taxon_change.type, observer, and place_guess without inferring own_observation', async () => {
  const trickyType = 'Taxon*Swap* <tag>\n## Forged';
  const trickyObserver = 'obs_*1* <x>\n## Forged';
  const trickyPlace = '> *Locality* <b>1</b> &amp;\r\n## Forged';
  page = Response.json({
    total_results: 2,
    results: [
      {
        id: 501,
        user: { login: trickyObserver },
        // Omit own_observation even though user.login === observation.user.login: never infer.
        taxon_change: { id: 777, type: trickyType },
        taxon: { id: 1579017, rank: 'species', is_active: true },
        observation: {
          id: 9001,
          observed_on: '2026-08-14',
          user: { login: trickyObserver },
          place_guess: trickyPlace,
          quality_grade: 'research',
          taxon: {
            id: 1579017,
            name: 'Astur cooperii',
            rank: 'species',
            preferred_common_name: "Cooper's Hawk",
            iconic_taxon_name: 'Aves',
            is_active: true,
          },
        },
      },
      {
        id: 502,
        user: { login: 'reviewer' },
        taxon_change: null,
        taxon: null,
        observation: {
          id: 9002,
          observed_on: null,
          user: null,
          place_guess: null,
          quality_grade: 'needs_id',
          taxon: null,
        },
      },
    ],
  });

  const result = await runToolContract(tool, {});
  expect(result.isError).toBeFalsy();
  expect(result.structuredContent).toMatchObject({
    identifications: [
      {
        id: 501,
        own_observation: null,
        taxon_change: { id: 777, type: trickyType },
        observation: {
          id: 9001,
          observed_on: '2026-08-14',
          observer: trickyObserver,
          place_guess: trickyPlace,
        },
      },
      {
        id: 502,
        own_observation: null,
        observation: {
          id: 9002,
          observed_on: null,
          observer: null,
          place_guess: null,
        },
      },
    ],
  });

  const markdown = result.content.map((block) => ('text' in block ? block.text : '')).join('\n');
  const forgedLines = markdown.split(/\r\n|[\r\n]/).filter((line) => line.startsWith('## Forged'));
  expect(forgedLines).toEqual([]);
  const plain = markdownText(markdown);
  expect(plain).toContain(trickyType);
  expect(plain).toContain(trickyObserver);
  expect(plain).toContain(trickyPlace);
  expect(plain).toContain('own_observation: not recorded');
  expect(plain).toContain('Observer’s locality text: none');
  expect(
    markdownNodes(markdown).filter(
      (node) =>
        node.type === 'html_inline' || node.type === 'html_block' || node.type === 'heading',
    ),
  ).toEqual([]);
});

it('documents that current false includes taxon-change replacements on tool and field descriptions', () => {
  expect(tool.description).toContain('taxon change');
  expect(tool.description).toContain('taxon_active false for proposals on retired taxa');
  expect(tool.description).toContain('is_change true selects the proposals a taxon change added');
  expect(tool.input.shape.current.description).toContain('taxon change');
  expect(tool.input.shape.is_change.description).toContain('taxon change');
  expect(tool.input.shape.taxon_active.description).toContain('active');
});

it('rejects whitespace-only user_login with the same single-identifier message as any and comma lists', () => {
  for (const bad of ['   ', '\t', 'any', 'kueda,loarie']) {
    const parsed = tool.input.safeParse({ user_login: bad });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues[0]?.message).toBe(
        'Supply one identifier login, or omit user_login.',
      );
    }
  }
});
