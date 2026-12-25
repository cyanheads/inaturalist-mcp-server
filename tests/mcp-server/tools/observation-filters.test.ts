/**
 * @fileoverview Tests for the shared area/annotation filter validation and the
 * result-window boundary check every area-scoped tool relies on.
 * @module tests/mcp-server/tools/observation-filters.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it } from 'vitest';
import { inaturalistGetHistogram } from '@/mcp-server/tools/definitions/inaturalist-get-histogram.tool.js';
import { inaturalistGetLeaderboard } from '@/mcp-server/tools/definitions/inaturalist-get-leaderboard.tool.js';
import { inaturalistGetSpeciesCounts } from '@/mcp-server/tools/definitions/inaturalist-get-species-counts.tool.js';
import { inaturalistSearchObservations } from '@/mcp-server/tools/definitions/inaturalist-search-observations.tool.js';
import {
  annotationFilterNotice,
  annotationMembershipNotice,
  areaInputShape,
  blankAsUnset,
  captiveCohortNotice,
  dateRangeInputShape,
  emptyFilterNotice,
  emptyPageNotice,
  exceedsWindow,
  monthInputShape,
  observerProjectInputShape,
  resolveAnnotation,
  resolveArea,
  resolveDateRange,
  resolveObserver,
  resolveRankRange,
  taxonStatusInputShape,
  userActivityInputShape,
  wideningGuidance,
} from '@/mcp-server/tools/observation-filters.js';
import { DEFAULT_CONTROLLED_TERMS } from '../../helpers/fake-inaturalist-service.js';

describe('blankAsUnset optional enums', () => {
  it('preserves the complete advertised inner schema including defaults', () => {
    for (const inner of [
      z.enum(['asc', 'desc']).optional(),
      z.enum(['asc', 'desc']).default('desc'),
    ]) {
      expect(z.toJSONSchema(blankAsUnset(inner))).toEqual(z.toJSONSchema(inner));
      expect(blankAsUnset(inner).parse('')).toEqual(inner.parse(undefined));
      expect(blankAsUnset(inner).safeParse(' ').success).toBe(false);
      expect(blankAsUnset(inner).safeParse('sideways').success).toBe(false);
    }
  });
});

describe('taxon status and month filters', () => {
  const schema = z.object({ ...taxonStatusInputShape, ...monthInputShape });
  it('points csi callers to listing ids and distinguishes global and ancestor listings', () => {
    const description = schema.shape.csi.description;
    expect(description).toContain('inaturalist_get_taxon');
    expect(description).toContain('conservation.statuses[].place_id');
    expect(description).toContain(
      'global statuses plus statuses listed at exactly place_id, excluding ancestor-place listings',
    );
  });
  it.each([0, -1, 1.5, '5097', null, Number.MAX_SAFE_INTEGER + 1])(
    'rejects an invalid member among identification taxon ids: %j',
    (id) => {
      expect(schema.safeParse({ ident_taxon_id: [5097, id] }).success).toBe(false);
    },
  );
  it('retains explicit score filters and distinguishes ignored ids from applied ones', () => {
    const filters = { ident_taxon_id: [1579017, 5097], expected_nearby: false };
    expect(schema.parse(filters)).toEqual(filters);
    expect(emptyFilterNotice(filters)).toBeUndefined();
    expect(emptyFilterNotice(schema.parse({ ident_taxon_id: [] }))).toBe(
      'ident_taxon_id was empty and ignored; omit empty filters to search without those restrictions.',
    );
    expect(schema.safeParse({ expected_nearby: 2 }).success).toBe(false);
  });
  it.each([0, 13, 1.5])('rejects invalid observed month %s', (month) => {
    expect(schema.safeParse({ month: [month] }).success).toBe(false);
  });
  it('retains empty arrays, false flags and equal-level bands for the caller', () => {
    expect(
      schema.parse({ month: [], csi: [], introduced: false, hrank: 'hybrid', lrank: 'species' }),
    ).toEqual({ month: [], csi: [], introduced: false, hrank: 'hybrid', lrank: 'species' });
    expect(schema.parse({ hrank: '', lrank: '' })).toEqual({});
    expect(schema.safeParse({ hrank: 'not-a-rank' }).success).toBe(false);
  });
});

describe('annotationFilterNotice', () => {
  it.each([{}, { term_id: [1], term_value_id: [2] }, { term_id: [1, 1], term_value_id: [2] }])(
    'omits the union notice for a single distinct member: %j',
    (input) => {
      expect(annotationFilterNotice(input)).toBeUndefined();
    },
  );
  it.each([
    { term_id: [1, 9], term_value_id: [2, 11] },
    { term_id: [1], term_value_id: [2, 6] },
    { term_id: [1, 9] },
  ])('explains membership sets: %j', (input) => {
    expect(annotationFilterNotice(input)).toContain('any one annotation');
    expect(annotationFilterNotice(input)).toContain('not positional pairs');
  });
});

describe('dateRangeInputShape', () => {
  const schema = z.object(dateRangeInputShape);

  it('keeps a well-formed date', () => {
    expect(schema.parse({ d1: '2024-03-01', d2: '2024-03-31' })).toEqual({
      d1: '2024-03-01',
      d2: '2024-03-31',
    });
  });

  it('treats a blank string from a form client as unset, not as a malformed date', () => {
    expect(schema.parse({ d1: '', d2: '' })).toEqual({});
  });

  it('rejects anything else that is not YYYY-MM-DD', () => {
    expect(() => schema.parse({ d1: 'notadate' })).toThrow();
    expect(() => schema.parse({ d2: '2024-3-1' })).toThrow();
  });

  it('reports a malformed date once, as a pattern failure, without a calendar complaint on top', () => {
    const result = schema.safeParse({ d1: 'notadate' });
    expect(result.error?.issues).toHaveLength(1);
    expect(result.error?.issues[0]?.code).toBe('invalid_format');
  });

  it('rejects a well-shaped date that does not exist on the calendar, on either bound', () => {
    expect(schema.safeParse({ d1: '2026-02-30' }).success).toBe(false);
    expect(schema.safeParse({ d2: '2026-02-30' }).success).toBe(false);
    expect(schema.safeParse({ d1: '2025-13-01' }).success).toBe(false);
    expect(schema.safeParse({ d2: '2025-00-10' }).success).toBe(false);
    expect(schema.safeParse({ d1: '2025-04-31' }).success).toBe(false);
    expect(schema.safeParse({ d1: '2025-02-29' }).success).toBe(false);
  });

  it('keeps the valid neighbours of an impossible date, leap days included', () => {
    expect(schema.safeParse({ d1: '2026-02-28', d2: '2026-03-05' }).success).toBe(true);
    expect(schema.safeParse({ d1: '2024-02-29' }).success).toBe(true);
    expect(schema.safeParse({ d1: '2000-02-29' }).success).toBe(true);
    expect(schema.safeParse({ d2: '2025-12-31' }).success).toBe(true);
  });

  it('rejects a calendar-invalid date with a message naming the problem', () => {
    const result = schema.safeParse({ d1: '2026-02-30' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toContain('not a real calendar date');
  });

  /**
   * Verified 2026-09-22: upstream narrows d2=0000-02-29 to zero results (a real
   * day — year 0 is a leap year) and drops d2=0100-02-29 and d2=1900-02-29.
   * JavaScript's Date.UTC reads years 0–99 as 1900–1999, so it must not decide.
   */
  it('follows the proleptic Gregorian calendar for years 0–99', () => {
    expect(schema.safeParse({ d2: '0000-02-29' }).success).toBe(true);
    expect(schema.safeParse({ d2: '0004-02-29' }).success).toBe(true);
    expect(schema.safeParse({ d2: '0000-02-30' }).success).toBe(false);
    expect(schema.safeParse({ d2: '0100-02-29' }).success).toBe(false);
    expect(schema.safeParse({ d2: '1900-02-29' }).success).toBe(false);
  });

  it('rejects month 00 and day 00', () => {
    expect(schema.safeParse({ d2: '2020-00-10' }).success).toBe(false);
    expect(schema.safeParse({ d2: '2020-01-00' }).success).toBe(false);
  });

  it('still advertises the date pattern in JSON Schema', () => {
    const json = z.toJSONSchema(schema) as { properties: Record<string, { pattern?: string }> };
    expect(json.properties.d1?.pattern).toBe('^\\d{4}-\\d{2}-\\d{2}$');
    expect(json.properties.d2?.pattern).toBe('^\\d{4}-\\d{2}-\\d{2}$');
  });
});

