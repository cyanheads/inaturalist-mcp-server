/**
 * @fileoverview The projected observation record — the output schema fragment
 * and the markdown block — shared by the search and by-id observation tools so
 * the two surfaces cannot drift apart.
 *
 * Everything an observation carries from a third party — `place_guess`, photo
 * attributions, identification and comment bodies — renders inside a blockquote,
 * so a reading model sees it as quoted content rather than instruction. Upstream
 * text rendered inline instead of quoted goes through {@link inlineText}; URLs
 * use {@link urlText}. Neither can end the physical line it was placed in.
 *
 * @module mcp-server/tools/observation-record
 */

import { z } from '@cyanheads/mcp-ts-core';
import { escapeMarkdownInline, markdownLink } from '@cyanheads/mcp-ts-core/utils';
import { QUALITY_GRADES } from '@/services/inaturalist/vocabularies.js';

/** Heading stand-in for an observation nobody has identified yet. */
const UNIDENTIFIED = 'Unidentified';

/** Heading stand-in for a taxon whose name and common name are both absent. */
const UNNAMED_TAXON = '*(taxon name not recorded)*';

export const PhotoSchema = z
  .object({
    square_url: z
      .string()
      .nullable()
      .describe('75px square variant, exactly as upstream published it. Null when absent.'),
    medium_url: z
      .string()
      .optional()
      .describe(
        'Medium image URL; derived from the size path if needed. Absent when no variant is available.',
      ),
    attribution: z
      .string()
      .nullable()
      .describe('Verbatim attribution; reproduce with any use of the image.'),
    license_code: z
      .string()
      .nullable()
      .describe('Photo licence code. Null means all rights reserved, independent of the record.'),
    open: z
      .boolean()
      .describe('True when served from the open-licence host at fetch time; licences can change.'),
  })
  .describe('A photo with the attribution and licence that must travel with it.');

export const SoundSchema = z
  .object({
    url: z.string().nullable().describe('Audio file URL. Null when upstream published none.'),
    attribution: z.string().nullable().describe('Attribution string, verbatim.'),
    license_code: z
      .string()
      .nullable()
      .describe('Sound licence code. Null means all rights reserved.'),
  })
  .describe('An audio recording with its attribution and licence.');

export const AnnotationSchema = z
  .object({
    attribute: z
      .string()
      .nullable()
      .describe('Attribute label, e.g. "Life Stage"; null for an unknown id.'),
    value: z.string().nullable().describe('Value label, e.g. "Larva"; null for an unknown id.'),
    attribute_id: z.number().describe('Attribute id, usable as term_id on the search tools.'),
    value_id: z.number().describe('Value id, usable as term_value_id on the search tools.'),
    by: z.string().nullable().describe('Login of the member who added the annotation.'),
    vote_score: z
      .number()
      .nullable()
      .describe(
        'Community vote score. Negative scores are voted down and excluded by positive annotation filters. A tie still qualifies. Null means unknown.',
      ),
  })
  .describe('One decoded annotation on the record.');

export const TaxonSummarySchema = z.object({
  id: z.number().describe('Taxon id — the identifier every taxon-scoped filter takes.'),
  name: z.string().nullable().describe('Scientific name.'),
  rank: z.string().nullable().describe('Taxonomic rank, e.g. "species".'),
  common_name: z.string().nullable().describe('Preferred common name, when one is recorded.'),
  iconic_taxon_name: z
    .string()
    .nullable()
    .describe('Broad organism group, e.g. "Insecta". Usable as an iconic_taxa filter value.'),
});

export const IdentificationTaxonSchema = TaxonSummarySchema.extend({
  is_active: z
    .boolean()
    .nullable()
    .describe(
      'Whether the proposed taxon is currently active in iNaturalist taxonomy; false on a retired taxon, null when omitted.',
    ),
});

export const TaxonChangeSchema = z
  .object({
    id: z.number().describe('Taxon change id.'),
    type: z
      .string()
      .nullable()
      .describe(
        'Taxon change kind, e.g. "TaxonSwap", "TaxonSplit", "TaxonMerge". Null when omitted.',
      ),
  })
  .describe('Taxonomic change that generated this identification.');

