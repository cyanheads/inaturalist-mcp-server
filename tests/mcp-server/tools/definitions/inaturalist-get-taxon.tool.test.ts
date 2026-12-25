/**
 * @fileoverview Tests for inaturalist_get_taxon — the not_found and
 * unknown_section contracts, the sections_applied enrichment, the
 * outline-on-overflow arm on a fabricated oversized document (the six named
 * sections plus the virtual summary group, and the re-call notice), the
 * sections re-call path (requested keys plus alwaysKeep), the kind:'full'
 * path on a normal-sized document, and format() for both arms.
 * @module tests/mcp-server/tools/definitions/inaturalist-get-taxon.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { validateDefinitions } from '@cyanheads/mcp-ts-core/linter';
import {
  createFetchMock,
  createMockContext,
  getEnrichment,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { inaturalistTaxonResource } from '@/mcp-server/resources/definitions/inaturalist-taxon.resource.js';
import { inaturalistGetTaxon } from '@/mcp-server/tools/definitions/inaturalist-get-taxon.tool.js';
import {
  getINaturalistService,
  INaturalistService,
} from '@/services/inaturalist/inaturalist-service.js';
import { projectTaxonDocument } from '@/services/inaturalist/projections.js';
import type { ConservationStatus } from '@/services/inaturalist/types.js';
import {
  asService,
  createFakeService,
  resetFakeService,
} from '../../../helpers/fake-inaturalist-service.js';
import { projectedTaxonDocument, rawTaxonDocument } from '../../../helpers/fixtures.js';
import { markdownNodes, markdownText } from '../../../helpers/rendering-commonmark.js';

vi.mock('@/services/inaturalist/inaturalist-service.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/services/inaturalist/inaturalist-service.js')>();
  return { ...actual, getINaturalistService: vi.fn() };
});

const fake = createFakeService();

beforeEach(() => {
  resetFakeService(fake);
  vi.mocked(getINaturalistService).mockReturnValue(asService(fake));
});

/** 300 synthetic listings — large enough alone to push the document past the
 * 24,000-byte default outline budget, while every other section stays small. */
function oversizedConservationStatuses(count: number): ConservationStatus[] {
  return Array.from({ length: count }, (_, i) => ({
    status: `Status text ${i} — a longer authority-specific description of concern level`,
    authority: `Authority Body Number ${i}`,
    iucn: 30,
    iucn_code: 'VU' as const,
    place: `Place Region ${i}`,
    place_id: i + 1,
    url: `https://example.test/conservation/status/${i}`,
  }));
}

/**
 * Every client loads these strings each session, so they state what the field
 * does and point at the next tool, never how upstream misbehaves or how large
 * its payload is.
 */
describe('advertised descriptions', () => {
  it('keeps the outline contract and the resolve pointer without narrating payload size', () => {
    const description = inaturalistGetTaxon.description;
    expect(description).not.toContain('95 KB');
    expect(description).not.toContain('projected before anything else happens');
    expect(description).toContain('inaturalist_resolve_name');
    expect(description).toContain('outline of its sections with their byte sizes');
    expect(description).toContain(
      'summary, taxonomy, children, conservation, photos, and encyclopedia',
    );
  });

  it('states the taxon_id constraint and pointer without the upstream 422 wiring', () => {
    const field = inaturalistGetTaxon.input.shape.taxon_id;
    expect(field.description).not.toContain('422');
    expect(field.description).not.toContain('upstream');
    expect(field.description).toContain('inaturalist_resolve_name');
    expect(field.safeParse(1.5).success).toBe(false);
    expect(field.safeParse(0).success).toBe(false);
    expect(field.safeParse(48662).success).toBe(true);
  });

  it('describes output.notice for both outline overflow and summary-omitted inactive taxa', () => {
    const noticeDesc = inaturalistGetTaxon.output.shape.notice.description ?? '';
    expect(noticeDesc).toMatch(/outline|re-call/i);
    expect(noticeDesc).toMatch(/inactive/i);
    expect(noticeDesc).toContain('summary');
  });

  it('passes mcp-ts-core definition linting with zero errors or warnings', () => {
    const report = validateDefinitions({ tools: [inaturalistGetTaxon] });
    expect(report.errors).toEqual([]);
    expect(report.warnings).toEqual([]);
    expect(report.passed).toBe(true);
  });
});

describe('not_found', () => {
  it('throws not_found when upstream returns an empty results array', async () => {
    fake.getTaxon.mockResolvedValue(null);
    const ctx = createMockContext({ errors: inaturalistGetTaxon.errors });
    const input = inaturalistGetTaxon.input.parse({ taxon_id: 999_999_999 });

    await expect(inaturalistGetTaxon.handler(input, ctx)).rejects.toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      data: { reason: 'not_found' },
    });
  });
});

/** The hint `INaturalistService.consumeBudget()` throws once the daily budget is spent. */
const BUDGET_HINT =
  'The upstream daily request allowance is spent; retry after the next UTC midnight, or raise INATURALIST_DAILY_REQUEST_BUDGET only if this deployment does not share an egress IP.';

describe('rate_budget_exhausted', () => {
  it('declares the service-thrown daily budget refusal inline', () => {
    expect(inaturalistGetTaxon.errors).toContainEqual({
      reason: 'rate_budget_exhausted',
      code: JsonRpcErrorCode.RateLimited,
      when: 'This server has spent its daily iNaturalist request budget for the current UTC day.',
      recovery: BUDGET_HINT,
      retryable: false,
      thrownBy: 'service',
    });
  });

  it('keeps -32003, retryable false, and the service hint on the wire once the budget is spent', async () => {
    const http = createFetchMock([
      {
        match: /api\.inaturalist\.org\/v1\/taxa\/48662/,
        respond: () => Response.json({ total_results: 1, results: [rawTaxonDocument()] }),
      },
      {
        match: /api\.inaturalist\.org\/v1\/taxa\/48663/,
        respond: () => Response.json({ total_results: 1, results: [rawTaxonDocument()] }),
      },
    ]);
    vi.mocked(getINaturalistService).mockReturnValue(
      new INaturalistService({
        userAgent: 'inaturalist-mcp-server/test (+https://example.test)',
        minRequestIntervalMs: 0,
        maxConcurrentRequests: 4,
        dailyRequestBudget: 1,
      }),
    );
    http.install();
    try {
      expect((await runToolContract(inaturalistGetTaxon, { taxon_id: 48662 })).isError).toBeFalsy();
      const spent = await runToolContract(inaturalistGetTaxon, { taxon_id: 48663 });

      expect(spent.isError).toBe(true);
      expect(spent.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.RateLimited,
          data: {
            reason: 'rate_budget_exhausted',
            retryable: false,
            recovery: { hint: BUDGET_HINT },
          },
        },
      });
      expect(JSON.stringify(spent.content)).toContain('rate_budget_exhausted');
      expect(http.calls).toHaveLength(1);
    } finally {
      http.restore();
    }
  });
});

