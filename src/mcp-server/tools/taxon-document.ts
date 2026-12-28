/**
 * @fileoverview The projected taxon profile — its output schema, its section
 * vocabulary, and its markdown block — shared by `inaturalist_get_taxon` and the
 * `inaturalist://taxa/{taxon_id}` resource so the two surfaces cannot drift apart.
 *
 * The document is the one fat record on this surface, so its sections are named
 * here once: the flat scalars are measured as a single `summary` group for
 * overflow accounting, and the five keys below them are what an agent can ask
 * for by name after an outline.
 *
 * @module mcp-server/tools/taxon-document
 */

import { z } from '@cyanheads/mcp-ts-core';
import {
  blockquote,
  inlineText,
  PhotoSchema,
  renderPhoto,
  urlText,
} from '@/mcp-server/tools/observation-record.js';
import { IUCN_CODES } from '@/services/inaturalist/vocabularies.js';

/** Heading stand-in for a taxon whose name and common name are both absent. */
const UNNAMED_TAXON = '*(taxon name not recorded)*';

export const TaxonPhotoSchema = PhotoSchema.extend({
  large_url: z
    .string()
    .optional()
    .describe('Upstream large image URL; absent when unpublished, never derived.'),
}).describe('A taxon gallery photo with the attribution and licence that must travel with it.');

export const TaxonLineageSchema = z
  .object({
    id: z.number().describe('Taxon id of this ancestor — usable as taxon_id on any tool.'),
    name: z.string().nullable().describe('Scientific name.'),
    rank: z.string().nullable().describe('Taxonomic rank, e.g. "family".'),
    common_name: z.string().nullable().describe('Preferred common name, when one is recorded.'),
  })
  .describe('One rung of the taxonomic path, outermost first.');

export const TaxonChildSchema = TaxonLineageSchema.extend({
  observations_count: z
    .number()
    .nullable()
    .describe('How many observations this child taxon has. Null when upstream published none.'),
}).describe('One immediate child taxon.');

export const ConservationStatusSchema = z
  .object({
    status: z
      .string()
      .nullable()
      .describe(
        'Authority-specific status, e.g. "Special Concern" or "G4"; distinct from the normalised csi filter.',
      ),
    authority: z.string().nullable().describe('The body that published this listing.'),
    iucn: z
      .number()
      .nullable()
      .describe(
        'IUCN-equivalent level upstream assigns this listing, whatever its authority: 0 NE, 5 DD, 10 LC, 20 NT, 30 VU, 40 EN, 50 CR, 60 EW, 70 EX. The csi filter matches on this level.',
      ),
    iucn_code: z
      .enum(IUCN_CODES)
      .nullable()
      .describe(
        'The code iucn maps to on that scale. An equivalence upstream assigns, not an IUCN assessment; the authority’s own status stays in status. Null when iucn is null or off the published scale.',
      ),
    place: z
      .string()
      .nullable()
      .describe('Place name when published. A listing with neither name nor place_id is global.'),
    place_id: z
      .int()
      .nullable()
      .describe('Exact place ID for csi searches. Null when unavailable or global.'),
    url: z.string().nullable().describe('Source page for the listing, when published.'),
  })
  .describe('One conservation listing, by authority and place.');

export const EncyclopediaSchema = z
  .object({
    wikipedia_summary: z
      .string()
      .nullable()
      .describe('Verbatim encyclopedia text, including literal HTML tags.'),
    wikipedia_url: z
      .string()
      .nullable()
      .describe('Wikipedia link with underscores for spaces in the article title.'),
  })
  .describe('The encyclopedia text and link upstream carries for the taxon.');

export const ConservationSchema = z
  .object({
    statuses: z
      .array(ConservationStatusSchema)
      .describe('Every listing upstream records, one per authority and place.'),
    global_status: ConservationStatusSchema.nullable().describe(
      'Upstream’s headline global status. Often null for a Least Concern taxon, whose global listings still appear in statuses with no place.',
    ),
  })
  .describe('Conservation listings for the taxon.');

/**
 * The projected taxon profile. `listed_taxa` — 26 KB of per-country checklist
 * membership — is dropped for `listed_taxa_count`, and the taxon record
 * duplicated inside every gallery photo goes with it.
 */
