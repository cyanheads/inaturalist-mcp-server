/**
 * @fileoverview Ranks the most active observers or identifiers for an area,
 * period, and taxon.
 * @module mcp-server/tools/definitions/inaturalist-get-leaderboard.tool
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
  exclusionGuidance,
  exclusionShape,
  exclusionTrailer,
  resolveExclusions,
} from '@/mcp-server/tools/observation-exclusions.js';
import {
  annotationFilterNotice,
  annotationMembershipNotice,
  areaInputShape,
  captiveCohortNotice,
  dateRangeInputShape,
  emptyFilterNotice,
  emptyPageNotice,
  exceedsWindow,
  LEADERBOARD_WINDOW,
  monthInputShape,
  observationFilterInputShape,
  observerProjectInputShape,
  resolveAnnotation,
  resolveArea,
  resolveDateRange,
  resolveObserver,
  wideningGuidance,
} from '@/mcp-server/tools/observation-filters.js';
import { inlineText } from '@/mcp-server/tools/observation-record.js';
import { taxonStatusNotice } from '@/mcp-server/tools/taxon-status-notice.js';
import {
  getINaturalistService,
  type QueryParams,
} from '@/services/inaturalist/inaturalist-service.js';

const { quality_grade, term_id, term_value_id } = observationFilterInputShape;

export const inaturalistGetLeaderboard = tool('inaturalist_get_leaderboard', {
  description:
    'Rank the most active observers or identifiers for an area, period, and taxon — who knows this place or this group. kind selects which: observers are ranked by how many observations they recorded, identifiers by how many identifications they made. An area is given in exactly one form: place_id, the lat/lng/radius triple in kilometres, or a four-corner bounding box. Both endpoints rank only the top 500 entries, so page multiplied by per_page must stay at or below 500 — narrow the area, period, or taxon to bring someone further down into reach. For the most-recorded species rather than the most active people, use inaturalist_get_species_counts.',
  annotations: { readOnlyHint: true, openWorldHint: true },

  input: z.object({
    ...exclusionShape,
    kind: z
      .enum(['observers', 'identifiers'])
      .describe(
        'Which leaderboard: "observers" ranks by observations recorded, "identifiers" by identifications made. user_id or user_login scopes observation ownership: observers selects that observer’s own row; identifiers selects people who identified that observer’s observations, not identifications authored by that observer. project_id scopes observations to one project.',
      ),
    ...areaInputShape,
    ...observerProjectInputShape,
    taxon_id: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe(
        'Restrict to this taxon and its descendants. Resolve a name to an id with inaturalist_resolve_name.',
      ),
    ...dateRangeInputShape,
    quality_grade,
    term_id,
    term_value_id,
    ...monthInputShape,
    captive: z
      .boolean()
      .nullable()
      .default(false)
      .describe(
        'Defaults to false for wild observations only. True selects captive or cultivated observations only, normally graded casual. Pass null for the previous combined ranking, especially when comparing casual observations.',
      ),
    page: z.number().int().min(1).default(1).describe('Page number. Defaults to 1.'),
    per_page: limitSchema(
      LIMIT_CAPS.leaderboard,
      25,
      'Entries per page. Use page 1 with per_page 500 for the entire ranking window.',
    ),
  }),

  output: z.object({
    kind: z.enum(['observers', 'identifiers']).describe('Which leaderboard was ranked.'),
    count_metric: z
      .enum(['observations', 'identifications'])
      .describe('What the count on each entry measures.'),
    total_results: z
      .number()
      .describe(
        'How many people upstream reports as matching. This can be larger than the 500 this leaderboard can actually address.',
      ),
    entries: z
      .array(
        z
          .object({
            rank: z.number().describe('Absolute rank across the leaderboard, counted from page 1.'),
            login: z
              .string()
              .nullable()
              .describe('The member’s login. No other profile field is relayed.'),
            count: z
              .number()
              .describe('Observations recorded, or identifications made — see count_metric.'),
            species_count: z
              .number()
              .optional()
              .describe(
                'Distinct species this observer recorded. Present on the observers arm only; the identifiers endpoint publishes none.',
              ),
          })
          .describe('One ranked member.'),
      )
      .describe('The ranked members, most active first.'),
  }),

  enrichment: {
    applied_filters: z
      .object({
        ...exclusionShape,
        quality_grade: z.array(z.string()).describe('Identification tiers actually searched.'),
        captive: z
          .boolean()
          .nullable()
          .describe('Wild only when false, captive or cultivated only when true, both when null.'),
      })
      .describe('Quality grades and captive status used for the ranking.'),
    truncated: z.boolean().describe('True when the page filled per_page and more entries follow.'),
    shown: z.number().describe('How many entries this page carries.'),
    cap: z.number().describe('The per_page that was applied.'),
    notice: z
      .string()
      .optional()
      .describe('Taxon status, empty-result guidance and how to reach further down the ranking.'),
  },

  enrichmentTrailer: {
    applied_filters: {
      render: (filters) =>
        `**Applied filters:** quality_grade ${filters.quality_grade.join(', ')} · captive: ${filters.captive}${exclusionTrailer(filters)}`,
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
      reason: 'unpaired_annotation_value',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Nonempty term_value_id was supplied without a nonempty term_id.',
      recovery:
        'Pass term_id alongside term_value_id. List valid pairs with inaturalist_list_reference topic controlled_terms.',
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
      when: 'd1 is after d2.',
      recovery:
        'Pass d1 on or before d2 — both bounds are inclusive, so equal dates select a single day.',
    },
    {
      reason: 'leaderboard_window_exceeded',
      code: JsonRpcErrorCode.ValidationError,
      when: 'page multiplied by per_page would reach past the 500 entries these endpoints rank.',
      recovery:
        'Request page 1 with per_page 500 for the full ranking window, or keep page × per_page at or below 500. Narrow the area, date range, or taxon_id to rank a smaller field.',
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

  async handler(requestedInput, ctx) {
    const annotation = resolveAnnotation(requestedInput);
    if (!annotation.ok) throw ctx.fail('unpaired_annotation_value', annotation.message);
    const area = resolveArea(requestedInput);
    if (!area.ok) {
      throw ctx.fail('invalid_geography', area.message);
    }

    const dates = resolveDateRange(requestedInput);
    if (!dates.ok) {
      throw ctx.fail('inverted_date_range', dates.message);
    }

    const observer = resolveObserver(requestedInput);
    if (!observer.ok) {
      throw ctx.fail('conflicting_observer', observer.message);
    }

    // A page straddling rank 500 can return a partial slice. Require whole pages within the window.
    const pageSize = Math.min(requestedInput.per_page, LIMIT_CAPS.leaderboard);
    if (exceedsWindow(requestedInput.page, pageSize, LEADERBOARD_WINDOW)) {
      throw ctx.fail(
        'leaderboard_window_exceeded',
        `page ${requestedInput.page} × per_page ${pageSize} reaches past the ${LEADERBOARD_WINDOW} entries these endpoints rank.`,
      );
    }

    const { applied, notice: limitNotice } = applyLimit(
      requestedInput.per_page,
      LIMIT_CAPS.leaderboard,
      ctx,
      'inaturalist_get_leaderboard',
      'per_page',
    );
    const input = {
      ...requestedInput,
      captive: requestedInput.captive ?? undefined,
      quality_grade: [...new Set(requestedInput.quality_grade)],
      per_page: applied,
    };
    const radiusNotice = radiusClampNotice(area.radiusClamp, ctx, 'inaturalist_get_leaderboard');
    const service = getINaturalistService();
    const exclusions = await resolveExclusions(input, service, ctx);
    const params: QueryParams & { page: number; per_page: number } = {
      ...exclusions.params,
      ...annotation.value,
      month: input.month,
      captive: input.captive,
      ...area.value,
      ...dates.value,
      ...observer.value,
      taxon_id: input.taxon_id,
      quality_grade: input.quality_grade,
      page: input.page,
      per_page: input.per_page,
    };

    ctx.log.info('Ranking a leaderboard', { kind: input.kind, perPage: input.per_page });

    const { total, entries } = await service.getLeaderboard(input.kind, params, ctx);
    const taxonNotice = await taxonStatusNotice(input.taxon_id, ctx);
    const terms = await exclusions.membershipTerms();
    const membershipNotice = annotationMembershipNotice(input, terms);
    const leadNotices = [
      limitNotice,
      radiusNotice,
      emptyFilterNotice(input),
      annotationFilterNotice(input),
      membershipNotice,
      exclusions.notice,
      captiveCohortNotice(input),
      taxonNotice,
    ]
      .filter(Boolean)
      .join(' ');

    // The baseline disclosure rides every path — the enrichment block declares
    // these three as required, and `ctx.enrich.truncated` below overwrites them
    // on the one path where the page actually filled.
    ctx.enrich({
      applied_filters: {
        ...exclusions.params,
        quality_grade: input.quality_grade,
        captive: requestedInput.captive,
      },
      truncated: false,
      shown: entries.length,
      cap: input.per_page,
    });

    const countMetric =
      input.kind === 'observers' ? ('observations' as const) : ('identifications' as const);

    if (entries.length === 0) {
      if (total > 0) {
        ctx.enrich.notice(
          [
            leadNotices,
            emptyPageNotice({ page: input.page, perPage: input.per_page, total, noun: 'people' }),
          ]
            .filter(Boolean)
            .join(' '),
        );
      } else {
        const lead =
          input.kind === 'observers'
            ? 'Nobody has recorded observations matching those filters.'
            : 'Nobody has made identifications matching those filters.';
        const guidance = wideningGuidance(input, Object.keys(area.value).length > 0, {
          suppressAnnotationCheck: membershipNotice !== undefined,
        });
        const cohort =
          input.captive === undefined
            ? undefined
            : 'Set captive to null to include both wild and captive observations.';
        ctx.enrich.notice(
          [leadNotices, lead, guidance, exclusionGuidance(input), cohort].filter(Boolean).join(' '),
        );
      }
      return { kind: input.kind, count_metric: countMetric, total_results: total, entries };
    }

    const end = input.page * input.per_page;
    if (entries.length >= input.per_page && end < total) {
      let guidance = `Raise page to reach further down the ranking, up to the ${LEADERBOARD_WINDOW}-entry ceiling these endpoints serve.`;
      if (end === LEADERBOARD_WINDOW) {
        guidance = `This page ends at the ${LEADERBOARD_WINDOW}-entry ceiling these endpoints serve, though ${total} people match. Narrow the area, date range, or taxon_id to rank a smaller field.`;
      } else if (exceedsWindow(input.page + 1, input.per_page, LEADERBOARD_WINDOW)) {
        guidance = `This page ends at rank ${end}. The next page would cross the ranking window. Request page 1 with per_page ${LEADERBOARD_WINDOW} for the remaining ranks within it.`;
      }
      ctx.enrich.truncated({
        shown: entries.length,
        cap: input.per_page,
        guidance: [leadNotices, guidance].filter(Boolean).join(' '),
      });
    } else if (leadNotices) ctx.enrich.notice(leadNotices);

    return { kind: input.kind, count_metric: countMetric, total_results: total, entries };
  },

  format: (result) => {
    const lines: string[] = [
      `**kind:** ${result.kind} · **count_metric:** ${result.count_metric} · **total_results:** ${result.total_results}`,
    ];
    for (const entry of result.entries) {
      const species =
        entry.species_count === undefined ? '' : ` · ${entry.species_count} species_count`;
      lines.push(
        `${entry.rank}. **${inlineText(entry.login ?? 'login not published')}** — ${entry.count} ${result.count_metric}${species}`,
      );
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
