/**
 * @fileoverview Tests for inaturalist_get_histogram — area validation, the
 * unknown_taxon_id passthrough, the annotation and iconic-group filters, the
 * every-bucket-zero notice, and format().
 * @module tests/mcp-server/tools/definitions/inaturalist-get-histogram.tool.test
 */

import { deepStrictEqual } from 'node:assert/strict';
import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { validateDefinitions } from '@cyanheads/mcp-ts-core/linter';
import {
  createFetchMock,
  createMockContext,
  getEnrichment,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inaturalistGetHistogram } from '@/mcp-server/tools/definitions/inaturalist-get-histogram.tool.js';
import {
  getINaturalistService,
  INaturalistService,
} from '@/services/inaturalist/inaturalist-service.js';
import type { QualityGrade } from '@/services/inaturalist/vocabularies.js';
import {
  asService,
  createFakeService,
  resetFakeService,
} from '../../../helpers/fake-inaturalist-service.js';
import { markdownNodes, markdownText } from '../../../helpers/rendering-commonmark.js';

vi.mock('@/services/inaturalist/inaturalist-service.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/services/inaturalist/inaturalist-service.js')>();
  return { ...actual, getINaturalistService: vi.fn() };
});

const fake = createFakeService();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-01T01:00:00Z'));
  resetFakeService(fake);
  vi.mocked(getINaturalistService).mockReturnValue(asService(fake));
});

afterEach(() => vi.useRealTimers());

function zeroNotice(result: Awaited<ReturnType<typeof runToolContract>>): string {
  const { notice } = z
    .object({ total: z.literal(0), notice: z.string() })
    .parse(result.structuredContent);
  expect(result.content).toContainEqual({ type: 'text', text: expect.stringContaining(notice) });
  return notice;
}

describe('absolute date windows', () => {
  it.each([
    [{ interval: 'hour', d1: '2020-01-24' }, 'observation-date d1/d2 2020-01-24…any end'],
    [
      { interval: 'day', date_field: 'created', created_d1: '2020-01-24' },
      'upload-date created_d1/created_d2 2020-01-24…any end',
    ],
    [
      { interval: 'month_of_year', d2: '2020-01-31' },
      'observation-date d1/d2 any start…2020-01-31',
    ],
    [{ interval: 'week_of_year', d2: '2020-01-31' }, 'observation-date d1/d2 any start…2020-01-31'],
  ] as const)('keeps supplied-only zero guidance for %j', async (args, bounds) => {
    fake.getHistogram.mockResolvedValue([]);
    const result = await runToolContract(inaturalistGetHistogram, args);
    const notice = `Every bucket is zero — no records match the combined filters. The supplied ${bounds} may narrow the intersection; widen or drop those bounds. Relax quality_grade.`;
    expect(result.structuredContent).toMatchObject({ total: 0, notice });
    expect(JSON.stringify(result.content)).toContain(notice);
  });

  it.each([
    ['year', '1926-11-01'],
    ['month', '1926-11-01'],
    ['week', '2016-11-01'],
    ['day', '2025-11-01'],
    ['hour', '2026-10-25'],
  ] as const)(
    'defaults %s to a disclosed UTC calendar start without adding an upper bound',
    async (interval, start) => {
      fake.getHistogram.mockResolvedValue([]);
      const result = await runToolContract(inaturalistGetHistogram, { interval });
      expect(result.isError).toBeFalsy();
      expect(fake.getHistogram.mock.calls[0]?.[0]).toMatchObject({ d1: start, d2: undefined });
      expect(result.structuredContent).toMatchObject({
        applied_filters: { window_start: start },
        total: 0,
        notice: expect.stringContaining(`generated d1=${start}`),
      });
      const text = JSON.stringify(result.content);
      expect(text).toContain(`window_start ${start}`);
      expect(text).toContain(`generated d1=${start}`);
      expect(text).toContain('match the histogram window and other filters');
      expect(text).not.toContain('The supplied observation-date');
      const guidance = 'Try an earlier d1 or a seasonal interval';
      expect(result.structuredContent).toMatchObject({ notice: expect.stringContaining(guidance) });
      expect(text).toContain(guidance);
    },
  );

  it.each(['year', 'month', 'week', 'day', 'hour'] as const)(
    'leads with the generated upload window remedy for %s alongside both upper bounds',
    async (interval) => {
      fake.getHistogram.mockResolvedValue([{ key: '2020-01-31', count: 0 }]);
      const result = await runToolContract(inaturalistGetHistogram, {
        interval,
        date_field: 'created',
        created_d2: '2020-01-31',
        d2: '2019-12-31',
        user_id: 1,
        project_id: 185897,
      });
      const notice = zeroNotice(result);
      expect(notice).toMatch(/^Try an earlier created_d1 or a seasonal interval/);
      expect(notice).toContain('observation-date d2=2019-12-31');
      expect(notice).toContain('upload-date created_d2=2020-01-31');
      expect(notice).not.toContain('any start');
      expect(notice).toContain('widen or drop those bounds');
      expect(notice).toContain('Drop the observer filter');
      expect(notice).toContain('Drop project_id');
    },
  );

  it('leads with the observation window before date, taxon, area and grade remedies', async () => {
    fake.getHistogram.mockResolvedValue([]);
    const result = await runToolContract(inaturalistGetHistogram, {
      interval: 'hour',
      taxon_id: 6317,
      place_id: 129928,
      d2: '2020-01-31',
      created_d1: '2024-02-02',
    });
    const notice = zeroNotice(result);
    expect(notice).toMatch(/^Try an earlier d1 or a seasonal interval/);
    expect(notice).toContain('generated d1=2020-01-24');
    expect(notice).toContain('observation-date d2=2020-01-31');
    expect(notice).toContain('upload-date created_d1/created_d2 2024-02-02…any end');
    expect(notice).not.toContain('any start');
    expect(notice).toContain('Confirm the taxon with inaturalist_resolve_name');
    expect(notice).toContain('widen the area');
    expect(notice).toContain('add "needs_id" to quality_grade');
  });

  it('keeps the combined window and other filters in view without supplied dates', async () => {
    fake.getHistogram.mockResolvedValue([]);
    const result = await runToolContract(inaturalistGetHistogram, {
      interval: 'day',
      term_id: [1],
      iconic_taxa: ['Aves'],
      captive: true,
    });
    const notice = zeroNotice(result);
    expect(notice).toMatch(/^Try an earlier d1 or a seasonal interval/);
    expect(notice).toContain('Captive and cultivated records');
    expect(notice).toContain('match the histogram window and other filters');
    expect(notice).toContain('the annotation filter and iconic_taxa Aves');
    expect(notice).toContain(
      'Check term_id with inaturalist_list_reference topic controlled_terms, or drop the annotation filter.',
    );
    expect(notice).not.toContain('term_value_id');
    expect(notice).toContain('Drop iconic_taxa');
  });

  it('offers a seasonal interval alone at the earliest supported start', async () => {
    fake.getHistogram.mockResolvedValue([]);
    const result = await runToolContract(inaturalistGetHistogram, {
      interval: 'year',
      d2: '0099-12-31',
    });
    const notice = zeroNotice(result);
    expect(notice).toMatch(/^Try a seasonal interval/);
    expect(notice).not.toContain('earlier');
  });

  it.each([
    ['day', '2024-02-29', '2023-02-28'],
    ['week', '2024-02-29', '2014-02-28'],
    ['year', '2000-02-29', '1900-02-28'],
    ['month', '2400-02-29', '2300-02-28'],
    ['hour', '2024-03-01', '2024-02-23'],
    ['hour', '2024-01-03', '2023-12-27'],
    ['day', '0099-05-06', '0098-05-06'],
    ['day', '0001-02-28', '0000-02-28'],
    ['day', '0000-06-01', '0000-01-01'],
    ['year', '0099-12-31', '0000-01-01'],
    ['hour', '0000-01-03', '0000-01-01'],
  ] as const)(
    'subtracts %s calendar units from %s without overflow or rejection',
    async (interval, end, start) => {
      fake.getHistogram.mockResolvedValue([]);
      const result = await runToolContract(inaturalistGetHistogram, { interval, d2: end });
      expect(result.isError).toBeFalsy();
      expect(fake.getHistogram.mock.calls[0]?.[0]).toMatchObject({ d1: start, d2: end });
      expect(result.structuredContent).toMatchObject({ applied_filters: { window_start: start } });
      expect(JSON.stringify(result.content)).toContain(`window_start ${start}`);
    },
  );

  it.each(['observed', 'created'] as const)(
    'uses only the %s family as the anchor and preserves other filters',
    async (date_field) => {
      fake.getHistogram.mockResolvedValue([{ key: '2020-01-03', count: 4 }]);
      const bounds =
        date_field === 'created'
          ? { d1: '2010-01-01', d2: '2010-12-31', created_d2: '2020-01-02' }
          : { d2: '2020-01-02', created_d1: '2010-01-01', created_d2: '2010-12-31' };
      const result = await runToolContract(inaturalistGetHistogram, {
        interval: 'day',
        date_field,
        ...bounds,
        user_id: 1,
        project_id: 185897,
      });
      expect(result.isError).toBeFalsy();
      expect(fake.getHistogram.mock.calls[0]?.[0]).toMatchObject({
        ...bounds,
        [date_field === 'created' ? 'created_d1' : 'd1']: '2019-01-02',
        user_id: 1,
        project_id: 185897,
      });
      expect(result.structuredContent).toMatchObject({
        applied_filters: { window_start: '2019-01-02' },
        buckets: [{ key: '2020-01-03', count: 4 }],
      });
      expect(JSON.stringify(result.content)).toContain('2020-01-03');
    },
  );

  it.each(['observed', 'created'] as const)(
    'echoes an explicit %s start without a generated-start notice',
    async (date_field) => {
      fake.getHistogram.mockResolvedValue([{ key: '0000-01-01', count: 1 }]);
      const field = date_field === 'created' ? 'created_d1' : 'd1';
      const result = await runToolContract(inaturalistGetHistogram, {
        interval: 'year',
        date_field,
        [field]: '0000-01-01',
      });
      expect(result.isError).toBeFalsy();
      expect(fake.getHistogram.mock.calls[0]?.[0]).toMatchObject({ [field]: '0000-01-01' });
      expect(result.structuredContent).toMatchObject({
        applied_filters: { window_start: '0000-01-01' },
      });
      expect(result.structuredContent).not.toHaveProperty('notice');
      expect(JSON.stringify(result.content)).toContain('window_start 0000-01-01');
      expect(JSON.stringify(result.content)).not.toContain('generated');
    },
  );

  it.each(['month_of_year', 'week_of_year'] as const)(
    'leaves %s seasonal bounds and enrichment unchanged',
    async (interval) => {
      fake.getHistogram.mockResolvedValue([{ key: '1', count: 2 }]);
      const result = await runToolContract(inaturalistGetHistogram, {
        interval,
        created_d2: '2020-01-02',
      });
      expect(result.isError).toBeFalsy();
      expect(fake.getHistogram.mock.calls[0]?.[0]).toMatchObject({
        d1: undefined,
        created_d2: '2020-01-02',
      });
      expect(fake.getHistogram.mock.calls[0]?.[0]).not.toHaveProperty('created_d1');
      expect(result.structuredContent).not.toHaveProperty('applied_filters.window_start');
      expect(result.structuredContent).not.toHaveProperty('notice');
      expect(JSON.stringify(result.content)).not.toContain('window_start');
    },
  );

  it('treats a blank selected lower bound as unset and preserves supplied-bound zero guidance', async () => {
    fake.getHistogram.mockResolvedValue([]);
    const result = await runToolContract(inaturalistGetHistogram, {
      interval: 'day',
      date_field: 'created',
      created_d1: '',
      created_d2: '2020-12-31',
      d1: '2010-01-01',
    });
    expect(result.isError).toBeFalsy();
    expect(fake.getHistogram.mock.calls[0]?.[0]).toMatchObject({
      created_d1: '2019-12-31',
      d1: '2010-01-01',
    });
    const notice = String((result.structuredContent as { notice?: string }).notice);
    expect(notice).toContain('generated created_d1=2019-12-31');
    expect(notice).toContain('supplied observation-date d1/d2 2010-01-01…any end');
    expect(notice).toContain('upload-date created_d2=2020-12-31');
    expect(notice).not.toContain('any start');
    expect(JSON.stringify(result.content)).toContain(notice);
  });

  it.each([
    { interval: 'day', d1: '2020-02-30' },
    { interval: 'hour', date_field: 'created', created_d1: '2020-01-01T01:00:00Z' },
  ])('rejects malformed dates on both surfaces before requesting: %j', async (args) => {
    const result = await Reflect.apply(runToolContract, undefined, [inaturalistGetHistogram, args]);
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'invalid_arguments' } },
    });
    expect(JSON.stringify(result.content)).toContain('invalid_arguments');
    expect(fake.getHistogram).not.toHaveBeenCalled();
  });

  it('anchors the generated observation start to a historical upper bound on both surfaces', async () => {
    fake.getHistogram.mockResolvedValue([{ key: '2019-12-31', count: 2 }]);
    const result = await runToolContract(inaturalistGetHistogram, {
      interval: 'day',
      d2: '2020-12-31',
    });
    expect(result.isError).toBeFalsy();
    expect(fake.getHistogram.mock.calls[0]?.[0]).toMatchObject({
      d1: '2019-12-31',
      d2: '2020-12-31',
    });
    expect(result.structuredContent).toMatchObject({
      total: 2,
      applied_filters: { window_start: '2019-12-31' },
      notice: expect.stringContaining('d1=2019-12-31'),
    });
    expect(JSON.stringify(result.content)).toContain('window_start');
    expect(JSON.stringify(result.content)).toContain('d1=2019-12-31');
    const disclosure =
      "Using generated d1=2019-12-31 as the histogram window start. total sums this window's upstream buckets, including any not shown.";
    expect(result.structuredContent).toMatchObject({ notice: disclosure });
    expect(JSON.stringify(result.content)).toContain(disclosure);
  });

  it('sends the generated upload start through the real service allowlist beside observation bounds', async () => {
    const http = createFetchMock([
      {
        match: /api\.inaturalist\.org\/v1\/observations\/histogram\?/,
        respond: () => Response.json({ results: { day: { '2020-01-03': 2 } } }),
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
      const result = await runToolContract(inaturalistGetHistogram, {
        interval: 'day',
        date_field: 'created',
        d1: '2010-01-01',
        d2: '2021-12-31',
        created_d2: '2020-01-02',
        user_id: 1,
        project_id: 185897,
      });
      expect(result.isError).toBeFalsy();
      expect(http.calls).toHaveLength(1);
      const query = new URL(http.calls[0]!.request.url).searchParams;
      expect(Object.fromEntries(query)).toMatchObject({
        d1: '2010-01-01',
        d2: '2021-12-31',
        created_d1: '2019-01-02',
        created_d2: '2020-01-02',
        user_id: '1',
        project_id: '185897',
      });
      expect(result.structuredContent).toMatchObject({
        applied_filters: { window_start: '2019-01-02' },
        buckets: [{ key: '2020-01-03', count: 2 }],
        total: 2,
      });
      expect(JSON.stringify(result.content)).toContain('| 2020-01-03 | 2 |');
    } finally {
      http.restore();
    }
  });

  it('returns a full 25,000-bucket range without truncation', async () => {
    fake.getHistogram.mockResolvedValue(
      Array.from({ length: 25_000 }, (_, i) => ({
        key: new Date(Date.UTC(1950, 0, i + 1)).toISOString().slice(0, 10),
        count: 1,
      })),
    );
    const result = await runToolContract(inaturalistGetHistogram, {
      interval: 'day',
      d1: '1950-01-01',
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      total: 25_000,
      shown: 25_000,
      truncated: false,
    });
    expect(JSON.stringify(result.content)).toContain('| 2018-06-12 | 1 |');
  });
});

