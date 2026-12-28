/**
 * @fileoverview The filter surface every area-scoped iNaturalist tool shares —
 * Zod shape fragments plus the in-process validation upstream does not perform.
 *
 * The API answers almost any malformed query with HTTP 200 and a plausible
 * result set: a lone `lat` searches the whole 387M-record index, a `d1` it
 * cannot parse drops the date filter entirely, and a `term_value_id` without its
 * `term_id` is ignored. Each helper here returns a result rather than throwing,
 * so the calling handler keeps its own literal `ctx.fail` and its own recovery
 * string.
 *
 * @module mcp-server/tools/observation-filters
 */

import { z } from '@cyanheads/mcp-ts-core';
import { clampLimits, LIMIT_CAPS } from '@/mcp-server/tools/limit-policy.js';
import type { QueryParams } from '@/services/inaturalist/inaturalist-service.js';
import type { ControlledTerm } from '@/services/inaturalist/types.js';
import {
  CONSERVATION_STATUS_CODES,
  ICONIC_TAXA,
  QUALITY_GRADES,
  RANK_LEVEL,
  RANKS,
  type Rank,
} from '@/services/inaturalist/vocabularies.js';

/** A validated filter fragment, or the sentence explaining what the caller must change. */
export type FilterResult<T> = { ok: true; value: T } | { ok: false; message: string };

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * True when a `YYYY-MM-DD` string names a day that exists. Upstream drops a
 * `2026-02-30` or `2025-13-01` bound exactly as it drops `notadate`, so the
 * shape regex alone does not stop the silent widening. A value the pattern
 * already rejects passes here, so a malformed date carries one issue, not two.
 * `setUTCFullYear` rather than `Date.UTC`, which reads years 0–99 as 1900–1999
 * and would reject `0000-02-29`, a day upstream honours.
 */
function isCalendarDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return true;
  const [year, month, day] = value.split('-').map(Number) as [number, number, number];
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * An observed-on bound. The pattern is what JSON Schema advertises; the
 * calendar refinement rejects at the same schema layer, so an impossible date
 * fails exactly the way a malformed one does.
 */
const observedOnDate = z
  .string()
  .regex(ISO_DATE)
  .refine(isCalendarDate, { message: 'not a real calendar date — check the month and day.' })
  .optional();

/**
 * Form clients submit every optional string field, blank when the user left it
 * empty. A blank is "unset", never a value to validate, so it is dropped before
 * the field's own validator runs. Wrap an optional string schema with this; the
 * advertised JSON Schema is unchanged, since only the inner schema is emitted.
 */
export const blankAsUnset = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema);

/** Matches queries carrying at least one Unicode letter or number for zero-hit guidance. */
export const HAS_ALPHANUMERIC = /[\p{L}\p{N}]/u;

/** The upstream result window: `page × per_page` past this answers HTTP 403. */
export const RESULT_WINDOW = 10_000;

/** Elasticsearch's signed 32-bit integer ceiling for int32-bounded upstream inputs (project_id, id_below cursors, acc_below, find_places place_id, and identification ID filters). */
export const UPSTREAM_INT_MAX = 2_147_483_647;

/**
 * Both leaderboards aggregate only the top 500. Upstream may return a partial
 * page across that boundary and no rows for offsets at or beyond it.
 */
export const LEADERBOARD_WINDOW = LIMIT_CAPS.leaderboard;

/**
 * The three mutually exclusive ways to name an area. Supplied partially or in
 * two forms at once, upstream silently widens to the global index, so the shape
 * is validated as a unit by {@link resolveArea}.
 */
