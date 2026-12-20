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
        taxon: { id: 11, name: 'Proposal' },
        observation: { id: 88, taxon: { id: 22, name: 'Assigned' }, quality_grade: 'research' },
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
        taxon: { id: 11 },
        observation: { id: 88, taxon: { id: 22 }, quality_grade: 'research' },
      },
      {
        id: 7,
        observation: null,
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
