/**
 * @fileoverview Searches georeferenced iNaturalist sightings by area, date,
 * taxon, quality grade, annotation, conservation status, observer, project,
 * and licence.
 * @module mcp-server/tools/definitions/inaturalist-search-observations.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  applyLimit,
  LIMIT_CAPS,
  limitSchema,
  radiusClampNotice,
} from '@/mcp-server/tools/limit-policy.js';
import {
  namePreferenceInputShape,
  namePreferenceParams,
} from '@/mcp-server/tools/name-preferences.js';
import {
  exclusionGuidance,
  exclusionShape,
  exclusionTrailer,
  resolveExclusions,
} from '@/mcp-server/tools/observation-exclusions.js';
import {
  type AreaInput,
  annotationFilterNotice,
  annotationMembershipNotice,
  areaInputShape,
  blankAsUnset,
  captiveCohortNotice,
  creationDateRangeInputShape,
  dateRangeInputShape,
  emptyFilterNotice,
  emptyPageNotice,
  exceedsWindow,
  HAS_ALPHANUMERIC,
  monthInputShape,
  type OptionalNarrowingFilters,
  observationFilterInputShape,
  observerProjectInputShape,
  optionalFilterGuidance,
  RESULT_WINDOW,
  resolveAnnotation,
  resolveArea,
  resolveDateRange,
  resolveObserver,
  resolveRankRange,
  taxonStatusInputShape,
  UPSTREAM_INT_MAX,
  updatedSinceInputShape,
  userActivityInputShape,
} from '@/mcp-server/tools/observation-filters.js';
import {
  renderObservation,
  SearchObservationSchema,
} from '@/mcp-server/tools/observation-record.js';
import { taxonStatusNotice } from '@/mcp-server/tools/taxon-status-notice.js';
import {
  getINaturalistService,
  type QueryParams,
} from '@/services/inaturalist/inaturalist-service.js';
import type { ObservationExpansion } from '@/services/inaturalist/types.js';
import { LICENSE_CODES } from '@/services/inaturalist/vocabularies.js';

const ORDER_BY = [
  'created_at',
  'geo_score',
  'id',
  'observed_on',
  'random',
  'species_guess',
  'updated_at',
  'votes',
] as const;

type OrderBy = (typeof ORDER_BY)[number];

/**
 * Upstream breaks no ties when sorting by votes, species_guess, or geo_score,
 * and random reshuffles per request, so multi-page walks repeat and skip rows.
 */
const UNSTABLE_ORDER_BY: ReadonlySet<OrderBy> = new Set([
  'votes',
  'species_guess',
  'geo_score',
  'random',
]);

/**
 * One licence code. Upstream reads `CC0` and `CC-BY` exactly as `cc0` and
 * `cc-by`, and callers write licences that way, so a case variant is lowercased
 * before the enum; anything outside the seven codes — the topic's `null`
 * included — narrows upstream to zero and is refused here instead.
 */
const licenseCode = z.preprocess(
  (value) => (typeof value === 'string' ? value.toLowerCase() : value),
  z.enum(LICENSE_CODES),
);

const SearchPageSchema = z.object({
  total_results: z
    .number()
    .describe(
      'How many records upstream reports as matching. An estimate over a live index — it drifts between calls seconds apart.',
    ),
  observations: z.array(SearchObservationSchema).describe('The matching sightings, projected.'),
  next_cursor: z
    .string()
    .optional()
    .describe(
      'Pass back as cursor to continue past this page. Present only when has_more is true and the page was ordered by id descending. Under stable non-id orderings (observed_on, created_at, updated_at, id asc) within 10,000 results, raise page instead; votes, species_guess, geo_score, and random cannot be paged cleanly across pages.',
    ),
  has_more: z
    .boolean()
    .describe(
      'True when the fetched page filled the applied per_page and more records follow. An exactly full final page is false; under a cursor, total_results counts only the records below the cursor, so a full page whose total equals per_page ends the walk.',
    ),
});

type SearchPage = z.infer<typeof SearchPageSchema>;