export const areaInputShape = {
  place_id: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      'Numeric iNaturalist place id from inaturalist_find_places. Mutually exclusive with the lat/lng/radius triple and the bounding box.',
    ),
  lat: z
    .number()
    .min(-90)
    .max(90)
    .optional()
    .describe('Latitude of the search centre, in decimal degrees. Requires lng and radius.'),
  lng: z
    .number()
    .min(-180)
    .max(180)
    .optional()
    .describe('Longitude of the search centre, in decimal degrees. Requires lat and radius.'),
  radius: (clampLimits ? z.number() : z.number().max(500))
    .optional()
    .describe(
      `Search radius around lat/lng, in KILOMETRES, greater than 0. Requires lat and lng. Ceiling: ${clampLimits ? LIMIT_CAPS.radius : 500}; oversized values are ${clampLimits ? 'clamped with notice' : 'rejected'}.`,
    ),
  nelat: z
    .number()
    .min(-90)
    .max(90)
    .optional()
    .describe(
      'North-east corner latitude of the bounding box, at or north of swlat. All four corners or none.',
    ),
  nelng: z
    .number()
    .min(-180)
    .max(180)
    .optional()
    .describe(
      'North-east corner longitude of the bounding box. All four corners or none. West of swlng is accepted: it describes a box crossing the antimeridian.',
    ),
  swlat: z
    .number()
    .min(-90)
    .max(90)
    .optional()
    .describe('South-west corner latitude of the bounding box. All four corners or none.'),
  swlng: z
    .number()
    .min(-180)
    .max(180)
    .optional()
    .describe('South-west corner longitude of the bounding box. All four corners or none.'),
};

/**
 * Observed-on date bounds. A value upstream cannot parse — malformed or not a
 * real calendar day — drops the filter silently, and d1 after d2 narrows to
 * zero; {@link resolveDateRange} checks the order.
 */
export const dateRangeInputShape = {
  d1: blankAsUnset(observedOnDate).describe(
    'Earliest observation date, YYYY-MM-DD. Inclusive. Must be on or before d2.',
  ),
  d2: blankAsUnset(observedOnDate).describe('Latest observation date, YYYY-MM-DD. Inclusive.'),
};

/** Upload-calendar bounds, independent of observation-date bounds. */
export const creationDateRangeInputShape = {
  created_d1: blankAsUnset(observedOnDate).describe(
    'Earliest upload date, YYYY-MM-DD. Inclusive. Must be on or before created_d2.',
  ),
  created_d2: blankAsUnset(observedOnDate).describe('Latest upload date, YYYY-MM-DD. Inclusive.'),
};

/** Calendar date or timezone-bearing ISO datetime, with calendar validity enforced by the date schemas. */
export const updatedSinceInputShape = {
  updated_since: blankAsUnset(
    z.union([observedOnDate.unwrap(), z.iso.datetime({ offset: true })]).optional(),
  ).describe(
    'Records updated since this calendar date (YYYY-MM-DD) or ISO datetime with timezone, e.g. 2026-10-30T12:00:00Z.',
  ),
};

/** Names ignored optional filter arrays without changing their accepted shape. */
export function emptyFilterNotice(input: object): string | undefined {
  const fields = Object.entries(input)
    .filter(
      ([key, value]) =>
        [
          'license',
          'photo_license',
          'ident_taxon_id',
          'without_taxon_id',
          'csi',
          'term_id',
          'term_value_id',
          'iconic_taxa',
          'month',
          'obscuration',
        ].includes(key) &&
        Array.isArray(value) &&
        value.length === 0,
    )
    .map(([key]) => key);
  return fields.length > 0
    ? `${fields.join(', ')} ${fields.length === 1 ? 'was' : 'were'} empty and ignored; omit empty filters to search without those restrictions.`
    : undefined;
}

/**
 * Discloses the grade-inconsistent cohort. iNaturalist grades captive and
 * cultivated records casual, so `captive: true` under a quality_grade without
 * `casual` matches only records whose grade disagrees with their captive flag —
 * a real cohort a data-quality check asks for, so the call still runs, and
 * `casual` is never added for the caller, since a defaulted and an explicit
 * `["research"]` cannot be told apart. Undefined outside that cohort, and on
 * tools that take no `captive`.
 */
export function captiveCohortNotice(input: {
  captive?: boolean | undefined;
  quality_grade: readonly string[];
}): string | undefined {
  if (input.captive !== true || input.quality_grade.includes('casual')) return;
  return 'Captive and cultivated records are graded casual, so captive: true without "casual" in quality_grade matches only records whose grade disagrees with their captive flag. Add "casual" to quality_grade for captive or cultivated records.';
}

