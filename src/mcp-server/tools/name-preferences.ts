/**
 * @fileoverview Common-name preferences independent of geographic filters.
 * @module mcp-server/tools/name-preferences
 */
import { z } from '@cyanheads/mcp-ts-core';
import { blankAsUnset } from '@/mcp-server/tools/observation-filters.js';

function isLanguageTag(value: string): boolean {
  try {
    return Intl.getCanonicalLocales(value).length === 1;
  } catch (error) {
    if (error instanceof RangeError) return false;
    throw error;
  }
}

/** Accept structurally valid tags, including locales without a published common name. */
export const namePreferenceInputShape = {
  locale: blankAsUnset(
    z
      .string()
      .trim()
      .refine(isLanguageTag, 'Supply a language tag such as es, es-MX or zh-Hant.')
      .optional(),
  ).describe(
    'Preferred language tag for taxon common names, e.g. es, es-MX or de. A name may be unavailable. On taxon profiles the language also affects the encyclopedia summary and link.',
  ),
  names_place_id: z
    .int()
    .positive()
    .optional()
    .describe(
      'Prefer common names used at this iNaturalist place. Can override locale, even changing the language. Independent of the geographic filter and establishment listing.',
    ),
};

/** Omit unset preferences so default requests retain their URL and cache key. */
export function namePreferenceParams(input: {
  locale?: string | undefined;
  names_place_id?: number | undefined;
}) {
  return {
    ...(input.locale === undefined ? {} : { locale: input.locale }),
    ...(input.names_place_id === undefined ? {} : { preferred_place_id: input.names_place_id }),
  };
}
