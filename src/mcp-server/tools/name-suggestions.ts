/** @fileoverview Unpaged suggestions keep their own continuation and count semantics. */
import type { Context } from '@cyanheads/mcp-ts-core';
import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import {
  type INaturalistService,
  optionalNameLookup,
} from '@/services/inaturalist/inaturalist-service.js';
import type { ResolvedCandidate } from '@/services/inaturalist/types.js';
import { LIMIT_CAPS } from './limit-policy.js';
import { namePreferenceParams } from './name-preferences.js';
import { HAS_ALPHANUMERIC } from './observation-filters.js';
import { inlineText } from './observation-record.js';
import { PLACE_MISS, recoverPlaceName } from './place-name-recovery.js';
import { scientificName } from './scientific-name.js';

type Lookup = {
  q: string;
  type: string;
  rank?: string | undefined;
  locale?: string | undefined;
  names_place_id?: number | undefined;
};

type Suggestions = {
  total: number;
  candidates: ResolvedCandidate[];
  notice?: string | undefined;
  incomplete?: boolean;
  rewritten?: boolean;
  cap?: number;
  fallback?: string;
};

/** Literal /search pages never pass here. Only explicit taxon lookups can use scored fallback. */
export async function nameSuggestions(
  input: Lookup,
  limit: number,
  service: INaturalistService,
  ctx: Context,
  original?: Suggestions,
): Promise<Suggestions> {
  const { q, rank } = input;
  if (input.type === 'place' && original) {
    const result = await recoverPlaceName<ResolvedCandidate>(
      q,
      { rows: original.candidates, total: original.total },
      service,
      ctx,
      (place) => ({
        kind: 'place',
        id: place.id,
        name: place.name,
        ...(place.slug ? { slug: place.slug } : {}),
        ...(place.display_name ? { display_name: place.display_name } : {}),
      }),
    );
    const advice = !result.rows.length && HAS_ALPHANUMERIC.test(q) ? PLACE_MISS : undefined;
    const paging =
      result.merged && original.total > 0
        ? 'For literal search results, restart at page 1. Added autocomplete matches have no offsets.'
        : undefined;
    return {
      total: result.total,
      candidates: result.rows,
      incomplete: result.incomplete,
      rewritten: result.merged,
      notice: [result.notice, advice, paging].filter(Boolean).join(' '),
    };
  }

  const parsed = scientificName(q);
  if (original?.candidates.length) return { ...original, notice: parsed?.warning };
  if (original && !parsed) return original;
  const preferences = input.type === 'taxon' ? namePreferenceParams(input) : {};
  const taxonLimit = Math.min(limit, LIMIT_CAPS.taxonAutocomplete);
  const notes: string[] = [];
  if (parsed?.warning) notes.push(parsed.warning);
  if (parsed?.genus) {
    const params = {
      q: parsed.q,
      rank: 'genus',
      limit: LIMIT_CAPS.taxonAutocomplete,
      ...preferences,
    };
    const hits =
      parsed.explicit && !original
        ? await service.autocompleteTaxa(params, ctx)
        : await optionalNameLookup(ctx, (bounded) => service.autocompleteTaxa(params, bounded));
    const candidates = hits?.candidates.filter(
      (c) => c.rank === 'genus' && c.name?.toLowerCase() === parsed.q.toLowerCase(),
    );
    if (!hits || !candidates?.length) {
      if (parsed.explicit)
        return {
          total: 0,
          candidates: [],
          notice: hits
            ? 'No exact scientific genus matched the returned suggestions. Check the genus spelling.'
            : 'Genus verification was unavailable. Retry with the genus name alone and rank genus.',
        };
      // A common-name prefix such as “Red sp” can look like genus notation.
      const literal =
        original ?? (await service.autocompleteTaxa({ q, rank, limit, ...preferences }, ctx));
      if (!hits && literal.candidates.some((row) => row.name?.startsWith(`${parsed.q} `)))
        throw serviceUnavailable(
          'Genus verification was unavailable. Retry with the genus name alone and rank genus.',
        );
      return {
        ...literal,
        ...(!hits
          ? {
              notice:
                'Genus verification was unavailable. Treat literal suggestions as unverified.',
            }
          : {}),
        ...(!original && !literal.candidates.length ? { fallback: q } : {}),
      };
    }
    if (rank && rank !== 'genus')
      return {
        total: 0,
        candidates: [],
        notice: 'The notation identifies only a genus. Remove rank or use genus.',
      };
    const incomplete = hits.total > hits.candidates.length;
    notes.push(`Interpreted “${inlineText(q)}” as the genus “${inlineText(parsed.q)}”.`);
    if (limit > taxonLimit)
      notes.push(`Taxon autocomplete serves at most ${taxonLimit} suggestions.`);
    if (incomplete)
      notes.push('Only the returned genus suggestions could be checked for an exact match.');
    return {
      total: candidates.length,
      candidates,
      cap: taxonLimit,
      rewritten: true,
      incomplete,
      notice: notes.join(' '),
    };
  }
  const literal =
    original ?? (await service.autocompleteTaxa({ q, rank, limit, ...preferences }, ctx));
  if (literal.candidates.length || !HAS_ALPHANUMERIC.test(q))
    return { ...literal, notice: notes.join(' ') };
  if (parsed) {
    const retry = await optionalNameLookup(ctx, (bounded) =>
      service.autocompleteTaxa({ q: parsed.q, rank, limit: taxonLimit, ...preferences }, bounded),
    );
    const label = inlineText(parsed.q);
    notes.push(
      retry
        ? `Retried “${inlineText(q)}” as “${label}”.`
        : `Additional lookup for “${label}” was unavailable.`,
    );
    // A trailing surname without punctuation may just be another common-name word.
    const first = retry?.candidates[0];
    if (
      retry &&
      first &&
      (!parsed.bareAuthor || first.name === parsed.q || first.matched_term === parsed.q)
    ) {
      if (limit > taxonLimit)
        notes.push(`Taxon autocomplete serves at most ${taxonLimit} suggestions.`);
      return {
        ...retry,
        cap: taxonLimit,
        rewritten: true,
        notice: notes.join(' '),
      };
    }
  }
  return { ...literal, notice: notes.join(' '), ...(original ? {} : { fallback: q }) };
}
