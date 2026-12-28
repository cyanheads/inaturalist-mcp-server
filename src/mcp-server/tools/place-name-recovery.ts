/** @fileoverview Supplement literal place searches with ancestry-checked postal spellings. */
import type { Context } from '@cyanheads/mcp-ts-core';
import {
  type INaturalistService,
  optionalNameLookup,
} from '@/services/inaturalist/inaturalist-service.js';
import type { ProjectedPlace } from '@/services/inaturalist/types.js';
import { SERVED_CAPS } from './limit-policy.js';
import { HAS_ALPHANUMERIC } from './observation-filters.js';
import { inlineText } from './observation-record.js';

type Region = { country: string; code?: string; id: number };

// Administrative records verified on /places/autocomplete. A display-name code alone is ambiguous.
const regions = new Map<string, Region>([
  ['alabama', { country: 'US', code: 'AL', id: 19 }],
  ['alaska', { country: 'US', code: 'AK', id: 6 }],
  ['arizona', { country: 'US', code: 'AZ', id: 40 }],
  ['arkansas', { country: 'US', code: 'AR', id: 36 }],
  ['california', { country: 'US', code: 'CA', id: 14 }],
  ['colorado', { country: 'US', code: 'CO', id: 34 }],
  ['connecticut', { country: 'US', code: 'CT', id: 49 }],
  ['delaware', { country: 'US', code: 'DE', id: 4 }],
  ['district of columbia', { country: 'US', code: 'DC', id: 5 }],
  ['florida', { country: 'US', code: 'FL', id: 21 }],
  ['georgia', { country: 'US', code: 'GA', id: 23 }],
  ['hawaii', { country: 'US', code: 'HI', id: 11 }],
  ['idaho', { country: 'US', code: 'ID', id: 22 }],
  ['illinois', { country: 'US', code: 'IL', id: 35 }],
  ['indiana', { country: 'US', code: 'IN', id: 20 }],
  ['iowa', { country: 'US', code: 'IA', id: 24 }],
  ['kansas', { country: 'US', code: 'KS', id: 25 }],
  ['kentucky', { country: 'US', code: 'KY', id: 26 }],
  ['louisiana', { country: 'US', code: 'LA', id: 27 }],
  ['maine', { country: 'US', code: 'ME', id: 17 }],
  ['maryland', { country: 'US', code: 'MD', id: 39 }],
  ['massachusetts', { country: 'US', code: 'MA', id: 2 }],
  ['michigan', { country: 'US', code: 'MI', id: 29 }],
  ['minnesota', { country: 'US', code: 'MN', id: 38 }],
  ['mississippi', { country: 'US', code: 'MS', id: 37 }],
  ['missouri', { country: 'US', code: 'MO', id: 28 }],
  ['montana', { country: 'US', code: 'MT', id: 16 }],
  ['nebraska', { country: 'US', code: 'NE', id: 3 }],
  ['nevada', { country: 'US', code: 'NV', id: 50 }],
  ['new hampshire', { country: 'US', code: 'NH', id: 41 }],
  ['new jersey', { country: 'US', code: 'NJ', id: 51 }],
  ['new mexico', { country: 'US', code: 'NM', id: 9 }],
  ['new york', { country: 'US', code: 'NY', id: 48 }],
  ['north carolina', { country: 'US', code: 'NC', id: 30 }],
  ['north dakota', { country: 'US', code: 'ND', id: 13 }],
  ['ohio', { country: 'US', code: 'OH', id: 31 }],
  ['oklahoma', { country: 'US', code: 'OK', id: 12 }],
  ['oregon', { country: 'US', code: 'OR', id: 10 }],
  ['pennsylvania', { country: 'US', code: 'PA', id: 42 }],
  ['rhode island', { country: 'US', code: 'RI', id: 8 }],
  ['south carolina', { country: 'US', code: 'SC', id: 43 }],
  ['south dakota', { country: 'US', code: 'SD', id: 44 }],
  ['tennessee', { country: 'US', code: 'TN', id: 45 }],
  ['texas', { country: 'US', code: 'TX', id: 18 }],
  ['utah', { country: 'US', code: 'UT', id: 52 }],
  ['vermont', { country: 'US', code: 'VT', id: 47 }],
  ['virginia', { country: 'US', code: 'VA', id: 7 }],
  ['washington', { country: 'US', code: 'WA', id: 46 }],
  ['west virginia', { country: 'US', code: 'WV', id: 33 }],
  ['wisconsin', { country: 'US', code: 'WI', id: 32 }],
  ['wyoming', { country: 'US', code: 'WY', id: 15 }],
  ['alberta', { country: 'CA', code: 'AB', id: 6834 }],
  ['british columbia', { country: 'CA', code: 'BC', id: 7085 }],
  ['manitoba', { country: 'CA', code: 'MB', id: 7590 }],
  ['new brunswick', { country: 'CA', code: 'NB', id: 7587 }],
  ['newfoundland and labrador', { country: 'CA', code: 'NL', id: 7289 }],
  ['nova scotia', { country: 'CA', code: 'NS', id: 6853 }],
  ['northwest territories', { country: 'CA', code: 'NT', id: 9079 }],
  ['nunavut', { country: 'CA', code: 'NU', id: 13335 }],
  ['ontario', { country: 'CA', code: 'ON', id: 6883 }],
  ['prince edward island', { country: 'CA', code: 'PE', id: 9116 }],
  ['quebec', { country: 'CA', code: 'QC', id: 13336 }],
  ['saskatchewan', { country: 'CA', code: 'SK', id: 7953 }],
  ['yukon', { country: 'CA', code: 'YT', id: 13337 }],
  ['united states', { country: 'US', id: 1 }],
  ['canada', { country: 'CA', id: 6712 }],
]);

