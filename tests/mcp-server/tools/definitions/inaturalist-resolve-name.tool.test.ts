/**
 * @fileoverview Tests for inaturalist_resolve_name — taxon vs cross-kind
 * routing, the rank_not_applicable contract, the per-condition miss guidance,
 * and format() on both a hit and a miss.
 * @module tests/mcp-server/tools/definitions/inaturalist-resolve-name.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  createFetchMock,
  createMockContext,
  getEnrichment,
  type MockContextLogger,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { inaturalistResolveName } from '@/mcp-server/tools/definitions/inaturalist-resolve-name.tool.js';
import {
  getINaturalistService,
  INaturalistService,
} from '@/services/inaturalist/inaturalist-service.js';
import {
  asService,
  createFakeService,
  resetFakeService,
} from '../../../helpers/fake-inaturalist-service.js';
import { rawTaxon, resolvedCandidate } from '../../../helpers/fixtures.js';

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

describe('routing', () => {
  it('describes matching inside names and discloses an unpaged partial result', async () => {
    expect(inaturalistResolveName.description).not.toContain('not words inside a name');
    fake.autocompleteTaxa.mockResolvedValue({ total: 3, candidates: [resolvedCandidate()] });
    const result = await runToolContract(inaturalistResolveName, { q: 'monarch' });
    expect(result.structuredContent).toMatchObject({ shown: 1, cap: 10, truncated: true });
    expect(JSON.stringify(result.content)).toContain('page: 1');
  });
  it('forwards explicit browsing pages and discloses past-end results', async () => {
    fake.autocompleteTaxa.mockResolvedValue({ total: 3, candidates: [] });
    const result = await runToolContract(inaturalistResolveName, {
      q: 'monarch',
      page: 3,
      limit: 2,
    });
    expect(fake.autocompleteTaxa).toHaveBeenCalledWith(
      { q: 'monarch', rank: undefined, limit: 2, page: 3 },
      expect.anything(),
    );
    expect(result.structuredContent).toMatchObject({
      found: true,
      shown: 0,
      cap: 2,
      truncated: false,
      notice: expect.stringContaining('last page'),
    });
    expect(JSON.stringify(result.content)).toContain('last page');
    expect(JSON.stringify(result.content)).toContain('at limit 2');
    expect(result.structuredContent).toMatchObject({
      notice: expect.stringContaining('at limit 2'),
    });
  });
  it('routes type: taxon to autocompleteTaxa and reports the enrichment total', async () => {
    fake.autocompleteTaxa.mockResolvedValue({ total: 42, candidates: [resolvedCandidate()] });
    const ctx = createMockContext({ errors: inaturalistResolveName.errors });
    const input = inaturalistResolveName.input.parse({ q: 'monarch' });

    const result = await inaturalistResolveName.handler(input, ctx);

    expect(fake.autocompleteTaxa).toHaveBeenCalledWith(
      { q: 'monarch', rank: undefined, limit: 10 },
      ctx,
    );
    expect(fake.searchRecords).not.toHaveBeenCalled();
    expect(result).toEqual({ found: true, candidates: [resolvedCandidate()] });
    expect(getEnrichment(ctx).totalCount).toBe(42);
  });

  it('passes rank through only on type: taxon', async () => {
    fake.autocompleteTaxa.mockResolvedValue({ total: 1, candidates: [resolvedCandidate()] });
    const ctx = createMockContext({ errors: inaturalistResolveName.errors });
    const input = inaturalistResolveName.input.parse({ q: 'Danaus', type: 'taxon', rank: 'genus' });

    await inaturalistResolveName.handler(input, ctx);

    expect(fake.autocompleteTaxa).toHaveBeenCalledWith(
      { q: 'Danaus', rank: 'genus', limit: 10 },
      ctx,
    );
  });

  it.each([
    ['place', 'places'],
    ['project', 'projects'],
    ['user', 'users'],
  ] as const)('routes type: %s to searchRecords with sources: %s', async (type, sources) => {
    fake.searchRecords.mockResolvedValue({
      total: 1,
      candidates: [resolvedCandidate({ kind: type })],
    });
    const ctx = createMockContext({ errors: inaturalistResolveName.errors });
    const input = inaturalistResolveName.input.parse({ q: 'Seattle', type });

    await inaturalistResolveName.handler(input, ctx);

    expect(fake.searchRecords).toHaveBeenCalledWith({ q: 'Seattle', sources, limit: 10 }, ctx);
  });

  it('routes type: any to searchRecords with sources undefined', async () => {
    fake.searchRecords.mockResolvedValue({ total: 1, candidates: [resolvedCandidate()] });
    const ctx = createMockContext({ errors: inaturalistResolveName.errors });
    const input = inaturalistResolveName.input.parse({ q: 'Seattle', type: 'any' });

    await inaturalistResolveName.handler(input, ctx);

    expect(fake.searchRecords).toHaveBeenCalledWith(
      { q: 'Seattle', sources: undefined, limit: 10 },
      ctx,
    );
  });
});

describe('limit', () => {
  it.each([false, true])(
    'clamps both routing arms with found=%s and exposes the requested/applied notice',
    async (found) => {
      const candidates = found ? [resolvedCandidate()] : [];
      fake.autocompleteTaxa.mockResolvedValue({ total: candidates.length, candidates });
      fake.searchRecords.mockResolvedValue({ total: candidates.length, candidates });
      for (const [type, cap] of [
        ['taxon', 30],
        ['any', 100],
      ] as const) {
        const result = await runToolContract(inaturalistResolveName, {
          q: 'x',
          type,
          limit: cap + 1,
        });
        expect(result.structuredContent).toMatchObject({
          found,
          notice: `limit ${cap + 1} was clamped to ${cap}.`,
        });
        const text = (result.content ?? [])
          .map((block) => ('text' in block ? block.text : ''))
          .join('\n');
        expect(text).toContain(`limit ${cap + 1} was clamped to ${cap}.`);
        if (!found)
          expect(text).toContain(type === 'taxon' ? 'No taxon matched' : 'Nothing matched');
      }
      expect(fake.autocompleteTaxa).toHaveBeenCalledWith(
        { q: 'x', rank: undefined, limit: 30 },
        expect.anything(),
      );
      expect(fake.searchRecords).toHaveBeenCalledWith(
        { q: 'x', sources: undefined, limit: 100 },
        expect.anything(),
      );
    },
  );
  function taxa(count: number) {
    return Array.from({ length: count }, (_, i) => resolvedCandidate({ id: i + 1 }));
  }

  it.each(['place', 'project', 'user', 'any'] as const)(
    'applies the %s ceiling on both search routes',
    async (type) => {
      fake.searchRecords.mockResolvedValue({ total: 10001, candidates: taxa(101) });
      for (const page of [undefined, 100]) {
        const result = await runToolContract(inaturalistResolveName, {
          q: 'blue',
          type,
          limit: 501,
          ...(page ? { page } : {}),
        });
        expect(result.structuredContent).toMatchObject({
          cap: 100,
          shown: 100,
          truncated: true,
          notice: expect.stringContaining('limit 501 was clamped to 100.'),
        });
        const text = JSON.stringify(result.content);
        expect(text.match(/was clamped/g)).toHaveLength(1);
        expect(text).toContain('id 100');
        expect(text).not.toContain('id 101');
        expect(text).not.toContain('page 101');
        expect(text).toContain(page ? 'paging window is exhausted' : 'Request page 2');
      }
    },
  );
  it('uses a full 500-candidate explicit taxon page at the window edge', async () => {
    fake.autocompleteTaxa.mockResolvedValue({ total: 10000, candidates: taxa(500) });
    const result = await runToolContract(inaturalistResolveName, {
      q: 'blue',
      page: 20,
      limit: 501,
    });
    expect(result.structuredContent).toMatchObject({
      cap: 500,
      shown: 500,
      truncated: false,
      notice: 'limit 501 was clamped to 500.',
    });
    expect(JSON.stringify(result.content)).toContain('id 500');
    expect(JSON.stringify(result.content)).not.toContain('page 21');
  });
  it('keeps numeric taxon lookup a singleton even with excess autocomplete rows', async () => {
    fake.autocompleteTaxa.mockResolvedValue({ total: 2, candidates: taxa(2) });
    const result = await runToolContract(inaturalistResolveName, { q: '1', page: 1, limit: 501 });
    expect(result.structuredContent).toMatchObject({
      cap: 30,
      shown: 1,
      truncated: false,
      notice: 'limit 501 was clamped to 30.',
    });
    expect(JSON.stringify(result.content)).not.toContain('id 2');
  });
  it('slices taxon candidates to limit when upstream returns more, keeping the upstream total', async () => {
    fake.autocompleteTaxa.mockResolvedValue({ total: 198, candidates: taxa(4) });

    const result = await runToolContract(inaturalistResolveName, { q: 'monarch', limit: 1 });

    expect(result.isError).toBeFalsy();
    const structured = result.structuredContent as {
      found: boolean;
      candidates: Array<{ id: number }>;
      totalCount: number;
    };
    expect(structured.found).toBe(true);
    expect(structured.candidates.map((candidate) => candidate.id)).toEqual([1]);
    expect(structured.totalCount).toBe(198);
    const text = (result.content ?? [])
      .map((block) => ('text' in block ? block.text : ''))
      .join('');
    expect(text).toContain('**found:** true — 1 candidates');
    expect(text).not.toContain('id 2');
  });

  it('keeps upstream order when slicing past the first few', async () => {
    fake.autocompleteTaxa.mockResolvedValue({ total: 12, candidates: taxa(12) });
    const ctx = createMockContext({ errors: inaturalistResolveName.errors });
    const input = inaturalistResolveName.input.parse({ q: 'monarch', limit: 10 });

    const result = inaturalistResolveName.output.parse(
      await inaturalistResolveName.handler(input, ctx),
    );

    expect(result.candidates.map((candidate) => candidate.id)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);
  });

  it('leaves a list already within limit untouched', async () => {
    fake.autocompleteTaxa.mockResolvedValue({ total: 2, candidates: taxa(2) });
    const ctx = createMockContext({ errors: inaturalistResolveName.errors });
    const input = inaturalistResolveName.input.parse({ q: 'robin', limit: 2 });

    const result = inaturalistResolveName.output.parse(
      await inaturalistResolveName.handler(input, ctx),
    );

    expect(result.found).toBe(true);
    expect(result.candidates.map((candidate) => candidate.id)).toEqual([1, 2]);
  });
});

describe('user candidates', () => {
  it('carries the login alongside the display name through the output schema, on both surfaces', async () => {
    fake.searchRecords.mockResolvedValue({
      total: 1,
      candidates: [
        {
          kind: 'user',
          id: 1,
          name: 'Ken-ichi Ueda',
          login: 'kueda',
          matched_term: 'kueda',
          score: 9.75,
          observations_count: 56317,
        },
      ],
    });

    const result = await runToolContract(inaturalistResolveName, { q: 'kueda', type: 'user' });

    expect(result.isError).toBeFalsy();
    expect(
      (result.structuredContent as { candidates: Array<Record<string, unknown>> }).candidates[0],
    ).toMatchObject({ kind: 'user', id: 1, name: 'Ken-ichi Ueda', login: 'kueda' });
    const text = (result.content ?? [])
      .map((block) => ('text' in block ? block.text : ''))
      .join('');
    expect(text).toContain('login kueda');
  });

  it('describes name without claiming it holds a login', () => {
    const candidate = inaturalistResolveName.output.shape.candidates.element;
    expect(candidate.shape.name.description).not.toContain('or login');
    expect(candidate.shape.login.description).toContain('inaturalist_get_leaderboard');
  });
});

/**
 * A retired taxon id resolves like any other, so the candidate has to say it is
 * retired and where its successors are — on both surfaces — while every other
 * record kind renders as it did.
 */
