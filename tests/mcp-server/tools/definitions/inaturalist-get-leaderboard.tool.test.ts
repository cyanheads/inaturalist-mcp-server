/**
 * @fileoverview Tests for inaturalist_get_leaderboard — area validation, the
 * leaderboard_window_exceeded contract at exactly the 500-entry boundary, the
 * unknown_taxon_id passthrough, zero-hit, past-the-end, and truncation
 * enrichment (including the ceiling-reached guidance branch), and format().
 * @module tests/mcp-server/tools/definitions/inaturalist-get-leaderboard.tool.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import {
  createFetchMock,
  createMockContext,
  getEnrichment,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { inaturalistGetLeaderboard } from '@/mcp-server/tools/definitions/inaturalist-get-leaderboard.tool.js';
import { LEADERBOARD_WINDOW } from '@/mcp-server/tools/observation-filters.js';
import {
  getINaturalistService,
  INaturalistService,
} from '@/services/inaturalist/inaturalist-service.js';
import {
  asService,
  createFakeService,
  resetFakeService,
} from '../../../helpers/fake-inaturalist-service.js';
import { leaderboardEntry } from '../../../helpers/fixtures.js';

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

function entries(count: number) {
  return Array.from({ length: count }, (_, i) => leaderboardEntry({ rank: i + 1 }));
}

describe('default request URL characterization', () => {
  it.each(['observers', 'identifiers'] as const)(
    'defaults the %s URL to wild observations',
    async (kind) => {
      const http = createFetchMock([
        { match: () => true, respond: () => Response.json({ total_results: 0, results: [] }) },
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
        const result = await runToolContract(inaturalistGetLeaderboard, { kind });
        expect(result.isError).toBeFalsy();
        expect(http.calls.map((call) => call.request.url)).toEqual([
          `https://api.inaturalist.org/v1/observations/${kind}?captive=false&page=1&per_page=25&quality_grade=research`,
        ]);
      } finally {
        http.restore();
      }
    },
  );
});

describe('input validation', () => {
  it('rejects unpaired annotation values before I/O', async () => {
    const result = await runToolContract(inaturalistGetLeaderboard, {
      kind: 'observers',
      term_id: [],
      term_value_id: [6],
    });
    expect(result.structuredContent).toMatchObject({
      error: {
        data: {
          reason: 'unpaired_annotation_value',
          recovery: { hint: expect.stringContaining('term_id') },
        },
      },
    });
    expect(fake.getLeaderboard).not.toHaveBeenCalled();
    expect(fake.getControlledTermsSupplemental).not.toHaveBeenCalled();
  });

  it('combines grade, annotation and paging notices on both surfaces', async () => {
    fake.getLeaderboard.mockResolvedValue({ total: 2, entries: entries(1) });
    const result = await runToolContract(inaturalistGetLeaderboard, {
      kind: 'identifiers',
      captive: true,
      term_id: [1, 999],
      term_value_id: [18],
      per_page: 1,
    });
    for (const surface of [result.structuredContent, result.content]) {
      const text = JSON.stringify(surface);
      expect(text).toContain('whose grade disagrees');
      expect(text).toContain('belongs to term_id 17');
      expect(text).toContain('term_id 999 is unlisted');
      expect(text).toContain('Raise page');
      expect(text).toContain('research');
    }
  });

  it('keeps the past-end hint when optional filters are empty', async () => {
    fake.getLeaderboard.mockResolvedValue({ total: 1, entries: [] });
    const result = await runToolContract(inaturalistGetLeaderboard, {
      kind: 'observers',
      page: 2,
      term_id: [],
      term_value_id: [],
      month: [],
      captive: true,
      quality_grade: ['casual'],
    });
    expect(fake.getControlledTermsSupplemental).not.toHaveBeenCalled();
    for (const surface of [result.structuredContent, result.content]) {
      const text = JSON.stringify(surface);
      expect(text).toContain('term_id, term_value_id, month were empty and ignored');
      expect(text).toContain('past the end');
      expect(text).not.toContain('whose grade disagrees');
      expect(text).not.toContain('Set captive');
    }
  });

  it('keeps results for unavailable vocabulary but propagates cancellation', async () => {
    fake.getLeaderboard.mockResolvedValue({ total: 1, entries: entries(1) });
    fake.getControlledTermsSupplemental.mockResolvedValueOnce(undefined);
    const input = inaturalistGetLeaderboard.input.parse({ kind: 'observers', term_id: [1] });
    const result = await runToolContract(inaturalistGetLeaderboard, input);
    expect(result.structuredContent).toMatchObject({
      entries: entries(1),
      notice: expect.stringContaining('not checked'),
    });
    expect(JSON.stringify(result.content)).toContain('not checked');
    const abort = new DOMException('Canceled', 'AbortError');
    fake.getControlledTermsSupplemental.mockRejectedValueOnce(abort);
    await expect(
      inaturalistGetLeaderboard.handler(
        input,
        createMockContext({ errors: inaturalistGetLeaderboard.errors }),
      ),
    ).rejects.toBe(abort);
  });
  it.each(['observers', 'identifiers'] as const)(
    'does not truncate an exactly full final %s page',
    async (kind) => {
      for (const page of [1, 2, 5]) {
        fake.getLeaderboard.mockResolvedValue({ total: page * 100, entries: entries(100) });
        const result = await runToolContract(inaturalistGetLeaderboard, {
          kind,
          page,
          per_page: 100,
        });
        expect(result.structuredContent).toMatchObject({ truncated: false, shown: 100 });
        expect(result.structuredContent).not.toHaveProperty('notice');
        expect(JSON.stringify(result.content)).not.toContain('Raise page');
      }
    },
  );
  it('keeps the default and accepts oversized per_page for clamping', () => {
    expect(inaturalistGetLeaderboard.input.parse({ kind: 'observers' }).per_page).toBe(25);
    expect(
      inaturalistGetLeaderboard.input.safeParse({ kind: 'observers', per_page: 500 }).success,
    ).toBe(true);
    expect(
      inaturalistGetLeaderboard.input.safeParse({ kind: 'observers', per_page: 501 }).success,
    ).toBe(true);
    expect(500).toBe(LEADERBOARD_WINDOW);
  });
});

describe('area validation', () => {
  it('rejects a partial bounding box', async () => {
    const ctx = createMockContext({ errors: inaturalistGetLeaderboard.errors });
    const input = inaturalistGetLeaderboard.input.parse({
      kind: 'observers',
      nelat: 47.7,
      nelng: -122.2,
    });

    await expect(inaturalistGetLeaderboard.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'invalid_geography' },
    });
    expect(fake.getLeaderboard).not.toHaveBeenCalled();
  });

  it('rejects an area given in two forms at once', async () => {
    const ctx = createMockContext({ errors: inaturalistGetLeaderboard.errors });
    const input = inaturalistGetLeaderboard.input.parse({
      kind: 'observers',
      place_id: 1,
      lat: 47.6,
      lng: -122.3,
      radius: 10,
    });

    await expect(inaturalistGetLeaderboard.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'invalid_geography' },
    });
  });
});

describe('ordered date range', () => {
  it('rejects d1 after d2 before any request, without a zero-hit notice', async () => {
    const args = { kind: 'observers' as const, d1: '2026-01-01', d2: '2025-01-01' };
    const ctx = createMockContext({ errors: inaturalistGetLeaderboard.errors });

    await expect(
      inaturalistGetLeaderboard.handler(inaturalistGetLeaderboard.input.parse(args), ctx),
    ).rejects.toMatchObject({ data: { reason: 'inverted_date_range' } });
    expect(fake.getLeaderboard).not.toHaveBeenCalled();
    expect(getEnrichment(ctx).notice).toBeUndefined();

    const result = await runToolContract(inaturalistGetLeaderboard, args);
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

describe('the 500-entry leaderboard window', () => {
  it('allows page × per_page exactly at 500', async () => {
    fake.getLeaderboard.mockResolvedValue({ total: 5000, entries: entries(10) });
    const ctx = createMockContext({ errors: inaturalistGetLeaderboard.errors });
    const input = inaturalistGetLeaderboard.input.parse({
      kind: 'observers',
      page: 5,
      per_page: 100,
    });

    await expect(inaturalistGetLeaderboard.handler(input, ctx)).resolves.toBeDefined();
    expect(fake.getLeaderboard).toHaveBeenCalledTimes(1);
  });

  it('rejects page × per_page exactly at 501, making no upstream call', async () => {
    // 3 × 167 = 501 crosses the window without exceeding the per-page cap.
    const ctx = createMockContext({ errors: inaturalistGetLeaderboard.errors });
    const input = inaturalistGetLeaderboard.input.parse({
      kind: 'observers',
      page: 3,
      per_page: 167,
    });

    await expect(inaturalistGetLeaderboard.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'leaderboard_window_exceeded' },
    });
    expect(fake.getLeaderboard).not.toHaveBeenCalled();
  });
});

describe('unknown_taxon_id passthrough from the service', () => {
  it('propagates the service-thrown unknown_taxon_id error unchanged', async () => {
    fake.getLeaderboard.mockRejectedValue(
      new McpError(
        JsonRpcErrorCode.ValidationError,
        'iNaturalist does not recognize that taxon_id.',
        {
          reason: 'unknown_taxon_id',
          retryable: false,
        },
      ),
    );
    const ctx = createMockContext({ errors: inaturalistGetLeaderboard.errors });
    const input = inaturalistGetLeaderboard.input.parse({
      kind: 'observers',
      taxon_id: 999_999_999,
    });

    await expect(inaturalistGetLeaderboard.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'unknown_taxon_id' },
    });
  });
});

describe('zero-hit and truncation enrichment', () => {
  it('returns an empty leaderboard with the zero-hit notice', async () => {
    fake.getLeaderboard.mockResolvedValue({ total: 0, entries: [] });
    const ctx = createMockContext({ errors: inaturalistGetLeaderboard.errors });
    const input = inaturalistGetLeaderboard.input.parse({ kind: 'identifiers' });

    const result = await inaturalistGetLeaderboard.handler(input, ctx);

    expect(result).toEqual({
      kind: 'identifiers',
      count_metric: 'identifications',
      total_results: 0,
      entries: [],
    });
    expect(getEnrichment(ctx).notice).toBe(
      'Nobody has made identifications matching those filters. Set quality_grade to include "needs_id". Set captive to null to include both wild and captive observations.',
    );
  });

  it('names no date range, area, or taxon_id the call did not supply', async () => {
    fake.getLeaderboard.mockResolvedValue({ total: 0, entries: [] });
    const ctx = createMockContext({ errors: inaturalistGetLeaderboard.errors });
    const input = inaturalistGetLeaderboard.input.parse({
      kind: 'observers',
      quality_grade: ['research', 'needs_id'],
    });

    await inaturalistGetLeaderboard.handler(input, ctx);

    expect(getEnrichment(ctx).notice).toBe(
      'Nobody has recorded observations matching those filters. Set captive to null to include both wild and captive observations.',
    );
  });

  it('names taxon_id only when it was supplied', async () => {
    fake.getLeaderboard.mockResolvedValue({ total: 0, entries: [] });
    const ctx = createMockContext({ errors: inaturalistGetLeaderboard.errors });
    const input = inaturalistGetLeaderboard.input.parse({
      kind: 'observers',
      taxon_id: 47126,
      quality_grade: ['research', 'needs_id'],
    });

    await inaturalistGetLeaderboard.handler(input, ctx);

    expect(getEnrichment(ctx).notice).toBe(
      'Nobody has recorded observations matching those filters. Drop taxon_id or confirm it with inaturalist_resolve_name. Set captive to null to include both wild and captive observations.',
    );
  });

  it('names every narrowing filter the call supplied, on both surfaces', async () => {
    fake.getLeaderboard.mockResolvedValue({ total: 0, entries: [] });

    const result = await runToolContract(inaturalistGetLeaderboard, {
      kind: 'observers',
      place_id: 14,
      taxon_id: 47126,
      d1: '2090-01-01',
    });

    expect(result.isError).toBeFalsy();
    const expected =
      'Nobody has recorded observations matching those filters. Widen or drop d1/d2, widen the area, drop taxon_id or confirm it with inaturalist_resolve_name, or set quality_grade to include "needs_id". Set captive to null to include both wild and captive observations.';
    expect(result.structuredContent).toMatchObject({ entries: [], notice: expected });
    const text = (result.content ?? [])
      .map((block) => ('text' in block ? block.text : ''))
      .join('');
    expect(text).toContain(expected);
  });

  it('says a page past the end is past the end, naming the last page, on both surfaces', async () => {
    fake.getLeaderboard.mockResolvedValue({ total: 30, entries: [] });

    const result = await runToolContract(inaturalistGetLeaderboard, {
      kind: 'observers',
      place_id: 14,
      page: 3,
      per_page: 25,
    });

    expect(result.isError).toBeFalsy();
    const expected =
      'Page 3 is past the end: 30 people match, so the last page holding results at per_page 25 is 2. Request page 2 or lower — the filters are not what emptied this page.';
    expect(result.structuredContent).toMatchObject({
      total_results: 30,
      entries: [],
      truncated: false,
      shown: 0,
      notice: expected,
    });
    const text = (result.content ?? [])
      .map((block) => ('text' in block ? block.text : ''))
      .join('');
    expect(text).toContain(expected);
    expect(text).not.toContain('Nobody has recorded');
  });

  it('does not call a page inside the reported range "past the end" when it comes back empty', async () => {
    // Inside the 500-entry window with 5,000 people matching, page 2 at 250
    // should carry entries; an empty one means the count ran ahead of the rows.
    fake.getLeaderboard.mockResolvedValue({ total: 5000, entries: [] });
    const ctx = createMockContext({ errors: inaturalistGetLeaderboard.errors });
    const input = inaturalistGetLeaderboard.input.parse({
      kind: 'identifiers',
      page: 2,
      per_page: 250,
    });

    await inaturalistGetLeaderboard.handler(input, ctx);

    expect(getEnrichment(ctx).notice).toBe(
      'Page 2 came back empty although 5000 people match — upstream’s count runs ahead of the rows it serves. Request an earlier page; the filters are not what emptied this page.',
    );
  });

  it('discloses truncation with "raise page" guidance when the next page is still reachable', async () => {
    fake.getLeaderboard.mockResolvedValue({ total: 500, entries: entries(25) });
    const ctx = createMockContext({ errors: inaturalistGetLeaderboard.errors });
    const input = inaturalistGetLeaderboard.input.parse({
      kind: 'observers',
      page: 1,
      per_page: 25,
    });

    await inaturalistGetLeaderboard.handler(input, ctx);

    const enrichment = getEnrichment(ctx);
    expect(enrichment.truncated).toBe(true);
    expect(enrichment.notice).toContain('Raise page to reach further down the ranking');
  });

  it('discloses truncation with "narrow the field" guidance once the next page would exceed the window', async () => {
    fake.getLeaderboard.mockResolvedValue({ total: 501, entries: entries(100) });
    const ctx = createMockContext({ errors: inaturalistGetLeaderboard.errors });
    const input = inaturalistGetLeaderboard.input.parse({
      kind: 'observers',
      page: 5,
      per_page: 100,
    });

    await inaturalistGetLeaderboard.handler(input, ctx);

    const enrichment = getEnrichment(ctx);
    expect(enrichment.truncated).toBe(true);
    expect(enrichment.notice).toContain('This page ends at the 500-entry ceiling');
  });

  it('carries the zero-result disclosure through the effective-output parse, on both surfaces', async () => {
    // getEnrichment reads an unvalidated accumulator, so only the result builder
    // — which parses output.extend(enrichment) — catches a required enrichment
    // field the handler never wrote.
    fake.getLeaderboard.mockResolvedValue({ total: 0, entries: [] });

    const result = await runToolContract(inaturalistGetLeaderboard, { kind: 'identifiers' });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      entries: [],
      truncated: false,
      shown: 0,
      cap: 25,
      notice:
        'Nobody has made identifications matching those filters. Set quality_grade to include "needs_id". Set captive to null to include both wild and captive observations.',
    });
    const text = (result.content ?? [])
      .map((block) => ('text' in block ? block.text : ''))
      .join('');
    expect(text).toContain(
      'Nobody has made identifications matching those filters. Set quality_grade to include "needs_id". Set captive to null to include both wild and captive observations.',
    );
  });

  it('reports truncated: false on a partial page that never reached per_page', async () => {
    fake.getLeaderboard.mockResolvedValue({ total: 3, entries: entries(3) });
    const ctx = createMockContext({ errors: inaturalistGetLeaderboard.errors });
    const input = inaturalistGetLeaderboard.input.parse({ kind: 'observers', per_page: 25 });

    await inaturalistGetLeaderboard.handler(input, ctx);

    expect(getEnrichment(ctx)).toMatchObject({ truncated: false, shown: 3, cap: 25 });
  });

  it('echoes the applied quality_grade default', async () => {
    fake.getLeaderboard.mockResolvedValue({ total: 1, entries: entries(1) });
    const ctx = createMockContext({ errors: inaturalistGetLeaderboard.errors });
    const input = inaturalistGetLeaderboard.input.parse({ kind: 'observers' });

    await inaturalistGetLeaderboard.handler(input, ctx);

    expect(getEnrichment(ctx).applied_filters).toEqual({
      quality_grade: ['research'],
      captive: false,
    });
  });
});

describe('observer and project scope', () => {
  it('scopes the observers arm to the observer’s own row on both surfaces', async () => {
    fake.getLeaderboard.mockResolvedValue({
      total: 1,
      entries: [{ rank: 1, login: 'kueda', count: 5, species_count: 3 }],
    });
    const result = await runToolContract(inaturalistGetLeaderboard, {
      kind: 'observers',
      user_id: 1,
    });
    expect(fake.getLeaderboard.mock.calls[0]?.slice(0, 2)).toEqual([
      'observers',
      expect.objectContaining({ user_id: 1 }),
    ]);
    expect(result.structuredContent).toMatchObject({
      count_metric: 'observations',
      entries: [{ rank: 1, login: 'kueda', count: 5, species_count: 3 }],
    });
    expect(JSON.stringify(result.content)).toContain('5 observations · 3 species_count');
  });
  it('keeps past-end guidance about paging with observer/project filters', async () => {
    fake.getLeaderboard.mockResolvedValue({ total: 1, entries: [] });
    const result = await runToolContract(inaturalistGetLeaderboard, {
      kind: 'identifiers',
      page: 2,
      user_id: 1,
      project_id: 185897,
    });
    expect(result.structuredContent).toMatchObject({
      truncated: false,
      shown: 0,
      notice: expect.stringContaining('Page 2 is past the end'),
    });
    const text = (result.content ?? [])
      .map((block) => ('text' in block ? block.text : ''))
      .join('');
    expect(text).toContain('the filters are not what emptied this page');
    expect(text).not.toContain('Drop user_id');
  });
  it('forwards observer login and project while preserving both output surfaces', async () => {
    fake.getLeaderboard.mockResolvedValue({
      total: 1,
      entries: [{ rank: 1, login: 'identifier', count: 7 }],
    });
    const result = await runToolContract(inaturalistGetLeaderboard, {
      kind: 'identifiers',
      user_login: 'kueda',
      project_id: 185897,
    });
    expect(result.isError).toBeFalsy();
    expect(fake.getLeaderboard.mock.calls[0]?.[1]).toMatchObject({
      user_login: 'kueda',
      project_id: 185897,
    });
    expect(result.structuredContent).toMatchObject({
      entries: [{ rank: 1, login: 'identifier', count: 7 }],
      count_metric: 'identifications',
    });
    expect(JSON.stringify(result.content)).toContain('7 identifications');
  });
  it('rejects conflicting observers before requesting with recovery on both surfaces', async () => {
    const result = await runToolContract(inaturalistGetLeaderboard, {
      kind: 'identifiers',
      user_id: 1,
      user_login: 'kueda',
    });
    expect(result.structuredContent).toMatchObject({
      error: {
        data: {
          reason: 'conflicting_observer',
          recovery: { hint: expect.stringContaining('user_id or user_login') },
        },
      },
    });
    expect(JSON.stringify(result.content)).toContain('user_id or user_login');
    expect(fake.getLeaderboard).not.toHaveBeenCalled();
  });
  it('treats a blank login as absent beside a numeric observer', async () => {
    fake.getLeaderboard.mockResolvedValue({ total: 0, entries: [] });
    const result = await runToolContract(inaturalistGetLeaderboard, {
      kind: 'identifiers',
      user_id: 1,
      user_login: '',
    });
    expect(result.isError).toBeFalsy();
    expect(fake.getLeaderboard.mock.calls[0]?.[1]).toMatchObject({
      user_id: 1,
      user_login: undefined,
    });
  });
  it.each(['unknown_user', 'unknown_project_id'] as const)(
    'declares %s recovery on both surfaces',
    async (reason) => {
      fake.getLeaderboard.mockRejectedValue(
        new McpError(JsonRpcErrorCode.ValidationError, 'Unknown upstream filter.', { reason }),
      );
      const result = await runToolContract(inaturalistGetLeaderboard, {
        kind: 'identifiers',
        user_id: 1,
        project_id: 185897,
      });
      expect(result.structuredContent).toMatchObject({
        error: {
          data: { reason, recovery: { hint: expect.stringContaining('inaturalist_resolve_name') } },
        },
      });
      expect(JSON.stringify(result.content)).toContain('inaturalist_resolve_name');
    },
  );
  it('names supplied observer and project filters when no records match on both surfaces', async () => {
    fake.getLeaderboard.mockResolvedValue({ total: 0, entries: [] });
    const result = await runToolContract(inaturalistGetLeaderboard, {
      kind: 'identifiers',
      user_id: 1,
      project_id: 185897,
    });
    expect(result.isError).toBeFalsy();
    const notice = String((result.structuredContent as { notice?: string }).notice);
    expect(notice).toContain('user_id');
    expect(notice).toContain('project_id');
    expect(
      (result.content ?? []).map((block) => ('text' in block ? block.text : '')).join(''),
    ).toContain(notice);
  });
});

/**
 * The widening guidance is shared with species counts, which gained filters the
 * leaderboard does not take. Every input the leaderboard accepts keeps its notice.
 */