/** Explains the union semantics when an annotation filter has several distinct members. */
export function annotationFilterNotice(input: {
  term_id?: readonly number[] | undefined;
  term_value_id?: readonly number[] | undefined;
}): string | undefined {
  if (new Set(input.term_id).size <= 1 && new Set(input.term_value_id).size <= 1) return;
  return 'Multiple annotation values match any one annotation whose attribute is in term_id and whose value is in term_value_id when supplied; these are membership sets, not positional pairs or a requirement to match both annotations.';
}

function joinList(items: readonly string[]): string {
  const last = items.at(-1);
  if (last === undefined) return '';
  if (items.length === 1) return last;
  if (items.length === 2) return `${items[0]} and ${last}`;
  return `${items.slice(0, -1).join(', ')}, and ${last}`;
}

const SAFE_TERM_LABEL = /^[A-Za-z0-9 /-]+$/;

function formatTermRef(id: number, label: string | null | undefined): string {
  return label && SAFE_TERM_LABEL.test(label) ? `${id} (${label})` : String(id);
}

/**
 * Post-query check of supplied annotation IDs against the 24-hour cached
 * `/controlled_terms` vocabulary. Upstream silently drops values outside the
 * requested attributes and unknown IDs, while omitting real indexed pairs
 * (such as `22|62`) from `/controlled_terms`, so findings are disclosed as a
 * notice rather than rejected before I/O.
 */
export function annotationMembershipNotice(
  input: {
    term_id?: readonly number[] | undefined;
    term_value_id?: readonly number[] | undefined;
  },
  terms: readonly ControlledTerm[] | undefined,
): string | undefined {
  if (!input.term_id?.length) return;
  if (terms === undefined) {
    const checkedFields = input.term_value_id?.length ? 'term_id and term_value_id' : 'term_id';
    return `Annotation IDs (${checkedFields}) were not checked against controlled_terms; check them with inaturalist_list_reference topic controlled_terms if results look unexpected.`;
  }

  const requestedTermIds = new Set(input.term_id);
  const termIds = [...requestedTermIds];
  const valueIds = [...new Set(input.term_value_id ?? [])];

  const knownTermIds = new Set<number>();
  const valueLabelById = new Map<number, string | null>();
  const ownersByValueId = new Map<number, ControlledTerm[]>();
  for (const term of terms) {
    knownTermIds.add(term.id);
    for (const value of term.values) {
      if (
        !valueLabelById.has(value.id) ||
        (valueLabelById.get(value.id) === null && value.label !== null)
      ) {
        valueLabelById.set(value.id, value.label);
      }
      const owners = ownersByValueId.get(value.id);
      if (owners) {
        if (!owners.some((owner) => owner.id === term.id)) owners.push(term);
      } else {
        ownersByValueId.set(value.id, [term]);
      }
    }
  }

  const unowned = valueIds.flatMap((valueId) => {
    const owners = ownersByValueId.get(valueId);
    if (!owners || owners.some((owner) => requestedTermIds.has(owner.id))) return [];
    return [
      {
        value: formatTermRef(valueId, valueLabelById.get(valueId)),
        owners: owners.map((owner) => formatTermRef(owner.id, owner.label)),
      },
    ];
  });

  const unlistedTermIds = termIds.filter((id) => !knownTermIds.has(id));
  const unlistedValueIds = valueIds.filter((id) => !ownersByValueId.has(id));

  const notices: string[] = [];
  const [firstUnowned, ...moreUnowned] = unowned;
  if (firstUnowned !== undefined && moreUnowned.length === 0) {
    const qualifier =
      firstUnowned.owners.length === 1
        ? 'which is not'
        : firstUnowned.owners.length === 2
          ? 'neither of which is'
          : 'none of which is';
    notices.push(
      `term_value_id ${firstUnowned.value} belongs to term_id ${joinList(firstUnowned.owners)}, ${qualifier} in term_id [${termIds.join(', ')}], so iNaturalist cannot match it. Add the owning attribute to term_id or remove the unowned term_value_id.`,
    );
  } else if (firstUnowned !== undefined) {
    const clauses = unowned.map(
      (entry) => `term_value_id ${entry.value} belongs to term_id ${joinList(entry.owners)}`,
    );
    notices.push(
      `${clauses.join('; ')}; none of those attributes is in term_id [${termIds.join(', ')}], so iNaturalist cannot match them. Add the owning attribute to term_id or remove the unowned term_value_id.`,
    );
  }

  if (unlistedTermIds.length > 0 || unlistedValueIds.length > 0) {
    const parts: string[] = [];
    if (unlistedTermIds.length > 0) parts.push(`term_id ${unlistedTermIds.join(', ')}`);
    if (unlistedValueIds.length > 0) parts.push(`term_value_id ${unlistedValueIds.join(', ')}`);
    const verb = unlistedTermIds.length + unlistedValueIds.length === 1 ? 'is' : 'are';
    notices.push(
      `${parts.join(' and ')} ${verb} unlisted in controlled_terms; iNaturalist still ran the query because unlisted annotations can match records (check published IDs with inaturalist_list_reference topic controlled_terms).`,
    );
  }

  return notices.length > 0 ? notices.join(' ') : undefined;
}

