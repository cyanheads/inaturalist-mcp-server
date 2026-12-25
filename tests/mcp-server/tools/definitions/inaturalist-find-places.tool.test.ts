/**
 * @fileoverview Tests for inaturalist_find_places — the name-prefix arm, the
 * bounding-box arm, the invalid_geography contract across every combination
 * the design names, truncation disclosure, and format()'s split standard vs
 * community sections.
 * @module tests/mcp-server/tools/definitions/inaturalist-find-places.tool.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  createFetchMock,
  createMockContext,
  getEnrichment,
  type MockContextLogger,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { inaturalistFindPlaces } from '@/mcp-server/tools/definitions/inaturalist-find-places.tool.js';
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
import { projectedPlace, rawPlace } from '../../../helpers/fixtures.js';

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

describe('name-prefix arm', () => {
  it.each([20, 45])(
    'reports a full served slice against total %s without inventing pagination',
    async (total) => {
      fake.autocompletePlaces.mockResolvedValue({
        total,
        places: Array.from({ length: 20 }, (_, id) => projectedPlace({ id })),
      });
      const result = await runToolContract(inaturalistFindPlaces, { q: 'Seattle', per_page: 20 });
      expect(fake.autocompletePlaces).toHaveBeenCalledWith('Seattle', 20, expect.anything());
      expect(result.structuredContent).toMatchObject({ cap: 20, shown: 20, truncated: total > 20 });
      const text = JSON.stringify(result.content);
      expect(text).toContain('id 19');
      if (total > 20) {
        expect(text).toContain('no paging');
        expect(text).not.toContain('Raise per_page');
      }
    },
  );
  it('forwards the applied name size and reports its capacity on an empty result', async () => {
    fake.autocompletePlaces.mockResolvedValue({ total: 0, places: [] });
    const result = await runToolContract(inaturalistFindPlaces, { q: 'missing', per_page: 25 });
    expect(fake.autocompletePlaces).toHaveBeenCalledWith('missing', 20, expect.anything());
    expect(result.structuredContent).toMatchObject({
      cap: 20,
      shown: 0,
      truncated: false,
      notice: expect.stringContaining('per_page 25 was clamped to 20.'),
    });
    expect(JSON.stringify(result.content)).toContain('per_page 25 was clamped to 20.');
  });
  it('resolves a place name via autocompletePlaces', async () => {
    fake.autocompletePlaces.mockResolvedValue({ total: 1, places: [projectedPlace()] });
    const ctx = createMockContext({ errors: inaturalistFindPlaces.errors });
    const input = inaturalistFindPlaces.input.parse({ q: 'Seattle' });

    const result = await inaturalistFindPlaces.handler(input, ctx);

    expect(fake.autocompletePlaces).toHaveBeenCalledWith('Seattle', 10, ctx);
    expect(result).toEqual({ places: [projectedPlace()] });
    expect(getEnrichment(ctx).totalCount).toBe(1);
  });

  it('reports a notice on zero matches', async () => {
    fake.autocompletePlaces.mockResolvedValue({ total: 0, places: [] });
    const ctx = createMockContext({ errors: inaturalistFindPlaces.errors });
    const input = inaturalistFindPlaces.input.parse({ q: 'zzzznotaplace' });

    await inaturalistFindPlaces.handler(input, ctx);

    expect(getEnrichment(ctx).notice).toContain('No place matched that text');
  });

  it('carries the zero-result disclosure through the effective-output parse, on both surfaces', async () => {
    // getEnrichment reads an unvalidated accumulator, so only the result builder
    // — which parses output.extend(enrichment) — catches a required enrichment
    // field the handler never wrote.
    fake.autocompletePlaces.mockResolvedValue({ total: 0, places: [] });

    const result = await runToolContract(inaturalistFindPlaces, { q: 'zzzznotaplace' });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      places: [],
      totalCount: 0,
      truncated: false,
      shown: 0,
      cap: 10,
    });
    const text = (result.content ?? [])
      .map((block) => ('text' in block ? block.text : ''))
      .join('');
    expect(text).toContain('No place matched that text');
  });

  it('reports the fixed upstream page as the cap when it did not truncate', async () => {
    fake.autocompletePlaces.mockResolvedValue({
      total: 2,
      places: [projectedPlace({ id: 1 }), projectedPlace({ id: 2 })],
    });
    const ctx = createMockContext({ errors: inaturalistFindPlaces.errors });
    const input = inaturalistFindPlaces.input.parse({ q: 'Seattle' });

    await inaturalistFindPlaces.handler(input, ctx);

    expect(getEnrichment(ctx)).toMatchObject({ truncated: false, shown: 2, cap: 10 });
  });

  it('discloses truncation when the fixed page of 10 is smaller than the total matched', async () => {
    fake.autocompletePlaces.mockResolvedValue({
      total: 45,
      places: Array.from({ length: 10 }, (_, i) => projectedPlace({ id: i })),
    });
    const ctx = createMockContext({ errors: inaturalistFindPlaces.errors });
    const input = inaturalistFindPlaces.input.parse({ q: 'Seattle' });

    await inaturalistFindPlaces.handler(input, ctx);

    expect(getEnrichment(ctx).truncated).toBe(true);
    expect(getEnrichment(ctx).notice).toContain('Raise per_page (max 20)');
  });
});

describe('bounding-box arm', () => {
  const bbox = { nelat: 47.7, nelng: -122.2, swlat: 47.5, swlng: -122.4 };
  it.each([0, 20])(
    'uses the applied ceiling with %s places, composing the notice on both surfaces',
    async (count) => {
      fake.nearbyPlaces.mockResolvedValue({
        total: count,
        standard: Array.from({ length: count }, (_, id) => projectedPlace({ id })),
        community: [],
      });
      const result = await runToolContract(inaturalistFindPlaces, { ...bbox, per_page: 31 });
      expect(fake.nearbyPlaces).toHaveBeenCalledWith(bbox, 20, expect.anything());
      expect(result.structuredContent).toMatchObject({
        cap: 40,
        shown: count,
        notice: expect.stringContaining('per_page 31 was clamped to 20'),
      });
      const text = (result.content ?? [])
        .map((block) => ('text' in block ? block.text : ''))
        .join('\n');
      expect(text).toContain('per_page 31 was clamped to 20');
      expect(text).toContain(count === 0 ? 'No place covers that box' : 'narrower box');
    },
  );

  it('resolves places covering a map area via nearbyPlaces', async () => {
    fake.nearbyPlaces.mockResolvedValue({
      total: 2,
      standard: [projectedPlace()],
      community: [projectedPlace({ id: 2 })],
    });
    const ctx = createMockContext({ errors: inaturalistFindPlaces.errors });
    const input = inaturalistFindPlaces.input.parse(bbox);

    const result = await inaturalistFindPlaces.handler(input, ctx);

    expect(fake.nearbyPlaces).toHaveBeenCalledWith(bbox, 10, ctx);
    expect(result).toEqual({
      standard: [projectedPlace()],
      community: [projectedPlace({ id: 2 })],
    });
  });

  it('reports a notice when nothing covers the box', async () => {
    fake.nearbyPlaces.mockResolvedValue({ total: 0, standard: [], community: [] });
    const ctx = createMockContext({ errors: inaturalistFindPlaces.errors });
    const input = inaturalistFindPlaces.input.parse(bbox);

    await inaturalistFindPlaces.handler(input, ctx);

    expect(getEnrichment(ctx).notice).toContain('No place covers that box');
  });

  it('carries the zero-result disclosure through the effective-output parse, on both surfaces', async () => {
    fake.nearbyPlaces.mockResolvedValue({ total: 0, standard: [], community: [] });

    const result = await runToolContract(inaturalistFindPlaces, { ...bbox, per_page: 10 });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      standard: [],
      community: [],
      totalCount: 0,
      truncated: false,
      shown: 0,
      cap: 20,
    });
    const text = (result.content ?? [])
      .map((block) => ('text' in block ? block.text : ''))
      .join('');
    expect(text).toContain('No place covers that box');
  });

  function places(count: number, idOffset = 0) {
    return Array.from({ length: count }, (_, i) => projectedPlace({ id: idOffset + i }));
  }

  it('discloses truncation once one list fills per_page, against a cap of per_page × 2', async () => {
    fake.nearbyPlaces.mockResolvedValue({ total: 10, standard: places(10), community: [] });
    const ctx = createMockContext({ errors: inaturalistFindPlaces.errors });
    const input = inaturalistFindPlaces.input.parse({ ...bbox, per_page: 10 });

    await inaturalistFindPlaces.handler(input, ctx);

    expect(getEnrichment(ctx)).toMatchObject({ truncated: true, shown: 10, cap: 20 });
    expect(getEnrichment(ctx).notice).toContain('Raise per_page');
  });

  it('flags truncation when both lists independently hit per_page, with shown equal to cap', async () => {
    fake.nearbyPlaces.mockResolvedValue({
      total: 10,
      standard: places(5),
      community: places(5, 100),
    });

    const result = await runToolContract(inaturalistFindPlaces, { ...bbox, per_page: 5 });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      totalCount: 10,
      truncated: true,
      shown: 10,
      cap: 10,
    });
    const text = (result.content ?? [])
      .map((block) => ('text' in block ? block.text : ''))
      .join('');
    expect(text).toContain('standard and community lists each reached per_page 5');
  });

  it('flags truncation on the one list that reached per_page, never exceeding cap', async () => {
    fake.nearbyPlaces.mockResolvedValue({
      total: 9,
      standard: places(4),
      community: places(5, 100),
    });
    const ctx = createMockContext({ errors: inaturalistFindPlaces.errors });
    const input = inaturalistFindPlaces.input.parse({ ...bbox, per_page: 5 });

    await inaturalistFindPlaces.handler(input, ctx);

    const enrichment = getEnrichment(ctx);
    expect(enrichment).toMatchObject({ truncated: true, shown: 9, cap: 10, totalCount: 9 });
    expect(enrichment.notice).toContain('community list reached per_page 5');
  });

  it('does not flag truncation when both lists sit below per_page, however large shown is', async () => {
    fake.nearbyPlaces.mockResolvedValue({
      total: 7,
      standard: places(4),
      community: places(3, 100),
    });

    const result = await runToolContract(inaturalistFindPlaces, { ...bbox, per_page: 5 });

    expect(result.structuredContent).toMatchObject({ truncated: false, shown: 7, cap: 10 });
    expect((result.structuredContent as { notice?: string }).notice).toBeUndefined();
  });

  it('points at shrinking the box rather than raising per_page once per_page is at its maximum', async () => {
    fake.nearbyPlaces.mockResolvedValue({ total: 20, standard: places(20), community: [] });
    const ctx = createMockContext({ errors: inaturalistFindPlaces.errors });
    const input = inaturalistFindPlaces.input.parse({ ...bbox, per_page: 30 });

    await inaturalistFindPlaces.handler(input, ctx);

    expect(getEnrichment(ctx)).toMatchObject({ truncated: true, shown: 20, cap: 40 });
    expect(getEnrichment(ctx).notice).not.toContain('Raise per_page');
    expect(getEnrichment(ctx).notice).toContain('narrower box');
  });

  it('treats a blank q from a form client as unset and serves the bounding-box arm', async () => {
    fake.nearbyPlaces.mockResolvedValue({ total: 1, standard: places(1), community: [] });
    const ctx = createMockContext({ errors: inaturalistFindPlaces.errors });
    const input = inaturalistFindPlaces.input.parse({ q: '', ...bbox });

    await inaturalistFindPlaces.handler(input, ctx);

    expect(input.q).toBeUndefined();
    expect(fake.nearbyPlaces).toHaveBeenCalledWith(bbox, 10, ctx);
    expect(fake.autocompletePlaces).not.toHaveBeenCalled();
  });

  it('accepts an antimeridian-crossing box, where nelng is west of swlng', async () => {
    fake.nearbyPlaces.mockResolvedValue({ total: 1, standard: places(1), community: [] });
    const ctx = createMockContext({ errors: inaturalistFindPlaces.errors });
    const box = { nelat: 66, nelng: -170, swlat: 52, swlng: 170 };
    const input = inaturalistFindPlaces.input.parse(box);

    await inaturalistFindPlaces.handler(input, ctx);

    expect(fake.nearbyPlaces).toHaveBeenCalledWith(box, 10, ctx);
  });

  it('rejects a box whose nelat is south of swlat with no request and no retry', {
    timeout: 30_000,
  }, async () => {
    const { http, service } = failingUpstream();
    vi.mocked(getINaturalistService).mockReturnValue(service);
    http.install();
    try {
      const result = await runToolContract(inaturalistFindPlaces, {
        nelat: 37,
        nelng: -120,
        swlat: 38,
        swlng: -121,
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
});

describe('rate_budget_exhausted', () => {
  it('declares the service-thrown daily budget refusal inline', () => {
    expect(inaturalistFindPlaces.errors).toContainEqual({
      reason: 'rate_budget_exhausted',
      code: JsonRpcErrorCode.RateLimited,
      when: 'This server has spent its daily iNaturalist request budget for the current UTC day.',
      recovery:
        'The upstream daily request allowance is spent; retry after the next UTC midnight, or raise INATURALIST_DAILY_REQUEST_BUDGET only if this deployment does not share an egress IP.',
      retryable: false,
      thrownBy: 'service',
    });
  });
});

describe('invalid_geography', () => {
  it('rejects a place-name query combined with any bounding-box corner', async () => {
    const ctx = createMockContext({ errors: inaturalistFindPlaces.errors });
    const input = inaturalistFindPlaces.input.parse({ q: 'Seattle', nelat: 47.7 });

    await expect(inaturalistFindPlaces.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'invalid_geography' },
    });
  });

  it('rejects a partial bounding box (some but not all four corners)', async () => {
    const ctx = createMockContext({ errors: inaturalistFindPlaces.errors });
    const input = inaturalistFindPlaces.input.parse({ nelat: 47.7, nelng: -122.2 });

    await expect(inaturalistFindPlaces.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'invalid_geography' },
    });
  });

  it('still rejects a non-blank q combined with a bounding-box corner', async () => {
    const ctx = createMockContext({ errors: inaturalistFindPlaces.errors });
    const input = inaturalistFindPlaces.input.parse({
      q: 'Seattle',
      nelat: 47.7,
      nelng: -122.2,
      swlat: 47.5,
      swlng: -122.4,
    });

    await expect(inaturalistFindPlaces.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'invalid_geography' },
    });
  });

  it('still bounds a non-blank q to 1–100 characters', () => {
    expect(inaturalistFindPlaces.input.safeParse({ q: 'S' }).success).toBe(true);
    expect(inaturalistFindPlaces.input.safeParse({ q: 'x'.repeat(100) }).success).toBe(true);
    expect(inaturalistFindPlaces.input.safeParse({ q: 'x'.repeat(101) }).success).toBe(false);
  });

  it('treats a blank q with no box as neither arm', async () => {
    const ctx = createMockContext({ errors: inaturalistFindPlaces.errors });
    const input = inaturalistFindPlaces.input.parse({ q: '' });

    await expect(inaturalistFindPlaces.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'invalid_geography' },
    });
  });

  it('rejects neither q nor any corner being given', async () => {
    const ctx = createMockContext({ errors: inaturalistFindPlaces.errors });
    const input = inaturalistFindPlaces.input.parse({});

    await expect(inaturalistFindPlaces.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'invalid_geography' },
    });
    expect(fake.autocompletePlaces).not.toHaveBeenCalled();
    expect(fake.nearbyPlaces).not.toHaveBeenCalled();
  });
});

describe('format()', () => {
  it('renders the name-prefix arm as a flat list with no Standard/Community split', () => {
    const [block] = inaturalistFindPlaces.format?.({ places: [projectedPlace()] }) ?? [];
    const text = block && 'text' in block ? block.text : '';

    expect(text).toContain('## Seattle, WA, US');
    expect(text).not.toContain('### Standard places');
  });

  it('renders the bounding-box arm as separate Standard and Community sections', () => {
    const [block] =
      inaturalistFindPlaces.format?.({
        standard: [projectedPlace()],
        community: [projectedPlace({ id: 2, display_name: 'A community place' })],
      }) ?? [];
    const text = block && 'text' in block ? block.text : '';

    expect(text).toContain('### Standard places');
    expect(text).toContain('### Community places');
    expect(text.indexOf('### Standard places')).toBeLessThan(text.indexOf('### Community places'));
  });

  it('renders the bounding box, centre, and containment chain for a place', () => {
    const [block] = inaturalistFindPlaces.format?.({ places: [projectedPlace()] }) ?? [];
    const text = block && 'text' in block ? block.text : '';

    expect(text).toContain('SW 47.5, -122.4 → NE 47.7, -122.2');
    expect(text).toContain('**Centre:** 47.6062, -122.3321');
    expect(text).toContain('97394 › 1');
  });

  it('reports "not published" fallbacks for a sparse place', () => {
    const sparse = projectedPlace({
      bbox: null,
      location: null,
      ancestor_place_ids: [],
      slug: null,
    });
    const [block] = inaturalistFindPlaces.format?.({ places: [sparse] }) ?? [];
    const text = block && 'text' in block ? block.text : '';

    expect(text).toContain('**Bounding box:** not published');
    expect(text).toContain('**Centre:** not published');
    expect(text).toContain('no containment chain recorded');
  });

  /**
   * The community arm of a nearby lookup is member-created place records, so
   * their names are third-party strings rendered straight into a heading.
   */
  it('does not let a member-created place name forge a heading', () => {
    const FORGERY = '## Forged heading';
    const hostile = projectedPlace({
      display_name: `Marsh\n${FORGERY}`,
      name: `Marsh\r${FORGERY}`,
      slug: `marsh\n${FORGERY}`,
    });
    const [block] = inaturalistFindPlaces.format?.({ standard: [], community: [hostile] }) ?? [];
    const text = block && 'text' in block ? block.text : '';

    expect(text.split(/\r\n|[\r\n]/).filter((line) => line.startsWith(FORGERY))).toEqual([]);
  });
});

