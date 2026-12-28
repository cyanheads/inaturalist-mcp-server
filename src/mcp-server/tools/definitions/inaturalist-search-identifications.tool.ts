/**
 * @fileoverview Search individual iNaturalist proposals independently of the current observation taxon.
 * @module mcp-server/tools/definitions/inaturalist-search-identifications.tool
 */
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { applyLimit, LIMIT_CAPS, limitSchema } from '@/mcp-server/tools/limit-policy.js';
import {
  namePreferenceInputShape,
  namePreferenceParams,
} from '@/mcp-server/tools/name-preferences.js';
import {
  blankAsUnset,
  dateRangeInputShape,
  exceedsWindow,
  RESULT_WINDOW,
  UPSTREAM_INT_MAX,
} from '@/mcp-server/tools/observation-filters.js';
import {
  blockquote,
  inlineText,
  renderIdentification,
  SearchIdentificationSchema,
  taxonLine,
} from '@/mcp-server/tools/observation-record.js';
import { taxonStatusNotice } from '@/mcp-server/tools/taxon-status-notice.js';
import { getINaturalistService } from '@/services/inaturalist/inaturalist-service.js';
import { QUALITY_GRADES } from '@/services/inaturalist/vocabularies.js';

const id = z.int().positive().max(UPSTREAM_INT_MAX).optional();
const cap = LIMIT_CAPS.searchIdentifications;