describe('resolveArea', () => {
  it('resolves to an empty fragment when no area is given — a valid global search', () => {
    expect(resolveArea({})).toEqual({ ok: true, value: {} });
  });

  it('resolves place_id alone', () => {
    expect(resolveArea({ place_id: 1 })).toEqual({ ok: true, value: { place_id: 1 } });
  });

  it('resolves the full lat/lng/radius triple', () => {
    expect(resolveArea({ lat: 47.6, lng: -122.3, radius: 10 })).toEqual({
      ok: true,
      value: { lat: 47.6, lng: -122.3, radius: 10 },
    });
  });

  it('resolves the full four-corner bounding box', () => {
    expect(resolveArea({ nelat: 47.7, nelng: -122.2, swlat: 47.5, swlng: -122.4 })).toEqual({
      ok: true,
      value: { nelat: 47.7, nelng: -122.2, swlat: 47.5, swlng: -122.4 },
    });
  });

  it('rejects an incomplete coordinate triple, naming how many of the three were given', () => {
    const result = resolveArea({ lat: 47.6 });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toContain('coordinate triple is incomplete');
    expect(!result.ok && result.message).toContain('1 of lat, lng and radius');
  });

  it('rejects an incomplete bounding box, naming how many of the four corners were given', () => {
    const result = resolveArea({ nelat: 47.7, nelng: -122.2 });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toContain('bounding box is incomplete');
    expect(!result.ok && result.message).toContain('2 of nelat, nelng, swlat and swlng');
  });

  it('rejects two forms supplied at once, even when each form is itself complete', () => {
    const result = resolveArea({
      place_id: 1,
      lat: 47.6,
      lng: -122.3,
      radius: 10,
    });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toContain('more than one form');
  });

  it('rejects radius alone (a lone radius still counts as a partial triple)', () => {
    const result = resolveArea({ radius: 10 });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toContain('coordinate triple is incomplete');
  });
});

describe('areaInputShape radius', () => {
  const schema = z.object(areaInputShape);

  it('leaves the lower bound to resolveArea, so 0 and negatives reach invalid_geography with its hint', () => {
    expect(schema.safeParse({ lat: 37, lng: -120, radius: 0 }).success).toBe(true);
    expect(schema.safeParse({ lat: 37, lng: -120, radius: -5 }).success).toBe(true);
    expect(schema.safeParse({ lat: 37, lng: -120, radius: 501 }).success).toBe(true);
  });

  it('leaves the default-on ceiling to runtime clamping', () => {
    const json = z.toJSONSchema(schema) as { properties: Record<string, Record<string, unknown>> };
    expect(json.properties.radius).toMatchObject({ type: 'number' });
    expect(json.properties.radius).not.toHaveProperty('maximum');
    expect(json.properties.radius).not.toHaveProperty('minimum');
    expect(json.properties.radius).not.toHaveProperty('exclusiveMinimum');
  });
});

