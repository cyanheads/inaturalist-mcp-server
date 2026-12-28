/** @fileoverview Resolution through the public tools and real service at a fake HTTP boundary. */
import {
  createFetchMock,
  createMockContext,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, expect, it, vi } from 'vitest';
import { inaturalistFindPlaces } from '@/mcp-server/tools/definitions/inaturalist-find-places.tool.js';
import { inaturalistResolveName } from '@/mcp-server/tools/definitions/inaturalist-resolve-name.tool.js';
import {
  getINaturalistService,
  INaturalistService,
} from '@/services/inaturalist/inaturalist-service.js';

vi.mock('@/services/inaturalist/inaturalist-service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/inaturalist/inaturalist-service.js')>()),
  getINaturalistService: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(getINaturalistService).mockReturnValue(
    new INaturalistService({
      userAgent: 'inaturalist-mcp-server/test',
      minRequestIntervalMs: 0,
      maxConcurrentRequests: 4,
      dailyRequestBudget: 100,
    }),
  );
});

const franklin = {
  id: 356,
  name: 'Franklin County',
  display_name: 'Franklin County, US, OH',
  ancestor_place_ids: [97394, 1, 31, 356],
};

it('recovers the county on both tools and both surfaces', async () => {
  const http = createFetchMock([
    {
      match: /\/v1\//,
      respond: (req) =>
        Response.json({
          results:
            new URL(req.url).searchParams.get('q') === 'Franklin County, US, OH' ? [franklin] : [],
        }),
    },
  ]);
  http.install();
  try {
    const q = 'Franklin County, Ohio';
    const find = await runToolContract(inaturalistFindPlaces, { q });
    const resolve = await runToolContract(inaturalistResolveName, { q, type: 'place' });
    expect.soft(find.structuredContent).toMatchObject({ places: [franklin], shown: 1 });
    expect
      .soft(resolve.structuredContent)
      .toMatchObject({ found: true, candidates: [{ kind: 'place', id: 356 }] });
    for (const result of [find, resolve]) {
      expect(JSON.stringify(result.content)).toContain('id 356');
      expect(JSON.stringify(result.content)).toContain('Franklin County, US, OH');
    }
  } finally {
    http.restore();
  }
});

it('ranks Austin over Austin County when both have name Austin', async () => {
  const http = createFetchMock([
    {
      match: /\/v1\//,
      respond: (req) =>
        Response.json(
          new URL(req.url).pathname.endsWith('/search')
            ? {
                total_results: 7,
                results: [{ type: 'Place', score: 3, record: { id: 151232, name: 'Campus' } }],
              }
            : {
                total_results: 68,
                results: [
                  {
                    id: 442,
                    name: 'Austin',
                    display_name: 'Austin County, US, TX',
                    ancestor_place_ids: [1, 18, 442],
                  },
                  {
                    id: 54174,
                    name: 'Austin',
                    display_name: 'Austin, TX, US',
                    ancestor_place_ids: [1, 18, 431, 54174],
                  },
                ],
              },
        ),
    },
  ]);
  http.install();
  try {
    const result = await runToolContract(inaturalistResolveName, {
      type: 'place',
      q: 'Austin, Texas',
      limit: 1,
    });
    expect(result.structuredContent).toMatchObject({
      candidates: [{ id: 54174 }],
      totalCount: 3,
      truncated: true,
      shown: 1,
      cap: 1,
    });
    expect(JSON.stringify(result.content)).toContain('restart at page 1');
  } finally {
    http.restore();
  }
});

it.each([
  ['Red sp', 'Red sp', 60607, 'Limenitis arthemis'],
  ['Blue Sp', 'Blue Sp', 119092, 'Picea pungens'],
  ['Red S.', 'Red S.', 9744, 'Agelaius phoeniceus'],
  ['Quercus alba Linnaeus', 'Quercus alba', 54779, 'Quercus alba'],
  [
    'Pinus contorta Douglas ex Loudon var. latifolia Engelm. ex S.Watson',
    'Pinus contorta latifolia',
    242252,
    'Pinus contorta latifolia',
  ],
  [
    'Brassica oleracea L. var. capitata L.',
    'Brassica oleracea capitata',
    239653,
    'Brassica oleracea capitata',
  ],
  [
    'Eucalyptus globulus Labill. subsp. bicostata (Maiden et al.) J.B.Kirkp.',
    'Eucalyptus globulus bicostata',
    699299,
    'Eucalyptus bicostata',
  ],
] as const)('keeps the intended taxon for %s', async (q, matched, id, name) => {
  const http = createFetchMock([
    {
      match: /\/v1\//,
      respond: (req) => {
        const text = new URL(req.url).searchParams.get('q');
        if (text === matched) return Response.json({ results: [{ id, name }] });
        if (text === 'Brassica oleracea')
          return Response.json({ results: [{ id: 54516, name: 'Brassica oleracea' }] });
        return Response.json({ results: [] });
      },
    },
  ]);
  http.install();
  try {
    const result = await runToolContract(inaturalistResolveName, { q, limit: 1 });
    expect(result.structuredContent).toMatchObject({ candidates: [{ id, name }] });
    expect(JSON.stringify(result.content)).toContain(`id ${id}`);
  } finally {
    http.restore();
  }
});