export const IdentificationSchema = z
  .object({
    id: z.number().describe('Identification id.'),
    taxon: IdentificationTaxonSchema.nullable().describe('Taxon this identification proposes.'),
    taxon_change: TaxonChangeSchema.nullable().describe(
      'Taxonomic change (such as a TaxonSwap or TaxonSplit) that generated this identification, or null for a user-entered identification.',
    ),
    by: z.string().nullable().describe('Login of the identifier.'),
    current: z
      .boolean()
      .describe(
        'True when this is the identifier’s current identification on the record; false when withdrawn or replaced after a taxon change.',
      ),
    category: z
      .string()
      .nullable()
      .describe(
        'How this identification moved the thread: improving, supporting, leading, or maverick.',
      ),
    disagreement: z
      .boolean()
      .nullable()
      .describe('True when the identifier explicitly disagreed with the preceding taxon.'),
    from_vision: z
      .boolean()
      .describe('True when the identification came from the upstream image classifier.'),
    body: z.string().nullable().describe('Free-text note written by the identifier.'),
    created_at: z.string().nullable().describe('When the identification was added, ISO 8601.'),
    hidden: z
      .boolean()
      .optional()
      .describe(
        'True when a moderator hid this identification; it keeps its place in the thread. Absent when upstream sent no flag.',
      ),
  })
  .describe('One identification in the community thread.');

export const CommentSchema = z
  .object({
    id: z.number().describe('Comment id.'),
    by: z.string().nullable().describe('Login of the commenter.'),
    body: z.string().nullable().describe('Free-text comment body.'),
    created_at: z.string().nullable().describe('When the comment was posted, ISO 8601.'),
    hidden: z
      .boolean()
      .optional()
      .describe(
        'True when a moderator hid this comment; it keeps its place in the list. Absent when upstream sent no flag.',
      ),
  })
  .describe('One discussion comment on the record.');

export const ObservationFieldSchema = z
  .object({
    name: z.string().nullable().describe('Verbatim field name, e.g. "Habitat_Description".'),
    value: z
      .string()
      .describe('The value filled in, verbatim. On a taxon field it is usually a taxon id.'),
    datatype: z
      .string()
      .nullable()
      .describe(
        'Field type as upstream names it, e.g. text, numeric, taxon, date. Null when upstream sent none.',
      ),
    taxon: TaxonSummarySchema.optional().describe(
      'The taxon a taxon-type value names, when upstream resolved one; its id works with inaturalist_get_taxon and taxon_id filters. Absent for free text, such as a typed species name.',
    ),
  })
  .describe('One filled observation field.');

export const OutlinkSchema = z
  .object({
    source: z
      .string()
      .nullable()
      .describe('External database name, verbatim, e.g. "GBIF". Null when upstream sent none.'),
    url: z
      .string()
      .nullable()
      .describe('The record’s page in that database, verbatim. Null when upstream sent none.'),
  })
  .describe('One external database holding a copy of this record.');

export const CoordinateSchema = z.object({
  lat: z.number().describe('Latitude in decimal degrees.'),
  lng: z.number().describe('Longitude in decimal degrees.'),
  accuracy_m: z
    .number()
    .nullable()
    .describe(
      'Public accuracy radius, metres. An obscured point is a locality, not a sighting position.',
    ),
});

/**
 * The full projected observation. Search derives its reachable fields from this
 * definition; detail tools and JSON resources retain every presence-based arm.
 */
