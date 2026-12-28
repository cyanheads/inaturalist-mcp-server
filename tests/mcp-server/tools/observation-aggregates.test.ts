/** @fileoverview Observation aggregate contracts through the real paced client and a fake HTTP boundary. */
import {
  createFetchMock,
  createMockContext,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { inaturalistGetHistogram } from '@/mcp-server/tools/definitions/inaturalist-get-histogram.tool.js';
import { inaturalistGetLeaderboard } from '@/mcp-server/tools/definitions/inaturalist-get-leaderboard.tool.js';
import { inaturalistGetSpeciesCounts } from '@/mcp-server/tools/definitions/inaturalist-get-species-counts.tool.js';
import { inaturalistSearchObservations } from '@/mcp-server/tools/definitions/inaturalist-search-observations.tool.js';
import {
  getINaturalistService,
  INaturalistService,
} from '@/services/inaturalist/inaturalist-service.js';

vi.mock('@/services/inaturalist/inaturalist-service.js', async (original) => ({
  ...(await original<typeof import('@/services/inaturalist/inaturalist-service.js')>()),
  getINaturalistService: vi.fn(),
}));

const node = (
  id: number,
  parent_id: number | undefined,
  rank: string,
  direct_obs_count: number,
  descendant_obs_count = direct_obs_count,
) => ({ id, parent_id, rank, name: `Name ${id}`, direct_obs_count, descendant_obs_count });
const tree = [
  node(48460, undefined, 'stateofmatter', 1, 13),
  node(2, 48460, 'order', 1, 12),
  node(4, 2, 'family', 5),
  node(3, 2, 'family', 1, 5),
  node(5, 3, 'genus', 0, 4),
  node(6, 5, 'species', 1, 3),
  node(7, 6, 'subspecies', 1),
  node(8, 6, 'subspecies', 1),
  node(9, 5, 'hybrid', 1),
  node(10, 2, 'genus', 1),
];
const iconic = (taxon_id: number, count: number) => ({
  taxon_id,
  count,
  taxon: { id: taxon_id, name: `Iconic ${taxon_id}` },
});
const replies = new Map<string, unknown>();
const calls: URL[] = [];
const http = createFetchMock([
  {
    match: () => true,
    respond: (request) => {
      const url = new URL(request.url);
      calls.push(url);
      const path = url.pathname.slice(4);
      if (replies.has(path)) return Response.json(replies.get(path));
      if (path === 'taxa') {
        const ids = url.searchParams.get('id')?.split(',').map(Number) ?? [];
        const results = ids
          .filter((id) => id !== 999)
          .map((id) => ({
            id,
            is_active: id !== 11,
            current_synonymous_taxon_ids: [12],
            preferred_common_name: id === 3 ? 'Duck' : null,
          }));
        return Response.json({ total_results: results.length, results });
      }
      return Response.json({ total_results: 0, results: [] });
    },
  },
]);
beforeEach(() => {
  vi.mocked(getINaturalistService).mockReturnValue(
    new INaturalistService({
      userAgent: 'inaturalist-mcp-server/test',
      minRequestIntervalMs: 0,
      maxConcurrentRequests: 4,
      dailyRequestBudget: 1000,
    }),
  );
  replies.clear();
  calls.length = 0;
  replies.set('controlled_terms', {
    results: [
      { id: 1, label: 'Life Stage' },
      { id: 22, label: 'Evidence' },
    ],
  });
  replies.set('observations/species_counts', { total_results: 4, results: [] });
  replies.set('observations', { total_results: 15, results: [] });
  replies.set('observations/taxonomy', {
    size: tree.length,
    count_without_taxon: 3,
    results: tree,
  });
  replies.set('observations/iconic_taxa_counts', {
    total_results: 2,
    results: [iconic(3, 5), iconic(4, 7)],
  });
  replies.set('observations/iconic_taxa_species_counts', {
    total_results: 2,
    results: [iconic(4, 1), iconic(3, 3)],
  });
  http.install();
});
afterEach(() => http.restore());

it('retains the leaf-only contract without optional filters', async () => {
  const result = await runToolContract(inaturalistGetSpeciesCounts, { page: 2, per_page: 5 });
  expect(result.structuredContent).toMatchObject({
    total_results: 4,
    species: [],
    shown: 0,
    cap: 5,
    truncated: false,
  });
  expect(result.structuredContent).not.toHaveProperty('groups');
  expect(JSON.stringify(result.content)).toContain('4 taxa');
  expect(calls.map((x) => x.search)).toEqual([
    '?captive=false&page=2&per_page=5&quality_grade=research',
  ]);
});

it('rolls subspecies into one leaf, keeps hybrids and terminal families, and pages ties by ID', async () => {
  for (const page of [1, 2, 3]) {
    calls.length = 0;
    const result = await runToolContract(inaturalistGetSpeciesCounts, {
      group_by: 'family',
      page,
      per_page: 1,
      rank: 'species',
      month: [2],
      without_taxon_id: [11],
      without_term_id: 1,
    });
    expect(result.structuredContent).toMatchObject({
      total_results: 2,
      species: [],
      ungrouped_observation_count: 5,
      shown: page < 3 ? 1 : 0,
      cap: 1,
      truncated: page === 1,
      groups:
        page > 2
          ? []
          : [
              {
                position: page,
                taxon_id: page + 2,
                name: `Name ${page + 2}`,
                common_name: page === 1 ? 'Duck' : null,
                observation_count: 5,
                leaf_taxon_count: page === 1 ? 2 : 1,
              },
            ],
    });
    const text = JSON.stringify(result.content);
    expect(text).toContain('ungrouped_observation_count');
    expect(text).toContain('11 is inactive');
    if (page === 1) expect(text).toContain('Duck');
    if (page === 3) expect(text).toContain('page');
    expect(
      calls.filter((x) => x.pathname === '/v1/taxa').map((x) => x.searchParams.get('id')),
    ).toEqual(page === 3 ? ['11'] : ['11', String(page + 2)]);
    for (const url of calls.filter((x) => x.pathname.startsWith('/v1/observations'))) {
      expect(Object.fromEntries(url.searchParams)).toMatchObject({
        without_taxon_id: '11',
        without_term_id: '1',
        rank: 'species',
        month: '2',
        captive: 'false',
        quality_grade: 'research',
      });
      expect(url.searchParams.has('group_by')).toBe(false);
      expect(url.searchParams.has('page')).toBe(false);
    }
  }
});

it('joins iconic rows by ID and counts coverage before slicing', async () => {
  const result = await runToolContract(inaturalistGetSpeciesCounts, {
    group_by: 'iconic_taxon',
    per_page: 1,
  });
  expect(result.structuredContent).toMatchObject({
    groups: [{ position: 1, taxon_id: 4, observation_count: 7, leaf_taxon_count: 1 }],
    total_results: 2,
    ungrouped_observation_count: 3,
    truncationCeiling: 7,
  });
  expect(JSON.stringify(result.content)).toContain('Iconic 4');
  expect(calls).toHaveLength(3);
});

it('deduplicates exclusions for both histogram requests', async () => {
  replies.set('observations/histogram', { results: { month_of_year: { 1: 0 } } });
  const result = await runToolContract(inaturalistGetHistogram, {
    by_annotation: true,
    without_taxon_id: [11, 12, 11],
    without_term_id: 1,
  });
  expect(result.structuredContent).toMatchObject({
    applied_filters: { without_taxon_id: [11, 12], without_term_id: 1 },
  });
  expect(JSON.stringify(result.content)).toContain('without_term_id');
  expect(
    calls
      .filter((x) => x.pathname.startsWith('/v1/observations'))
      .map((x) => x.searchParams.get('without_taxon_id')),
  ).toEqual(['11,12', '11,12']);
});

it.each(['observers', 'identifiers'] as const)('checks exclusions on %s', async (kind) => {
  const result = await runToolContract(inaturalistGetLeaderboard, {
    kind,
    without_taxon_id: [11],
    without_term_id: 1,
    captive: null,
  });
  expect(result.structuredContent).toMatchObject({
    applied_filters: { without_taxon_id: [11], without_term_id: 1, captive: null },
    notice: expect.stringContaining('without_term_id'),
  });
  expect(JSON.stringify(result.content)).toContain('without_taxon_id');
  expect(calls.at(-1)?.searchParams.get('without_term_id')).toBe('1');
});

it.each<[Record<string, unknown>, string]>([
  [{ without_term_id: [1] }, 'invalid_arguments'],
  [{ without_taxon_id: [0] }, 'invalid_arguments'],
  [{ without_term_id: 1, term_value_id: [12] }, 'unpaired_annotation_value'],
  [{ group_by: 'family', unobserved_by_user_id: 'someone' }, 'incompatible_grouping'],
])('rejects %o before I/O', async (params, reason) => {
  const result = await runToolContract(inaturalistGetSpeciesCounts, params);
  expect(result.structuredContent).toMatchObject({ error: { data: { reason } } });
  expect(JSON.stringify(result.content)).toContain(reason);
  expect(calls).toHaveLength(0);
});

it.each<[Record<string, unknown>, string, string]>([
  [{ without_term_id: 62 }, 'unknown_term_id', 'inaturalist_list_reference'],
  [{ without_taxon_id: [11, 999] }, 'unknown_taxon_id', 'inaturalist_resolve_name'],
])('reports %s with an actionable hint', async (params, reason, hint) => {
  const result = await runToolContract(inaturalistGetSpeciesCounts, params);
  expect(result.structuredContent).toMatchObject({
    error: { data: { reason, recovery: { hint: expect.stringContaining(hint) } } },
  });
  expect(JSON.stringify(result.content)).toContain(hint);
  expect(calls).toHaveLength(1);
});

it('discloses drift between valid tree counts and the independently refreshed total', async () => {
  replies.set('observations', { total_results: 11 });
  const result = await runToolContract(inaturalistGetSpeciesCounts, { group_by: 'family' });
  expect(result.structuredContent).toMatchObject({
    ungrouped_observation_count: 1,
    notice: expect.stringContaining('drift'),
  });
  expect(JSON.stringify(result.content)).toContain('drift');
});

it('checks each batch in order and sends every distinct exclusion', async () => {
  const ids = Array.from({ length: 401 }, (_, i) => 401 - i);
  const result = await runToolContract(inaturalistGetSpeciesCounts, {
    without_taxon_id: [...ids, 2],
  });
  expect(result.structuredContent).toMatchObject({ applied_filters: { without_taxon_id: ids } });
  expect(calls.slice(0, -1).map((u) => u.searchParams.get('per_page'))).toEqual([
    '200',
    '200',
    '1',
  ]);
  expect(calls[0]?.searchParams.get('is_active')).toBe('any');
  expect(calls.at(-1)?.searchParams.get('without_taxon_id')).toBe(ids.join(','));
});

it('discloses an unavailable vocabulary once, honors cursor and ignores empty exclusion arrays', async () => {
  replies.set('controlled_terms', {});
  const result = await runToolContract(inaturalistSearchObservations, {
    term_id: [22],
    without_term_id: 1,
    include: ['annotations'],
    without_taxon_id: [],
    cursor: '1000',
  });
  expect(result.structuredContent).toMatchObject({
    applied_filters: { without_term_id: 1, ordering_forced_by_cursor: true },
    notice: expect.stringContaining('Could not check without_term_id'),
  });
  expect(JSON.stringify(result.content)).toContain('without_taxon_id was empty');
  expect(calls).toHaveLength(2);
  expect(calls.at(-1)?.searchParams.get('id_below')).toBe('1000');
  expect(calls.at(-1)?.searchParams.has('without_taxon_id')).toBe(false);
});

it('checks the tree limit first and does not apply it to iconic counts', async () => {
  replies.set('observations/species_counts', { total_results: 60001 });
  const result = await runToolContract(inaturalistGetSpeciesCounts, { group_by: 'order' });
  expect(result.structuredContent).toMatchObject({
    error: {
      data: {
        reason: 'group_cohort_too_large',
        recovery: { hint: expect.stringContaining('Narrow') },
      },
    },
  });
  expect(JSON.stringify(result.content)).toContain('60001');
  expect(calls).toHaveLength(1);
  expect(calls[0]?.searchParams.get('per_page')).toBe('0');
  expect(
    (await runToolContract(inaturalistGetSpeciesCounts, { group_by: 'iconic_taxon' })).isError,
  ).toBeFalsy();
  replies.set('observations/species_counts', { total_results: 60000 });
  const boundary = await runToolContract(inaturalistGetSpeciesCounts, {
    group_by: 'order',
    per_page: 501,
  });
  expect(boundary.structuredContent).toMatchObject({
    cap: 500,
    groups: [{ taxon_id: 2, leaf_taxon_count: 4, observation_count: 12 }],
    ungrouped_observation_count: 3,
  });
  expect(JSON.stringify(boundary.content)).toContain('clamped');
});

it.each([0, 3])('distinguishes no observations from no groups with %i records', async (n) => {
  replies.set('observations', { total_results: n });
  replies.set('observations/species_counts', { total_results: 0 });
  replies.set('observations/taxonomy', { size: 0, count_without_taxon: n, results: [] });
  const result = await runToolContract(inaturalistGetSpeciesCounts, {
    group_by: 'genus',
    without_term_id: 1,
  });
  expect(result.structuredContent).toMatchObject({
    groups: [],
    total_results: 0,
    ungrouped_observation_count: n,
    notice: expect.stringContaining(n ? 'another group_by' : 'removing without_term_id'),
  });
  expect(JSON.stringify(result.content)).toContain(n ? 'another group_by' : 'No observations');
});

it.each([
  [
    'observations/iconic_taxa_species_counts',
    { total_results: 2, results: [iconic(4, 1), iconic(5, 1)] },
  ],
  [
    'observations/iconic_taxa_counts',
    { total_results: 2, results: [iconic(3, 11), iconic(4, 12)] },
  ],
  ['observations/species_counts', {}],
  ['observations/taxonomy', { size: tree.length, count_without_taxon: 3, results: tree.slice(1) }],
  [
    'observations/taxonomy',
    {
      size: tree.length,
      count_without_taxon: 3,
      results: [...tree.slice(0, -1), node(10, 11, 'family', 1)],
    },
  ],
  [
    'observations/taxonomy',
    {
      size: tree.length,
      count_without_taxon: 3,
      results: [...tree.slice(0, -1), node(10, 2, 'family', 2)],
    },
  ],
  [
    'observations/taxonomy',
    {
      size: tree.length + 1,
      count_without_taxon: 3,
      results: [...tree, node(11, 11, 'family', 1)],
    },
  ],
  ['taxa', { total_results: 2, results: [{ id: 11 }] }],
] as const)('rejects malformed or inconsistent %s results', async (path, body) => {
  replies.set(path, body);
  const result = await runToolContract(inaturalistGetSpeciesCounts, {
    group_by: path.includes('iconic') ? 'iconic_taxon' : 'family',
    without_taxon_id: path === 'taxa' ? [11] : undefined,
  });
  expect(result.isError).toBe(true);
  expect(JSON.stringify(result.content)).toContain('incomplete');
});

it('propagates cancellation before any exclusion or grouping lookup', async () => {
  const service = getINaturalistService();
  const ctx = createMockContext({ signal: AbortSignal.abort() });
  await expect(service.getGroupCounts('family', { page: 1, per_page: 2 }, ctx)).rejects.toThrow();
  await expect(service.getExcludedTaxa([3], ctx)).rejects.toThrow();
  expect(calls).toHaveLength(0);
});

it('shares one vocabulary read with expanded search and retains positive unlisted values', async () => {
  const result = await runToolContract(inaturalistSearchObservations, {
    term_id: [22],
    term_value_id: [62],
    include: ['annotations'],
    without_term_id: 1,
  });
  expect(result.structuredContent).toMatchObject({
    applied_filters: { without_term_id: 1 },
    notice: expect.stringContaining('62'),
  });
  expect(calls.filter((x) => x.pathname.endsWith('controlled_terms'))).toHaveLength(1);
  expect(calls.at(-1)?.searchParams.get('without_term_id')).toBe('1');
});