export const TaxonDocumentSchema = z.object({
  id: z.number().describe('Taxon id.'),
  name: z.string().nullable().describe('Scientific name.'),
  rank: z.string().nullable().describe('Taxonomic rank, e.g. "species".'),
  rank_level: z
    .number()
    .nullable()
    .describe('Numeric rank level — 70 kingdom, 30 family, 10 species, 5 subspecies.'),
  common_name: z.string().nullable().describe('Preferred common name, when one is recorded.'),
  iconic_taxon_name: z
    .string()
    .nullable()
    .describe('Broad organism group, e.g. "Insecta". Usable as an iconic_taxa filter value.'),
  is_active: z
    .boolean()
    .describe(
      'False for a taxon superseded by a taxonomic change; its id still resolves, and current_synonymous_taxon_ids names its successors.',
    ),
  current_synonymous_taxon_ids: z
    .array(z.number())
    .nullable()
    .describe(
      'Taxon ids that replace this taxon after a taxonomic change; pass one as taxon_id for the current taxon. Null on an active taxon, empty when an inactive taxon records no successor, and several after a split, where the caller chooses.',
    ),
  extinct: z.boolean().describe('True when the taxon is recorded as extinct.'),
  observations_count: z
    .number()
    .nullable()
    .describe('How many observations carry this taxon or a descendant of it.'),
  listed_taxa_count: z
    .number()
    .nullable()
    .describe('Number of place checklists containing this taxon.'),
  vision: z.boolean().describe('True when the taxon is covered by the upstream image classifier.'),
  taxonomy: z
    .array(TaxonLineageSchema)
    .describe('Ancestors from the root of the tree down to the taxon’s parent.'),
  children: z.array(TaxonChildSchema).describe('Immediate children of this taxon.'),
  conservation: ConservationSchema,
  photos: z.array(TaxonPhotoSchema).describe('Gallery photos, each with its own licence.'),
  encyclopedia: EncyclopediaSchema,
});

export type TaxonDocumentOutput = z.infer<typeof TaxonDocumentSchema>;

/** Only a tool call can request a name list or an establishment place. */
export const taxonExtras = {
  names: z
    .array(
      z
        .object({
          name: z.string().nullable().describe('Name as published.'),
          locale: z
            .string()
            .nullable()
            .describe('Locale code, including und for an undetermined language.'),
          lexicon: z
            .string()
            .nullable()
            .describe('Name list, including scientific-names for scientific names.'),
          is_valid: z
            .boolean()
            .nullable()
            .describe(
              'False for an unaccepted name such as a synonym or misspelling. Null when unknown.',
            ),
        })
        .describe('One published name, with unavailable fields set to null.'),
    )
    .nullable()
    .optional()
    .describe(
      'All taxon names in upstream order, only for sections including names. Null when the list is unavailable.',
    ),
  establishment: z
    .object({
      place_id: z.int().describe('Requested establishment place.'),
      place: z.string().nullable().describe('Place name on the exact listing, when supplied.'),
      means: z
        .string()
        .nullable()
        .describe(
          'Establishment at that exact place, e.g. native or introduced. Null if no exact value was returned.',
        ),
    })
    .optional()
    .describe('Listing for the requested place_id, independent of names_place_id.'),
};

/**
 * A document that may carry only some of its sections — what a `sections`
 * selection returns, and what the outline arm returns none of.
 */
export type PartialTaxonDocument = {
  [K in keyof TaxonDocumentOutput]?: TaxonDocumentOutput[K] | undefined;
};

/**
 * Input accepted by `renderTaxonDocument`: a partial taxon document plus the
 * tool-only children paging metadata `inaturalist_get_taxon` attaches whenever
 * `children` is returned. `TaxonDocumentSchema` itself stays unpaged so the
 * `inaturalist://taxa/{taxon_id}` resource contract does not change.
 */
export type TaxonDocumentRenderInput = PartialTaxonDocument &
  z.infer<z.ZodObject<typeof taxonExtras>> & {
    children_total?: number | undefined;
    next_children_offset?: number | null | undefined;
  };

/**
 * Sections an agent may name in a `sections` re-call. `summary` is virtual — it
 * covers the flat scalars at the document root rather than a nested key.
 */
export const TAXON_SECTIONS = [
  'summary',
  'taxonomy',
  'children',
  'conservation',
  'photos',
  'encyclopedia',
  'names',
] as const;