/** One row per proposal, including non-current proposals when current is false. */
export const inaturalistSearchIdentifications = tool('inaturalist_search_identifications', {
  description:
    'Search individual identifications in descending identification ID order. Filter the proposed taxon independently of the assigned observation taxon. Defaults to current proposals across all grades. Set current false for withdrawals and proposals replaced after a taxon change. Use taxon_active true for withdrawals on active taxa or taxon_active false for proposals on retired taxa. is_change true selects the proposals a taxon change added. Check the thread to see what they replaced. For the whole thread pass observation.id to inaturalist_get_observation. For observations carrying multiple current, non-hidden proposals use ident_taxon_id on inaturalist_search_observations.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  input: z.object({
    ...namePreferenceInputShape,
    taxon_id: id.describe(
      'Proposed taxon or its descendants, regardless of the assigned observation taxon.',
    ),
    observation_taxon_id: id.describe(
      'Taxon assigned to the observation or its descendants, independent of the proposal. An unknown ID can return no matches.',
    ),
    user_id: id.describe(
      'Numeric ID of the identifier from inaturalist_resolve_name type user. Mutually exclusive with user_login.',
    ),
    user_login: blankAsUnset(
      z
        .string()
        .trim()
        .min(1, { message: 'Supply one identifier login, or omit user_login.' })
        .refine((value) => value !== 'any' && !value.includes(','), {
          message: 'Supply one identifier login, or omit user_login.',
        })
        .optional(),
    ).describe(
      'Login of the identifier, not a filter on the observer. Mutually exclusive with user_id.',
    ),
    category: blankAsUnset(
      z.enum(['improving', 'supporting', 'leading', 'maverick']).optional(),
    ).describe('Role of the proposal in the thread. Omit to include uncategorized proposals.'),
    current: z
      .boolean()
      .default(true)
      .describe(
        'True selects current identifications only. False selects non-current identifications, covering both withdrawals and proposals replaced after a taxon change.',
      ),
    is_change: z
      .boolean()
      .optional()
      .describe(
        'True selects identifications generated automatically by a taxon change (such as a TaxonSwap or TaxonSplit), false excludes them. Omit for both.',
      ),
    taxon_active: z
      .boolean()
      .optional()
      .describe(
        'True selects proposals on currently active taxa only, false on retired taxa only. Omit for both.',
      ),
    own_observation: z
      .boolean()
      .optional()
      .describe(
        'True selects proposals on the identifier’s own observations, false on other people’s. Omit for both.',
      ),
    place_id: id.describe('Single observation place ID from inaturalist_find_places.'),
    quality_grade: blankAsUnset(z.enum(QUALITY_GRADES).optional()).describe(
      'Quality grade of the observation. Omit for all grades.',
    ),
    d1: dateRangeInputShape.d1.describe(
      'First identification creation date inclusive, YYYY-MM-DD UTC. Must be on or before d2.',
    ),
    d2: dateRangeInputShape.d2.describe(
      'Last identification creation date inclusive through 23:59:59 UTC, YYYY-MM-DD.',
    ),
    observed_d1: dateRangeInputShape.d1.describe(
      'First observation date inclusive, YYYY-MM-DD. Must be on or before observed_d2.',
    ),
    observed_d2: dateRangeInputShape.d2.describe('Last observation date inclusive, YYYY-MM-DD.'),
    include_category_counts: z
      .boolean()
      .default(false)
      .describe(
        'Also count categories across all matches ignoring page and cursor. The sum can differ from total_results.',
      ),
    page: z
      .int()
      .positive()
      .optional()
      .describe(
        'One-based page within the first 10,000 results. Defaults to 1. Mutually exclusive with cursor.',
      ),
    cursor: blankAsUnset(
      z
        .string()
        .max(10)
        .regex(/^[1-9]\d*$/)
        .refine((value) => Number(value) <= UPSTREAM_INT_MAX)
        .optional(),
    ).describe(
      'Pass next_cursor to continue below that identification ID, including past 10,000 results. Mutually exclusive with page.',
    ),
    per_page: limitSchema(cap, 10, 'Identification records per page.'),
  }),
  output: z.object({
    total_results: z
      .number()
      .describe('Matching identifications, counting only those below cursor when supplied.'),
    identifications: z
      .array(SearchIdentificationSchema.describe('One proposal with its associated observation.'))
      .describe('Proposals in descending identification ID order.'),
    has_more: z.boolean().describe('Whether more identifications follow this page.'),
    next_cursor: z
      .string()
      .optional()
      .describe('Pass as cursor with the same filters and omit page to continue.'),
    category_counts: z
      .array(
        z
          .object({
            category: z.string().describe('Reported category.'),
            count: z.number().describe('Identifications in this category.'),
          })
          .describe('One returned category bucket.'),
      )
      .nullable()
      .optional()
      .describe(
        'Requested buckets across the entire query before pagination. Null when unavailable. Missing categories have no inferred count.',
      ),
  }),
  enrichment: {
    applied_filters: z
      .object({
        current: z
          .boolean()
          .describe(
            'True for current proposals, false for non-current proposals (withdrawals and proposals replaced after a taxon change).',
          ),
        include_category_counts: z.boolean().describe('Whether category counts were requested.'),
        page: z.number().describe('Effective page, 1 for cursor calls.'),
        per_page: z.number().describe('Applied page size.'),
        order_by: z.literal('id').describe('Identification ID.'),
        order: z.literal('desc').describe('Descending.'),
      })
      .describe('Search defaults and effective pagination.'),
    truncated: z.boolean().describe('True when more results follow.'),
    shown: z.number().describe('Returned proposals.'),
    cap: z.number().describe('Applied per_page.'),
    notice: z
      .string()
      .optional()
      .describe('Continuation, empty results, clamping and unavailable data.'),
  },
  enrichmentTrailer: {
    applied_filters: {
      render: (f) =>
        `**Applied filters:** current ${f.current} · include_category_counts ${f.include_category_counts} · page ${f.page} · per_page ${f.per_page} · ordered by ${f.order_by} ${f.order}`,
    },
  },
  errors: [
    {
      reason: 'conflicting_identifier',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Both user_id and user_login were supplied.',
      recovery: 'Supply just one of user_id or user_login for the identifier.',
    },
    {
      reason: 'inverted_date_range',
      code: JsonRpcErrorCode.ValidationError,
      when: 'd1 exceeds d2 or observed_d1 exceeds observed_d2.',
      recovery: 'Put the earlier date first in each date pair.',
    },
    {
      reason: 'conflicting_pagination',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Both page and cursor were supplied.',
      recovery: 'Supply page or cursor alone to continue the search.',
    },
    {
      reason: 'result_window_exceeded',
      code: JsonRpcErrorCode.ValidationError,
      when: 'page times applied per_page exceeds 10,000.',
      recovery: 'Omit page and pass the last next_cursor as cursor.',
    },
    {
      reason: 'unknown_user',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The identifier was not recognized.',
      recovery: 'Resolve the identifier with inaturalist_resolve_name type user.',
      thrownBy: 'service',
    },
    {
      reason: 'unknown_taxon_id',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The proposed taxon was not recognized.',
      recovery: 'Resolve the proposed taxon with inaturalist_resolve_name type taxon.',
      thrownBy: 'service',
    },
    {
      reason: 'unknown_place_id',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The observation place_id or names_place_id was not recognized.',
      recovery: 'Look up the place with inaturalist_find_places and use its ID.',
      thrownBy: 'service',
    },
    {
      reason: 'rate_budget_exhausted',
      code: JsonRpcErrorCode.RateLimited,
      when: 'Daily request budget has been spent.',
      recovery: 'Retry after the next UTC midnight.',
      retryable: false,
      thrownBy: 'service',
    },
  ],
  async handler(input, ctx) {
    const {
      page = 1,
      per_page,
      cursor,
      include_category_counts,
      locale,
      names_place_id,
      ...filters
    } = input;
    if (filters.user_id !== undefined && filters.user_login !== undefined)
      throw ctx.fail('conflicting_identifier', 'user_id and user_login both name the identifier.');
    for (const [first, last] of [
      ['d1', 'd2'],
      ['observed_d1', 'observed_d2'],
    ] as const) {
      const start = filters[first],
        end = filters[last];
      if (start && end && start > end)
        throw ctx.fail('inverted_date_range', `${first} is after ${last}.`);
    }
    if (cursor && input.page !== undefined)
      throw ctx.fail('conflicting_pagination', 'page and cursor cannot be combined.');
    if (exceedsWindow(page, Math.min(cap, per_page), RESULT_WINDOW))
      throw ctx.fail('result_window_exceeded', 'This page would exceed the 10,000-result window.');
    const { applied, notice } = applyLimit(
      per_page,
      cap,
      ctx,
      'inaturalist_search_identifications',
      'per_page',
    );
    // A bare d2 stops at midnight on the creation date, unlike observed_d2.
    if (filters.d2) filters.d2 = `${filters.d2}T23:59:59Z`;
    const service = getINaturalistService();
    const result = await service.searchIdentifications(
      filters,
      cursor ? { id_below: cursor, per_page: applied } : { page, per_page: applied },
      ctx,
      namePreferenceParams({ locale, names_place_id }),
    );
    const [counts, proposed, assigned] = await Promise.all([
      include_category_counts ? service.identificationCategories(filters, ctx) : undefined,
      taxonStatusNotice(filters.taxon_id, ctx),
      taxonStatusNotice(filters.observation_taxon_id, ctx),
    ]);
    ctx.signal.throwIfAborted();
    const shown = result.identifications.length;
    const last = result.identifications.at(-1);
    const more = last !== undefined && (page - 1) * applied + shown < result.total_results;
    ctx.enrich({
      applied_filters: {
        current: filters.current,
        include_category_counts,
        page,
        per_page: applied,
        order_by: 'id',
        order: 'desc',
      },
      truncated: more,
      shown,
      cap: applied,
    });
    const notices = [notice, proposed, assigned?.replace('taxon_id', 'observation_taxon_id')];
    if (result.identifications.some((entry) => entry.taxon !== null && entry.taxon.name === null))
      notices.push(
        'Some proposed taxon names could not be loaded; retry or pass taxon.id to inaturalist_get_taxon.',
      );
    if (counts === null)
      notices.push('Category counts are unavailable. Retry with include_category_counts true.');
    if (!last)
      notices.push(
        cursor
          ? 'No more identifications below this cursor. The walk is complete.'
          : result.total_results > 0
            ? 'This page is past the last identification. Try an earlier page.'
            : 'No matching identifications. Try the other current value or remove a filter.',
      );
    else if (more)
      notices.push(
        `Pass next_cursor as cursor without page to continue below identification ${last.id}.`,
      );
    const combined = notices.filter(Boolean).join(' ');
    if (combined) ctx.enrich.notice(combined);
    return {
      ...result,
      has_more: more,
      ...(more ? { next_cursor: String(last.id) } : {}),
      ...(counts !== undefined ? { category_counts: counts } : {}),
    };
  },
  format: (result) => {
    const lines = [
      `**total_results:** ${result.total_results} · **has_more:** ${result.has_more} · **next_cursor:** ${result.next_cursor ?? 'none'}`,
    ];
    if (result.category_counts !== undefined) {
      lines.push(
        '',
        '**Category counts** across all matches before pagination. Their sum can differ from total_results.',
      );
      if (result.category_counts === null) lines.push('Unavailable.');
      else if (!result.category_counts.length) lines.push('No buckets returned.');
      else
        for (const bucket of result.category_counts)
          lines.push(`- ${inlineText(bucket.category)}: ${bucket.count}`);
    }
    for (const entry of result.identifications) {
      const obs = entry.observation;
      lines.push('');
      if (obs) {
        lines.push(
          `**Observation ${obs.id}** · assigned taxon: ${obs.taxon ? taxonLine(obs.taxon) : 'not recorded'} · grade: ${inlineText(obs.quality_grade ?? 'not recorded')} · observed: ${inlineText(obs.observed_on ?? 'date not recorded')} · observer: ${inlineText(obs.observer ?? 'login not published')}`,
        );
        if (obs.place_guess === null) {
          lines.push('**Observer’s locality text:** none');
        } else if (obs.place_guess === '') {
          lines.push('**Observer’s locality text:** empty string');
        } else {
          lines.push('**Observer’s locality text:**', ...blockquote(obs.place_guess));
        }
      } else {
        lines.push('Observation unavailable.');
      }
      lines.push('', ...renderIdentification(entry));
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
