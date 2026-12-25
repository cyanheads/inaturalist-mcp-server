/**
 * @fileoverview Tests for inaturalist_list_reference — the static vocabulary
 * arm, the live controlled_terms arm (with and without observed usage), the
 * taxon_id_not_applicable contract, and format() parity on both surfaces.
 * @module tests/mcp-server/tools/definitions/inaturalist-list-reference.tool.test
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { validateDefinitions } from '@cyanheads/mcp-ts-core/linter';
import {
  createFetchMock,
  createMockContext,
  getEnrichment,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { inaturalistListReference } from '@/mcp-server/tools/definitions/inaturalist-list-reference.tool.js';
import {
  getINaturalistService,
  INaturalistService,
} from '@/services/inaturalist/inaturalist-service.js';
import {
  asService,
  createFakeService,
  resetFakeService,
} from '../../../helpers/fake-inaturalist-service.js';
import { controlledTerm, observedUsage } from '../../../helpers/fixtures.js';
import { markdownNodes, markdownText } from '../../../helpers/rendering-commonmark.js';

describe('literal vocabulary rendering', () => {
  it('renders filter codes in a prose slot that decodes escapes', () => {
    const code = '[literal] &amp; `tick`\r\nend';
    const [block] =
      inaturalistListReference.format?.({
        topic: 'ranks',
        source: 'static',
        entries: [{ code, label: '<b>rank</b>' }],
      }) ?? [];
    const text = block && 'text' in block ? block.text : '';
    expect(markdownText(text)).toContain(code);
    expect(
      markdownNodes(text).filter((node) => node.type === 'code' || node.type === 'html_inline'),
    ).toEqual([]);
  });
});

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

describe('static topics', () => {
  it('serves quality_grades statically, without touching the service', async () => {
    const ctx = createMockContext({ errors: inaturalistListReference.errors });
    const input = inaturalistListReference.input.parse({ topic: 'quality_grades' });
    const result = await inaturalistListReference.handler(input, ctx);

    expect(result.source).toBe('static');
    expect(result.entries.length).toBeGreaterThan(0);
    expect(result.entries.every((entry) => entry.code !== undefined)).toBe(true);
    expect(fake.getControlledTerms).not.toHaveBeenCalled();
  });

  it('serves the 14-entry iconic_taxa table', async () => {
    const ctx = createMockContext({ errors: inaturalistListReference.errors });
    const input = inaturalistListReference.input.parse({ topic: 'iconic_taxa' });
    const result = await inaturalistListReference.handler(input, ctx);

    expect(result).toEqual(expect.schemaMatching(inaturalistListReference.output));
    expect(result.entries).toHaveLength(14);
  });

  it('renders a header line and one bullet per static entry, with notes indented beneath', async () => {
    const ctx = createMockContext({ errors: inaturalistListReference.errors });
    const input = inaturalistListReference.input.parse({ topic: 'licenses' });
    const result = await inaturalistListReference.handler(input, ctx);
    const [block] = inaturalistListReference.format?.(result) ?? [];
    const text = block && 'text' in block ? block.text : '';

    expect(text).toContain('**licenses** — source: static');
    expect(markdownText(text)).toContain('code cc0');
    const nullEntryLine = text.split('\n').find((line) => line.includes('All rights reserved'));
    expect(nullEntryLine).toContain('code null');
  });
});

describe('conservation_status_codes', () => {
  it('serves the nine iucn levels on both surfaces, NE and DD last and marked as not csi values', async () => {
    const result = await runToolContract(inaturalistListReference, {
      topic: 'conservation_status_codes',
    });
    expect(result.isError).toBeFalsy();
    const { entries } = result.structuredContent as {
      entries: Array<{ code: string; label: string; notes?: string }>;
    };
    expect(entries.map((entry) => entry.code)).toEqual([
      'LC',
      'NT',
      'VU',
      'EN',
      'CR',
      'EW',
      'EX',
      'NE',
      'DD',
    ]);
    expect(entries[2]).toEqual({ code: 'VU', label: 'Vulnerable', notes: 'iucn 30.' });
    expect(entries[7]).toMatchObject({ code: 'NE', notes: expect.stringMatching(/^iucn 0\. /) });
    const text = markdownText(
      (result.content ?? []).map((block) => ('text' in block ? block.text : '')).join('\n'),
    );
    expect(text).toContain('Vulnerable · code VU\niucn 30.');
    for (const entry of entries) {
      expect(text).toContain(`code ${entry.code}`);
      expect(text).toContain(entry.notes ?? '');
    }
    expect(fake.getControlledTerms).not.toHaveBeenCalled();
  });
});

describe('controlled_terms (live) topic', () => {
  it('fetches the vocabulary from the service when taxon_id is omitted', async () => {
    fake.getControlledTerms.mockResolvedValue([controlledTerm()]);
    const ctx = createMockContext({ errors: inaturalistListReference.errors });
    const input = inaturalistListReference.input.parse({ topic: 'controlled_terms' });
    const result = await inaturalistListReference.handler(input, ctx);

    expect(result.source).toBe('upstream');
    expect(result.entries).toEqual([
      {
        id: 1,
        label: 'Life Stage',
        multivalued: false,
        values: [
          { id: 2, label: 'Adult', blocking: false },
          { id: 6, label: 'Larva', blocking: false },
        ],
      },
    ]);
    expect(result.observed_usage).toBeUndefined();
  });

  it('adds observed usage, most-used first, when taxon_id is given', async () => {
    fake.getControlledTerms.mockResolvedValue([controlledTerm()]);
    fake.getObservedUsage.mockResolvedValue([
      observedUsage({ count: 336_576 }),
      observedUsage({ attribute: 'Life Stage', value: 'Larva', count: 127_161 }),
    ]);
    const ctx = createMockContext({ errors: inaturalistListReference.errors });
    const input = inaturalistListReference.input.parse({
      topic: 'controlled_terms',
      taxon_id: 48662,
    });
    const result = await inaturalistListReference.handler(input, ctx);

    expect(fake.getObservedUsage).toHaveBeenCalledWith(48662, ctx);
    expect(result.observed_usage).toHaveLength(2);
    expect(getEnrichment(ctx).notice).toBeUndefined();

    const [block] = inaturalistListReference.format?.(result) ?? [];
    const text = block && 'text' in block ? block.text : '';
    expect(text).toContain('### Observed usage');
    expect(text).toContain('336576 observations');
    expect(text).toMatch(/worldwide.*quality grade.*wild.*captive/i);
  });

  it('discloses worldwide all-grade wild-and-captive scope in descriptions and passes lint', () => {
    expect(inaturalistListReference.description).toMatch(
      /worldwide.*quality grade.*wild.*captive/i,
    );
    expect(inaturalistListReference.input.shape.taxon_id.description).toMatch(
      /worldwide.*quality grade.*wild.*captive/i,
    );
    expect(inaturalistListReference.output.shape.observed_usage.description).toMatch(
      /worldwide.*quality grade.*wild.*captive/i,
    );
    const observedItemShape =
      inaturalistListReference.output.shape.observed_usage.unwrap().element.shape;
    expect(observedItemShape.count.description).toMatch(/worldwide.*quality grade.*wild.*captive/i);
    const report = validateDefinitions({ tools: [inaturalistListReference] });
    expect(report.errors).toEqual([]);
    expect(report.warnings).toEqual([]);
    expect(report.passed).toBe(true);
  });

  it('carries the attribute and value ids on each observed_usage row, on both surfaces', async () => {
    fake.getControlledTerms.mockResolvedValue([controlledTerm()]);
    fake.getObservedUsage.mockResolvedValue([
      observedUsage({ term_id: 1, term_value_id: 7, value: 'Egg', count: 5 }),
      observedUsage({
        attribute: 'Evidence of Presence',
        term_id: 22,
        value: 'Egg',
        term_value_id: 30,
        count: 3,
      }),
    ]);

    const result = await runToolContract(inaturalistListReference, {
      topic: 'controlled_terms',
      taxon_id: 48662,
    });

    expect(result.isError).toBeFalsy();
    expect(
      (result.structuredContent as { observed_usage: unknown[] }).observed_usage,
    ).toMatchObject([
      { attribute: 'Life Stage', term_id: 1, value: 'Egg', term_value_id: 7, count: 5 },
      { attribute: 'Evidence of Presence', term_id: 22, value: 'Egg', term_value_id: 30, count: 3 },
    ]);
    const text = (result.content ?? [])
      .map((block) => ('text' in block ? block.text : ''))
      .join('');
    expect(text).toContain('- Life Stage = Egg — 5 observations · term_id 1 · term_value_id 7');
    expect(text).toContain(
      '- Evidence of Presence = Egg — 3 observations · term_id 22 · term_value_id 30',
    );
  });

  it('renders a missing id as not published rather than inventing one', () => {
    const [block] =
      inaturalistListReference.format?.({
        topic: 'controlled_terms',
        source: 'upstream',
        entries: [],
        observed_usage: [
          { attribute: null, term_id: null, value: null, term_value_id: null, count: 2 },
        ],
      }) ?? [];
    const text = block && 'text' in block ? block.text : '';

    expect(text).toContain(
      '- undecoded attribute = undecoded value — 2 observations · term_id not published · term_value_id not published',
    );
  });

  it('reports a notice when the requested taxon has no observed usage yet', async () => {
    fake.getControlledTerms.mockResolvedValue([controlledTerm()]);
    fake.getObservedUsage.mockResolvedValue([]);
    const ctx = createMockContext({ errors: inaturalistListReference.errors });
    const input = inaturalistListReference.input.parse({ topic: 'controlled_terms', taxon_id: 1 });
    const result = await inaturalistListReference.handler(input, ctx);

    expect(result.observed_usage).toEqual([]);
    expect(getEnrichment(ctx).notice).toBe(
      'No annotations have been recorded for this taxon yet; the full vocabulary above still applies.',
    );
  });

  it('renders multivalued flag and nested values for a live controlled_terms entry', async () => {
    fake.getControlledTerms.mockResolvedValue([controlledTerm({ multivalued: true })]);
    const ctx = createMockContext({ errors: inaturalistListReference.errors });
    const input = inaturalistListReference.input.parse({ topic: 'controlled_terms' });
    const result = await inaturalistListReference.handler(input, ctx);
    const [block] = inaturalistListReference.format?.(result) ?? [];
    const text = block && 'text' in block ? block.text : '';

    expect(text).toContain('multivalued: true');
    expect(text).toContain('Larva (id 6, blocking: false)');
  });
});

describe('errors', () => {
  it('declares the service-thrown daily budget refusal inline', () => {
    expect(inaturalistListReference.errors).toContainEqual({
      reason: 'rate_budget_exhausted',
      code: JsonRpcErrorCode.RateLimited,
      when: 'This server has spent its daily iNaturalist request budget for the current UTC day.',
      recovery:
        'The upstream daily request allowance is spent; retry after the next UTC midnight, or raise INATURALIST_DAILY_REQUEST_BUDGET only if this deployment does not share an egress IP.',
      retryable: false,
      thrownBy: 'service',
    });
  });

  it('throws taxon_id_not_applicable when taxon_id is given with a non-controlled_terms topic', async () => {
    const ctx = createMockContext({ errors: inaturalistListReference.errors });
    const input = inaturalistListReference.input.parse({ topic: 'ranks', taxon_id: 48662 });

    await expect(inaturalistListReference.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'taxon_id_not_applicable' },
    });
    expect(fake.getControlledTerms).not.toHaveBeenCalled();
  });

  it('propagates the service-thrown unknown_taxon_id error unchanged', async () => {
    fake.getControlledTerms.mockResolvedValue([controlledTerm()]);
    fake.getObservedUsage.mockRejectedValue(
      new McpError(
        JsonRpcErrorCode.ValidationError,
        'iNaturalist does not recognize that taxon_id.',
        { reason: 'unknown_taxon_id', retryable: false },
      ),
    );
    const ctx = createMockContext({ errors: inaturalistListReference.errors });
    const input = inaturalistListReference.input.parse({
      topic: 'controlled_terms',
      taxon_id: 999_999_999,
    });

    await expect(inaturalistListReference.handler(input, ctx)).rejects.toMatchObject({
      data: { reason: 'unknown_taxon_id' },
    });
  });

  it('carries the contract recovery for an upstream unknown taxon_id onto the wire', async () => {
    const http = createFetchMock([
      {
        match: /api\.inaturalist\.org\/v1\/controlled_terms$/,
        respond: () => Response.json({ total_results: 0, results: [] }),
      },
      {
        match: /api\.inaturalist\.org\/v1\/observations\/popular_field_values\?/,
        respond: () =>
          new Response(JSON.stringify({ error: 'Unknown taxon_id 999999999', status: 422 }), {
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
      const result = await runToolContract(inaturalistListReference, {
        topic: 'controlled_terms',
        taxon_id: 999_999_999,
      });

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
});