/** The document-root scalars the virtual `summary` section stands for. */
export const TAXON_SUMMARY_KEYS = [
  'id',
  'name',
  'rank',
  'rank_level',
  'common_name',
  'iconic_taxon_name',
  'is_active',
  'current_synonymous_taxon_ids',
  'extinct',
  'observations_count',
  'listed_taxa_count',
  'vision',
] as const;

/** Kept on every selection so a sliced document still identifies itself. */
export const TAXON_ALWAYS_KEEP = ['id', 'name', 'rank'] as const;

/**
 * An inactive taxon's successor ids, with the onward pointer when there is one
 * to follow. Shared by the document's scalar line and a resolve-name candidate.
 */
export function successorsText(ids: readonly number[]): string {
  return ids.length === 0
    ? 'current_synonymous_taxon_ids none recorded'
    : `current_synonymous_taxon_ids ${ids.join(', ')} (pass one as taxon_id for the current taxon)`;
}

function conservationLine(status: z.infer<typeof ConservationStatusSchema>): string {
  const place = status.place ?? (status.place_id === null ? 'global' : 'name not published');
  return [
    `status ${inlineText(status.status ?? 'not published')}`,
    `authority ${inlineText(status.authority ?? 'not published')}`,
    status.iucn === null
      ? 'iucn not published'
      : `iucn ${status.iucn} (${status.iucn_code ?? 'off the published scale'})`,
    `place ${inlineText(place)}${status.place_id === null ? '' : ` (place_id ${status.place_id})`}`,
    `url ${status.url === null ? 'none published' : urlText(status.url)}`,
  ].join(' · ');
}

/**
 * The heading for a document that carries its identity. `common_name` is in the
 * heading only when the response carries that key — a selection without
 * `summary` names the taxon by its scientific name rather than reporting a
 * common name it never asked for as absent.
 */
function taxonHeading(doc: PartialTaxonDocument): string {
  const scientific = inlineText(doc.name ?? 'name not recorded');
  if (doc.common_name === undefined) return `## ${doc.name ? scientific : UNNAMED_TAXON}`;
  const common = inlineText(doc.common_name ?? 'no common name');
  return `## ${doc.common_name || doc.name ? `${common} (${scientific})` : UNNAMED_TAXON}`;
}

/**
 * The root scalars as one line, each rendered only when the response carries
 * its key. The null-case text is reserved for a value upstream genuinely left
 * null; a field a `sections` selection left out is omitted, never shown absent.
 */
function scalarLine(doc: PartialTaxonDocument, id: number): string {
  const parts = [`id ${id}`];
  if (doc.name !== undefined) parts.push(`name ${inlineText(doc.name ?? 'name not recorded')}`);
  if (doc.common_name !== undefined) {
    parts.push(`common_name ${inlineText(doc.common_name ?? 'no common name')}`);
  }
  if (doc.rank !== undefined) parts.push(`rank ${inlineText(doc.rank ?? 'not recorded')}`);
  if (doc.rank_level !== undefined) parts.push(`rank_level ${doc.rank_level ?? 'not published'}`);
  if (doc.iconic_taxon_name !== undefined) {
    parts.push(`iconic_taxon_name ${inlineText(doc.iconic_taxon_name ?? 'none assigned')}`);
  }
  if (doc.is_active !== undefined) parts.push(`is_active ${doc.is_active}`);
  if (doc.current_synonymous_taxon_ids !== undefined) {
    parts.push(
      doc.current_synonymous_taxon_ids === null
        ? 'current_synonymous_taxon_ids not published'
        : successorsText(doc.current_synonymous_taxon_ids),
    );
  }
  if (doc.extinct !== undefined) parts.push(`extinct ${doc.extinct}`);
  if (doc.observations_count !== undefined) {
    parts.push(`observations_count ${doc.observations_count ?? 'not published'}`);
  }
  if (doc.listed_taxa_count !== undefined) {
    parts.push(`listed_taxa_count ${doc.listed_taxa_count ?? 'not published'}`);
  }
  if (doc.vision !== undefined) parts.push(`vision ${doc.vision}`);
  return parts.join(' · ');
}

/**
 * The taxon document's markdown block. Every arm renders on field presence and
 * independently, never by branching on the caller's `kind`: a sliced document
 * carries only the sections that were asked for, and the outline arm carries
 * none of them.
 */