/**
 * The handler's return type is a union (the outline arm resolves synchronously),
 * so awaiting it in a try/catch is what reaches the thrown message.
 */
async function rejectionMessage(
  input: Parameters<typeof inaturalistGetTaxon.handler>[0],
  ctx: Parameters<typeof inaturalistGetTaxon.handler>[1],
): Promise<string> {
  try {
    await inaturalistGetTaxon.handler(input, ctx);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('Expected the handler to reject.');
}

describe('unknown_section', () => {
  it('throws unknown_section for a name the projected document does not carry, without calling the service', async () => {
    const ctx = createMockContext({ errors: inaturalistGetTaxon.errors });
    const input = inaturalistGetTaxon.input.parse({
      taxon_id: 48662,
      sections: ['nonexistent'],
    });

    await expect(inaturalistGetTaxon.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'unknown_section' },
    });
    expect(fake.getTaxon).not.toHaveBeenCalled();
  });

  /**
   * `sections` is an unbounded array of unbounded strings, and the rejection
   * message named every unknown entry — mirroring the caller's whole input back
   * into `content[]` and `structuredContent.error` for the agent to read.
   */
  it('bounds the rejection message instead of echoing the whole rejected array', async () => {
    const ctx = createMockContext({ errors: inaturalistGetTaxon.errors });
    const input = inaturalistGetTaxon.input.parse({
      taxon_id: 48662,
      sections: Array.from({ length: 500 }, (_, i) => `bogus-${i}-${'x'.repeat(200)}`),
    });

    const message = await rejectionMessage(input, ctx);

    expect(message.length).toBeLessThan(600);
    // It still has to say what the caller may ask for.
    expect(message).toContain('summary');
    expect(message).toContain('encyclopedia');
  });

  it('still names the unknown section when there is only one', async () => {
    const ctx = createMockContext({ errors: inaturalistGetTaxon.errors });
    const input = inaturalistGetTaxon.input.parse({
      taxon_id: 48662,
      sections: ['nonexistent'],
    });

    const message = await rejectionMessage(input, ctx);

    expect(message).toContain('nonexistent');
  });
});

describe('kind: full on a normal-sized document', () => {
  it('returns the whole projected document with kind: full', async () => {
    fake.getTaxon.mockResolvedValue(projectedTaxonDocument());
    const ctx = createMockContext({ errors: inaturalistGetTaxon.errors });
    const input = inaturalistGetTaxon.input.parse({ taxon_id: 48662 });

    const result = await inaturalistGetTaxon.handler(input, ctx);

    expect(result.kind).toBe('full');
    expect(result).toMatchObject({ id: 48662, name: 'Danaus plexippus' });
    expect(result.notice).toBeUndefined();
    expect(getEnrichment(ctx).sections_applied).toEqual([]);
  });

  it('treats an empty sections array as a full-profile request with no notice on an inactive taxon', async () => {
    fake.getTaxon.mockResolvedValue(
      projectedTaxonDocument({
        id: 5112,
        name: 'Accipiter cooperii',
        is_active: false,
        current_synonymous_taxon_ids: [1579017],
      }),
    );
    const result = await runToolContract(inaturalistGetTaxon, { taxon_id: 5112, sections: [] });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      kind: 'full',
      id: 5112,
      is_active: false,
      current_synonymous_taxon_ids: [1579017],
    });
    expect(result.structuredContent).not.toHaveProperty('notice');
  });
});

describe('the outline arm on a fabricated oversized document', () => {
  it('overflows to kind: outline with the six named sections and a re-call notice', async () => {
    fake.getTaxon.mockResolvedValue(
      projectedTaxonDocument({
        conservation: { statuses: oversizedConservationStatuses(300), global_status: null },
      }),
    );
    const ctx = createMockContext({ errors: inaturalistGetTaxon.errors });
    const input = inaturalistGetTaxon.input.parse({ taxon_id: 48662 });

    const result = await inaturalistGetTaxon.handler(input, ctx);

    expect(result.kind).toBe('outline');
    expect(result.id).toBeUndefined();
    expect(result.sections?.map((s) => s.name).sort()).toEqual(
      ['children', 'conservation', 'encyclopedia', 'photos', 'summary', 'taxonomy'].sort(),
    );
    // Sections are sorted largest-first, and the fabricated conservation
    // array dwarfs every other section.
    expect(result.sections?.[0]?.name).toBe('conservation');
    expect(typeof result.notice).toBe('string');
    expect(result.notice).toBeTruthy();
  });

  it('sets sections_applied to empty on the outline arm — nothing was named yet', async () => {
    fake.getTaxon.mockResolvedValue(
      projectedTaxonDocument({
        conservation: { statuses: oversizedConservationStatuses(300), global_status: null },
      }),
    );
    const ctx = createMockContext({ errors: inaturalistGetTaxon.errors });
    const input = inaturalistGetTaxon.input.parse({ taxon_id: 48662 });

    await inaturalistGetTaxon.handler(input, ctx);

    expect(getEnrichment(ctx).sections_applied).toEqual([]);
  });
});