const aliases = new Map([
  ['québec', 'quebec'],
  ['dc', 'district of columbia'],
  ['d.c.', 'district of columbia'],
  ['united states of america', 'united states'],
  ['usa', 'united states'],
  ['u.s.a.', 'united states'],
]);

function regionFor(name: string) {
  const key = name.toLowerCase();
  return regions.get(aliases.get(key) ?? key);
}

function splitRegion(name: string, allowSpace: boolean) {
  const comma = name.lastIndexOf(',');
  if (comma > 0) {
    const region = regionFor(name.slice(comma + 1).trim());
    if (region) return { base: name.slice(0, comma).trim(), region };
  }
  if (!allowSpace || regionFor(name)) return;
  const words = name.split(' ');
  for (let offset = Math.max(1, words.length - 4); offset < words.length; offset++) {
    const region = regionFor(words.slice(offset).join(' '));
    if (region) return { base: words.slice(0, offset).join(' '), region };
  }
  return;
}

const alternate = new Map([
  ['saint', 'St.'],
  ['st.', 'Saint'],
  ['st', 'Saint'],
  ['mount', 'Mt.'],
  ['mt.', 'Mount'],
  ['mt', 'Mount'],
  ['fort', 'Ft.'],
  ['ft.', 'Fort'],
  ['ft', 'Fort'],
]);

/** A space alone only separates a region after a literal miss. */
export function placeVariants(q: string, miss: boolean) {
  const name = q.trim().replace(/\s+/gu, ' ');
  let suffix = splitRegion(name, miss);
  if (suffix && !suffix.region.code) {
    const inner = splitRegion(suffix.base, miss);
    if (inner?.region.country === suffix.region.country) suffix = inner;
  }
  const base = suffix?.base ?? name;
  if (!HAS_ALPHANUMERIC.test(base)) return [];
  const code = suffix ? [suffix.region.country, suffix.region.code].filter(Boolean).join(', ') : '';
  const variant = (text: string) => ({
    q: code ? `${text}, ${code}` : text,
    base: text,
    id: suffix?.region.id,
  });
  const probes = suffix ? [variant(base)] : [];
  if (miss) {
    const swapped = base
      .split(' ')
      .map((word) => alternate.get(word.toLowerCase()) ?? word)
      .join(' ');
    if (swapped !== base) probes.push(variant(swapped));
  }
  return probes;
}

export const PLACE_MISS =
  'Try a postal code such as OH or ON, or omit the state for a park spanning several states.';

/** Score and metadata belong to the original hit when the two sources overlap. */
export async function recoverPlaceName<
  T extends { id: number; name: string | null; display_name?: string | null },
>(
  q: string,
  original: { rows: T[]; total: number },
  service: INaturalistService,
  ctx: Context,
  project: (place: ProjectedPlace) => T,
) {
  const notices: string[] = [];
  let incomplete = false;
  for (const probe of placeVariants(q, original.rows.length === 0)) {
    const extra = await optionalNameLookup(ctx, (bounded) =>
      service.autocompletePlaces(probe.q, SERVED_CAPS.findPlaces, bounded),
    );
    const label = inlineText(probe.q);
    if (!extra) {
      notices.push(`Additional lookup for “${label}” was unavailable.`);
      break;
    }
    notices.push(`Also searched “${label}”.`);
    incomplete ||= extra.total > extra.places.length;
    const matches = extra.places.filter(
      (place) => probe.id === undefined || place.ancestor_place_ids.includes(probe.id),
    );
    if (!matches.length) continue;
    const byId = new Map(original.rows.map((row) => [row.id, row]));
    for (const place of matches) if (!byId.has(place.id)) byId.set(place.id, project(place));
    if (byId.size === original.rows.length) break;
    // Austin County and the city both have name "Austin". Compare the qualified entry first.
    const base = probe.base.toLowerCase();
    const exact: T[] = [];
    const related: T[] = [];
    for (const row of byId.values()) {
      const local = row.display_name?.split(',', 1)[0] ?? row.name;
      (local?.toLowerCase() === base ? exact : related).push(row);
    }
    const rows = [...exact, ...related];
    incomplete ||= original.total > original.rows.length;
    if (incomplete)
      notices.push(
        'totalCount includes only verified distinct matches. Some source rows were outside the returned lists.',
      );
    return { rows, total: rows.length, merged: true, incomplete, notice: notices.join(' ') };
  }
  if (incomplete)
    notices.push(
      'Only the first 20 additional suggestions could be checked. The total covers literal matches only.',
    );
  return { ...original, merged: false, incomplete, notice: notices.join(' ') };
}
