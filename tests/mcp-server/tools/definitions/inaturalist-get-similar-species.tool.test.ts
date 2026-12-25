/**
 * @fileoverview Tests for inaturalist_get_similar_species — area validation,
 * the unknown_taxon_id passthrough, the upstream 422 mapping to
 * taxon_rank_too_coarse and unknown_taxon_id on the wire, the zero-hit and limit-truncation
 * enrichment (with the descending-rank ceiling), and format().
 * @module tests/mcp-server/tools/definitions/inaturalist-get-similar-species.tool.test
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import {
  createFetchMock,
  createMockContext,
  getEnrichment,
  type MockContextLogger,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { inaturalistGetSimilarSpecies } from '@/mcp-server/tools/definitions/inaturalist-get-similar-species.tool.js';
import {
  getINaturalistService,
  INaturalistService,
} from '@/services/inaturalist/inaturalist-service.js';
import {
  asService,
  createFakeService,
  resetFakeService,
} from '../../../helpers/fake-inaturalist-service.js';
import { similarSpecies } from '../../../helpers/fixtures.js';

const { clampCounterAdd } = vi.hoisted(() => ({ clampCounterAdd: vi.fn() }));
vi.mock('@cyanheads/mcp-ts-core/utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@cyanheads/mcp-ts-core/utils')>();
  return {
    ...actual,
    createCounter: (...args: Parameters<typeof actual.createCounter>) =>
      args[0] === 'mcp.inaturalist.limits.clamped'
        ? { add: clampCounterAdd }
        : actual.createCounter(...args),
  };
});

vi.mock('@/services/inaturalist/inaturalist-service.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/services/inaturalist/inaturalist-service.js')>();
  return { ...actual, getINaturalistService: vi.fn() };
});

const fake = createFakeService();

beforeEach(() => {
  resetFakeService(fake);
  clampCounterAdd.mockClear();
  vi.mocked(getINaturalistService).mockReturnValue(asService(fake));
});

function candidates(count: number) {
  return Array.from({ length: count }, (_, i) =>
    similarSpecies({ taxon_id: i + 1, misidentification_count: count - i }),
  );
}

describe('area validation', () => {
  it('rejects a partial coordinate triple', async () => {
    const ctx = createMockContext({ errors: inaturalistGetSimilarSpecies.errors });
    const input = inaturalistGetSimilarSpecies.input.parse({
      taxon_id: 48662,
      lat: 47.6,
      lng: -122.3,
    });

    await expect(inaturalistGetSimilarSpecies.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'invalid_geography' },
    });
    expect(fake.getSimilarSpecies).not.toHaveBeenCalled();
  });

  it('rejects an area given in two forms at once', async () => {
    const ctx = createMockContext({ errors: inaturalistGetSimilarSpecies.errors });
    const input = inaturalistGetSimilarSpecies.input.parse({
      taxon_id: 48662,
      place_id: 46,
      lat: 47.6,
      lng: -122.3,
      radius: 10,
    });

    await expect(inaturalistGetSimilarSpecies.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'invalid_geography' },
    });
  });
});

describe('ordered date range', () => {
  it('rejects d1 after d2 before any request, without a zero-hit notice', async () => {
    const args = { taxon_id: 48662, d1: '2026-01-01', d2: '2025-01-01' };
    const ctx = createMockContext({ errors: inaturalistGetSimilarSpecies.errors });

    await expect(
      inaturalistGetSimilarSpecies.handler(inaturalistGetSimilarSpecies.input.parse(args), ctx),
    ).rejects.toMatchObject({ data: { reason: 'inverted_date_range' } });
    expect(fake.getSimilarSpecies).not.toHaveBeenCalled();
    expect(getEnrichment(ctx).notice).toBeUndefined();

    const result = await runToolContract(inaturalistGetSimilarSpecies, args);
    expect(result.structuredContent).toMatchObject({
      error: {
        data: {
          reason: 'inverted_date_range',
          recovery: { hint: expect.stringContaining('on or before d2') },
        },
      },
    });
  });
});

describe('unknown_taxon_id passthrough from the service', () => {
  it('propagates the service-thrown unknown_taxon_id error unchanged', async () => {
    fake.getSimilarSpecies.mockRejectedValue(
      new McpError(
        JsonRpcErrorCode.ValidationError,
        'iNaturalist does not recognize that taxon_id.',
        {
          reason: 'unknown_taxon_id',
          retryable: false,
        },
      ),
    );
    const ctx = createMockContext({ errors: inaturalistGetSimilarSpecies.errors });
    const input = inaturalistGetSimilarSpecies.input.parse({ taxon_id: 999_999_999 });

    await expect(inaturalistGetSimilarSpecies.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'unknown_taxon_id' },
    });
  });
});

/**
 * The rank floor is enforced upstream, as a 422 whose body names the taxon. These
 * run the real service — its fetch, its expected-status handling, and
 * `mapUpstreamError()` — behind a strict fetch mock, so the wire shape asserted
 * here is the one the mapping actually produces.
 */