describe('the sections re-call path', () => {
  it('returns only the requested section plus the always-kept identity keys', async () => {
    const doc = projectedTaxonDocument();
    fake.getTaxon.mockResolvedValue(doc);
    const ctx = createMockContext({ errors: inaturalistGetTaxon.errors });
    const input = inaturalistGetTaxon.input.parse({ taxon_id: 48662, sections: ['photos'] });

    const result = await inaturalistGetTaxon.handler(input, ctx);

    expect(result).toEqual({
      kind: 'full',
      id: doc.id,
      name: doc.name,
      rank: doc.rank,
      photos: doc.photos,
    });
  });

  it('sets sections_applied to exactly what was requested', async () => {
    fake.getTaxon.mockResolvedValue(projectedTaxonDocument());
    const ctx = createMockContext({ errors: inaturalistGetTaxon.errors });
    const input = inaturalistGetTaxon.input.parse({
      taxon_id: 48662,
      sections: ['photos', 'children'],
    });

    await inaturalistGetTaxon.handler(input, ctx);

    expect(getEnrichment(ctx).sections_applied).toEqual(['photos', 'children']);
  });

  it('expands the virtual "summary" section to the twelve root scalars', async () => {
    const doc = projectedTaxonDocument();
    fake.getTaxon.mockResolvedValue(doc);
    const ctx = createMockContext({ errors: inaturalistGetTaxon.errors });
    const input = inaturalistGetTaxon.input.parse({ taxon_id: 48662, sections: ['summary'] });

    const result = await inaturalistGetTaxon.handler(input, ctx);

    expect(result).toEqual({
      kind: 'full',
      id: doc.id,
      name: doc.name,
      rank: doc.rank,
      rank_level: doc.rank_level,
      common_name: doc.common_name,
      iconic_taxon_name: doc.iconic_taxon_name,
      is_active: doc.is_active,
      current_synonymous_taxon_ids: doc.current_synonymous_taxon_ids,
      extinct: doc.extinct,
      observations_count: doc.observations_count,
      listed_taxa_count: doc.listed_taxa_count,
      vision: doc.vision,
    });
    expect(result).not.toHaveProperty('taxonomy');
    expect(result).not.toHaveProperty('photos');
  });

  /** 21373 (Bufo bufo) is inactive since its split into 134693 and 326296. */
  it.each([
    [undefined, true],
    [['summary'], true],
    [['children'], false],
  ] as const)(
    'with sections %j, carries an inactive taxon’s successors on both surfaces: %s',
    async (sections, carried) => {
      fake.getTaxon.mockResolvedValue(
        projectedTaxonDocument({
          id: 21373,
          name: 'Bufo bufo',
          is_active: false,
          current_synonymous_taxon_ids: [134693, 326296],
        }),
      );
      const result = await runToolContract(inaturalistGetTaxon, {
        taxon_id: 21373,
        ...(sections ? { sections: [...sections] } : {}),
      });
      expect(result.isError).toBeFalsy();
      const text = (result.content ?? [])
        .map((block) => ('text' in block ? block.text : ''))
        .join('\n');
      if (carried) {
        expect(result.structuredContent).toMatchObject({
          is_active: false,
          current_synonymous_taxon_ids: [134693, 326296],
        });
        expect(result.structuredContent).not.toHaveProperty('notice');
        expect(text).toContain(
          'is_active false · current_synonymous_taxon_ids 134693, 326296 (pass one as taxon_id for the current taxon)',
        );
      } else {
        expect(result.structuredContent).not.toHaveProperty('is_active');
        expect(result.structuredContent).not.toHaveProperty('current_synonymous_taxon_ids');
        expect(result.structuredContent).toMatchObject({
          notice:
            'taxon_id 21373 is inactive. current_synonymous_taxon_ids 134693, 326296 (pass one as taxon_id for the current taxon).',
        });
        expect(text).toContain(
          '> taxon_id 21373 is inactive. current_synonymous_taxon_ids 134693, 326296 (pass one as taxon_id for the current taxon).',
        );
      }
    },
  );

  it('re-fetches the document rather than reusing a prior outline call', async () => {
    fake.getTaxon.mockResolvedValue(projectedTaxonDocument());
    const ctx = createMockContext({ errors: inaturalistGetTaxon.errors });

    await inaturalistGetTaxon.handler(inaturalistGetTaxon.input.parse({ taxon_id: 48662 }), ctx);
    await inaturalistGetTaxon.handler(
      inaturalistGetTaxon.input.parse({ taxon_id: 48662, sections: ['photos'] }),
      ctx,
    );

    expect(fake.getTaxon).toHaveBeenCalledTimes(2);
  });
});

