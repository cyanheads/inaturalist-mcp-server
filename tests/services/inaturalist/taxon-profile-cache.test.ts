/**
 * @fileoverview A supplemental status lookup can seed a later full profile.
 * @module tests/services/inaturalist/taxon-profile-cache.test
 */
import { createFetchMock, createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { expect, it, vi } from 'vitest';
import { INaturalistService } from '@/services/inaturalist/inaturalist-service.js';

const profile = 'https://api.inaturalist.org/v1/taxa/5112';
const status = { is_active: false, current_synonymous_taxon_ids: [1579017] };
const record = { id: 5112, name: 'Accipiter cooperii', ...status };

function service() {
  return new INaturalistService({
    userAgent: 'test',
    dailyRequestBudget: 10,
    maxConcurrentRequests: 1,
    minRequestIntervalMs: 0,
  });
}

it.each([{ children: {} }, { taxon_photos: [null] }, { name: 42 }, { name: undefined }])(
  'keeps verified status without seeding a broken profile from %j',
  async (bad) => {
    const http = createFetchMock([
      { match: profile, once: true, respond: Response.json({ results: [{ ...record, ...bad }] }) },
      { match: profile, respond: Response.json({ results: [record] }) },
    ]);
    http.install();
    try {
      const ctx = createMockContext();
      const api = service();
      expect(await api.getTaxonLifecycle(5112, ctx)).toEqual(status);
      expect(await api.getTaxon(5112, ctx)).toMatchObject({ name: 'Accipiter cooperii' });
      expect(http.calls).toHaveLength(2);
    } finally {
      http.restore();
    }
  },
);

it.each(['get', 'set'] as const)('preserves status on a cache %s transport failure', async (op) => {
  const http = createFetchMock([{ match: profile, respond: Response.json({ results: [record] }) }]);
  http.install();
  try {
    const ctx = createMockContext();
    const cause = Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' });
    vi.spyOn(ctx.state, op).mockRejectedValueOnce(new TypeError('fetch failed', { cause }));
    expect(await service().getTaxonLifecycle(5112, ctx)).toEqual(status);
    expect(http.calls).toHaveLength(1);
  } finally {
    http.restore();
  }
});