/** The two defaults that most determine what an answer means, plus the annotation pair. */
export const observationFilterInputShape = {
  quality_grade: z
    .array(z.enum(QUALITY_GRADES))
    .min(1)
    .default(['research'])
    .describe(
      'Identification confidence tiers to include, normalized to unique values in first-appearance order. Defaults to research-grade only; adding "needs_id" roughly doubles the corpus and lowers identification confidence.',
    ),
  captive: z
    .boolean()
    .default(false)
    .describe(
      'True returns captive and cultivated records only — zoo animals, garden plantings; false returns wild records only. Defaults to false. Captive records are graded casual, so pair true with "casual" in quality_grade.',
    ),
  term_id: z
    .array(z.number().int().min(1))
    .optional()
    .describe(
      'Annotation attribute ids, from inaturalist_list_reference topic controlled_terms — e.g. 1 for Life Stage. Multiple ids match any one annotation, not all annotations; arrays are membership sets, not positional pairs.',
    ),
  term_value_id: z
    .array(z.number().int().min(1))
    .optional()
    .describe(
      'Annotation value ids, from the same attribute listing — e.g. 6 for Larva. Requires term_id. Multiple ids match any one annotation with an attribute in term_id and a value in this set, not both annotations.',
    ),
  iconic_taxa: z
    .array(z.enum(ICONIC_TAXA))
    .optional()
    .describe(
      'Broad organism groups, by their scientific iconic-taxon name — Aves, not "Birds"; inaturalist_list_reference topic iconic_taxa lists them.',
    ),
};

function singleUserLoginSchema(message: string) {
  return z
    .string()
    .trim()
    .min(1, { message })
    .refine((value) => value !== 'any' && !value.includes(','), { message });
}

/**
 * Who recorded a sighting, and which project collected it. Each value comes from
 * `inaturalist_resolve_name` — an observer's `login` also rides leaderboard
 * entries and every observation's `observer`. An unknown value answers 422 and
 * surfaces typed; a blank login reads as unset, while whitespace-only values,
 * `"any"`, and comma lists fail validation before I/O. {@link resolveObserver}
 * checks the observer pair.
 */
export const observerProjectInputShape = {
  user_id: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      'Restrict to one observer, by numeric user id from inaturalist_resolve_name type user. Mutually exclusive with user_login.',
    ),
  user_login: blankAsUnset(
    singleUserLoginSchema('Supply one observer login, or omit user_login.').optional(),
  ).describe(
    'Restrict to one observer, by login — the login on an inaturalist_resolve_name user candidate, a leaderboard entry, or an observation’s observer. Mutually exclusive with user_id.',
  ),
  project_id: z
    .number()
    .int()
    .min(1)
    .max(UPSTREAM_INT_MAX)
    .optional()
    .describe(
      'Restrict to observations in one project, by numeric project id from inaturalist_resolve_name type project. Your filters further restrict collection and umbrella results. Traditional project criteria describe entry rules and may differ from current records.',
    ),
};

/** A user named by positive integer id or by single login, as upstream takes either in one parameter. */
function userIdOrLogin(field: 'ident_user_id' | 'unobserved_by_user_id') {
  const message = `Supply one user login or numeric ID for ${field}, or omit it.`;
  return blankAsUnset(
    z.union([z.number().int().min(1), singleUserLoginSchema(message)]).optional(),
  );
}