describe('resolveArea — values upstream answers with HTTP 500', () => {
  it('rejects a zero radius', () => {
    const result = resolveArea({ lat: 37, lng: -120, radius: 0 });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toContain('radius must be greater than 0');
  });

  it('rejects a negative radius the same way', () => {
    const result = resolveArea({ lat: 37, lng: -120, radius: -5 });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toContain('radius must be greater than 0');
  });

  it('accepts a small positive radius', () => {
    expect(resolveArea({ lat: 37, lng: -120, radius: 0.001 })).toEqual({
      ok: true,
      value: { lat: 37, lng: -120, radius: 0.001 },
    });
  });

  it('rejects a bounding box whose nelat is south of swlat', () => {
    const result = resolveArea({ nelat: 37, nelng: -120, swlat: 38, swlng: -121 });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toContain('nelat 37 is south of swlat 38');
  });

  it('accepts a box whose corners share a latitude', () => {
    expect(resolveArea({ nelat: 37, nelng: -120, swlat: 37, swlng: -121 }).ok).toBe(true);
  });

  it('accepts an antimeridian-crossing box, where nelng is west of swlng', () => {
    expect(resolveArea({ nelat: 66, nelng: -170, swlat: 52, swlng: 170 })).toEqual({
      ok: true,
      value: { nelat: 66, nelng: -170, swlat: 52, swlng: 170 },
    });
  });

  it('still names an incomplete triple before judging the radius value', () => {
    const result = resolveArea({ radius: 0 });
    expect(!result.ok && result.message).toContain('coordinate triple is incomplete');
  });
});

describe('resolveDateRange', () => {
  it('resolves to an empty fragment when neither bound is given', () => {
    expect(resolveDateRange({})).toEqual({ ok: true, value: {} });
  });

  it('resolves either bound alone', () => {
    expect(resolveDateRange({ d1: '2025-01-01' })).toEqual({
      ok: true,
      value: { d1: '2025-01-01' },
    });
    expect(resolveDateRange({ d2: '2025-01-01' })).toEqual({
      ok: true,
      value: { d2: '2025-01-01' },
    });
  });

  it('resolves an ordered range', () => {
    expect(resolveDateRange({ d1: '2025-01-01', d2: '2026-01-01' })).toEqual({
      ok: true,
      value: { d1: '2025-01-01', d2: '2026-01-01' },
    });
  });

  it('keeps equal bounds valid — a single-day range', () => {
    expect(resolveDateRange({ d1: '2025-06-15', d2: '2025-06-15' }).ok).toBe(true);
  });

  it('rejects d1 after d2, naming both values', () => {
    const result = resolveDateRange({ d1: '2026-01-01', d2: '2025-01-01' });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toContain('d1 2026-01-01 is after d2 2025-01-01');
  });

  it('compares the whole date, not just the year', () => {
    expect(resolveDateRange({ d1: '2025-03-02', d2: '2025-03-01' }).ok).toBe(false);
    expect(resolveDateRange({ d1: '2025-02-28', d2: '2025-03-01' }).ok).toBe(true);
  });
});

describe('resolveRankRange', () => {
  it('compares supplemental fractional levels without rounding and preserves ties', () => {
    expect(resolveRankRange({ hrank: 'parvorder', lrank: 'parvorder' }).ok).toBe(true);
    expect(resolveRankRange({ hrank: 'zoosubsection', lrank: 'parvorder' }).ok).toBe(false);
    expect(resolveRankRange({ hrank: 'infrahybrid', lrank: 'form' }).ok).toBe(true);
  });
  it('resolves to an empty fragment when neither rank is given', () => {
    expect(resolveRankRange({})).toEqual({ ok: true, value: {} });
  });

  it('resolves either rank alone', () => {
    expect(resolveRankRange({ hrank: 'family' })).toEqual({ ok: true, value: { hrank: 'family' } });
    expect(resolveRankRange({ lrank: 'species' })).toEqual({
      ok: true,
      value: { lrank: 'species' },
    });
  });

  it('resolves a coarse hrank with a finer lrank', () => {
    expect(resolveRankRange({ hrank: 'order', lrank: 'family' })).toEqual({
      ok: true,
      value: { hrank: 'order', lrank: 'family' },
    });
  });

  it('keeps an equal pair valid — an exact-rank match', () => {
    expect(resolveRankRange({ hrank: 'family', lrank: 'family' }).ok).toBe(true);
  });

  it('rejects hrank finer than lrank, naming both ranks', () => {
    const result = resolveRankRange({ hrank: 'family', lrank: 'order' });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toContain('hrank "family" is finer than lrank "order"');
  });

  /**
   * Upstream compares rank_level, not list position: species and hybrid share
   * level 10, and subspecies, variety and form share level 5, so either order
   * of those pairs is an equal-level range.
   */
  it('treats ranks sharing a rank_level as equal, in either order', () => {
    expect(resolveRankRange({ hrank: 'hybrid', lrank: 'species' }).ok).toBe(true);
    expect(resolveRankRange({ hrank: 'species', lrank: 'hybrid' }).ok).toBe(true);
    expect(resolveRankRange({ hrank: 'variety', lrank: 'subspecies' }).ok).toBe(true);
    expect(resolveRankRange({ hrank: 'form', lrank: 'variety' }).ok).toBe(true);
    expect(resolveRankRange({ hrank: 'genushybrid', lrank: 'genus' }).ok).toBe(true);
  });

  it('rejects across the whole scale, from the finest hrank to the coarsest lrank', () => {
    expect(resolveRankRange({ hrank: 'form', lrank: 'stateofmatter' }).ok).toBe(false);
    expect(resolveRankRange({ hrank: 'subspecies', lrank: 'hybrid' }).ok).toBe(false);
  });
});

