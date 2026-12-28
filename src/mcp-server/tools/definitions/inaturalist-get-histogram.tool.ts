/**
 * @fileoverview Builds a phenology histogram for a taxon in an area — which
 * months, weeks, or years it is recorded in.
 * @module mcp-server/tools/definitions/inaturalist-get-histogram.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { radiusClampNotice } from '@/mcp-server/tools/limit-policy.js';
import {
  exclusionGuidance,
  exclusionShape,
  exclusionTrailer,
  resolveExclusions,
} from '@/mcp-server/tools/observation-exclusions.js';
import {
  annotationFilterNotice,
  annotationMembershipNotice,
  areaInputShape,
  blankAsUnset,
  captiveCohortNotice,
  creationDateRangeInputShape,
  dateRangeInputShape,
  emptyFilterNotice,
  observationFilterInputShape,
  observerProjectInputShape,
  optionsSentence,
  resolveAnnotation,
  resolveArea,
  resolveDateRange,
  resolveObserver,
} from '@/mcp-server/tools/observation-filters.js';
import { inlineText } from '@/mcp-server/tools/observation-record.js';
import { taxonStatusNotice } from '@/mcp-server/tools/taxon-status-notice.js';
import {
  getINaturalistService,
  type QueryParams,
} from '@/services/inaturalist/inaturalist-service.js';

const INTERVALS = [
  'year',
  'month',
  'week',
  'day',
  'hour',
  'month_of_year',
  'week_of_year',
] as const;

const { quality_grade, captive, term_id, term_value_id, iconic_taxa } = observationFilterInputShape;

/** Bounds returned rows, not serialized bytes; wide explicit ranges can still exceed it. */
const HISTOGRAM_BUCKET_CAP = 25_000;

const AnnotationSeriesSchema = z
  .object({
    attribute: z
      .string()
      .nullable()
      .describe('Annotation attribute label, e.g. "Life Stage"; null when omitted upstream.'),
    term_id: z
      .number()
      .nullable()
      .describe('Attribute id usable as term_id; null when omitted upstream.'),
    value: z
      .string()
      .nullable()
      .describe('Annotation value label, e.g. "Larva"; null when omitted upstream.'),
    term_value_id: z
      .number()
      .nullable()
      .describe('Value id usable as term_value_id alongside term_id; null when omitted upstream.'),
    total: z
      .number()
      .describe(
        'Observations carrying this pair, including voted-down annotations. Undated casual records can raise the total above the 12-month bucket sum.',
      ),
    buckets: z
      .array(
        z
          .object({
            key: z.string().describe('Calendar month number, "1"…"12", in ascending order.'),
            count: z
              .number()
              .describe('Observations carrying this annotation pair observed in that month.'),
          })
          .describe('One monthly bucket for this annotation pair.'),
      )
      .describe('Twelve monthly buckets ("1"…"12") in ascending month order.'),
  })
  .describe('Monthly phenology curve for one annotation attribute/value pair in the cohort.');

