/**
 * @fileoverview Ranks the taxa recorded in an area and period,
 * most-observed first.
 * @module mcp-server/tools/definitions/inaturalist-get-species-counts.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { EstablishmentMeansSchema, establishmentLine } from '@/mcp-server/tools/establishment.js';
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
  annotationFilterNotice,
  annotationMembershipNotice,
  areaInputShape,
  blankAsUnset,
  captiveCohortNotice,
  dateRangeInputShape,
  emptyFilterNotice,
  emptyPageNotice,
  monthInputShape,
  observationFilterInputShape,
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
import { inlineText, PhotoSchema, renderPhoto } from '@/mcp-server/tools/observation-record.js';
import { taxonStatusNotice } from '@/mcp-server/tools/taxon-status-notice.js';
import { GROUPS, TREE_LEAF_LIMIT } from '@/services/inaturalist/group-counts.js';
import {
  getINaturalistService,
  type QueryParams,
} from '@/services/inaturalist/inaturalist-service.js';
import { RANKS } from '@/services/inaturalist/vocabularies.js';

const SpeciesSchema = z
  .object({
    position: z
      .number()
      .describe(
        'Absolute place in this ranking, counted from page 1 — 7 is the seventh most-observed taxon. Not the taxonomic rank, which is rank.',
      ),
    taxon_id: z
      .number()
      .describe(
        'Taxon id — pass it as taxon_id to any taxon-scoped tool or to inaturalist_get_taxon.',
      ),
    name: z.string().nullable().describe('Scientific name.'),
    common_name: z.string().nullable().describe('Preferred common name, when one is recorded.'),
    establishment_means: EstablishmentMeansSchema,
    rank: z.string().nullable().describe('Taxonomic rank, e.g. "species".'),
    iconic_taxon_name: z
      .string()
      .nullable()
      .describe('Broad organism group, e.g. "Aves". Usable as an iconic_taxa filter value.'),
    observation_count: z
      .number()
      .describe('How many matching observations record this taxon. The ranking key.'),
    photo: PhotoSchema.optional().describe('Representative photo, when the taxon carries one.'),
  })
  .describe('One leaf taxon and how often it was recorded in the requested area and period.');

const GroupSchema = z
  .object({
    position: SpeciesSchema.shape.position,
    taxon_id: SpeciesSchema.shape.taxon_id,
    name: SpeciesSchema.shape.name,
    common_name: SpeciesSchema.shape.common_name,
    observation_count: z
      .number()
      .describe('Matching observations assigned to this group, including direct identifications.'),
    leaf_taxon_count: z
      .number()
      .describe(
        'Distinct leaf taxa in this group, including hybrids and coarser leaves, with subspecies rolled up. Iconic totals are calculated independently within each group.',
      ),
  })
  .describe('One group at its absolute position in the observation ranking.');

export const inaturalistGetSpeciesCounts = tool('inaturalist_get_species_counts', {
  description:
    'Rank leaf taxa recorded in an area and period, most-observed first. Includes hybrids and coarser identifications; subspecies roll up to their species. An area is given in exactly one form: place_id, the lat/lng/radius triple in kilometres, or a four-corner bounding box. Narrow to a clade by passing taxon_id, e.g. the birds of a park, or to one observer or one project by user_id, user_login, or project_id. Use ident_taxon_id to require every listed taxon among current, non-hidden identifications before ranking. Leaf counts need not sum to the observation total. Both values of expected_nearby exclude unscored observations. Omit it to include them. Defaults to research-grade, wild-only records and echoes those defaults back. For the most active people rather than the most recorded taxa, use inaturalist_get_leaderboard.',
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
    group_by: blankAsUnset(z.enum(GROUPS).optional()).describe(
      `Rank iconic groups or exact taxonomic ranks by observation count instead of listing leaves. Order, family and genus support up to ${TREE_LEAF_LIMIT} leaf taxa. Omit unobserved_by_user_id when grouping.`,
    ),
    rank: blankAsUnset(z.enum(RANKS).optional()).describe(
      'Exact identification rank. Unlike hrank/lrank, species does not also select hybrid.',
    ),
    page: z.number().int().min(1).default(1).describe('Page number. Defaults to 1.'),
    per_page: limitSchema(
      LIMIT_CAPS.speciesCounts,
      25,
      'Taxa or groups per page. Raise page to continue the ranking.',
    ),
  }),

  output: z.object({
    total_results: z
      .number()
      .describe(
        'Number of matching leaf taxa, or groups when group_by is supplied. Counts can drift between calls on the live index.',
      ),
    species: z
      .array(SpeciesSchema)
      .describe(
        'Leaf taxa ranked by observation_count at their absolute positions. Empty for group_by.',
      ),
    group_by: z.enum(GROUPS).optional().describe('Grouping used for this ranking, when requested.'),
    groups: z
      .array(GroupSchema)
      .optional()
      .describe(
        'Groups by descending observation count, then ascending taxon ID. Only returned with group_by.',
      ),
    ungrouped_observation_count: z
      .number()
      .optional()
      .describe(
        'Estimated number of matching observations outside every group across the full ranking, including records with no taxon. Only returned with group_by.',
      ),
  }),

  enrichment: {
    applied_filters: z
      .object({
        ...exclusionShape,
        quality_grade: z.array(z.string()).describe('Identification tiers actually searched.'),
        captive: z.boolean().describe('Captive-only when true, wild-only when false.'),
      })
      .describe('The server-applied defaults that determine what this answer means.'),
    truncated: z.boolean().describe('True when the page filled per_page and more taxa follow.'),
    shown: z.number().describe('How many taxa this page carries.'),
    cap: z.number().describe('The per_page that was applied.'),
    truncationCeiling: z
      .number()
      .optional()
      .describe(
        'Observation count of the last taxon shown. The ranking is descending, so no taxon on later pages exceeds it.',
      ),
    notice: z
      .string()
      .optional()
      .describe('Taxon status, empty-result guidance and how to reach taxa beyond this page.'),
  },

  enrichmentTrailer: {
    applied_filters: {
      render: (filters) =>
        `**Applied filters:** quality_grade ${filters.quality_grade.join(', ')} · captive: ${filters.captive}${exclusionTrailer(filters)}`,
    },
  },

  errors: [
    {
      reason: 'group_cohort_too_large',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The filtered cohort exceeds the grouping limit for order, family or genus.',
      recovery: 'Narrow the area, period or taxon, or choose iconic_taxon.',
      thrownBy: 'service',
    },
    {
      reason: 'incompatible_grouping',
      code: JsonRpcErrorCode.ValidationError,
      when: 'group_by was supplied with unobserved_by_user_id.',
      recovery:
        'Omit unobserved_by_user_id to group counts or omit group_by to rank unseen leaf taxa.',
    },
    {
      reason: 'unknown_term_id',
      code: JsonRpcErrorCode.ValidationError,
      when: 'without_term_id is absent from the published annotation attributes.',
      recovery:
        'Choose an attribute ID from inaturalist_list_reference topic controlled_terms or omit without_term_id.',
      thrownBy: 'service',
    },
    {
      reason: 'inverted_rank_range',
      code: JsonRpcErrorCode.ValidationError,
      when: 'hrank is a finer rank level than lrank.',
      recovery:
        'Set hrank to the coarser rank and lrank to the finer one; equal bounds select a rank level, while rank selects one exact rank. List ranks with inaturalist_list_reference topic ranks.',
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
      when: 'd1 is after d2.',
      recovery:
        'Pass d1 on or before d2 — both bounds are inclusive, so equal dates select a single day.',
    },
    {
      reason: 'unpaired_annotation_value',
      code: JsonRpcErrorCode.ValidationError,
      when: 'term_value_id was supplied without term_id.',
      recovery:
        'Pass term_id alongside term_value_id; list the valid attribute and value pairs with inaturalist_list_reference topic controlled_terms.',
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

  async handler(requestedInput, ctx) {
    if (requestedInput.group_by && requestedInput.unobserved_by_user_id !== undefined) {
      throw ctx.fail(
        'incompatible_grouping',
        'The grouping endpoints count unseen taxa differently from the leaf ranking.',
      );
    }
    const area = resolveArea(requestedInput);
    if (!area.ok) {
      throw ctx.fail('invalid_geography', area.message);
    }

    const dates = resolveDateRange(requestedInput);
    if (!dates.ok) {
      throw ctx.fail('inverted_date_range', dates.message);
    }

    const annotation = resolveAnnotation(requestedInput);
    if (!annotation.ok) {
      throw ctx.fail('unpaired_annotation_value', annotation.message);
    }

    const ranks = resolveRankRange(requestedInput);
    if (!ranks.ok) throw ctx.fail('inverted_rank_range', ranks.message);

    const observer = resolveObserver(requestedInput);
    if (!observer.ok) {
      throw ctx.fail('conflicting_observer', observer.message);
    }

    const { applied, notice: clampNotice } = applyLimit(
      requestedInput.per_page,
      LIMIT_CAPS.speciesCounts,
      ctx,
      'inaturalist_get_species_counts',
      'per_page',
    );
    const input = {
      ...requestedInput,
      quality_grade: [...new Set(requestedInput.quality_grade)],
      per_page: applied,
    };

    const service = getINaturalistService();
    const exclusions = await resolveExclusions(input, service, ctx);
    const params: QueryParams & { page: number; per_page: number } = {
      ...namePreferenceParams(input),
      ...exclusions.params,
      ...area.value,
      ...annotation.value,
      ...dates.value,
      ...observer.value,
      ...ranks.value,
      rank: input.rank,
      introduced: input.introduced,
      native: input.native,
      threatened: input.threatened,
      endemic: input.endemic,
      ident_taxon_id_exclusive: input.ident_taxon_id,
      expected_nearby: input.expected_nearby,
      csi: input.csi,
      month: input.month,
      taxon_id: input.taxon_id,
      quality_grade: input.quality_grade,
      captive: input.captive,
      iconic_taxa: input.iconic_taxa,
      ident_user_id: input.ident_user_id,
      unobserved_by_user_id: input.unobserved_by_user_id,
      page: input.page,
      per_page: input.per_page,
    };

    const hasArea = Object.keys(area.value).length > 0;
    ctx.log.info('Ranking taxa for an area', { perPage: input.per_page, hasArea });

    const ranking = input.group_by
      ? await service.getGroupCounts(input.group_by, params, ctx)
      : await service.getSpeciesCounts(params, ctx);
    const { total } = ranking;
    const rows = 'groups' in ranking ? ranking.groups : ranking.species;
    const noun = input.group_by ? 'groups' : 'taxa';
    const output =
      'groups' in ranking
        ? {
            total_results: total,
            species: [],
            groups: ranking.groups,
            group_by: input.group_by,
            ungrouped_observation_count: ranking.ungrouped_observation_count,
          }
        : { total_results: total, species: ranking.species };
    const radiusNotice = radiusClampNotice(area.radiusClamp, ctx, 'inaturalist_get_species_counts');
    const taxonNotice = await taxonStatusNotice(input.taxon_id, ctx);
    const terms = await exclusions.membershipTerms();
    const membershipNotice = annotationMembershipNotice(input, terms);
    const leadNotices = [
      input.group_by
        ? 'Ungrouped observations are estimated from independently refreshed totals and can drift.'
        : undefined,
      input.group_by === 'iconic_taxon'
        ? 'Iconic leaf counts are computed within each group and may undercount very broad cohorts.'
        : undefined,
      clampNotice,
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
        captive: input.captive,
      },
      truncated: false,
      shown: rows.length,
      cap: input.per_page,
    });

    if (rows.length === 0) {
      if (total > 0) {
        ctx.enrich.notice(
          [leadNotices, emptyPageNotice({ page: input.page, perPage: input.per_page, total, noun })]
            .filter(Boolean)
            .join(' '),
        );
      } else if ('groups' in ranking && ranking.ungrouped_observation_count > 0) {
        ctx.enrich.notice(
          [
            leadNotices,
            `No matching observations belong to a group at ${input.group_by}. Choose another group_by or omit it to list leaf taxa.`,
          ]
            .filter(Boolean)
            .join(' '),
        );
      } else {
        const lead = input.group_by
          ? 'No observations match those filters.'
          : 'No taxa recorded for those filters.';
        const guidance = wideningGuidance(input, hasArea, {
          suppressAnnotationCheck: membershipNotice !== undefined,
        });
        ctx.enrich.notice(
          [leadNotices, lead, guidance, exclusionGuidance(input)].filter(Boolean).join(' '),
        );
      }
      return output;
    }

    if (rows.length >= input.per_page && input.page * input.per_page < total) {
      // The last count on a descending page bounds subsequent pages only.
      const ceiling = rows.at(-1)?.observation_count;
      ctx.enrich.truncated({
        shown: rows.length,
        cap: input.per_page,
        ...(ceiling === undefined ? {} : { ceiling }),
        guidance: [
          leadNotices,
          input.per_page === LIMIT_CAPS.speciesCounts
            ? `${total} ${noun} match. Raise page to walk further down the ranking.`
            : `${total} ${noun} match. Raise page to walk further down the ranking, or raise per_page (max ${LIMIT_CAPS.speciesCounts}).`,
        ]
          .filter(Boolean)
          .join(' '),
      });
    } else if (leadNotices) ctx.enrich.notice(leadNotices);

    return output;
  },

  format: (result) => {
    const lines: string[] = [];
    if (result.groups) {
      lines.push(
        `**total_results:** ${result.total_results} groups · **group_by:** ${result.group_by} · **ungrouped_observation_count:** ${result.ungrouped_observation_count}`,
      );
      for (const group of result.groups) {
        lines.push(
          '',
          `${group.position}. **${inlineText(group.common_name ?? 'no common name')}** (*${inlineText(group.name ?? 'name not recorded')}*) — ${group.observation_count} observations · ${group.leaf_taxon_count} leaf taxa · taxon_id ${group.taxon_id}`,
        );
      }
    } else lines.push(`**total_results:** ${result.total_results} taxa`);
    for (const species of result.species) {
      lines.push(
        '',
        `${species.position}. **${inlineText(species.common_name ?? 'no common name')}** (*${inlineText(species.name ?? 'name not recorded')}*) — ${species.observation_count} observations · ${inlineText(species.rank ?? 'rank not recorded')} · ${inlineText(species.iconic_taxon_name ?? 'no iconic group')} · taxon_id ${species.taxon_id}`,
      );
      lines.push(...establishmentLine(species.establishment_means));
      if (species.photo) lines.push(...renderPhoto(species.photo, 'Photo'));
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