export function renderTaxonDocument(doc: TaxonDocumentRenderInput): string[] {
  const lines: string[] = [];

  if (doc.id !== undefined) {
    lines.push(taxonHeading(doc), scalarLine(doc, doc.id));
  }

  if (doc.establishment) {
    const { place_id, place, means } = doc.establishment;
    lines.push(
      `**Establishment:** ${inlineText(means ?? 'unknown for this exact place')} · place_id ${place_id} · ${inlineText(place ?? 'place name unavailable')}`,
    );
  }

  if (doc.names !== undefined) {
    lines.push('### Names');
    if (doc.names === null) lines.push('_Names unavailable._');
    else if (doc.names.length === 0) lines.push('_No names published._');
    else {
      // Lexicons interleave upstream. Keep the source ordinal even after grouping.
      const groups = new Map<string | null, string[]>([['scientific-names', []]]);
      for (const [index, entry] of doc.names.entries()) {
        const group = groups.get(entry.lexicon) ?? [];
        group.push(
          `- Name ${index + 1} · ${inlineText(entry.name ?? 'name unavailable')} · locale ${inlineText(entry.locale ?? 'unknown')} · is_valid ${entry.is_valid ?? 'unknown'}`,
        );
        groups.set(entry.lexicon, group);
      }
      for (const [lexicon, names] of groups) {
        if (names.length === 0) continue;
        lines.push(`#### ${inlineText(lexicon ?? 'lexicon unknown')}`);
        for (const name of names) lines.push(name);
      }
    }
  }

  if (doc.taxonomy) {
    lines.push('### Taxonomy');
    lines.push(
      doc.taxonomy.length === 0
        ? '_No ancestors published._'
        : doc.taxonomy
            .map(
              (rung) =>
                `${inlineText(rung.rank ?? 'rank not recorded')} ${inlineText(rung.name ?? 'name not recorded')} (${inlineText(rung.common_name ?? 'no common name')}, id ${rung.id})`,
            )
            .join(' › '),
    );
  }

  if (doc.children) {
    lines.push('### Children');
    const pagingParts: string[] = [];
    if (doc.children_total !== undefined) pagingParts.push(`children_total ${doc.children_total}`);
    if (doc.children_total !== undefined || doc.next_children_offset !== undefined) {
      pagingParts.push(`shown ${doc.children.length}`);
    }
    if (doc.next_children_offset !== undefined) {
      pagingParts.push(`next_children_offset ${doc.next_children_offset ?? 'null'}`);
    }
    if (pagingParts.length > 0) lines.push(pagingParts.join(' · '));
    if (doc.children.length === 0) {
      lines.push(
        doc.children_total !== undefined && doc.children_total > 0
          ? `_No children in this slice (children_offset is past the end of ${doc.children_total} published ${doc.children_total === 1 ? 'child taxon' : 'child taxa'})._`
          : '_No child taxa published._',
      );
    }
    for (const child of doc.children) {
      lines.push(
        `- **${inlineText(child.common_name ?? 'no common name')}** (${inlineText(child.name ?? 'name not recorded')}) — ${inlineText(child.rank ?? 'rank not recorded')} · taxon_id ${child.id} · ${child.observations_count ?? 'observation count not published'} observations`,
      );
    }
  }

  if (doc.conservation) {
    lines.push('### Conservation');
    lines.push(
      `**Global status:** ${doc.conservation.global_status ? conservationLine(doc.conservation.global_status) : 'none published'}`,
    );
    if (doc.conservation.statuses.length === 0) lines.push('_No listings published._');
    for (const status of doc.conservation.statuses) {
      lines.push(`- ${conservationLine(status)}`);
    }
  }

  if (doc.photos) {
    lines.push('### Photos');
    if (doc.photos.length === 0) lines.push('_No gallery photos published._');
    for (const [index, photo] of doc.photos.entries()) {
      lines.push(...renderPhoto(photo, `Photo ${index + 1}`));
      lines.push(
        photo.large_url === undefined
          ? 'large_url not published'
          : urlText(photo.large_url, 'large'),
      );
    }
  }

  if (doc.encyclopedia) {
    lines.push('### Encyclopedia');
    if (doc.encyclopedia.wikipedia_summary) {
      lines.push(...blockquote(doc.encyclopedia.wikipedia_summary));
    } else {
      lines.push('_No encyclopedia summary published._');
    }
    lines.push(
      `**wikipedia_url:** ${doc.encyclopedia.wikipedia_url === null ? 'none published' : urlText(doc.encyclopedia.wikipedia_url)}`,
    );
  }

  return lines;
}