describe('resolveAnnotation', () => {
  it('resolves to an empty fragment when neither is given', () => {
    expect(resolveAnnotation({})).toEqual({ ok: true, value: {} });
  });

  it('resolves term_id alone', () => {
    expect(resolveAnnotation({ term_id: [1] })).toEqual({ ok: true, value: { term_id: [1] } });
  });

  it('resolves the paired term_id and term_value_id', () => {
    expect(resolveAnnotation({ term_id: [1], term_value_id: [6] })).toEqual({
      ok: true,
      value: { term_id: [1], term_value_id: [6] },
    });
  });

  it('rejects term_value_id supplied without term_id', () => {
    const result = resolveAnnotation({ term_value_id: [6] });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toContain('term_value_id was supplied without term_id');
  });

  it('treats an empty term_id array the same as absent — still rejects a lone term_value_id', () => {
    const result = resolveAnnotation({ term_id: [], term_value_id: [6] });
    expect(result.ok).toBe(false);
  });
});

describe('observerProjectInputShape', () => {
  const schema = z.object(observerProjectInputShape);

  it('keeps each filter as given and trims padded logins', () => {
    expect(schema.parse({ user_id: 1, project_id: 227779 })).toEqual({
      user_id: 1,
      project_id: 227779,
    });
    expect(schema.parse({ user_login: 'kueda' })).toEqual({ user_login: 'kueda' });
    expect(schema.parse({ user_login: ' kueda ' })).toEqual({ user_login: 'kueda' });
    expect(schema.parse({ user_login: 'KUEDA' })).toEqual({ user_login: 'KUEDA' });
    expect(schema.parse({ user_login: 'ANY' })).toEqual({ user_login: 'ANY' });
    expect(schema.parse({ user_login: 'anybody' })).toEqual({ user_login: 'anybody' });
    expect(schema.parse({ user_login: '12345' })).toEqual({ user_login: '12345' });
  });

  it('treats a blank user_login as unset — sent blank, upstream returns the whole index', () => {
    expect(schema.parse({ user_login: '' })).toEqual({});
  });

  it.each([
    'any',
    ' any ',
    '\tany\n',
    'kueda,loarie',
    'kueda, loarie',
    'kueda,zzznotauser9931',
    ',',
    '   ',
    '\t',
    '\u00a0',
  ])('rejects %j on user_login pre-I/O naming user_login', (value) => {
    const result = schema.safeParse({ user_login: value });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toContain('user_login');
  });

  it('refuses a numeric user_login and a non-positive or fractional id', () => {
    expect(schema.safeParse({ user_login: 12345 }).success).toBe(false);
    expect(schema.safeParse({ user_id: 0 }).success).toBe(false);
    expect(schema.safeParse({ project_id: 1.5 }).success).toBe(false);
  });

  it('keeps the advertised user_login JSON Schema byte-identical (no pattern)', () => {
    expect(z.toJSONSchema(observerProjectInputShape.user_login)).toEqual({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      description:
        'Restrict to one observer, by login — the login on an inaturalist_resolve_name user candidate, a leaderboard entry, or an observation’s observer. Mutually exclusive with user_id.',
      type: 'string',
      minLength: 1,
    });
  });

  it('advertises and enforces the upstream int32 project ceiling', () => {
    expect(schema.safeParse({ project_id: 2147483647 }).success).toBe(true);
    expect(schema.safeParse({ project_id: 2147483648 }).success).toBe(false);
    const json = z.toJSONSchema(schema) as { properties: Record<string, unknown> };
    expect(json.properties.project_id).toMatchObject({ maximum: 2147483647 });
  });
});