/**
 * Who identified a record, and whose life list it is missing from — search and
 * species counts only. Each takes an id or a login in one field; an unknown
 * value answers 422 and surfaces typed. A blank reads as unset; whitespace-only
 * values, `"any"`, and comma lists fail validation before I/O.
 */
export const userActivityInputShape = {
  ident_user_id: userIdOrLogin('ident_user_id').describe(
    'Restrict to records carrying an identification by this user, by numeric user id or login from inaturalist_resolve_name type user. The user’s own observations count.',
  ),
  unobserved_by_user_id: userIdOrLogin('unobserved_by_user_id').describe(
    'Restrict to records of taxa this user has never observed, by numeric user id or login from inaturalist_resolve_name type user.',
  ),
};

/** Taxon and identification filters shared by observation search and species counts. */
export const taxonStatusInputShape = {
  ident_taxon_id: z
    .array(z.number().int().min(1))
    .optional()
    .describe(
      'Match every listed taxon across current, non-hidden identifications. Withdrawn identifications are excluded. A single identification can match several ids through its ancestors. taxon_id filters the assigned taxon separately. ident_user_id can match a different identification. An unknown id can yield no results.',
    ),
  expected_nearby: z
    .boolean()
    .optional()
    .describe(
      'Filter by the observation’s indexed geomodel score at its location. True selects geo_score >= 1, false selects geo_score < 1. Omit to include unscored observations. A low score alone establishes neither rarity nor misidentification.',
    ),
  hrank: blankAsUnset(z.enum(RANKS).optional()).describe(
    'Highest (coarsest) identification rank level to accept. Must be at or above lrank.',
  ),
  lrank: blankAsUnset(z.enum(RANKS).optional()).describe(
    'Lowest (finest) identification rank level to accept. Equal bounds select a level, including ranks sharing that level such as species and hybrid.',
  ),
  csi: z
    .array(z.enum(CONSERVATION_STATUS_CODES))
    .optional()
    .describe(
      'IUCN-normalised conservation status codes. Matches global statuses plus statuses listed at exactly place_id, excluding ancestor-place listings. Use conservation.statuses[].place_id from inaturalist_get_taxon. Decode with inaturalist_list_reference topic conservation_status_codes.',
    ),
  threatened: z
    .boolean()
    .optional()
    .describe('Filter the observation’s indexed taxon as threatened at its location.'),
  native: z
    .boolean()
    .optional()
    .describe('Filter the observation’s indexed taxon as native at its location.'),
  introduced: z
    .boolean()
    .optional()
    .describe('Filter the observation’s indexed taxon as introduced at its location.'),
  endemic: z
    .boolean()
    .optional()
    .describe('Filter the observation’s indexed taxon as endemic at its location.'),
};

/** Observed calendar months; exposed only on endpoints that forward this filter. */
export const monthInputShape = {
  month: z
    .array(z.number().int().min(1).max(12))
    .optional()
    .describe('Observed calendar months, 1–12, matched as alternatives.'),
};

/** Optional narrowing filters whose supplied values can explain a zero-hit query. */
export type OptionalNarrowingFilters = {
  ident_taxon_id?: readonly number[] | undefined;
  expected_nearby?: boolean | undefined;
  introduced?: boolean | undefined;
  native?: boolean | undefined;
  threatened?: boolean | undefined;
  endemic?: boolean | undefined;
  csi?: readonly string[] | undefined;
  hrank?: string | undefined;
  lrank?: string | undefined;
  rank?: string | undefined;
  iconic_taxa?: readonly string[] | undefined;
  month?: readonly number[] | undefined;
  acc_below?: number | undefined;
  obscuration?: readonly string[] | undefined;
  created_d1?: string | undefined;
  created_d2?: string | undefined;
  updated_since?: string | undefined;
  identifications?: string | undefined;
  q?: string | undefined;
  search_on?: string | undefined;
  license?: readonly string[] | undefined;
  photo_license?: readonly string[] | undefined;
  licensed?: boolean | undefined;
  photo_licensed?: boolean | undefined;
};

