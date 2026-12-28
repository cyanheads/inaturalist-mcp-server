/**
 * @fileoverview Exact-place establishment on ranked taxa.
 * @module mcp-server/tools/establishment
 */
import { z } from '@cyanheads/mcp-ts-core';
import { inlineText } from '@/mcp-server/tools/observation-record.js';

/** A listing is independent of observation-level filters such as native. */
export const EstablishmentMeansSchema = z
  .string()
  .nullable()
  .optional()
  .describe(
    'Establishment at the exact place_id, e.g. native, introduced or endemic. Null when no matching value was returned. Omitted without a place_id.',
  );

/** Include a missing listing only when a specific place was requested. */
export function establishmentLine(means: string | null | undefined): string[] {
  return means === undefined
    ? []
    : [
        `establishment_means: ${means === null ? 'unknown for this exact place' : inlineText(means)}`,
      ];
}