describe('taxon lifecycle on candidates', () => {
  const textOf = (result: Awaited<ReturnType<typeof runToolContract>>) =>
    (result.content ?? []).map((block) => ('text' in block ? block.text : '')).join('\n');

  it.each([
    [
      21373,
      [134693, 326296],
      'is_active false · current_synonymous_taxon_ids 134693, 326296 (pass one as taxon_id for the current taxon)',
    ],
    [1522336, [], 'is_active false · current_synonymous_taxon_ids none recorded'],
  ])(
    'relays inactive taxon %i with its successor array on both surfaces',
    async (id, successors, line) => {
      fake.autocompleteTaxa.mockResolvedValue({
        total: 1,
        candidates: [
          resolvedCandidate({ id, is_active: false, current_synonymous_taxon_ids: successors }),
        ],
      });

      const result = await runToolContract(inaturalistResolveName, { q: String(id) });

      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        found: true,
        candidates: [{ id, is_active: false, current_synonymous_taxon_ids: successors }],
      });
      const text = textOf(result);
      expect(text).toContain(line);
      if (successors.length === 0) expect(text).not.toContain('pass one as taxon_id');
    },
  );

  it.each([
    ['taxon', 'autocompleteTaxa'],
    ['any', 'searchRecords'],
  ] as const)(
    'relays an active taxon on type %s with is_active true and no successor field',
    async (type, route) => {
      fake[route].mockResolvedValue({
        total: 1,
        candidates: [resolvedCandidate({ id: 326296, name: 'Bufo bufo', is_active: true })],
      });

      const result = await runToolContract(inaturalistResolveName, { q: 'Bufo bufo', type });

      const [candidate] = (
        result.structuredContent as { candidates: Array<Record<string, unknown>> }
      ).candidates;
      expect(candidate).toMatchObject({ id: 326296, is_active: true });
      expect(candidate).not.toHaveProperty('current_synonymous_taxon_ids');
      const text = textOf(result);
      expect(text).toContain('rank species · is_active true · matched on');
      expect(text).not.toContain('current_synonymous_taxon_ids');
    },
  );

  it('describes both fields with the onward pointer', () => {
    const candidate = inaturalistResolveName.output.shape.candidates.element;
    expect(candidate.shape.is_active.description).toContain('current_synonymous_taxon_ids');
    expect(candidate.shape.current_synonymous_taxon_ids.description).toContain(
      'pass one as taxon_id',
    );
  });

  it('renders place, project, and user candidates exactly as before', async () => {
    fake.searchRecords.mockResolvedValue({
      total: 3,
      candidates: [
        {
          kind: 'place',
          id: 14,
          name: 'California',
          display_name: 'California, US',
          slug: 'california-us',
          matched_term: 'California',
          score: 4.5,
        },
        { kind: 'project', id: 5, name: 'City Nature Challenge', slug: 'cnc', score: 3.25 },
        { kind: 'user', id: 1, name: 'Ken-ichi Ueda', login: 'kueda', observations_count: 56317 },
      ],
    });

    const result = await runToolContract(inaturalistResolveName, { q: 'c', type: 'any' });

    const lines = textOf(result).split('\n');
    expect(lines).toContain(
      'kind place · id 14 · name California · display name California, US · slug california-us · matched on "California" · score 4.5',
    );
    expect(lines).toContain(
      'kind project · id 5 · name City Nature Challenge · slug cnc · score 3.25',
    );
    expect(lines).toContain(
      'kind user · id 1 · name Ken-ichi Ueda · login kueda · 56317 observations',
    );
    for (const candidate of (result.structuredContent as { candidates: object[] }).candidates) {
      expect(candidate).not.toHaveProperty('is_active');
      expect(candidate).not.toHaveProperty('current_synonymous_taxon_ids');
    }
  });
});