describe('area validation', () => {
  it('rejects a partial coordinate triple', async () => {
    const ctx = createMockContext({ errors: inaturalistGetHistogram.errors });
    const input = inaturalistGetHistogram.input.parse({ lat: 47.6, radius: 10 });

    await expect(inaturalistGetHistogram.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'invalid_geography' },
    });
    expect(fake.getHistogram).not.toHaveBeenCalled();
  });

  it('rejects an area given in two forms at once', async () => {
    const ctx = createMockContext({ errors: inaturalistGetHistogram.errors });
    const input = inaturalistGetHistogram.input.parse({
      place_id: 1,
      nelat: 47.7,
      nelng: -122.2,
      swlat: 47.5,
      swlng: -122.4,
    });

    await expect(inaturalistGetHistogram.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'invalid_geography' },
    });
  });

  it('rejects an incomplete bounding box', async () => {
    const ctx = createMockContext({ errors: inaturalistGetHistogram.errors });
    const input = inaturalistGetHistogram.input.parse({ nelat: 47.7, swlat: 47.5, swlng: -122.4 });

    await expect(inaturalistGetHistogram.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'invalid_geography' },
    });
  });
});

describe('ordered date range', () => {
  it('preserves independent date families and complete UTC buckets for absolute intervals', async () => {
    fake.getHistogram.mockResolvedValue([{ key: '2020-05-02T00:00:00Z', count: 3 }]);
    const result = await runToolContract(inaturalistGetHistogram, {
      interval: 'hour',
      date_field: 'created',
      d1: '2019-01-01',
      d2: '2021-01-01',
      created_d1: '2020-05-01',
      created_d2: '2020-05-01',
    });
    expect(result.isError).toBeFalsy();
    expect(fake.getHistogram.mock.calls[0]?.[0]).toMatchObject({
      d1: '2019-01-01',
      d2: '2021-01-01',
      created_d1: '2020-05-01',
      created_d2: '2020-05-01',
    });
    expect(result.structuredContent).toMatchObject({
      buckets: [{ key: '2020-05-02T00:00:00Z', count: 3 }],
      total: 3,
    });
    expect(JSON.stringify(result.content)).toContain('| 2020-05-02T00:00:00Z | 3 |');
  });

  it('validates and forwards upload bounds without clipping upstream keys', async () => {
    fake.getHistogram.mockResolvedValue([{ key: '2020-05-02', count: 3 }]);
    const result = await runToolContract(inaturalistGetHistogram, {
      date_field: 'created',
      created_d1: '2020-05-01',
      created_d2: '2020-05-01',
    });
    expect(result.isError).toBeFalsy();
    expect(fake.getHistogram.mock.calls[0]?.[0]).toMatchObject({
      created_d1: '2020-05-01',
      created_d2: '2020-05-01',
    });
    expect(result.structuredContent).toMatchObject({
      buckets: [{ key: '2020-05-02', count: 3 }],
      total: 3,
    });
    expect(JSON.stringify(result.content)).toContain('2020-05-02');
    expect(inaturalistGetHistogram.input.safeParse({ created_d1: '2026-02-30' }).success).toBe(
      false,
    );
    expect(inaturalistGetHistogram.input.parse({ created_d1: '' }).created_d1).toBeUndefined();
  });
  it('rejects inverted upload bounds before requesting', async () => {
    const result = await runToolContract(inaturalistGetHistogram, {
      created_d1: '2021-01-01',
      created_d2: '2020-01-01',
    });
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'inverted_date_range' } },
    });
    expect(fake.getHistogram).not.toHaveBeenCalled();
  });
  it('composes ignored empty filters with honest supplied-bound guidance', async () => {
    fake.getHistogram.mockResolvedValue([]);
    const result = await runToolContract(inaturalistGetHistogram, {
      d1: '2020-01-01',
      created_d2: '2021-01-01',
      term_id: [],
      iconic_taxa: [],
    });
    expect(result.isError).toBeFalsy();
    const notice = String((result.structuredContent as { notice?: string }).notice);
    for (const word of ['term_id', 'iconic_taxa', 'd1/d2', 'created_d1/created_d2', 'may'])
      expect(notice).toContain(word);
    expect(notice).not.toContain('fall in');
    expect(JSON.stringify(result.content)).toContain(notice);
  });
  it('rejects d1 after d2 before any request, without a zero-hit notice', async () => {
    const args = { place_id: 14, taxon_id: 47126, d1: '2026-01-01', d2: '2025-01-01' };
    const ctx = createMockContext({ errors: inaturalistGetHistogram.errors });

    await expect(
      inaturalistGetHistogram.handler(inaturalistGetHistogram.input.parse(args), ctx),
    ).rejects.toMatchObject({ data: { reason: 'inverted_date_range' } });
    expect(fake.getHistogram).not.toHaveBeenCalled();
    expect(getEnrichment(ctx).notice).toBeUndefined();

    const result = await runToolContract(inaturalistGetHistogram, args);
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
    fake.getHistogram.mockRejectedValue(
      new McpError(
        JsonRpcErrorCode.ValidationError,
        'iNaturalist does not recognize that taxon_id.',
        {
          reason: 'unknown_taxon_id',
          retryable: false,
        },
      ),
    );
    const ctx = createMockContext({ errors: inaturalistGetHistogram.errors });
    const input = inaturalistGetHistogram.input.parse({ taxon_id: 999_999_999 });

    await expect(inaturalistGetHistogram.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'unknown_taxon_id' },
    });
  });
});

