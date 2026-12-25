/**
 * @fileoverview Resolves a common or scientific name, a place, a project, or an
 * observer to the integer id the rest of the surface takes.
 * @module mcp-server/tools/definitions/inaturalist-resolve-name.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  applyLimit,
  clampLimits,
  LIMIT_CAPS,
  limitSchema,
} from '@/mcp-server/tools/limit-policy.js';
import {
  blankAsUnset,
  emptyPageNotice,
  HAS_ALPHANUMERIC,
  RESULT_WINDOW,
} from '@/mcp-server/tools/observation-filters.js';
import { inlineText, PhotoSchema, renderPhoto } from '@/mcp-server/tools/observation-record.js';
import { successorsText } from '@/mcp-server/tools/taxon-document.js';
import {
  getINaturalistService,
  isNumericTaxonQuery,
} from '@/services/inaturalist/inaturalist-service.js';
import { RANKS } from '@/services/inaturalist/vocabularies.js';

/** `/search` scopes by record kind through its `sources` parameter. */
const SOURCES: Readonly<Record<string, string | undefined>> = {
  place: 'places',
  project: 'projects',
  user: 'users',
  any: undefined,
};

const NO_TAXON_MATCH =
  'No taxon matched that text. Try fewer words, check the spelling, or try the scientific name; taxon matching uses word starts within a name.';
const NO_TAXON_MATCH_AT_RANK =
  'No taxon of that rank matched that text. Re-run without rank, or list valid ranks with inaturalist_list_reference topic ranks.';
const NO_RECORD_MATCH =
  'No place, project, or observer matched that text. Try fewer words, or set type to any to search every record kind at once.';
const NO_ANY_MATCH =
  'Nothing matched that text across taxa, places, projects, or observers. Try fewer words or a different spelling.';
const NO_ALPHANUMERIC_MATCH =
  'q contains no letters or numbers to match. Pass a name or identifier containing letters or digits.';

function nameLimit(input: { type: string; page?: number | undefined; q: string }) {
  if (input.type !== 'taxon') return LIMIT_CAPS.recordSearch;
  return input.page === undefined || isNumericTaxonQuery(input.q.trim())
    ? LIMIT_CAPS.taxonAutocomplete
    : LIMIT_CAPS.taxonBrowse;
}

