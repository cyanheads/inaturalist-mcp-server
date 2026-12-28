/**
 * @fileoverview Pure projections from iNaturalist's raw payloads down to the
 * records this server returns. Upstream responses cannot be trimmed at the
 * source — `fields=` is accepted and ignored — so every byte is fetched and
 * projected here.
 * @module services/inaturalist/projections
 */

import type {
  AnnotationSeries,
  BoundingBox,
  ConservationStatus,
  ControlledTerm,
  Coordinate,
  HistogramBucket,
  IdentificationTaxon,
  LeaderboardEntry,
  LeaderboardKind,
  ObservationExpansion,
  ObservedUsage,
  ProjectedAnnotation,
  ProjectedComment,
  ProjectedIdentification,
  ProjectedObservation,
  ProjectedObservationField,
  ProjectedPhoto,
  ProjectedPlace,
  ProjectedSound,
  ProjectedTaxonDocument,
  ProjectedTaxonPhoto,
  QualityMetric,
  RawAnnotation,
  RawComment,
  RawConservationStatus,
  RawControlledTerm,
  RawGeoJsonPolygon,
  RawHistogram,
  RawIdentification,
  RawLeaderboardEntry,
  RawObservation,
  RawObservationFieldValue,
  RawPhoto,
  RawPlace,
  RawPopularFieldValue,
  RawSound,
  RawTaxon,
  RawTaxonChange,
  RawTaxonCount,
  RawTaxonDocument,
  ResolvedCandidate,
  SimilarSpecies,
  SpeciesCount,
  TaxonChange,
  TaxonChild,
  TaxonLineage,
  TaxonRecord,
  TaxonSummary,
} from './types.js';
import { iucnCode, toQualityGrade } from './vocabularies.js';

/**
 * The host the upstream spec names for openly-licensed media. Any other host —
 * including one this server does not recognize — resolves to `open: false`,
 * because not recognizing a host is not evidence that a photo is open.
 */
const OPEN_MEDIA_HOST = 'inaturalist-open-data.s3.amazonaws.com';

/** Size qualifiers the spec documents for a photo path's last segment. */
const PHOTO_SIZE_SEGMENT = /^(?:original|large|medium|small|thumb|square)\.[A-Za-z0-9]+$/;

/** Decoded annotation vocabulary, keyed `"<attributeId>|<valueId>"`. */
export type ControlledTermIndex = {
  attributes: ReadonlyMap<number, string | null>;
  values: ReadonlyMap<string, string | null>;
};

/**
 * Splits the `"lat,lng"` string upstream uses for a coordinate, pairing it with
 * the public accuracy radius. Returns `null` when the observation carries no
 * public coordinate, which is a fact about the record rather than a parse
 * failure — an obscured observation still reports a locality and its radius.
 */