describe('upstream 422 mapping on the wire', () => {
  function realServiceAnswering(body: { error: string; status: number }) {
    const http = createFetchMock([
      {
        match: /api\.inaturalist\.org\/v1\/identifications\/similar_species/,
        respond: () => new Response(JSON.stringify(body), { status: 422 }),
      },
    ]);
    const service = new INaturalistService({
      userAgent: 'inaturalist-mcp-server/test (+https://example.test)',
      minRequestIntervalMs: 0,
      maxConcurrentRequests: 4,
      dailyRequestBudget: 1000,
    });
    vi.mocked(getINaturalistService).mockReturnValue(service);
    return http;
  }

  const textOf = (result: Awaited<ReturnType<typeof runToolContract>>) =>
    (result.content ?? []).map((block) => ('text' in block ? block.text : '')).join('');

  it('fails a class-rank taxon as taxon_rank_too_coarse with the declared recovery', async () => {
    const http = realServiceAnswering({ error: 'Taxon 3 is not genus or finer', status: 422 });
    http.install();
    try {
      const result = await runToolContract(inaturalistGetSimilarSpecies, { taxon_id: 3 });

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.ValidationError,
          data: {
            reason: 'taxon_rank_too_coarse',
            retryable: false,
            recovery: {
              hint: inaturalistGetSimilarSpecies.errors?.find(
                (entry) => entry.reason === 'taxon_rank_too_coarse',
              )?.recovery,
            },
          },
        },
      });
      const data = (result.structuredContent as { error: { data: Record<string, unknown> } }).error
        .data;
      expect(data).not.toHaveProperty('endpoint');
      expect(textOf(result)).toContain('inaturalist_resolve_name');
      expect(textOf(result)).toContain('genus');
      expect(http.calls).toHaveLength(1);
    } finally {
      http.restore();
    }
  });

  it('still fails an unknown taxon id as unknown_taxon_id', async () => {
    const http = realServiceAnswering({ error: 'Unknown taxon_id 999999999', status: 422 });
    http.install();
    try {
      const result = await runToolContract(inaturalistGetSimilarSpecies, { taxon_id: 999_999_999 });

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.ValidationError,
          data: {
            reason: 'unknown_taxon_id',
            recovery: { hint: expect.stringContaining('inaturalist_resolve_name') },
          },
        },
      });
    } finally {
      http.restore();
    }
  });

  it('states the genus-or-finer floor in the tool description and on taxon_id', () => {
    expect(inaturalistGetSimilarSpecies.description).toContain('genus or finer');
    expect(inaturalistGetSimilarSpecies.input.shape.taxon_id.description).toContain(
      'genus or finer',
    );
  });
});