describe('userActivityInputShape', () => {
  const schema = z.object(userActivityInputShape);

  it('takes a positive integer user id or a login in one field and trims padded logins', () => {
    expect(schema.parse({ ident_user_id: 205278, unobserved_by_user_id: 'natureguy' })).toEqual({
      ident_user_id: 205278,
      unobserved_by_user_id: 'natureguy',
    });
    expect(schema.parse({ ident_user_id: 'ajwright' })).toEqual({ ident_user_id: 'ajwright' });
    expect(schema.parse({ ident_user_id: ' kueda ', unobserved_by_user_id: ' 12345 ' })).toEqual({
      ident_user_id: 'kueda',
      unobserved_by_user_id: '12345',
    });
    expect(schema.parse({ ident_user_id: 'KUEDA', unobserved_by_user_id: 'ANY' })).toEqual({
      ident_user_id: 'KUEDA',
      unobserved_by_user_id: 'ANY',
    });
    expect(schema.parse({ ident_user_id: 'anybody', unobserved_by_user_id: '12345' })).toEqual({
      ident_user_id: 'anybody',
      unobserved_by_user_id: '12345',
    });
    expect(schema.parse({ ident_user_id: 12345, unobserved_by_user_id: 12345 })).toEqual({
      ident_user_id: 12345,
      unobserved_by_user_id: 12345,
    });
  });

  it('treats a blank value as unset and rejects whitespace-only values pre-I/O', () => {
    expect(schema.parse({ ident_user_id: '', unobserved_by_user_id: '' })).toEqual({});
    for (const field of ['ident_user_id', 'unobserved_by_user_id'] as const) {
      for (const blank of [' ', '   ', '\t', '\u00a0']) {
        const result = schema.safeParse({ [field]: blank });
        expect(result.success).toBe(false);
        expect(result.error?.issues[0]?.message).toContain(field);
      }
    }
  });

  it.each([
    'any',
    ' any ',
    '\tany\n',
    'kueda,loarie',
    'kueda, loarie',
    'kueda,zzznotauser9931',
    ',',
  ])('rejects %j on ident_user_id and unobserved_by_user_id pre-I/O naming the field', (value) => {
    for (const field of ['ident_user_id', 'unobserved_by_user_id'] as const) {
      const result = schema.safeParse({ [field]: value });
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.message).toContain(field);
    }
  });

  it('keeps the advertised ident_user_id and unobserved_by_user_id JSON Schemas byte-identical (no pattern)', () => {
    expect(z.toJSONSchema(userActivityInputShape.ident_user_id)).toEqual({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      description:
        'Restrict to records carrying an identification by this user, by numeric user id or login from inaturalist_resolve_name type user. The user’s own observations count.',
      anyOf: [
        { type: 'integer', minimum: 1, maximum: 9_007_199_254_740_991 },
        { type: 'string', minLength: 1 },
      ],
    });
    expect(z.toJSONSchema(userActivityInputShape.unobserved_by_user_id)).toEqual({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      description:
        'Restrict to records of taxa this user has never observed, by numeric user id or login from inaturalist_resolve_name type user.',
      anyOf: [
        { type: 'integer', minimum: 1, maximum: 9_007_199_254_740_991 },
        { type: 'string', minLength: 1 },
      ],
    });
  });

  it.each([0, -1, 1.5, true])('refuses %j', (value) => {
    expect(schema.safeParse({ ident_user_id: value }).success).toBe(false);
    expect(schema.safeParse({ unobserved_by_user_id: value }).success).toBe(false);
  });

  it('says the user’s own observations count toward ident_user_id', () => {
    expect(userActivityInputShape.ident_user_id.description).toContain('own observations');
  });

  it('enforces single-user rules consistently across all four tools consuming these shapes', () => {
    const toolCases = [
      {
        tool: inaturalistSearchObservations,
        base: {},
        fields: ['user_login', 'ident_user_id', 'unobserved_by_user_id'] as const,
      },
      {
        tool: inaturalistGetSpeciesCounts,
        base: {},
        fields: ['user_login', 'ident_user_id', 'unobserved_by_user_id'] as const,
      },
      {
        tool: inaturalistGetHistogram,
        base: {},
        fields: ['user_login'] as const,
      },
      {
        tool: inaturalistGetLeaderboard,
        base: { kind: 'observers' as const },
        fields: ['user_login'] as const,
      },
    ];
    for (const { tool, base, fields } of toolCases) {
      for (const field of fields) {
        for (const bad of ['any', ' any ', 'kueda,loarie', 'kueda, loarie', '   ']) {
          const parsed = tool.input.safeParse({ ...base, [field]: bad });
          expect(parsed.success).toBe(false);
          expect(parsed.error?.issues[0]?.message).toContain(field);
        }
        const parseField = (value: unknown) =>
          (tool.input.parse({ ...base, [field]: value }) as Record<string, unknown>)[field];
        expect(parseField('')).toBeUndefined();
        expect(parseField(' kueda ')).toBe('kueda');
        expect(parseField('KUEDA')).toBe('KUEDA');
        expect(parseField('ANY')).toBe('ANY');
        expect(parseField('12345')).toBe('12345');
        if (field !== 'user_login') {
          expect(parseField(12345)).toBe(12345);
        }
      }
    }
  });
});

describe('resolveObserver', () => {
  it('resolves to an empty fragment when no observer or project is given', () => {
    expect(resolveObserver({})).toEqual({ ok: true, value: {} });
  });

  it('resolves each observer form and the project on its own', () => {
    expect(resolveObserver({ user_id: 1 })).toEqual({ ok: true, value: { user_id: 1 } });
    expect(resolveObserver({ user_login: 'kueda', project_id: 5 })).toEqual({
      ok: true,
      value: { user_login: 'kueda', project_id: 5 },
    });
  });

  it('rejects user_id with user_login, even when they name the same person', () => {
    const result = resolveObserver({ user_id: 1, user_login: 'kueda' });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toContain('user_id and user_login');
  });
});

describe('emptyPageNotice', () => {
  it('names the last page when the page is past the end', () => {
    expect(emptyPageNotice({ page: 40, perPage: 25, total: 93, noun: 'records' })).toBe(
      'Page 40 is past the end: 93 records match, so the last page holding results at per_page 25 is 4. Request page 4 or lower — the filters are not what emptied this page.',
    );
  });

  it('counts an exactly full last page as the last page', () => {
    expect(emptyPageNotice({ page: 3, perPage: 25, total: 50, noun: 'species' })).toContain(
      'the last page holding results at per_page 25 is 2.',
    );
  });

  it('does not call a page inside the reported range past the end', () => {
    expect(emptyPageNotice({ page: 2, perPage: 25, total: 50, noun: 'people' })).toBe(
      'Page 2 came back empty although 50 people match — upstream’s count runs ahead of the rows it serves. Request an earlier page; the filters are not what emptied this page.',
    );
  });
});

