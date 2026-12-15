/**
 * @fileoverview Disclose the lifecycle of the requested taxon without changing scope.
 * @module mcp-server/tools/taxon-status-notice
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { successorsText } from '@/mcp-server/tools/taxon-document.js';
import { getINaturalistService } from '@/services/inaturalist/inaturalist-service.js';

/** Formats the retirement and successor disclosure for a known-inactive taxon. */
export function inactiveTaxonNotice(
  taxonId: number,
  currentSynonymousTaxonIds: readonly number[] | null | undefined,
): string {
  const successors =
    currentSynonymousTaxonIds === null || currentSynonymousTaxonIds === undefined
      ? 'current_synonymous_taxon_ids unavailable'
      : successorsText(currentSynonymousTaxonIds);
  return `taxon_id ${taxonId} is inactive. ${successors}.`;
}

/** Call only after the primary query succeeds, even when the result is empty. */
export async function taxonStatusNotice(
  taxonId: number | undefined,
  ctx: Context,
): Promise<string | undefined> {
  if (taxonId === undefined) return;
  const status = await getINaturalistService().getTaxonLifecycle(taxonId, ctx);
  if (status.is_active === true) return;
  if (status.is_active === undefined) {
    return `Status of taxon_id ${taxonId} is unknown. Check the ID with inaturalist_get_taxon.`;
  }
  return inactiveTaxonNotice(taxonId, status.current_synonymous_taxon_ids);
}