export const ObservationSchema = z
  .object({
    id: z.number().describe('Observation id. Also the cursor value for deep pagination.'),
    uuid: z.string().nullable().describe('Stable UUID, independent of the id sequence.'),
    url: z.string().nullable().describe('Canonical iNaturalist page for the record.'),
    observed_on: z
      .string()
      .nullable()
      .describe('Observation date, YYYY-MM-DD. Null when the observer recorded no date.'),
    observed_at: z.string().nullable().describe('Observation timestamp with offset, ISO 8601.'),
    created_at: z
      .string()
      .nullable()
      .describe('Record creation timestamp, verbatim from upstream. Null when absent.'),
    updated_at: z
      .string()
      .nullable()
      .describe('Record update timestamp, verbatim from upstream. Null when absent.'),
    taxon: TaxonSummarySchema.extend({
      native: z
        .boolean()
        .nullable()
        .describe('Native flag at the observation location. Null when unavailable.'),
      introduced: z
        .boolean()
        .nullable()
        .describe('Introduced flag at the observation location. Null when unavailable.'),
      endemic: z
        .boolean()
        .nullable()
        .describe('Endemic flag at the observation location. Null when unavailable.'),
      threatened: z
        .boolean()
        .nullable()
        .describe('Threatened flag at the observation location. Null when unavailable.'),
    })
      .nullable()
      .describe(
        'Current identification. Null when nobody has identified the record. A false flag establishes no opposite status.',
      ),
    place_guess: z
      .string()
      .nullable()
      .describe('Locality text written by the observer. Third-party free text.'),
    species_guess: z
      .string()
      .nullable()
      .describe(
        'Observer’s label for the organism. It can differ from the assigned taxon. Null when unavailable.',
      ),
    tags: z
      .array(z.string().describe('One observer tag.'))
      .nullable()
      .describe(
        'Observer’s tags in order, searchable with search_on "tags". Null when unavailable.',
      ),
    faves_count: z
      .number()
      .nullable()
      .describe(
        'Faves used by order_by "votes", independent of identification and data-quality votes. Null when unavailable.',
      ),
    coordinate: CoordinateSchema.nullable().describe(
      'Public coordinate. Null when the record carries none.',
    ),
    obscured: z
      .boolean()
      .describe('True when the true coordinate is withheld; the public point is a locality.'),
    geoprivacy: z
      .string()
      .nullable()
      .describe('Observer-set coordinate privacy: obscured, obscured_private, open, or private.'),
    taxon_geoprivacy: z
      .string()
      .nullable()
      .describe(
        'Coordinate privacy applied automatically for a threatened taxon. Same vocabulary.',
      ),
    quality_grade: z
      .enum(QUALITY_GRADES)
      .describe(
        'Upstream grade of research, needs_id, or casual. Data-quality votes in inaturalist_get_observation quality_metrics can help explain a casual grade.',
      ),
    license_code: z
      .string()
      .nullable()
      .describe('Licence of the observation record itself. Null means all rights reserved.'),
    captive: z
      .boolean()
      .describe('True for a zoo animal, a garden planting, or other cultivation.'),
    photo: PhotoSchema.nullable().describe('First photo on the record. Null when there are none.'),
    photo_count: z.number().describe('Photo count; include "photos" for every photo.'),
    sound_count: z.number().describe('How many audio recordings the record carries.'),
    observer: z.string().nullable().describe('Observer login.'),
    identifications_count: z
      .number()
      .describe(
        'Tally against the community taxon: agreements + disagreements. agreements omits the observer’s matching identification, whereas disagreements can include an observer’s conflicting identification; neutral and withdrawn identifications are excluded. Thread size is identifications_total on inaturalist_get_observation.',
      ),
    agreements: z
      .number()
      .describe('How many identifications currently agree with the community taxon.'),
    disagreements: z
      .number()
      .describe('How many identifications currently disagree with the community taxon.'),
    comments_count: z
      .number()
      .int()
      .nonnegative()
      .nullable()
      .describe(
        'Upstream total comment count on the record, including hidden comments; null when omitted. Pass include: ["comments"] to inaturalist_get_observation to read the discussion.',
      ),
    community_taxon_id: z
      .number()
      .nullable()
      .describe('Consensus taxon id. Differs from taxon.id while a thread is contested.'),
    outlinks: z
      .array(OutlinkSchema)
      .optional()
      .describe(
        'External copies of the record in upstream order, e.g. its GBIF occurrence for citation; empty when none. GBIF links appear only on research-grade CC0, CC BY, or CC BY-NC records once exported.',
      ),
    photos: z
      .array(PhotoSchema)
      .optional()
      .describe('Every photo on the record. Present when "photos" was included.'),
    annotations: z
      .array(AnnotationSchema)
      .optional()
      .describe('Decoded annotations. Present when "annotations" was included.'),
    sounds: z
      .array(SoundSchema)
      .optional()
      .describe('Audio recordings. Present when "sounds" was included.'),
    place_ids: z
      .array(z.number())
      .optional()
      .describe(
        'Upstream public containing place IDs when "place_ids" was included; empty when the record carries no public location. Pass these IDs as place_id to inaturalist_find_places for exact matches. When resolving a numeric place_id with inaturalist_resolve_name (type: "place"), select the candidate whose id equals that place_id, because short numeric queries also match place names containing the number.',
      ),
    quality_metrics: z
      .array(
        z
          .object({
            metric: z.string().describe('Upstream data-quality criterion.'),
            agree: z.int().nonnegative().describe('Votes in agreement.'),
            disagree: z.int().nonnegative().describe('Votes in disagreement.'),
          })
          .describe('Vote counts for one data-quality criterion.'),
      )
      .nullable()
      .optional()
      .describe(
        'Community votes by criterion in first-seen order, independent of thread pagination. Empty means no votes. Null means unavailable.',
      ),
    identifications: z
      .array(IdentificationSchema)
      .optional()
      .describe(
        'Requested identification thread sorted by ascending id, which is creation order: the page from array_offset, at most each record’s share of array_limit. The resource keeps the first 40.',
      ),
    identifications_total: z
      .number()
      .optional()
      .describe('Whole thread size, the same on every page; present with "identifications".'),
    identifications_shown: z
      .number()
      .optional()
      .describe(
        'Identification entries on this page; below identifications_total when the page holds part of the thread.',
      ),
    identifications_hidden: z
      .number()
      .optional()
      .describe(
        'Hidden identifications in the whole thread, the same on every page; present with "identifications". Hidden entries are kept and counted in identifications_total.',
      ),
    comments: z
      .array(CommentSchema)
      .optional()
      .describe(
        'Requested comments sorted by ascending id, which is posting order, paged like identifications.',
      ),
    comments_total: z
      .number()
      .optional()
      .describe('Whole comment count, the same on every page; present with "comments".'),
    comments_shown: z
      .number()
      .optional()
      .describe(
        'Comment entries on this page; below comments_total when the page holds part of them.',
      ),
    comments_hidden: z
      .number()
      .optional()
      .describe(
        'Hidden comments among all comments, the same on every page; present with "comments". Hidden entries are kept and counted in comments_total.',
      ),
    community_taxon: TaxonSummarySchema.nullable()
      .optional()
      .describe('Resolved consensus taxon on detail records; null without consensus.'),
    identification_disagreements_count: z
      .number()
      .optional()
      .describe('Upstream disagreement count on detail records.'),
    description: z
      .string()
      .nullable()
      .optional()
      .describe(
        'Verbatim observer note on detail records; null when none was written, distinct from an empty string.',
      ),
    observation_fields: z
      .array(ObservationFieldSchema)
      .optional()
      .describe(
        'Filled fields on detail records, verbatim; blanks omitted, then sorted by ascending field-value id and paged like identifications.',
      ),
    observation_fields_total: z
      .number()
      .optional()
      .describe('Whole filled field count on detail records, the same on every page.'),
    observation_fields_shown: z
      .number()
      .optional()
      .describe(
        'Filled fields on this page; below observation_fields_total when the page holds part of them.',
      ),
  })
  .describe('One projected observation record.');

