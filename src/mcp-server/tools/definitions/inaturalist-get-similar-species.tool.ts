/**
 * @fileoverview Lists related taxa ranked by observations identified as both taxa.
 * @module mcp-server/tools/definitions/inaturalist-get-similar-species.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { EstablishmentMeansSchema, establishmentLine } from '@/mcp-server/tools/establishment.js';
import {
  applyLimit,
  LIMIT_CAPS,
  limitSchema,
  radiusClampNotice,
  SERVED_CAPS,
} from '@/mcp-server/tools/limit-policy.js';
import {
  namePreferenceInputShape,
  namePreferenceParams,
} from '@/mcp-server/tools/name-preferences.js';
import {
  areaInputShape,
  captiveCohortNotice,
  dateRangeInputShape,
  observationFilterInputShape,
  optionsSentence,
  resolveArea,
  resolveDateRange,
} from '@/mcp-server/tools/observation-filters.js';
import { inlineText, PhotoSchema, renderPhoto } from '@/mcp-server/tools/observation-record.js';
import { taxonStatusNotice } from '@/mcp-server/tools/taxon-status-notice.js';
import {
  getINaturalistService,
  type QueryParams,
} from '@/services/inaturalist/inaturalist-service.js';

const { quality_grade, captive } = observationFilterInputShape;

const SimilarSpeciesSchema = z
  .object({
    taxon_id: z
      .number()
      .describe('Taxon id of the look-alike — pass it to inaturalist_get_taxon for its profile.'),
    name: z.string().nullable().describe('Scientific name.'),
    common_name: z.string().nullable().describe('Preferred common name, when one is recorded.'),
    establishment_means: EstablishmentMeansSchema,
    rank: z.string().nullable().describe('Taxonomic rank, e.g. "species".'),
    observations_count: z
      .number()
      .nullable()
      .describe(
        'How many observations this look-alike has overall. Null when upstream published none.',
      ),
    misidentification_count: z
      .number()
      .describe(
        'Observations identified as both taxa under the call’s filters: a symmetric count of current, non-hidden identifications, including finer taxa through their ancestors. Withdrawn identifications are excluded. The ranking key.',
      ),
    photo: PhotoSchema.optional().describe('Representative photo, when the taxon carries one.'),
  })
  .describe('One look-alike and how often it is confused with the queried taxon.');

export const inaturalistGetSimilarSpecies = tool('inaturalist_get_similar_species', {
  description:
    'List related taxa ranked by observations carrying current, non-hidden identifications of both taxa. Shared identifications establish neither a correction nor its direction. The list of visually similar organisms is not exhaustive. Scope it to an area in exactly one form (place_id, the lat/lng/radius triple in kilometres, or a four-corner bounding box), or leave the area off for global results. Defaults to research-grade, wild-only records and echoes those defaults back. The taxon must be a genus or finer (genus, species, or below). Resolve the organism name to a taxon id with inaturalist_resolve_name first. To inspect a pair, pass both ids in ident_taxon_id to inaturalist_search_observations with the same area, dates, quality_grade and captive setting, then read the threads with inaturalist_get_observation.',
  annotations: { readOnlyHint: true, openWorldHint: true },

  input: z.object({
    taxon_id: z
      .number()
      .int()
      .min(1)
      .describe(
        'Numeric taxon id to find look-alikes for, at genus or finer — a genus, species, or subspecies; a family or anything coarser is refused. Resolve a name to an id with inaturalist_resolve_name.',
      ),
    ...areaInputShape,
    ...namePreferenceInputShape,
    ...dateRangeInputShape,
    quality_grade,
    captive,
    limit: limitSchema(
      LIMIT_CAPS.similarSpecies,
      20,
      'Maximum related taxa to return.',
      SERVED_CAPS.similarSpecies,
    ),
  }),

  output: z.object({
    taxon_id: z.number().describe('The taxon the look-alikes were found for.'),
    similar_species: z
      .array(SimilarSpeciesSchema)
      .describe('Look-alikes ranked by misidentification_count, most-confused first.'),
  }),

  enrichment: {
    applied_filters: z
      .object({
        quality_grade: z.array(z.string()).describe('Identification tiers actually searched.'),
        captive: z.boolean().describe('Captive-only when true, wild-only when false.'),
      })
      .describe('The server-applied defaults that determine what this answer means.'),
    totalCount: z
      .number()
      .describe('How many look-alikes upstream returned, before the limit was applied.'),
    truncated: z
      .boolean()
      .describe(
        'True when the local limit cut the list or upstream reached its ceiling, so more related taxa may exist.',
      ),
    shown: z.number().describe('How many look-alikes this response carries.'),
    cap: z.number().describe('The limit that was applied.'),
    truncationCeiling: z
      .number()
      .optional()
      .describe(
        'Misidentification count of the last look-alike shown. The ranking is descending, so no omitted look-alike exceeds it.',
      ),
    notice: z
      .string()
      .optional()
      .describe(
        'Taxon status and guidance when no look-alikes are recorded or the limit cut the set.',
      ),
  },

  enrichmentTrailer: {
    applied_filters: {
      render: (filters) =>
        `**Applied filters:** quality_grade ${filters.quality_grade.join(', ')} · captive: ${filters.captive}`,
    },
  },

  errors: [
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
      reason: 'unknown_taxon_id',
      code: JsonRpcErrorCode.ValidationError,
      when: 'iNaturalist answered 422 because the taxon_id does not exist.',
      recovery:
        'Resolve the organism name with inaturalist_resolve_name and pass the taxon id it returns.',
      thrownBy: 'service',
    },
    {
      reason: 'taxon_rank_too_coarse',
      code: JsonRpcErrorCode.ValidationError,
      when: 'iNaturalist answered 422 because the taxon is coarser than genus, such as a family, order, or class.',
      recovery:
        'Pass a genus or species id: resolve a specific organism by name with inaturalist_resolve_name, or walk children with inaturalist_get_taxon down to a genus, which takes several calls from a class (order, family, subfamily, tribe, subtribe, genus).',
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
    const area = resolveArea(requestedInput);
    if (!area.ok) {
      throw ctx.fail('invalid_geography', area.message);
    }

    const dates = resolveDateRange(requestedInput);
    if (!dates.ok) {
      throw ctx.fail('inverted_date_range', dates.message);
    }

    const { applied, notice: limitNotice } = applyLimit(
      requestedInput.limit,
      SERVED_CAPS.similarSpecies,
      ctx,
      'inaturalist_get_similar_species',
      'limit',
    );
    const input = {
      ...requestedInput,
      quality_grade: [...new Set(requestedInput.quality_grade)],
      limit: applied,
    };
    const radiusNotice = radiusClampNotice(
      area.radiusClamp,
      ctx,
      'inaturalist_get_similar_species',
    );

    const params: QueryParams = {
      ...namePreferenceParams(input),
      ...area.value,
      ...dates.value,
      taxon_id: input.taxon_id,
      quality_grade: input.quality_grade,
      captive: input.captive,
    };

    ctx.log.info('Fetching the confusion set for a taxon', {
      taxonId: input.taxon_id,
      limit: input.limit,
    });

    const { similar } = await getINaturalistService().getSimilarSpecies(params, ctx);
    const leadNotices = [
      limitNotice,
      radiusNotice,
      captiveCohortNotice(input),
      await taxonStatusNotice(input.taxon_id, ctx),
    ]
      .filter(Boolean)
      .join(' ');
    const shown = similar.slice(0, input.limit);
    ctx.enrich.total(similar.length);
    // The baseline disclosure rides every path — the enrichment block declares
    // these four as required, and `ctx.enrich.truncated` below overwrites the
    // truncation trio on the one path where the limit actually cut the set.
    ctx.enrich({
      applied_filters: { quality_grade: input.quality_grade, captive: input.captive },
      truncated: false,
      shown: shown.length,
      cap: input.limit,
    });

    if (shown.length === 0) {
      // Names the searched quality_grade and only the widening steps that apply.
      const widening = optionsSentence([
        ...(Object.keys(area.value).length > 0 ? ['drop the area filter'] : []),
        ...(input.d1 !== undefined || input.d2 !== undefined ? ['drop the d1/d2 range'] : []),
        ...(input.captive || input.quality_grade.includes('needs_id')
          ? []
          : ['add "needs_id" to quality_grade']),
      ]);
      ctx.enrich.notice(
        [
          leadNotices,
          `No related taxa were returned for quality_grade ${input.quality_grade.join(', ')}.`,
          widening,
        ]
          .filter(Boolean)
          .join(' '),
      );
    } else if (similar.length > shown.length || similar.length >= SERVED_CAPS.similarSpecies) {
      // The ranking is descending, so the last count shown bounds every
      // look-alike the limit cut.
      const ceiling = shown.at(-1)?.misidentification_count;
      ctx.enrich.truncated({
        shown: shown.length,
        cap: input.limit,
        ...(ceiling === undefined ? {} : { ceiling }),
        guidance: [
          leadNotices,
          input.limit < SERVED_CAPS.similarSpecies
            ? `Raise limit (max ${SERVED_CAPS.similarSpecies}) to see more returned taxa. Upstream serves at most 24 and publishes no paging, so further taxa may be omitted.`
            : 'Upstream serves at most 24 related taxa and publishes no paging, so this list may be cut. Narrow the area or date filters to explore a smaller set.',
        ]
          .filter(Boolean)
          .join(' '),
      });
    } else if (leadNotices) ctx.enrich.notice(leadNotices);

    return { taxon_id: input.taxon_id, similar_species: shown };
  },

  format: (result) => {
    const lines: string[] = [
      `**taxon_id:** ${result.taxon_id} · **look-alikes returned:** ${result.similar_species.length}`,
    ];
    for (const [index, species] of result.similar_species.entries()) {
      lines.push(
        '',
        `${index + 1}. **${inlineText(species.common_name ?? 'no common name')}** (*${inlineText(species.name ?? 'name not recorded')}*) — ${species.misidentification_count} observations identified as both · ${inlineText(species.rank ?? 'rank not recorded')} · ${species.observations_count ?? 'observation count not published'} observations · taxon_id ${species.taxon_id}`,
      );
      lines.push(...establishmentLine(species.establishment_means));
      if (species.photo) lines.push(...renderPhoto(species.photo, 'Photo'));
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