export const inaturalistGetHistogram = tool('inaturalist_get_histogram', {
  description:
    'Build a phenology histogram for a taxon in an area — which months, weeks, or years it is recorded in. The default month_of_year interval answers "when does this bloom or appear here" in twelve buckets; set by_annotation: true with month_of_year and date_field "observed" to also chart monthly curves for every annotation value recorded in the cohort in one call. Absolute intervals (year, month, week, day, hour) bucket real dates and disclose their window start. An area is given in exactly one form: place_id, the lat/lng/radius triple in kilometres, or a four-corner bounding box. Omit taxon_id to chart every taxon in the area. Narrow to one life stage or reproductive state with an annotation pair (term_id and term_value_id, e.g. Life Stage = Larva, or Flowers and Fruits = Flowers), or to broad groups with iconic_taxa. Defaults to research-grade, wild-only records and echoes those defaults back.',
  annotations: { readOnlyHint: true, openWorldHint: true },

  input: z.object({
    ...exclusionShape,
    taxon_id: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe(
        'Restrict to this taxon and its descendants. Omit to chart every taxon in the area. Resolve a name to an id with inaturalist_resolve_name.',
      ),
    ...areaInputShape,
    ...observerProjectInputShape,
    interval: blankAsUnset(z.enum(INTERVALS).default('month_of_year')).describe(
      `Bucketing. month_of_year and week_of_year fold every year together into a seasonal curve. Absolute intervals default the selected date family's missing lower bound from its upper bound, otherwise today UTC: year/month subtract 100 calendar years, week 10 years, day one year, hour seven days. The start is disclosed; no upper bound is added. At most ${HISTOGRAM_BUCKET_CAP} buckets are returned per call from bucket_offset, oldest first, with next_bucket_offset when more remain.`,
    ),
    date_field: blankAsUnset(z.enum(['observed', 'created']).default('observed')).describe(
      'Which date to bucket by: when the organism was observed, or when the record was uploaded.',
    ),
    ...dateRangeInputShape,
    ...creationDateRangeInputShape,
    d1: dateRangeInputShape.d1.describe(
      'Earliest observation date, YYYY-MM-DD. Inclusive. Must be on or before d2. For absolute observed-date intervals, a missing d1 is derived from d2 or today UTC and disclosed as window_start; pass that window_start explicitly as d1 alongside next_bucket_offset when continuing a truncated call.',
    ),
    created_d1: creationDateRangeInputShape.created_d1.describe(
      'Earliest upload date, YYYY-MM-DD. Inclusive. Must be on or before created_d2. For absolute upload-date intervals (date_field "created"), a missing created_d1 is derived from created_d2 or today UTC and disclosed as window_start; pass that window_start explicitly as created_d1 alongside next_bucket_offset when continuing a truncated call.',
    ),
    quality_grade,
    captive,
    term_id,
    term_value_id,
    iconic_taxa,
    by_annotation: z
      .boolean()
      .optional()
      .describe(
        'When true, also return monthly phenology curves (annotation_series) for every annotation attribute/value pair recorded in the cohort alongside the main histogram. Requires interval "month_of_year" and date_field "observed". Series can include voted-down annotations that a single-value filtered histogram excludes.',
      ),
    bucket_offset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe(
        `Zero-based index into the histogram window's ordered bucket sequence (up to ${HISTOGRAM_BUCKET_CAP} buckets returned per call). Pass the previous reply's next_bucket_offset with the same filters — and explicit d1 or created_d1 matching window_start when the start was generated — to continue without gaps or overlap. Past the end returns an empty buckets array with the window total.`,
      ),
  }),

  output: z.object({
    interval: z.enum(INTERVALS).describe('The bucketing that was applied.'),
    buckets: z
      .array(
        z
          .object({
            key: z
              .string()
              .describe(
                'Bucket label, in upstream order — "1"…"12" for month_of_year, a date for the absolute intervals.',
              ),
            count: z.number().describe('Matching observations in this bucket.'),
          })
          .describe('One histogram bucket.'),
      )
      .describe(
        `Ordered slice of up to ${HISTOGRAM_BUCKET_CAP} buckets starting at bucket_offset, in upstream key order, including the zero ones. Empty when bucket_offset is at or past the returned bucket count, or when upstream returned no buckets. Follow next_bucket_offset when more remain.`,
      ),
    total: z
      .number()
      .describe(
        'Observations in the upstream histogram window: sum of every returned bucket count across the full window, including buckets outside this slice; not an all-time taxon count.',
      ),
    next_bucket_offset: z
      .number()
      .nullable()
      .describe(
        'Pass as bucket_offset with the same filters (and explicit d1 or created_d1 matching window_start when the start was generated) to fetch the next slice of buckets. Null when no buckets remain after this slice.',
      ),
    annotation_series: z
      .array(AnnotationSeriesSchema)
      .optional()
      .describe(
        'Monthly phenology curves for every annotation value recorded in the cohort, sorted descending by total. Present only when by_annotation is true (empty array when no annotated observations match). Unaffected by bucket_offset. Totals can exceed a single-value filtered histogram because they include voted-down annotations.',
      ),
  }),

  enrichment: {
    applied_filters: z
      .object({
        ...exclusionShape,
        quality_grade: z.array(z.string()).describe('Identification tiers actually searched.'),
        captive: z.boolean().describe('Captive-only when true, wild-only when false.'),
        date_field: z.string().describe('Which date the buckets were built from.'),
        window_start: z
          .string()
          .optional()
          .describe(
            'Inclusive lower bound on the bucketed date for absolute intervals; absent for seasonal intervals.',
          ),
      })
      .describe('Effective cohort defaults, bucketed date family, and absolute window start.'),
    truncated: z
      .boolean()
      .describe(
        `True when upstream buckets remain after this ${HISTOGRAM_BUCKET_CAP}-bucket slice; next_bucket_offset continues the series.`,
      ),
    shown: z.number().describe('How many buckets this response carries.'),
    cap: z.number().describe('The bucket cap that was applied.'),
    notice: z
      .string()
      .optional()
      .describe(
        'Generated window start, taxon status, filter guidance, next_bucket_offset continuation when buckets remain, or past-end bucket_offset guidance.',
      ),
  },

  enrichmentTrailer: {
    applied_filters: {
      render: (filters) =>
        `**Applied filters:** quality_grade ${filters.quality_grade.join(', ')} · captive: ${filters.captive} · bucketed by ${filters.date_field} date${filters.window_start !== undefined ? ` · window_start ${filters.window_start}` : ''}${exclusionTrailer(filters)}`,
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
      reason: 'conflicting_observer',
      code: JsonRpcErrorCode.ValidationError,
      when: 'user_id and user_login were both supplied.',
      recovery:
        'Pass one observer, as user_id or user_login — each names the observer on its own, and a mismatched pair matches nothing.',
    },
    {
      reason: 'unknown_user',
      code: JsonRpcErrorCode.ValidationError,
      when: 'iNaturalist answered 422 because the user_id or user_login names no observer.',
      recovery:
        'Resolve the observer with inaturalist_resolve_name type user and pass the id or login it returns.',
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
      reason: 'unknown_place_id',
      code: JsonRpcErrorCode.ValidationError,
      when: 'iNaturalist answered 422 because place_id does not exist.',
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
        'Pass d1 on or before d2 and created_d1 on or before created_d2 — both ranges are inclusive, so equal dates select a single calendar day.',
    },
    {
      reason: 'unpaired_annotation_value',
      code: JsonRpcErrorCode.ValidationError,
      when: 'term_value_id was supplied without term_id.',
      recovery:
        'Pass term_id alongside term_value_id; list the valid attribute and value pairs with inaturalist_list_reference topic controlled_terms.',
    },
    {
      reason: 'by_annotation_not_applicable',
      code: JsonRpcErrorCode.ValidationError,
      when: 'by_annotation is true while interval is not "month_of_year" or date_field is not "observed".',
      recovery:
        'Set interval to "month_of_year" and date_field to "observed" when requesting by_annotation, or omit by_annotation for other intervals and upload-date histograms.',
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

    const observer = resolveObserver(input);
    if (!observer.ok) {
      throw ctx.fail('conflicting_observer', observer.message);
    }

    const annotation = resolveAnnotation(input);
    if (!annotation.ok) {
      throw ctx.fail('unpaired_annotation_value', annotation.message);
    }

    if (
      input.by_annotation === true &&
      (input.interval !== 'month_of_year' || input.date_field !== 'observed')
    ) {
      throw ctx.fail(
        'by_annotation_not_applicable',
        `by_annotation requires interval "month_of_year" and date_field "observed" (got interval "${input.interval}" and date_field "${input.date_field}").`,
      );
    }

    const service = getINaturalistService();
    const exclusions = await resolveExclusions(input, service, ctx);
    const cohortParams: QueryParams = {
      ...exclusions.params,
      ...area.value,
      ...annotation.value,
      ...dates.value,
      ...observer.value,
      taxon_id: input.taxon_id,
      quality_grade: input.quality_grade,
      captive: input.captive,
      iconic_taxa: input.iconic_taxa,
    };
    const params: QueryParams & { interval: string } = {
      ...cohortParams,
      interval: input.interval,
      date_field: input.date_field,
    };

    const absolute = input.interval !== 'month_of_year' && input.interval !== 'week_of_year';
    const lowerField = input.date_field === 'created' ? 'created_d1' : 'd1';
    const upperField = input.date_field === 'created' ? 'created_d2' : 'd2';
    const windowStart = absolute
      ? (input[lowerField] ??
        subtractCalendarDate(
          input[upperField] ?? new Date().toISOString().slice(0, 10),
          input.interval === 'year' || input.interval === 'month'
            ? 100
            : input.interval === 'week'
              ? 10
              : input.interval === 'day'
                ? 1
                : 0,
          input.interval === 'hour' ? 7 : 0,
        ))
      : undefined;
    const generatedStart = windowStart !== undefined && input[lowerField] === undefined;

    const offset = input.bucket_offset;
    ctx.log.info('Building a phenology histogram', {
      interval: input.interval,
      hasTaxon: input.taxon_id !== undefined,
      bucketOffset: offset,
    });

    const [allBuckets, annotationSeries] = await Promise.all([
      service.getHistogram(
        windowStart !== undefined ? { ...params, [lowerField]: windowStart } : params,
        ctx,
      ),
      input.by_annotation === true ? service.getAnnotationSeries(cohortParams, ctx) : undefined,
    ]);
    const total = allBuckets.reduce((sum, bucket) => sum + bucket.count, 0);
    const sliceEnd = offset + HISTOGRAM_BUCKET_CAP;
    const buckets = allBuckets.slice(offset, sliceEnd);
    const firstOmitted = allBuckets[sliceEnd];

    // Declared required, so written on every path — the truncated() call below
    // overwrites these only where further buckets remain after this slice.
    ctx.enrich({
      applied_filters: {
        ...exclusions.params,
        quality_grade: input.quality_grade,
        captive: input.captive,
        date_field: input.date_field,
        ...(windowStart !== undefined ? { window_start: windowStart } : {}),
      },
      truncated: false,
      shown: buckets.length,
      cap: HISTOGRAM_BUCKET_CAP,
    });

    // `total` covers every bucket upstream returned, not just the shown slice,
    // so a genuinely empty answer is recognised even when the cap bites — and
    // its notice replaces the truncation guidance, since continuing an all-zero
    // window would not help. A past-end `bucket_offset` when `total > 0` names
    // the returned bucket count rather than suggesting filter loosening.
    const radiusNotice = radiusClampNotice(area.radiusClamp, ctx, 'inaturalist_get_histogram');
    const taxonNotice = await taxonStatusNotice(input.taxon_id, ctx);
    const terms = await exclusions.membershipTerms();
    const membershipNotice = annotationMembershipNotice(input, terms);
    const notice = [
      generatedStart && total === 0
        ? `Try ${windowStart === '0000-01-01' ? '' : `an earlier ${lowerField} or `}a seasonal interval (month_of_year or week_of_year).`
        : undefined,
      radiusNotice,
      emptyFilterNotice(input),
      annotationFilterNotice(input),
      membershipNotice,
      exclusions.notice,
      generatedStart
        ? `Using generated ${lowerField}=${windowStart} as the histogram window start. total sums this window's upstream buckets, including any not shown.`
        : undefined,
      captiveCohortNotice(input),
      taxonNotice,
      total === 0 ? exclusionGuidance(input) : undefined,
      total === 0
        ? zeroHitNotice(input, Object.keys(area.value).length > 0, generatedStart, {
            suppressAnnotationCheck: membershipNotice !== undefined,
          })
        : offset >= allBuckets.length
          ? pastEndBucketNotice(offset, allBuckets.length, total)
          : undefined,
    ]
      .filter(Boolean)
      .join(' ');
    if (firstOmitted !== undefined) {
      ctx.enrich.truncated({
        shown: buckets.length,
        cap: HISTOGRAM_BUCKET_CAP,
        guidance: [
          notice,
          total !== 0
            ? sliceContinuationNotice({
                allBucketsCount: allBuckets.length,
                shownCount: buckets.length,
                offset,
                nextBucketOffset: sliceEnd,
                firstOmittedKey: firstOmitted.key,
                lowerField,
                windowStart,
              })
            : undefined,
        ]
          .filter(Boolean)
          .join(' '),
      });
    } else if (notice) {
      ctx.enrich.notice(notice);
    }

    return {
      interval: input.interval,
      buckets,
      total,
      next_bucket_offset: firstOmitted !== undefined ? sliceEnd : null,
      ...(annotationSeries !== undefined ? { annotation_series: annotationSeries } : {}),
    };
  },

  format: (result) => {
    const lines: string[] = [
      `**interval:** ${result.interval} · **total:** ${result.total} observations in the upstream window · ${result.buckets.length} buckets shown · **next_bucket_offset:** ${result.next_bucket_offset ?? 'null'}`,
      '',
      '| key | count |',
      '|:--|--:|',
      ...result.buckets.map((bucket) => `| ${bucket.key} | ${bucket.count} |`),
    ];
    if (result.annotation_series !== undefined) {
      lines.push('', '### Annotation series');
      if (result.annotation_series.length === 0) {
        lines.push('No annotated observations were recorded for this cohort.');
      } else {
        for (const series of result.annotation_series) {
          const attribute = inlineText(series.attribute ?? 'undecoded attribute');
          const value = inlineText(series.value ?? 'undecoded value');
          const termId = series.term_id ?? 'not published';
          const valueId = series.term_value_id ?? 'not published';
          const months = series.buckets
            .map((bucket) => `${inlineText(bucket.key)}: ${bucket.count}`)
            .join(', ');
          lines.push(
            `- ${attribute} = ${value} — total ${series.total} · term_id ${termId} · term_value_id ${valueId} · months: ${months}`,
          );
        }
      }
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});

/** Subtract UTC calendar units, clamping leap days and the supported four-digit date floor. */
function subtractCalendarDate(value: string, years: number, days: number): string {
  const date = new Date(`${value}T00:00:00Z`);
  const year = date.getUTCFullYear() - years;
  if (year < 0) return '0000-01-01';
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  date.setUTCFullYear(year, month + 1, 0);
  date.setUTCDate(Math.min(day, date.getUTCDate()));
  date.setUTCDate(date.getUTCDate() - days);
  return date.getUTCFullYear() < 0 ? '0000-01-01' : date.toISOString().slice(0, 10);
}

/** Guidance for continuing a truncated bucket sequence in-process without shifting the query window. */
function sliceContinuationNotice(args: {
  allBucketsCount: number;
  shownCount: number;
  offset: number;
  nextBucketOffset: number;
  firstOmittedKey: string;
  lowerField: 'd1' | 'created_d1';
  windowStart: string | undefined;
}): string {
  const {
    allBucketsCount,
    shownCount,
    offset,
    nextBucketOffset,
    firstOmittedKey,
    lowerField,
    windowStart,
  } = args;
  const shownSlice =
    offset === 0
      ? `only the first ${shownCount} are shown (buckets 1–${shownCount} of ${allBucketsCount})`
      : `showing ${shownCount} buckets starting at bucket_offset ${offset} (buckets ${offset + 1}–${offset + shownCount} of ${allBucketsCount})`;
  const pinWindow = windowStart !== undefined ? ` and ${lowerField}: "${windowStart}"` : '';
  return `Upstream returned ${allBucketsCount} buckets; ${shownSlice}. To continue from the first omitted bucket (${firstOmittedKey}), repeat this call with bucket_offset: ${nextBucketOffset} (next_bucket_offset)${pinWindow}, retaining all other filters and upper bounds.`;
}

/** Guidance when `bucket_offset` sits at or beyond the returned bucket sequence of a non-empty window. */
function pastEndBucketNotice(offset: number, allBucketsCount: number, total: number): string {
  const noun = allBucketsCount === 1 ? 'bucket' : 'buckets';
  const validRange =
    allBucketsCount === 1 ? 'valid offset 0' : `valid offsets 0–${allBucketsCount - 1}`;
  const remedy =
    allBucketsCount === 1
      ? 'bucket_offset: 0'
      : `bucket_offset: 0 or a smaller offset below ${allBucketsCount}`;
  return `bucket_offset ${offset} is past the end: upstream returned ${allBucketsCount} ${noun} (${validRange}; window total ${total}). Pass ${remedy} — the filters are not what emptied this slice.`;
}

/**
 * Describe the intersection without attributing the result to one filter. A
 * `term_value_id` from another attribute zeroes every bucket, so an annotation
 * filter always carries the pairing check. The finding says no records match
 * the filters, never that none exist: the default cohort leaves out needs_id,
 * casual and captive records. Under `captive: true` no quality remedy is
 * offered — captive records are graded casual, and the cohort notice says so.
 */
function zeroHitNotice(
  input: {
    quality_grade: readonly string[];
    captive: boolean;
    taxon_id?: number | undefined;
    d1?: string | undefined;
    d2?: string | undefined;
    created_d1?: string | undefined;
    created_d2?: string | undefined;
    term_id?: readonly number[] | undefined;
    term_value_id?: readonly number[] | undefined;
    iconic_taxa?: readonly string[] | undefined;
    user_id?: number | undefined;
    user_login?: string | undefined;
    project_id?: number | undefined;
  },
  hasArea: boolean,
  generatedStart: boolean,
  options?: { suppressAnnotationCheck?: boolean },
): string {
  const where = hasArea ? ' in that area' : '';
  const hasTaxon = input.taxon_id !== undefined;
  const of = hasTaxon ? ' of this taxon' : '';
  const hasAnnotation = (input.term_id?.length ?? 0) > 0;
  const iconic = input.iconic_taxa?.length ? input.iconic_taxa.join(', ') : undefined;
  const narrowing = [
    ...(input.user_id !== undefined ? ['the user_id observer filter'] : []),
    ...(input.user_login !== undefined ? ['the user_login observer filter'] : []),
    ...(input.project_id !== undefined ? ['the project_id filter'] : []),
    ...(hasAnnotation ? ['the annotation filter'] : []),
    ...(iconic ? [`iconic_taxa ${iconic}`] : []),
  ];

  const bounds: string[] = [];
  if (input.d1 !== undefined || input.d2 !== undefined) {
    bounds.push(
      generatedStart && input.d1 === undefined
        ? `observation-date d2=${input.d2}`
        : `observation-date d1/d2 ${input.d1 ?? 'any start'}…${input.d2 ?? 'any end'}`,
    );
  }
  if (input.created_d1 !== undefined || input.created_d2 !== undefined) {
    bounds.push(
      generatedStart && input.created_d1 === undefined
        ? `upload-date created_d2=${input.created_d2}`
        : `upload-date created_d1/created_d2 ${input.created_d1 ?? 'any start'}…${input.created_d2 ?? 'any end'}`,
    );
  }
  const prefix = `Every bucket is zero — no records${of}${where} match`;
  let finding: string;
  if (bounds.length > 0) {
    finding = `${prefix} the combined filters. The supplied ${bounds.join(' and ')} may narrow the intersection; widen or drop those bounds.`;
  } else if (generatedStart) {
    finding = `${prefix} the histogram window and other filters${narrowing.length ? `, including ${narrowing.join(' and ')}` : ''}.`;
  } else {
    finding = `${prefix} ${narrowing.length ? narrowing.join(' and ') : 'these filters'}.`;
  }
  const filterChecks = [
    ...(input.user_id !== undefined || input.user_login !== undefined
      ? [
          'Drop the observer filter or confirm the observer with inaturalist_resolve_name type user.',
        ]
      : []),
    ...(input.project_id !== undefined
      ? ['Drop project_id or confirm the project with inaturalist_resolve_name type project.']
      : []),
    ...(hasAnnotation && !options?.suppressAnnotationCheck
      ? [
          input.term_value_id?.length
            ? `Check that each term_value_id belongs to its term_id with inaturalist_list_reference topic controlled_terms${hasTaxon ? ' and taxon_id' : ''}, or drop the annotation filter.`
            : `Check term_id with inaturalist_list_reference topic controlled_terms${hasTaxon ? ' and taxon_id' : ''}, or drop the annotation filter.`,
        ]
      : []),
    ...(iconic ? ['Drop iconic_taxa or choose another group.'] : []),
  ];
  const researchOnly = input.quality_grade.length === 1 && input.quality_grade[0] === 'research';
  let qualityRemedy: string | undefined;
  if (!input.captive) {
    qualityRemedy = hasTaxon
      ? researchOnly
        ? 'add "needs_id" to quality_grade'
        : undefined
      : 'relax quality_grade';
  }
  const remedy = optionsSentence([
    ...(hasTaxon ? ['confirm the taxon with inaturalist_resolve_name'] : []),
    ...(hasArea ? ['widen the area'] : []),
    ...(qualityRemedy ? [qualityRemedy] : []),
  ]);
  return [finding, ...filterChecks, remedy].filter(Boolean).join(' ');
}