describe('wideningGuidance', () => {
  it('names the observer and project options only when each was supplied', () => {
    expect(
      wideningGuidance({ quality_grade: ['research', 'needs_id'], user_login: 'kueda' }, false),
    ).toBe('Drop user_login or confirm the observer with inaturalist_resolve_name.');
    expect(
      wideningGuidance({ quality_grade: ['research', 'needs_id'], project_id: 227779 }, false),
    ).toBe('Drop project_id or confirm it with inaturalist_resolve_name.');
    expect(wideningGuidance({ quality_grade: ['research', 'needs_id'] }, false)).toBeUndefined();
  });

  it.each([
    [{ q: 'moth' }, 'Drop q.'],
    [{ q: 'moth', search_on: 'tags' }, 'Drop search_on or drop q with it.'],
    [{ license: ['cc0'] }, 'Drop license.'],
    [{ photo_license: ['cc-by'] }, 'Drop photo_license.'],
    [{ licensed: false }, 'Drop licensed.'],
    [{ expected_nearby: false }, 'Drop expected_nearby.'],
    [{ expected_nearby: true }, 'Drop expected_nearby.'],
    [{ ident_taxon_id: [1579017, 5097] }, 'Drop ident_taxon_id.'],
    [{ photo_licensed: true }, 'Drop photo_licensed.'],
    [{ iconic_taxa: ['Chromista'] }, 'Drop iconic_taxa.'],
  ] as const)('names the supplied filter %j in the drop list', (filter, expected) => {
    expect(wideningGuidance({ quality_grade: ['research', 'needs_id'], ...filter }, false)).toBe(
      expected,
    );
  });

  it('names the identifier and unobserved-by filters after the observer, only when supplied', () => {
    expect(
      wideningGuidance(
        {
          quality_grade: ['research', 'needs_id'],
          user_id: 1,
          ident_user_id: 'ajwright',
          unobserved_by_user_id: 134993,
          project_id: 5,
        },
        false,
      ),
    ).toBe(
      'Drop user_id or confirm the observer with inaturalist_resolve_name, drop ident_user_id or confirm the identifier with inaturalist_resolve_name, drop unobserved_by_user_id or confirm the user with inaturalist_resolve_name, or drop project_id or confirm it with inaturalist_resolve_name.',
    );
    expect(
      wideningGuidance({ quality_grade: ['research', 'needs_id'], user_login: 'kueda' }, false),
    ).not.toMatch(/ident_user_id|unobserved_by_user_id/);
  });

  it('never names an empty array the caller already sees reported as ignored', () => {
    expect(
      wideningGuidance(
        {
          quality_grade: ['research', 'needs_id'],
          license: [],
          ident_taxon_id: [],
          photo_license: [],
          iconic_taxa: [],
        },
        false,
      ),
    ).toBeUndefined();
  });

  it('checks the annotation pairing before the quality_grade remedy, naming the taxon when given', () => {
    expect(
      wideningGuidance({ quality_grade: ['research'], term_id: [1], term_value_id: [6] }, true),
    ).toBe(
      'Widen the area, check the term_id/term_value_id pairing with inaturalist_list_reference topic controlled_terms, or set quality_grade to include "needs_id".',
    );
    expect(
      wideningGuidance(
        { quality_grade: ['research', 'needs_id'], taxon_id: 3, term_id: [1], term_value_id: [6] },
        false,
      ),
    ).toBe(
      'Drop taxon_id or confirm it with inaturalist_resolve_name, or check the term_id/term_value_id pairing with inaturalist_list_reference topic controlled_terms and taxon_id.',
    );
    expect(wideningGuidance({ quality_grade: ['research', 'needs_id'], term_id: [1] }, false)).toBe(
      'Check term_id with inaturalist_list_reference topic controlled_terms.',
    );
  });
});

describe('captiveCohortNotice', () => {
  const NOTICE =
    'Captive and cultivated records are graded casual, so captive: true without "casual" in quality_grade matches only records whose grade disagrees with their captive flag. Add "casual" to quality_grade for captive or cultivated records.';

  it.each([['research'], ['needs_id'], ['research', 'needs_id'], ['needs_id', 'research']])(
    'discloses the grade-inconsistent cohort for captive true with %j',
    (...quality_grade) => {
      expect(captiveCohortNotice({ captive: true, quality_grade })).toBe(NOTICE);
    },
  );

  it.each([['casual'], ['research', 'casual'], ['needs_id', 'casual', 'research']])(
    'stays silent once casual is anywhere in %j',
    (...quality_grade) => {
      expect(captiveCohortNotice({ captive: true, quality_grade })).toBeUndefined();
    },
  );

  it.each([['research'], ['casual'], ['research', 'needs_id']])(
    'stays silent for wild-only or unset captive with %j',
    (...quality_grade) => {
      expect(captiveCohortNotice({ captive: false, quality_grade })).toBeUndefined();
      expect(captiveCohortNotice({ quality_grade })).toBeUndefined();
    },
  );

  it('drops the needs_id remedy from widening guidance under captive: true, which casual grades', () => {
    expect(wideningGuidance({ quality_grade: ['research'], captive: true }, true)).toBe(
      'Widen the area.',
    );
    expect(wideningGuidance({ quality_grade: ['research'], captive: true }, false)).toBeUndefined();
    expect(
      wideningGuidance({ quality_grade: ['casual'], captive: true, d1: '2027-01-01' }, true),
    ).toBe('Widen or drop d1/d2, or widen the area.');
    expect(wideningGuidance({ quality_grade: ['research'], captive: false }, false)).toBe(
      'Set quality_grade to include "needs_id".',
    );
  });
});