/** Search emits the shared record and media expansions, without detail/thread arms. */
export const SearchObservationSchema = ObservationSchema.omit({
  quality_metrics: true,
  identifications: true,
  identifications_total: true,
  identifications_shown: true,
  identifications_hidden: true,
  comments: true,
  comments_total: true,
  comments_shown: true,
  comments_hidden: true,
  community_taxon: true,
  identification_disagreements_count: true,
  description: true,
  observation_fields: true,
  observation_fields_total: true,
  observation_fields_shown: true,
}).describe('One complete projected search record, with requested media expansions.');

export type ObservationOutput = z.infer<typeof ObservationSchema>;
type TaxonSummaryOutput = z.infer<typeof TaxonSummarySchema>;
type IdentificationTaxonOutput = z.infer<typeof IdentificationTaxonSchema>;
type TaxonChangeOutput = z.infer<typeof TaxonChangeSchema>;
type PhotoOutput = z.infer<typeof PhotoSchema>;

/**
 * Encodes literal text for a single physical Markdown line, retaining CR/LF as
 * character references, including vertical tabs that a blank quoted line loses.
 * NUL-containing values use a labeled JSON string literal because CommonMark
 * cannot represent NUL directly. Do not wrap this in a code span.
 */
export function inlineText(text: string): string {
  const literal = text.includes('\u0000') ? `JSON string literal: ${JSON.stringify(text)}` : text;
  return literal
    .split(/([\r\n])/)
    .map((segment) =>
      segment === '\r'
        ? '&#13;'
        : segment === '\n'
          ? '&#10;'
          : escapeMarkdownInline(segment).replaceAll('\u000b', '&#11;'),
    )
    .join('');
}

