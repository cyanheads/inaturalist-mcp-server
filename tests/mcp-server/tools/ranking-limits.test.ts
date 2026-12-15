/** @fileoverview Applied limits govern ranking windows, rows and composed notices. */
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { inaturalistGetLeaderboard } from '@/mcp-server/tools/definitions/inaturalist-get-leaderboard.tool.js';
import { inaturalistGetSimilarSpecies } from '@/mcp-server/tools/definitions/inaturalist-get-similar-species.tool.js';
import { inaturalistGetSpeciesCounts } from '@/mcp-server/tools/definitions/inaturalist-get-species-counts.tool.js';
import { getINaturalistService } from '@/services/inaturalist/inaturalist-service.js';
import {
  asService,
  createFakeService,
  resetFakeService,
} from '../../helpers/fake-inaturalist-service.js';
import { leaderboardEntry, similarSpecies, speciesCount } from '../../helpers/fixtures.js';

vi.mock('@/services/inaturalist/inaturalist-service.js', async (original) => ({
  ...(await original<typeof import('@/services/inaturalist/inaturalist-service.js')>()),
  getINaturalistService: vi.fn(),
}));
const fake = createFakeService();
beforeEach(() => {
  resetFakeService(fake);
  vi.mocked(getINaturalistService).mockReturnValue(asService(fake));
});

describe('ranking limits', () => {
  it('retains a full second page of 250 at the leaderboard boundary', async () => {
    fake.getLeaderboard.mockResolvedValue({
      total: 501,
      entries: Array.from({ length: 250 }, (_, i) => leaderboardEntry({ rank: 251 + i })),
    });
    const result = await runToolContract(inaturalistGetLeaderboard, {
      kind: 'observers',
      page: 2,
      per_page: 250,
    });
    expect(result.structuredContent).toMatchObject({ shown: 250, cap: 250, truncated: true });
    expect(JSON.stringify(result.content)).toContain('500-entry ceiling');
    expect(JSON.stringify(result.content)).toContain('500. **');
  });
  it.each(['observers', 'identifiers'] as const)(
    'applies the whole %s window before paging',
    async (kind) => {
      fake.getLeaderboard.mockResolvedValue({
        total: 501,
        entries: Array.from({ length: 500 }, (_, i) => leaderboardEntry({ rank: i + 1 })),
      });
      const result = await runToolContract(inaturalistGetLeaderboard, { kind, per_page: 501 });
      expect(fake.getLeaderboard.mock.calls[0]?.[1]).toMatchObject({ page: 1, per_page: 500 });
      expect(result.structuredContent).toMatchObject({
        shown: 500,
        cap: 500,
        truncated: true,
        notice: expect.stringContaining('per_page 501 was clamped to 500'),
      });
      const text = JSON.stringify(result.content);
      expect(text).toContain('500-entry ceiling');
      expect(text).toContain('per_page 501 was clamped to 500');
      expect(text).not.toContain('Raise page');
    },
  );
  it.each([251, 300, 500, 501])(
    'rejects page 2 × %i before I/O with whole-window recovery',
    async (per_page) => {
      const result = await runToolContract(inaturalistGetLeaderboard, {
        kind: 'observers',
        page: 2,
        per_page,
      });
      expect(result.structuredContent).toMatchObject({
        error: {
          data: {
            reason: 'leaderboard_window_exceeded',
            recovery: { hint: expect.stringContaining('page 1 with per_page 500') },
          },
        },
      });
      expect(JSON.stringify(result.content)).toContain('page 1 with per_page 500');
      expect(JSON.stringify(result.content)).not.toContain('empty page');
      expect(fake.getLeaderboard).not.toHaveBeenCalled();
    },
  );
  it.each([
    [1, 300, 400],
    [3, 166, 510],
  ])('recovers ranks past page %i × %i', async (page, per_page, total) => {
    fake.getLeaderboard.mockResolvedValue({
      total,
      entries: Array.from({ length: per_page }, (_, i) =>
        leaderboardEntry({ rank: (page - 1) * per_page + i + 1 }),
      ),
    });
    const result = await runToolContract(inaturalistGetLeaderboard, {
      kind: 'identifiers',
      page,
      per_page,
    });
    expect(result.structuredContent).toMatchObject({
      truncated: true,
      notice: expect.stringContaining('page 1 with per_page 500'),
    });
    const text = JSON.stringify(result.content);
    expect(text).toContain('page 1 with per_page 500');
    expect(text).not.toContain('ends at the 500');
    expect(text).not.toContain('Raise page');
  });
  it.each([0, 1, 500])(
    'composes species clamp and empty-array notices for %s returned rows',
    async (count) => {
      fake.getSpeciesCounts.mockResolvedValue({
        total: count === 0 ? 0 : 501,
        species: Array.from({ length: count }, (_, i) => speciesCount({ position: i + 1 })),
      });
      const result = await runToolContract(inaturalistGetSpeciesCounts, {
        per_page: 501,
        iconic_taxa: [],
      });
      expect(result.isError).toBeFalsy();
      expect(fake.getSpeciesCounts.mock.calls[0]?.[0]).toMatchObject({ per_page: 500 });
      expect(result.structuredContent).toMatchObject({
        shown: count,
        cap: 500,
        truncated: count === 500,
        notice: expect.stringContaining('per_page 501 was clamped to 500'),
      });
      expect(JSON.stringify(result.content)).toContain('iconic_taxa was empty and ignored');
      if (count === 500) {
        expect(JSON.stringify(result.content)).not.toContain('raise per_page');
        expect(result.structuredContent).toMatchObject({
          notice: expect.stringContaining('Raise page'),
        });
      }
    },
  );
  it.each([0, 1, 51])('composes similar-species clamp with %s upstream rows', async (count) => {
    fake.getSimilarSpecies.mockResolvedValue({
      total: count,
      similar: Array.from({ length: count }, (_, i) => similarSpecies({ taxon_id: i + 1 })),
    });
    const result = await runToolContract(inaturalistGetSimilarSpecies, {
      taxon_id: 48662,
      limit: 51,
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      shown: Math.min(count, 24),
      cap: 24,
      truncated: count >= 24,
      notice: expect.stringContaining('limit 51 was clamped to 24'),
    });
    expect(JSON.stringify(result.content)).toContain('limit 51 was clamped to 24');
  });
});