describe('exceedsWindow', () => {
  it('is false when the product sits inside the window', () => {
    expect(exceedsWindow(1, 20, 10_000)).toBe(false);
    expect(exceedsWindow(500, 20, 10_000)).toBe(false);
  });

  it('is false exactly at the window boundary', () => {
    expect(exceedsWindow(500, 20, 10_000)).toBe(false);
    expect(exceedsWindow(1, 10_000, 10_000)).toBe(false);
  });

  it('is true one past the window boundary', () => {
    expect(exceedsWindow(501, 20, 10_000)).toBe(true);
    expect(exceedsWindow(1, 10_001, 10_000)).toBe(true);
  });
});

describe('working 0.4.0 annotation filter characterization', () => {
  it('forwards unlisted and cross-attribute positive integers through resolveAnnotation without rejecting', () => {
    expect(resolveAnnotation({ term_id: [22], term_value_id: [62] })).toEqual({
      ok: true,
      value: { term_id: [22], term_value_id: [62] },
    });
    expect(resolveAnnotation({ term_id: [1], term_value_id: [18] })).toEqual({
      ok: true,
      value: { term_id: [1], term_value_id: [18] },
    });
    expect(resolveAnnotation({ term_id: [1, 999] })).toEqual({
      ok: true,
      value: { term_id: [1, 999] },
    });
    expect(emptyFilterNotice({ term_id: [], term_value_id: [] })).toBe(
      'term_id, term_value_id were empty and ignored; omit empty filters to search without those restrictions.',
    );
    expect(annotationFilterNotice({ term_id: [1], term_value_id: [6, 18] })).toContain(
      'membership sets, not positional pairs',
    );
  });
});