describe('zero-hit and limit-truncation enrichment', () => {
  it('points from a co-identification pair to the matching observations and threads', () => {
    const { description } = inaturalistGetSimilarSpecies;
    expect(description).toContain('inaturalist_search_observations');
    expect(description).toContain('ident_taxon_id');
    expect(description).toContain('inaturalist_get_observation');
  });

  it('discloses the upstream ceiling and renders co-identifications rather than corrections', async () => {
    fake.getSimilarSpecies.mockResolvedValue({ total: 24, similar: candidates(24) });
    const result = await runToolContract(inaturalistGetSimilarSpecies, {
      taxon_id: 48662,
      limit: 50,
    });
    expect(result.structuredContent).toMatchObject({
      shown: 24,
      cap: 24,
      truncated: true,
      notice: expect.stringContaining('limit 50 was clamped to 24.'),
    });
    const text = JSON.stringify(result.content);
    expect(text).toContain('observations identified as both');
    expect(text).not.toContain('corrected');
  });
  it('returns an empty list with the zero-hit notice', async () => {
    fake.getSimilarSpecies.mockResolvedValue({ total: 0, similar: [] });
    const ctx = createMockContext({ errors: inaturalistGetSimilarSpecies.errors });
    const input = inaturalistGetSimilarSpecies.input.parse({ taxon_id: 48662 });

    const result = await inaturalistGetSimilarSpecies.handler(input, ctx);

    expect(result).toEqual({ taxon_id: 48662, similar_species: [] });
    expect(getEnrichment(ctx).notice).toBe(
      'No related taxa were returned for quality_grade research. Add "needs_id" to quality_grade.',
    );
  });

  it('names the area filter as a cause only when an area was given', async () => {
    fake.getSimilarSpecies.mockResolvedValue({ total: 0, similar: [] });
    const ctx = createMockContext({ errors: inaturalistGetSimilarSpecies.errors });
    const input = inaturalistGetSimilarSpecies.input.parse({ taxon_id: 48662, place_id: 14 });

    await inaturalistGetSimilarSpecies.handler(input, ctx);

    expect(getEnrichment(ctx).notice).toBe(
      'No related taxa were returned for quality_grade research. Drop the area filter, or add "needs_id" to quality_grade.',
    );
  });

  it('names the date range and the area together when both were given', async () => {
    fake.getSimilarSpecies.mockResolvedValue({ total: 0, similar: [] });
    const ctx = createMockContext({ errors: inaturalistGetSimilarSpecies.errors });
    const input = inaturalistGetSimilarSpecies.input.parse({
      taxon_id: 48662,
      place_id: 14,
      d1: '2090-01-01',
    });

    await inaturalistGetSimilarSpecies.handler(input, ctx);

    expect(getEnrichment(ctx).notice).toBe(
      'No related taxa were returned for quality_grade research. Drop the area filter, drop the d1/d2 range, or add "needs_id" to quality_grade.',
    );
  });

  it('discloses truncation with the descending-rank ceiling when the in-process limit cuts the set', async () => {
    fake.getSimilarSpecies.mockResolvedValue({ total: 24, similar: candidates(24) });
    const ctx = createMockContext({ errors: inaturalistGetSimilarSpecies.errors });
    const input = inaturalistGetSimilarSpecies.input.parse({ taxon_id: 48662, limit: 20 });

    const result = await inaturalistGetSimilarSpecies.handler(input, ctx);

    expect(result.similar_species).toHaveLength(20);
    const enrichment = getEnrichment(ctx);
    expect(enrichment.truncated).toBe(true);
    expect(enrichment.shown).toBe(20);
    expect(enrichment.cap).toBe(20);
    expect(enrichment.truncationCeiling).toBe(candidates(24)[19]?.misidentification_count);
    expect(enrichment.totalCount).toBe(24);
  });

  it('reports truncated: false when the whole confusion set fits under the limit', async () => {
    fake.getSimilarSpecies.mockResolvedValue({ total: 3, similar: candidates(3) });
    const ctx = createMockContext({ errors: inaturalistGetSimilarSpecies.errors });
    const input = inaturalistGetSimilarSpecies.input.parse({ taxon_id: 48662 });

    await inaturalistGetSimilarSpecies.handler(input, ctx);

    expect(getEnrichment(ctx)).toMatchObject({
      truncated: false,
      shown: 3,
      cap: 20,
      totalCount: 3,
    });
  });

  it('carries the zero-result disclosure through the effective-output parse, on both surfaces', async () => {
    // getEnrichment reads an unvalidated accumulator, so only the result builder
    // — which parses output.extend(enrichment) — catches a required enrichment
    // field the handler never wrote.
    fake.getSimilarSpecies.mockResolvedValue({ total: 0, similar: [] });

    const result = await runToolContract(inaturalistGetSimilarSpecies, { taxon_id: 48662 });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      similar_species: [],
      applied_filters: { quality_grade: ['research'], captive: false },
      totalCount: 0,
      truncated: false,
      shown: 0,
      cap: 20,
      notice:
        'No related taxa were returned for quality_grade research. Add "needs_id" to quality_grade.',
    });
    const text = (result.content ?? [])
      .map((block) => ('text' in block ? block.text : ''))
      .join('');
    expect(text).toContain('No related taxa were returned for quality_grade research.');
    expect(text).toContain('**Applied filters:** quality_grade research · captive: false');
  });
});