/** The drop list, in the order its entries are named. `search_on` rides the `q` entry. */
const DROPPABLE_FILTERS = [
  'ident_taxon_id',
  'expected_nearby',
  'introduced',
  'native',
  'threatened',
  'endemic',
  'csi',
  'hrank',
  'lrank',
  'rank',
  'iconic_taxa',
  'month',
  'acc_below',
  'obscuration',
  'created_d1',
  'created_d2',
  'updated_since',
  'identifications',
  'q',
  'license',
  'photo_license',
  'licensed',
  'photo_licensed',
] as const;

/** Names only supplied, nonempty filters; empty arrays already have an ignored-filter notice. */
export function optionalFilterGuidance(input: OptionalNarrowingFilters): string[] {
  return DROPPABLE_FILTERS.flatMap((key) => {
    const value = input[key];
    if (value === undefined || (Array.isArray(value) && value.length === 0)) return [];
    // search_on without q is refused, so q is never dropped on its own beside it.
    if (key === 'q' && input.search_on !== undefined) return ['drop search_on or drop q with it'];
    return [`drop ${key}`];
  });
}

export type AreaInput = {
  place_id?: number | undefined;
  lat?: number | undefined;
  lng?: number | undefined;
  radius?: number | undefined;
  nelat?: number | undefined;
  nelng?: number | undefined;
  swlat?: number | undefined;
  swlng?: number | undefined;
};

function present(...values: Array<number | undefined>): number {
  return values.filter((value) => value !== undefined).length;
}

/**
 * Reduces the three area forms to the upstream parameters for exactly one of
 * them, or explains why the combination cannot be sent. No area at all is a
 * valid global search and resolves to an empty fragment.
 */
export function resolveArea(
  input: AreaInput,
): FilterResult<QueryParams> & { radiusClamp?: { requested: number; applied: number } } {
  const triple = present(input.lat, input.lng, input.radius);
  const box = present(input.nelat, input.nelng, input.swlat, input.swlng);
  const place = input.place_id === undefined ? 0 : 1;
  const forms = place + (triple > 0 ? 1 : 0) + (box > 0 ? 1 : 0);

  if (forms === 0) return { ok: true, value: {} };
  if (forms > 1) {
    return {
      ok: false,
      message:
        'The area was given in more than one form. Use exactly one of place_id, the lat/lng/radius triple, or the four-corner bounding box.',
    };
  }
  if (triple > 0 && triple < 3) {
    return {
      ok: false,
      message: `The coordinate triple is incomplete — ${triple} of lat, lng and radius were supplied. A partial triple is not narrowed upstream; it searches the entire global index.`,
    };
  }
  if (box > 0 && box < 4) {
    return {
      ok: false,
      message: `The bounding box is incomplete — ${box} of nelat, nelng, swlat and swlng were supplied.`,
    };
  }

  if (place === 1) return { ok: true, value: { place_id: input.place_id } };
  if (input.radius !== undefined) {
    // Upstream answers a radius of 0 or less with HTTP 500, which the client then retries.
    if (input.radius <= 0) {
      return {
        ok: false,
        message: `radius must be greater than 0 kilometres; ${input.radius} was supplied. Upstream fails on a radius of 0 or less rather than returning an empty result.`,
      };
    }
    const radius = Math.min(input.radius, clampLimits ? LIMIT_CAPS.radius : 500);
    return {
      ok: true,
      value: { lat: input.lat, lng: input.lng, radius },
      ...(radius !== input.radius
        ? { radiusClamp: { requested: input.radius, applied: radius } }
        : {}),
    };
  }
  const bboxProblem = checkBoundingBox(input);
  if (bboxProblem) return { ok: false, message: bboxProblem };
  return {
    ok: true,
    value: {
      nelat: input.nelat,
      nelng: input.nelng,
      swlat: input.swlat,
      swlng: input.swlng,
    },
  };
}

/**
 * The corner-order rule for a complete bounding box, shared with
 * `inaturalist_find_places`, which validates its own corners. A box whose
 * `nelat` is south of `swlat` answers HTTP 500 upstream. `nelng` west of
 * `swlng` is deliberately allowed: that box crosses the antimeridian, and
 * upstream serves it.
 *
 * @returns The sentence naming the problem, or undefined when the box is valid.
 */