/** True when a value cannot sit inside one Markdown link on one physical line. */
function breaksLink(text: string): boolean {
  return text.includes('\r') || text.includes('\n') || text.includes('\u0000');
}

/**
 * Link a URL under `label` (the URL itself by default) without normalizing
 * either; a pair that cannot form a single-line link stays literal text.
 */
export function urlText(url: string, label = url): string {
  if (!breaksLink(url) && !breaksLink(label)) return markdownLink(label, url);
  return label === url ? inlineText(url) : `${inlineText(label)} (${inlineText(url)})`;
}

/** A null licence is a fact about the record, so it renders in words rather than as a blank. */
export function licenceLabel(code: string | null): string {
  return inlineText(code ?? 'All rights reserved');
}

/** Quotes third-party text so a reading model treats it as content, not instruction. */
export function blockquote(text: string): string[] {
  const encoded = text.includes('\u0000')
    ? inlineText(text)
    : text
        .split('\r')
        .map((segment) => escapeMarkdownInline(segment).replaceAll('\u000b', '&#11;'))
        .join('&#13;');
  return encoded.split('\n').map((line) => `> ${line}`);
}

/** Search may omit flags that are required booleans on the thread surface. */
export const SearchIdentificationSchema = IdentificationSchema.extend({
  current: IdentificationSchema.shape.current
    .nullable()
    .describe(
      'Whether the proposal is current (false covers withdrawals and proposals replaced after a taxon change), or null if unavailable.',
    ),
  from_vision: IdentificationSchema.shape.from_vision
    .nullable()
    .describe('Whether the proposal came from image recognition, or null if unavailable.'),
  own_observation: z
    .boolean()
    .nullable()
    .describe(
      'True when the identifier is also the observer of the sighting, false otherwise, or null if unavailable.',
    ),
  observation: z
    .object({
      id: z.number().describe('Observation ID for inaturalist_get_observation.'),
      taxon: TaxonSummarySchema.nullable().describe('Taxon assigned to the observation.'),
      quality_grade: z.string().nullable().describe('Observation quality grade.'),
      observed_on: z
        .string()
        .nullable()
        .describe('Observation date, YYYY-MM-DD. Null when not recorded or unavailable.'),
      observer: z
        .string()
        .nullable()
        .describe('Observer login. Null when not published or unavailable.'),
      place_guess: z
        .string()
        .nullable()
        .describe(
          'Locality text written by the observer. Third-party free text; null when absent.',
        ),
    })
    .nullable()
    .describe('Associated observation, or null if unavailable.'),
});

function taxonChangeLabel(change: TaxonChangeOutput | null): string {
  if (!change) return 'none';
  return `${inlineText(change.type ?? 'type not recorded')} #${change.id}`;
}

function identificationTaxonLine(taxon: IdentificationTaxonOutput): string {
  const status =
    taxon.is_active === false
      ? 'inactive taxon (is_active: false)'
      : taxon.is_active === true
        ? 'is_active: true'
        : 'is_active: not recorded';
  return `${taxonLine(taxon, 'name unavailable')} · ${status}`;
}