describe('annotationMembershipNotice', () => {
  it('returns undefined when term_id is omitted or empty, even when controlled terms are unavailable', () => {
    expect(annotationMembershipNotice({}, undefined)).toBeUndefined();
    expect(annotationMembershipNotice({ term_id: [] }, undefined)).toBeUndefined();
    expect(annotationMembershipNotice({}, DEFAULT_CONTROLLED_TERMS)).toBeUndefined();
    expect(
      annotationMembershipNotice({ term_id: [], term_value_id: [] }, DEFAULT_CONTROLLED_TERMS),
    ).toBeUndefined();
  });

  it('discloses an unavailable controlled_terms check while naming only supplied annotation fields', () => {
    const termOnly = annotationMembershipNotice({ term_id: [1] }, undefined);
    expect(termOnly).toBe(
      'Annotation IDs (term_id) were not checked against controlled_terms; check them with inaturalist_list_reference topic controlled_terms if results look unexpected.',
    );
    expect(termOnly).not.toContain('term_value_id');

    const withValues = annotationMembershipNotice({ term_id: [1], term_value_id: [18] }, undefined);
    expect(withValues).toBe(
      'Annotation IDs (term_id and term_value_id) were not checked against controlled_terms; check them with inaturalist_list_reference topic controlled_terms if results look unexpected.',
    );
  });

  it.each([
    { term_id: [1] },
    { term_id: [1], term_value_id: [] },
    { term_id: [1], term_value_id: [6] },
    { term_id: [9], term_value_id: [20] },
    { term_id: [17], term_value_id: [20] },
    { term_id: [9, 17], term_value_id: [20] },
    { term_id: [1, 17], term_value_id: [6, 18] },
  ])('returns undefined for valid listed inputs: %j', (input) => {
    expect(annotationMembershipNotice(input, DEFAULT_CONTROLLED_TERMS)).toBeUndefined();
  });

  it('names unowned values and every owning parent attribute, including shared value 20 under 17 and 9', () => {
    const single = annotationMembershipNotice(
      { term_id: [1], term_value_id: [18] },
      DEFAULT_CONTROLLED_TERMS,
    );
    expect(single).toBe(
      'term_value_id 18 (Alive) belongs to term_id 17 (Alive or Dead), which is not in term_id [1], so iNaturalist cannot match it. Add the owning attribute to term_id or remove the unowned term_value_id.',
    );

    const partialUnion = annotationMembershipNotice(
      { term_id: [1], term_value_id: [6, 18] },
      DEFAULT_CONTROLLED_TERMS,
    );
    expect(partialUnion).toBe(single);

    const sharedValue = annotationMembershipNotice(
      { term_id: [1], term_value_id: [20] },
      DEFAULT_CONTROLLED_TERMS,
    );
    expect(sharedValue).toBe(
      'term_value_id 20 (Cannot Be Determined) belongs to term_id 17 (Alive or Dead) and 9 (Sex), neither of which is in term_id [1], so iNaturalist cannot match it. Add the owning attribute to term_id or remove the unowned term_value_id.',
    );

    const multipleUnowned = annotationMembershipNotice(
      { term_id: [1], term_value_id: [13, 18] },
      DEFAULT_CONTROLLED_TERMS,
    );
    expect(multipleUnowned).toBe(
      'term_value_id 13 (Flowers) belongs to term_id 12 (Flowers and Fruits); term_value_id 18 (Alive) belongs to term_id 17 (Alive or Dead); none of those attributes is in term_id [1], so iNaturalist cannot match them. Add the owning attribute to term_id or remove the unowned term_value_id.',
    );
  });

  it('handles values shared across three attributes and sparse null labels without inventing facts', () => {
    const sparseTerms = [
      { id: 1, label: null, multivalued: false, values: [{ id: 6, label: null, blocking: false }] },
      {
        id: 101,
        label: null,
        multivalued: false,
        values: [{ id: 50, label: null, blocking: false }],
      },
      {
        id: 102,
        label: 'Attr B',
        multivalued: false,
        values: [{ id: 50, label: 'Shared', blocking: false }],
      },
      {
        id: 103,
        label: null,
        multivalued: false,
        values: [{ id: 50, label: null, blocking: false }],
      },
    ];
    expect(annotationMembershipNotice({ term_id: [1], term_value_id: [50] }, sparseTerms)).toBe(
      'term_value_id 50 (Shared) belongs to term_id 101, 102 (Attr B), and 103, none of which is in term_id [1], so iNaturalist cannot match it. Add the owning attribute to term_id or remove the unowned term_value_id.',
    );
    expect(
      annotationMembershipNotice({ term_id: [1], term_value_id: [18] }, [
        { id: 1, label: null, multivalued: false, values: [] },
        {
          id: 17,
          label: null,
          multivalued: false,
          values: [{ id: 18, label: null, blocking: false }],
        },
      ]),
    ).toBe(
      'term_value_id 18 belongs to term_id 17, which is not in term_id [1], so iNaturalist cannot match it. Add the owning attribute to term_id or remove the unowned term_value_id.',
    );
    expect(
      annotationMembershipNotice({ term_id: [1], term_value_id: [18] }, [
        { id: 1, label: 'Life Stage', multivalued: false, values: [] },
        {
          id: 17,
          label: 'Alive\n[or] *Dead*',
          multivalued: false,
          values: [{ id: 18, label: '*Alive* & well', blocking: false }],
        },
      ]),
    ).toBe(
      'term_value_id 18 belongs to term_id 17, which is not in term_id [1], so iNaturalist cannot match it. Add the owning attribute to term_id or remove the unowned term_value_id.',
    );
  });

  it('describes unlisted attribute and value IDs as unlisted, never invalid, and composes with unowned values', () => {
    const unlistedValue = annotationMembershipNotice(
      { term_id: [22], term_value_id: [62] },
      DEFAULT_CONTROLLED_TERMS,
    );
    expect(unlistedValue).toBe(
      'term_value_id 62 is unlisted in controlled_terms; iNaturalist still ran the query because unlisted annotations can match records (check published IDs with inaturalist_list_reference topic controlled_terms).',
    );
    expect(unlistedValue?.toLowerCase()).not.toContain('invalid');

    const unlistedTerm = annotationMembershipNotice({ term_id: [999] }, DEFAULT_CONTROLLED_TERMS);
    expect(unlistedTerm).toBe(
      'term_id 999 is unlisted in controlled_terms; iNaturalist still ran the query because unlisted annotations can match records (check published IDs with inaturalist_list_reference topic controlled_terms).',
    );
    expect(unlistedTerm).not.toContain('term_value_id');

    const partialUnlistedTerm = annotationMembershipNotice(
      { term_id: [1, 999] },
      DEFAULT_CONTROLLED_TERMS,
    );
    expect(partialUnlistedTerm).toBe(unlistedTerm);

    const bothUnlisted = annotationMembershipNotice(
      { term_id: [999], term_value_id: [888, 777] },
      DEFAULT_CONTROLLED_TERMS,
    );
    expect(bothUnlisted).toBe(
      'term_id 999 and term_value_id 888, 777 are unlisted in controlled_terms; iNaturalist still ran the query because unlisted annotations can match records (check published IDs with inaturalist_list_reference topic controlled_terms).',
    );

    const composed = annotationMembershipNotice(
      { term_id: [1, 999], term_value_id: [18, 62] },
      DEFAULT_CONTROLLED_TERMS,
    );
    expect(composed).toContain('term_value_id 18 (Alive) belongs to term_id 17 (Alive or Dead)');
    expect(composed).toContain('term_id 999 and term_value_id 62 are unlisted in controlled_terms');
  });

  it('deduplicates repeated term_id and term_value_id values in first-seen order so each ID is named once', () => {
    const repeatedUnowned = annotationMembershipNotice(
      { term_id: [1, 1], term_value_id: [18, 18] },
      DEFAULT_CONTROLLED_TERMS,
    );
    expect(repeatedUnowned?.match(/\b18\b/g)).toHaveLength(1);
    expect(repeatedUnowned?.match(/term_id \[1\]/g)).toHaveLength(1);

    const repeatedUnlisted = annotationMembershipNotice(
      { term_id: [999, 999], term_value_id: [62, 62] },
      DEFAULT_CONTROLLED_TERMS,
    );
    expect(repeatedUnlisted?.match(/\b999\b/g)).toHaveLength(1);
    expect(repeatedUnlisted?.match(/\b62\b/g)).toHaveLength(1);
  });

  it('suppresses the generic annotation pairing option in wideningGuidance only when suppressAnnotationCheck is true', () => {
    expect(
      wideningGuidance({ quality_grade: ['research'], term_id: [1], term_value_id: [18] }, true, {
        suppressAnnotationCheck: true,
      }),
    ).toBe('Widen the area, or set quality_grade to include "needs_id".');
    expect(
      wideningGuidance({ quality_grade: ['research', 'needs_id'], term_id: [999] }, false, {
        suppressAnnotationCheck: true,
      }),
    ).toBeUndefined();
    expect(
      wideningGuidance({ quality_grade: ['research'], term_id: [1], term_value_id: [6] }, true, {
        suppressAnnotationCheck: false,
      }),
    ).toBe(
      'Widen the area, check the term_id/term_value_id pairing with inaturalist_list_reference topic controlled_terms, or set quality_grade to include "needs_id".',
    );
  });
});