describe('inactive taxon disclosure when summary is omitted', () => {
  it.each([
    [
      'single successor (Accipiter cooperii 5112)',
      5112,
      'Accipiter cooperii',
      'species',
      ['taxonomy'],
      [1579017],
      'taxon_id 5112 is inactive. current_synonymous_taxon_ids 1579017 (pass one as taxon_id for the current taxon).',
    ],
    [
      'split successors (Bufo bufo 21373)',
      21373,
      'Bufo bufo',
      'species',
      ['children'],
      [134693, 326296],
      'taxon_id 21373 is inactive. current_synonymous_taxon_ids 134693, 326296 (pass one as taxon_id for the current taxon).',
    ],
    [
      'empty successor list (Datura innoxia 1522336)',
      1522336,
      'Datura innoxia',
      'complex',
      ['taxonomy'],
      [],
      'taxon_id 1522336 is inactive. current_synonymous_taxon_ids none recorded.',
    ],
    [
      'null successor list',
      5112,
      'Accipiter cooperii',
      'species',
      ['taxonomy'],
      null,
      'taxon_id 5112 is inactive. current_synonymous_taxon_ids unavailable.',
    ],
  ] as const)(
    'discloses %s in output.notice on both surfaces with 1 upstream request and no summary keys',
    async (_label, id, name, rank, sections, successors, expectedNotice) => {
      const http = createFetchMock([
        {
          match: `https://api.inaturalist.org/v1/taxa/${id}`,
          respond: () =>
            Response.json({
              total_results: 1,
              results: [
                rawTaxonDocument({
                  id,
                  name,
                  rank,
                  is_active: false,
                  current_synonymous_taxon_ids: successors === null ? null : [...successors],
                }),
              ],
            }),
        },
      ]);
      vi.mocked(getINaturalistService).mockReturnValue(
        new INaturalistService({
          userAgent: 'test',
          minRequestIntervalMs: 0,
          maxConcurrentRequests: 4,
          dailyRequestBudget: 10,
        }),
      );
      http.install();
      try {
        const result = await runToolContract(inaturalistGetTaxon, {
          taxon_id: id,
          sections: [...sections],
        });
        expect(result.isError).toBeFalsy();
        expect(http.calls).toHaveLength(1);
        expect(result.structuredContent).not.toHaveProperty('is_active');
        expect(result.structuredContent).not.toHaveProperty('current_synonymous_taxon_ids');
        expect(result.structuredContent).toMatchObject({
          kind: 'full',
          id,
          name,
          rank,
          notice: expectedNotice,
        });
        const text = (result.content ?? [])
          .map((block) => ('text' in block ? block.text : ''))
          .join('\n');
        expect(text).toContain(`> ${expectedNotice}`);
        expect(text.match(new RegExp(`taxon_id ${id} is inactive`, 'g'))).toHaveLength(1);
      } finally {
        http.restore();
      }
    },
  );

  it('omits notice when the taxon is active or when summary is included in sections', async () => {
    const http = createFetchMock([
      {
        match: 'https://api.inaturalist.org/v1/taxa/48662',
        respond: () =>
          Response.json({
            total_results: 1,
            results: [
              rawTaxonDocument({ id: 48662, is_active: true, current_synonymous_taxon_ids: null }),
            ],
          }),
      },
      {
        match: 'https://api.inaturalist.org/v1/taxa/5112',
        respond: () =>
          Response.json({
            total_results: 1,
            results: [
              rawTaxonDocument({
                id: 5112,
                name: 'Accipiter cooperii',
                is_active: false,
                current_synonymous_taxon_ids: [1579017],
              }),
            ],
          }),
      },
    ]);
    vi.mocked(getINaturalistService).mockReturnValue(
      new INaturalistService({
        userAgent: 'test',
        minRequestIntervalMs: 0,
        maxConcurrentRequests: 4,
        dailyRequestBudget: 10,
      }),
    );
    http.install();
    try {
      const activeRes = await runToolContract(inaturalistGetTaxon, {
        taxon_id: 48662,
        sections: ['taxonomy'],
      });
      expect(activeRes.isError).toBeFalsy();
      expect(activeRes.structuredContent).not.toHaveProperty('notice');
      expect(JSON.stringify(activeRes.content)).not.toContain('is inactive');

      const withSummaryRes = await runToolContract(inaturalistGetTaxon, {
        taxon_id: 5112,
        sections: ['summary', 'taxonomy'],
      });
      expect(withSummaryRes.isError).toBeFalsy();
      expect(withSummaryRes.structuredContent).not.toHaveProperty('notice');
      expect(withSummaryRes.structuredContent).toMatchObject({
        is_active: false,
        current_synonymous_taxon_ids: [1579017],
      });
      expect(http.calls).toHaveLength(2);
    } finally {
      http.restore();
    }
  });

  it('composes the inactive notice once on an overflow outline and reuses the 6 h cache on section re-call', async () => {
    const oversizedStatuses = Array.from({ length: 300 }, (_, i) => ({
      status: `Status text ${i} — a longer authority-specific description of concern level`,
      authority: `Authority Body Number ${i}`,
      iucn: 30,
      url: `https://example.test/conservation/status/${i}`,
      place: { id: i + 1, name: `Place Region ${i}`, display_name: `Place Region ${i}` },
    }));
    const http = createFetchMock([
      {
        match: 'https://api.inaturalist.org/v1/taxa/5112',
        respond: () =>
          Response.json({
            total_results: 1,
            results: [
              rawTaxonDocument({
                id: 5112,
                name: 'Accipiter cooperii',
                is_active: false,
                current_synonymous_taxon_ids: [1579017],
                conservation_statuses: oversizedStatuses,
              }),
            ],
          }),
      },
      {
        match: 'https://api.inaturalist.org/v1/taxa/48662',
        respond: () =>
          Response.json({
            total_results: 1,
            results: [
              rawTaxonDocument({
                id: 48662,
                is_active: true,
                current_synonymous_taxon_ids: null,
                conservation_statuses: oversizedStatuses,
              }),
            ],
          }),
      },
    ]);
    vi.mocked(getINaturalistService).mockReturnValue(
      new INaturalistService({
        userAgent: 'test',
        minRequestIntervalMs: 0,
        maxConcurrentRequests: 4,
        dailyRequestBudget: 10,
      }),
    );
    http.install();
    try {
      const outlineRes = await runToolContract(inaturalistGetTaxon, { taxon_id: 5112 });
      expect(outlineRes.isError).toBeFalsy();
      const expectedPrefix =
        'taxon_id 5112 is inactive. current_synonymous_taxon_ids 1579017 (pass one as taxon_id for the current taxon).';
      expect(outlineRes.structuredContent).toMatchObject({
        kind: 'outline',
        notice: expect.stringContaining(`${expectedPrefix} Record too large to inline.`),
      });
      const outlineText = (outlineRes.content ?? [])
        .map((block) => ('text' in block ? block.text : ''))
        .join('\n');
      expect(outlineText.match(/taxon_id 5112 is inactive/g)).toHaveLength(1);
      expect(outlineText).toContain('Record too large to inline.');
      expect(http.calls).toHaveLength(1);

      // On a shared tenant state, outline -> sections:["taxonomy"] re-call shares 1 upstream fetch.
      const sharedCtx = createMockContext({ errors: inaturalistGetTaxon.errors });
      const firstOutline = await inaturalistGetTaxon.handler(
        inaturalistGetTaxon.input.parse({ taxon_id: 5112 }),
        sharedCtx,
      );
      expect(firstOutline.kind).toBe('outline');
      expect(http.calls).toHaveLength(2);
      const recall = await inaturalistGetTaxon.handler(
        inaturalistGetTaxon.input.parse({ taxon_id: 5112, sections: ['taxonomy'] }),
        sharedCtx,
      );
      expect(recall).toMatchObject({
        kind: 'full',
        id: 5112,
        notice: expectedPrefix,
      });
      const recallText = (inaturalistGetTaxon.format?.(recall) ?? [])
        .map((block) => ('text' in block ? block.text : ''))
        .join('\n');
      expect(recallText).toContain(`> ${expectedPrefix}`);
      const listings = await inaturalistGetTaxon.handler(
        inaturalistGetTaxon.input.parse({ taxon_id: 5112, sections: ['conservation'] }),
        sharedCtx,
      );
      expect(listings.conservation?.statuses.at(-1)?.place_id).toBe(300);
      expect(http.calls).toHaveLength(2);

      // Active oversized taxon keeps the plain outline notice without an inactive prefix.
      const activeOutline = await runToolContract(inaturalistGetTaxon, { taxon_id: 48662 });
      expect(activeOutline.isError).toBeFalsy();
      expect(activeOutline.structuredContent).toMatchObject({
        kind: 'outline',
        notice: expect.stringMatching(/^Record too large to inline\./),
      });
      expect(JSON.stringify(activeOutline.content)).not.toContain('is inactive');
    } finally {
      http.restore();
    }
  });
});