export const inaturalistSearchObservations = tool('inaturalist_search_observations', {
  description:
    'Search georeferenced wildlife sightings by area, date, taxon, quality grade, annotation, conservation status, observer, project, and licence. Use ident_taxon_id to require every listed taxon among current, non-hidden identifications. Both values of expected_nearby exclude unscored observations. Omit it to include them. Returns a projected record per sighting with coordinates, licence, first photo, and identification counts. An area is given in exactly one form — place_id, the lat/lng/radius triple in kilometres, or a four-corner bounding box — and defaults to research-grade, wild-only records, which are echoed back on every call. Identifications and comments are deliberately not expandable here; fetch them for specific records with inaturalist_get_observation. page walks the first 10,000 results cleanly under observed_on, created_at, updated_at, and id; paging under votes, species_guess, geo_score, or random can repeat and skip records. For a complete walk (or past 10,000 results), order by id descending (order_by "id", order "desc") and pass each page’s next_cursor as cursor.',
  annotations: { readOnlyHint: true, openWorldHint: true },

  input: z.object({
    ...exclusionShape,
    ...areaInputShape,
    ...namePreferenceInputShape,
    taxon_id: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe(
        'Restrict to this taxon and its descendants. Resolve a name to an id with inaturalist_resolve_name.',
      ),
    ...dateRangeInputShape,
    ...observationFilterInputShape,
    ...observerProjectInputShape,
    ...userActivityInputShape,
    ...taxonStatusInputShape,
    ...monthInputShape,
    ...creationDateRangeInputShape,
    ...updatedSinceInputShape,
    acc_below: z
      .number()
      .positive()
      .max(UPSTREAM_INT_MAX)
      .optional()
      .describe(
        'Measured positional accuracy strictly below this positive threshold in metres, up to 2147483647. Fractional metres are accepted and records without measured accuracy are excluded. iNaturalist filters measured positional_accuracy. Public uncertainty (public_positional_accuracy) can be higher even on open records, kilometre-scale when obscured and omitted when private. Use obscuration: ["none"] to select open records. For a strict public threshold keep only open rows with a coordinate and non-null coordinate.accuracy_m < acc_below.',
      ),
    obscuration: z
      .array(z.enum(['obscured', 'private', 'none']))
      .optional()
      .describe(
        'Observer or taxon geoprivacy values to include; none requires both to be open or unset. Multiple values match alternatives.',
      ),
    identifications: blankAsUnset(
      z.enum(['most_agree', 'some_agree', 'most_disagree']).optional(),
    ).describe('Filter community identification agreement using one agreement category.'),
    licensed: z
      .boolean()
      .optional()
      .describe(
        'Restrict to records whose own license_code is not null — any licence, NonCommercial and NoDerivatives variants included. For specific licences, use license.',
      ),
    photo_licensed: z
      .boolean()
      .optional()
      .describe(
        'Restrict to records with at least one licensed photo, under any licence. For specific licences, use photo_license.',
      ),
    license: z
      .array(licenseCode)
      .optional()
      .describe(
        'Restrict to records whose own license_code is one of these, e.g. ["cc-by","cc0"] for reuse with attribution only. Decode the codes with inaturalist_list_reference topic licenses; all-rights-reserved records have no code to pass.',
      ),
    sounds: z
      .boolean()
      .optional()
      .describe(
        'True selects observations with sounds; false selects those without. Omit for either. Use include: ["sounds"] to expand sound metadata; no media is downloaded.',
      ),
    photo_license: z
      .array(licenseCode)
      .optional()
      .describe(
        'Restrict to records carrying at least one photo under one of these licence codes. Matched independently of the record’s own license_code, so check each photo’s license_code before reusing it.',
      ),
    q: blankAsUnset(z.string().min(1).optional()).describe(
      'Free text matched across observation properties.',
    ),
    search_on: blankAsUnset(z.enum(['names', 'tags', 'description', 'place']).optional()).describe(
      'Narrow what q matches against. Use tags to search the observer’s tags. Requires q.',
    ),
    order_by: blankAsUnset(z.enum(ORDER_BY).default('observed_on')).describe(
      'votes sorts by faves_count, species_guess by the observer’s label. observed_on, created_at, updated_at, and id page cleanly within 10,000 results; votes, species_guess, geo_score, and random can repeat and skip records across pages because upstream does not stabilize ties or reshuffles per request. Set "id" with order "desc" for a complete walk or past 10,000 results: that is the one ordering next_cursor continues, so it is the only one that issues a next_cursor. A cursor forces it.',
    ),
    order: blankAsUnset(z.enum(['asc', 'desc']).default('desc')).describe('Sort direction.'),
    page: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe(
        'Page number within the first 10,000 results. Stable under observed_on, created_at, updated_at, and id; paging under votes, species_guess, geo_score, or random can repeat and skip records. Defaults to 1. Mutually exclusive with cursor.',
      ),
    cursor: blankAsUnset(
      z
        .string()
        .regex(/^[1-9]\d*$/)
        .refine((value) => Number(value) <= UPSTREAM_INT_MAX, {
          message: `Must be at most ${UPSTREAM_INT_MAX}.`,
        })
        .optional(),
    ).describe(
      'next_cursor from a previous id-descending page, to continue past the 10,000-result window — a positive integer observation id. Mutually exclusive with page, and forces order_by "id", order "desc".',
    ),
    per_page: limitSchema(
      LIMIT_CAPS.searchObservations,
      10,
      'Records returned per page. Use a smaller page when expanding photos, sounds or annotations.',
    ),
    include: z
      .array(z.enum(['photos', 'annotations', 'sounds', 'place_ids']))
      .optional()
      .describe(
        'Embedded arrays to expand per record, including public containing place_ids. Pass these IDs as place_id to inaturalist_find_places for names and administrative levels. Check photo_count and sound_count before expanding media — expanding costs context.',
      ),
  }),

  output: SearchPageSchema,

  enrichment: {
    applied_filters: z
      .object({
        ...exclusionShape,
        quality_grade: z
          .array(z.string())
          .describe(
            'Identification tiers actually searched, normalized to unique values in first-appearance order.',
          ),
        captive: z.boolean().describe('Captive-only when true, wild-only when false.'),
        order_by: z.string().describe('Sort field actually sent upstream.'),
        order: z.string().describe('Sort direction actually sent upstream.'),
        ordering_forced_by_cursor: z
          .boolean()
          .describe('True when a cursor overrode the requested ordering.'),
      })
      .describe('The server-applied defaults and overrides that determine what this answer means.'),
    truncated: z.boolean().describe('True when more pages follow.'),
    shown: z.number().describe('How many records this page carries.'),
    cap: z.number().describe('The per_page that was applied.'),
    notice: z
      .string()
      .optional()
      .describe(
        'Guidance for applied limits, ignored filters, taxon status, coordinate accuracy, empty pages and pagination.',
      ),
  },

  enrichmentTrailer: {
    applied_filters: {
      render: (filters) =>
        `**Applied filters:** quality_grade ${filters.quality_grade.join(', ')} · captive: ${filters.captive} · ordered by ${filters.order_by} ${filters.order}${filters.ordering_forced_by_cursor ? ' (forced by cursor)' : ''}${exclusionTrailer(filters)}`,
    },
  },

  errors: [
    {
      reason: 'unknown_term_id',
      code: JsonRpcErrorCode.ValidationError,
      when: 'without_term_id is absent from the published annotation attributes.',
      recovery:
        'Choose an attribute ID from inaturalist_list_reference topic controlled_terms or omit without_term_id.',
      thrownBy: 'service',
    },
    {
      reason: 'unknown_place_id',
      code: JsonRpcErrorCode.ValidationError,
      when: 'iNaturalist does not recognize place_id or names_place_id.',
      recovery: 'Find the area with inaturalist_find_places and pass the place id it returns.',
      thrownBy: 'service',
    },
    {
      reason: 'invalid_geography',
      code: JsonRpcErrorCode.ValidationError,
      when: 'An area was given partially, in two forms at once, with a radius of 0 or less, or with nelat south of swlat.',
      recovery:
        'Pass lat, lng and a radius above 0 together, or all four of nelat, nelng, swlat and swlng with nelat at or north of swlat, or a single place_id from inaturalist_find_places.',
    },
    {
      reason: 'inverted_date_range',
      code: JsonRpcErrorCode.ValidationError,
      when: 'd1 is after d2, or created_d1 is after created_d2.',
      recovery:
        'Pass d1 on or before d2 and created_d1 on or before created_d2; observation and upload bounds are independent, inclusive calendar dates.',
    },
    {
      reason: 'inverted_rank_range',
      code: JsonRpcErrorCode.ValidationError,
      when: 'hrank is a finer rank than lrank.',
      recovery:
        'Set hrank to the coarser rank and lrank to the finer one; equal bounds select a rank level, including ranks sharing that level. List ranks with inaturalist_list_reference topic ranks.',
    },
    {
      reason: 'result_window_exceeded',
      code: JsonRpcErrorCode.ValidationError,
      when: 'page multiplied by per_page would reach past the upstream 10,000-result window.',
      recovery:
        'Omit page to restart the search. Past 10,000 results only the cursor continues, and only on an id-descending walk: re-run with order_by "id" and order "desc", then pass each page\'s next_cursor as cursor. Otherwise narrow the filters to bring the records into the first 10,000.',
    },
    {
      reason: 'conflicting_pagination',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Both page and cursor were supplied.',
      recovery:
        'Pass page alone to walk the first 10,000 results, or cursor alone to continue past that window.',
    },
    {
      reason: 'unpaired_annotation_value',
      code: JsonRpcErrorCode.ValidationError,
      when: 'term_value_id was supplied without term_id.',
      recovery:
        'Pass term_id alongside term_value_id; list the valid attribute and value pairs with inaturalist_list_reference topic controlled_terms.',
    },
    {
      reason: 'search_on_without_query',
      code: JsonRpcErrorCode.ValidationError,
      when: 'search_on was supplied without q.',
      recovery:
        'Pass q alongside search_on, or drop search_on to search every observation property.',
    },
    {
      reason: 'conflicting_observer',
      code: JsonRpcErrorCode.ValidationError,
      when: 'user_id and user_login were both supplied.',
      recovery:
        'Pass one observer, as user_id or user_login — each names the observer on its own, and a mismatched pair matches nothing.',
    },
    {
      reason: 'unknown_taxon_id',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The taxon_id or an ID in without_taxon_id does not exist.',
      recovery:
        'Resolve the organism name with inaturalist_resolve_name and pass the taxon id it returns.',
      thrownBy: 'service',
    },
    {
      reason: 'unknown_user',
      code: JsonRpcErrorCode.ValidationError,
      when: 'iNaturalist answered 422 because user_id, user_login, ident_user_id, or unobserved_by_user_id names no user.',
      recovery:
        'Resolve the user with inaturalist_resolve_name type user and pass the id or login it returns.',
      thrownBy: 'service',
    },
    {
      reason: 'unknown_project_id',
      code: JsonRpcErrorCode.ValidationError,
      when: 'iNaturalist answered 422 because the project_id does not exist.',
      recovery:
        'Resolve the project name with inaturalist_resolve_name type project and pass the id it returns.',
      thrownBy: 'service',
    },
    {
      reason: 'rate_budget_exhausted',
      code: JsonRpcErrorCode.RateLimited,
      when: 'This server has spent its daily iNaturalist request budget for the current UTC day.',
      recovery:
        'The upstream daily request allowance is spent; retry after the next UTC midnight, or raise INATURALIST_DAILY_REQUEST_BUDGET only if this deployment does not share an egress IP.',
      retryable: false,
      thrownBy: 'service',
    },
  ],

  async handler(input, ctx) {
    input = { ...input, quality_grade: [...new Set(input.quality_grade)] };
    const area = resolveArea(input);
    if (!area.ok) {
      throw ctx.fail('invalid_geography', area.message);
    }

    const dates = resolveDateRange(input);
    if (!dates.ok) {
      throw ctx.fail('inverted_date_range', dates.message);
    }

    const ranks = resolveRankRange(input);
    if (!ranks.ok) {
      throw ctx.fail('inverted_rank_range', ranks.message);
    }

    const annotation = resolveAnnotation(input);
    if (!annotation.ok) {
      throw ctx.fail('unpaired_annotation_value', annotation.message);
    }

    const observer = resolveObserver(input);
    if (!observer.ok) {
      throw ctx.fail('conflicting_observer', observer.message);
    }

    if (input.search_on !== undefined && input.q === undefined) {
      throw ctx.fail(
        'search_on_without_query',
        'search_on narrows what q matches, so it does nothing without q.',
      );
    }

    if (input.cursor !== undefined && input.page !== undefined) {
      throw ctx.fail(
        'conflicting_pagination',
        'page and cursor are different mechanisms and cannot be combined.',
      );
    }

    const page = input.page ?? 1;
    const usingCursor = input.cursor !== undefined;
    const pageSize = Math.min(input.per_page, LIMIT_CAPS.searchObservations);
    if (!usingCursor && exceedsWindow(page, pageSize, RESULT_WINDOW)) {
      throw ctx.fail(
        'result_window_exceeded',
        `page ${page} × per_page ${pageSize} reaches past the ${RESULT_WINDOW}-result window upstream will serve.`,
      );
    }

    const limit = applyLimit(
      input.per_page,
      LIMIT_CAPS.searchObservations,
      ctx,
      'inaturalist_search_observations',
      'per_page',
    );
    const perPage = limit.applied;

    const orderBy = usingCursor ? 'id' : input.order_by;
    const order = usingCursor ? 'desc' : input.order;
    const service = getINaturalistService();
    const exclusions = await resolveExclusions(input, service, ctx);
    const params: QueryParams = {
      ...namePreferenceParams(input),
      ...exclusions.params,
      ...area.value,
      ...annotation.value,
      ...dates.value,
      ...ranks.value,
      ...observer.value,
      taxon_id: input.taxon_id,
      quality_grade: input.quality_grade,
      captive: input.captive,
      iconic_taxa: input.iconic_taxa,
      ident_user_id: input.ident_user_id,
      unobserved_by_user_id: input.unobserved_by_user_id,
      csi: input.csi,
      month: input.month,
      acc_below: input.acc_below,
      obscuration: input.obscuration,
      updated_since: input.updated_since,
      identifications: input.identifications,
      threatened: input.threatened,
      native: input.native,
      introduced: input.introduced,
      endemic: input.endemic,
      ident_taxon_id_exclusive: input.ident_taxon_id,
      expected_nearby: input.expected_nearby,
      licensed: input.licensed,
      photo_licensed: input.photo_licensed,
      sounds: input.sounds,
      license: input.license,
      photo_license: input.photo_license,
      q: input.q,
      search_on: input.search_on,
      order_by: orderBy,
      order,
      per_page: perPage,
      ...(usingCursor ? { id_below: input.cursor } : { page }),
    };

    ctx.log.info('Searching observations', {
      perPage,
      usingCursor,
      hasArea: Object.keys(area.value).length > 0,
    });

    const include = new Set<ObservationExpansion>(input.include ?? []);
    const { total, observations, controlledTerms } = await service.searchObservations(
      params,
      include,
      ctx,
      exclusions.terms,
    );
    const ignoredFilters = emptyFilterNotice(input);
    const radiusNotice = radiusClampNotice(
      area.radiusClamp,
      ctx,
      'inaturalist_search_observations',
    );
    const taxonNotice = await taxonStatusNotice(input.taxon_id, ctx);
    const terms = controlledTerms ?? (await exclusions.membershipTerms());
    const membershipNotice = annotationMembershipNotice(input, terms);
    const notices = [
      limit.notice,
      radiusNotice,
      ignoredFilters,
      annotationFilterNotice(input),
      membershipNotice,
      exclusions.notice,
      captiveCohortNotice(input),
      taxonNotice,
    ].filter((notice): notice is string => notice !== undefined);

    /** A cursor starts page 1 of a new id_below query. An exactly full final page ends either walk. */
    const hasMore = observations.length >= perPage && page * perPage < total;
    ctx.enrich({
      applied_filters: {
        ...exclusions.params,
        quality_grade: input.quality_grade,
        captive: input.captive,
        order_by: orderBy,
        order,
        ordering_forced_by_cursor: usingCursor,
      },
      truncated: hasMore,
      shown: observations.length,
      cap: perPage,
    });

    if (observations.length === 0) {
      // On the page path a non-zero total means this page, not the filters, came
      // back empty. A cursor walk has no page offset, and its upstream total
      // counts only what lies below the cursor, so an empty cursor page is the
      // end of the walk. A walk normally ends a page earlier; this is a cursor
      // with nothing below it, or one whose records were deleted or stopped
      // matching after it was issued.
      let emptyNotice: string;
      if (usingCursor) {
        emptyNotice = `No records below cursor ${input.cursor} match these filters, so the id-descending walk is complete.`;
      } else if (total > 0) {
        emptyNotice = emptyPageNotice({ page, perPage, total, noun: 'records' });
      } else {
        emptyNotice = zeroHitNotice(input, {
          suppressAnnotationCheck: membershipNotice !== undefined,
        });
        const guidance = exclusionGuidance(input);
        if (guidance) emptyNotice += ` ${guidance}`;
      }
      ctx.enrich.notice([...notices, emptyNotice].join(' '));
      return { total_results: total, observations, has_more: false };
    }

    const accuracyNotice = accuracyMismatchNotice(input.acc_below, input.obscuration, observations);
    if (accuracyNotice) notices.push(accuracyNotice);

    // `id_below` continues only an id-descending walk: under any other ordering
    // it repeats or skips records, and under `id asc` it walks back over page 1.
    const idDescending = orderBy === 'id' && order === 'desc';
    const last = observations.at(-1);
    const nextCursor = hasMore && idDescending && last ? String(last.id) : undefined;
    const unstableMultiPage = !usingCursor && UNSTABLE_ORDER_BY.has(orderBy) && total > perPage;
    if (hasMore) {
      let guidance = `More records match. Raise page to ${page + 1} to continue.`;
      if (nextCursor) {
        guidance = `More records match. Pass cursor "${nextCursor}" to continue; beyond 10,000 results the cursor is the only mechanism that works.`;
      } else if (exceedsWindow(page + 1, perPage, RESULT_WINDOW)) {
        guidance = unstableMultiPage
          ? `The next page would cross the 10,000-result window, no cursor continues order_by "${orderBy}", order "${order}", and paging under order_by "${orderBy}" can repeat and skip records. For a complete walk, re-run with order_by "id" and order "desc" and follow next_cursor, or narrow the filters.`
          : `The next page would cross the 10,000-result window, and no cursor continues order_by "${orderBy}", order "${order}". To continue past it, re-run with order_by "id" and order "desc" and follow next_cursor, or narrow the filters.`;
      } else if (unstableMultiPage) {
        guidance = `More records match, but paging under order_by "${orderBy}" can repeat and skip records. For a complete walk, re-run with order_by "id" and order "desc" and follow next_cursor.`;
      }
      notices.push(guidance);
    } else if (unstableMultiPage) {
      notices.push(
        `Paging under order_by "${orderBy}" can repeat and skip records across pages. For a complete walk, re-run with order_by "id" and order "desc" and follow next_cursor.`,
      );
    }

    const result: SearchPage = {
      total_results: total,
      observations,
      ...(nextCursor ? { next_cursor: nextCursor } : {}),
      has_more: hasMore,
    };
    if (notices.length > 0) ctx.enrich.notice(notices.join(' '));
    return result;
  },

  format: formatSearchPage,
});