describe('miss guidance', () => {
  it('names the taxon-prefix miss reason when no rank was given', async () => {
    fake.autocompleteTaxa.mockResolvedValue({ total: 0, candidates: [] });
    const ctx = createMockContext({ errors: inaturalistResolveName.errors });
    const input = inaturalistResolveName.input.parse({ q: 'xyzzy' });

    const result = await inaturalistResolveName.handler(input, ctx);

    expect(result).toEqual({
      found: false,
      candidates: [],
      guidance:
        'No taxon matched that text. Try fewer words, check the spelling, or try the scientific name; taxon matching uses word starts within a name.',
    });
  });

  it('names the rank-scoped miss reason when a rank was given', async () => {
    fake.autocompleteTaxa.mockResolvedValue({ total: 0, candidates: [] });
    const ctx = createMockContext({ errors: inaturalistResolveName.errors });
    const input = inaturalistResolveName.input.parse({ q: 'xyzzy', rank: 'genus' });

    const result = await inaturalistResolveName.handler(input, ctx);

    expect(result.guidance).toBe(
      'No taxon of that rank matched that text. Re-run without rank, or list valid ranks with inaturalist_list_reference topic ranks.',
    );
  });

  it('names the cross-kind miss reason for a non-taxon type', async () => {
    fake.searchRecords.mockResolvedValue({ total: 0, candidates: [] });
    const ctx = createMockContext({ errors: inaturalistResolveName.errors });
    const input = inaturalistResolveName.input.parse({ q: 'xyzzy', type: 'place' });

    const result = await inaturalistResolveName.handler(input, ctx);

    expect(result.guidance).toBe(
      'No place, project, or observer matched that text. Try fewer words, or set type to any to search every record kind at once.',
    );
  });
});