describe('conservation listing IDs on primary and cached reads', () => {
  it.each([
    [{ name: 'Ohio' }, 'Ohio', null],
    [{ id: 29 }, null, 29],
    [{ id: '29', display_name: 'Michigan' }, 'Michigan', null],
    [{ id: 29.5, name: 'Michigan' }, 'Michigan', null],
  ] as const)('keeps the listing for %j', async (place, name, id) => {
    const http = createFetchMock([
      {
        match: 'https://api.inaturalist.org/v1/taxa/48662',
        respond: () =>
          Response.json({
            results: [
              {
                ...rawTaxonDocument(),
                conservation_statuses: [{ place }],
                conservation_status: { place },
              },
            ],
          }),
      },
    ]);
    vi.mocked(getINaturalistService).mockReturnValue(
      new INaturalistService({
        userAgent: 'test',
        minRequestIntervalMs: 0,
        maxConcurrentRequests: 4,
        dailyRequestBudget: 10,
      }),
    );
    http.install();
    try {
      const expected = { place: name, place_id: id };
      const conservation = { statuses: [expected], global_status: expected };
      const input = { taxon_id: 48662 };
      const result = await runToolContract(inaturalistGetTaxon, input);
      expect(result.structuredContent).toMatchObject({ conservation });
      const label = name === null ? 'place name not published (place_id 29)' : `place ${name}`;
      expect(JSON.stringify(result.content).split(label)).toHaveLength(3);
      const ctx = createMockContext({ errors: inaturalistGetTaxon.errors });
      const resource = () => inaturalistTaxonResource.handler({ taxon_id: '48662' }, ctx);
      const doc = await resource();
      expect(inaturalistTaxonResource.output?.parse(doc)).toMatchObject({ conservation });
      const cached = await inaturalistGetTaxon.handler(inaturalistGetTaxon.input.parse(input), ctx);
      expect(cached).toMatchObject({ conservation });
      expect(JSON.stringify(inaturalistGetTaxon.format?.(cached)).split(label)).toHaveLength(3);
      expect(await resource()).toMatchObject({ conservation });
      expect(http.calls).toHaveLength(2);
    } finally {
      http.restore();
    }
  });
});

