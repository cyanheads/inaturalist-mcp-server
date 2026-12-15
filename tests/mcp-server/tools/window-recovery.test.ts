/**
 * @fileoverview Page-window recovery must lead to a request the destination accepts.
 * @module tests/mcp-server/tools/window-recovery.test
 */
import { createFetchMock, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { expect, it } from 'vitest';
import { inaturalistResolveName } from '@/mcp-server/tools/definitions/inaturalist-resolve-name.tool.js';
import { inaturalistSearchObservations } from '@/mcp-server/tools/definitions/inaturalist-search-observations.tool.js';
import { initINaturalistService } from '@/services/inaturalist/inaturalist-service.js';

it('resets the page before refining names and only suggests rank for taxon lookups', async () => {
  for (const type of ['any', 'taxon'] as const) {
    const result = await runToolContract(inaturalistResolveName, {
      q: 'blue',
      type,
      page: 333,
      limit: 31,
    });
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'result_window_exceeded' } },
    });
    for (const surface of [result.content, result.structuredContent]) {
      const text = JSON.stringify(surface);
      expect(text).toContain('earlier page');
      expect(text).toContain('page 1');
      expect(text).toContain('rank applies only to type taxon');
    }
  }
});

it('removes an out-of-window page before beginning an ID walk', async () => {
  const result = await runToolContract(inaturalistSearchObservations, { page: 51, per_page: 200 });
  expect(result.structuredContent).toMatchObject({
    error: { data: { reason: 'result_window_exceeded' } },
  });
  for (const surface of [result.content, result.structuredContent]) {
    expect(JSON.stringify(surface)).toContain('Omit page');
  }
});

it('does not suggest passing identification and geomodel filters to the histogram', async () => {
  initINaturalistService();
  const http = createFetchMock([
    { match: /observations\?/, respond: Response.json({ total_results: 0, results: [] }) },
  ]);
  http.install();
  try {
    const result = await runToolContract(inaturalistSearchObservations, {
      d1: '2026-01-01',
      ident_taxon_id: [1579017, 5097],
      expected_nearby: false,
    });
    expect(result.structuredContent).toMatchObject({ total_results: 0 });
    for (const surface of [result.content, result.structuredContent]) {
      const text = JSON.stringify(surface);
      expect(text).toContain('drop ident_taxon_id, drop expected_nearby');
      expect(text).toContain('Widen the range');
      expect(text).toContain('Dropping unsupported filters can change');
      expect(text).not.toContain('with the same filters');
    }
  } finally {
    http.restore();
  }
});