describe('type any miss guidance', () => {
  it('names every kind any searches and does not suggest setting type to any', async () => {
    fake.searchRecords.mockResolvedValue({ total: 0, candidates: [] });

    const result = await runToolContract(inaturalistResolveName, { q: 'zzqqxx', type: 'any' });

    const guidance = (result.structuredContent as { guidance?: string }).guidance;
    expect(guidance).toBe(
      'Nothing matched that text across taxa, places, projects, or observers. Try fewer words or a different spelling.',
    );
    expect(guidance).not.toContain('set type to any');
    const text = (result.content ?? [])
      .map((block) => ('text' in block ? block.text : ''))
      .join('');
    expect(text).toContain('across taxa, places, projects, or observers');
  });
});

describe('errors', () => {
  it('declares the service-thrown daily budget refusal inline', () => {
    expect(inaturalistResolveName.errors).toContainEqual({
      reason: 'rate_budget_exhausted',
      code: JsonRpcErrorCode.RateLimited,
      when: 'This server has spent its daily iNaturalist request budget for the current UTC day.',
      recovery:
        'The upstream daily request allowance is spent; retry after the next UTC midnight, or raise INATURALIST_DAILY_REQUEST_BUDGET only if this deployment does not share an egress IP.',
      retryable: false,
      thrownBy: 'service',
    });
  });

  it.each(['taxon', 'user'] as const)(
    'rejects an explicit %s result window before service I/O on both surfaces',
    async (type) => {
      const result = await runToolContract(inaturalistResolveName, {
        q: 'monarch',
        type,
        page: 333,
        limit: 31,
      });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: {
          data: {
            reason: 'result_window_exceeded',
            recovery: { hint: expect.stringContaining('10,000') },
          },
        },
      });
      expect(JSON.stringify(result.content)).toContain('10,000');
      expect(fake.autocompleteTaxa).not.toHaveBeenCalled();
      expect(fake.searchRecords).not.toHaveBeenCalled();
    },
  );
  it.each([0, -1, 1.5])('rejects invalid page %s', (page) => {
    expect(inaturalistResolveName.input.safeParse({ q: 'monarch', page }).success).toBe(false);
  });
  it('throws rank_not_applicable when rank is given with a non-taxon type', async () => {
    const ctx = createMockContext({ errors: inaturalistResolveName.errors });
    const input = inaturalistResolveName.input.parse({
      q: 'Seattle',
      type: 'place',
      rank: 'genus',
    });

    await expect(inaturalistResolveName.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'rank_not_applicable' },
    });
    expect(fake.searchRecords).not.toHaveBeenCalled();
  });
});