describe('format()', () => {
  it('returns a reusable Wikipedia autolink with the same destination as the rendered link', async () => {
    const url = 'https://en.wikipedia.org/wiki/Bombus_affinis';
    fake.getTaxon.mockResolvedValue(
      projectTaxonDocument({
        id: 121519,
        wikipedia_url: 'https://en.wikipedia.org/wiki/Bombus affinis',
      }),
    );
    const result = await runToolContract(inaturalistGetTaxon, {
      taxon_id: 121519,
      sections: ['encyclopedia'],
    });
    expect(result.structuredContent).toMatchObject({ encyclopedia: { wikipedia_url: url } });
    const text = result.content.map((block) => ('text' in block ? block.text : '')).join('\n');
    for (const markdown of [text, `<${url}>`]) {
      expect(
        markdownNodes(markdown)
          .filter((node) => node.type === 'link')
          .map((node) => node.destination),
      ).toEqual([url]);
    }
  });

  it('relays literal encyclopedia text and its URL on both surfaces', async () => {
    const summary = '  <b>literal</b> &amp; *text*\r\n\nend\n';
    const url = 'https://example.test/a_(b)?q=&amp;';
    fake.getTaxon.mockResolvedValue(
      projectedTaxonDocument({
        encyclopedia: { wikipedia_summary: summary, wikipedia_url: url },
      }),
    );
    const result = await runToolContract(inaturalistGetTaxon, {
      taxon_id: 48662,
      sections: ['encyclopedia'],
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      encyclopedia: { wikipedia_summary: summary, wikipedia_url: url },
    });
    const text = (result.content ?? [])
      .map((block) => ('text' in block ? block.text : ''))
      .join('\n');
    expect(markdownText(text)).toContain(summary);
    expect(
      markdownNodes(text)
        .filter((node) => node.type === 'link')
        .map((node) => node.destination),
    ).toContain(url);
    expect(markdownNodes(text).filter((node) => node.type === 'html_inline')).toEqual([]);
  });

  it('carries each listing’s iucn_code on both surfaces, and an absent headline status as none published', async () => {
    fake.getTaxon.mockResolvedValue(
      projectedTaxonDocument({
        id: 7109,
        conservation: {
          statuses: [
            {
              status: 'S3N,S4B',
              authority: 'NatureServe',
              iucn: 30,
              iucn_code: 'VU',
              place: 'Washington, US',
              place_id: 46,
              url: null,
            },
            {
              status: 'LC',
              authority: 'IUCN Red List',
              iucn: 10,
              iucn_code: 'LC',
              place: null,
              place_id: null,
              url: null,
            },
          ],
          global_status: null,
        },
      }),
    );
    const result = await runToolContract(inaturalistGetTaxon, {
      taxon_id: 7109,
      sections: ['conservation'],
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      conservation: {
        statuses: [
          { iucn: 30, iucn_code: 'VU', place_id: 46 },
          { iucn: 10, iucn_code: 'LC' },
        ],
        global_status: null,
      },
    });
    const text = (result.content ?? [])
      .map((block) => ('text' in block ? block.text : ''))
      .join('\n');
    expect(text).toContain(
      'status S3N,S4B · authority NatureServe · iucn 30 (VU) · place Washington, US',
    );
    expect(text).toContain('iucn 10 (LC) · place global');
    expect(text).toContain('place Washington, US (place_id 46)');
    expect(text).toContain('**Global status:** none published');
  });

  it('renders the kind line and the full taxon-document block on the full arm', () => {
    const doc = projectedTaxonDocument();
    const result = { ...doc, kind: 'full' as const };
    const blocks = inaturalistGetTaxon.format?.(result) ?? [];
    const text = blocks.map((b) => ('text' in b ? b.text : '')).join('\n');

    expect(text).toContain('**kind:** full');
    expect(text).toContain('## Monarch (Danaus plexippus)');
  });

  it('renders the kind line and the outline block on the outline arm, never the full document', () => {
    const result = {
      kind: 'outline' as const,
      sections: [
        { name: 'conservation', bytes: 40_000 },
        { name: 'summary', bytes: 300 },
      ],
      notice:
        'Re-call this tool with sections:["summary"] (300 bytes, against a 24000-byte budget).',
    };
    const blocks = inaturalistGetTaxon.format?.(result) ?? [];
    const text = blocks.map((b) => ('text' in b ? b.text : '')).join('\n');

    expect(text).toContain('**kind:** outline');
    expect(text).toContain('2 sections available');
    expect(text).toContain('`conservation` — 40000 bytes');
    expect(text).not.toContain('## ');
  });

  it('renders only the identity keys in content[] for a selection that leaves out summary', async () => {
    fake.getTaxon.mockResolvedValue(
      projectedTaxonDocument({
        id: 47126,
        name: 'Plantae',
        rank: 'kingdom',
        common_name: 'Plants',
      }),
    );

    const result = await runToolContract(inaturalistGetTaxon, {
      taxon_id: 47126,
      sections: ['children'],
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).not.toHaveProperty('common_name');
    const lines = (result.content ?? [])
      .map((block) => ('text' in block ? block.text : ''))
      .join('\n')
      .split('\n');
    expect(lines.filter((line) => line.startsWith('## '))).toEqual(['## Plantae']);
    expect(lines.filter((line) => line.startsWith('id '))).toEqual([
      'id 47126 · name Plantae · rank kingdom',
    ]);
  });
});

/**
 * Builds a raw `/v1/taxa/53207` (*Senecio*) payload matching the live capture's
 * 1,341 children in descending `observations_count` order (~140 KB projected
 * children section, ~8.4 KB full profile with `children_limit: 20`).
 */
function rawSenecioDocument(childCount = 1341) {
  const children = Array.from({ length: childCount }, (_, i) => {
    if (i === 0) {
      return {
        id: 53211,
        name: 'Senecio vulgaris',
        rank: 'species',
        preferred_common_name: 'common groundsel',
        observations_count: 83_295,
      };
    }
    if (i === 1) {
      return {
        id: 55607,
        name: 'Senecio inaequidens',
        rank: 'species',
        preferred_common_name: 'narrow-leaved ragwort',
        observations_count: 32_958,
      };
    }
    if (i === childCount - 1) {
      return {
        id: 1_708_790,
        name: 'Senecio olympicus',
        rank: 'species',
        preferred_common_name: null,
        observations_count: 0,
      };
    }
    return {
      id: 200_000 + i,
      name: `Senecio species-${i}`,
      rank: 'species',
      preferred_common_name: i < 200 ? `Ragwort ${i}` : null,
      observations_count: Math.max(0, 16_000 - i * 12),
    };
  });
  return rawTaxonDocument({
    id: 53207,
    name: 'Senecio',
    rank: 'genus',
    rank_level: 20,
    preferred_common_name: 'Ragworts and Groundsels',
    iconic_taxon_name: 'Plantae',
    observations_count: 250_000,
    children,
  });
}

describe('children paging', () => {
  it('validates children_limit (uncapped >= 1) and children_offset (optional >= 0, no Zod default)', () => {
    const { children_limit, children_offset } = inaturalistGetTaxon.input.shape;
    expect(children_limit.safeParse(0).success).toBe(false);
    expect(children_limit.safeParse(-5).success).toBe(false);
    expect(children_limit.safeParse(1.5).success).toBe(false);
    expect(children_limit.safeParse(1).success).toBe(true);
    expect(children_limit.safeParse(5000).success).toBe(true);

    expect(children_offset.safeParse(-1).success).toBe(false);
    expect(children_offset.safeParse(1.5).success).toBe(false);
    expect(children_offset.safeParse(0).success).toBe(true);
    expect(children_offset.safeParse(undefined)).toMatchObject({
      success: true,
      data: undefined,
    });

    const parsed = inaturalistGetTaxon.input.parse({ taxon_id: 53207 });
    expect(parsed.children_offset).toBeUndefined();

    expect(inaturalistGetTaxon.output.shape.children_total).toBeDefined();
    expect(inaturalistGetTaxon.output.shape.next_children_offset).toBeDefined();
    expect('children_total' in (inaturalistTaxonResource.output?.shape ?? {})).toBe(false);
    expect('next_children_offset' in (inaturalistTaxonResource.output?.shape ?? {})).toBe(false);
  });

  it('rejects children_limit or explicit children_offset: 0 pre-I/O when sections omits children', async () => {
    for (const extra of [
      { children_limit: 10 },
      { children_offset: 0 },
      { children_limit: 10, children_offset: 0 },
    ]) {
      const result = await runToolContract(inaturalistGetTaxon, {
        taxon_id: 53207,
        sections: ['taxonomy'],
        ...extra,
      });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.ValidationError,
          data: { reason: 'children_paging_not_applicable' },
        },
      });
    }
    expect(fake.getTaxon).not.toHaveBeenCalled();
  });

  it('still fails as unknown_section before children_paging_not_applicable on a mistyped section', async () => {
    const result = await runToolContract(inaturalistGetTaxon, {
      taxon_id: 53207,
      sections: ['childern'],
      children_limit: 10,
    });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.ValidationError,
        data: { reason: 'unknown_section' },
      },
    });
    expect(fake.getTaxon).not.toHaveBeenCalled();
  });

  it('omits children_total, next_children_offset, and truncated when sections omits children', async () => {
    fake.getTaxon.mockResolvedValue(projectedTaxonDocument());
    const result = await runToolContract(inaturalistGetTaxon, {
      taxon_id: 48662,
      sections: ['taxonomy'],
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).not.toHaveProperty('children_total');
    expect(result.structuredContent).not.toHaveProperty('next_children_offset');
    expect(result.structuredContent).not.toHaveProperty('truncated');
  });

  it('pages Senecio (53207, 1,341 children) across outline, full profile, slices, final page, and past-end with 1 upstream fetch', async () => {
    const http = createFetchMock([
      {
        match: 'https://api.inaturalist.org/v1/taxa/53207',
        respond: () => Response.json({ total_results: 1, results: [rawSenecioDocument()] }),
      },
    ]);
    vi.mocked(getINaturalistService).mockReturnValue(
      new INaturalistService({
        userAgent: 'test',
        minRequestIntervalMs: 0,
        maxConcurrentRequests: 4,
        dailyRequestBudget: 10,
      }),
    );
    http.install();
    try {
      const rootCtx = createMockContext({ errors: inaturalistGetTaxon.errors });
      const callCtx = () =>
        Object.assign(createMockContext({ errors: inaturalistGetTaxon.errors }), {
          state: rootCtx.state,
        });

      // 1. Unpaged full request overflows to outline with child count + children_limit/children_offset guidance.
      const outlineCtx = callCtx();
      const outline = await inaturalistGetTaxon.handler(
        inaturalistGetTaxon.input.parse({ taxon_id: 53207 }),
        outlineCtx,
      );
      expect(outline.kind).toBe('outline');
      expect(outline.sections?.[0]?.name).toBe('children');
      expect(outline.notice).toMatch(/^Record too large to inline\./);
      expect(outline.notice).toContain('1341');
      expect(outline.notice).toContain('children_limit');
      expect(outline.notice).toContain('children_offset');
      expect(outline).not.toHaveProperty('children_total');
      expect(outline).not.toHaveProperty('next_children_offset');
      expect(getEnrichment(outlineCtx).truncated).toBeUndefined();
      expect(http.calls).toHaveLength(1);

      // 2. children_limit: 20 slices before outlineOnOverflow and returns kind: full from cache.
      const page1Ctx = callCtx();
      const page1 = await inaturalistGetTaxon.handler(
        inaturalistGetTaxon.input.parse({ taxon_id: 53207, children_limit: 20 }),
        page1Ctx,
      );
      expect(page1.kind).toBe('full');
      expect(page1.children).toHaveLength(20);
      expect(page1.children?.[0]).toMatchObject({ id: 53211, name: 'Senecio vulgaris' });
      expect(page1.children?.[1]).toMatchObject({ id: 55607, name: 'Senecio inaequidens' });
      expect(page1).toMatchObject({ children_total: 1341, next_children_offset: 20 });
      expect(page1.notice).toBeUndefined();
      expect(getEnrichment(page1Ctx)).toMatchObject({ sections_applied: [], truncated: true });
      const page1Text = (inaturalistGetTaxon.format?.(page1) ?? [])
        .map((b) => ('text' in b ? b.text : ''))
        .join('\n');
      expect(page1Text).toContain('children_total 1341');
      expect(page1Text).toContain('next_children_offset 20');
      expect(http.calls).toHaveLength(1);

      // 3. Page 2 via sections: ["children"] + children_offset: 20, children_limit: 20.
      const page2Ctx = callCtx();
      const page2 = await inaturalistGetTaxon.handler(
        inaturalistGetTaxon.input.parse({
          taxon_id: 53207,
          sections: ['children'],
          children_limit: 20,
          children_offset: 20,
        }),
        page2Ctx,
      );
      expect(page2.kind).toBe('full');
      expect(page2.children).toHaveLength(20);
      expect(page2.children?.[0]?.id).toBe(200_020);
      expect(page2).toMatchObject({ children_total: 1341, next_children_offset: 40 });
      expect(page2.notice).toBeUndefined();
      expect(getEnrichment(page2Ctx)).toMatchObject({
        sections_applied: ['children'],
        truncated: true,
      });
      expect(http.calls).toHaveLength(1);

      // 4. Final partial page (offset 1340, limit 20 -> 1 remaining child, next_children_offset null).
      const finalCtx = callCtx();
      const finalPage = await inaturalistGetTaxon.handler(
        inaturalistGetTaxon.input.parse({
          taxon_id: 53207,
          sections: ['children'],
          children_limit: 20,
          children_offset: 1340,
        }),
        finalCtx,
      );
      expect(finalPage.children).toHaveLength(1);
      expect(finalPage.children?.[0]).toMatchObject({ id: 1_708_790, name: 'Senecio olympicus' });
      expect(finalPage).toMatchObject({ children_total: 1341, next_children_offset: null });
      expect(finalPage.notice).toBeUndefined();
      expect(getEnrichment(finalCtx).truncated).toBe(false);

      // 5. Past-end offset (1341) returns empty children, children_total 1341, next_children_offset null, and past-end notice.
      const pastEndCtx = callCtx();
      const pastEnd = await inaturalistGetTaxon.handler(
        inaturalistGetTaxon.input.parse({
          taxon_id: 53207,
          sections: ['children'],
          children_limit: 20,
          children_offset: 1341,
        }),
        pastEndCtx,
      );
      expect(pastEnd.children).toEqual([]);
      expect(pastEnd).toMatchObject({ children_total: 1341, next_children_offset: null });
      expect(pastEnd.notice).toContain('children_offset 1341');
      expect(pastEnd.notice).toContain('1341');
      expect(pastEnd.notice).toContain('0–1340');
      const pastEndText = (inaturalistGetTaxon.format?.(pastEnd) ?? [])
        .map((b) => ('text' in b ? b.text : ''))
        .join('\n');
      expect(pastEndText).toContain(`> ${pastEnd.notice}`);
      expect(pastEndText).toContain('children_total 1341 · shown 0 · next_children_offset null');
      expect(pastEndText).not.toContain('_No child taxa published._');

      // 6. Offset without children_limit returns all remaining children with next_children_offset null.
      const tailCtx = callCtx();
      const tail = await inaturalistGetTaxon.handler(
        inaturalistGetTaxon.input.parse({
          taxon_id: 53207,
          sections: ['children'],
          children_offset: 1335,
        }),
        tailCtx,
      );
      expect(tail.children).toHaveLength(6);
      expect(tail).toMatchObject({ children_total: 1341, next_children_offset: null });
      expect(tail.notice).toBeUndefined();

      // 7. Empty sections: [] accepts children_limit as a full-profile request.
      const emptySectionsCtx = callCtx();
      const emptySections = await inaturalistGetTaxon.handler(
        inaturalistGetTaxon.input.parse({
          taxon_id: 53207,
          sections: [],
          children_limit: 5,
        }),
        emptySectionsCtx,
      );
      expect(emptySections.kind).toBe('full');
      expect(emptySections.children).toHaveLength(5);
      expect(emptySections).toMatchObject({ children_total: 1341, next_children_offset: 5 });

      // 8. Resource remains untouched (full unsliced children, no paging fields) and reuses the same cache entry.
      const resourceDoc = await inaturalistTaxonResource.handler({ taxon_id: '53207' }, rootCtx);
      expect(resourceDoc.children).toHaveLength(1341);
      expect(resourceDoc).not.toHaveProperty('children_total');
      expect(resourceDoc).not.toHaveProperty('next_children_offset');
      expect(http.calls).toHaveLength(1);
    } finally {
      http.restore();
    }
  });

  it('handles a zero-child taxon (121519) cleanly at offset 0 vs past-end offset 1', async () => {
    const rawZeroChild = rawTaxonDocument({
      id: 121519,
      name: 'Bombus affinis',
      rank: 'species',
      preferred_common_name: 'Rusty-patched Bumble Bee',
    });
    delete rawZeroChild.children;
    const zeroChildDoc = projectTaxonDocument(rawZeroChild);
    fake.getTaxon.mockResolvedValue(zeroChildDoc);

    const atZero = await runToolContract(inaturalistGetTaxon, { taxon_id: 121519 });
    expect(atZero.isError).toBeFalsy();
    expect(atZero.structuredContent).toMatchObject({
      kind: 'full',
      children: [],
      children_total: 0,
      next_children_offset: null,
      truncated: false,
    });
    expect(atZero.structuredContent).not.toHaveProperty('notice');
    const zeroText = (atZero.content ?? []).map((b) => ('text' in b ? b.text : '')).join('\n');
    expect(zeroText).toContain('_No child taxa published._');

    const pastEnd = await runToolContract(inaturalistGetTaxon, {
      taxon_id: 121519,
      children_offset: 1,
    });
    expect(pastEnd.isError).toBeFalsy();
    expect(pastEnd.structuredContent).toMatchObject({
      kind: 'full',
      children: [],
      children_total: 0,
      next_children_offset: null,
      truncated: false,
      notice: expect.stringContaining('children_offset 1'),
    });
    const notice = (pastEnd.structuredContent as { notice?: string }).notice ?? '';
    expect(notice).toContain('children_total 0');
    expect(notice).not.toContain('-1');
  });

  it('omits children_limit guidance on an outline when the taxon has zero children', async () => {
    fake.getTaxon.mockResolvedValue(
      projectedTaxonDocument({
        children: [],
        conservation: { statuses: oversizedConservationStatuses(300), global_status: null },
      }),
    );
    const result = await runToolContract(inaturalistGetTaxon, { taxon_id: 48662 });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      kind: 'outline',
      notice: expect.stringMatching(/^Record too large to inline\./),
    });
    const notice = (result.structuredContent as { notice?: string }).notice ?? '';
    expect(notice).not.toContain('children_limit');
    expect(notice).not.toContain('children_offset');
  });

  it('keeps an accurate outline when children_limit is supplied and the profile still overflows', async () => {
    const senecioDoc = projectTaxonDocument(rawSenecioDocument())!;
    fake.getTaxon.mockResolvedValue(senecioDoc);

    // 500 children is still > 24 KB on its own.
    const stillTooBig = await runToolContract(inaturalistGetTaxon, {
      taxon_id: 53207,
      children_limit: 500,
    });
    expect(stillTooBig.isError).toBeFalsy();
    expect(stillTooBig.structuredContent).toMatchObject({
      kind: 'outline',
      notice: expect.stringMatching(/^Record too large to inline\./),
    });
    const tooBigNotice = (stillTooBig.structuredContent as { notice?: string }).notice ?? '';
    expect(tooBigNotice).toContain('1341');
    expect(tooBigNotice).toContain('500');
    expect(tooBigNotice).toContain('children_limit');
    expect(stillTooBig.structuredContent).not.toHaveProperty('children_total');

    // Other sections overflow even when children_limit shrinks children to 5.
    fake.getTaxon.mockResolvedValue({
      ...senecioDoc,
      conservation: { statuses: oversizedConservationStatuses(300), global_status: null },
    });
    const otherOverflow = await runToolContract(inaturalistGetTaxon, {
      taxon_id: 53207,
      children_limit: 5,
    });
    expect(otherOverflow.isError).toBeFalsy();
    expect(otherOverflow.structuredContent).toMatchObject({ kind: 'outline' });
    const otherNotice = (otherOverflow.structuredContent as { notice?: string }).notice ?? '';
    expect(otherNotice).toContain('1341');
    expect(otherNotice).toContain('other sections');
    expect(otherNotice).toContain('sections:["children"]');
  });

  it('composes inactiveTaxonNotice with past-end children_offset notice when summary is omitted', async () => {
    fake.getTaxon.mockResolvedValue(
      projectedTaxonDocument({
        id: 21373,
        name: 'Bufo bufo',
        is_active: false,
        current_synonymous_taxon_ids: [134693, 326296],
      }),
    );
    const result = await runToolContract(inaturalistGetTaxon, {
      taxon_id: 21373,
      sections: ['children'],
      children_offset: 5,
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      kind: 'full',
      id: 21373,
      children: [],
      children_total: 1,
      next_children_offset: null,
      truncated: false,
    });
    const notice = (result.structuredContent as { notice?: string }).notice ?? '';
    expect(notice).toContain(
      'taxon_id 21373 is inactive. current_synonymous_taxon_ids 134693, 326296 (pass one as taxon_id for the current taxon).',
    );
    expect(notice).toContain('children_offset 5 is past the end');
    expect(notice).toContain('valid offset 0');
    const text = (result.content ?? []).map((b) => ('text' in b ? b.text : '')).join('\n');
    expect(text).toContain(`> ${notice}`);
    expect(text).not.toContain('_No child taxa published._');
  });
});