describe('notices across every accepted filter', () => {
  it.each([
    [
      {
        kind: 'observers',
        place_id: 1,
        user_login: 'kueda',
        project_id: 5,
        taxon_id: 3,
        d1: '2020-01-01',
        d2: '2020-12-31',
        quality_grade: ['casual'],
      },
      0,
      'Nobody has recorded observations matching those filters. Widen or drop d1/d2, widen the area, drop taxon_id or confirm it with inaturalist_resolve_name, drop user_login or confirm the observer with inaturalist_resolve_name, drop project_id or confirm it with inaturalist_resolve_name, or set quality_grade to include "needs_id". Set captive to null to include both wild and captive observations.',
    ],
    [
      {
        kind: 'identifiers',
        lat: 47.6,
        lng: -122.3,
        radius: 20041,
        user_id: 1,
        quality_grade: ['needs_id'],
        per_page: 501,
      },
      0,
      'per_page 501 was clamped to 500. radius 20041 was clamped to 20040. Nobody has made identifications matching those filters. Widen the area, or drop user_id or confirm the observer with inaturalist_resolve_name. Set captive to null to include both wild and captive observations.',
    ],
    [
      {
        kind: 'observers',
        nelat: 48,
        nelng: -122,
        swlat: 47,
        swlng: -123,
        d2: '1800-01-01',
        quality_grade: ['research', 'needs_id'],
      },
      0,
      'Nobody has recorded observations matching those filters. Widen or drop d1/d2, or widen the area. Set captive to null to include both wild and captive observations.',
    ],
    [
      { kind: 'identifiers', quality_grade: ['research', 'casual'] },
      0,
      'Nobody has made identifications matching those filters. Set quality_grade to include "needs_id". Set captive to null to include both wild and captive observations.',
    ],
    [
      { kind: 'observers', taxon_id: 3, page: 3, per_page: 10 },
      15,
      'Page 3 is past the end: 15 people match, so the last page holding results at per_page 10 is 2. Request page 2 or lower — the filters are not what emptied this page.',
    ],
  ] satisfies [z.input<typeof inaturalistGetLeaderboard.input>, number, string][])(
    'keeps the notice for %j on both surfaces',
    async (input, total, expected) => {
      fake.getLeaderboard.mockResolvedValue({ total, entries: [] });
      const result = await runToolContract(inaturalistGetLeaderboard, input);
      expect(result.isError).toBeFalsy();
      expect((result.structuredContent as { notice?: string }).notice).toBe(expected);
      expect(JSON.stringify(result.content)).toContain(JSON.stringify(expected).slice(1, -1));
    },
  );
});