describe('explicit continuation', () => {
  it('does not recommend a next page outside the bounded window', async () => {
    fake.autocompleteTaxa.mockResolvedValue({ total: 10001, candidates: [resolvedCandidate()] });
    const result = await runToolContract(inaturalistResolveName, {
      q: 'example',
      page: 10000,
      limit: 1,
    });
    expect(result.structuredContent).toMatchObject({
      found: true,
      truncated: true,
      shown: 1,
      cap: 1,
    });
    expect(JSON.stringify(result.content)).toContain('paging window is exhausted');
    expect(JSON.stringify(result.content)).not.toContain('Request page 10001');
  });
  it('walks first, second, last and past-end pages with complete output enrichment', async () => {
    const ids: number[] = [];
    for (const [page, pageIds, truncated] of [
      [1, [1, 2], true],
      [2, [3, 4], true],
      [3, [5], false],
      [4, [], false],
    ] as const) {
      fake.autocompleteTaxa.mockResolvedValue({
        total: 5,
        candidates: pageIds.map((id) => resolvedCandidate({ id, name: null })),
      });
      const result = await runToolContract(inaturalistResolveName, {
        q: 'example',
        page,
        limit: 2,
        rank: 'species',
      });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        found: true,
        shown: pageIds.length,
        cap: 2,
        totalCount: 5,
        truncated,
      });
      const text = JSON.stringify(result.content);
      const output = inaturalistResolveName.output.parse(result.structuredContent);
      ids.push(...output.candidates.map((candidate) => candidate.id));
      for (const id of pageIds) {
        expect(text).toContain(`id ${id}`);
      }
      expect(text).toContain('**shown:**');
      if (page === 4) expect(text).toContain('last page');
    }
    expect(ids).toEqual([1, 2, 3, 4, 5]);
  });
  it('treats numeric taxon results as one page and preserves a real miss', async () => {
    fake.autocompleteTaxa.mockResolvedValue({
      total: 1,
      candidates: [resolvedCandidate({ id: 48662 })],
    });
    for (const page of [1, 2]) {
      const result = await runToolContract(inaturalistResolveName, { q: '48662', page });
      expect(result.structuredContent).toMatchObject({
        found: true,
        shown: page === 1 ? 1 : 0,
        cap: 10,
        truncated: false,
      });
      expect(JSON.stringify(result.content)).toContain(page === 1 ? 'id 48662' : 'last page');
      if (page === 2) {
        expect(result.structuredContent).toMatchObject({
          notice: expect.stringContaining('Numeric taxon IDs'),
        });
        expect(JSON.stringify(result.content)).not.toContain('per_page');
      }
    }
    fake.autocompleteTaxa.mockResolvedValue({ total: 0, candidates: [] });
    const miss = await runToolContract(inaturalistResolveName, { q: 'missing', page: 1 });
    expect(miss.structuredContent).toMatchObject({
      found: false,
      shown: 0,
      cap: 10,
      truncated: false,
    });
    expect(JSON.stringify(miss.content)).toContain('No taxon matched');
  });
  it('forwards explicit cross-kind page and accepts the boundary with applied limits', async () => {
    fake.searchRecords.mockResolvedValue({ total: 1, candidates: [] });
    const result = await runToolContract(inaturalistResolveName, {
      q: 'example',
      type: 'user',
      page: 2,
      limit: 2,
    });
    expect(fake.searchRecords).toHaveBeenCalledWith(
      { q: 'example', sources: 'users', page: 2, limit: 2 },
      expect.anything(),
    );
    expect(result.structuredContent).toMatchObject({ found: true, shown: 0, truncated: false });
    fake.autocompleteTaxa.mockResolvedValue({ total: 0, candidates: [] });
    const boundary = await runToolContract(inaturalistResolveName, {
      q: 'example',
      page: 20,
      limit: 501,
    });
    expect(boundary.isError).toBeFalsy();
    expect(fake.autocompleteTaxa).toHaveBeenCalledWith(
      { q: 'example', rank: undefined, page: 20, limit: 500 },
      expect.anything(),
    );
  });
});