export function checkBoundingBox(box: {
  nelat?: number | undefined;
  swlat?: number | undefined;
}): string | undefined {
  if (box.nelat === undefined || box.swlat === undefined || box.nelat >= box.swlat) return;
  return `nelat ${box.nelat} is south of swlat ${box.swlat}. The north-east corner must be at or north of the south-west corner; upstream fails on an inverted box rather than returning an empty result.`;
}

/**
 * Validates the observed-on range. `d1` after `d2` answers HTTP 200 with zero
 * results, which reads as a genuine zero-hit. Equal bounds are a single day.
 * Both are already `YYYY-MM-DD`, so string order is date order.
 */
export function resolveDateRange(input: {
  d1?: string | undefined;
  d2?: string | undefined;
  created_d1?: string | undefined;
  created_d2?: string | undefined;
}): FilterResult<QueryParams> {
  const { d1, d2 } = input;
  if (d1 !== undefined && d2 !== undefined && d1 > d2) {
    return {
      ok: false,
      message: `d1 ${d1} is after d2 ${d2}. Upstream answers an inverted range with zero results rather than an error.`,
    };
  }
  const { created_d1, created_d2 } = input;
  if (created_d1 !== undefined && created_d2 !== undefined && created_d1 > created_d2) {
    return {
      ok: false,
      message: `created_d1 ${created_d1} is after created_d2 ${created_d2}. Pass the earlier upload date first.`,
    };
  }
  return {
    ok: true,
    value: {
      d1,
      d2,
      ...(created_d1 !== undefined ? { created_d1 } : {}),
      ...(created_d2 !== undefined ? { created_d2 } : {}),
    },
  };
}

/**
 * Validates the identification rank band. Upstream compares rank levels, so an
 * `hrank` at a finer level than `lrank` matches nothing and answers HTTP 200
 * with zero results. Ranks at the same level — an equal pair, or species and
 * hybrid — are a valid exact-level band.
 */
export function resolveRankRange(input: {
  hrank?: Rank | undefined;
  lrank?: Rank | undefined;
}): FilterResult<QueryParams> {
  const { hrank, lrank } = input;
  if (hrank !== undefined && lrank !== undefined && RANK_LEVEL[hrank] < RANK_LEVEL[lrank]) {
    return {
      ok: false,
      message: `hrank "${hrank}" is finer than lrank "${lrank}". hrank is the highest (coarsest) rank to accept and lrank the lowest (finest); inverted, upstream matches nothing and answers with zero results.`,
    };
  }
  return { ok: true, value: { hrank, lrank } };
}

/**
 * Validates the annotation pair. `term_value_id` alone is silently ignored
 * upstream, so the caller reads an unfiltered corpus believing it was filtered.
 */
export function resolveAnnotation(input: {
  term_id?: readonly number[] | undefined;
  term_value_id?: readonly number[] | undefined;
}): FilterResult<QueryParams> {
  const attributes = input.term_id ?? [];
  const values = input.term_value_id ?? [];
  if (values.length > 0 && attributes.length === 0) {
    return {
      ok: false,
      message:
        'term_value_id was supplied without term_id. Upstream ignores the value on its own and returns the unfiltered corpus.',
    };
  }
  return {
    ok: true,
    value: {
      ...(attributes.length > 0 ? { term_id: [...attributes] } : {}),
      ...(values.length > 0 ? { term_value_id: [...values] } : {}),
    },
  };
}

/**
 * Validates the observer pair. `user_id` and `user_login` together answer zero
 * upstream unless they name the same person, in which case one was redundant —
 * so the pair is refused rather than sent.
 */
export function resolveObserver(input: {
  user_id?: number | undefined;
  user_login?: string | undefined;
  project_id?: number | undefined;
}): FilterResult<QueryParams> {
  const { user_id, user_login, project_id } = input;
  if (user_id !== undefined && user_login !== undefined) {
    return {
      ok: false,
      message:
        'user_id and user_login were both supplied. Each names one observer on its own, and upstream answers a mismatched pair with zero results.',
    };
  }
  return { ok: true, value: { user_id, user_login, project_id } };
}