describe('format()', () => {
  it('renders the header and each entry, with the species clause only on the observers arm', () => {
    const result = {
      kind: 'observers' as const,
      count_metric: 'observations' as const,
      total_results: 50_000,
      entries: [
        leaderboardEntry({ rank: 1, login: 'top_observer', count: 500, species_count: 120 }),
      ],
    };
    const [block] = inaturalistGetLeaderboard.format?.(result) ?? [];
    const text = block && 'text' in block ? block.text : '';

    expect(text).toContain(
      '**kind:** observers · **count_metric:** observations · **total_results:** 50000',
    );
    expect(text).toContain('1. **top_observer** — 500 observations · 120 species_count');
  });

  it('omits the species clause on the identifiers arm', () => {
    const result = {
      kind: 'identifiers' as const,
      count_metric: 'identifications' as const,
      total_results: 10,
      entries: [{ rank: 1, login: 'top_identifier', count: 30 }],
    };
    const [block] = inaturalistGetLeaderboard.format?.(result) ?? [];
    const text = block && 'text' in block ? block.text : '';

    expect(text).toContain('1. **top_identifier** — 30 identifications');
    expect(text).not.toContain('species_count');
  });

  it('renders "login not published" for a null login', () => {
    const result = {
      kind: 'observers' as const,
      count_metric: 'observations' as const,
      total_results: 1,
      entries: [{ rank: 1, login: null, count: 5 }],
    };
    const [block] = inaturalistGetLeaderboard.format?.(result) ?? [];
    const text = block && 'text' in block ? block.text : '';

    expect(text).toContain('1. **login not published** — 5 observations');
  });

  it('does not let a member login forge a heading', () => {
    const FORGERY = '## Forged heading';
    const result = {
      kind: 'observers' as const,
      count_metric: 'observations' as const,
      total_results: 1,
      entries: [{ rank: 1, login: `someone\n${FORGERY}`, count: 5 }],
    };
    const [block] = inaturalistGetLeaderboard.format?.(result) ?? [];
    const text = block && 'text' in block ? block.text : '';

    expect(text.split(/\r\n|[\r\n]/).filter((line) => line.startsWith(FORGERY))).toEqual([]);
  });
});