describe('format()', () => {
  it('renders a taxon candidate heading with common name and photo, no guidance line on a hit', () => {
    const result = {
      found: true,
      candidates: [
        resolvedCandidate({ kind: 'taxon', common_name: 'Monarch', name: 'Danaus plexippus' }),
      ],
    };
    const [block] = inaturalistResolveName.format?.(result) ?? [];
    const text = block && 'text' in block ? block.text : '';

    expect(text).toContain('found:** true');
    expect(text).toContain('## Monarch (Danaus plexippus)');
    expect(text).toContain('**Photo:**');
  });

  it('renders a place candidate heading from display_name', () => {
    // A place candidate carries none of the taxon-only optional fields — build
    // it directly rather than overriding the taxon-shaped fixture's fields to
    // undefined (disallowed under exactOptionalPropertyTypes).
    const result = {
      found: true,
      candidates: [
        {
          kind: 'place' as const,
          id: 1,
          name: 'Seattle',
          display_name: 'Seattle, WA, US',
        },
      ],
    };
    const [block] = inaturalistResolveName.format?.(result) ?? [];
    const text = block && 'text' in block ? block.text : '';

    expect(text).toContain('## Seattle, WA, US');
  });

  it('renders the miss guidance as its own trailing paragraph', () => {
    const result = { found: false, candidates: [], guidance: 'No match at all.' };
    const [block] = inaturalistResolveName.format?.(result) ?? [];
    const text = block && 'text' in block ? block.text : '';

    expect(text).toContain('No match');
    expect(text.trim().endsWith('No match at all.')).toBe(true);
  });

  /**
   * The cross-kind search reaches member-created projects and places, so a
   * candidate's name, display name, and matched term are all third-party text
   * rendered into a heading and an inline metadata line.
   */
  it('does not let a member-created record name forge a heading', () => {
    const FORGERY = '## Forged heading';
    const result = {
      found: true,
      candidates: [
        {
          kind: 'project' as const,
          id: 7,
          name: `Bioblitz\n${FORGERY}`,
          display_name: `Bioblitz\r${FORGERY}`,
          slug: `bioblitz\n${FORGERY}`,
          matched_term: `Bioblitz\n${FORGERY}`,
        },
      ],
    };
    const [block] = inaturalistResolveName.format?.(result) ?? [];
    const text = block && 'text' in block ? block.text : '';

    expect(text.split(/\r\n|[\r\n]/).filter((line) => line.startsWith(FORGERY))).toEqual([]);
  });
});