/**
 * The notice for an empty page when upstream still reports matches — the page,
 * not the filters, is what came back empty, so widening guidance would send the
 * caller after the wrong cause. Past the last page it names that page; a page
 * inside the reported range that still came back empty means the count ran
 * ahead of the rows, and naming a "last page" at or past it would contradict it.
 */
export function emptyPageNotice(args: {
  page: number;
  perPage: number;
  sizeField?: 'per_page' | 'limit';
  total: number;
  noun: string;
}): string {
  const { page, perPage, total, noun } = args;
  const last = Math.ceil(total / perPage);
  if (page > last) {
    return `Page ${page} is past the end: ${total} ${noun} match, so the last page holding results at ${args.sizeField ?? 'per_page'} ${perPage} is ${last}. Request page ${last} or lower — the filters are not what emptied this page.`;
  }
  return `Page ${page} came back empty although ${total} ${noun} match — upstream’s count runs ahead of the rows it serves. Request an earlier page; the filters are not what emptied this page.`;
}

/**
 * The ways to widen an empty answer, one per narrowing filter the call actually
 * supplied, joined into a sentence — guidance naming a filter the caller never
 * set sends it after a cause that is not there. Undefined when nothing the
 * caller controls narrowed the query.
 */
export function wideningGuidance(
  input: OptionalNarrowingFilters & {
    d1?: string | undefined;
    d2?: string | undefined;
    taxon_id?: number | undefined;
    user_id?: number | undefined;
    user_login?: string | undefined;
    ident_user_id?: number | string | undefined;
    unobserved_by_user_id?: number | string | undefined;
    project_id?: number | undefined;
    term_id?: readonly number[] | undefined;
    term_value_id?: readonly number[] | undefined;
    quality_grade: readonly string[];
    captive?: boolean | undefined;
  },
  hasArea: boolean,
  options?: { suppressAnnotationCheck?: boolean },
): string | undefined {
  const observerKey = input.user_id !== undefined ? 'user_id' : 'user_login';
  const forTaxon = input.taxon_id !== undefined ? ' and taxon_id' : '';
  const wideningOptions = [
    ...optionalFilterGuidance(input),
    ...(input.d1 !== undefined || input.d2 !== undefined ? ['widen or drop d1/d2'] : []),
    ...(hasArea ? ['widen the area'] : []),
    ...(input.taxon_id !== undefined
      ? ['drop taxon_id or confirm it with inaturalist_resolve_name']
      : []),
    ...(input.user_id !== undefined || input.user_login !== undefined
      ? [`drop ${observerKey} or confirm the observer with inaturalist_resolve_name`]
      : []),
    ...(input.ident_user_id !== undefined
      ? ['drop ident_user_id or confirm the identifier with inaturalist_resolve_name']
      : []),
    ...(input.unobserved_by_user_id !== undefined
      ? ['drop unobserved_by_user_id or confirm the user with inaturalist_resolve_name']
      : []),
    ...(input.project_id !== undefined
      ? ['drop project_id or confirm it with inaturalist_resolve_name']
      : []),
    ...(input.term_id?.length && !options?.suppressAnnotationCheck
      ? [
          input.term_value_id?.length
            ? `check the term_id/term_value_id pairing with inaturalist_list_reference topic controlled_terms${forTaxon}`
            : `check term_id with inaturalist_list_reference topic controlled_terms${forTaxon}`,
        ]
      : []),
    // Captive records are graded casual, so needs_id never widens a captive search.
    ...(input.quality_grade.includes('needs_id') || input.captive === true
      ? []
      : ['set quality_grade to include "needs_id"']),
  ];
  return optionsSentence(wideningOptions);
}

/** Joins lower-case remedies into one sentence, "A, B, or C." Undefined when there are none. */
export function optionsSentence(options: readonly string[]): string | undefined {
  const last = options.at(-1);
  if (last === undefined) return;
  const text = options.length > 1 ? `${options.slice(0, -1).join(', ')}, or ${last}` : last;
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/** Require the entire requested page to fit the route's addressable window. */
export function exceedsWindow(page: number, perPage: number, window: number): boolean {
  return page * perPage > window;
}