export function parseLocation(
  location: string | null | undefined,
  accuracyMetres: number | null | undefined,
): Coordinate | null {
  if (typeof location !== 'string') return null;
  const [rawLat, rawLng, ...rest] = location.split(',');
  if (rest.length > 0 || rawLat === undefined || rawLng === undefined) return null;
  const lat = Number(rawLat);
  const lng = Number(rawLng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { lat, lng, accuracy_m: typeof accuracyMetres === 'number' ? accuracyMetres : null };
}

/**
 * Reduces a place's five-point bounding polygon to its corner pair by taking the
 * min and max of the coordinates upstream holds.
 *
 * The result is relayed as computed and never repaired: a place crossing the
 * antimeridian genuinely has a degenerate box upstream, and correcting it here
 * would assert a boundary iNaturalist does not hold.
 */
export function bboxFromPolygon(geojson: RawGeoJsonPolygon | null | undefined): BoundingBox | null {
  const rings = geojson?.coordinates;
  if (!Array.isArray(rings)) return null;

  let swlat = Number.POSITIVE_INFINITY;
  let swlng = Number.POSITIVE_INFINITY;
  let nelat = Number.NEGATIVE_INFINITY;
  let nelng = Number.NEGATIVE_INFINITY;
  let seen = false;

  for (const ring of rings) {
    if (!Array.isArray(ring)) continue;
    for (const point of ring) {
      if (!Array.isArray(point)) continue;
      const [lng, lat] = point;
      if (typeof lng !== 'number' || typeof lat !== 'number') continue;
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
      swlat = Math.min(swlat, lat);
      swlng = Math.min(swlng, lng);
      nelat = Math.max(nelat, lat);
      nelng = Math.max(nelng, lng);
      seen = true;
    }
  }

  return seen ? { swlat, swlng, nelat, nelng } : null;
}

/** True when a media URL is served from the host the spec reserves for open licences. */
function isOpenMediaHost(url: string | null | undefined): boolean {
  if (typeof url !== 'string') return false;
  try {
    return new URL(url).hostname === OPEN_MEDIA_HOST;
  } catch {
    return false;
  }
}

/**
 * Swaps the size qualifier in a photo URL's last path segment — the substitution
 * the spec documents, with every variant sharing the source extension. A segment
 * that does not match the documented shape yields nothing rather than a guess.
 */
function deriveSizeVariant(url: string | null | undefined, size: string): string | undefined {
  if (typeof url !== 'string') return;
  const cut = url.lastIndexOf('/');
  if (cut === -1) return;
  const segment = url.slice(cut + 1);
  if (!PHOTO_SIZE_SEGMENT.test(segment)) return;
  const dot = segment.lastIndexOf('.');
  return `${url.slice(0, cut + 1)}${size}${segment.slice(dot)}`;
}

/**
 * Projects one photo. `attribution` and `license_code` are relayed verbatim — a
 * null licence means all rights reserved, which is a fact about the record and
 * is never coerced to a string. `medium_url` is used as upstream supplies it
 * (the taxon endpoints publish every variant) and derived only otherwise.
 */
export function projectPhoto(raw: RawPhoto | null | undefined): ProjectedPhoto | null {
  if (!raw) return null;
  const square = raw.square_url ?? raw.url ?? null;
  const medium = raw.medium_url ?? deriveSizeVariant(square, 'medium');
  return {
    square_url: square,
    ...(medium ? { medium_url: medium } : {}),
    attribution: raw.attribution ?? null,
    license_code: raw.license_code ?? null,
    open: isOpenMediaHost(square),
  };
}

function projectSound(raw: RawSound): ProjectedSound {
  return {
    url: raw.file_url ?? raw.url ?? null,
    attribution: raw.attribution ?? null,
    license_code: raw.license_code ?? null,
  };
}

/** Builds the lookup `decodeAnnotations` reads, from a `/controlled_terms` page. */
export function buildControlledTermIndex(terms: readonly ControlledTerm[]): ControlledTermIndex {
  const attributes = new Map<number, string | null>();
  const values = new Map<string, string | null>();
  for (const term of terms) {
    attributes.set(term.id, term.label);
    for (const value of term.values) values.set(`${term.id}|${value.id}`, value.label);
  }
  return { attributes, values };
}

/**
 * Decodes annotation id pairs against the cached vocabulary. An id pair the
 * vocabulary does not carry emits `attribute: null` with both ids intact — a
 * fabricated label would be worse than an undecoded one.
 */
export function decodeAnnotations(
  raw: readonly RawAnnotation[] | null | undefined,
  index: ControlledTermIndex | undefined,
): ProjectedAnnotation[] {
  const out: ProjectedAnnotation[] = [];
  for (const annotation of raw ?? []) {
    const attributeId = annotation.controlled_attribute_id;
    const valueId = annotation.controlled_value_id;
    if (typeof attributeId !== 'number' || typeof valueId !== 'number') continue;
    out.push({
      attribute: index?.attributes.get(attributeId) ?? null,
      value: index?.values.get(`${attributeId}|${valueId}`) ?? null,
      attribute_id: attributeId,
      value_id: valueId,
      vote_score: annotation.vote_score ?? null,
      by: annotation.user?.login ?? null,
    });
  }
  return out;
}

/** The five fields shared by assigned, proposed and community identifications. */
export function projectTaxonSummary(raw: RawTaxon | null | undefined): TaxonSummary | null {
  if (!raw || typeof raw.id !== 'number') return null;
  return {
    id: raw.id,
    name: raw.name ?? null,
    rank: raw.rank ?? null,
    common_name: raw.preferred_common_name ?? null,
    iconic_taxon_name: raw.iconic_taxon_name ?? null,
  };
}

/**
 * Projects a standalone taxon record — an autocomplete candidate, a ranked
 * species row, a look-alike. Each upstream record is 5.7–11.7 KB; this is
 * roughly 250 bytes of it.
 */
export function projectTaxonRecord(raw: RawTaxon | null | undefined): TaxonRecord | null {
  const summary = projectTaxonSummary(raw);
  if (!summary || !raw) return null;
  const photo = projectPhoto(raw.default_photo);
  return {
    ...summary,
    ...(typeof raw.rank_level === 'number' ? { rank_level: raw.rank_level } : {}),
    ...(typeof raw.observations_count === 'number'
      ? { observations_count: raw.observations_count }
      : {}),
    ...(photo ? { photo } : {}),
  };
}

/**
 * A taxon candidate's lifecycle: `is_active` whenever upstream sends it, and the
 * successor array only on an inactive taxon, so a retired id is caught where it
 * is resolved. Upstream name matching ranks active taxa only; an inactive
 * candidate arrives through a numeric id.
 */
export function projectTaxonLifecycle(
  raw: RawTaxon,
): Pick<ResolvedCandidate, 'is_active' | 'current_synonymous_taxon_ids'> {
  if (typeof raw.is_active !== 'boolean') return {};
  if (raw.is_active || !Array.isArray(raw.current_synonymous_taxon_ids)) {
    return { is_active: raw.is_active };
  }
  return { is_active: false, current_synonymous_taxon_ids: raw.current_synonymous_taxon_ids };
}

/**
 * Upstream's moderation flag, relayed only where upstream sent it: an entry
 * without the key is not known to be visible, so it is never defaulted.
 */
function hiddenFlag(raw: { hidden?: boolean | undefined }): { hidden?: boolean } {
  return typeof raw.hidden === 'boolean' ? { hidden: raw.hidden } : {};
}

/** The taxon slice carried on an identification, adding lifecycle status. */
export function projectIdentificationTaxon(
  raw: RawTaxon | null | undefined,
): IdentificationTaxon | null {
  const summary = projectTaxonSummary(raw);
  if (!summary || !raw) return null;
  return {
    ...summary,
    is_active: typeof raw.is_active === 'boolean' ? raw.is_active : null,
  };
}

/** Projects a taxon change record that generated an identification. */
export function projectTaxonChange(raw: RawTaxonChange | null | undefined): TaxonChange | null {
  if (!raw || typeof raw.id !== 'number') return null;
  return {
    id: raw.id,
    type: raw.type ?? null,
  };
}

/** Public proposal fields shared by the observation thread and identification index. */
export function proposalFields(
  raw: Omit<RawIdentification, 'current' | 'vision' | 'hidden'> & { hidden?: boolean | undefined },
) {
  return {
    taxon: projectIdentificationTaxon(raw.taxon),
    taxon_change: projectTaxonChange(raw.taxon_change),
    by: raw.user?.login ?? null,
    category: raw.category ?? null,
    disagreement: raw.disagreement ?? null,
    body: raw.body ?? null,
    created_at: raw.created_at ?? null,
    ...hiddenFlag(raw),
  };
}

function projectIdentification(raw: RawIdentification): ProjectedIdentification {
  return {
    id: raw.id ?? 0,
    ...proposalFields(raw),
    current: raw.current ?? false,
    from_vision: raw.vision ?? false,
  };
}

function projectComment(raw: RawComment): ProjectedComment {
  return {
    id: raw.id ?? 0,
    by: raw.user?.login ?? null,
    body: raw.body ?? null,
    created_at: raw.created_at ?? null,
    ...hiddenFlag(raw),
  };
}

/**
 * Default `array_limit`: the entries of each capped by-id array —
 * `identifications[]`, `comments[]`, and `observation_fields[]` — one response
 * spends per array, shared across every record it returns, so the arrays of a
 * ten-record batch cost about what one record's do. Sized from the measured
 * per-entry reply cost — see the by-id array cap in `docs/design.md`.
 */
export const THREAD_ENTRY_BUDGET = 40;

/** The fewest entries any one record keeps per capped array, however large the batch. */
export const THREAD_ENTRY_FLOOR = 4;

/**
 * Per-record, per-array share of `arrayLimit` for a by-id response carrying
 * `records` observations: never above the limit itself, never below the floor
 * unless the limit is.
 */
export function threadCap(records: number, arrayLimit: number = THREAD_ENTRY_BUDGET): number {
  return Math.min(arrayLimit, Math.max(THREAD_ENTRY_FLOOR, Math.floor(arrayLimit / records)));
}

/** One page of every capped by-id array: `size` entries from absolute index `offset`. */
export type ArrayPage = { offset: number; size: number };

/**
 * Sorts a by-id array by ascending upstream `id` — creation order for
 * identifications and comments — and cuts one page of it before projecting.
 * Upstream's own order is stable but not sorted, while ids only grow, so a new
 * entry always lands past every page already read. `total` and `hidden` — the
 * entries upstream flags `hidden: true` — are counted over the whole sorted
 * array, before the cut, so both are identical on every page. A hidden entry
 * keeps its sorted place, so hiding one never shifts the entries after it.
 * Without a page the whole array is kept.
 */
function projectThread<Raw extends { id?: number; hidden?: boolean }, Projected>(
  raw: readonly Raw[] | null | undefined,
  project: (entry: Raw) => Projected,
  page: ArrayPage | undefined,
): { entries: Projected[]; total: number; hidden: number } {
  // `?? 0` mirrors the projected `id`, so the output reads ascending.
  const sorted = (raw ?? []).toSorted((a, b) => (a.id ?? 0) - (b.id ?? 0));
  const total = sorted.length;
  const hidden = sorted.filter((entry) => entry.hidden === true).length;
  const kept = page ? sorted.slice(page.offset, page.offset + page.size) : sorted;
  return { entries: kept.map(project), total, hidden };
}

type FilledObservationField = RawObservationFieldValue & { value: string };

/**
 * One filled field. A taxon-type value upstream resolved carries the full
 * 26–29-key taxon record, cut here to the five-field summary; a free-text value
 * in a taxon-type field has no upstream taxon, so none is attached.
 */
function projectObservationField(raw: FilledObservationField): ProjectedObservationField {
  const taxon = projectTaxonSummary(raw.taxon);
  return {
    name: raw.name ?? null,
    value: raw.value,
    datatype: raw.datatype ?? null,
    ...(taxon ? { taxon } : {}),
  };
}

/**
 * Keeps an observation field only when it carries a value — a project can
 * attach a field to a record and leave it empty, and a blank row tells a reader
 * nothing — then sorts and pages the filled fields like a thread, so `total`
 * and every offset count only what a reader could have seen, not the blanks.
 */
function projectObservationFields(
  raw: readonly RawObservationFieldValue[] | null | undefined,
  page: ArrayPage | undefined,
): { entries: ProjectedObservationField[]; total: number } {
  const filled = (raw ?? []).filter(
    (field): field is FilledObservationField =>
      typeof field.value === 'string' && field.value.trim() !== '',
  );
  return projectThread(filled, projectObservationField, page);
}

/** Count only explicit votes. A nonempty payload with no usable votes is unavailable. */
function qualityMetrics(votes: RawObservation['quality_metrics']) {
  if (!Array.isArray(votes)) return null;
  const counts = new Map<string, QualityMetric>();
  for (const vote of votes) {
    if (typeof vote?.metric !== 'string' || typeof vote.agree !== 'boolean') continue;
    const { metric, agree } = vote;
    const count = counts.get(metric) ?? { metric, agree: 0, disagree: 0 };
    if (agree) count.agree++;
    else count.disagree++;
    counts.set(metric, count);
  }
  return votes.length > 0 && counts.size === 0 ? null : [...counts.values()];
}

/**
 * Projects one observation to roughly 450 bytes from the ~16 KB upstream record.
 *
 * `include` selects which embedded arrays survive (`photos`, `annotations`,
 * `sounds`, `place_ids`, `identifications`, `comments`); `place_ids` is omitted
 * by default and relayed verbatim from upstream's public `place_ids` when
 * requested (`[]` when absent or empty). Everything else — the `non_owner_ids`
 * near-duplicate of `identifications`, the full 22-key `user` profile,
 * `geojson`, individual votes and flags — is dropped outright. `outlinks`, the record's
 * copies in external databases such as its GBIF occurrence, is relayed in
 * upstream order on every record.
 *
 * `arrayPage` bounds each included thread array — and, on the detail arm, the
 * filled observation fields — to one page of its entries in ascending `id`
 * order, cut before projecting, so a 1,139-entry thread costs 40 projections,
 * not 1,139. Each capped array reports its whole size beside what it kept, and
 * each thread how many of its entries are hidden.
 */
export function projectObservation(
  raw: RawObservation,
  options: {
    include?: ReadonlySet<ObservationExpansion>;
    terms?: ControlledTermIndex;
    detail?: boolean;
    arrayPage?: ArrayPage;
  } = {},
): ProjectedObservation {
  const include = options.include ?? new Set<ObservationExpansion>();
  const photos = raw.photos ?? [];
  const sounds = raw.sounds ?? [];
  const expandedPhotos = include.has('photos')
    ? photos.map(projectPhoto).filter((photo): photo is ProjectedPhoto => photo !== null)
    : undefined;
  const identifications = include.has('identifications')
    ? projectThread(raw.identifications, projectIdentification, options.arrayPage)
    : undefined;
  const comments = include.has('comments')
    ? projectThread(raw.comments, projectComment, options.arrayPage)
    : undefined;
  const fields = options.detail ? projectObservationFields(raw.ofvs, options.arrayPage) : undefined;
  const assigned = projectTaxonSummary(raw.taxon);

  return {
    id: raw.id ?? 0,
    uuid: raw.uuid ?? null,
    url: raw.uri ?? null,
    observed_on: raw.observed_on ?? null,
    observed_at: raw.time_observed_at ?? null,
    created_at: raw.created_at ?? null,
    updated_at: raw.updated_at ?? null,
    taxon: assigned
      ? {
          ...assigned,
          native: raw.taxon?.native ?? null,
          introduced: raw.taxon?.introduced ?? null,
          endemic: raw.taxon?.endemic ?? null,
          threatened: raw.taxon?.threatened ?? null,
        }
      : null,
    place_guess: raw.place_guess ?? null,
    species_guess: raw.species_guess ?? null,
    tags: raw.tags ?? null,
    faves_count: raw.faves_count ?? null,
    coordinate: parseLocation(raw.location, raw.public_positional_accuracy),
    obscured: raw.obscured ?? false,
    geoprivacy: raw.geoprivacy ?? null,
    taxon_geoprivacy: raw.taxon_geoprivacy ?? null,
    quality_grade: toQualityGrade(raw.quality_grade),
    license_code: raw.license_code ?? null,
    captive: raw.captive ?? false,
    photo: projectPhoto(photos[0]),
    photo_count: photos.length,
    sound_count: sounds.length,
    observer: raw.user?.login ?? null,
    identifications_count: raw.identifications_count ?? 0,
    agreements: raw.num_identification_agreements ?? 0,
    disagreements: raw.num_identification_disagreements ?? 0,
    comments_count: raw.comments_count ?? null,
    community_taxon_id: raw.community_taxon_id ?? null,
    ...(Array.isArray(raw.outlinks)
      ? {
          outlinks: raw.outlinks.map((link) => ({
            source: link.source ?? null,
            url: link.url ?? null,
          })),
        }
      : {}),
    ...(expandedPhotos ? { photos: expandedPhotos } : {}),
    ...(include.has('annotations')
      ? { annotations: decodeAnnotations(raw.annotations, options.terms) }
      : {}),
    ...(include.has('sounds') ? { sounds: sounds.map(projectSound) } : {}),
    ...(include.has('place_ids')
      ? {
          place_ids: Array.isArray(raw.place_ids)
            ? raw.place_ids.filter(
                (id): id is number => typeof id === 'number' && Number.isInteger(id),
              )
            : [],
        }
      : {}),
    ...(identifications
      ? {
          identifications: identifications.entries,
          identifications_total: identifications.total,
          identifications_shown: identifications.entries.length,
          identifications_hidden: identifications.hidden,
        }
      : {}),
    ...(comments
      ? {
          comments: comments.entries,
          comments_total: comments.total,
          comments_shown: comments.entries.length,
          comments_hidden: comments.hidden,
        }
      : {}),
    ...(fields
      ? {
          community_taxon: projectTaxonSummary(raw.community_taxon),
          quality_metrics: qualityMetrics(raw.quality_metrics),
          identification_disagreements_count: raw.identification_disagreements_count ?? 0,
          description: raw.description ?? null,
          observation_fields: fields.entries,
          observation_fields_total: fields.total,
          observation_fields_shown: fields.entries.length,
        }
      : {}),
  };
}

/**
 * Projects a place, dropping `geometry_geojson` — 246,887 bytes of it for two
 * nearby results — and reducing the bounding polygon to its corner pair.
 *
 * `place_type` and `admin_level` are relayed as the raw integers upstream
 * returns: the spec publishes no code table for either, so no label is invented
 * and `display_name` carries the human-readable context.
 */
export function projectPlace(raw: RawPlace): ProjectedPlace {
  const centre = parseLocation(raw.location, null);
  return {
    id: raw.id ?? 0,
    name: raw.name ?? null,
    display_name: raw.display_name ?? null,
    place_type: raw.place_type ?? null,
    admin_level: raw.admin_level ?? null,
    bbox: bboxFromPolygon(raw.bounding_box_geojson),
    ancestor_place_ids: raw.ancestor_place_ids ?? [],
    location: centre ? { lat: centre.lat, lng: centre.lng } : null,
    slug: raw.slug ?? null,
  };
}

/** Projects the `/controlled_terms` page to the annotation vocabulary. */
export function projectControlledTerm(raw: RawControlledTerm): ControlledTerm {
  return {
    id: raw.id ?? 0,
    label: raw.label ?? null,
    multivalued: raw.multivalued ?? false,
    values: (raw.values ?? []).map((value) => ({
      id: value.id ?? 0,
      label: value.label ?? null,
      blocking: value.blocking ?? false,
    })),
  };
}

/**
 * Projects observed annotation usage for one taxon. The per-entry
 * `month_of_year` breakdown is dropped — the question this answers is which
 * annotations exist for a taxon, not when they were recorded. The ids ride with
 * the labels because labels repeat across attributes ("Egg" is a Life Stage and
 * an Evidence of Presence value), and the pair is what the annotation filters take.
 */
export function projectObservedUsage(raw: RawPopularFieldValue): ObservedUsage {
  return {
    attribute: raw.controlled_attribute?.label ?? null,
    term_id: raw.controlled_attribute?.id ?? null,
    value: raw.controlled_value?.label ?? null,
    term_value_id: raw.controlled_value?.id ?? null,
    count: raw.count ?? 0,
  };
}

const MONTH_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'] as const;

/**
 * Projects one `/observations/popular_field_values` row into a twelve-month
 * phenology curve in ascending month order ("1"…"12"). Upstream `count` is
 * preserved as `total` even when undated casual records push it above the
 * 12-month sum; the bucket sum is used only when `count` is absent.
 */
export function projectAnnotationSeries(raw: RawPopularFieldValue): AnnotationSeries {
  const months = raw.month_of_year;
  const buckets: HistogramBucket[] = MONTH_KEYS.map((key) => {
    const value = months && Object.hasOwn(months, key) ? months[key] : undefined;
    return { key, count: typeof value === 'number' && Number.isFinite(value) ? value : 0 };
  });
  const bucketSum = buckets.reduce((sum, bucket) => sum + bucket.count, 0);
  return {
    attribute: raw.controlled_attribute?.label ?? null,
    term_id: raw.controlled_attribute?.id ?? null,
    value: raw.controlled_value?.label ?? null,
    term_value_id: raw.controlled_value?.id ?? null,
    total: typeof raw.count === 'number' && Number.isFinite(raw.count) ? raw.count : bucketSum,
    buckets,
  };
}

/**
 * Projects a photo from `/taxa/{id}`, which publishes every size variant, so
 * `large_url` is relayed rather than derived.
 */
export function projectTaxonPhoto(raw: RawPhoto | null | undefined): ProjectedTaxonPhoto | null {
  const photo = projectPhoto(raw);
  if (!photo || !raw) return null;
  return { ...photo, ...(raw.large_url ? { large_url: raw.large_url } : {}) };
}

/** One ancestry rung, trimmed to the four fields a rank path renders. */
export function projectTaxonLineage(raw: RawTaxon | null | undefined): TaxonLineage | null {
  if (!raw || typeof raw.id !== 'number') return null;
  return {
    id: raw.id,
    name: raw.name ?? null,
    rank: raw.rank ?? null,
    common_name: raw.preferred_common_name ?? null,
  };
}

/** An immediate child, which also carries how often it is recorded. */
export function projectTaxonChild(raw: RawTaxon): TaxonChild | null {
  const lineage = projectTaxonLineage(raw);
  if (!lineage) return null;
  return { ...lineage, observations_count: raw.observations_count ?? null };
}

/** Keep the listing's exact place ID even when its display name is absent. */
export function projectConservationStatus(raw: RawConservationStatus): ConservationStatus {
  const iucn = raw.iucn ?? null;
  const placeId = raw.place?.id;
  return {
    status: raw.status ?? null,
    authority: raw.authority ?? null,
    iucn,
    iucn_code: iucnCode(iucn),
    place: raw.place?.display_name ?? raw.place?.name ?? null,
    place_id: typeof placeId === 'number' && Number.isSafeInteger(placeId) ? placeId : null,
    url: raw.url ?? null,
  };
}

/** Only article titles use underscores. Encode unsafe characters without double-escaping existing escapes. */
function wikipediaUrl(url: string | null | undefined): string | null {
  if (url == null) return null;
  const suffix = url.search(/[?#]/);
  const path = suffix < 0 ? url : url.slice(0, suffix);
  const article = path.indexOf('/wiki/');
  const normalized =
    article < 0
      ? url
      : `${path.slice(0, article)}${path.slice(article).replaceAll(' ', '_')}${url.slice(path.length)}`;
  return encodeURI(normalized.toWellFormed()).replaceAll(/%25([\da-f]{2})/gi, '%$1');
}

/**
 * Projects the taxon profile before anything measures it. `listed_taxa` (26 KB
 * of per-country checklist membership) is dropped for its scalar count, and the
 * full taxon record duplicated inside every `taxon_photos[]` entry goes with it
 * — so the overflow path fires on a genuinely large taxon rather than on every
 * taxon.
 */
export function projectTaxonDocument(
  raw: RawTaxonDocument | null | undefined,
  allNames = false,
): ProjectedTaxonDocument | null {
  if (!raw || typeof raw.id !== 'number') return null;
  return {
    ...(allNames
      ? {
          names:
            raw.names?.map((entry) => ({
              name: entry?.name ?? null,
              locale: entry?.locale ?? null,
              lexicon: entry?.lexicon ?? null,
              is_valid: entry?.is_valid ?? null,
            })) ?? null,
        }
      : {}),
    id: raw.id,
    name: raw.name ?? null,
    rank: raw.rank ?? null,
    rank_level: raw.rank_level ?? null,
    common_name: raw.preferred_common_name ?? null,
    iconic_taxon_name: raw.iconic_taxon_name ?? null,
    is_active: raw.is_active ?? false,
    current_synonymous_taxon_ids: raw.current_synonymous_taxon_ids ?? null,
    extinct: raw.extinct ?? false,
    observations_count: raw.observations_count ?? null,
    listed_taxa_count: raw.listed_taxa_count ?? null,
    vision: raw.vision ?? false,
    taxonomy: (raw.ancestors ?? [])
      .map(projectTaxonLineage)
      .filter((entry): entry is TaxonLineage => entry !== null),
    children: (raw.children ?? [])
      .map(projectTaxonChild)
      .filter((entry): entry is TaxonChild => entry !== null),
    conservation: {
      statuses: (raw.conservation_statuses ?? []).map(projectConservationStatus),
      global_status: raw.conservation_status
        ? projectConservationStatus(raw.conservation_status)
        : null,
    },
    photos: (raw.taxon_photos ?? [])
      .map((entry) => projectTaxonPhoto(entry.photo))
      .filter((photo): photo is ProjectedTaxonPhoto => photo !== null),
    encyclopedia: {
      wikipedia_summary: raw.wikipedia_summary ?? null,
      wikipedia_url: wikipediaUrl(raw.wikipedia_url),
    },
  };
}

/** Upstream may substitute an ancestor listing or return a flat place ID on look-alikes. */
export function projectEstablishment(raw: RawTaxon | null | undefined, placeId: number) {
  const listing = raw?.establishment_means;
  const exact =
    (listing?.place?.id ?? listing?.place_id) === placeId &&
    (listing?.place_id == null || listing.place_id === placeId);
  return {
    place_id: placeId,
    place: exact ? (listing?.place?.display_name ?? listing?.place?.name ?? null) : null,
    means: exact ? (listing?.establishment_means ?? null) : null,
  };
}

/**
 * One ranked species row at its absolute `position` in the ranking. The
 * upstream `count` is observations of that taxon.
 */
export function projectSpeciesCount(
  raw: RawTaxonCount,
  position: number,
  placeId?: number,
): SpeciesCount | null {
  const record = projectTaxonRecord(raw.taxon);
  if (!record) return null;
  return {
    position,
    ...(placeId === undefined
      ? {}
      : { establishment_means: projectEstablishment(raw.taxon, placeId).means }),
    taxon_id: record.id,
    name: record.name,
    common_name: record.common_name,
    rank: record.rank,
    iconic_taxon_name: record.iconic_taxon_name,
    observation_count: raw.count ?? 0,
    ...(record.photo ? { photo: record.photo } : {}),
  };
}

/**
 * One related taxon. Preserve the public `misidentification_count` field for
 * upstream's count of observations carrying identifications of both taxa.
 */
export function projectSimilarSpecies(raw: RawTaxonCount, placeId?: number): SimilarSpecies | null {
  const record = projectTaxonRecord(raw.taxon);
  if (!record) return null;
  return {
    taxon_id: record.id,
    name: record.name,
    common_name: record.common_name,
    rank: record.rank,
    observations_count: record.observations_count ?? null,
    misidentification_count: raw.count ?? 0,
    ...(placeId === undefined
      ? {}
      : { establishment_means: projectEstablishment(raw.taxon, placeId).means }),
    ...(record.photo ? { photo: record.photo } : {}),
  };
}

/**
 * Normalises the two leaderboard shapes onto one row. `/observations/observers`
 * counts observations and also reports distinct species; `/observations/identifiers`
 * counts identifications and reports neither.
 */
export function projectLeaderboardEntry(
  raw: RawLeaderboardEntry,
  rank: number,
  kind: LeaderboardKind,
): LeaderboardEntry {
  const count = (kind === 'observers' ? raw.observation_count : raw.count) ?? 0;
  return {
    rank,
    login: raw.user?.login ?? null,
    count,
    ...(kind === 'observers' && typeof raw.species_count === 'number'
      ? { species_count: raw.species_count }
      : {}),
  };
}

/**
 * Turns the histogram's interval-keyed object into an ordered array, so a
 * reading model sees the bucket sequence rather than having to trust key order
 * in a JSON object.
 */
export function histogramBuckets(raw: RawHistogram, interval: string): HistogramBucket[] {
  const table = raw.results?.[interval] ?? {};
  return Object.entries(table).map(([key, count]) => ({
    key,
    count: typeof count === 'number' ? count : 0,
  }));
}