describe('working 0.4.0 numeric and rank query characterization', () => {
  it('preserves numeric ID lookup without rank, matching rank: "species", and text rank misses through the real service', async () => {
    const monarchRaw = rawTaxon({
      id: 48662,
      name: 'Danaus plexippus',
      rank: 'species',
      rank_level: 10,
      is_active: true,
      preferred_common_name: 'Monarch',
      observations_count: 575_088,
      matched_term: null,
    });
    const http = createFetchMock([
      {
        match: (req) => {
          const url = new URL(req.url);
          return (
            url.origin === 'https://api.inaturalist.org' &&
            url.pathname === '/v1/taxa/autocomplete' &&
            url.searchParams.get('q') === '48662'
          );
        },
        respond: () =>
          Response.json({ total_results: 1, page: 1, per_page: 10, results: [monarchRaw] }),
      },
      {
        match: (req) => {
          const url = new URL(req.url);
          return (
            url.origin === 'https://api.inaturalist.org' &&
            url.pathname === '/v1/taxa/autocomplete' &&
            url.searchParams.get('q') === 'Danaus plexippus' &&
            url.searchParams.get('rank') === 'family'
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
      const unranked = await runToolContract(inaturalistResolveName, { q: '48662' });
      expect(unranked.isError).toBeFalsy();
      expect(unranked.structuredContent).toMatchObject({
        found: true,
        totalCount: 1,
        shown: 1,
        truncated: false,
        candidates: [{ id: 48662, name: 'Danaus plexippus', rank: 'species' }],
      });

      const matchingRank = await runToolContract(inaturalistResolveName, {
        q: '48662',
        rank: 'species',
      });
      expect(matchingRank.isError).toBeFalsy();
      expect(matchingRank.structuredContent).toMatchObject({
        found: true,
        totalCount: 1,
        shown: 1,
        truncated: false,
        candidates: [{ id: 48662, rank: 'species' }],
      });
      expect(matchingRank.content.map((b) => ('text' in b ? b.text : '')).join('\n')).toContain(
        'rank species',
      );

      const matchingRankPage2 = await runToolContract(inaturalistResolveName, {
        q: '48662',
        rank: 'species',
        page: 2,
      });
      expect(matchingRankPage2.structuredContent).toMatchObject({
        found: true,
        totalCount: 1,
        shown: 0,
        truncated: false,
        candidates: [],
        notice:
          'Numeric taxon IDs have at most one match. Request page 1, the first and last page.',
      });

      const textRankMiss = await runToolContract(inaturalistResolveName, {
        q: 'Danaus plexippus',
        rank: 'family',
      });
      expect(textRankMiss.structuredContent).toMatchObject({
        found: false,
        totalCount: 0,
        shown: 0,
        truncated: false,
        candidates: [],
        guidance:
          'No taxon of that rank matched that text. Re-run without rank, or list valid ranks with inaturalist_list_reference topic ranks.',
      });

      expect(http.calls).toHaveLength(4);
    } finally {
      http.restore();
    }
  });
});

describe('issue #81 — numeric taxon rank filter and isNumericTaxonQuery', () => {
  const RANK_MISS_GUIDANCE =
    'No taxon of that rank matched that text. Re-run without rank, or list valid ranks with inaturalist_list_reference topic ranks.';

  it('rejects coarser and finer rank mismatches on numeric taxon IDs across unpaged, page 1, and page 2 with 1 request per call', async () => {
    const monarchRaw = rawTaxon({
      id: 48662,
      name: 'Danaus plexippus',
      rank: 'species',
      rank_level: 10,
      is_active: true,
      preferred_common_name: 'Monarch',
      observations_count: 575_088,
      matched_term: null,
    });
    const http = createFetchMock([
      {
        match: (req) => {
          const url = new URL(req.url);
          return (
            url.origin === 'https://api.inaturalist.org' &&
            url.pathname === '/v1/taxa/autocomplete' &&
            url.searchParams.get('q') === '48662'
          );
        },
        respond: () =>
          Response.json({ total_results: 1, page: 1, per_page: 10, results: [monarchRaw] }),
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
      for (const rank of ['family', 'subspecies'] as const) {
        for (const page of [undefined, 1, 2] as const) {
          const callsBefore = http.calls.length;
          const result = await runToolContract(inaturalistResolveName, {
            q: '48662',
            rank,
            ...(page === undefined ? {} : { page }),
          });
          expect(http.calls.length - callsBefore).toBe(1);
          expect(result.isError).toBeFalsy();
          expect(result.structuredContent).toEqual({
            found: false,
            candidates: [],
            guidance: RANK_MISS_GUIDANCE,
            totalCount: 0,
            shown: 0,
            cap: 10,
            truncated: false,
          });
          const text = result.content.map((b) => ('text' in b ? b.text : '')).join('\n');
          expect(text).toContain('**found:** false — No match');
          expect(text).toContain(RANK_MISS_GUIDANCE);
          expect(text).not.toContain('Numeric taxon IDs have at most one match');
        }
      }
      expect(http.calls).toHaveLength(6);
    } finally {
      http.restore();
    }
  });

  it('slices to the exact-ID singleton before checking rank and normalizes totalCount on excess autocomplete rows', async () => {
    fake.autocompleteTaxa.mockResolvedValue({
      total: 2,
      candidates: [
        resolvedCandidate({ id: 7, name: 'Species seven', rank: 'species' }),
        resolvedCandidate({ id: 99, name: 'Family 7', rank: 'family' }),
      ],
    });

    const mismatch = await runToolContract(inaturalistResolveName, {
      q: '7',
      rank: 'family',
      limit: 50,
    });
    expect(mismatch.structuredContent).toEqual({
      found: false,
      candidates: [],
      guidance: RANK_MISS_GUIDANCE,
      totalCount: 0,
      shown: 0,
      cap: 30,
      truncated: false,
      notice: 'limit 50 was clamped to 30.',
    });

    const match = await runToolContract(inaturalistResolveName, { q: '7', rank: 'species' });
    expect(match.structuredContent).toMatchObject({
      found: true,
      totalCount: 1,
      shown: 1,
      truncated: false,
      candidates: [{ id: 7, rank: 'species' }],
    });
  });

  it('treats leading-zero, padded, zero, and negative queries as non-numeric text on explicit pages', async () => {
    const http = createFetchMock([
      {
        match: (req) => new URL(req.url).origin === 'https://api.inaturalist.org',
        respond: () => Response.json({ total_results: 0, page: 1, per_page: 50, results: [] }),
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
      for (const q of ['048662', ' 48662 ', '0', '-1']) {
        const result = await runToolContract(inaturalistResolveName, { q, page: 1, limit: 50 });
        expect(result.isError).toBeFalsy();
        expect(result.structuredContent).toMatchObject({
          found: false,
          cap: 50,
          totalCount: 0,
          shown: 0,
        });
        expect((result.structuredContent as { notice?: string }).notice).toBeUndefined();
      }
      expect(http.calls).toHaveLength(4);
      for (const call of http.calls) {
        expect(new URL(call.request.url).pathname).toBe('/v1/taxa');
      }
    } finally {
      http.restore();
    }
  });
});

describe('issue #89 — blank_query rejection and non-alphanumeric miss guidance', () => {
  it('declares blank_query in errors and fails whitespace-only q before applyLimit or upstream I/O across every type', async () => {
    const entry = inaturalistResolveName.errors?.find((e) => e.reason === 'blank_query');
    expect(entry).toMatchObject({
      reason: 'blank_query',
      code: JsonRpcErrorCode.ValidationError,
    });
    expect(entry?.recovery).toContain('q');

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
      for (const type of ['taxon', 'place', 'project', 'user', 'any'] as const) {
        for (const q of [' ', '\t', '\u00a0']) {
          const ctx = createMockContext({ errors: inaturalistResolveName.errors });
          const log = ctx.log as MockContextLogger;
          const parsed = inaturalistResolveName.input.parse({ q, type, limit: 999 });
          await expect(inaturalistResolveName.handler(parsed, ctx)).rejects.toMatchObject({
            code: JsonRpcErrorCode.ValidationError,
            data: { reason: 'blank_query' },
          });
          expect(log.calls.some((c) => c.msg.includes('Read limit clamped'))).toBe(false);

          const result = await runToolContract(inaturalistResolveName, { q, type, limit: 999 });
          expect(result.isError).toBe(true);
          expect(result.structuredContent).toMatchObject({
            error: {
              code: JsonRpcErrorCode.ValidationError,
              data: {
                reason: 'blank_query',
                recovery: { hint: expect.stringContaining('q') },
              },
            },
          });
          const text = result.content.map((b) => ('text' in b ? b.text : '')).join('\n');
          expect(text).toContain('blank_query');
          expect(text).toContain('q');
        }
      }

      const rankConflictCtx = createMockContext({ errors: inaturalistResolveName.errors });
      const rankConflictLog = rankConflictCtx.log as MockContextLogger;
      const rankConflictInput = inaturalistResolveName.input.parse({
        q: ' ',
        type: 'place',
        rank: 'species',
        limit: 999,
      });
      await expect(
        inaturalistResolveName.handler(rankConflictInput, rankConflictCtx),
      ).rejects.toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        data: { reason: 'rank_not_applicable' },
      });
      expect(rankConflictLog.calls.some((c) => c.msg.includes('Read limit clamped'))).toBe(false);

      const rankConflict = await runToolContract(inaturalistResolveName, {
        q: ' ',
        type: 'place',
        rank: 'species',
        limit: 999,
      });
      expect(rankConflict.isError).toBe(true);
      expect(rankConflict.structuredContent).toMatchObject({
        error: { data: { reason: 'rank_not_applicable' } },
      });

      expect(http.calls).toHaveLength(0);
    } finally {
      http.restore();
    }
  });

  it('replaces spelling miss guidance when q contains no letters or numbers, while preserving non-alphanumeric hits and empty pages', async () => {
    fake.autocompleteTaxa.mockResolvedValue({ total: 0, candidates: [] });
    fake.searchRecords.mockResolvedValue({ total: 0, candidates: [] });

    for (const args of [
      { q: '!!!' },
      { q: '!!!', rank: 'family' as const },
      { q: '...', type: 'place' as const },
      { q: '🦋', type: 'any' as const },
    ]) {
      const miss = await runToolContract(inaturalistResolveName, args);
      expect(miss.isError).toBeFalsy();
      const structured = miss.structuredContent as { found: boolean; guidance?: string };
      expect(structured.found).toBe(false);
      expect(structured.guidance).toContain('no letters or numbers');
      expect(structured.guidance).toContain('letters or digits');
      expect(structured.guidance).not.toContain('spelling');
      const text = miss.content.map((b) => ('text' in b ? b.text : '')).join('\n');
      expect(text).toContain('no letters or numbers');
    }

    fake.searchRecords.mockResolvedValueOnce({
      total: 1,
      candidates: [
        {
          kind: 'place',
          id: 204052,
          name: '(E)PCPP Three Cornered Pond',
          display_name: '(E)PCPP Three Cornered Pond, MA, US',
        },
      ],
    });
    const hit = await runToolContract(inaturalistResolveName, { q: '(', type: 'place' });
    expect(hit.structuredContent).toMatchObject({
      found: true,
      shown: 1,
      totalCount: 1,
      candidates: [{ id: 204052 }],
    });
    expect((hit.structuredContent as { guidance?: string }).guidance).toBeUndefined();

    fake.searchRecords.mockResolvedValueOnce({ total: 1, candidates: [] });
    const pastEnd = await runToolContract(inaturalistResolveName, {
      q: '(',
      type: 'place',
      page: 2,
      limit: 1,
    });
    expect(pastEnd.structuredContent).toMatchObject({
      found: true,
      shown: 0,
      totalCount: 1,
      notice: expect.stringContaining('Page 2 is past the end'),
    });
  });
});