export const inaturalistResolveName = tool('inaturalist_resolve_name', {
  description:
    'Resolve organism, place, project, or observer names to identifiers. Taxon lookup matches word starts within a name, not only its beginning, and retries unpaged alphanumeric text misses via broader taxon search; other types use cross-kind search with limited spelling tolerance. Without page, candidates retain relevance order. Explicit taxon pages browse name matches in ascending taxon-ID order; this can differ from autocomplete matching across languages. A miss returns found false with recovery guidance.',
  annotations: { readOnlyHint: true, openWorldHint: true },

  input: z
    .object({
      q: z
        .string()
        .min(1)
        .max(100)
        .describe(
          'The name to resolve (leading and trailing whitespace is ignored). Taxon queries match word starts within a name, fall back to broader taxon search on unpaged alphanumeric text misses, or match an exact numeric taxon id; other types match record text with limited spelling tolerance.',
        ),
      type: blankAsUnset(
        z.enum(['taxon', 'place', 'project', 'user', 'any']).default('taxon'),
      ).describe(
        'Which kind of record to resolve. "taxon" uses autocomplete (falling back to scored broader taxon search on unpaged alphanumeric text misses) unless an explicit page browses name matches in taxon-ID order; numeric taxon IDs always use autocomplete. Other types use scored cross-kind search, and "any" searches all kinds. For place geometry and containment, use inaturalist_find_places.',
      ),
      rank: blankAsUnset(z.enum(RANKS).optional()).describe(
        'Restrict taxon candidates to one rank. Honoured only on type "taxon" — the cross-kind search has no rank filter.',
      ),
      limit: limitSchema(
        LIMIT_CAPS.taxonBrowse,
        10,
        `Maximum candidates. Unpaged taxon names and numeric taxon IDs allow ${LIMIT_CAPS.taxonAutocomplete}, explicit taxon name pages allow ${LIMIT_CAPS.taxonBrowse}, and place, project, user and any allow ${LIMIT_CAPS.recordSearch}.`,
      ),
      page: z
        .number()
        .int()
        .positive()
        .optional()
        .describe(
          'Optional page for browsing beyond relevance-ranked suggestions. Taxon name pages use ascending taxon-ID order from page 1; numeric taxon IDs have only one page. Keep limit unchanged while paging. page × applied limit must not exceed 10,000.',
        ),
    })
    .superRefine((input, ctx) => {
      if (clampLimits) return;
      const cap = nameLimit(input);
      if (input.limit > cap && cap < LIMIT_CAPS.taxonBrowse) {
        ctx.addIssue({
          code: 'custom',
          path: ['limit'],
          message: `Use a limit of ${cap} or less for this lookup.`,
        });
      }
    }),

  output: z.object({
    found: z
      .boolean()
      .describe(
        'True when candidates matched, including an empty explicit page past an existing match set.',
      ),
    candidates: z
      .array(
        z
          .object({
            kind: z
              .enum(['taxon', 'place', 'project', 'user'])
              .describe('Which record kind this candidate is.'),
            id: z
              .number()
              .describe(
                'The identifier to pass onward — taxon_id, place_id, project id, or user id.',
              ),
            name: z
              .string()
              .nullable()
              .describe(
                'Scientific name on taxa, place name, project title, or an observer’s display name — which falls back to the login when the observer set none.',
              ),
            login: z
              .string()
              .optional()
              .describe(
                'Observer login, on users only — the value inaturalist_get_leaderboard entries and an observation’s observer carry.',
              ),
            common_name: z.string().optional().describe('Preferred common name, on taxa.'),
            rank: z.string().optional().describe('Taxonomic rank, on taxa.'),
            is_active: z
              .boolean()
              .optional()
              .describe(
                'On taxa: false for a taxon a taxonomic change retired, whose successors are in current_synonymous_taxon_ids.',
              ),
            current_synonymous_taxon_ids: z
              .array(z.number())
              .optional()
              .describe(
                'On inactive taxa only: the taxon ids that replace it; pass one as taxon_id for the current taxon. Empty when upstream records no successor, and several after a split, where the caller chooses.',
              ),
            display_name: z
              .string()
              .optional()
              .describe('Place name with its administrative context, on places.'),
            slug: z.string().optional().describe('URL slug, on places and projects.'),
            matched_term: z
              .string()
              .optional()
              .describe('The name variant that actually matched the query.'),
            score: z
              .number()
              .optional()
              .describe(
                'Relevance score, on cross-kind search and broader taxon fallback only. No fixed range — meaningful only relative to other candidates in this response, which are already sorted best match first.',
              ),
            observations_count: z
              .number()
              .optional()
              .describe('How many observations the record covers.'),
            photo: PhotoSchema.optional().describe(
              'Representative photo, when the record carries one.',
            ),
          })
          .describe('One ranked candidate.'),
      )
      .describe(
        'Candidates in relevance order, or ascending taxon-ID order on explicit taxon name pages.',
      ),
    guidance: z
      .string()
      .optional()
      .describe(
        'Why nothing matched and what to try instead. Present only when found is false — this is the primary result of a miss.',
      ),
  }),

  enrichment: {
    notice: z
      .string()
      .optional()
      .describe('Composed clamp, continuation, empty-page, or broader-search fallback guidance.'),
    totalCount: z
      .number()
      .describe(
        'Total candidates matched before the limit was applied (when a ranked broader taxon fallback exceeds 100 upstream hits, the verified count within the top 100).',
      ),
    truncated: z
      .boolean()
      .describe('True when further matching candidates remain beyond this slice.'),
    shown: z.number().describe('Number of candidates returned on this slice.'),
    cap: z.number().describe('Applied candidate limit.'),
  },

  errors: [
    {
      reason: 'result_window_exceeded',
      code: JsonRpcErrorCode.ValidationError,
      when: 'An explicit page multiplied by the applied limit exceeds 10,000.',
      recovery:
        'Use an earlier page so page × applied limit stays within 10,000 candidates. To refine the search, restart at page 1 with narrower query text or a rank filter (rank applies only to type taxon).',
    },
    {
      reason: 'rank_not_applicable',
      code: JsonRpcErrorCode.ValidationError,
      when: 'rank was supplied with a type other than taxon.',
      recovery:
        'Drop rank, or set type to taxon where the rank filter applies; list valid ranks with inaturalist_list_reference topic ranks.',
    },
    {
      reason: 'blank_query',
      code: JsonRpcErrorCode.ValidationError,
      when: 'q contains only whitespace characters.',
      recovery:
        'Pass a non-empty name or numeric taxon id in q containing non-whitespace characters.',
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
    if (input.rank !== undefined && input.type !== 'taxon') {
      throw ctx.fail('rank_not_applicable', `rank does not apply to type "${input.type}".`);
    }
    const trimmedQ = input.q.trim();
    if (trimmedQ === '') {
      throw ctx.fail('blank_query', 'q must contain at least one non-whitespace character.');
    }

    const cap = nameLimit(input);
    const appliedPreview = Math.min(input.limit, cap);
    const lastPage = Math.floor(RESULT_WINDOW / appliedPreview);
    if (input.page !== undefined && input.page > lastPage) {
      throw ctx.fail('result_window_exceeded', 'page × applied limit must not exceed 10,000.');
    }

    const { applied: limit, notice } = applyLimit(
      input.limit,
      cap,
      ctx,
      'inaturalist_resolve_name',
      'limit',
    );
    ctx.log.info('Resolving a name', { type: input.type, limit });
    const service = getINaturalistService();

    const page = input.page === undefined ? {} : { page: input.page };
    const result =
      input.type === 'taxon'
        ? await service.autocompleteTaxa({ q: trimmedQ, rank: input.rank, limit, ...page }, ctx)
        : await service.searchRecords(
            { q: trimmedQ, sources: SOURCES[input.type], limit, ...page },
            ctx,
          );

    /** Autocomplete can include related taxa past its per_page. A numeric ID has one result at most. */
    const numeric = input.type === 'taxon' && isNumericTaxonQuery(trimmedQ);
    const currentPage = input.page ?? 1;
    const size = numeric ? 1 : limit;
    const matchedSingleton = numeric
      ? result.candidates
          .slice(0, 1)
          .filter((candidate) => input.rank === undefined || candidate.rank === input.rank)
      : [];
    const candidates = numeric
      ? currentPage > 1
        ? []
        : matchedSingleton
      : result.candidates.slice(0, size);
    const total = numeric ? matchedSingleton.length : result.total;

    if (
      candidates.length === 0 &&
      input.type === 'taxon' &&
      input.page === undefined &&
      !numeric &&
      HAS_ALPHANUMERIC.test(trimmedQ)
    ) {
      const fallback = await service.searchTaxaFallback(trimmedQ, ctx);
      if (!fallback.ok) {
        ctx.enrich.total(0);
        ctx.enrich({ truncated: false, shown: 0, cap: limit });
        ctx.enrich.notice(
          [notice, 'Broader taxon search fallback was unavailable; only autocomplete was checked.']
            .filter(Boolean)
            .join(' '),
        );
        return {
          found: false,
          candidates: [],
          guidance: input.rank === undefined ? NO_TAXON_MATCH : NO_TAXON_MATCH_AT_RANK,
        };
      }

      const filtered =
        input.rank === undefined
          ? fallback.candidates
          : fallback.candidates.filter((candidate) => candidate.rank === input.rank);
      const fallbackCandidates = filtered.slice(0, limit);
      const rankCeilingNotice =
        input.rank !== undefined && fallback.total > LIMIT_CAPS.recordSearch
          ? `Only the top ${LIMIT_CAPS.recordSearch} of ${fallback.total} broader matches were checked for rank "${input.rank}".`
          : undefined;

      if (fallbackCandidates.length > 0) {
        const fallbackTotal =
          input.rank === undefined ? Math.max(fallback.total, filtered.length) : filtered.length;
        const fallbackTruncated =
          rankCeilingNotice !== undefined || fallbackCandidates.length < fallbackTotal;
        ctx.enrich.total(fallbackTotal);
        ctx.enrich({
          truncated: fallbackTruncated,
          shown: fallbackCandidates.length,
          cap: limit,
        });
        const fallbackNotices = [
          notice,
          'Autocomplete found no match; these candidates came from iNaturalist’s broader name search — check them before using an id.',
          rankCeilingNotice,
          fallbackTruncated
            ? input.rank === undefined
              ? 'More broader matches remain; narrow q or add rank to refine.'
              : 'More broader matches remain; narrow q to refine.'
            : undefined,
        ]
          .filter(Boolean)
          .join(' ');
        ctx.enrich.notice(fallbackNotices);
        return { found: true, candidates: fallbackCandidates };
      }

      ctx.enrich.total(0);
      ctx.enrich({ truncated: false, shown: 0, cap: limit });
      if (notice || rankCeilingNotice) {
        ctx.enrich.notice([notice, rankCeilingNotice].filter(Boolean).join(' '));
      }
      return {
        found: false,
        candidates: [],
        guidance: input.rank === undefined ? NO_TAXON_MATCH : NO_TAXON_MATCH_AT_RANK,
      };
    }

    const emptyPage = candidates.length === 0 && total > 0 && input.page !== undefined;

    ctx.enrich.total(total);
    const offset = (currentPage - 1) * size;
    const truncated = candidates.length > 0 && offset + candidates.length < total;
    ctx.enrich({ truncated, shown: candidates.length, cap: limit });

    let recovery: string | undefined;
    if (emptyPage) {
      recovery = numeric
        ? 'Numeric taxon IDs have at most one match. Request page 1, the first and last page.'
        : emptyPageNotice({
            page: currentPage,
            perPage: limit,
            sizeField: 'limit',
            total,
            noun: 'candidates',
          });
    } else if (truncated) {
      if (input.page === undefined && input.type === 'taxon') {
        recovery =
          'Narrow the text, add a taxon rank where applicable, or request page: 1 to browse further. Explicit taxon name pages use ascending taxon-ID order rather than relevance order.';
      } else if (currentPage >= lastPage) {
        recovery =
          'The 10,000-candidate paging window is exhausted at this limit. Narrow the query text or add a taxon rank where applicable.';
      } else {
        recovery = `Request page ${currentPage + 1} with the same limit to continue${input.type === 'taxon' ? ' in ascending taxon-ID order' : ''}.`;
      }
    }
    if (notice || recovery) ctx.enrich.notice([notice, recovery].filter(Boolean).join(' '));
    if (candidates.length > 0 || emptyPage) return { found: true, candidates };

    const guidance = !HAS_ALPHANUMERIC.test(trimmedQ)
      ? NO_ALPHANUMERIC_MATCH
      : input.type === 'any'
        ? NO_ANY_MATCH
        : input.type !== 'taxon'
          ? NO_RECORD_MATCH
          : input.rank === undefined
            ? NO_TAXON_MATCH
            : NO_TAXON_MATCH_AT_RANK;
    return { found: false, candidates: [], guidance };
  },

  format: (result) => {
    const lines: string[] = [
      `**found:** ${result.found} — ${result.candidates.length === 0 ? (result.found ? 'No candidates on this page' : 'No match') : `${result.candidates.length} candidates`}`,
    ];

    for (const candidate of result.candidates) {
      const other = candidate.display_name ?? candidate.name;
      const heading =
        candidate.kind === 'taxon'
          ? `${inlineText(candidate.common_name ?? 'no common name')} (${inlineText(candidate.name ?? 'name not published')})`
          : other === null || other === undefined
            ? '*(name not published)*'
            : inlineText(other);
      lines.push('', `## ${heading}`);

      const parts = [`kind ${candidate.kind}`, `id ${candidate.id}`];
      if (candidate.name) parts.push(`name ${inlineText(candidate.name)}`);
      if (candidate.login) parts.push(`login ${inlineText(candidate.login)}`);
      if (candidate.common_name) parts.push(`common name ${inlineText(candidate.common_name)}`);
      if (candidate.rank) parts.push(`rank ${inlineText(candidate.rank)}`);
      if (candidate.is_active !== undefined) parts.push(`is_active ${candidate.is_active}`);
      if (candidate.current_synonymous_taxon_ids) {
        parts.push(successorsText(candidate.current_synonymous_taxon_ids));
      }
      if (candidate.display_name) parts.push(`display name ${inlineText(candidate.display_name)}`);
      if (candidate.slug) parts.push(`slug ${inlineText(candidate.slug)}`);
      if (candidate.matched_term) {
        parts.push(`matched on "${inlineText(candidate.matched_term)}"`);
      }
      if (candidate.score !== undefined) parts.push(`score ${candidate.score}`);
      if (candidate.observations_count !== undefined) {
        parts.push(`${candidate.observations_count} observations`);
      }
      lines.push(parts.join(' · '));
      if (candidate.photo) lines.push(...renderPhoto(candidate.photo, 'Photo'));
    }

    if (result.guidance) lines.push('', result.guidance);

    return [{ type: 'text', text: lines.join('\n') }];
  },
});