describe('zero-hit notice', () => {
  it('fires only when every bucket is zero', async () => {
    fake.getHistogram.mockResolvedValue([
      { key: '1', count: 0 },
      { key: '2', count: 0 },
    ]);
    const ctx = createMockContext({ errors: inaturalistGetHistogram.errors });
    const input = inaturalistGetHistogram.input.parse({});

    const result = await inaturalistGetHistogram.handler(input, ctx);

    expect(result.total).toBe(0);
    expect(getEnrichment(ctx).notice).toBe(
      'Every bucket is zero — no records match these filters. Relax quality_grade.',
    );
  });

  it('drops the taxon wording when taxon_id was omitted', async () => {
    fake.getHistogram.mockResolvedValue([{ key: '1', count: 0 }]);
    const ctx = createMockContext({ errors: inaturalistGetHistogram.errors });
    const input = inaturalistGetHistogram.input.parse({ place_id: 14 });

    await inaturalistGetHistogram.handler(input, ctx);

    expect(getEnrichment(ctx).notice).toBe(
      'Every bucket is zero — no records in that area match these filters. Widen the area, or relax quality_grade.',
    );
  });

  it('keeps the taxon wording when taxon_id was set and no date range was given', async () => {
    fake.getHistogram.mockResolvedValue([{ key: '1', count: 0 }]);
    const ctx = createMockContext({ errors: inaturalistGetHistogram.errors });
    const input = inaturalistGetHistogram.input.parse({ place_id: 14, taxon_id: 47126 });

    await inaturalistGetHistogram.handler(input, ctx);

    expect(getEnrichment(ctx).notice).toBe(
      'Every bucket is zero — no records of this taxon in that area match these filters. Confirm the taxon with inaturalist_resolve_name, widen the area, or add "needs_id" to quality_grade.',
    );
  });

  it('drops the area clauses when a taxon was given without an area', async () => {
    fake.getHistogram.mockResolvedValue([{ key: '1', count: 0 }]);
    const ctx = createMockContext({ errors: inaturalistGetHistogram.errors });
    const input = inaturalistGetHistogram.input.parse({ taxon_id: 47126 });

    await inaturalistGetHistogram.handler(input, ctx);

    expect(getEnrichment(ctx).notice).toBe(
      'Every bucket is zero — no records of this taxon match these filters. Confirm the taxon with inaturalist_resolve_name, or add "needs_id" to quality_grade.',
    );
  });

  it('words an empty taxon histogram as no matching records, on both surfaces', async () => {
    // 135056 held 32 casual records when this was probed, all outside the default cohort.
    fake.getHistogram.mockResolvedValue(
      Array.from({ length: 12 }, (_, i) => ({ key: String(i + 1), count: 0 })),
    );
    const result = await runToolContract(inaturalistGetHistogram, { taxon_id: 135056 });
    const notice = (result.structuredContent as { notice: string }).notice;
    expect(notice).not.toContain('has no records');
    expect(notice).toContain('no records of this taxon match these filters');
    expect(notice).toContain('add "needs_id" to quality_grade');
    expect(JSON.stringify(result.content)).toContain(
      'no records of this taxon match these filters',
    );
  });

  it('offers needs_id on the taxon branch only when research grade alone was searched', async () => {
    fake.getHistogram.mockResolvedValue([{ key: '1', count: 0 }]);
    for (const quality_grade of [['research', 'needs_id'], ['casual']] satisfies QualityGrade[][]) {
      const result = await runToolContract(inaturalistGetHistogram, {
        taxon_id: 135056,
        quality_grade,
      });
      expect((result.structuredContent as { notice: string }).notice).toBe(
        'Every bucket is zero — no records of this taxon match these filters. Confirm the taxon with inaturalist_resolve_name.',
      );
    }
  });

  it('names the date range when d1 or d2 was set, on both surfaces', async () => {
    fake.getHistogram.mockResolvedValue(
      Array.from({ length: 12 }, (_, i) => ({ key: String(i + 1), count: 0 })),
    );

    const result = await runToolContract(inaturalistGetHistogram, {
      place_id: 14,
      taxon_id: 47126,
      d1: '2090-01-01',
    });

    expect(result.isError).toBeFalsy();
    const expected =
      'Every bucket is zero — no records of this taxon in that area match the combined filters. The supplied observation-date d1/d2 2090-01-01…any end may narrow the intersection; widen or drop those bounds. Confirm the taxon with inaturalist_resolve_name, widen the area, or add "needs_id" to quality_grade.';
    expect(result.structuredContent).toMatchObject({ total: 0, notice: expected });
    const text = (result.content ?? [])
      .map((block) => ('text' in block ? block.text : ''))
      .join('');
    expect(text).toContain('observation-date d1/d2 2090-01-01…any end may narrow the intersection');
  });

  it('names the date range without taxon wording when only d2 was set', async () => {
    fake.getHistogram.mockResolvedValue([{ key: '1', count: 0 }]);
    const ctx = createMockContext({ errors: inaturalistGetHistogram.errors });
    const input = inaturalistGetHistogram.input.parse({ place_id: 14, d2: '1800-01-01' });

    await inaturalistGetHistogram.handler(input, ctx);

    const notice = getEnrichment(ctx).notice as string;
    expect(notice).toContain('no records in that area match the combined filters');
    expect(notice).toContain('observation-date d1/d2 any start…1800-01-01');
    expect(notice).not.toContain('this taxon');
  });

  it('does not fire when at least one bucket is non-zero', async () => {
    fake.getHistogram.mockResolvedValue([
      { key: '1', count: 0 },
      { key: '2', count: 5 },
    ]);
    const ctx = createMockContext({ errors: inaturalistGetHistogram.errors });
    const input = inaturalistGetHistogram.input.parse({});

    const result = await inaturalistGetHistogram.handler(input, ctx);

    expect(result.total).toBe(5);
    expect(getEnrichment(ctx).notice).toBeUndefined();
  });

  it('sums bucket counts into total and echoes applied_filters including date_field', async () => {
    fake.getHistogram.mockResolvedValue([
      { key: '1', count: 3 },
      { key: '2', count: 4 },
    ]);
    const ctx = createMockContext({ errors: inaturalistGetHistogram.errors });
    const input = inaturalistGetHistogram.input.parse({ date_field: 'created' });

    const result = await inaturalistGetHistogram.handler(input, ctx);

    expect(result).toEqual({
      interval: 'month_of_year',
      buckets: [
        { key: '1', count: 3 },
        { key: '2', count: 4 },
      ],
      total: 7,
      next_bucket_offset: null,
    });
    expect(getEnrichment(ctx).applied_filters).toEqual({
      quality_grade: ['research'],
      captive: false,
      date_field: 'created',
    });
  });
});

describe('captive cohort disclosure', () => {
  const COHORT =
    'Captive and cultivated records are graded casual, so captive: true without "casual" in quality_grade matches only records whose grade disagrees with their captive flag. Add "casual" to quality_grade for captive or cultivated records.';

  it('discloses the cohort on an empty captive histogram with no quality remedy, on both surfaces', async () => {
    fake.getHistogram.mockResolvedValue([{ key: '1', count: 0 }]);
    const result = await runToolContract(inaturalistGetHistogram, {
      place_id: 1282,
      captive: true,
    });
    const expected = `${COHORT} Every bucket is zero — no records in that area match these filters. Widen the area.`;
    expect((result.structuredContent as { notice?: string }).notice).toBe(expected);
    expect(JSON.stringify(result.content)).toContain(JSON.stringify(expected).slice(1, -1));
  });

  it('offers no needs_id hint on the taxon branch and joins the radius clamp', async () => {
    fake.getHistogram.mockResolvedValue([{ key: '1', count: 0 }]);
    const result = await runToolContract(inaturalistGetHistogram, {
      taxon_id: 47126,
      lat: 47.6,
      lng: -122.3,
      radius: 20041,
      captive: true,
    });
    expect((result.structuredContent as { notice?: string }).notice).toBe(
      `radius 20041 was clamped to 20040. ${COHORT} Every bucket is zero — no records of this taxon in that area match these filters. Confirm the taxon with inaturalist_resolve_name, or widen the area.`,
    );
  });

  it('rides a histogram with records too', async () => {
    fake.getHistogram.mockResolvedValue([{ key: '1', count: 4 }]);
    const result = await runToolContract(inaturalistGetHistogram, {
      captive: true,
      quality_grade: ['needs_id'],
    });
    expect((result.structuredContent as { notice?: string }).notice).toBe(COHORT);
  });

  it.each([
    { captive: true, quality_grade: ['casual'] },
    { captive: false, quality_grade: ['research'] },
  ] satisfies { captive: boolean; quality_grade: QualityGrade[] }[])(
    'carries no cohort notice for %j',
    async (cohort) => {
      fake.getHistogram.mockResolvedValue([{ key: '1', count: 4 }]);
      const result = await runToolContract(inaturalistGetHistogram, cohort);
      expect(result.structuredContent).not.toHaveProperty('notice');
    },
  );
});

