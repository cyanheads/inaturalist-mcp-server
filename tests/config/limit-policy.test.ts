/**
 * @fileoverview Shared clamping validation, startup snapshot and telemetry contract.
 * @module tests/config/limit-policy.test
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from '@cyanheads/mcp-ts-core';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { add } = vi.hoisted(() => ({ add: vi.fn() }));
vi.mock('@cyanheads/mcp-ts-core/utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@cyanheads/mcp-ts-core/utils')>()),
  createCounter: () => ({ add }),
}));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
  add.mockClear();
});

/**
 * The `.env` test runs in a fresh process: the framework's lazy `.env` load is
 * module state in an externalized dependency, which `vi.resetModules()` does
 * not re-evaluate, so only a new process exercises the real first-load path.
 */
const SUBPROCESS_TIMEOUT_MS = 20_000;

describe('limit policy', () => {
  it.each(['true', 'false'])(
    'preserves accepted input maxima while reducing to served caps once in %s mode',
    async (mode) => {
      vi.stubEnv('INATURALIST_CLAMP_LIMITS', mode);
      vi.resetModules();
      const { LIMIT_CAPS, SERVED_CAPS, limitSchema, applyLimit } = await import(
        '@/mcp-server/tools/limit-policy.js'
      );
      for (const [tool, field, maximum, served] of [
        [
          'inaturalist_get_similar_species',
          'limit',
          LIMIT_CAPS.similarSpecies,
          SERVED_CAPS.similarSpecies,
        ],
        ['inaturalist_find_places', 'per_page', LIMIT_CAPS.findPlaces, SERVED_CAPS.findPlaces],
      ] as const) {
        const schema = limitSchema(maximum, 10, 'Size', served);
        expect(schema.description).toContain(`Served ceiling: ${served}`);
        expect(schema.description).toContain(
          mode === 'true'
            ? 'Positive safe integer requests are accepted.'
            : `Strict mode accepts requests up to ${maximum}`,
        );
        expect(schema.parse(maximum)).toBe(maximum);
        expect(schema.safeParse(maximum + 1).success).toBe(mode === 'true');
        const ctx = createMockContext();
        const log = vi.spyOn(ctx.log, 'info');
        add.mockClear();
        expect(applyLimit(maximum, served, ctx, tool, field)).toEqual({
          applied: served,
          notice: `${field} ${maximum} was clamped to ${served}.`,
        });
        expect(add).toHaveBeenCalledExactlyOnceWith(1, { tool, field });
        expect(log).toHaveBeenCalledExactlyOnceWith('Read limit clamped', {
          tool,
          field,
          requested: maximum,
          applied: served,
        });
      }
    },
  );
  it.each(['true', 'false'])('advertises and validates radius under %s policy', async (mode) => {
    vi.stubEnv('INATURALIST_CLAMP_LIMITS', mode);
    vi.resetModules();
    const { areaInputShape, resolveArea } = await import(
      '@/mcp-server/tools/observation-filters.js'
    );
    const schema = z.object(areaInputShape);
    expect(schema.safeParse({ lat: 47.6, lng: -122.3, radius: 501 }).success).toBe(mode === 'true');
    expect(z.toJSONSchema(schema).properties?.radius).toMatchObject(
      mode === 'false' ? { maximum: 500 } : { type: 'number' },
    );
    if (mode === 'true') {
      expect(z.toJSONSchema(schema).properties?.radius).not.toHaveProperty('maximum');
      for (const radius of [3000, 20040])
        expect(resolveArea({ lat: 47.6, lng: -122.3, radius })).toEqual({
          ok: true,
          value: { lat: 47.6, lng: -122.3, radius },
        });
      expect(resolveArea({ lat: 47.6, lng: -122.3, radius: 20041 })).toEqual({
        ok: true,
        value: { lat: 47.6, lng: -122.3, radius: 20040 },
        radiusClamp: { requested: 20041, applied: 20040 },
      });
    }
  });
  it('records one radius event and log with the existing bounded labels', async () => {
    const { radiusClampNotice } = await import('@/mcp-server/tools/limit-policy.js');
    const ctx = createMockContext();
    const log = vi.spyOn(ctx.log, 'info');
    expect(radiusClampNotice(undefined, ctx, 'inaturalist_get_histogram')).toBeUndefined();
    expect(add).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
    expect(
      radiusClampNotice({ requested: 20041, applied: 20040 }, ctx, 'inaturalist_get_histogram'),
    ).toBe('radius 20041 was clamped to 20040.');
    expect(add).toHaveBeenCalledExactlyOnceWith(1, {
      tool: 'inaturalist_get_histogram',
      field: 'radius',
    });
    expect(log).toHaveBeenCalledExactlyOnceWith('Read limit clamped', {
      tool: 'inaturalist_get_histogram',
      field: 'radius',
      requested: 20041,
      applied: 20040,
    });
  });
  it.each(['false', 'true'])(
    'loads .env mode %s before constructing every advertised limit schema from a neutral working directory',
    (mode) => {
      const cwd = mkdtempSync(join(tmpdir(), 'inaturalist-policy-'));
      const env = { ...process.env };
      delete env.INATURALIST_CLAMP_LIMITS;
      writeFileSync(
        join(cwd, '.env'),
        `INATURALIST_CLAMP_LIMITS=${mode}\nINATURALIST_USER_AGENT=explicit-agent\n`,
      );
      const source = new URL('../../src/mcp-server/tools/limit-policy.ts', import.meta.url)
        .pathname;
      const toolsRoot = new URL('../../src/mcp-server/tools/definitions/', import.meta.url)
        .pathname;
      const core = import.meta.resolve('@cyanheads/mcp-ts-core');
      try {
        const result = execFileSync(
          'bun',
          [
            '--no-env-file',
            '--eval',
            `const {z}=await import(${JSON.stringify(core)}); const p=await import(${JSON.stringify(source)}); const specs=[['resolve-name','inaturalistResolveName','limit'],['find-places','inaturalistFindPlaces','per_page'],['search-observations','inaturalistSearchObservations','per_page'],['get-species-counts','inaturalistGetSpeciesCounts','per_page'],['get-similar-species','inaturalistGetSimilarSpecies','limit'],['get-leaderboard','inaturalistGetLeaderboard','per_page'],['get-observation','inaturalistGetObservation','observation_id'],['get-observation','inaturalistGetObservation','array_limit']]; const schemas=[]; let searchValidation; for(const [file,name,field] of specs){ const tool=(await import(${JSON.stringify(toolsRoot)}+'inaturalist-'+file+'.tool.ts'))[name]; schemas.push(z.toJSONSchema(tool.input).properties[field]); if(file==='search-observations') searchValidation=[201,0,-1,2.5].map(per_page=>tool.input.safeParse({per_page}).success); } console.log(JSON.stringify({mode:p.clampLimits,schemas,searchValidation}));`,
          ],
          { cwd, env, encoding: 'utf8', timeout: SUBPROCESS_TIMEOUT_MS },
        );
        const snapshot = JSON.parse(result.trim()) as {
          mode: boolean;
          searchValidation: boolean[];
          schemas: Array<{ maximum?: number; maxItems?: number }>;
        };
        expect(snapshot.mode).toBe(mode === 'true');
        expect(snapshot.searchValidation).toEqual([mode === 'true', false, false, false]);
        expect(snapshot.schemas.slice(0, 6).map((schema) => schema.maximum)).toEqual(
          mode === 'false' ? [500, 30, 200, 500, 50, 500] : Array(6).fill(Number.MAX_SAFE_INTEGER),
        );
        expect(snapshot.schemas[6]?.maxItems).toBe(mode === 'false' ? 10 : 100);
        expect(snapshot.schemas[7]?.maximum).toBe(
          mode === 'false' ? 1500 : Number.MAX_SAFE_INTEGER,
        );
      } finally {
        rmSync(cwd, { recursive: true });
      }
    },
    // The subprocess's own timeout is the bound, plus a second for the temp-dir setup around it.
    SUBPROCESS_TIMEOUT_MS + 1_000,
  );
  it('enforces each strict route ceiling at the input edge', async () => {
    vi.stubEnv('INATURALIST_CLAMP_LIMITS', 'false');
    vi.resetModules();
    const { inaturalistResolveName: names } = await import(
      '@/mcp-server/tools/definitions/inaturalist-resolve-name.tool.js'
    );
    for (const [args, cap] of [
      [{ q: 'blue' }, 30],
      [{ q: '48662', page: 1 }, 30],
      [{ q: 'blue', page: 1 }, 500],
      ...['place', 'project', 'user', 'any'].flatMap((type) => [
        [{ q: 'blue', type }, 100] as const,
        [{ q: '1', type, page: 1 }, 100] as const,
      ]),
    ] as const) {
      expect(names.input.safeParse({ ...args, limit: cap }).success).toBe(true);
      expect(names.input.safeParse({ ...args, limit: cap + 1 }).success).toBe(false);
    }
    const { inaturalistSearchIdentifications: proposals } = await import(
      '@/mcp-server/tools/definitions/inaturalist-search-identifications.tool.js'
    );
    expect(proposals.input.safeParse({ per_page: 200 }).success).toBe(true);
    expect(proposals.input.safeParse({ per_page: 201 }).success).toBe(false);
    const { inaturalistGetSpeciesCounts: counts } = await import(
      '@/mcp-server/tools/definitions/inaturalist-get-species-counts.tool.js'
    );
    const { inaturalistGetLeaderboard: leaders } = await import(
      '@/mcp-server/tools/definitions/inaturalist-get-leaderboard.tool.js'
    );
    for (const [schema, args] of [
      [counts.input, {}],
      [leaders.input, { kind: 'observers' }],
      [leaders.input, { kind: 'identifiers' }],
    ] as const) {
      expect(schema.safeParse({ ...args, per_page: 500 }).success).toBe(true);
      expect(schema.safeParse({ ...args, per_page: 501 }).success).toBe(false);
    }
    expect(add).not.toHaveBeenCalled();
  });
  it.each(['true', 'false'])('validates safe positive integers in %s mode', async (mode) => {
    vi.stubEnv('INATURALIST_CLAMP_LIMITS', mode);
    vi.resetModules();
    const { limitSchema } = await import('@/mcp-server/tools/limit-policy.js');
    const schema = limitSchema(30, 10, 'Candidates');
    expect(schema.parse(undefined)).toBe(10);
    expect(schema.parse(30)).toBe(30);
    expect(schema.safeParse(31).success).toBe(mode === 'true');
    const json = z.toJSONSchema(schema);
    expect(json.maximum).toBe(mode === 'false' ? 30 : Number.MAX_SAFE_INTEGER);
    for (const value of [0, -1, 2.5, Number.MAX_SAFE_INTEGER + 1, Infinity, NaN, '31'])
      expect(schema.safeParse(value).success).toBe(false);
    expect(schema.description).toContain('30');
  });
  it('records one clamp directly to the routed ceiling for overshoots above the shared maximum', async () => {
    vi.stubEnv('INATURALIST_CLAMP_LIMITS', 'true');
    vi.resetModules();
    const { inaturalistResolveName: names } = await import(
      '@/mcp-server/tools/definitions/inaturalist-resolve-name.tool.js'
    );
    const service = await import('@/services/inaturalist/inaturalist-service.js');
    service.initINaturalistService();
    const client = service.getINaturalistService();
    vi.spyOn(client, 'autocompleteTaxa').mockResolvedValue({ total: 0, candidates: [] });
    vi.spyOn(client, 'searchRecords').mockResolvedValue({ total: 0, candidates: [] });
    for (const [input, applied] of [
      [{ q: 'blue' }, 30],
      [{ q: '48662', page: 2 }, 30],
      [{ q: 'blue', type: 'any' }, 100],
      [{ q: 'blue', page: 1 }, 500],
    ] as const) {
      add.mockClear();
      const ctx = createMockContext({ errors: names.errors });
      const log = vi.spyOn(ctx.log, 'info');
      await names.handler(names.input.parse({ ...input, limit: 501 }), ctx);
      expect(add).toHaveBeenCalledExactlyOnceWith(1, {
        tool: 'inaturalist_resolve_name',
        field: 'limit',
      });
      expect(log.mock.calls.filter(([message]) => message === 'Read limit clamped')).toEqual([
        [
          'Read limit clamped',
          { tool: 'inaturalist_resolve_name', field: 'limit', requested: 501, applied },
        ],
      ]);
    }
  });
  it('records one event only for an overshoot, with bounded labels', async () => {
    vi.stubEnv('INATURALIST_CLAMP_LIMITS', 'true');
    vi.resetModules();
    const { applyLimit } = await import('@/mcp-server/tools/limit-policy.js');
    const ctx = createMockContext();
    const log = vi.spyOn(ctx.log, 'info');
    expect(applyLimit(30, 30, ctx, 'inaturalist_resolve_name', 'limit')).toEqual({ applied: 30 });
    expect(add).not.toHaveBeenCalled();
    expect(applyLimit(31, 30, ctx, 'inaturalist_resolve_name', 'limit')).toEqual({
      applied: 30,
      notice: 'limit 31 was clamped to 30.',
    });
    expect(add).toHaveBeenCalledExactlyOnceWith(1, {
      tool: 'inaturalist_resolve_name',
      field: 'limit',
    });
    expect(log).toHaveBeenCalledExactlyOnceWith('Read limit clamped', {
      tool: 'inaturalist_resolve_name',
      field: 'limit',
      requested: 31,
      applied: 30,
    });
  });
  it('keeps schemas and policy fixed after startup', async () => {
    vi.stubEnv('INATURALIST_CLAMP_LIMITS', 'false');
    vi.resetModules();
    const policy = await import('@/mcp-server/tools/limit-policy.js');
    vi.stubEnv('INATURALIST_CLAMP_LIMITS', 'true');
    expect(policy.clampLimits).toBe(false);
    const { inaturalistFindPlaces } = await import(
      '@/mcp-server/tools/definitions/inaturalist-find-places.tool.js'
    );
    expect(inaturalistFindPlaces.input.safeParse({ place_id: Array(50).fill(1) }).success).toBe(
      true,
    );
    expect(inaturalistFindPlaces.input.safeParse({ place_id: Array(51).fill(1) }).success).toBe(
      false,
    );
    expect(z.toJSONSchema(inaturalistFindPlaces.input).properties?.place_id).toMatchObject({
      maxItems: 50,
    });
    expect(policy.limitSchema(30, 10, 'Candidates').safeParse(31).success).toBe(false);
    const { inaturalistGetObservation } = await import(
      '@/mcp-server/tools/definitions/inaturalist-get-observation.tool.js'
    );
    expect(
      inaturalistGetObservation.input.safeParse({ observation_id: Array(11).fill(1) }).success,
    ).toBe(false);
    const schema = z.toJSONSchema(inaturalistGetObservation.input);
    expect(schema.properties?.observation_id).toMatchObject({ maxItems: 10 });
    expect(schema.properties?.array_limit).toMatchObject({ maximum: 1500, default: 40 });
    expect(
      inaturalistGetObservation.input.safeParse({ observation_id: [1], array_limit: 1501 }).success,
    ).toBe(false);
    expect(
      inaturalistGetObservation.input.safeParse({ observation_id: [1], array_limit: 1500 }).success,
    ).toBe(true);
  });
});