/** Render the proposal and quote its complete note independently of the assigned taxon. */
export function renderIdentification(
  identification: z.infer<typeof IdentificationSchema> | z.infer<typeof SearchIdentificationSchema>,
): string[] {
  const lines: string[] = [];
  const taxon = identification.taxon
    ? identificationTaxonLine(identification.taxon)
    : 'no taxon on this identification';
  const flags = [
    inlineText(identification.category ?? 'category not recorded'),
    `disagreement: ${identification.disagreement ?? 'not recorded'}`,
    `from image classifier: ${identification.from_vision ?? 'not recorded'}`,
    `taxon_change: ${taxonChangeLabel(identification.taxon_change)}`,
    ...('own_observation' in identification
      ? [`own_observation: ${identification.own_observation ?? 'not recorded'}`]
      : []),
    `current: ${identification.current ?? 'not recorded'}`,
    ...(identification.hidden === undefined ? [] : [`hidden: ${identification.hidden}`]),
    `id ${identification.id}`,
    inlineText(identification.created_at ?? 'no timestamp'),
  ];
  lines.push(
    `- **${inlineText(identification.by ?? 'unknown identifier')}** → ${taxon} — ${flags.join(' · ')}`,
  );
  if (identification.body) lines.push(...blockquote(identification.body));
  else if ('observation' in identification)
    lines.push(identification.body === '' ? 'Empty note.' : 'No note recorded.');
  return lines;
}

/** Render every field of a projected taxon summary. */
export function taxonLine(taxon: TaxonSummaryOutput, missingName = 'name not recorded'): string {
  const common = inlineText(taxon.common_name ?? 'no common name');
  const scientific = inlineText(taxon.name ?? missingName);
  const rank = inlineText(taxon.rank ?? 'rank not recorded');
  const iconic = inlineText(taxon.iconic_taxon_name ?? 'no iconic group');
  return `${common} (${scientific}) · taxon_id ${taxon.id} · ${rank} · ${iconic}`;
}

export function renderPhoto(photo: PhotoOutput, label: string): string[] {
  const links: string[] = [];
  if (photo.medium_url !== undefined) {
    links.push(urlText(photo.medium_url, 'medium'));
    links.push(
      photo.square_url === null ? 'square_url not published' : urlText(photo.square_url, 'square'),
    );
  } else if (photo.square_url !== null) {
    links.push(urlText(photo.square_url, 'square'));
  } else {
    links.push('no image URL published');
  }
  const lines = [
    `**${label}:** ${links.join(' · ')} · ${licenceLabel(photo.license_code)} · ${photo.open ? 'open licence' : 'licence not open'}`,
  ];
  if (photo.attribution) lines.push(...blockquote(photo.attribution));
  else lines.push('_No attribution string published._');
  return lines;
}

/**
 * The heading of a capped array's block. The by-id tool reports which entries
 * of the array, sorted by ascending id, the page at `arrayOffset` kept against
 * the array's whole size; a search record carries neither count and keeps the
 * bare heading.
 */
function cappedHeading(
  label: string,
  shown: number | undefined,
  total: number | undefined,
  arrayOffset: number,
): string {
  if (shown === undefined && total === undefined) return `### ${label}`;
  if (shown === undefined) return `### ${label} — ${total} total`;
  if (total === undefined) return `### ${label} — ${shown} shown`;
  if (shown === total) return `### ${label} — ${shown} of ${total} shown`;
  if (shown === 0)
    return `### ${label} — 0 of ${total} shown, array_offset ${arrayOffset} is past the last entry`;
  return `### ${label} — ${shown} of ${total} shown: entries ${arrayOffset + 1}–${arrayOffset + shown} by ascending id`;
}

function observationHeading(observation: ObservationOutput): string {
  const taxon = observation.taxon;
  if (!taxon) return UNIDENTIFIED;
  if (taxon.common_name && taxon.name) {
    return `${inlineText(taxon.common_name)} (${inlineText(taxon.name)})`;
  }
  const single = taxon.common_name ?? taxon.name;
  return single === null ? UNNAMED_TAXON : inlineText(single);
}

/**
 * The per-observation markdown block. Every terminal field of
 * {@link ObservationSchema} is rendered here, including the presence-based
 * expansion arms, so both tools satisfy format parity from one place.
 * `arrayOffset` is the by-id page the capped arrays start at, which their
 * headings name.
 */