function accuracyMismatchNotice(
  accBelow: number | undefined,
  obscuration: readonly string[] | undefined,
  observations: readonly {
    obscured: boolean;
    coordinate: { accuracy_m: number | null } | null;
  }[],
): string | undefined {
  if (accBelow === undefined || observations.length === 0) return;
  const hasMismatch = observations.some(
    (obs) =>
      obs.obscured ||
      obs.coordinate === null ||
      obs.coordinate.accuracy_m === null ||
      obs.coordinate.accuracy_m >= accBelow,
  );
  if (!hasMismatch) return;
  const openOnly = obscuration?.length && obscuration.every((value) => value === 'none');
  const suggestion = openOnly ? '' : ' Use obscuration: ["none"] to select open records.';
  return `acc_below (${accBelow} m) filtered upstream measured positional_accuracy. Some public coordinates are obscured or missing, or their uncertainty is unknown or at least ${accBelow} m.${suggestion} For a strict public threshold keep only open rows with a coordinate and non-null coordinate.accuracy_m < ${accBelow} m.`;
}

function formatSearchPage(result: SearchPage) {
  const lines: string[] = [
    `**total_results:** ${result.total_results} (upstream estimate) · **returned:** ${result.observations.length} · **has_more:** ${result.has_more} · **next_cursor:** ${result.next_cursor ?? 'none'}`,
  ];
  for (const observation of result.observations) {
    lines.push('');
    lines.push(...renderObservation(observation));
  }
  return [{ type: 'text' as const, text: lines.join('\n') }];
}