describe('bucket cap', () => {
  function buckets(n: number) {
    return Array.from({ length: n }, (_, i) => ({
      key: new Date(Date.UTC(1950, 0, i + 1)).toISOString().slice(0, 10),
      count: 1,
    }));
  }

  /**
   * Builds the 33,134-hour contiguous UTC grid from the live Ontario Monarch
   * `/v1/observations/histogram` response (`2021-01-29T03:00:00Z` through
   * `2024-11-09T16:00:00Z`, window sum 6,303), including the 3,461-hour winter
   * zero gap (`2023-11-18T16:00:00Z`..`2024-04-10T22:00:00Z`) that straddles the
   * 25,000-bucket cut at `2023-12-06T18:00:00Z` / `2023-12-06T19:00:00Z`.
   */
  function monarchOntarioHourlyPayload(): Record<string, number> {
    const startMs = Date.parse('2021-01-29T03:00:00Z');
    const hour: Record<string, number> = {};
    for (let i = 0; i < 33_134; i++) {
      const key = new Date(startMs + i * 3_600_000).toISOString().replace('.000Z', 'Z');
      hour[key] = i === 0 ? 4_985 : i === 24_565 ? 1 : i === 28_027 ? 1 : i === 33_133 ? 1_316 : 0;
    }
    return hour;
  }

  async function callWithSharedState(
    sharedState: ReturnType<typeof createMockContext>['state'],
    rawArgs: Record<string, unknown>,
  ) {
    const ctx = createMockContext({ errors: inaturalistGetHistogram.errors });
    Object.assign(ctx, { state: sharedState });
    const parsedInput = inaturalistGetHistogram.input.parse(rawArgs);
    const rawOutput = await inaturalistGetHistogram.handler(parsedInput, ctx);
    const output = inaturalistGetHistogram.output.parse(rawOutput);
    const enrichment = getEnrichment(ctx);
    const formatted = inaturalistGetHistogram.format?.(output) ?? [];
    const text = formatted.map((block) => ('text' in block ? block.text : '')).join('\n');
    return { output, enrichment, text };
  }

  it('walks a 33,134-bucket series cut inside a multi-month zero gap via next_bucket_offset with 0 extra upstream requests', async () => {
    const hour = monarchOntarioHourlyPayload();
    const expectedKeys = Object.keys(hour);
    const http = createFetchMock([
      {
        match: (req) => {
          const url = new URL(req.url);
          return (
            url.origin === 'https://api.inaturalist.org' &&
            url.pathname === '/v1/observations/histogram'
          );
        },
        respond: () => Response.json({ total_results: 33_134, results: { hour } }),
      },
      {
        match: 'https://api.inaturalist.org/v1/taxa/48662',
        respond: () =>
          Response.json({ results: [{ id: 48662, name: 'Danaus plexippus', is_active: true }] }),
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
            ],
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
    const sharedState = createMockContext().state;
    http.install();
    try {
      const baseArgs = {
        place_id: 31,
        taxon_id: 48662,
        interval: 'hour' as const,
        d1: '2021-01-01',
        d2: '2025-01-01',
      };
      const page1 = await callWithSharedState(sharedState, baseArgs);
      const histogramCallsAfterPage1 = http.calls.filter(
        (call) => new URL(call.request.url).pathname === '/v1/observations/histogram',
      );
      expect(histogramCallsAfterPage1).toHaveLength(1);
      expect(
        new URL(histogramCallsAfterPage1[0]!.request.url).searchParams.has('bucket_offset'),
      ).toBe(false);

      expect(page1.output).toMatchObject({
        interval: 'hour',
        total: 6_303,
        next_bucket_offset: 25_000,
      });
      expect(page1.enrichment).toMatchObject({
        truncated: true,
        shown: 25_000,
        cap: 25_000,
      });
      expect(page1.output.buckets).toHaveLength(25_000);
      expect(page1.output.buckets.at(-1)).toEqual({ key: '2023-12-06T18:00:00Z', count: 0 });
      const notice1 = String(page1.enrichment.notice);
      expect(notice1).toContain('33134');
      expect(notice1).toContain('only the first 25000 are shown (buckets 1–25000 of 33134)');
      expect(notice1).toContain('2023-12-06T19:00:00Z');
      expect(notice1).toContain('bucket_offset: 25000');
      expect(notice1).toContain('d1: "2021-01-01"');
      expect(page1.text).toContain('**next_bucket_offset:** 25000');

      const callsBeforePage2 = http.calls.length;
      const page2 = await callWithSharedState(sharedState, {
        ...baseArgs,
        bucket_offset: page1.output.next_bucket_offset!,
      });
      // Page 2 hits the 1-hour observations/histogram cache (and 6-hour taxa cache): 0 extra HTTP requests.
      expect(http.calls.length - callsBeforePage2).toBe(0);

      expect(page2.output).toMatchObject({
        interval: 'hour',
        total: 6_303,
        next_bucket_offset: null,
      });
      expect(page2.enrichment).toMatchObject({
        truncated: false,
        shown: 8_134,
        cap: 25_000,
      });
      expect(page2.enrichment.notice).toBeUndefined();
      expect(page2.output.buckets[0]).toEqual({ key: '2023-12-06T19:00:00Z', count: 0 });
      expect(page2.output.buckets.at(-1)).toEqual({ key: '2024-11-09T16:00:00Z', count: 1_316 });
      expect(page2.text).toContain('**next_bucket_offset:** null');
      expect(page2.text).toContain('8134 buckets shown');

      const combined = [...page1.output.buckets, ...page2.output.buckets];
      expect(combined.map((b) => b.key)).toEqual(expectedKeys);
      expect(combined.reduce((sum, b) => sum + b.count, 0)).toBe(6_303);
    } finally {
      http.restore();
    }
  });

  it.each([
    ['day', 'observed', '2018-06-13'],
    ['day', 'created', '2018-06-13'],
    ['hour', 'observed', '2022-11-07T16:00:00Z'],
    ['hour', 'created', '2022-11-07T16:00:00Z'],
    ['week', 'observed', '1979-02-19'],
    ['week', 'created', '1979-02-19'],
    ['month', 'observed', '2083-05'],
    ['month', 'created', '2083-05-01'],
  ] as const)(
    'continues %s/%s at the first omitted key %s via bucket_offset with no duplicate or partial boundary buckets',
    async (interval, date_field, omitted) => {
      const all = Array.from({ length: 25_001 }, (_, i) => {
        let key: string;
        if (interval === 'month') {
          key = `${String(Math.floor(i / 12)).padStart(4, '0')}-${String((i % 12) + 1).padStart(2, '0')}${omitted.length === 10 ? '-01' : ''}`;
        } else {
          const base =
            interval === 'week' ? '1500-01-01' : interval === 'hour' ? '2020-01-01' : '1950-01-01';
          const stepMs =
            interval === 'week' ? 604_800_000 : interval === 'hour' ? 3_600_000 : 86_400_000;
          const iso = new Date(Date.parse(`${base}T00:00:00Z`) + i * stepMs).toISOString();
          key = interval === 'hour' ? iso.replace('.000Z', 'Z') : iso.slice(0, 10);
        }
        return { key, count: i === 25_000 ? 7 : 1 };
      });
      fake.getHistogram.mockResolvedValue(all);
      const lower = date_field === 'created' ? 'created_d1' : 'd1';
      const upper = date_field === 'created' ? 'created_d2' : 'd2';
      const baseArgs = {
        interval,
        date_field,
        [lower]: '0000-01-01',
        [upper]: '2090-12-31',
        user_id: 1,
        project_id: 185897,
        term_id: [1],
        term_value_id: [6],
      };
      const result = await runToolContract(inaturalistGetHistogram, baseArgs);
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        total: 25_007,
        shown: 25_000,
        cap: 25_000,
        truncated: true,
        next_bucket_offset: 25_000,
      });
      const text = (result.content ?? [])
        .map((block) => ('text' in block ? block.text : ''))
        .join('\n');
      const notice = String((result.structuredContent as { notice?: string }).notice);
      for (const value of [
        'Upstream returned 25001 buckets',
        'only the first 25000 are shown (buckets 1–25000 of 25001)',
        `first omitted bucket (${omitted})`,
        'bucket_offset: 25000 (next_bucket_offset)',
        `${lower}: "0000-01-01"`,
        'retaining all other filters and upper bounds',
      ]) {
        expect(notice).toContain(value);
        expect(text).toContain(value);
      }
      expect(text).toContain('**next_bucket_offset:** 25000');
      expect(fake.getHistogram.mock.calls[0]?.[0]).toMatchObject({
        [lower]: '0000-01-01',
        [upper]: '2090-12-31',
        user_id: 1,
        project_id: 185897,
      });
      expect(fake.getHistogram.mock.calls[0]?.[0]).not.toHaveProperty('bucket_offset');

      // Continuation slice preserves full-window total and exact omitted bucket without boundary overlap.
      const next = await runToolContract(inaturalistGetHistogram, {
        ...baseArgs,
        bucket_offset: 25_000,
      });
      expect(next.isError).toBeFalsy();
      expect(fake.getHistogram.mock.calls[1]?.[0]).not.toHaveProperty('bucket_offset');
      expect(next.structuredContent).toMatchObject({
        truncated: false,
        shown: 1,
        total: 25_007,
        next_bucket_offset: null,
        buckets: [{ key: omitted, count: 7 }],
      });
      const nextText = JSON.stringify(next.content);
      expect(nextText).toContain(`| ${omitted} | 7 |`);
      expect(nextText).toContain('**next_bucket_offset:** null');
    },
  );

  it.each(['observed', 'created'] as const)(
    'pins a generated %s window_start across UTC midnight and hits the 1-hour cache with 0 extra upstream requests',
    async (date_field) => {
      vi.setSystemTime(new Date('2026-11-01T23:59:50Z'));
      const lower = date_field === 'created' ? 'created_d1' : 'd1';
      const rawHour: Record<string, number> = {};
      const startMs = Date.parse('2023-01-01T00:00:00Z');
      for (let i = 0; i < 25_005; i++) {
        const key = new Date(startMs + i * 3_600_000).toISOString().replace('.000Z', 'Z');
        rawHour[key] = i === 25_004 ? 9 : 1;
      }
      const http = createFetchMock([
        {
          match: (req) => {
            const url = new URL(req.url);
            return (
              url.origin === 'https://api.inaturalist.org' &&
              url.pathname === '/v1/observations/histogram'
            );
          },
          respond: () => Response.json({ total_results: 25_005, results: { hour: rawHour } }),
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
      const sharedState = createMockContext().state;
      http.install();
      try {
        const page1 = await callWithSharedState(sharedState, {
          interval: 'hour',
          date_field,
          place_id: 31,
        });
        expect(http.calls).toHaveLength(1);
        const url1 = new URL(http.calls[0]!.request.url);
        expect(url1.searchParams.get(lower)).toBe('2026-10-25');
        expect(url1.searchParams.has('bucket_offset')).toBe(false);
        expect(page1.enrichment).toMatchObject({
          applied_filters: { window_start: '2026-10-25' },
          truncated: true,
          shown: 25_000,
          cap: 25_000,
        });
        const notice1 = String(page1.enrichment.notice);
        expect(notice1).toContain(`generated ${lower}=2026-10-25`);
        expect(notice1).toContain('bucket_offset: 25000 (next_bucket_offset)');
        expect(notice1).toContain(`${lower}: "2026-10-25"`);

        // Roll across UTC midnight (30 seconds later, still within the 3,600s cache TTL).
        vi.advanceTimersByTime(30_000);
        const page2 = await callWithSharedState(sharedState, {
          interval: 'hour',
          date_field,
          place_id: 31,
          [lower]: '2026-10-25',
          bucket_offset: page1.output.next_bucket_offset!,
        });
        expect(http.calls).toHaveLength(1);
        expect(page2.output).toMatchObject({
          total: 25_013,
          next_bucket_offset: null,
        });
        expect(page2.output.buckets).toHaveLength(5);
        expect(page2.output.buckets.at(-1)?.count).toBe(9);
        expect(page2.enrichment).toMatchObject({
          applied_filters: { window_start: '2026-10-25' },
          truncated: false,
          shown: 5,
          cap: 25_000,
        });

        // After the 1-hour cache TTL elapses, a fresh upstream fetch runs without bucket_offset on the wire.
        vi.advanceTimersByTime(3_601_000);
        await callWithSharedState(sharedState, {
          interval: 'hour',
          date_field,
          place_id: 31,
          [lower]: '2026-10-25',
          bucket_offset: 25_000,
        });
        expect(http.calls).toHaveLength(2);
        expect(new URL(http.calls[1]!.request.url).searchParams.has('bucket_offset')).toBe(false);
      } finally {
        http.restore();
      }
    },
  );

  // Build the long calendar with native Date, before tests install the simulated clock.
  const dailySeries = (() => {
    const startMs = Date.parse('1870-01-01T00:00:00Z');
    const keys = Array.from({ length: 55_000 }, (_, i) =>
      new Date(startMs + i * 86_400_000).toISOString().slice(0, 10),
    );
    const day = Object.fromEntries(keys.map((key) => [key, 1]));
    return { keys, payload: JSON.stringify({ total_results: 55_000, results: { day } }) };
  })();

  it('walks 3 pages (>50,000 buckets) with an accurate middle-page slice notice and 1 upstream request', async () => {
    const { keys: allKeys, payload } = dailySeries;
    const http = createFetchMock([
      {
        match: (request) => {
          const url = new URL(request.url);
          return (
            url.origin === 'https://api.inaturalist.org' &&
            url.pathname === '/v1/observations/histogram'
          );
        },
        respond: () => new Response(payload, { headers: { 'Content-Type': 'application/json' } }),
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
    const sharedState = createMockContext().state;
    http.install();
    try {
      const args = { interval: 'day' as const, d1: '1870-01-01', d2: '2025-01-01' };
      const page1 = await callWithSharedState(sharedState, args);
      expect(http.calls).toHaveLength(1);
      expect(page1.output.next_bucket_offset).toBe(25_000);
      expect(page1.enrichment.truncated).toBe(true);
      expect(String(page1.enrichment.notice)).toContain(
        'only the first 25000 are shown (buckets 1–25000 of 55000)',
      );

      // Middle page via shared state (0 extra requests) AND runToolContract (dual-surface verification).
      const page2 = await callWithSharedState(sharedState, {
        ...args,
        bucket_offset: page1.output.next_bucket_offset!,
      });
      expect(http.calls).toHaveLength(1);
      expect(page2.output).toMatchObject({
        total: 55_000,
        next_bucket_offset: 50_000,
      });
      expect(page2.enrichment).toMatchObject({
        truncated: true,
        shown: 25_000,
        cap: 25_000,
      });
      const middleNotice = String(page2.enrichment.notice);
      expect(middleNotice).toContain(
        'Upstream returned 55000 buckets; showing 25000 buckets starting at bucket_offset 25000 (buckets 25001–50000 of 55000).',
      );
      expect(middleNotice).not.toContain('only the first 25000 are shown');
      expect(middleNotice).toContain(`first omitted bucket (${allKeys[50_000]})`);
      expect(middleNotice).toContain('bucket_offset: 50000 (next_bucket_offset)');
      expect(middleNotice).toContain('d1: "1870-01-01"');
      expect(page2.text).toContain('**next_bucket_offset:** 50000');

      const page3 = await callWithSharedState(sharedState, {
        ...args,
        bucket_offset: page2.output.next_bucket_offset!,
      });
      expect(http.calls).toHaveLength(1);
      expect(page3.output).toMatchObject({
        total: 55_000,
        next_bucket_offset: null,
      });
      expect(page3.enrichment).toMatchObject({
        truncated: false,
        shown: 5_000,
        cap: 25_000,
      });
      expect(page3.enrichment.notice).toBeUndefined();
      expect(page3.text).toContain('**next_bucket_offset:** null');

      const walkedKeys = [
        ...page1.output.buckets,
        ...page2.output.buckets,
        ...page3.output.buckets,
      ].map((b) => b.key);
      deepStrictEqual(walkedKeys, allKeys);
    } finally {
      http.restore();
    }
  });

  it.each([
    {
      label: 'seasonal month_of_year at exact end (offset === 12)',
      args: { interval: 'month_of_year' as const, bucket_offset: 12 },
      rows: Array.from({ length: 12 }, (_, i) => ({ key: String(i + 1), count: i + 1 })),
      expectedTotal: 78,
      expectedSnippet:
        'bucket_offset 12 is past the end: upstream returned 12 buckets (valid offsets 0–11; window total 78). Pass bucket_offset: 0 or a smaller offset below 12 — the filters are not what emptied this slice.',
    },
    {
      label: 'seasonal month_of_year past end (offset > 12)',
      args: { interval: 'month_of_year' as const, bucket_offset: 25 },
      rows: Array.from({ length: 12 }, (_, i) => ({ key: String(i + 1), count: i + 1 })),
      expectedTotal: 78,
      expectedSnippet:
        'bucket_offset 25 is past the end: upstream returned 12 buckets (valid offsets 0–11; window total 78). Pass bucket_offset: 0 or a smaller offset below 12 — the filters are not what emptied this slice.',
    },
    {
      label: 'absolute hour at exact end (offset === 25001)',
      args: {
        interval: 'hour' as const,
        d1: '2021-01-01',
        d2: '2025-01-01',
        bucket_offset: 25_001,
      },
      rows: buckets(25_001),
      expectedTotal: 25_001,
      expectedSnippet:
        'bucket_offset 25001 is past the end: upstream returned 25001 buckets (valid offsets 0–25000; window total 25001). Pass bucket_offset: 0 or a smaller offset below 25001 — the filters are not what emptied this slice.',
    },
    {
      label: 'absolute hour beyond end (offset > 25001)',
      args: {
        interval: 'hour' as const,
        d1: '2021-01-01',
        d2: '2025-01-01',
        bucket_offset: 40_000,
      },
      rows: buckets(25_001),
      expectedTotal: 25_001,
      expectedSnippet:
        'bucket_offset 40000 is past the end: upstream returned 25001 buckets (valid offsets 0–25000; window total 25001). Pass bucket_offset: 0 or a smaller offset below 25001 — the filters are not what emptied this slice.',
    },
    {
      label: 'single-bucket window at offset 1',
      args: { interval: 'year' as const, d1: '2024-01-01', d2: '2024-12-31', bucket_offset: 1 },
      rows: [{ key: '2024-01-01', count: 5 }],
      expectedTotal: 5,
      expectedSnippet:
        'bucket_offset 1 is past the end: upstream returned 1 bucket (valid offset 0; window total 5). Pass bucket_offset: 0 — the filters are not what emptied this slice.',
    },
  ])(
    'emits past-end guidance instead of zero-hit guidance when total > 0 ($label)',
    async ({ args, rows, expectedTotal, expectedSnippet }) => {
      fake.getHistogram.mockResolvedValue(rows);
      const result = await runToolContract(inaturalistGetHistogram, args);
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        buckets: [],
        total: expectedTotal,
        shown: 0,
        cap: 25_000,
        truncated: false,
        next_bucket_offset: null,
        notice: expectedSnippet,
      });
      const text = JSON.stringify(result.content);
      expect(text).toContain(expectedSnippet);
      expect(text).toContain('0 buckets shown · **next_bucket_offset:** null');
      expect(text).not.toContain('Every bucket is zero');
    },
  );

  it.each([
    {
      args: { interval: 'month_of_year' as const, bucket_offset: 12 },
      rows: Array.from({ length: 12 }, (_, i) => ({ key: String(i + 1), count: 0 })),
    },
    {
      args: { interval: 'hour' as const, d1: '2021-01-01', bucket_offset: 100 },
      rows: [],
    },
  ])(
    'retains zero-hit guidance rather than past-end guidance when total === 0 at bucket_offset > 0 (%j)',
    async ({ args, rows }) => {
      fake.getHistogram.mockResolvedValue(rows);
      const result = await runToolContract(inaturalistGetHistogram, args);
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({
        buckets: [],
        total: 0,
        shown: 0,
        truncated: false,
        next_bucket_offset: null,
        notice: expect.stringContaining('Every bucket is zero'),
      });
      const text = JSON.stringify(result.content);
      expect(text).toContain('Every bucket is zero');
      expect(text).not.toContain('is past the end');
    },
  );

  it.each([-1, 1.5, 'abc'])(
    'rejects invalid bucket_offset %j at the schema before any upstream request',
    async (badOffset) => {
      const http = createFetchMock([]);
      http.install();
      try {
        const result = await Reflect.apply(runToolContract, undefined, [
          inaturalistGetHistogram,
          { bucket_offset: badOffset },
        ]);
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({
          error: {
            code: JsonRpcErrorCode.InvalidParams,
            data: { reason: 'invalid_arguments' },
          },
        });
        expect(JSON.stringify(result.content)).toContain('bucket_offset');
        expect(fake.getHistogram).not.toHaveBeenCalled();
        expect(http.calls).toHaveLength(0);
      } finally {
        http.restore();
      }
    },
  );

  it('returns an empty final slice without truncation or another continuation', async () => {
    fake.getHistogram.mockResolvedValue([]);
    const result = await runToolContract(inaturalistGetHistogram, {
      interval: 'hour',
      date_field: 'created',
      created_d1: '2020-01-03',
      created_d2: '2020-01-03',
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ total: 0, shown: 0, truncated: false });
    expect(JSON.stringify(result.content)).not.toContain('first omitted');
  });

  it('declares truncated: false with shown/cap when there are zero buckets', async () => {
    fake.getHistogram.mockResolvedValue([]);
    const ctx = createMockContext({ errors: inaturalistGetHistogram.errors });
    const input = inaturalistGetHistogram.input.parse({});

    const result = await inaturalistGetHistogram.handler(input, ctx);

    expect(result.buckets).toEqual([]);
    expect(result.total).toBe(0);
    expect(getEnrichment(ctx)).toMatchObject({ truncated: false, shown: 0, cap: 25_000 });
  });

  it('does not truncate when the bucket count sits exactly at the cap', async () => {
    fake.getHistogram.mockResolvedValue(buckets(25_000));
    const ctx = createMockContext({ errors: inaturalistGetHistogram.errors });
    const input = inaturalistGetHistogram.input.parse({ interval: 'day', d1: '1950-01-01' });

    const result = await inaturalistGetHistogram.handler(input, ctx);

    expect(result.buckets).toHaveLength(25_000);
    const enrichment = getEnrichment(ctx);
    expect(enrichment.truncated).toBe(false);
    expect(enrichment.shown).toBe(25_000);
    expect(enrichment.cap).toBe(25_000);
    expect(enrichment.notice).toBeUndefined();
  });

  it('truncates to the first 25,000 buckets, in upstream order, one past the cap', async () => {
    fake.getHistogram.mockResolvedValue(buckets(25_001));
    const ctx = createMockContext({ errors: inaturalistGetHistogram.errors });
    const input = inaturalistGetHistogram.input.parse({ interval: 'day' });

    const result = await inaturalistGetHistogram.handler(input, ctx);

    expect(result.buckets).toHaveLength(25_000);
    expect(result.buckets[0]).toEqual({ key: '1950-01-01', count: 1 });
    expect(result.buckets.at(-1)).toEqual({ key: '2018-06-12', count: 1 });
    // total sums every bucket upstream returned, including the one past the cap.
    expect(result.total).toBe(25_001);
    const enrichment = getEnrichment(ctx);
    expect(enrichment.truncated).toBe(true);
    expect(enrichment.shown).toBe(25_000);
    expect(enrichment.cap).toBe(25_000);
    expect(enrichment.notice).toContain('d1=2025-11-01');
  });

  it('carries the cap through structuredContent and content[] together', async () => {
    fake.getHistogram.mockResolvedValue(buckets(25_001));

    const result = await runToolContract(inaturalistGetHistogram, { interval: 'day' });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ truncated: true, shown: 25_000, cap: 25_000 });
    const text = (result.content ?? [])
      .map((block) => ('text' in block ? block.text : ''))
      .join('');
    expect(text).toContain('25000 buckets shown');
  });

  it('lets the zero-hit notice win over the truncation guidance when the full set sums to zero', async () => {
    fake.getHistogram.mockResolvedValue(buckets(25_001).map((bucket) => ({ ...bucket, count: 0 })));
    const ctx = createMockContext({ errors: inaturalistGetHistogram.errors });
    const input = inaturalistGetHistogram.input.parse({
      interval: 'day',
      place_id: 14,
      taxon_id: 47126,
    });

    const result = await inaturalistGetHistogram.handler(input, ctx);

    expect(result.total).toBe(0);
    expect(getEnrichment(ctx)).toMatchObject({
      truncated: true,
      shown: 25_000,
      cap: 25_000,
      notice: expect.stringContaining(
        'Every bucket is zero — no records of this taxon in that area match the histogram window and other filters.',
      ),
    });
  });
});

describe('annotation and iconic-group filters', () => {
  it('forwards term_id, term_value_id, and iconic_taxa to the service', async () => {
    fake.getHistogram.mockResolvedValue([{ key: '1', count: 721 }]);
    const ctx = createMockContext({ errors: inaturalistGetHistogram.errors });

    await inaturalistGetHistogram.handler(
      inaturalistGetHistogram.input.parse({
        taxon_id: 48662,
        place_id: 14,
        term_id: [1],
        term_value_id: [6],
        iconic_taxa: ['Insecta'],
      }),
      ctx,
    );

    expect(fake.getHistogram.mock.calls[0]?.[0]).toMatchObject({
      term_id: [1],
      term_value_id: [6],
      iconic_taxa: ['Insecta'],
    });
  });

  it('rejects term_value_id without term_id before any request', async () => {
    const result = await runToolContract(inaturalistGetHistogram, {
      taxon_id: 48662,
      term_value_id: [6],
    });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        code: JsonRpcErrorCode.ValidationError,
        data: {
          reason: 'unpaired_annotation_value',
          recovery: { hint: expect.stringContaining('inaturalist_list_reference') },
        },
      },
    });
    expect(fake.getHistogram).not.toHaveBeenCalled();
  });

  it('rejects an iconic group outside the spec values at the schema', () => {
    expect(inaturalistGetHistogram.input.safeParse({ iconic_taxa: ['Birds'] }).success).toBe(false);
  });

  it('names the owning attribute and suppresses the generic pairing check when a cross-attribute pair emptied every bucket, on both surfaces', async () => {
    fake.getHistogram.mockResolvedValue(
      Array.from({ length: 12 }, (_, i) => ({ key: String(i + 1), count: 0 })),
    );

    const result = await runToolContract(inaturalistGetHistogram, {
      taxon_id: 48662,
      place_id: 14,
      term_id: [1],
      term_value_id: [13],
    });

    expect(result.isError).toBeFalsy();
    const expected =
      'term_value_id 13 (Flowers) belongs to term_id 12 (Flowers and Fruits), which is not in term_id [1], so iNaturalist cannot match it. Add the owning attribute to term_id or remove the unowned term_value_id. Every bucket is zero — no records of this taxon in that area match the annotation filter. Confirm the taxon with inaturalist_resolve_name, widen the area, or add "needs_id" to quality_grade.';
    expect(result.structuredContent).toMatchObject({ total: 0, notice: expected });
    const text = (result.content ?? [])
      .map((block) => ('text' in block ? block.text : ''))
      .join('');
    expect(text).toContain(expected);
  });

  it('names the iconic groups when they emptied every bucket', async () => {
    fake.getHistogram.mockResolvedValue([{ key: '1', count: 0 }]);
    const ctx = createMockContext({ errors: inaturalistGetHistogram.errors });

    await inaturalistGetHistogram.handler(
      inaturalistGetHistogram.input.parse({ place_id: 14, iconic_taxa: ['Aves', 'Insecta'] }),
      ctx,
    );

    expect(getEnrichment(ctx).notice).toBe(
      'Every bucket is zero — no records in that area match iconic_taxa Aves, Insecta. Drop iconic_taxa or choose another group. Widen the area, or relax quality_grade.',
    );
  });

  it('keeps the date range as the finding and adds the term_id-only annotation check when both were given', async () => {
    fake.getHistogram.mockResolvedValue([{ key: '1', count: 0 }]);
    const ctx = createMockContext({ errors: inaturalistGetHistogram.errors });

    await inaturalistGetHistogram.handler(
      inaturalistGetHistogram.input.parse({ d1: '2090-01-01', term_id: [12] }),
      ctx,
    );

    expect(getEnrichment(ctx).notice).toBe(
      'Every bucket is zero — no records match the combined filters. The supplied observation-date d1/d2 2090-01-01…any end may narrow the intersection; widen or drop those bounds. Check term_id with inaturalist_list_reference topic controlled_terms, or drop the annotation filter. Relax quality_grade.',
    );
  });

  it('sends the three filters upstream beside the defaults', async () => {
    const http = createFetchMock([
      {
        match: /api\.inaturalist\.org\/v1\/observations\/histogram\?/,
        respond: () => Response.json({ results: { month_of_year: { '1': 721 } } }),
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
            ],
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
      const result = await runToolContract(inaturalistGetHistogram, {
        taxon_id: 48662,
        place_id: 14,
        term_id: [1],
        term_value_id: [6],
        iconic_taxa: ['Insecta'],
      });

      expect(result.isError).toBeFalsy();
      const params = new URL(http.calls[0]?.request.url ?? '').searchParams;
      expect(params.get('term_id')).toBe('1');
      expect(params.get('term_value_id')).toBe('6');
      expect(params.get('iconic_taxa')).toBe('Insecta');
    } finally {
      http.restore();
    }
  });
});