export function renderObservation(observation: ObservationOutput, arrayOffset = 0): string[] {
  const lines: string[] = [`## ${observationHeading(observation)}`];

  lines.push(
    `**id** ${observation.id} · **uuid** ${inlineText(observation.uuid ?? 'not published')} · ${observation.url === null ? 'no page URL published' : urlText(observation.url)}`,
  );
  if (observation.outlinks !== undefined) {
    const links = observation.outlinks.map(({ source, url }) => {
      const label = source ?? 'source not recorded';
      return url === null ? `${inlineText(label)} (no URL published)` : urlText(url, label);
    });
    lines.push(`**Outlinks:** ${links.length === 0 ? 'none' : links.join(' · ')}`);
  }
  if (observation.taxon) {
    const { native, introduced, endemic, threatened } = observation.taxon;
    lines.push(
      `**Identified as:** ${taxonLine(observation.taxon)}`,
      `**Location flags:** native ${native ?? 'unknown'} · introduced ${introduced ?? 'unknown'} · endemic ${endemic ?? 'unknown'} · threatened ${threatened ?? 'unknown'}`,
    );
  }
  lines.push(
    `**Observed:** ${inlineText(observation.observed_on ?? 'date not recorded')} · ${inlineText(observation.observed_at ?? 'no timestamp recorded')}`,
    `**created_at:** ${inlineText(observation.created_at ?? 'null')} · **updated_at:** ${inlineText(observation.updated_at ?? 'null')}`,
  );

  const coordinate = observation.coordinate;
  if (coordinate) {
    const accuracy =
      coordinate.accuracy_m === null ? 'accuracy not recorded' : `±${coordinate.accuracy_m} m`;
    lines.push(
      observation.obscured
        ? `**Location:** obscured locality — accurate to ${accuracy} (obscured: true). Centre ${coordinate.lat}, ${coordinate.lng} is a locality, not a sighting position.`
        : `**Location:** ${coordinate.lat}, ${coordinate.lng} (${accuracy}) · obscured: false`,
    );
  } else {
    lines.push(`**Location:** no public coordinate · obscured: ${observation.obscured}`);
  }
  lines.push(`**Faves:** ${observation.faves_count ?? 'unknown'}`);
  const guess = observation.species_guess;
  if (guess) lines.push('**Species guess:**', `> ${inlineText(guess)}`, '');
  else lines.push(`**Species guess:** ${guess === null ? 'unknown' : 'empty string'}`);
  if (observation.tags?.length) {
    for (const [index, tag] of observation.tags.entries()) {
      const label = `**Tag ${index + 1}:**`;
      if (tag) lines.push(label, `> ${inlineText(tag)}`, '');
      else lines.push(`${label} empty string`);
    }
  } else {
    lines.push(`**Tags:** ${observation.tags === null ? 'unknown' : 'none'}`);
  }
  if (observation.place_guess) {
    lines.push('**Observer’s locality text:**');
    lines.push(...blockquote(observation.place_guess));
  }
  if (observation.place_ids !== undefined) {
    lines.push(
      `**Place IDs:** ${observation.place_ids.length === 0 ? 'none' : observation.place_ids.join(', ')}`,
    );
  }

  lines.push(
    `**Status:** ${observation.quality_grade} · captive: ${observation.captive} · geoprivacy ${inlineText(observation.geoprivacy ?? 'not set')} · taxon_geoprivacy ${inlineText(observation.taxon_geoprivacy ?? 'not set')} · ${licenceLabel(observation.license_code)}`,
  );
  const votes = observation.quality_metrics;
  if (votes !== undefined) {
    const summary = votes
      ?.map(
        ({ metric, agree, disagree }) =>
          `${inlineText(metric)} ${agree} agree / ${disagree} disagree`,
      )
      .join(' · ');
    lines.push(`**Data-quality votes:** ${votes === null ? 'unavailable' : summary || 'none'}`);
  }
  lines.push(
    `**Identifications:** ${observation.identifications_count} agreeing or disagreeing with the community taxon (${observation.agreements} agree · ${observation.disagreements} disagree) — upstream’s tally, not the thread size · community_taxon_id ${observation.community_taxon_id ?? 'none yet'}`,
  );
  lines.push(`**Comments:** ${observation.comments_count ?? 'not published'}`);
  lines.push(
    `**Observer:** ${inlineText(observation.observer ?? 'login not published')} · ${observation.photo_count} photos · ${observation.sound_count} sounds`,
  );

  if (observation.photo) lines.push(...renderPhoto(observation.photo, 'Photo'));

  if (
    observation.community_taxon !== undefined ||
    observation.identification_disagreements_count !== undefined
  ) {
    const consensus = observation.community_taxon
      ? taxonLine(observation.community_taxon)
      : 'no consensus taxon yet';
    lines.push(
      `**Community consensus:** ${consensus} · ${observation.identification_disagreements_count ?? 0} disagreements`,
    );
  }

  if (observation.description !== undefined) {
    if (observation.description === null) lines.push('**Observer’s description:** no description');
    else if (observation.description === '') lines.push('**Observer’s description:** empty string');
    else {
      lines.push('**Observer’s description:**');
      lines.push(...blockquote(observation.description));
    }
  }

  if (observation.photos !== undefined) {
    lines.push('### Photos');
    if (observation.photos.length === 0) lines.push('_none_');
    for (const [index, photo] of observation.photos.entries()) {
      lines.push(...renderPhoto(photo, `Photo ${index + 1}`));
    }
  }

  if (observation.annotations !== undefined) {
    lines.push('### Annotations');
    if (observation.annotations.length === 0) lines.push('_none_');
    for (const annotation of observation.annotations) {
      const score = annotation.vote_score;
      const status =
        score !== null && score < 0 ? ' (voted down, ignored by positive annotation filters)' : '';
      lines.push(
        `- **${inlineText(annotation.attribute ?? 'undecoded attribute')}** = ${inlineText(annotation.value ?? 'undecoded value')} (term_id ${annotation.attribute_id}, term_value_id ${annotation.value_id}) — by ${inlineText(annotation.by ?? 'unknown')} · vote score ${score ?? 'unknown'}${status}`,
      );
    }
  }

  if (
    observation.observation_fields !== undefined ||
    observation.observation_fields_shown !== undefined ||
    observation.observation_fields_total !== undefined
  ) {
    lines.push(
      cappedHeading(
        'Observation fields',
        observation.observation_fields_shown,
        observation.observation_fields_total,
        arrayOffset,
      ),
    );
    if (observation.observation_fields?.length === 0) lines.push('_none_');
    for (const field of observation.observation_fields ?? []) {
      const taxon = field.taxon ? ` — ${taxonLine(field.taxon)}` : '';
      lines.push(
        `- **${inlineText(field.name ?? 'unnamed field')}** (${inlineText(field.datatype ?? 'datatype not recorded')}): ${inlineText(field.value)}${taxon}`,
      );
    }
  }

  if (observation.sounds !== undefined) {
    lines.push('### Sounds');
    if (observation.sounds.length === 0) lines.push('_none_');
    for (const sound of observation.sounds) {
      lines.push(
        `- ${sound.url === null ? 'no audio URL published' : urlText(sound.url, 'audio')} — ${licenceLabel(sound.license_code)}`,
      );
      if (sound.attribution) lines.push(...blockquote(sound.attribution));
    }
  }

  const { identifications, comments } = observation;
  if (
    identifications &&
    (identifications.length > 0 || observation.identifications_total !== undefined)
  ) {
    lines.push(
      cappedHeading(
        'Identification thread',
        observation.identifications_shown,
        observation.identifications_total,
        arrayOffset,
      ),
    );
    if (observation.identifications_hidden !== undefined)
      lines.push(
        `**identifications_hidden:** ${observation.identifications_hidden} — hidden entries across the whole thread, the same on every page`,
      );
    for (const identification of identifications) {
      lines.push(...renderIdentification(identification));
    }
  }

  if (comments && (comments.length > 0 || observation.comments_total !== undefined)) {
    lines.push(
      cappedHeading(
        'Comments',
        observation.comments_shown,
        observation.comments_total,
        arrayOffset,
      ),
    );
    if (observation.comments_hidden !== undefined)
      lines.push(
        `**comments_hidden:** ${observation.comments_hidden} — hidden entries across all comments, the same on every page`,
      );
    for (const comment of comments) {
      const hidden = comment.hidden === undefined ? '' : ` · hidden: ${comment.hidden}`;
      lines.push(
        `- **${inlineText(comment.by ?? 'unknown')}** · id ${comment.id} · ${inlineText(comment.created_at ?? 'no timestamp')}${hidden}`,
      );
      if (comment.body) lines.push(...blockquote(comment.body));
    }
  }

  return lines;
}
