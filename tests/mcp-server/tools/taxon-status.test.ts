/**
 * @fileoverview Taxon-scoped calls keep the original result when reporting a retired ID.
 * @module tests/mcp-server/tools/taxon-status
 */
import { createFetchMock, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { inaturalistGetHistogram } from '@/mcp-server/tools/definitions/inaturalist-get-histogram.tool.js';
import { inaturalistGetLeaderboard } from '@/mcp-server/tools/definitions/inaturalist-get-leaderboard.tool.js';
import { inaturalistGetSimilarSpecies } from '@/mcp-server/tools/definitions/inaturalist-get-similar-species.tool.js';
import { inaturalistGetSpeciesCounts } from '@/mcp-server/tools/definitions/inaturalist-get-species-counts.tool.js';
import { inaturalistListReference } from '@/mcp-server/tools/definitions/inaturalist-list-reference.tool.js';
import { inaturalistSearchObservations } from '@/mcp-server/tools/definitions/inaturalist-search-observations.tool.js';
import {
  getINaturalistService,
  INaturalistService,
} from '@/services/inaturalist/inaturalist-service.js';
import {
  rawLeaderboardEntry,
  rawObservation,
  rawPopularFieldValue,
  rawTaxon,
  rawTaxonCount,
} from '../../helpers/fixtures.js';

vi.mock('@/services/inaturalist/inaturalist-service.js', async (original) => ({
  ...(await original<typeof import('@/services/inaturalist/inaturalist-service.js')>()),
  getINaturalistService: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(getINaturalistService).mockReturnValue(
    new INaturalistService({
      userAgent: 'test',
      minRequestIntervalMs: 0,
      maxConcurrentRequests: 1,
      dailyRequestBudget: 10,
    }),
  );
});

const routes = [
  ['observations', inaturalistSearchObservations, {}, rawObservation(), 'observations'],
  ['observations/species_counts', inaturalistGetSpeciesCounts, {}, rawTaxonCount(), 'species'],
  [
    'observations/observers',
    inaturalistGetLeaderboard,
    { kind: 'observers' },
    rawLeaderboardEntry(),
    'entries',
  ],
  [
    'observations/identifiers',
    inaturalistGetLeaderboard,
    { kind: 'identifiers' },
    rawLeaderboardEntry({ count: 42 }),
    'entries',
  ],
  ['observations/histogram', inaturalistGetHistogram, { interval: 'day' }, null, 'buckets'],
  [
    'observations/popular_field_values',
    inaturalistListReference,
    { topic: 'controlled_terms' },
    rawPopularFieldValue(),
    'observed_usage',
  ],
  [
    'identifications/similar_species',
    inaturalistGetSimilarSpecies,
    {},
    rawTaxonCount(),
    'similar_species',
  ],
] as const;

const scope = { taxon_id: 5112 };
const inactive = { id: 5112, is_active: false, current_synonymous_taxon_ids: [1579017] };
const profile = 'https://api.inaturalist.org/v1/taxa/5112';
const similar = rawTaxonCount({ taxon: rawTaxon({ id: 1579017 }) });

describe('original scope', () => {
  it.each(routes)(
    '%s never looks up an invalid or rejected scope',
    async (route, definition, args) => {
      const http = createFetchMock([
        { match: /\/controlled_terms$/, respond: Response.json({ results: [] }) },
        {
          match: (request) => new URL(request.url).pathname === `/v1/${route}`,
          respond: Response.json({ error: 'Unknown taxon_id 5112' }, { status: 422 }),
        },
      ]);
      http.install();
      try {
        const invalid = await runToolContract(definition, { ...args, taxon_id: 0 });
        expect(invalid.isError).toBe(true);
        expect(http.calls).toHaveLength(0);
        const rejected = await runToolContract(definition, { ...args, ...scope });
        expect(rejected.structuredContent).toMatchObject({
          error: {
            data: {
              reason: 'unknown_taxon_id',
              recovery: { hint: expect.stringContaining('inaturalist_resolve_name') },
            },
          },
        });
        expect(JSON.stringify(rejected.content)).toContain('inaturalist_resolve_name');
        expect(http.calls).toHaveLength(route.endsWith('/popular_field_values') ? 2 : 1);
      } finally {
        http.restore();
      }
    },
  );

  it('keeps the past-end page guidance and ignored filters beside a retired taxon', async () => {
    const http = createFetchMock([
      { match: profile, respond: Response.json({ results: [inactive] }) },
      { match: /observations\?/, respond: Response.json({ total_results: 1, results: [] }) },
    ]);
    http.install();
    try {
      const result = await runToolContract(inaturalistSearchObservations, {
        ...scope,
        page: 2,
        per_page: 1,
        ident_taxon_id: [],
      });
      expect(result.structuredContent).toMatchObject({
        total_results: 1,
        shown: 0,
        has_more: false,
      });
      for (const surface of [result.structuredContent, result.content]) {
        expect(JSON.stringify(surface)).toContain('ident_taxon_id was empty and ignored');
        expect(JSON.stringify(surface)).toContain('taxon_id 5112 is inactive');
        expect(JSON.stringify(surface)).toMatch(/page 1/i);
      }
    } finally {
      http.restore();
    }
  });

  it.each([
    [{ id: 5112, is_active: true }, undefined],
    [{ ...inactive, is_active: true }, undefined],
    [{ id: 5112, is_active: false }, 'current_synonymous_taxon_ids unavailable'],
    [
      { ...inactive, current_synonymous_taxon_ids: null },
      'current_synonymous_taxon_ids unavailable',
    ],
    [
      { ...inactive, current_synonymous_taxon_ids: [3, 'bad'] },
      'current_synonymous_taxon_ids unavailable',
    ],
    [
      { ...inactive, current_synonymous_taxon_ids: [] },
      'current_synonymous_taxon_ids none recorded',
    ],
    [
      { ...inactive, current_synonymous_taxon_ids: [3, 4] },
      'current_synonymous_taxon_ids 3, 4 (pass one as taxon_id',
    ],
    [{ id: 5112 }, 'Status of taxon_id 5112 is unknown'],
    [{ ...inactive, id: 999 }, 'Status of taxon_id 5112 is unknown'],
    [{ ...inactive, is_active: 'false' }, 'Status of taxon_id 5112 is unknown'],
    [null, 'Status of taxon_id 5112 is unknown'],
  ] as const)('reports only verified lifecycle facts for %j', async (record, expected) => {
    const http = createFetchMock([
      { match: profile, respond: Response.json({ results: [record] }) },
      {
        match: /observations\?/,
        respond: Response.json({ total_results: 1, results: [rawObservation()] }),
      },
    ]);
    http.install();
    try {
      const result = await runToolContract(inaturalistSearchObservations, scope);
      expect(result.structuredContent).toMatchObject({ total_results: 1, shown: 1 });
      for (const surface of [result.structuredContent, result.content]) {
        const text = JSON.stringify(surface);
        if (expected) expect(text).toContain(expected);
        else expect(text).not.toMatch(/inactive|unknown|current_synonymous_taxon_ids/);
        if (expected?.includes('unknown')) expect(text).not.toMatch(/inactive|1579017/);
        if (expected?.startsWith('current_')) expect(text).toContain('taxon_id 5112 is inactive');
      }
    } finally {
      http.restore();
    }
  });

  it.each([
    ['HTTP 422', () => Response.json({ error: 'Unknown taxon_id 5112' }, { status: 422 })],
    ['HTTP 503', () => new Response(null, { status: 503 })],
    ['HTTP 429', () => new Response(null, { status: 429 })],
    ['redirect', () => new Response(null, { status: 302, headers: { location: '/login' } })],
    ['non-JSON', () => new Response('broken')],
    ['HTML', () => new Response('<html>maintenance</html>')],
    ['invalid shape', () => Response.json({ results: {} })],
    [
      'network reset',
      () => {
        throw new TypeError('fetch failed');
      },
    ],
    [
      'body reset',
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new DOMException('reset', 'AbortError'));
            },
          }),
        ),
    ],
  ] as const)('keeps a scoped result after %s with no retry', async (_reason, respond) => {
    const http = createFetchMock([
      { match: profile, respond },
      {
        match: /observations\?/,
        respond: Response.json({ total_results: 2, results: [rawObservation()] }),
      },
    ]);
    http.install();
    try {
      const result = await runToolContract(inaturalistSearchObservations, {
        ...scope,
        per_page: 1,
      });
      expect(result.structuredContent).toMatchObject({
        total_results: 2,
        shown: 1,
        truncated: true,
      });
      for (const surface of [result.structuredContent, result.content]) {
        expect(JSON.stringify(surface)).toContain('Status of taxon_id 5112 is unknown');
        expect(JSON.stringify(surface)).toContain('Raise page to 2');
      }
      expect(http.calls).toHaveLength(2);
    } finally {
      http.restore();
    }
  });
  it.each(routes)(
    '%s reports the retired ID after empty and populated results',
    async (route, definition, args, row, key) => {
      for (const count of [0, 1]) {
        const http = createFetchMock([
          { match: /\/controlled_terms$/, respond: Response.json({ results: [] }) },
          { match: profile, respond: Response.json({ results: [inactive] }) },
          {
            match: (request) => new URL(request.url).pathname === `/v1/${route}`,
            respond: Response.json(
              row === null
                ? { results: { day: { '2026-04-02': count } } }
                : { total_results: count, results: count ? [row] : [] },
            ),
          },
        ]);
        http.install();
        try {
          const result = await runToolContract(definition, { ...scope, ...args });
          expect(result.structuredContent).toMatchObject({
            [key]: row === null ? [{ count }] : count ? [expect.any(Object)] : [],
          });
          for (const surface of [result.structuredContent, result.content]) {
            const text = JSON.stringify(surface);
            expect(text.match(/taxon_id 5112 is inactive/g)).toHaveLength(1);
            expect(text).toContain('current_synonymous_taxon_ids 1579017');
            expect(text).not.toContain('inaturalist_get_taxon');
            if (!count && row === null) expect(text).toMatch(/Try an earlier .*taxon_id 5112/);
          }
          expect(http.calls).toHaveLength(key === 'observed_usage' ? 3 : 2);
          expect(new URL(http.calls.at(-2)!.request.url).searchParams.get('taxon_id')).toBe('5112');
          expect(http.calls.at(-1)!.request.url).toBe(profile);
        } finally {
          http.restore();
        }
      }
    },
  );
  it('retains a successor ranked first and the cap guidance on both surfaces', async () => {
    const http = createFetchMock([
      { match: profile, respond: Response.json({ results: [inactive] }) },
      {
        match: /similar_species/,
        respond: Response.json({ total_results: 2, results: [similar, rawTaxonCount()] }),
      },
    ]);
    http.install();
    try {
      const result = await runToolContract(inaturalistGetSimilarSpecies, { ...scope, limit: 1 });
      expect(new URL(http.calls[0]!.request.url).searchParams.get('taxon_id')).toBe('5112');
      expect(result.structuredContent).toMatchObject({
        taxon_id: 5112,
        similar_species: [{ taxon_id: 1579017 }],
        truncated: true,
        cap: 1,
        shown: 1,
        notice: expect.stringContaining('Raise limit'),
      });
      expect(JSON.stringify(result.content)).toContain('taxon_id 1579017');
      expect(JSON.stringify(result.content)).toContain('Raise limit');
    } finally {
      http.restore();
    }
  });
});
