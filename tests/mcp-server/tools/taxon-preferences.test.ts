/**
 * @fileoverview Taxon preference contracts through the HTTP boundary.
 * @module tests/mcp-server/tools/taxon-preferences.test
 */
import {
  createFetchMock,
  createMockContext,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, expect, it, vi } from 'vitest';
import { inaturalistGetObservation } from '@/mcp-server/tools/definitions/inaturalist-get-observation.tool.js';
import { inaturalistGetSimilarSpecies } from '@/mcp-server/tools/definitions/inaturalist-get-similar-species.tool.js';
import { inaturalistGetSpeciesCounts } from '@/mcp-server/tools/definitions/inaturalist-get-species-counts.tool.js';
import { inaturalistGetTaxon } from '@/mcp-server/tools/definitions/inaturalist-get-taxon.tool.js';
import { inaturalistResolveName } from '@/mcp-server/tools/definitions/inaturalist-resolve-name.tool.js';
import { inaturalistSearchIdentifications } from '@/mcp-server/tools/definitions/inaturalist-search-identifications.tool.js';
import { inaturalistSearchObservations } from '@/mcp-server/tools/definitions/inaturalist-search-observations.tool.js';
import {
  getINaturalistService,
  INaturalistService,
} from '@/services/inaturalist/inaturalist-service.js';
import { projectEstablishment } from '@/services/inaturalist/projections.js';
import { markdownText } from '../../helpers/rendering-commonmark.js';

