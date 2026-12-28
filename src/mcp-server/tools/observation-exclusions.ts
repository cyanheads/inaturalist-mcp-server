/**
 * @fileoverview Validate negative observation filters before a silent upstream no-op.
 * @module mcp-server/tools/observation-exclusions
 */
import { type Context, z } from '@cyanheads/mcp-ts-core';
import { validationError } from '@cyanheads/mcp-ts-core/errors';
import type { INaturalistService } from '@/services/inaturalist/inaturalist-service.js';
import type { ControlledTerm } from '@/services/inaturalist/types.js';

/** The four observation tools share these filters and echo the normalized values. */
export const exclusionShape = {
  without_taxon_id: z
    .array(z.int().positive())
    .optional()
    .describe(
      'Exclude these assigned taxa and all their descendants. For moths, pass taxon_id 47157 and without_taxon_id [47224].',
    ),
  without_term_id: z
    .int()
    .positive()
    .optional()
    .describe(
      'Keep records lacking this annotation attribute, e.g. 1 for Life Stage. Even a voted-down annotation excludes the record. Use one published attribute ID from inaturalist_list_reference topic controlled_terms.',
    ),
};
type Exclusions = z.infer<z.ZodObject<typeof exclusionShape>>;

/** Append only filters actually sent on the wire. */
export function exclusionTrailer(filters: Exclusions) {
  return `${filters.without_taxon_id?.length ? ` · without_taxon_id: ${filters.without_taxon_id.join(', ')}` : ''}${filters.without_term_id ? ` · without_term_id: ${filters.without_term_id}` : ''}`;
}

/** Keep exclusions separate from the hint pairing positive annotation filters. */
export function exclusionGuidance(input: Exclusions) {
  const keys = [
    input.without_taxon_id?.length ? 'without_taxon_id' : undefined,
    input.without_term_id ? 'without_term_id' : undefined,
  ].filter(Boolean);
  return keys.length ? `Try removing ${keys.join(' or ')}.` : undefined;
}

/** A null vocabulary records a failed check, so positive filters and expansions do not retry it. */
export async function resolveExclusions(
  input: Exclusions & { term_id?: number[] | undefined },
  service: INaturalistService,
  ctx: Context,
) {
  const notices: string[] = [];
  const params: Exclusions = {};
  let terms: ControlledTerm[] | null | undefined;
  if (input.without_term_id !== undefined) {
    const vocabulary = await service.getControlledTermsSupplemental(ctx);
    terms = vocabulary?.length ? vocabulary : null;
    if (!terms)
      notices.push(
        'Could not check without_term_id against controlled_terms. An unknown attribute would exclude nothing.',
      );
    else if (!terms.some((term) => term.id === input.without_term_id)) {
      throw validationError(
        `without_term_id ${input.without_term_id} is not a published annotation attribute.`,
        { reason: 'unknown_term_id', retryable: false },
      );
    }
    params.without_term_id = input.without_term_id;
  }
  if (input.without_taxon_id?.length) {
    const ids = [...new Set(input.without_taxon_id)];
    const taxa = await service.getExcludedTaxa(ids, ctx);
    const missing = ids.filter((id) => !taxa.has(id));
    if (missing.length)
      throw validationError(`Unknown without_taxon_id: ${missing.join(', ')}.`, {
        reason: 'unknown_taxon_id',
        retryable: false,
      });
    for (const id of ids) {
      const taxon = taxa.get(id);
      if (taxon?.is_active === false) {
        const successors = taxon.current_synonymous_taxon_ids;
        notices.push(
          `without_taxon_id ${id} is inactive. current_synonymous_taxon_ids ${successors == null ? 'unavailable' : successors.length ? successors.join(', ') : 'none recorded'}. The original ID was used.`,
        );
      } else if (taxon?.is_active == null)
        notices.push(`Status of without_taxon_id ${id} is unknown.`);
    }
    params.without_taxon_id = ids;
  }
  function membershipTerms() {
    if (!input.term_id?.length) return;
    if (terms !== undefined) return terms ?? undefined;
    return service.getControlledTermsSupplemental(ctx);
  }
  return { params, terms, membershipTerms, notice: notices.length ? notices.join(' ') : undefined };
}