describe('captive cohort disclosure', () => {
  const COHORT =
    'Captive and cultivated records are graded casual, so captive: true without "casual" in quality_grade matches only records whose grade disagrees with their captive flag. Add "casual" to quality_grade for captive or cultivated records.';

  it('joins the zero-hit notice on both surfaces', async () => {
    fake.getSimilarSpecies.mockResolvedValue({ total: 0, similar: [] });
    const result = await runToolContract(inaturalistGetSimilarSpecies, {
      taxon_id: 48662,
      place_id: 1282,
      captive: true,
    });
    const expected = `${COHORT} No related taxa were returned for quality_grade research. Drop the area filter.`;
    expect((result.structuredContent as { notice?: string }).notice).toBe(expected);
    expect(JSON.stringify(result.content)).toContain(JSON.stringify(expected).slice(1, -1));
  });

  it('joins the clamp and truncation guidance', async () => {
    fake.getSimilarSpecies.mockResolvedValue({ total: 24, similar: candidates(24) });
    const result = await runToolContract(inaturalistGetSimilarSpecies, {
      taxon_id: 48662,
      captive: true,
      limit: 50,
    });
    expect((result.structuredContent as { notice?: string }).notice).toBe(
      `limit 50 was clamped to 24. ${COHORT} Upstream serves at most 24 related taxa and publishes no paging, so this list may be cut. Narrow the area or date filters to explore a smaller set.`,
    );
  });

  it('joins the limit clamp, radius clamp and cohort notices at once, in order, on both surfaces', async () => {
    fake.getSimilarSpecies.mockResolvedValue({ total: 24, similar: candidates(24) });
    const result = await runToolContract(inaturalistGetSimilarSpecies, {
      taxon_id: 48662,
      lat: 47.6,
      lng: -122.3,
      radius: 20_041,
      captive: true,
      limit: 50,
    });
    const notice = `limit 50 was clamped to 24. radius 20041 was clamped to 20040. ${COHORT} Upstream serves at most 24 related taxa and publishes no paging, so this list may be cut. Narrow the area or date filters to explore a smaller set.`;
    expect((result.structuredContent as { notice?: string }).notice).toBe(notice);
    expect(JSON.stringify(result.content)).toContain(JSON.stringify(notice).slice(1, -1));
  });

  it('rides an uncut list, and stays off once casual is searched', async () => {
    fake.getSimilarSpecies.mockResolvedValue({ total: 3, similar: candidates(3) });
    const captive = await runToolContract(inaturalistGetSimilarSpecies, {
      taxon_id: 48662,
      captive: true,
    });
    expect((captive.structuredContent as { notice?: string }).notice).toBe(COHORT);

    const casual = await runToolContract(inaturalistGetSimilarSpecies, {
      taxon_id: 48662,
      captive: true,
      quality_grade: ['casual'],
    });
    expect(casual.structuredContent).not.toHaveProperty('notice');
  });
});