vi.mock('@/services/inaturalist/inaturalist-service.js', async (original) => ({
  ...(await original<typeof import('@/services/inaturalist/inaturalist-service.js')>()),
  getINaturalistService: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(getINaturalistService).mockReturnValue(
    new INaturalistService({
      userAgent: 'test',
      dailyRequestBudget: 100,
      maxConcurrentRequests: 4,
      minRequestIntervalMs: 0,
    }),
  );
});

const taxon = { id: 4626, name: 'Gavia immer', is_active: true };
const scientific = {
  name: 'Gavia immer',
  locale: 'sci',
  lexicon: 'scientific-names',
  is_valid: true,
};
const common = {
  name: '<b>Loon</b>\r\n# title',
  locale: 'en',
  lexicon: 'english',
  is_valid: false,
};

it('keeps names out of the default profile even if supplied upstream', async () => {
  const http = createFetchMock([
    { match: /./, respond: Response.json({ results: [{ ...taxon, names: [scientific] }] }) },
  ]);
  http.install();
  try {
    const result = await runToolContract(inaturalistGetTaxon, { taxon_id: 4626, sections: [] });
    expect(result.structuredContent).toMatchObject({ id: 4626, kind: 'full' });
    expect(result.structuredContent).not.toHaveProperty('names');
    expect(http.calls.map((call) => call.request.url)).toEqual([
      'https://api.inaturalist.org/v1/taxa/4626',
    ]);
  } finally {
    http.restore();
  }
});

it('keeps ordered names, sparse rows and exact establishment distinct from localization', async () => {
  const http = createFetchMock([
    {
      match: /./,
      respond: (request) => {
        const query = new URL(request.url).searchParams;
        if (query.get('preferred_place_id') === '31')
          return Response.json({
            results: [
              {
                ...taxon,
                preferred_common_name: 'Common Loon',
                establishment_means: {
                  place: { id: 31, name: 'Ohio' },
                  establishment_means: 'native',
                },
              },
            ],
          });
        return Response.json({
          results: [
            {
              ...taxon,
              preferred_common_name: 'Great Northern Diver',
              names: [common, scientific, common, {}],
              children: [
                { id: 10, name: 'A' },
                { id: 11, name: 'B' },
              ],
            },
          ],
        });
      },
    },
  ]);
  http.install();
  try {
    const result = await runToolContract(inaturalistGetTaxon, {
      taxon_id: 4626,
      locale: 'es-MX',
      names_place_id: 6857,
      place_id: 31,
      sections: ['summary', 'names', 'children'],
      children_limit: 1,
    });
    expect(result.structuredContent).toMatchObject({
      common_name: 'Great Northern Diver',
      establishment: { place_id: 31, place: 'Ohio', means: 'native' },
      names: [
        common,
        scientific,
        common,
        { name: null, locale: null, lexicon: null, is_valid: null },
      ],
      children: [{ id: 10 }],
      next_children_offset: 1,
    });
    const plain = markdownText(result.content.map((b) => ('text' in b ? b.text : '')).join('\n'));
    for (const term of [
      'Great Northern Diver',
      'Ohio',
      '31',
      'native',
      common.name,
      'is_valid false',
      'is_valid true',
      'is_valid unknown',
      'locale en',
      'locale sci',
    ])
      expect(plain).toContain(term);
    expect(plain.indexOf('scientific-names')).toBeLessThan(plain.indexOf('english'));
    expect(plain.match(/<b>Loon<\/b>/g)).toHaveLength(2);
    const queries = http.calls.map((c) => Object.fromEntries(new URL(c.request.url).searchParams));
    expect(queries).toHaveLength(2);
    expect(queries).toContainEqual({
      locale: 'es-MX',
      preferred_place_id: '6857',
      all_names: 'true',
    });
    expect(queries).toContainEqual({ preferred_place_id: '31' });
  } finally {
    http.restore();
  }
});

it.each([
  { names: [], expected: [], text: 'No names published' },
  { names: null, expected: null, text: 'Names unavailable' },
])('distinguishes $text', async ({ names, expected, text }) => {
  const http = createFetchMock([
    { match: /./, respond: Response.json({ results: [{ ...taxon, names }] }) },
  ]);
  http.install();
  try {
    const result = await runToolContract(inaturalistGetTaxon, {
      taxon_id: 4626,
      sections: ['names'],
    });
    expect(result.structuredContent).toMatchObject({ names: expected, id: 4626 });
    expect(result.structuredContent).not.toHaveProperty('children');
    expect(JSON.stringify(result.content)).toContain(text);
  } finally {
    http.restore();
  }
});

it('accepts regional language tags and preserves exact blank handling', () => {
  const { locale, names_place_id } = inaturalistGetTaxon.input.shape;
  for (const tag of ['zh-Hant', 'es-MX', 'es-mx', 'pt-BR', 'de', 'und', 'zz'])
    expect(locale.parse(` ${tag} `)).toBe(tag);
  expect(locale.parse('')).toBeUndefined();
  for (const bad of [' ', 'de_DE', 'en--US', 'en,es', 'x', '-fr', 'fr-', 'en/US'])
    expect(locale.safeParse(bad).success).toBe(false);
  for (const bad of [0, -1, 0.5, Number.MAX_SAFE_INTEGER + 1])
    expect(names_place_id.safeParse(bad).success).toBe(false);
  expect(names_place_id.parse(2147483648)).toBe(2147483648);
});

it.each([
  [{ place: { id: 31, name: 'Ohio' }, establishment_means: 'native' }, 'native'],
  [{ place_id: 31, establishment_means: 'introduced' }, 'introduced'],
  [{ place: { id: 31 }, establishment_means: 'endemic' }, 'endemic'],
  [{ place: { id: 31 }, place_id: 1, establishment_means: 'native' }, null],
  [{ place: { id: 1 }, establishment_means: 'native' }, null],
  [{ place_id: 1, establishment_means: 'native' }, null],
  [{ place_id: 31 }, null],
  [{ establishment_means: 'native' }, null],
  [null, null],
] as const)('requires exact place evidence from %j', (listing, means) => {
  expect(projectEstablishment({ establishment_means: listing }, 31).means).toBe(means);
});

it.each(['names_place_id', 'place_id'] as const)(
  'attributes an unrecognized %s to the caller field',
  async (field) => {
    const http = createFetchMock([
      {
        match: /./,
        respond: (request) =>
          request.url.includes('preferred_place_id=2147483648')
            ? Response.json(
                { error: 'Unknown preferred_place_id 2147483648', status: 422 },
                { status: 422 },
              )
            : Response.json({ results: [taxon] }),
      },
    ]);
    http.install();
    try {
      const result = await runToolContract(inaturalistGetTaxon, {
        taxon_id: 4626,
        [field]: 2147483648,
      });
      expect(result.structuredContent).toMatchObject({
        error: {
          code: -32007,
          message: `iNaturalist does not recognize that ${field}.`,
          data: {
            reason: 'unknown_place_id',
            retryable: false,
            recovery: { hint: expect.stringContaining('inaturalist_find_places') },
          },
        },
      });
      expect(JSON.stringify(result.content)).toContain(`that ${field}.`);
    } finally {
      http.restore();
    }
  },
);

it('shares a matching lookup, leaves ancestor listings unknown and retains paging notices', async () => {
  const http = createFetchMock([
    {
      match: /./,
      respond: Response.json({
        results: [
          {
            ...taxon,
            is_active: false,
            current_synonymous_taxon_ids: [9000],
            names: [common],
            children: [{ id: 12 }],
            establishment_means: { place: { id: 31, name: 'Ohio' }, establishment_means: 'native' },
          },
        ],
      }),
    },
  ]);
  http.install();
  try {
    const result = await runToolContract(inaturalistGetTaxon, {
      taxon_id: 4626,
      names_place_id: 1438,
      place_id: 1438,
      sections: ['names', 'children'],
      children_offset: 1,
    });
    expect(result.structuredContent).toMatchObject({
      names: [common],
      children: [],
      children_total: 1,
      next_children_offset: null,
      establishment: { place_id: 1438, place: null, means: null },
    });
    expect(JSON.stringify(result.content)).toContain('unknown for this exact place');
    expect(JSON.stringify(result.content)).toContain('past the end');
    expect(JSON.stringify(result.content)).toContain('9000');
    expect(http.calls).toHaveLength(1);
  } finally {
    http.restore();
  }
});

it('keeps the default, all_names, language and regional variants isolated', async () => {
  const http = createFetchMock([
    {
      match: /./,
      respond: (req) => {
        const prefs = new URL(req.url).searchParams;
        const preferred_common_name = prefs.has('preferred_place_id')
          ? 'Diver'
          : prefs.has('locale')
            ? 'Colimbo'
            : 'Loon';
        return Response.json({
          results: [
            {
              ...taxon,
              preferred_common_name,
              ...(prefs.has('all_names') ? { names: [common] } : {}),
            },
          ],
        });
      },
    },
  ]);
  http.install();
  try {
    const api = getINaturalistService(),
      ctx = createMockContext();
    for (let pass = 0; pass < 2; pass++) {
      expect((await api.getTaxon(4626, ctx))?.common_name).toBe('Loon');
      expect((await api.getTaxon(4626, ctx, { locale: 'es' }))?.common_name).toBe('Colimbo');
      expect((await api.getTaxon(4626, ctx, { locale: 'es', all_names: true }))?.names).toEqual([
        common,
      ]);
      expect(
        (await api.getTaxon(4626, ctx, { locale: 'es', preferred_place_id: 6857 }))?.common_name,
      ).toBe('Diver');
    }
    expect(http.calls).toHaveLength(4);
  } finally {
    http.restore();
  }
});

it('hydrates proposals from the exact profile and then a localized batch without localizing counts', async () => {
  const http = createFetchMock([
    {
      match: /./,
      respond: (req) => {
        const url = new URL(req.url);
        if (url.pathname.endsWith('/categories')) return Response.json({ results: [] });
        if (url.pathname.endsWith('/identifications'))
          return Response.json({
            total_results: 2,
            results: [
              { id: 9, taxon: { id: 4626 } },
              { id: 8, taxon: { id: 48662 } },
            ],
          });
        if (url.pathname.endsWith('/taxa/4626'))
          return Response.json({ results: [{ ...taxon, preferred_common_name: 'Colimbo' }] });
        return Response.json({
          results: [{ id: 48662, name: 'Danaus plexippus', preferred_common_name: 'Monarca' }],
        });
      },
    },
  ]);
  http.install();
  try {
    const api = getINaturalistService(),
      ctx = createMockContext(),
      prefs = { locale: 'es', preferred_place_id: 31 };
    await api.getTaxon(4626, ctx, prefs);
    const r = await api.searchIdentifications({}, { page: 1, per_page: 2 }, ctx, prefs);
    expect(r.identifications.map((row) => row.taxon?.common_name)).toEqual(['Colimbo', 'Monarca']);
    expect(Object.fromEntries(new URL(http.calls[2]!.request.url).searchParams)).toEqual({
      id: '48662',
      is_active: 'any',
      per_page: '1',
      locale: 'es',
      preferred_place_id: '31',
    });
    const result = await runToolContract(inaturalistSearchIdentifications, {
      locale: 'es',
      names_place_id: 31,
      include_category_counts: true,
    });
    expect(result.structuredContent).toMatchObject({
      identifications: [{ id: 9 }, { id: 8, taxon: { common_name: 'Monarca' } }],
    });
    expect(JSON.stringify(result.content)).toContain('Monarca');
    const category = http.calls.find((c) => c.request.url.includes('/categories'));
    expect(category?.request.url).toContain('current=true');
    expect(category?.request.url).not.toContain('locale=');
    expect(category?.request.url).not.toContain('preferred_place_id=');
  } finally {
    http.restore();
  }
});

it('relays the assigned location flags on search and detail without adding them to the thread', async () => {
  const flags = { native: false, introduced: true, endemic: false, threatened: null };
  const http = createFetchMock([
    {
      match: /./,
      respond: () =>
        Response.json({
          total_results: 1,
          results: [
            {
              id: 12,
              quality_grade: 'research',
              taxon: { ...taxon, ...flags, preferred_common_name: 'Colimbo' },
              community_taxon: taxon,
            },
          ],
        }),
    },
  ]);
  http.install();
  try {
    for (const result of [
      await runToolContract(inaturalistSearchObservations, { locale: 'es' }),
      await runToolContract(inaturalistGetObservation, { locale: 'es', observation_id: [12] }),
    ]) {
      expect(result.structuredContent).toMatchObject({
        observations: [{ taxon: { ...flags, common_name: 'Colimbo' } }],
      });
      expect(JSON.stringify(result.content)).toContain(
        'native false · introduced true · endemic false · threatened unknown',
      );
    }
    expect(http.calls.map((c) => new URL(c.request.url).searchParams.get('locale'))).toEqual([
      'es',
      'es',
    ]);
  } finally {
    http.restore();
  }
});

it('keeps regional names separate from ranking geography and shows missing listings', async () => {
  const http = createFetchMock([
    {
      match: /./,
      respond: (req) => {
        if (new URL(req.url).pathname.endsWith('/taxa/12')) return Response.json({ results: [] });
        return Response.json({
          total_results: 2,
          results: [31, 6857].map((id) => ({
            count: 3,
            taxon: {
              ...taxon,
              id,
              preferred_common_name: 'Diver',
              establishment_means: { place_id: id, establishment_means: 'introduced' },
            },
          })),
        });
      },
    },
  ]);
  http.install();
  try {
    const prefs = { place_id: 31, names_place_id: 6857, locale: 'es' };
    const rows = [{ establishment_means: 'introduced' }, { establishment_means: null }];
    const counts = await runToolContract(inaturalistGetSpeciesCounts, prefs);
    const similar = await runToolContract(inaturalistGetSimilarSpecies, { ...prefs, taxon_id: 12 });
    expect(counts.structuredContent).toMatchObject({ species: rows });
    expect(similar.structuredContent).toMatchObject({ similar_species: rows });
    for (const result of [counts, similar]) {
      expect(JSON.stringify(result.content)).toContain('establishment_means: introduced');
      expect(JSON.stringify(result.content)).toContain('unknown for this exact place');
    }
    const unscoped = await runToolContract(inaturalistGetSpeciesCounts, {
      names_place_id: 6857,
      lat: 0,
      lng: 1,
      radius: 2,
    });
    expect(unscoped.isError).toBeFalsy();
    expect(JSON.stringify(unscoped)).not.toContain('establishment_means');
    for (const call of http.calls.slice(0, 2))
      expect(Object.fromEntries(new URL(call.request.url).searchParams)).toMatchObject({
        place_id: '31',
        preferred_place_id: '6857',
        locale: 'es',
      });
  } finally {
    http.restore();
  }
});

it('retains taxon preferences on explicit pages, scientific-name recovery and broader fallback', async () => {
  const http = createFetchMock([
    {
      match: /./,
      respond: (req) => {
        const url = new URL(req.url);
        const record = { ...taxon, preferred_common_name: 'Colimbo' };
        if (url.pathname.endsWith('/search'))
          return Response.json({ total_results: 1, results: [{ type: 'Taxon', record }] });
        if (url.searchParams.get('q') === 'Coopers hawk')
          return Response.json({ total_results: 0, results: [] });
        return Response.json({
          total_results: 1,
          results: [{ ...record, name: 'Gavia', rank: 'genus' }],
        });
      },
    },
  ]);
  http.install();
  try {
    for (const query of [{ q: 'Gavia', page: 1 }, { q: 'Gavia sp.' }, { q: 'Coopers hawk' }]) {
      const result = await runToolContract(inaturalistResolveName, {
        ...query,
        type: 'taxon',
        locale: 'es',
        names_place_id: 31,
      });
      expect(result.structuredContent).toMatchObject({ candidates: [{ common_name: 'Colimbo' }] });
      expect(JSON.stringify(result.content)).toContain('Colimbo');
    }
    expect(http.calls.some((c) => c.request.url.includes('/search?'))).toBe(true);
    for (const call of http.calls)
      expect(Object.fromEntries(new URL(call.request.url).searchParams)).toMatchObject({
        locale: 'es',
        preferred_place_id: '31',
      });
  } finally {
    http.restore();
  }
});

it.each([true, false])(
  'only classifies a matching preferred-place 422 on broader search (matching %s)',
  async (genuine) => {
    const http = createFetchMock([
      {
        match: /./,
        respond: (req) =>
          req.url.includes('/search?')
            ? Response.json(
                {
                  error: genuine
                    ? 'Unknown preferred_place_id 999'
                    : 'Bad query Unknown preferred_place_id 999',
                },
                { status: 422 },
              )
            : Response.json({ results: [], total_results: 0 }),
      },
    ]);
    http.install();
    try {
      const result = await runToolContract(inaturalistResolveName, {
        type: 'taxon',
        q: 'Coopers hawk',
        names_place_id: 999,
      });
      if (genuine) {
        expect(result.structuredContent).toMatchObject({
          error: { data: { reason: 'unknown_place_id' } },
        });
        expect(JSON.stringify(result.content)).toContain('names_place_id');
      } else {
        expect(result.structuredContent).toMatchObject({ found: false });
        expect(JSON.stringify(result.content)).toContain('fallback was unavailable');
      }
    } finally {
      http.restore();
    }
  },
);

it('propagates cancellation during the second profile request', async () => {
  const controller = new AbortController();
  const http = createFetchMock([
    {
      match: /./,
      respond: (req) => {
        if (req.url.includes('preferred_place_id')) controller.abort();
        return Response.json({ results: [taxon] });
      },
    },
  ]);
  http.install();
  try {
    const ctx = createMockContext({ signal: controller.signal });
    await expect(
      getINaturalistService().getTaxon(4626, ctx, { place_id: 31 }),
    ).rejects.toBeDefined();
    expect(controller.signal.aborted).toBe(true);
    expect(http.calls).toHaveLength(2);
  } finally {
    http.restore();
  }
});

it('refuses invalid sections and paging before the additional lookup', async () => {
  const http = createFetchMock([]);
  http.install();
  try {
    for (const [sections, reason] of [
      [['names', 'typo'], 'unknown_section'],
      [['names'], 'children_paging_not_applicable'],
    ] as const) {
      const result = await runToolContract(inaturalistGetTaxon, {
        taxon_id: 4626,
        sections: [...sections],
        place_id: 31,
        children_limit: 1,
      });
      expect(result.structuredContent).toMatchObject({ error: { data: { reason } } });
      expect(JSON.stringify(result.content)).toContain(reason);
    }
    expect(http.calls).toHaveLength(0);
  } finally {
    http.restore();
  }
});