/**
 * Names the filters most likely to be responsible for an empty page, so the
 * agent relaxes one thing rather than guessing. Every supplied narrowing filter
 * is named once, in a fixed order — the drop list, the taxon, the people and
 * project, the annotation, sounds, the dates, the area — and the default-cohort
 * hints come last, since they describe what was searched rather than what the
 * caller chose. Never names a filter the call did not supply.
 */
function zeroHitNotice(
  input: OptionalNarrowingFilters &
    AreaInput & {
      quality_grade: readonly string[];
      captive: boolean;
      sounds?: boolean | undefined;
      taxon_id?: number | undefined;
      d1?: string | undefined;
      d2?: string | undefined;
      term_id?: readonly number[] | undefined;
      user_id?: number | undefined;
      user_login?: string | undefined;
      ident_user_id?: number | string | undefined;
      unobserved_by_user_id?: number | string | undefined;
      project_id?: number | undefined;
    },
  options?: { suppressAnnotationCheck?: boolean },
): string {
  if (input.q !== undefined && !HAS_ALPHANUMERIC.test(input.q)) {
    return input.search_on !== undefined
      ? 'q contains no letters or numbers to match. Pass query text containing letters or digits in q, or omit both q and search_on.'
      : 'q contains no letters or numbers to match. Pass query text containing letters or digits in q, or omit q.';
  }

  const fragments: string[] = [];
  const optionalGuidance = optionalFilterGuidance(input);
  if (optionalGuidance.length > 0)
    fragments.push(`Relax supplied filters one at a time: ${optionalGuidance.join(', ')}.`);

  if (input.taxon_id !== undefined) {
    fragments.push(
      'No sightings of that taxon match the other filters. Confirm taxon_id with inaturalist_resolve_name, or drop it.',
    );
  }
  const observerKey = input.user_id !== undefined ? 'user_id' : 'user_login';
  if (input.user_id !== undefined || input.user_login !== undefined) {
    fragments.push(
      `No sightings by that observer match the other filters. Confirm ${observerKey} with inaturalist_resolve_name type user, or drop it.`,
    );
  }
  if (input.ident_user_id !== undefined) {
    fragments.push(
      'No sightings identified by that user match the other filters. Confirm ident_user_id with inaturalist_resolve_name type user, or drop it.',
    );
  }
  if (input.unobserved_by_user_id !== undefined) {
    fragments.push(
      'No sightings of taxa that user has not observed match the other filters. Confirm unobserved_by_user_id with inaturalist_resolve_name type user, or drop it.',
    );
  }
  if (input.project_id !== undefined) {
    fragments.push(
      'No sightings in that project match the other filters. Confirm project_id with inaturalist_resolve_name type project, or drop it.',
    );
  }
  if (input.term_id?.length && !options?.suppressAnnotationCheck) {
    fragments.push(
      input.taxon_id === undefined
        ? 'No sightings carry that annotation. Check the valid attribute and value pairs with inaturalist_list_reference topic controlled_terms.'
        : 'No sightings carry that annotation. Check which annotations exist for this taxon with inaturalist_list_reference topic controlled_terms and taxon_id.',
    );
  }
  if (input.sounds !== undefined) {
    fragments.push(
      `sounds: ${input.sounds} selected records ${input.sounds ? 'with' : 'without'} sound attachments. Omit sounds to search either cohort.`,
    );
  }
  if (input.d1 !== undefined || input.d2 !== undefined) {
    fragments.push(
      `No sightings fall in ${input.d1 ?? 'any start'}…${input.d2 ?? 'any end'}. Widen the range, or call inaturalist_get_histogram with only the filters it supports. Dropping unsupported filters can change which sightings the histogram counts.`,
    );
  }
  if (input.place_id !== undefined) {
    fragments.push(
      'No sightings in that place match the other filters. Confirm place_id with inaturalist_find_places, or drop it.',
    );
  } else if (input.radius !== undefined) {
    fragments.push(
      `No sightings within ${input.radius} km of that point. Raise radius, or search a named area with a place_id from inaturalist_find_places.`,
    );
  } else if (input.nelat !== undefined) {
    fragments.push(
      'No sightings inside that bounding box. Widen the box, or search a named area with a place_id from inaturalist_find_places.',
    );
  }

  // Under captive: true the cohort notice carries the quality remedy: captive
  // records are graded casual, so needs_id would not widen the search.
  if (!input.captive && input.quality_grade.length === 1 && input.quality_grade[0] === 'research') {
    fragments.push(
      'Only research-grade records were searched. Add "needs_id" to quality_grade to include sightings whose identification is not yet community-confirmed.',
    );
  }
  if (!input.captive) {
    fragments.push(
      'Only wild records were searched. To search captive/cultivated-only records, use captive: true with "casual" in quality_grade in a separate call.',
    );
  }

  return fragments.length > 0
    ? fragments.join(' ')
    : 'No sightings matched. Relax one filter at a time.';
}