describe('request URL without the annotation or iconic filters', () => {
  it('preserves the no-input URL', async () => {
    const http = createFetchMock([
      {
        match: () => true,
        respond: () => Response.json({ results: { month_of_year: { '1': 3 } } }),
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
      const result = await runToolContract(inaturalistGetHistogram, {});
      expect(result.isError).toBeFalsy();
      expect(http.calls.map((call) => call.request.url)).toEqual([
        'https://api.inaturalist.org/v1/observations/histogram?captive=false&date_field=observed&interval=month_of_year&quality_grade=research',
      ]);
    } finally {
      http.restore();
    }
  });
  it('builds the same query string as before those filters existed', async () => {
    const http = createFetchMock([
      {
        match: /api\.inaturalist\.org\/v1\/observations\/histogram\?/,
        respond: () => Response.json({ results: { month_of_year: { '1': 3 } } }),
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
      const result = await runToolContract(inaturalistGetHistogram, {
        taxon_id: 48662,
        place_id: 14,
      });

      expect(result.isError).toBeFalsy();
      expect(http.calls[0]?.request.url).toBe(
        'https://api.inaturalist.org/v1/observations/histogram?captive=false&date_field=observed&interval=month_of_year&place_id=14&quality_grade=research&taxon_id=48662',
      );
    } finally {
      http.restore();
    }
  });

  it('preserves every existing input transformation and bucket slice when bucket_offset is omitted', async () => {
    const http = createFetchMock([
      {
        match: (req) => {
          const url = new URL(req.url);
          return (
            url.origin === 'https://api.inaturalist.org' &&
            url.pathname === '/v1/observations/histogram'
          );
        },
        respond: () =>
          Response.json({
            results: {
              day: { '2020-05-01': 2, '2020-05-02': 0, '2020-05-03': 5 },
            },
          }),
      },
      {
        match: 'https://api.inaturalist.org/v1/taxa/48662',
        respond: () =>
          Response.json({ results: [{ id: 48662, name: 'Danaus plexippus', is_active: true }] }),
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
            ],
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
      // Blank form fields (d1, created_d2, user_login, date_field) normalize to unset/defaults,
      // quality_grade deduplicates in first-seen order, radius clamps to 20040, and d1 derives from d2.
      const seasonalDefaults = inaturalistGetHistogram.input.parse({
        interval: '',
        date_field: '',
        d1: '',
        d2: '',
        created_d1: '',
        created_d2: '',
        user_login: '',
      });
      expect(seasonalDefaults).toMatchObject({
        interval: 'month_of_year',
        date_field: 'observed',
        d1: undefined,
        d2: undefined,
        created_d1: undefined,
        created_d2: undefined,
        user_login: undefined,
      });

      const result = await runToolContract(inaturalistGetHistogram, {
        taxon_id: 48662,
        lat: 47.6,
        lng: -122.3,
        radius: 20041,
        user_id: 7,
        user_login: '',
        interval: 'day',
        date_field: '',
        d1: '',
        d2: '2020-12-31',
        created_d1: '2020-01-01',
        created_d2: '',
        quality_grade: ['needs_id', 'research', 'needs_id'],
        captive: false,
        term_id: [1],
        term_value_id: [6],
        iconic_taxa: ['Insecta'],
      });

      expect(result.isError).toBeFalsy();
      expect(http.calls).toHaveLength(3);
      const url = new URL(http.calls[0]!.request.url);
      expect(url.searchParams.get('bucket_offset')).toBeNull();
      expect(Object.fromEntries(url.searchParams)).toEqual({
        captive: 'false',
        created_d1: '2020-01-01',
        d1: '2019-12-31',
        d2: '2020-12-31',
        date_field: 'observed',
        iconic_taxa: 'Insecta',
        interval: 'day',
        lat: '47.6',
        lng: '-122.3',
        quality_grade: 'needs_id,research',
        radius: '20040',
        taxon_id: '48662',
        term_id: '1',
        term_value_id: '6',
        user_id: '7',
      });
      expect(result.structuredContent).toMatchObject({
        interval: 'day',
        buckets: [
          { key: '2020-05-01', count: 2 },
          { key: '2020-05-02', count: 0 },
          { key: '2020-05-03', count: 5 },
        ],
        total: 7,
        truncated: false,
        shown: 3,
        cap: 25_000,
        applied_filters: {
          quality_grade: ['needs_id', 'research'],
          captive: false,
          date_field: 'observed',
          window_start: '2019-12-31',
        },
      });
    } finally {
      http.restore();
    }
  });
});

describe('observer and project scope', () => {
  it('forwards observer login and project while preserving both output surfaces', async () => {
    fake.getHistogram.mockResolvedValue([{ key: '1', count: 7 }]);
    const result = await runToolContract(inaturalistGetHistogram, {
      user_login: 'kueda',
      project_id: 185897,
    });
    expect(result.isError).toBeFalsy();
    expect(fake.getHistogram.mock.calls[0]?.[0]).toMatchObject({
      user_login: 'kueda',
      project_id: 185897,
    });
    expect(result.structuredContent).toMatchObject({ buckets: [{ key: '1', count: 7 }], total: 7 });
    expect(JSON.stringify(result.content)).toContain('| 1 | 7 |');
  });
  it('rejects conflicting observers before requesting with recovery on both surfaces', async () => {
    const result = await runToolContract(inaturalistGetHistogram, {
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
    expect(fake.getHistogram).not.toHaveBeenCalled();
  });
  it('treats a blank login as absent beside a numeric observer', async () => {
    fake.getHistogram.mockResolvedValue([]);
    const result = await runToolContract(inaturalistGetHistogram, {
      user_id: 1,
      user_login: '',
    });
    expect(result.isError).toBeFalsy();
    expect(fake.getHistogram.mock.calls[0]?.[0]).toMatchObject({
      user_id: 1,
      user_login: undefined,
    });
  });
  it.each(['unknown_user', 'unknown_project_id'] as const)(
    'declares %s recovery on both surfaces',
    async (reason) => {
      fake.getHistogram.mockRejectedValue(
        new McpError(JsonRpcErrorCode.ValidationError, 'Unknown upstream filter.', { reason }),
      );
      const result = await runToolContract(inaturalistGetHistogram, {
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
    fake.getHistogram.mockResolvedValue([]);
    const result = await runToolContract(inaturalistGetHistogram, {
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

describe('format()', () => {
  it('renders the header line with next_bucket_offset and a two-column markdown table', () => {
    const result = {
      interval: 'month_of_year' as const,
      buckets: [
        { key: '1', count: 0 },
        { key: '2', count: 5 },
      ],
      total: 5,
      next_bucket_offset: null,
    };
    const [block] = inaturalistGetHistogram.format?.(result) ?? [];
    const text = block && 'text' in block ? block.text : '';

    expect(text).toContain(
      '**interval:** month_of_year · **total:** 5 observations in the upstream window · 2 buckets shown · **next_bucket_offset:** null',
    );
    expect(text).toContain('| key | count |');
    expect(text).toContain('| 1 | 0 |');
    expect(text).toContain('| 2 | 5 |');
  });

  it('renders numeric next_bucket_offset and an empty table when there are no buckets', () => {
    const [emptyBlock] =
      inaturalistGetHistogram.format?.({
        interval: 'year',
        buckets: [],
        total: 0,
        next_bucket_offset: null,
      }) ?? [];
    const emptyText = emptyBlock && 'text' in emptyBlock ? emptyBlock.text : '';

    expect(emptyText).toContain(
      '**interval:** year · **total:** 0 observations in the upstream window · 0 buckets shown · **next_bucket_offset:** null',
    );
    expect(emptyText).toContain('|:--|--:|');

    const [pagedBlock] =
      inaturalistGetHistogram.format?.({
        interval: 'hour',
        buckets: [{ key: '2021-01-29T03:00:00Z', count: 1 }],
        total: 6_303,
        next_bucket_offset: 25_000,
      }) ?? [];
    const pagedText = pagedBlock && 'text' in pagedBlock ? pagedBlock.text : '';
    expect(pagedText).toContain(
      '**interval:** hour · **total:** 6303 observations in the upstream window · 1 buckets shown · **next_bucket_offset:** 25000',
    );
  });

  it('passes MCP definition lint rules including format-parity with zero diagnostics', () => {
    const report = validateDefinitions({ tools: [inaturalistGetHistogram] });
    expect(report.errors).toEqual([]);
    expect(report.warnings).toEqual([]);
    expect(report.passed).toBe(true);
  });
});

describe('working 0.4.0 valid listed annotation characterization', () => {
  it('stays silent on valid listed pairs with non-zero buckets and retains generic pairing guidance when a valid pair returns 0', async () => {
    fake.getHistogram.mockResolvedValueOnce([{ key: '6', count: 5_755 }]);
    const hit = await runToolContract(inaturalistGetHistogram, {
      place_id: 31,
      taxon_id: 48662,
      term_id: [1],
      term_value_id: [6],
    });
    expect(hit.isError).toBeFalsy();
    expect(hit.structuredContent).not.toHaveProperty('notice');

    fake.getHistogram.mockResolvedValueOnce(
      Array.from({ length: 12 }, (_, i) => ({ key: String(i + 1), count: 0 })),
    );
    const zeroValid = await runToolContract(inaturalistGetHistogram, {
      place_id: 31,
      taxon_id: 48662,
      term_id: [12],
      term_value_id: [13],
    });
    expect(zeroValid.isError).toBeFalsy();
    const zeroText = (zeroValid.structuredContent as { notice?: string }).notice ?? '';
    expect(zeroText).toContain(
      'Check that each term_value_id belongs to its term_id with inaturalist_list_reference topic controlled_terms and taxon_id, or drop the annotation filter.',
    );
    expect(JSON.stringify(zeroValid.content)).toContain(
      'Check that each term_value_id belongs to its term_id with inaturalist_list_reference topic controlled_terms and taxon_id',
    );
  });
});

describe('issue #82 & fold-in — histogram annotation membership notices and term_id-only zero-hit check', () => {
  it('omits term_value_id from zero-hit guidance when term_id was supplied alone (fold-in) and names parent 17 on [1]+[18]', async () => {
    const http = createFetchMock([
      {
        match: (req) =>
          new URL(req.url).origin === 'https://api.inaturalist.org' &&
          new URL(req.url).pathname === '/v1/observations/histogram',
        respond: () =>
          Response.json({
            results: {
              month_of_year: Object.fromEntries(
                Array.from({ length: 12 }, (_, i) => [String(i + 1), 0]),
              ),
            },
          }),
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
                id: 12,
                label: 'Flowers and Fruits',
                multivalued: true,
                values: [{ id: 13, label: 'Flowers', blocking: false }],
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
      const termOnly = await runToolContract(inaturalistGetHistogram, {
        taxon_id: 48662,
        term_id: [12],
      });
      expect(termOnly.isError).toBeFalsy();
      const termOnlyNotice = (termOnly.structuredContent as { notice?: string }).notice ?? '';
      expect(termOnlyNotice).toContain(
        'Check term_id with inaturalist_list_reference topic controlled_terms and taxon_id, or drop the annotation filter.',
      );
      expect(termOnlyNotice).not.toContain('term_value_id');
      expect(JSON.stringify(termOnly.content)).not.toContain('term_value_id');

      const mismatch = await runToolContract(inaturalistGetHistogram, {
        place_id: 31,
        taxon_id: 48662,
        term_id: [1],
        term_value_id: [18],
      });
      expect(mismatch.isError).toBeFalsy();
      const mismatchNotice = (mismatch.structuredContent as { notice?: string }).notice ?? '';
      expect(mismatchNotice).toContain('18 (Alive)');
      expect(mismatchNotice).toContain('17 (Alive or Dead)');
      expect(mismatchNotice).not.toContain('Check that each term_value_id belongs to its term_id');
      expect(JSON.stringify(mismatch.content)).toContain('17 (Alive or Dead)');
    } finally {
      http.restore();
    }
  });

  it('composes membership, unlisted, and unchecked notices with truncated slice continuation and past-end bucket_offset (#83), and skips supplemental calls on primary failure', async () => {
    const oversized = Array.from({ length: 25_001 }, (_, i) => ({
      key: new Date(Date.UTC(1950, 0, i + 1)).toISOString().slice(0, 10),
      count: 1,
    }));
    fake.getHistogram.mockResolvedValue(oversized);
    const truncatedUnlisted = await runToolContract(inaturalistGetHistogram, {
      interval: 'day',
      d1: '1950-01-01',
      term_id: [1, 999],
    });
    expect(truncatedUnlisted.isError).toBeFalsy();
    const truncNotice = (truncatedUnlisted.structuredContent as { notice?: string }).notice ?? '';
    expect(truncNotice).toContain('Multiple annotation values match any one annotation');
    expect(truncNotice).toContain('term_id 999 is unlisted in controlled_terms');
    expect(truncNotice).toContain('bucket_offset: 25000 (next_bucket_offset)');
    expect(JSON.stringify(truncatedUnlisted.content)).toContain(
      'term_id 999 is unlisted in controlled_terms',
    );

    fake.getHistogram.mockResolvedValue([{ key: '1', count: 5 }]);
    const pastEndWithMismatch = await runToolContract(inaturalistGetHistogram, {
      term_id: [1],
      term_value_id: [6, 18],
      bucket_offset: 12,
    });
    expect(pastEndWithMismatch.isError).toBeFalsy();
    const pastEndNotice =
      (pastEndWithMismatch.structuredContent as { notice?: string }).notice ?? '';
    expect(pastEndNotice).toContain('18 (Alive)');
    expect(pastEndNotice).toContain('bucket_offset 12 is past the end');

    fake.getControlledTermsSupplemental.mockResolvedValue(undefined);
    fake.getHistogram.mockResolvedValue([{ key: '1', count: 0 }]);
    const uncheckedZero = await runToolContract(inaturalistGetHistogram, {
      term_id: [1],
      term_value_id: [18],
    });
    const uncheckedNotice = (uncheckedZero.structuredContent as { notice?: string }).notice ?? '';
    expect(uncheckedNotice).toContain(
      'Annotation IDs (term_id and term_value_id) were not checked against controlled_terms',
    );
    expect(uncheckedNotice).not.toContain('Check that each term_value_id belongs to its term_id');
    expect(JSON.stringify(uncheckedZero.content)).toContain('not checked against controlled_terms');

    fake.getControlledTermsSupplemental.mockClear();
    fake.getHistogram.mockRejectedValueOnce(
      new McpError(JsonRpcErrorCode.ValidationError, 'Unknown place', {
        reason: 'unknown_place_id',
        retryable: false,
      }),
    );
    const failed = await runToolContract(inaturalistGetHistogram, {
      place_id: 99999999,
      term_id: [1],
    });
    expect(failed.isError).toBe(true);
    expect(fake.getControlledTermsSupplemental).not.toHaveBeenCalled();
  });
});

describe('issue #106 — by_annotation monthly annotation curves', () => {
  const ohioMonarchRaw = {
    total_results: 2,
    page: 1,
    per_page: 2,
    results: [
      {
        count: 12_489,
        month_of_year: {
          '1': 2,
          '2': 0,
          '3': 0,
          '4': 12,
          '5': 174,
          '6': 547,
          '7': 2838,
          '8': 4315,
          '9': 3560,
          '10': 952,
          '11': 84,
          '12': 5,
        },
        controlled_attribute: { id: 1, label: 'Life Stage' },
        controlled_value: { id: 2, label: 'Adult' },
      },
      {
        count: 5_762,
        month_of_year: {
          '1': 0,
          '2': 0,
          '3': 0,
          '4': 6,
          '5': 70,
          '6': 445,
          '7': 1537,
          '8': 2345,
          '9': 1293,
          '10': 65,
          '11': 1,
          '12': 0,
        },
        controlled_attribute: { id: 1, label: 'Life Stage' },
        controlled_value: { id: 6, label: 'Larva' },
      },
    ],
  };

  it('leaves omitted and false by_annotation unchanged (1 request, no annotation_series)', async () => {
    const http = createFetchMock([
      {
        match: (req) => new URL(req.url).pathname === '/v1/observations/histogram',
        respond: () => Response.json({ results: { month_of_year: { '1': 0, '8': 10 } } }),
      },
      {
        match: 'https://api.inaturalist.org/v1/taxa/48662',
        respond: () =>
          Response.json({
            results: [{ id: 48662, name: 'Danaus plexippus', is_active: true }],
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
      for (const extra of [{}, { by_annotation: false }]) {
        const result = await runToolContract(inaturalistGetHistogram, {
          taxon_id: 48662,
          place_id: 31,
          ...extra,
        });
        expect(result.isError).toBeFalsy();
        expect(result.structuredContent).not.toHaveProperty('annotation_series');
        expect(JSON.stringify(result.content)).not.toContain('Annotation series');
      }
      expect(
        http.calls.filter(
          (call) => new URL(call.request.url).pathname === '/v1/observations/popular_field_values',
        ),
      ).toHaveLength(0);
    } finally {
      http.restore();
    }
  });

  it.each([
    { interval: 'week_of_year', date_field: 'observed' },
    { interval: 'year', date_field: 'observed' },
    { interval: 'month', date_field: 'observed' },
    { interval: 'week', date_field: 'observed' },
    { interval: 'day', date_field: 'observed' },
    { interval: 'hour', date_field: 'observed' },
    { interval: 'month_of_year', date_field: 'created' },
    { interval: 'day', date_field: 'created' },
  ] as const)(
    'rejects by_annotation: true pre-I/O for %j naming both required settings',
    async (args) => {
      const result = await runToolContract(inaturalistGetHistogram, {
        ...args,
        by_annotation: true,
      });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.ValidationError,
          message: expect.stringMatching(/month_of_year.*observed/),
          data: {
            reason: 'by_annotation_not_applicable',
            recovery: { hint: expect.stringMatching(/month_of_year.*observed/) },
          },
        },
      });
      const text = JSON.stringify(result.content);
      expect(text).toContain('month_of_year');
      expect(text).toContain('observed');
      expect(fake.getHistogram).not.toHaveBeenCalled();
      expect(fake.getAnnotationSeries).not.toHaveBeenCalled();
    },
  );

  it('fetches both endpoints with matching cohort filters (without interval/date_field on popular_field_values) and renders all fields on both surfaces', async () => {
    const http = createFetchMock([
      {
        match: (req) => new URL(req.url).pathname === '/v1/observations/histogram',
        respond: () =>
          Response.json({
            results: {
              month_of_year: {
                '1': 2,
                '2': 0,
                '3': 0,
                '4': 18,
                '5': 244,
                '6': 992,
                '7': 4375,
                '8': 6660,
                '9': 4853,
                '10': 1017,
                '11': 85,
                '12': 5,
              },
            },
          }),
      },
      {
        match: (req) => new URL(req.url).pathname === '/v1/observations/popular_field_values',
        respond: () => Response.json(ohioMonarchRaw),
      },
      {
        match: 'https://api.inaturalist.org/v1/taxa/48662',
        respond: () =>
          Response.json({
            results: [{ id: 48662, name: 'Danaus plexippus', is_active: true }],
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
      const result = await runToolContract(inaturalistGetHistogram, {
        taxon_id: 48662,
        place_id: 31,
        interval: '',
        date_field: '',
        d1: '2020-01-01',
        d2: '2025-12-31',
        created_d1: '2020-01-01',
        created_d2: '2026-01-01',
        user_login: 'kueda',
        project_id: 227779,
        iconic_taxa: ['Insecta'],
        by_annotation: true,
      });

      expect(result.isError).toBeFalsy();
      const histCall = http.calls.find(
        (c) => new URL(c.request.url).pathname === '/v1/observations/histogram',
      );
      const pfvCall = http.calls.find(
        (c) => new URL(c.request.url).pathname === '/v1/observations/popular_field_values',
      );
      expect(histCall).toBeDefined();
      expect(pfvCall).toBeDefined();

      const pfvParams = Object.fromEntries(new URL(pfvCall!.request.url).searchParams);
      expect(pfvParams).toEqual({
        captive: 'false',
        created_d1: '2020-01-01',
        created_d2: '2026-01-01',
        d1: '2020-01-01',
        d2: '2025-12-31',
        iconic_taxa: 'Insecta',
        place_id: '31',
        project_id: '227779',
        quality_grade: 'research',
        taxon_id: '48662',
        user_login: 'kueda',
      });
      expect(pfvParams).not.toHaveProperty('interval');
      expect(pfvParams).not.toHaveProperty('date_field');

      const sc = result.structuredContent as {
        annotation_series: Array<{
          attribute: string | null;
          term_id: number | null;
          value: string | null;
          term_value_id: number | null;
          total: number;
          buckets: Array<{ key: string; count: number }>;
        }>;
      };
      expect(sc.annotation_series).toHaveLength(2);
      expect(sc.annotation_series[0]).toMatchObject({
        attribute: 'Life Stage',
        term_id: 1,
        value: 'Adult',
        term_value_id: 2,
        total: 12_489,
      });
      expect(sc.annotation_series[1]).toMatchObject({
        attribute: 'Life Stage',
        term_id: 1,
        value: 'Larva',
        term_value_id: 6,
        total: 5_762,
      });
      expect(sc.annotation_series[1]!.buckets.slice(5, 9)).toEqual([
        { key: '6', count: 445 },
        { key: '7', count: 1537 },
        { key: '8', count: 2345 },
        { key: '9', count: 1293 },
      ]);

      const text = (result.content ?? [])
        .map((block) => ('text' in block ? block.text : ''))
        .join('\n');
      expect(text).toContain('### Annotation series');
      expect(text).toContain('Life Stage = Adult');
      expect(text).toContain('Life Stage = Larva');
      expect(text).toContain('term_id 1');
      expect(text).toContain('term_value_id 6');
      expect(text).toContain('5762');
      expect(text).toContain('6: 445');
      expect(text).toContain('8: 2345');

      // Repeat the exact call on the same context state: 0 additional upstream requests
      const ctx = createMockContext({ errors: inaturalistGetHistogram.errors });
      const parsed = inaturalistGetHistogram.input.parse({
        taxon_id: 48662,
        place_id: 31,
        by_annotation: true,
      });
      const callsBefore = http.calls.length;
      const first = await inaturalistGetHistogram.handler(parsed, ctx);
      const callsAfterFirst = http.calls.length;
      const repeat = await inaturalistGetHistogram.handler(parsed, ctx);
      expect(callsAfterFirst - callsBefore).toBe(3); // histogram + popular_field_values + supplemental taxa/48662
      expect(http.calls.length - callsAfterFirst).toBe(0);
      expect(repeat).toEqual(first);
    } finally {
      http.restore();
    }
  });

  it('preserves undated casual count > 12-month sum (02-monarch-global) and co-occurring annotations on term_id/term_value_id filter (10-monarch-ohio-larva)', async () => {
    const http = createFetchMock([
      {
        match: (req) => new URL(req.url).pathname === '/v1/observations/histogram',
        respond: () =>
          Response.json({
            results: { month_of_year: { '6': 444, '7': 1535, '8': 2345, '9': 1293 } },
          }),
      },
      {
        match: (req) => new URL(req.url).pathname === '/v1/observations/popular_field_values',
        respond: (req) => {
          const sp = new URL(req.url).searchParams;
          if (sp.get('term_id') === '1' && sp.get('term_value_id') === '6') {
            return Response.json({
              total_results: 2,
              results: [
                {
                  count: 5759,
                  month_of_year: {
                    '1': 0,
                    '2': 0,
                    '3': 0,
                    '4': 6,
                    '5': 70,
                    '6': 444,
                    '7': 1535,
                    '8': 2345,
                    '9': 1293,
                    '10': 65,
                    '11': 1,
                    '12': 0,
                  },
                  controlled_attribute: { id: 1, label: 'Life Stage' },
                  controlled_value: { id: 6, label: 'Larva' },
                },
                {
                  count: 1169,
                  month_of_year: {
                    '1': 0,
                    '2': 0,
                    '3': 0,
                    '4': 1,
                    '5': 16,
                    '6': 76,
                    '7': 283,
                    '8': 529,
                    '9': 249,
                    '10': 14,
                    '11': 1,
                    '12': 0,
                  },
                  controlled_attribute: { id: 17, label: 'Alive or Dead' },
                  controlled_value: { id: 18, label: 'Alive' },
                },
              ],
            });
          }
          return Response.json({
            total_results: 1,
            results: [
              {
                count: 351_605,
                month_of_year: {
                  '1': 6988,
                  '2': 7213,
                  '3': 11708,
                  '4': 14888,
                  '5': 15149,
                  '6': 18059,
                  '7': 60454,
                  '8': 70462,
                  '9': 62424,
                  '10': 52590,
                  '11': 21794,
                  '12': 9458,
                },
                controlled_attribute: { id: 1, label: 'Life Stage' },
                controlled_value: { id: 2, label: 'Adult' },
              },
            ],
          });
        },
      },
      {
        match: 'https://api.inaturalist.org/v1/taxa/48662',
        respond: () =>
          Response.json({
            results: [{ id: 48662, name: 'Danaus plexippus', is_active: true }],
          }),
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
            ],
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
      const globalResult = await runToolContract(inaturalistGetHistogram, {
        taxon_id: 48662,
        quality_grade: ['research', 'needs_id', 'casual'],
        by_annotation: true,
      });
      expect(globalResult.isError).toBeFalsy();
      expect(globalResult.structuredContent).toMatchObject({
        annotation_series: [{ value: 'Adult', total: 351_605 }],
      });

      const larvaResult = await runToolContract(inaturalistGetHistogram, {
        taxon_id: 48662,
        place_id: 31,
        term_id: [1],
        term_value_id: [6],
        by_annotation: true,
      });
      expect(larvaResult.isError).toBeFalsy();
      expect(larvaResult.structuredContent).toMatchObject({
        annotation_series: [
          { attribute: 'Life Stage', term_id: 1, value: 'Larva', term_value_id: 6, total: 5759 },
          {
            attribute: 'Alive or Dead',
            term_id: 17,
            value: 'Alive',
            term_value_id: 18,
            total: 1169,
          },
        ],
      });
    } finally {
      http.restore();
    }
  });

  it('returns annotation_series: [] with explicit empty text on an empty cohort (12-empty-cohort)', async () => {
    fake.getHistogram.mockResolvedValue(
      Array.from({ length: 12 }, (_, i) => ({ key: String(i + 1), count: 0 })),
    );
    fake.getAnnotationSeries.mockResolvedValue([]);

    const result = await runToolContract(inaturalistGetHistogram, {
      taxon_id: 48662,
      place_id: 31,
      d1: '1900-01-01',
      d2: '1900-01-02',
      by_annotation: true,
    });

    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      total: 0,
      annotation_series: [],
    });
    const text = (result.content ?? [])
      .map((block) => ('text' in block ? block.text : ''))
      .join('\n');
    expect(text).toContain('### Annotation series');
    expect(text).toContain('No annotated observations were recorded for this cohort.');
  });

  it('propagates primary errors from popular_field_values and skips supplemental lookups', async () => {
    fake.getHistogram.mockResolvedValue([{ key: '1', count: 5 }]);
    fake.getAnnotationSeries.mockRejectedValue(
      new McpError(JsonRpcErrorCode.ServiceUnavailable, 'Upstream 503'),
    );

    const result = await runToolContract(inaturalistGetHistogram, {
      taxon_id: 48662,
      term_id: [1],
      by_annotation: true,
    });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.ServiceUnavailable },
    });
    expect(fake.getTaxonLifecycle).not.toHaveBeenCalled();
    expect(fake.getControlledTermsSupplemental).not.toHaveBeenCalled();
  });

  it('keeps annotation_series intact when bucket_offset slices or passes the end of buckets', async () => {
    const months = Array.from({ length: 12 }, (_, i) => ({ key: String(i + 1), count: i + 1 }));
    const series = [
      {
        attribute: 'Life Stage',
        term_id: 1,
        value: 'Larva',
        term_value_id: 6,
        total: 78,
        buckets: months,
      },
    ];
    fake.getHistogram.mockResolvedValue(months);
    fake.getAnnotationSeries.mockResolvedValue(series);

    const sliced = await runToolContract(inaturalistGetHistogram, {
      by_annotation: true,
      bucket_offset: 6,
    });
    expect(sliced.isError).toBeFalsy();
    expect(sliced.structuredContent).toMatchObject({
      buckets: months.slice(6),
      annotation_series: series,
    });

    const pastEnd = await runToolContract(inaturalistGetHistogram, {
      by_annotation: true,
      bucket_offset: 12,
    });
    expect(pastEnd.isError).toBeFalsy();
    expect(pastEnd.structuredContent).toMatchObject({
      buckets: [],
      annotation_series: series,
      notice: expect.stringContaining('bucket_offset 12 is past the end'),
    });
  });

  it('escapes annotation_series labels for CommonMark round-trip and handles null labels/ids', () => {
    const nastyAttr = '[Life] *Stage* `tick` &amp;\r\nnext';
    const nastyVal = '<b>Larva</b> _stage_';
    const [block] =
      inaturalistGetHistogram.format?.({
        interval: 'month_of_year',
        buckets: [{ key: '1', count: 1 }],
        total: 1,
        next_bucket_offset: null,
        annotation_series: [
          {
            attribute: nastyAttr,
            term_id: 1,
            value: nastyVal,
            term_value_id: 6,
            total: 1,
            buckets: [{ key: '1', count: 1 }],
          },
          {
            attribute: null,
            term_id: null,
            value: null,
            term_value_id: null,
            total: 0,
            buckets: [{ key: '1', count: 0 }],
          },
        ],
      }) ?? [];
    const text = block && 'text' in block ? block.text : '';
    expect(markdownText(text)).toContain(nastyAttr);
    expect(markdownText(text)).toContain(nastyVal);
    expect(
      markdownNodes(text).filter((node) => node.type === 'code' || node.type === 'html_inline'),
    ).toEqual([]);
    expect(text).toContain(
      'undecoded attribute = undecoded value — total 0 · term_id not published · term_value_id not published',
    );
  });
});