describe('format()', () => {
  it('renders the header and a ranked numbered list with the photo block', () => {
    const result = { taxon_id: 48662, similar_species: [similarSpecies()] };
    const [block] = inaturalistGetSimilarSpecies.format?.(result) ?? [];
    const text = block && 'text' in block ? block.text : '';

    expect(text).toContain('**taxon_id:** 48662 · **look-alikes returned:** 1');
    expect(text).toContain(
      '1. **Viceroy** (*Limenitis archippus*) — 12 observations identified as both · species · 50000 observations · taxon_id 48663',
    );
    expect(text).toContain('**Photo:**');
  });

  it('renders "observation count not published" for a null observations_count', () => {
    const result = {
      taxon_id: 48662,
      similar_species: [similarSpecies({ observations_count: null })],
    };
    const [block] = inaturalistGetSimilarSpecies.format?.(result) ?? [];
    const text = block && 'text' in block ? block.text : '';

    expect(text).toContain('observation count not published');
  });

  it('does not let a community-editable name forge a heading', () => {
    const FORGERY = '## Forged heading';
    const result = {
      taxon_id: 48662,
      similar_species: [
        similarSpecies({
          common_name: `Viceroy\n${FORGERY}`,
          name: `Limenitis\r${FORGERY}`,
          rank: `species\n${FORGERY}`,
        }),
      ],
    };
    const [block] = inaturalistGetSimilarSpecies.format?.(result) ?? [];
    const text = block && 'text' in block ? block.text : '';

    expect(text.split(/\r\n|[\r\n]/).filter((line) => line.startsWith(FORGERY))).toEqual([]);
  });
});

describe('issue #111 — applied_filters, zero-hit guidance, and description', () => {
  const textOf = (result: Awaited<ReturnType<typeof runToolContract>>) =>
    (result.content ?? []).map((block) => ('text' in block ? block.text : '')).join('\n');

  it('states the research-grade, wild-only defaults in the tool description', () => {
    expect(inaturalistGetSimilarSpecies.description).toContain(
      'Defaults to research-grade, wild-only records and echoes those defaults back.',
    );
  });

  it('echoes deduplicated applied_filters on normal hits, truncated hits, and zero-hit responses on both surfaces', async () => {
    fake.getSimilarSpecies.mockResolvedValueOnce({
      total: 2,
      similar: [
        similarSpecies({
          taxon_id: 27184,
          name: 'Plethodon glutinosus',
          common_name: 'Northern Slimy Salamander',
          misidentification_count: 6,
        }),
        similarSpecies({
          taxon_id: 27192,
          name: 'Plethodon teyahalee',
          common_name: 'Southern Appalachian Salamander',
          misidentification_count: 1,
        }),
      ],
    });
    const normal = await runToolContract(inaturalistGetSimilarSpecies, {
      taxon_id: 27188,
      place_id: 72645,
      quality_grade: ['research', 'needs_id', 'research', 'casual'],
    });
    expect(normal.isError).toBeFalsy();
    expect(normal.structuredContent).toMatchObject({
      applied_filters: { quality_grade: ['research', 'needs_id', 'casual'], captive: false },
      truncated: false,
      shown: 2,
    });
    expect(textOf(normal)).toContain(
      '**Applied filters:** quality_grade research, needs_id, casual · captive: false',
    );

    fake.getSimilarSpecies.mockResolvedValueOnce({ total: 24, similar: candidates(24) });
    const truncated = await runToolContract(inaturalistGetSimilarSpecies, {
      taxon_id: 1579017,
      limit: 10,
    });
    expect(truncated.isError).toBeFalsy();
    expect(truncated.structuredContent).toMatchObject({
      applied_filters: { quality_grade: ['research'], captive: false },
      truncated: true,
      shown: 10,
    });
    expect(textOf(truncated)).toContain(
      '**Applied filters:** quality_grade research · captive: false',
    );

    fake.getSimilarSpecies.mockResolvedValueOnce({ total: 0, similar: [] });
    const zeroHit = await runToolContract(inaturalistGetSimilarSpecies, {
      taxon_id: 27188,
      place_id: 72645,
    });
    expect(zeroHit.isError).toBeFalsy();
    expect(zeroHit.structuredContent).toMatchObject({
      applied_filters: { quality_grade: ['research'], captive: false },
      truncated: false,
      shown: 0,
      notice:
        'No related taxa were returned for quality_grade research. Drop the area filter, or add "needs_id" to quality_grade.',
    });
    expect(textOf(zeroHit)).toContain(
      '**Applied filters:** quality_grade research · captive: false',
    );
    expect(textOf(zeroHit)).toContain('add "needs_id" to quality_grade');
  });

  it('suppresses the needs_id suggestion when needs_id is already searched or captive is true', async () => {
    fake.getSimilarSpecies.mockResolvedValue({ total: 0, similar: [] });

    const withNeedsId = await runToolContract(inaturalistGetSimilarSpecies, {
      taxon_id: 27188,
      quality_grade: ['research', 'needs_id'],
    });
    expect((withNeedsId.structuredContent as { notice?: string }).notice).toBe(
      'No related taxa were returned for quality_grade research, needs_id.',
    );
    expect(textOf(withNeedsId)).not.toContain('add "needs_id"');

    const withNeedsIdAndArea = await runToolContract(inaturalistGetSimilarSpecies, {
      taxon_id: 27188,
      place_id: 72645,
      quality_grade: ['research', 'needs_id'],
    });
    expect((withNeedsIdAndArea.structuredContent as { notice?: string }).notice).toBe(
      'No related taxa were returned for quality_grade research, needs_id. Drop the area filter.',
    );

    const captiveCasual = await runToolContract(inaturalistGetSimilarSpecies, {
      taxon_id: 27188,
      captive: true,
      quality_grade: ['casual'],
    });
    expect((captiveCasual.structuredContent as { notice?: string }).notice).toBe(
      'No related taxa were returned for quality_grade casual.',
    );
    expect(textOf(captiveCasual)).toContain(
      '**Applied filters:** quality_grade casual · captive: true',
    );
    expect(textOf(captiveCasual)).not.toContain('needs_id');

    const wildCasual = await runToolContract(inaturalistGetSimilarSpecies, {
      taxon_id: 27188,
      captive: false,
      quality_grade: ['casual'],
    });
    expect((wildCasual.structuredContent as { notice?: string }).notice).toBe(
      'No related taxa were returned for quality_grade casual. Add "needs_id" to quality_grade.',
    );
  });
});