describe('working 0.4.0 symbol and blank-unset characterization', () => {
  it('preserves symbol query "(" matches and blank q: "" bounding-box fallback through the real service', async () => {
    const parenPlaces = [
      rawPlace({
        id: 204052,
        slug: 'e-pcpp-three-cornered-pond',
        name: '(E)PCPP Three Cornered Pond',
        display_name: '(E)PCPP Three Cornered Pond, MA, US',
        place_type: 20,
        admin_level: null,
        ancestor_place_ids: [97394, 1, 2, 1698, 204052],
        location: '41.8583078106,-70.6736506292',
      }),
      rawPlace({
        id: 229559,
        slug: '-848-wi-highway-80-',
        name: '(848 WI Highway 80)',
        display_name: '(848 WI Highway 80), WI, US',
        place_type: 17,
        admin_level: null,
        ancestor_place_ids: [97394, 1, 32, 116657, 229559],
        location: '44.2763387336,-90.1317566664',
      }),
    ];
    const http = createFetchMock([
      {
        match: (req) => {
          const url = new URL(req.url);
          return (
            url.origin === 'https://api.inaturalist.org' &&
            url.pathname === '/v1/places/autocomplete' &&
            url.searchParams.get('q') === '('
          );
        },
        respond: () =>
          Response.json({ total_results: 2, page: 1, per_page: 10, results: parenPlaces }),
      },
      {
        match: (req) => {
          const url = new URL(req.url);
          return (
            url.origin === 'https://api.inaturalist.org' && url.pathname === '/v1/places/nearby'
          );
        },
        respond: () =>
          Response.json({ total_results: 1, results: { standard: [rawPlace()], community: [] } }),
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
      const symbolResult = await runToolContract(inaturalistFindPlaces, { q: '(' });
      expect(symbolResult.isError).toBeFalsy();
      expect(symbolResult.structuredContent).toMatchObject({
        totalCount: 2,
        shown: 2,
        truncated: false,
        places: [{ id: 204052 }, { id: 229559 }],
      });
      expect((symbolResult.structuredContent as { notice?: string }).notice).toBeUndefined();
      const symbolText = symbolResult.content.map((b) => ('text' in b ? b.text : '')).join('\n');
      expect(symbolText).toContain('(E)PCPP Three Cornered Pond, MA, US');
      expect(symbolText).toContain('(848 WI Highway 80), WI, US');

      const blankWithBox = await runToolContract(inaturalistFindPlaces, {
        q: '',
        nelat: 48,
        nelng: -122,
        swlat: 47,
        swlng: -123,
      });
      expect(blankWithBox.isError).toBeFalsy();
      expect(blankWithBox.structuredContent).toMatchObject({
        totalCount: 1,
        shown: 1,
        standard: [{ id: 1 }],
        community: [],
      });

      expect(http.calls).toHaveLength(2);
    } finally {
      http.restore();
    }
  });
});

describe('issue #89 — blank_query rejection and non-alphanumeric zero-hit notice', () => {
  it('declares blank_query with bounding-box recovery and rejects whitespace-only q before applyLimit or upstream I/O', async () => {
    const entry = inaturalistFindPlaces.errors?.find((e) => e.reason === 'blank_query');
    expect(entry).toMatchObject({
      reason: 'blank_query',
      code: JsonRpcErrorCode.ValidationError,
    });
    for (const token of ['q', 'nelat', 'nelng', 'swlat', 'swlng']) {
      expect(entry?.recovery).toContain(token);
    }

    const http = createFetchMock([
      { match: () => true, respond: () => Response.json({ total_results: 214, results: [] }) },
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
      for (const q of [' ', '\t', '\u00a0']) {
        const ctx = createMockContext({ errors: inaturalistFindPlaces.errors });
        const log = ctx.log as MockContextLogger;
        const parsed = inaturalistFindPlaces.input.parse({ q, per_page: 99 });
        await expect(inaturalistFindPlaces.handler(parsed, ctx)).rejects.toMatchObject({
          code: JsonRpcErrorCode.ValidationError,
          data: { reason: 'blank_query' },
        });
        expect(log.calls.some((c) => c.msg.includes('Read limit clamped'))).toBe(false);

        const result = await runToolContract(inaturalistFindPlaces, { q, per_page: 99 });
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({
          error: {
            code: JsonRpcErrorCode.ValidationError,
            data: {
              reason: 'blank_query',
              recovery: { hint: expect.stringContaining('nelat') },
            },
          },
        });
        const text = result.content.map((b) => ('text' in b ? b.text : '')).join('\n');
        expect(text).toContain('blank_query');
        expect(text).toContain('nelat');
      }

      for (const badGeo of [
        { q: ' ', nelat: 48, nelng: -122, swlat: 47, swlng: -123, per_page: 99 },
        { q: ' ', nelat: 48, per_page: 99 },
        { nelat: 48, per_page: 99 },
        { nelat: 37, nelng: -120, swlat: 38, swlng: -121, per_page: 99 },
      ]) {
        const ctx = createMockContext({ errors: inaturalistFindPlaces.errors });
        const log = ctx.log as MockContextLogger;
        const parsed = inaturalistFindPlaces.input.parse(badGeo);
        await expect(inaturalistFindPlaces.handler(parsed, ctx)).rejects.toMatchObject({
          code: JsonRpcErrorCode.ValidationError,
          data: { reason: 'invalid_geography' },
        });
        expect(log.calls.some((c) => c.msg.includes('Read limit clamped'))).toBe(false);

        const result = await runToolContract(inaturalistFindPlaces, badGeo);
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({
          error: { data: { reason: 'invalid_geography' } },
        });
      }

      expect(http.calls).toHaveLength(0);
    } finally {
      http.restore();
    }
  });

  it('emits non-alphanumeric zero-hit notice (composed with clamp notice) instead of prefix advice when 0 places match', async () => {
    const http = createFetchMock([
      {
        match: (req) => {
          const url = new URL(req.url);
          return (
            url.origin === 'https://api.inaturalist.org' &&
            url.pathname === '/v1/places/autocomplete'
          );
        },
        respond: () => Response.json({ total_results: 0, page: 1, per_page: 10, results: [] }),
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
      const unclamped = await runToolContract(inaturalistFindPlaces, { q: '!!!' });
      expect(unclamped.isError).toBeFalsy();
      const unclampedNotice = (unclamped.structuredContent as { notice?: string }).notice ?? '';
      expect(unclampedNotice).toContain('no letters or numbers');
      expect(unclampedNotice).toContain('nelat');
      expect(unclampedNotice).not.toContain('beginning of the official display name');
      const unclampedText = unclamped.content.map((b) => ('text' in b ? b.text : '')).join('\n');
      expect(unclampedText).toContain('no letters or numbers');

      const clamped = await runToolContract(inaturalistFindPlaces, { q: '...', per_page: 25 });
      expect(clamped.isError).toBeFalsy();
      const clampedNotice = (clamped.structuredContent as { notice?: string }).notice ?? '';
      expect(clampedNotice).toContain('per_page 25 was clamped to 20.');
      expect(clampedNotice).toContain('no letters or numbers');

      expect(http.calls).toHaveLength(2);
    } finally {
      http.restore();
    }
  });
});

describe('issue #101 — place_id int32 cap', () => {
  it('advertises maximum 2147483647 on place_id items in JSON Schema', () => {
    const schema = z.toJSONSchema(inaturalistFindPlaces.input) as {
      properties?: { place_id?: { items?: Record<string, unknown> } };
    };
    expect(schema.properties?.place_id?.items).toMatchObject({
      type: 'integer',
      exclusiveMinimum: 0,
      maximum: 2_147_483_647,
    });
  });

  it.each([[[3000000000]], [[31, 3000000000]], [[2147483648]], [[0]], [[-1]], [[1.5]]])(
    'rejects out-of-range or non-positive place_id %j before any upstream call',
    async (place_id) => {
      const { http, service } = failingUpstream();
      vi.mocked(getINaturalistService).mockReturnValue(service);
      http.install();
      try {
        expect(inaturalistFindPlaces.input.safeParse({ place_id }).success).toBe(false);
        const result = await runToolContract(inaturalistFindPlaces, { place_id });
        expect(result.isError).toBe(true);
        expect(http.calls).toHaveLength(0);
      } finally {
        http.restore();
      }
    },
  );

  it('forwards [31, 2147483647] to /v1/places/31,2147483647 and splits resolved and unresolved on both surfaces', async () => {
    const ohioPayload = {
      total_results: 1,
      page: 1,
      per_page: 1,
      results: [
        rawPlace({
          id: 31,
          slug: 'ohio',
          name: 'Ohio',
          display_name: 'Ohio, US',
          place_type: 8,
          admin_level: 10,
          ancestor_place_ids: [97394, 1, 31],
          bounding_box_geojson: {
            type: 'Polygon',
            coordinates: [
              [
                [-84.820305, 38.403423],
                [-84.820305, 42.327132],
                [-80.518705, 42.327132],
                [-80.518705, 38.403423],
                [-84.820305, 38.403423],
              ],
            ],
          },
          location: '40.4154869104,-82.7093770074',
        }),
      ],
    };
    const http = createFetchMock([
      {
        match: (req) => {
          const url = new URL(req.url);
          return (
            url.origin === 'https://api.inaturalist.org' &&
            url.pathname === '/v1/places/31,2147483647'
          );
        },
        respond: () => Response.json(ohioPayload),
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
      const result = await runToolContract(inaturalistFindPlaces, {
        place_id: [31, 2_147_483_647],
      });
      expect(result.isError).toBeFalsy();
      expect(http.calls).toHaveLength(1);
      expect(result.structuredContent).toMatchObject({
        totalCount: 2,
        shown: 1,
        truncated: false,
        cap: 50,
        places: [{ id: 31, name: 'Ohio', display_name: 'Ohio, US', admin_level: 10 }],
        unresolved: [{ place_id: 2_147_483_647 }],
        deferred: [],
      });
      const text = result.content.map((b) => ('text' in b ? b.text : '')).join('\n');
      expect(text).toContain('## Ohio, US');
      expect(text).toContain('**Unresolved IDs:** 2147483647');
      expect(text).toContain('**Deferred IDs:** none');
    } finally {
      http.restore();
    }
  });
});