it.each([
  [
    'Red sp',
    [{ id: 60607, name: 'Limenitis arthemis', matched_term: 'Red-spotted Admiral' }],
    true,
  ],
  ['Missing sp', [], false],
] as const)('discloses genus verification failure for %s', async (q, rows, found) => {
  const http = createFetchMock([
    {
      match: /\/v1\//,
      respond: (req) => {
        const params = new URL(req.url).searchParams;
        if (params.get('rank') === 'genus') return new Response(null, { status: 403 });
        return Response.json({ results: rows });
      },
    },
  ]);
  http.install();
  try {
    const result = await runToolContract(inaturalistResolveName, { q });
    expect(result.structuredContent).toMatchObject({
      found,
      notice: expect.stringContaining('unavailable'),
    });
    expect(JSON.stringify(result.content)).not.toContain('sporadicus');
    if (found) expect(JSON.stringify(result.content)).toContain('id 60607');
  } finally {
    http.restore();
  }
});

it('does not promote an epithet prefix when the genus check fails on unpunctuated sp', async () => {
  const http = createFetchMock([
    {
      match: (req) => new URL(req.url).pathname === '/v1/taxa/autocomplete',
      respond: (req) =>
        new URL(req.url).searchParams.get('rank') === 'genus'
          ? new Response(null, { status: 403 })
          : Response.json({
              results: [{ id: 740895, name: 'Bombus sporadicus', rank: 'species' }],
            }),
    },
  ]);
  http.install();
  try {
    const result = await runToolContract(inaturalistResolveName, { q: 'Bombus sp' });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toHaveProperty('error');
    expect(JSON.stringify(result.content)).toContain('Genus verification was unavailable');
    expect(http.calls).toHaveLength(2);
  } finally {
    http.restore();
  }
});