describe('F1 — pre-I/O validations run before applyLimit and radiusClampNotice', () => {
  it.each([
    [
      'invalid_geography (partial triple)',
      { taxon_id: 48662, lat: 47.6, lng: -122.3, limit: 50 },
      'invalid_geography',
    ],
    [
      'invalid_geography (two area forms)',
      { taxon_id: 48662, place_id: 46, lat: 47.6, lng: -122.3, radius: 20_041, limit: 50 },
      'invalid_geography',
    ],
    [
      'invalid_geography (inverted bbox)',
      { taxon_id: 48662, nelat: 37, nelng: -120, swlat: 38, swlng: -121, limit: 50 },
      'invalid_geography',
    ],
    [
      'inverted_date_range with oversized limit and radius',
      {
        taxon_id: 48662,
        lat: 47.6,
        lng: -122.3,
        radius: 20_041,
        d1: '2026-01-01',
        d2: '2025-01-01',
        limit: 50,
      },
      'inverted_date_range',
    ],
  ] as const)(
    'emits zero clamp logs and zero counter increments on %s',
    async (_label, args, reason) => {
      const ctx = createMockContext({ errors: inaturalistGetSimilarSpecies.errors });
      const log = ctx.log as MockContextLogger;
      const parsed = inaturalistGetSimilarSpecies.input.parse(args);

      await expect(inaturalistGetSimilarSpecies.handler(parsed, ctx)).rejects.toMatchObject({
        data: { reason },
      });
      expect(fake.getSimilarSpecies).not.toHaveBeenCalled();
      expect(log.calls.some((c) => c.msg.includes('Read limit clamped'))).toBe(false);
      expect(clampCounterAdd).not.toHaveBeenCalled();
    },
  );
});
