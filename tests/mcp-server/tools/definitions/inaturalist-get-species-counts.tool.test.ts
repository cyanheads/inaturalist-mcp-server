/**
 * @fileoverview Tests for inaturalist_get_species_counts — area validation,
 * the unpaired-annotation-value contract, the unknown_taxon_id passthrough,
 * the observer/project filters, absolute positions, the zero-hit, past-the-end,
 * and truncation enrichment, and format().
 * @module tests/mcp-server/tools/definitions/inaturalist-get-species-counts.tool.test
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
import { inaturalistGetSpeciesCounts } from '@/mcp-server/tools/definitions/inaturalist-get-species-counts.tool.js';
import {
  getINaturalistService,
  INaturalistService,
} from '@/services/inaturalist/inaturalist-service.js';
import { failingUpstream } from '../../../helpers/failing-upstream.js';
import {
  asService,
  createFakeService,
  resetFakeService,
} from '../../../helpers/fake-inaturalist-service.js';
import { speciesCount } from '../../../helpers/fixtures.js';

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

function species(count: number) {
  return Array.from({ length: count }, (_, i) =>
    speciesCount({ taxon_id: i + 1, observation_count: 100 - i }),
  );
}

describe('input validation', () => {
  it('uses the clamped offset beyond 10,000 and stops at an exactly full final page', async () => {
    const http = createFetchMock([
      {
        match: () => true,
        respond: () =>
          Response.json({
            total_results: 10500,
            results: Array.from({ length: 500 }, (_, i) => ({
              count: 501 - i,
              taxon: { id: i + 1, name: 'Example' },
            })),
          }),
      },
    ]);
    vi.mocked(getINaturalistService).mockReturnValue(
      new INaturalistService({
        userAgent: 'inaturalist-mcp-server/test',
        minRequestIntervalMs: 0,
        maxConcurrentRequests: 4,
        dailyRequestBudget: 1000,
      }),
    );
    http.install();
    try {
      const result = await runToolContract(inaturalistGetSpeciesCounts, {
        page: 21,
        per_page: 501,
        ident_taxon_id: [3],
        expected_nearby: false,
      });
      const query = new URL(http.calls[0]!.request.url).searchParams;
      expect(query.get('ident_taxon_id_exclusive')).toBe('3');
      expect(query.get('expected_nearby')).toBe('false');
      expect(http.calls[0]?.request.url).toContain('page=21&per_page=500');
      expect(result.structuredContent).toMatchObject({
        shown: 500,
        cap: 500,
        truncated: false,
        notice: 'per_page 501 was clamped to 500.',
      });
      const rows = inaturalistGetSpeciesCounts.output.parse(result.structuredContent).species;
      expect(rows[0]?.position).toBe(10001);
      expect(rows.at(-1)?.position).toBe(10500);
      const text = JSON.stringify(result.content);
      expect(text).toContain('10500. **');
      expect(text).not.toContain('Raise page');
    } finally {
      http.restore();
    }
  });
  it('forwards establishment, conservation, exact rank, rank band and month through the real service', async () => {
    const http = createFetchMock([
      {
        match: /api\.inaturalist\.org/,
        respond: () =>
          Response.json({
            total_results: 1,
            results: [{ count: 4, taxon: { id: 336675, rank: 'hybrid', name: 'Hybrid' } }],
          }),
      },
    ]);
    vi.mocked(getINaturalistService).mockReturnValue(
      new INaturalistService({
        userAgent: 'inaturalist-mcp-server/test',
        minRequestIntervalMs: 0,
        maxConcurrentRequests: 4,
        dailyRequestBudget: 1000,
      }),
    );
    http.install();
    try {
      const result = await runToolContract(inaturalistGetSpeciesCounts, {
        introduced: true,
        native: false,
        threatened: true,
        endemic: false,
        csi: ['EN', 'CR'],
        hrank: 'family',
        lrank: 'species',
        rank: 'hybrid',
        month: [1, 12],
      });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        total_results: 1,
        species: [{ taxon_id: 336675, rank: 'hybrid', observation_count: 4 }],
      });
      const url = new URL(http.calls[0]!.request.url);
      expect(Object.fromEntries(url.searchParams)).toMatchObject({
        introduced: 'true',
        native: 'false',
        threatened: 'true',
        endemic: 'false',
        csi: 'EN,CR',
        hrank: 'family',
        lrank: 'species',
        rank: 'hybrid',
        month: '1,12',
      });
      expect(JSON.stringify(result.content)).toContain('**total_results:** 1 taxa');
      expect(JSON.stringify(result.content)).toContain('hybrid');
    } finally {
      http.restore();
    }
  });

  it('rejects inverted rank levels before any request with recovery on both surfaces', async () => {
    const { http, service } = failingUpstream();
    vi.mocked(getINaturalistService).mockReturnValue(service);
    http.install();
    try {
      const result = await runToolContract(inaturalistGetSpeciesCounts, {
        hrank: 'species',
        lrank: 'family',
      });
      expect(result.structuredContent).toMatchObject({
        error: {
          data: {
            reason: 'inverted_rank_range',
            recovery: { hint: expect.stringContaining('coarser') },
          },
        },
      });
      expect(JSON.stringify(result.content)).toContain('coarser');
      expect(http.calls).toHaveLength(0);
    } finally {
      http.restore();
    }
  });

  it('composes empty month/csi notices and names only supplied narrowing filters', async () => {
    fake.getSpeciesCounts.mockResolvedValue({ total: 0, species: [] });
    const result = await runToolContract(inaturalistGetSpeciesCounts, {
      month: [],
      csi: [],
      introduced: false,
      rank: 'species',
      quality_grade: ['research', 'needs_id'],
    });
    expect(result.isError).toBeFalsy();
    const notice = (result.structuredContent as { notice: string }).notice;
    expect(notice).toContain('csi, month were empty and ignored');
    expect(notice).toContain('Drop introduced');
    expect(notice).toContain('drop rank');
    expect(notice).not.toContain('drop native');
    expect(JSON.stringify(result.content)).toContain(notice);
  });

  it('keeps the default and accepts oversized per_page for clamping', () => {
    expect(inaturalistGetSpeciesCounts.input.parse({}).per_page).toBe(25);
    expect(inaturalistGetSpeciesCounts.input.safeParse({ per_page: 500 }).success).toBe(true);
    expect(inaturalistGetSpeciesCounts.input.safeParse({ per_page: 501 }).success).toBe(true);
  });
});

describe('area validation', () => {
  it('rejects a partial coordinate triple', async () => {
    const ctx = createMockContext({ errors: inaturalistGetSpeciesCounts.errors });
    const input = inaturalistGetSpeciesCounts.input.parse({ lat: 47.6, lng: -122.3 });

    await expect(inaturalistGetSpeciesCounts.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'invalid_geography' },
    });
    expect(fake.getSpeciesCounts).not.toHaveBeenCalled();
  });

  it('rejects an area given in two forms at once', async () => {
    const ctx = createMockContext({ errors: inaturalistGetSpeciesCounts.errors });
    const input = inaturalistGetSpeciesCounts.input.parse({
      place_id: 1,
      lat: 47.6,
      lng: -122.3,
      radius: 10,
    });

    await expect(inaturalistGetSpeciesCounts.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'invalid_geography' },
    });
  });

  it('rejects an incomplete bounding box', async () => {
    const ctx = createMockContext({ errors: inaturalistGetSpeciesCounts.errors });
    const input = inaturalistGetSpeciesCounts.input.parse({ nelat: 47.7, nelng: -122.2 });

    await expect(inaturalistGetSpeciesCounts.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'invalid_geography' },
    });
  });
});

describe('ordered date range', () => {
  it('rejects d1 after d2 before any request, without a zero-hit notice', async () => {
    const args = { place_id: 14, d1: '2026-01-01', d2: '2025-01-01' };
    const ctx = createMockContext({ errors: inaturalistGetSpeciesCounts.errors });

    await expect(
      inaturalistGetSpeciesCounts.handler(inaturalistGetSpeciesCounts.input.parse(args), ctx),
    ).rejects.toMatchObject({ data: { reason: 'inverted_date_range' } });
    expect(fake.getSpeciesCounts).not.toHaveBeenCalled();
    expect(getEnrichment(ctx).notice).toBeUndefined();

    const result = await runToolContract(inaturalistGetSpeciesCounts, args);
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

describe('areas upstream answers with HTTP 500', () => {
  it('rejects a box whose nelat is south of swlat with no request and no retry', {
    timeout: 30_000,
  }, async () => {
    const { http, service } = failingUpstream();
    vi.mocked(getINaturalistService).mockReturnValue(service);
    http.install();
    try {
      const result = await runToolContract(inaturalistGetSpeciesCounts, {
        nelat: 37,
        nelng: -120,
        swlat: 38,
        swlng: -121,
        per_page: 1,
      });

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: {
          data: {
            reason: 'invalid_geography',
            recovery: { hint: expect.stringContaining('nelat at or north of swlat') },
          },
        },
      });
      expect(http.calls).toHaveLength(0);
    } finally {
      http.restore();
    }
  });

  it('passes an antimeridian-crossing box, where nelng is west of swlng, to the service', async () => {
    fake.getSpeciesCounts.mockResolvedValue({ total: 1, species: species(1) });
    const ctx = createMockContext({ errors: inaturalistGetSpeciesCounts.errors });
    const input = inaturalistGetSpeciesCounts.input.parse({
      nelat: 66,
      nelng: -170,
      swlat: 52,
      swlng: 170,
    });

    await inaturalistGetSpeciesCounts.handler(input, ctx);

    expect(fake.getSpeciesCounts.mock.calls[0]?.[0]).toMatchObject({
      nelat: 66,
      nelng: -170,
      swlat: 52,
      swlng: 170,
    });
  });

  it('rejects a calendar-invalid date at the schema, like a malformed one', () => {
    expect(
      inaturalistGetSpeciesCounts.input.safeParse({ place_id: 14, d1: '2026-02-30' }).success,
    ).toBe(false);
    expect(
      inaturalistGetSpeciesCounts.input.safeParse({ place_id: 14, d1: '2026-02-28' }).success,
    ).toBe(true);
  });
});

describe('annotation pairing', () => {
  it('rejects term_value_id supplied without term_id', async () => {
    const ctx = createMockContext({ errors: inaturalistGetSpeciesCounts.errors });
    const input = inaturalistGetSpeciesCounts.input.parse({ term_value_id: [6] });

    await expect(inaturalistGetSpeciesCounts.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'unpaired_annotation_value' },
    });
    expect(fake.getSpeciesCounts).not.toHaveBeenCalled();
  });
});

describe('unknown_taxon_id passthrough from the service', () => {
  it('propagates the service-thrown unknown_taxon_id error unchanged', async () => {
    fake.getSpeciesCounts.mockRejectedValue(
      new McpError(
        JsonRpcErrorCode.ValidationError,
        'iNaturalist does not recognize that taxon_id.',
        {
          reason: 'unknown_taxon_id',
          retryable: false,
        },
      ),
    );
    const ctx = createMockContext({ errors: inaturalistGetSpeciesCounts.errors });
    const input = inaturalistGetSpeciesCounts.input.parse({ taxon_id: 999_999_999 });

    await expect(inaturalistGetSpeciesCounts.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'unknown_taxon_id' },
    });
  });
});

describe('zero-hit and truncation enrichment', () => {
  it('returns an empty list with the zero-hit notice', async () => {
    fake.getSpeciesCounts.mockResolvedValue({ total: 0, species: [] });
    const ctx = createMockContext({ errors: inaturalistGetSpeciesCounts.errors });
    const input = inaturalistGetSpeciesCounts.input.parse({});

    const result = await inaturalistGetSpeciesCounts.handler(input, ctx);

    expect(result).toEqual({ total_results: 0, species: [] });
    expect(getEnrichment(ctx).notice).toBe(
      'No taxa recorded for those filters. Set quality_grade to include "needs_id".',
    );
  });

  it('names the date range only when d1 or d2 was supplied', async () => {
    fake.getSpeciesCounts.mockResolvedValue({ total: 0, species: [] });
    const ctx = createMockContext({ errors: inaturalistGetSpeciesCounts.errors });
    const input = inaturalistGetSpeciesCounts.input.parse({
      d2: '1800-01-01',
      quality_grade: ['research', 'needs_id'],
    });

    await inaturalistGetSpeciesCounts.handler(input, ctx);

    expect(getEnrichment(ctx).notice).toBe(
      'No taxa recorded for those filters. Widen or drop d1/d2.',
    );
  });

  it('names taxon_id as a candidate cause when one was supplied, on both surfaces', async () => {
    fake.getSpeciesCounts.mockResolvedValue({ total: 0, species: [] });

    const result = await runToolContract(inaturalistGetSpeciesCounts, {
      place_id: 14,
      taxon_id: 3,
    });

    expect(result.isError).toBeFalsy();
    const notice = (result.structuredContent as { notice?: string }).notice;
    expect(notice).toBe(
      'No taxa recorded for those filters. Widen the area, drop taxon_id or confirm it with inaturalist_resolve_name, or set quality_grade to include "needs_id".',
    );
    const text = (result.content ?? [])
      .map((block) => ('text' in block ? block.text : ''))
      .join('');
    expect(text).toContain('drop taxon_id or confirm it with inaturalist_resolve_name');
  });

  it('names iconic_taxa and the annotation pairing check before the quality remedy, on both surfaces', async () => {
    fake.getSpeciesCounts.mockResolvedValue({ total: 0, species: [] });
    const result = await runToolContract(inaturalistGetSpeciesCounts, {
      place_id: 1282,
      iconic_taxa: ['Chromista'],
      term_id: [1],
      term_value_id: [6],
      per_page: 1,
    });
    const expected =
      'No taxa recorded for those filters. Drop iconic_taxa, widen the area, check the term_id/term_value_id pairing with inaturalist_list_reference topic controlled_terms, or set quality_grade to include "needs_id".';
    expect((result.structuredContent as { notice?: string }).notice).toBe(expected);
    expect(JSON.stringify(result.content)).toContain(JSON.stringify(expected).slice(1, -1));
  });

  it('discloses truncation with the descending-rank ceiling when the page fills and more remain', async () => {
    fake.getSpeciesCounts.mockResolvedValue({ total: 100, species: species(25) });
    const ctx = createMockContext({ errors: inaturalistGetSpeciesCounts.errors });
    const input = inaturalistGetSpeciesCounts.input.parse({ per_page: 25, page: 1 });

    const result = await inaturalistGetSpeciesCounts.handler(input, ctx);

    expect(result.species).toHaveLength(25);
    const enrichment = getEnrichment(ctx);
    expect(enrichment.truncated).toBe(true);
    expect(enrichment.shown).toBe(25);
    expect(enrichment.cap).toBe(25);
    expect(enrichment.truncationCeiling).toBe(species(25).at(-1)?.observation_count);
  });

  it('reports truncated: false when the full result set fits on one page', async () => {
    fake.getSpeciesCounts.mockResolvedValue({ total: 3, species: species(3) });
    const ctx = createMockContext({ errors: inaturalistGetSpeciesCounts.errors });
    const input = inaturalistGetSpeciesCounts.input.parse({ per_page: 25, page: 1 });

    await inaturalistGetSpeciesCounts.handler(input, ctx);

    expect(getEnrichment(ctx)).toMatchObject({ truncated: false, shown: 3, cap: 25 });
  });

  it('carries the zero-result disclosure through the effective-output parse, on both surfaces', async () => {
    // getEnrichment reads an unvalidated accumulator, so only the result builder
    // — which parses output.extend(enrichment) — catches a required enrichment
    // field the handler never wrote.
    fake.getSpeciesCounts.mockResolvedValue({ total: 0, species: [] });

    const result = await runToolContract(inaturalistGetSpeciesCounts, { per_page: 25 });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      species: [],
      truncated: false,
      shown: 0,
      cap: 25,
      notice: 'No taxa recorded for those filters. Set quality_grade to include "needs_id".',
    });
    const text = (result.content ?? [])
      .map((block) => ('text' in block ? block.text : ''))
      .join('');
    expect(text).toContain(
      'No taxa recorded for those filters. Set quality_grade to include "needs_id".',
    );
  });

  it('echoes the applied quality_grade and captive defaults on every response', async () => {
    fake.getSpeciesCounts.mockResolvedValue({ total: 1, species: species(1) });
    const ctx = createMockContext({ errors: inaturalistGetSpeciesCounts.errors });
    const input = inaturalistGetSpeciesCounts.input.parse({});

    await inaturalistGetSpeciesCounts.handler(input, ctx);

    expect(getEnrichment(ctx).applied_filters).toEqual({
      quality_grade: ['research'],
      captive: false,
    });
  });
});

describe('captive cohort disclosure', () => {
  const COHORT =
    'Captive and cultivated records are graded casual, so captive: true without "casual" in quality_grade matches only records whose grade disagrees with their captive flag. Add "casual" to quality_grade for captive or cultivated records.';

  it('discloses the cohort on an empty ranking, with no needs_id remedy, on both surfaces', async () => {
    fake.getSpeciesCounts.mockResolvedValue({ total: 0, species: [] });
    const result = await runToolContract(inaturalistGetSpeciesCounts, {
      place_id: 1282,
      captive: true,
    });
    const expected = `${COHORT} No taxa recorded for those filters. Widen the area.`;
    expect((result.structuredContent as { notice?: string }).notice).toBe(expected);
    expect(JSON.stringify(result.content)).toContain(JSON.stringify(expected).slice(1, -1));
  });

  it('joins the clamp notice on an empty ranking', async () => {
    fake.getSpeciesCounts.mockResolvedValue({ total: 0, species: [] });
    const result = await runToolContract(inaturalistGetSpeciesCounts, {
      captive: true,
      quality_grade: ['research', 'needs_id'],
      per_page: 501,
    });
    expect((result.structuredContent as { notice?: string }).notice).toBe(
      `per_page 501 was clamped to 500. ${COHORT} No taxa recorded for those filters.`,
    );
  });

  it('joins the clamp, ignored-array and cohort notices at once, in order, on both surfaces', async () => {
    fake.getSpeciesCounts.mockResolvedValue({ total: 0, species: [] });
    const result = await runToolContract(inaturalistGetSpeciesCounts, {
      captive: true,
      quality_grade: ['research', 'needs_id'],
      per_page: 501,
      csi: [],
    });
    const notice = `per_page 501 was clamped to 500. csi was empty and ignored; omit empty filters to search without those restrictions. ${COHORT} No taxa recorded for those filters.`;
    expect((result.structuredContent as { notice?: string }).notice).toBe(notice);
    const text = (result.content ?? [])
      .map((block) => ('text' in block ? block.text : ''))
      .join('\n');
    expect(text).toContain(notice);
  });

  it('rides the truncation guidance and an untruncated page alike', async () => {
    fake.getSpeciesCounts.mockResolvedValue({ total: 100, species: species(25) });
    const truncated = await runToolContract(inaturalistGetSpeciesCounts, { captive: true });
    expect(truncated.structuredContent).toMatchObject({
      truncated: true,
      notice: `${COHORT} 100 taxa match. Raise page to walk further down the ranking, or raise per_page (max 500).`,
    });

    fake.getSpeciesCounts.mockResolvedValue({ total: 3, species: species(3) });
    const whole = await runToolContract(inaturalistGetSpeciesCounts, { captive: true });
    expect(whole.structuredContent).toMatchObject({ truncated: false, notice: COHORT });
  });

  it('keeps the date and area remedies but no needs_id one for a casual captive ranking', async () => {
    fake.getSpeciesCounts.mockResolvedValue({ total: 0, species: [] });
    const result = await runToolContract(inaturalistGetSpeciesCounts, {
      place_id: 1282,
      captive: true,
      quality_grade: ['casual'],
      d1: '2027-01-01',
    });
    expect((result.structuredContent as { notice?: string }).notice).toBe(
      'No taxa recorded for those filters. Widen or drop d1/d2, or widen the area.',
    );
  });

  it('leaves a wild ranking without the cohort notice', async () => {
    fake.getSpeciesCounts.mockResolvedValue({ total: 3, species: species(3) });
    const result = await runToolContract(inaturalistGetSpeciesCounts, { captive: false });
    expect(result.structuredContent).not.toHaveProperty('notice');
  });
});

describe('a page past the end of the ranking', () => {
  it('says the page is past the end and names the last page, on both surfaces', async () => {
    fake.getSpeciesCounts.mockResolvedValue({ total: 99_891, species: [] });

    const result = await runToolContract(inaturalistGetSpeciesCounts, {
      place_id: 1,
      per_page: 50,
      page: 2000,
      ident_taxon_id: [5097],
      expected_nearby: true,
    });

    expect(result.isError).toBeFalsy();
    const expected =
      'Page 2000 is past the end: 99891 taxa match, so the last page holding results at per_page 50 is 1998. Request page 1998 or lower — the filters are not what emptied this page.';
    expect(result.structuredContent).toMatchObject({
      total_results: 99_891,
      species: [],
      truncated: false,
      shown: 0,
      cap: 50,
      notice: expected,
    });
    const text = (result.content ?? [])
      .map((block) => ('text' in block ? block.text : ''))
      .join('');
    expect(text).toContain(expected);
    expect(text).not.toContain('Widen the area');
  });
});

describe('absolute position', () => {
  it('carries each row’s position on structuredContent and numbers the rendered list from it', async () => {
    fake.getSpeciesCounts.mockResolvedValue({
      total: 99_891,
      species: [
        speciesCount({ position: 7, taxon_id: 9083, common_name: 'Northern Cardinal' }),
        speciesCount({ position: 8, taxon_id: 7089, common_name: 'Canada Goose' }),
        speciesCount({ position: 9, taxon_id: 46017, common_name: 'Eastern Gray Squirrel' }),
      ],
    });

    const result = await runToolContract(inaturalistGetSpeciesCounts, {
      place_id: 1,
      per_page: 3,
      page: 3,
    });

    expect(result.isError).toBeFalsy();
    const rows = (result.structuredContent as { species: { position: number; rank: string }[] })
      .species;
    expect(rows.map((row) => row.position)).toEqual([7, 8, 9]);
    expect(rows.every((row) => row.rank === 'species')).toBe(true);
    const text = (result.content ?? [])
      .map((block) => ('text' in block ? block.text : ''))
      .join('');
    expect(text).toContain('7. **Northern Cardinal**');
    expect(text).toContain('9. **Eastern Gray Squirrel**');
    expect(text).not.toMatch(/^1\. /m);
  });

  it('forwards page and per_page so the service can offset the positions', async () => {
    fake.getSpeciesCounts.mockResolvedValue({ total: 1, species: species(1) });
    const ctx = createMockContext({ errors: inaturalistGetSpeciesCounts.errors });

    await inaturalistGetSpeciesCounts.handler(
      inaturalistGetSpeciesCounts.input.parse({ page: 3, per_page: 3 }),
      ctx,
    );

    expect(fake.getSpeciesCounts.mock.calls[0]?.[0]).toMatchObject({ page: 3, per_page: 3 });
  });
});

describe('observer and project filters', () => {
  it('forwards user_id, user_login, and project_id to species_counts', async () => {
    fake.getSpeciesCounts.mockResolvedValue({ total: 1, species: species(1) });
    const ctx = createMockContext({ errors: inaturalistGetSpeciesCounts.errors });

    await inaturalistGetSpeciesCounts.handler(
      inaturalistGetSpeciesCounts.input.parse({ user_login: 'loarie', project_id: 189155 }),
      ctx,
    );

    expect(fake.getSpeciesCounts.mock.calls[0]?.[0]).toMatchObject({
      user_login: 'loarie',
      project_id: 189155,
    });
    expect(fake.getSpeciesCounts.mock.calls[0]?.[0]?.user_id).toBeUndefined();
  });

  it('rejects user_id with user_login before any request', async () => {
    const result = await runToolContract(inaturalistGetSpeciesCounts, {
      user_id: 1,
      user_login: 'kueda',
    });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        data: {
          reason: 'conflicting_observer',
          recovery: { hint: expect.stringContaining('user_id or user_login') },
        },
      },
    });
    expect(fake.getSpeciesCounts).not.toHaveBeenCalled();
  });

  it('names the observer and the project among the widening options only when supplied', async () => {
    fake.getSpeciesCounts.mockResolvedValue({ total: 0, species: [] });
    const ctx = createMockContext({ errors: inaturalistGetSpeciesCounts.errors });

    await inaturalistGetSpeciesCounts.handler(
      inaturalistGetSpeciesCounts.input.parse({ user_id: 1, project_id: 227779 }),
      ctx,
    );

    expect(getEnrichment(ctx).notice).toBe(
      'No taxa recorded for those filters. Drop user_id or confirm the observer with inaturalist_resolve_name, drop project_id or confirm it with inaturalist_resolve_name, or set quality_grade to include "needs_id".',
    );
  });

  it('names the identifier and unobserved-by filters after the observer remedy', async () => {
    fake.getSpeciesCounts.mockResolvedValue({ total: 0, species: [] });
    const ctx = createMockContext({ errors: inaturalistGetSpeciesCounts.errors });

    await inaturalistGetSpeciesCounts.handler(
      inaturalistGetSpeciesCounts.input.parse({
        user_id: 134993,
        unobserved_by_user_id: 134993,
        ident_user_id: 205278,
      }),
      ctx,
    );

    expect(getEnrichment(ctx).notice).toBe(
      'No taxa recorded for those filters. Drop user_id or confirm the observer with inaturalist_resolve_name, drop ident_user_id or confirm the identifier with inaturalist_resolve_name, drop unobserved_by_user_id or confirm the user with inaturalist_resolve_name, or set quality_grade to include "needs_id".',
    );
  });

  it.each([
    ['ident_user_id', 205278, 'Unknown ident_user_id: [205278]'],
    ['unobserved_by_user_id', 'natureguy', 'Unknown unobserved_by_user_id natureguy'],
  ] as const)(
    'forwards %s through the real service and maps its unknown value to unknown_user',
    async (field, value, body) => {
      const http = createFetchMock([
        {
          match: /api\.inaturalist\.org\/v1\/observations\/species_counts\?/,
          respond: (request) =>
            new URL(request.url).searchParams.get('place_id') === '1'
              ? new Response(JSON.stringify({ error: body, status: 422 }), { status: 422 })
              : Response.json({ total_results: 0, results: [] }),
        },
      ]);
      vi.mocked(getINaturalistService).mockReturnValue(
        new INaturalistService({
          userAgent: 'inaturalist-mcp-server/test (+https://example.test)',
          minRequestIntervalMs: 0,
          maxConcurrentRequests: 4,
          dailyRequestBudget: 1000,
        }),
      );
      http.install();
      try {
        const ok = await runToolContract(inaturalistGetSpeciesCounts, {
          place_id: 1282,
          [field]: value,
        });
        expect(ok.isError).toBeFalsy();
        expect(new URL(http.calls[0]!.request.url).searchParams.get(field)).toBe(String(value));

        const failed = await runToolContract(inaturalistGetSpeciesCounts, {
          place_id: 1,
          [field]: value,
        });
        expect(failed.structuredContent).toMatchObject({
          error: {
            message: expect.stringContaining(field),
            data: {
              reason: 'unknown_user',
              recovery: { hint: expect.stringContaining('inaturalist_resolve_name type user') },
            },
          },
        });
        expect(JSON.stringify(failed.content)).toContain(field);
      } finally {
        http.restore();
      }
    },
  );

  it('declares unknown_user over all four user selectors', () => {
    const entry = inaturalistGetSpeciesCounts.errors?.find(
      (candidate) => candidate.reason === 'unknown_user',
    );
    for (const field of ['user_id', 'user_login', 'ident_user_id', 'unobserved_by_user_id']) {
      expect(entry?.when).toContain(field);
    }
    expect(entry?.recovery).not.toContain('observer');
  });

  it('surfaces an unknown project as unknown_project_id with the resolve_name recovery', async () => {
    const http = createFetchMock([
      {
        match: /api\.inaturalist\.org\/v1\/observations\/species_counts\?/,
        respond: () =>
          new Response(JSON.stringify({ error: 'Unknown project_id: [999999999]', status: 422 }), {
            status: 422,
          }),
      },
    ]);
    vi.mocked(getINaturalistService).mockReturnValue(
      new INaturalistService({
        userAgent: 'inaturalist-mcp-server/test (+https://example.test)',
        minRequestIntervalMs: 0,
        maxConcurrentRequests: 4,
        dailyRequestBudget: 1000,
      }),
    );
    http.install();
    try {
      const result = await runToolContract(inaturalistGetSpeciesCounts, {
        project_id: 999_999_999,
      });

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.ValidationError,
          data: {
            reason: 'unknown_project_id',
            recovery: { hint: expect.stringContaining('inaturalist_resolve_name type project') },
          },
        },
      });
      expect(http.calls[0]?.request.url).toContain('project_id=999999999');
    } finally {
      http.restore();
    }
  });
});

describe('request URL without the observer or project filters', () => {
  it('builds the same query string as before those filters existed', async () => {
    const http = createFetchMock([
      {
        match: /api\.inaturalist\.org\/v1\/observations\/species_counts\?/,
        respond: () => Response.json({ total_results: 0, results: [] }),
      },
    ]);
    vi.mocked(getINaturalistService).mockReturnValue(
      new INaturalistService({
        userAgent: 'inaturalist-mcp-server/test (+https://example.test)',
        minRequestIntervalMs: 0,
        maxConcurrentRequests: 4,
        dailyRequestBudget: 1000,
      }),
    );
    http.install();
    try {
      const result = await runToolContract(inaturalistGetSpeciesCounts, {
        place_id: 1,
        taxon_id: 3,
        page: 2,
      });

      expect(result.isError).toBeFalsy();
      expect(http.calls[0]?.request.url).toBe(
        'https://api.inaturalist.org/v1/observations/species_counts?captive=false&page=2&per_page=25&place_id=1&quality_grade=research&taxon_id=3',
      );
    } finally {
      http.restore();
    }
  });
});

describe('format()', () => {
  it('labels hybrid leaf taxa without changing row fields or ranking positions', async () => {
    fake.getSpeciesCounts.mockResolvedValue({
      total: 1,
      species: [speciesCount({ position: 7, taxon_id: 336675, rank: 'hybrid' })],
    });
    const result = await runToolContract(inaturalistGetSpeciesCounts, {});
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      total_results: 1,
      species: [{ position: 7, taxon_id: 336675, rank: 'hybrid' }],
    });
    const text = JSON.stringify(result.content);
    expect(text).toContain('**total_results:** 1 taxa');
    expect(text).toContain('7. **Monarch**');
    expect(text).toContain('hybrid');
  });
  it('renders the header and a ranked numbered list with the photo block', () => {
    const result = { total_results: 4200, species: [speciesCount()] };
    const [block] = inaturalistGetSpeciesCounts.format?.(result) ?? [];
    const text = block && 'text' in block ? block.text : '';

    expect(text).toContain('**total_results:** 4200 taxa');
    expect(text).toContain(
      '1. **Monarch** (*Danaus plexippus*) — 4200 observations · species · Insecta · taxon_id 48662',
    );
    expect(text).toContain('**Photo:**');
  });

  it('renders an empty species list with just the header line', () => {
    const result = { total_results: 0, species: [] };
    const [block] = inaturalistGetSpeciesCounts.format?.(result) ?? [];
    const text = block && 'text' in block ? block.text : '';

    expect(text).toBe('**total_results:** 0 taxa');
  });

  it('does not let a community-editable name forge a heading', () => {
    const FORGERY = '## Forged heading';
    const result = {
      total_results: 1,
      species: [
        speciesCount({
          common_name: `Monarch\n${FORGERY}`,
          name: `Danaus\r${FORGERY}`,
          rank: `species\n${FORGERY}`,
          iconic_taxon_name: `Insecta\n${FORGERY}`,
        }),
      ],
    };
    const [block] = inaturalistGetSpeciesCounts.format?.(result) ?? [];
    const text = block && 'text' in block ? block.text : '';

    expect(text.split(/\r\n|[\r\n]/).filter((line) => line.startsWith(FORGERY))).toEqual([]);
  });
});

describe('working 0.4.0 valid listed annotation characterization', () => {
  it('stays silent on valid listed pairs with hits and retains generic pairing guidance when a valid pair returns 0', async () => {
    fake.getSpeciesCounts.mockResolvedValueOnce({ total: 1, species: species(1) });
    const hit = await runToolContract(inaturalistGetSpeciesCounts, {
      place_id: 31,
      taxon_id: 48662,
      term_id: [1, 17],
      term_value_id: [6, 18],
    });
    expect(hit.isError).toBeFalsy();
    const hitNotice = (hit.structuredContent as { notice?: string }).notice ?? '';
    expect(hitNotice).toContain('Multiple annotation values match any one annotation');
    expect(hitNotice).not.toContain('belongs to');
    expect(hitNotice).not.toContain('unlisted');

    fake.getSpeciesCounts.mockResolvedValueOnce({ total: 0, species: [] });
    const zeroValid = await runToolContract(inaturalistGetSpeciesCounts, {
      place_id: 31,
      taxon_id: 48662,
      term_id: [12],
      term_value_id: [13],
    });
    expect(zeroValid.isError).toBeFalsy();
    const zeroNotice = (zeroValid.structuredContent as { notice?: string }).notice ?? '';
    expect(zeroNotice).toContain(
      'check the term_id/term_value_id pairing with inaturalist_list_reference topic controlled_terms and taxon_id',
    );
    expect(JSON.stringify(zeroValid.content)).toContain(
      'check the term_id/term_value_id pairing with inaturalist_list_reference topic controlled_terms and taxon_id',
    );
  });
});

describe('issue #82 — annotation membership, unlisted, and unchecked notices on species counts', () => {
  it('names parent attribute 17 on [1]+[18] zero-hit species counts and suppresses generic pairing hint on both surfaces', async () => {
    const http = createFetchMock([
      {
        match: (req) =>
          new URL(req.url).origin === 'https://api.inaturalist.org' &&
          new URL(req.url).pathname === '/v1/observations/species_counts',
        respond: () => Response.json({ total_results: 0, results: [] }),
      },
      {
        match: 'https://api.inaturalist.org/v1/taxa/48662',
        respond: () => Response.json({ results: [{ id: 48662, is_active: true }] }),
      },
      {
        match: 'https://api.inaturalist.org/v1/controlled_terms',
        respond: () =>
          Response.json({
            results: [
              {
                id: 1,
                label: 'Life Stage',
                multivalued: false,
                values: [{ id: 6, label: 'Larva', blocking: false }],
              },
              {
                id: 17,
                label: 'Alive or Dead',
                multivalued: false,
                values: [{ id: 18, label: 'Alive', blocking: false }],
              },
            ],
          }),
      },
    ]);
    vi.mocked(getINaturalistService).mockReturnValue(
      new INaturalistService({
        userAgent: 'inaturalist-mcp-server/test (+https://example.test)',
        minRequestIntervalMs: 0,
        maxConcurrentRequests: 1,
        dailyRequestBudget: 1000,
      }),
    );
    http.install();
    try {
      const result = await runToolContract(inaturalistGetSpeciesCounts, {
        place_id: 31,
        taxon_id: 48662,
        term_id: [1],
        term_value_id: [18],
        per_page: 1,
      });
      expect(result.isError).toBeFalsy();
      // Sequential awaiting at maxConcurrentRequests: 1 runs all 3 requests without self-preemption!
      expect(http.calls.map((c) => new URL(c.request.url).pathname)).toEqual([
        '/v1/observations/species_counts',
        '/v1/taxa/48662',
        '/v1/controlled_terms',
      ]);
      const notice = (result.structuredContent as { notice?: string }).notice ?? '';
      expect(notice).toContain('18 (Alive)');
      expect(notice).toContain('17 (Alive or Dead)');
      expect(notice).not.toContain('check the term_id/term_value_id pairing');
      expect(JSON.stringify(result.content)).toContain('17 (Alive or Dead)');
    } finally {
      http.restore();
    }
  });

  it('composes unlisted and unchecked notices across nonempty, truncated, and zero-hit pages and skips supplemental calls on primary failure', async () => {
    fake.getSpeciesCounts.mockResolvedValue({ total: 100, species: species(25) });
    const partialUnlistedTruncated = await runToolContract(inaturalistGetSpeciesCounts, {
      term_id: [1, 999],
      per_page: 25,
    });
    expect(partialUnlistedTruncated.isError).toBeFalsy();
    const truncNotice =
      (partialUnlistedTruncated.structuredContent as { notice?: string }).notice ?? '';
    expect(truncNotice).toContain('Multiple annotation values match any one annotation');
    expect(truncNotice).toContain('term_id 999 is unlisted in controlled_terms');
    expect(truncNotice).toContain('100 taxa match. Raise page');
    expect(JSON.stringify(partialUnlistedTruncated.content)).toContain(
      'term_id 999 is unlisted in controlled_terms',
    );

    fake.getControlledTermsSupplemental.mockResolvedValue(undefined);
    fake.getSpeciesCounts.mockResolvedValue({ total: 0, species: [] });
    const uncheckedZero = await runToolContract(inaturalistGetSpeciesCounts, {
      place_id: 31,
      term_id: [1],
      term_value_id: [18],
    });
    const uncheckedNotice = (uncheckedZero.structuredContent as { notice?: string }).notice ?? '';
    expect(uncheckedNotice).toContain(
      'Annotation IDs (term_id and term_value_id) were not checked against controlled_terms',
    );
    expect(uncheckedNotice).not.toContain('check the term_id/term_value_id pairing');
    expect(JSON.stringify(uncheckedZero.content)).toContain('not checked against controlled_terms');

    fake.getControlledTermsSupplemental.mockClear();
    fake.getSpeciesCounts.mockRejectedValueOnce(
      new McpError(JsonRpcErrorCode.ValidationError, 'Unknown place', {
        reason: 'unknown_place_id',
        retryable: false,
      }),
    );
    const failed = await runToolContract(inaturalistGetSpeciesCounts, {
      place_id: 99999999,
      term_id: [1],
    });
    expect(failed.isError).toBe(true);
    expect(fake.getControlledTermsSupplemental).not.toHaveBeenCalled();
  });
});

describe('F2 — pre-I/O validations run before applyLimit and radiusClampNotice', () => {
  it.each([
    ['invalid_geography', { lat: 47.6, lng: -122.3, per_page: 501 }, 'invalid_geography'],
    [
      'inverted_date_range',
      {
        lat: 47.6,
        lng: -122.3,
        radius: 20_041,
        d1: '2026-01-01',
        d2: '2025-01-01',
        per_page: 501,
      },
      'inverted_date_range',
    ],
    [
      'unpaired_annotation_value',
      { lat: 47.6, lng: -122.3, radius: 20_041, term_value_id: [6], per_page: 501 },
      'unpaired_annotation_value',
    ],
    [
      'inverted_rank_range',
      {
        lat: 47.6,
        lng: -122.3,
        radius: 20_041,
        hrank: 'species' as const,
        lrank: 'family' as const,
        per_page: 501,
      },
      'inverted_rank_range',
    ],
    [
      'conflicting_observer',
      {
        lat: 47.6,
        lng: -122.3,
        radius: 20_041,
        user_id: 1,
        user_login: 'kueda',
        per_page: 501,
      },
      'conflicting_observer',
    ],
  ] as const)(
    'emits zero clamp logs and zero counter increments on %s',
    async (_label, args, reason) => {
      const ctx = createMockContext({ errors: inaturalistGetSpeciesCounts.errors });
      const log = ctx.log as MockContextLogger;
      const parsed = inaturalistGetSpeciesCounts.input.parse(args);

      await expect(inaturalistGetSpeciesCounts.handler(parsed, ctx)).rejects.toMatchObject({
        data: { reason },
      });
      expect(fake.getSpeciesCounts).not.toHaveBeenCalled();
      expect(log.calls.some((c) => c.msg.includes('Read limit clamped'))).toBe(false);
      expect(clampCounterAdd).not.toHaveBeenCalled();
    },
  );
});

describe('issue #104 — single-user filter validation on species counts', () => {
  it('rejects "any", comma lists, and whitespace-only values pre-I/O and forwards trimmed logins', async () => {
    const { http, service } = failingUpstream();
    vi.mocked(getINaturalistService).mockReturnValue(service);
    http.install();
    try {
      for (const field of ['user_login', 'ident_user_id', 'unobserved_by_user_id'] as const) {
        for (const bad of ['any', ' any ', 'kueda,loarie', 'kueda, loarie', '   ']) {
          const result = await runToolContract(inaturalistGetSpeciesCounts, { [field]: bad });
          expect(result.isError).toBe(true);
          expect(JSON.stringify(result.content)).toContain(field);
        }
      }
      expect(http.calls).toHaveLength(0);
    } finally {
      http.restore();
      vi.mocked(getINaturalistService).mockReturnValue(asService(fake));
    }

    fake.getSpeciesCounts.mockResolvedValue({ total: 1, species: species(1) });
    const trimmed = await runToolContract(inaturalistGetSpeciesCounts, {
      user_login: ' kueda ',
      ident_user_id: ' loarie ',
      unobserved_by_user_id: ' natureguy ',
    });
    expect(trimmed.isError).toBeFalsy();
    expect(fake.getSpeciesCounts).toHaveBeenCalledWith(
      expect.objectContaining({
        user_login: 'kueda',
        ident_user_id: 'loarie',
        unobserved_by_user_id: 'natureguy',
      }),
      expect.anything(),
    );
  });
});