it('propagates a failed primary genus lookup without inventing a miss', async () => {
  const http = createFetchMock([
    { match: /\/v1\//, respond: () => new Response(null, { status: 403 }) },
  ]);
  http.install();
  try {
    const result = await runToolContract(inaturalistResolveName, { q: 'Bombus sp.' });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toHaveProperty('error');
    expect(JSON.stringify(result.content)).not.toContain('No match');
  } finally {
    http.restore();
  }
});

it('rejects genus prefixes and common names for explicit sp. notation', async () => {
  const http = createFetchMock([
    {
      match: /\/v1\//,
      respond: () =>
        Response.json({
          results: [{ id: 47851, name: 'Quercus', rank: 'genus', matched_term: 'Oak' }],
        }),
    },
  ]);
  http.install();
  try {
    const result = await runToolContract(inaturalistResolveName, { q: 'Oak sp.' });
    expect(result.structuredContent).toMatchObject({ found: false, candidates: [] });
    expect(JSON.stringify(result.content)).not.toContain('id 47851');
  } finally {
    http.restore();
  }
});

it('resolves Bombus sp. only to the genus', async () => {
  const http = createFetchMock([
    {
      match: /\/v1\//,
      respond: (req) =>
        Response.json({
          results:
            new URL(req.url).searchParams.get('q') === 'Bombus'
              ? [
                  { id: 52775, name: 'Bombus', rank: 'genus' },
                  { id: 538903, name: 'Bombus', rank: 'subgenus' },
                ]
              : [{ id: 740895, name: 'Bombus sporadicus', rank: 'species' }],
        }),
    },
  ]);
  http.install();
  try {
    const result = await runToolContract(inaturalistResolveName, { q: 'Bombus sp.' });
    expect(result.structuredContent).toMatchObject({
      found: true,
      candidates: [{ id: 52775, rank: 'genus' }],
      totalCount: 1,
    });
    expect(JSON.stringify(result.content)).toContain('id 52775');
    expect(JSON.stringify(result.content)).not.toContain('sporadicus');
    const conflict = await runToolContract(inaturalistResolveName, {
      q: 'Bombus spp.',
      rank: 'species',
    });
    expect(conflict.structuredContent).toMatchObject({
      found: false,
      candidates: [],
      totalCount: 0,
      guidance: expect.stringContaining('rank'),
    });
    expect(JSON.stringify(conflict.content)).toContain('only a genus');
    // Verify that Bombus is a genus before rejecting the requested rank.
    expect(http.calls).toHaveLength(2);
  } finally {
    http.restore();
  }
});

it('keeps all original candidates and scores, filters added places by ancestry, and pages the original search', async () => {
  const original = { id: 186491, name: 'London, Ontario' };
  const http = createFetchMock([
    {
      match: /\/v1\//,
      respond: (req) => {
        const url = new URL(req.url);
        if (url.pathname.endsWith('/search'))
          return Response.json({ results: [{ type: 'Place', record: original, score: 7 }] });
        expect(url.searchParams.get('per_page')).toBe('20');
        return Response.json({
          results: [
            { ...original, ancestor_place_ids: [6712, 6883] },
            { id: 166470, name: 'Magitron', ancestor_place_ids: [6712, 6883] },
            { id: 66074, name: 'Jack London Square', ancestor_place_ids: [1, 14] },
            { id: 875, name: 'unknown' },
          ],
        });
      },
    },
  ]);
  http.install();
  try {
    const input = { q: 'London, Ontario', type: 'place' as const };
    const result = await runToolContract(inaturalistResolveName, input);
    expect(result.structuredContent).toMatchObject({
      totalCount: 2,
      truncated: false,
      candidates: [{ ...original, score: 7 }, { id: 166470 }],
    });
    expect(JSON.stringify(result.content)).toContain('score 7');
    expect(JSON.stringify(result.content)).not.toContain('Jack London');
    const page = await runToolContract(inaturalistResolveName, { ...input, page: 1 });
    expect(page.structuredContent).toMatchObject({ totalCount: 1, candidates: [original] });
    expect(http.calls).toHaveLength(3);
  } finally {
    http.restore();
  }
});

it('preserves literal places when the optional route fails and composes clamp notices', async () => {
  const http = createFetchMock([
    {
      match: /\/v1\//,
      respond: (req) =>
        Response.json(
          new URL(req.url).searchParams.get('q') === 'Hudson, Ohio'
            ? { results: [{ id: 190347, name: 'Hudson Ohio Parks' }] }
            : { results: 'malformed' },
        ),
    },
  ]);
  http.install();
  try {
    const result = await runToolContract(inaturalistFindPlaces, {
      q: 'Hudson, Ohio',
      per_page: 25,
    });
    expect(result.structuredContent).toMatchObject({
      places: [{ id: 190347 }],
      shown: 1,
      cap: 20,
      notice: expect.stringMatching(/clamped.*unavailable/),
    });
    expect(JSON.stringify(result.content)).toContain('unavailable');
  } finally {
    http.restore();
  }
});

function useDefaultPacing() {
  vi.useFakeTimers();
  vi.mocked(getINaturalistService).mockReturnValue(
    new INaturalistService({
      userAgent: 'inaturalist-mcp-server/test',
      minRequestIntervalMs: 1100,
      maxConcurrentRequests: 4,
      dailyRequestBudget: 9000,
    }),
  );
}

it('uses a free pacing window for a coded place and reuses the cached answer', async () => {
  useDefaultPacing();
  const http = createFetchMock([
    {
      match: /places\/autocomplete/,
      respond: (req) =>
        Response.json({
          results:
            new URL(req.url).searchParams.get('q') === 'Franklin County, US, OH' ? [franklin] : [],
        }),
    },
  ]);
  http.install();
  try {
    const ctx = createMockContext({ errors: inaturalistFindPlaces.errors });
    const input = inaturalistFindPlaces.input.parse({ q: 'Franklin County, Ohio' });
    const first = inaturalistFindPlaces.handler(input, ctx);
    await vi.advanceTimersByTimeAsync(1099);
    expect(http.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await first).toMatchObject({ places: [franklin] });
    expect(await inaturalistFindPlaces.handler(input, ctx)).toMatchObject({ places: [franklin] });
    expect(http.calls).toHaveLength(2);
  } finally {
    vi.useRealTimers();
    http.restore();
  }
});

it('preserves every literal result during a sustained queue of place searches', async () => {
  useDefaultPacing();
  const starts: (string | null)[] = [];
  const http = createFetchMock([
    {
      match: /places\/autocomplete/,
      respond: (req) => {
        starts.push(new URL(req.url).searchParams.get('q'));
        return Response.json({ results: [franklin] });
      },
    },
  ]);
  http.install();
  try {
    const queries = Array.from({ length: 192 }, (_, i) =>
      i % 3 === 0 ? `Franklin ${i}, Ohio` : `Seattle ${i}`,
    );
    const calls = queries.map(async (q, i) => {
      await new Promise<void>((resolve) => setTimeout(resolve, i * 850));
      const caller = new AbortController();
      const deadline = setTimeout(() => caller.abort(), 60_000);
      try {
        return await runToolContract(
          inaturalistFindPlaces,
          { q },
          { context: { signal: caller.signal } },
        );
      } finally {
        clearTimeout(deadline);
      }
    });
    await vi.advanceTimersByTimeAsync(230_000);
    const results = await Promise.all(calls);
    expect(results.filter((r) => r.isError)).toHaveLength(0);
    expect(starts.slice(0, queries.length)).toEqual(queries);
    expect(results[0]?.structuredContent).toMatchObject({
      places: [franklin],
      notice: expect.stringContaining('unavailable'),
    });
    expect(JSON.stringify(results[0]?.content)).toContain('unavailable');
    for (const result of results) {
      expect(result.structuredContent).toMatchObject({ places: [franklin] });
      expect(JSON.stringify(result.content)).toContain('id 356');
    }
  } finally {
    vi.useRealTimers();
    http.restore();
  }
});

it.each(['Bombus cf. affinis', 'Coopers hawk', 'Hudson, Ohio'] as const)(
  'lets a primary genus request pass a waiting optional lookup for %s',
  async (q) => {
    useDefaultPacing();
    const starts: (string | null)[] = [];
    const http = createFetchMock([
      {
        match: /\/v1\//,
        respond: (req) => {
          const name = new URL(req.url).searchParams.get('q');
          starts.push(name);
          return Response.json({
            results: name === 'Bombus' ? [{ id: 52775, name: 'Bombus', rank: 'genus' }] : [],
          });
        },
      },
    ]);
    http.install();
    try {
      const first = runToolContract(inaturalistResolveName, {
        q,
        type: q === 'Hudson, Ohio' ? 'place' : 'taxon',
      });
      await vi.advanceTimersByTimeAsync(850);
      const genus = runToolContract(inaturalistResolveName, { q: 'Bombus sp.' });
      await vi.advanceTimersByTimeAsync(5000);
      expect((await first).isError).toBeFalsy();
      const result = await genus;
      expect(result.structuredContent).toMatchObject({ candidates: [{ id: 52775 }] });
      expect(JSON.stringify(result.content)).toContain('id 52775');
      expect(starts.slice(0, 2)).toEqual([q, 'Bombus']);
      expect(starts.length).toBeGreaterThan(2);
    } finally {
      vi.useRealTimers();
      http.restore();
    }
  },
);

it('forwards cancellation during a supplemental place search', async () => {
  const controller = new AbortController();
  const http = createFetchMock([
    {
      match: /\/v1\//,
      respond: (req) => {
        if (new URL(req.url).searchParams.get('q') === 'Hudson, US, OH') controller.abort();
        return Response.json({ results: [] });
      },
    },
  ]);
  http.install();
  try {
    const ctx = createMockContext({
      signal: controller.signal,
      errors: inaturalistFindPlaces.errors,
    });
    await expect(
      inaturalistFindPlaces.handler(inaturalistFindPlaces.input.parse({ q: 'Hudson, Ohio' }), ctx),
    ).rejects.toBeDefined();
    expect(controller.signal.aborted).toBe(true);
    expect(http.calls).toHaveLength(2);
  } finally {
    http.restore();
  }
});

it('retries annotated taxon and mixed misses, retains direct hits and warns on qualifiers', async () => {
  const bee = { id: 121519, name: 'Bombus affinis', rank: 'species' };
  const http = createFetchMock([
    {
      match: /\/v1\//,
      respond: (req) => {
        const url = new URL(req.url);
        const q = url.searchParams.get('q');
        if (url.pathname.endsWith('/search'))
          return Response.json({
            results:
              q === 'Bombus sp.' ? [{ type: 'Project', record: { id: 173, title: 'Bombus' } }] : [],
          });
        return Response.json({
          results: q === 'Bombus affinis' || q === 'Bombus aff. affinis' ? [bee] : [],
        });
      },
    },
  ]);
  http.install();
  try {
    for (const type of ['any', 'taxon'] as const) {
      const result = await runToolContract(inaturalistResolveName, {
        q: 'Bombus cf. affinis',
        type,
        limit: type === 'any' ? 100 : 10,
      });
      expect(result.structuredContent).toMatchObject({
        candidates: [bee],
        cap: type === 'any' ? 30 : 10,
        notice: expect.stringMatching(/uncertain.*Bombus affinis/),
      });
      expect(JSON.stringify(result.content)).toContain('uncertain');
    }
    const direct = await runToolContract(inaturalistResolveName, { q: 'Bombus aff. affinis' });
    expect(direct.structuredContent).toMatchObject({
      candidates: [bee],
      notice: expect.stringContaining('comparison taxon'),
    });
    const mixed = await runToolContract(inaturalistResolveName, { q: 'Bombus sp.', type: 'any' });
    expect(mixed.structuredContent).toMatchObject({ candidates: [{ kind: 'project', id: 173 }] });
    expect(http.calls).toHaveLength(6);
  } finally {
    http.restore();
  }
});

it.each(['any', 'project'] as const)(
  'relays typed criteria and decoded descriptions on %s pages',
  async (type) => {
    const criteria = [
      { field: 'members_only', value: false },
      { field: 'month', value: [1, 3] },
      { field: 'month', value: [5] },
      { field: 'quality_grade', value: ['research', 'needs_id'] },
      { field: 'd1', value: '2026-04-24' },
    ];
    const records = [
      {
        id: 1,
        title: 'Global',
        slug: 'global',
        project_type: 'collection',
        search_parameters: criteria,
        description:
          '<p>One &amp; two</p><p><a href="https://example.org/a">link</a></p><script>bad</script>',
      },
      {
        id: 2,
        project_type: 'umbrella',
        search_parameters: [{ field: 'project_id', value: [3, 4] }, ...criteria],
      },
      {
        id: 3,
        project_type: '',
        is_new_style_project: false,
        search_parameters: [],
        description: '',
      },
      { id: 4, project_type: 'umbrella', subproject_ids: [] },
      { id: 5, project_type: 'umbrella' },
      { id: 6, project_type: 'legacy' },
      { id: 7, project_type: null, is_new_style_project: false },
      { id: 8 },
    ];
    const http = createFetchMock([
      {
        match: /\/search\?/,
        respond: (req) => {
          expect(new URL(req.url).searchParams.get('page')).toBe('2');
          return Response.json({
            total_results: 18,
            results: records.map((record) => ({ type: 'Project', record })),
          });
        },
      },
    ]);
    http.install();
    try {
      const result = await runToolContract(inaturalistResolveName, {
        type,
        page: 2,
        q: 'City',
        include: ['project_description'],
      });
      expect(result.structuredContent).toMatchObject({
        totalCount: 18,
        truncated: false,
        shown: 8,
        candidates: [
          {
            project_type: 'collection',
            url: 'https://www.inaturalist.org/projects/global',
            criteria,
            description: 'One & two\nlink (https://example.org/a)',
          },
          { project_type: 'umbrella', subproject_count: 2, criteria },
          { project_type: 'traditional', criteria: [], description: '' },
          { subproject_count: 0 },
          { project_type: 'umbrella' },
          { project_type: 'legacy' },
          { project_type: 'traditional' },
          { id: 8 },
        ],
      });
      const { candidates } = inaturalistResolveName.output.parse(result.structuredContent);
      expect(candidates[4]).not.toHaveProperty('subproject_count');
      expect(candidates[7]).not.toHaveProperty('criteria');
      expect(candidates[7]).not.toHaveProperty('project_type');
      const text = result.content.map((c) => ('text' in c ? c.text : '')).join('\n');
      for (const value of [
        'members_only',
        'false',
        '2026-04-24',
        'https://www.inaturalist.org/projects/global',
        'Subprojects:** 2',
        'Subprojects:** 0',
        'Entry rules',
        '> One',
        '> link',
        'https://example.org/a',
      ])
        expect(text.replaceAll('\\', '')).toContain(value);
      expect(text).not.toContain('bad');
      expect(http.calls).toHaveLength(1);
    } finally {
      http.restore();
    }
  },
);
