/**
 * @fileoverview Client for the keyless read subset of https://api.inaturalist.org/v1/.
 *
 * Two upstream properties drive everything here: responses are enormous and
 * cannot be trimmed at the source, and a query the API does not understand is
 * answered with HTTP 200 over a silently widened result set. So every request is
 * built from a per-endpoint parameter allowlist, and every response is projected
 * before it leaves this module.
 *
 * @module services/inaturalist/inaturalist-service
 */

import { Buffer } from 'node:buffer';
import { type Context, z } from '@cyanheads/mcp-ts-core';
import {
  internalError,
  JsonRpcErrorCode,
  McpError,
  rateLimited,
  requestCancelled,
  serializationError,
  serviceUnavailable,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import { fetchWithTimeout, withRetry } from '@cyanheads/mcp-ts-core/utils';
import { getServerConfig } from '@/config/server-config.js';
import { type GroupBy, groupCounts, lookupTaxa } from './group-counts.js';
import { projectCandidate } from './project-candidate.js';
import {
  buildControlledTermIndex,
  type ControlledTermIndex,
  histogramBuckets,
  projectAnnotationSeries,
  projectControlledTerm,
  projectEstablishment,
  projectLeaderboardEntry,
  projectObservation,
  projectObservedUsage,
  projectPhoto,
  projectPlace,
  projectSimilarSpecies,
  projectSpeciesCount,
  projectTaxonDocument,
  projectTaxonLifecycle,
  projectTaxonRecord,
  projectTaxonSummary,
  proposalFields,
  threadCap,
} from './projections.js';
import type {
  AnnotationSeries,
  CandidateKind,
  ControlledTerm,
  HistogramBucket,
  INaturalistEnvelope,
  LeaderboardEntry,
  LeaderboardKind,
  ObservationExpansion,
  ObservedUsage,
  ProjectedObservation,
  ProjectedPlace,
  ProjectedTaxonDocument,
  RawControlledTerm,
  RawHistogram,
  RawLeaderboardEntry,
  RawObservation,
  RawPlace,
  RawPopularFieldValue,
  RawSearchResult,
  RawTaxon,
  RawTaxonCount,
  RawTaxonDocument,
  ResolvedCandidate,
  SimilarSpecies,
  SpeciesCount,
} from './types.js';

const BASE_URL = 'https://api.inaturalist.org/v1';
const TIMEOUT_MS = 15_000;

/** Leave five seconds of the SDK's minute for rendering and transport. */
const SUPPLEMENTAL_CUTOFF_MS = 55_000;
const SUPPLEMENTAL_FETCH_MS = 4_000;
// Don't spend a daily request and a start window on the tail of a deadline.
const MIN_FETCH_WINDOW_MS = 500;
const TaxonStatusEnvelope = z.object({
  results: z.tuple([
    z.looseObject({
      id: z.int(),
      is_active: z.boolean(),
      current_synonymous_taxon_ids: z.unknown().optional(),
    }),
  ]),
});
const SuccessorIds = z.array(z.int().positive()).nullish();

/** A usable lifecycle can arrive alongside a broken profile. Only warm the
 * shared profile cache when the fields consumed by projectTaxonDocument fit. */
const Lineage = z.object({
  id: z.int(),
  name: z.string().nullish(),
  rank: z.string().nullish(),
  preferred_common_name: z.string().nullish(),
  observations_count: z.number().nullish(),
});
const Listing = z.object({
  status: z.string().nullish(),
  authority: z.string().nullish(),
  iucn: z.number().nullish(),
  url: z.string().nullish(),
  place: z
    .object({
      id: z.int().nullish(),
      name: z.string().nullish(),
      display_name: z.string().nullish(),
    })
    .nullish(),
});
const GalleryPhoto = z.object({
  url: z.string().nullish(),
  square_url: z.string().nullish(),
  medium_url: z.string().nullish(),
  large_url: z.string().nullish(),
  attribution: z.string().nullish(),
  license_code: z.string().nullish(),
});
const CacheableProfile = Lineage.extend({
  name: z.string().min(1),
  rank_level: z.number().nullish(),
  iconic_taxon_name: z.string().nullish(),
  extinct: z.boolean().nullish(),
  listed_taxa_count: z.number().nullish(),
  vision: z.boolean().nullish(),
  ancestors: z.array(Lineage).nullish(),
  children: z.array(Lineage).nullish(),
  conservation_statuses: z.array(Listing).nullish(),
  conservation_status: Listing.nullish(),
  taxon_photos: z.array(z.object({ photo: GalleryPhoto.nullish() })).nullish(),
  wikipedia_summary: z.string().nullish(),
  wikipedia_url: z.string().nullish(),
});

function isCacheableTaxonProfile(payload: unknown, taxonId: number): boolean {
  const parsed = TaxonStatusEnvelope.safeParse(payload);
  if (!parsed.success || parsed.data.results[0].id !== taxonId) return false;
  const [raw] = parsed.data.results;
  return (
    SuccessorIds.safeParse(raw.current_synonymous_taxon_ids).success &&
    CacheableProfile.safeParse(raw).success
  );
}

const ControlledTermValueShape = z.looseObject({
  id: z.int(),
  label: z.string().nullish(),
  blocking: z.boolean().nullish(),
});
const ControlledTermShape = z.looseObject({
  id: z.int(),
  label: z.string().nullish(),
  multivalued: z.boolean().nullish(),
  values: z.array(ControlledTermValueShape).nullish(),
});
const ControlledTermsEnvelope = z.looseObject({
  results: z.array(ControlledTermShape),
});

function isCacheableControlledTerms(payload: unknown): boolean {
  return ControlledTermsEnvelope.safeParse(payload).success;
}

function isDegradableSupplementalError(err: unknown): err is McpError {
  if (!(err instanceof McpError)) return false;
  return (
    err.data?.errorSource === 'FetchHttpError' ||
    err.data?.reason === 'rate_budget_exhausted' ||
    err.code === JsonRpcErrorCode.Timeout ||
    err.code === JsonRpcErrorCode.ServiceUnavailable ||
    err.code === JsonRpcErrorCode.SerializationError
  );
}

/**
 * Backoff calibrated to the rate-limited / degraded band rather than the
 * ephemeral one — the upstream returns no `X-RateLimit-*` or `Retry-After`
 * header on any probed response, so there is nothing to react to and a short
 * retry would simply spend the daily budget faster.
 */
const RETRY_BASE_DELAY_MS = 2_000;

type NameLookupContext = Context & { readonly namePriority?: 'supplemental' };

/** Optional name probes yield to primary searches and share the request cutoff. */
export async function optionalNameLookup<T>(
  ctx: Context,
  lookup: (bounded: NameLookupContext) => Promise<T>,
): Promise<T | undefined> {
  ctx.signal.throwIfAborted();
  try {
    const result = await lookup({ ...ctx, namePriority: 'supplemental' });
    ctx.signal.throwIfAborted();
    return result;
  } catch (err) {
    if (ctx.signal.aborted) {
      if (err === ctx.signal.reason)
        throw requestCancelled('Name lookup cancelled.', undefined, { cause: err });
      throw err;
    }
    if (!isDegradableSupplementalError(err)) throw err;
    ctx.log.debug('Supplemental name lookup unavailable', {
      code: err.code,
      reason: err.data?.reason,
    });
    return undefined;
  }
}

/**
 * Statuses that are an expected caller-input outcome rather than a fault, so a
 * bad `taxon_id` logs at debug instead of filling the error stream. The thrown
 * error is unchanged either way.
 */
const EXPECTED_STATUSES = [422] as const;

const HTML_BODY = /^\s*<(?:!DOCTYPE\s+html|html[\s>])/i;

/** Every upstream path this server is allowed to reach. */
export type Endpoint =
  | 'controlled_terms'
  | 'taxa/autocomplete'
  | 'taxa'
  | 'search'
  | 'observations'
  | 'observations/species_counts'
  | 'observations/iconic_taxa_counts'
  | 'observations/iconic_taxa_species_counts'
  | 'observations/taxonomy'
  | 'observations/histogram'
  | 'observations/observers'
  | 'observations/identifiers'
  | 'observations/popular_field_values'
  | 'identifications'
  | 'identifications/categories'
  | 'identifications/similar_species'
  | 'places'
  | 'places/autocomplete'
  | 'places/nearby';

const AREA_PARAMS = [
  'place_id',
  'lat',
  'lng',
  'radius',
  'nelat',
  'nelng',
  'swlat',
  'swlng',
] as const;

const OBSERVATION_FILTER_PARAMS = [
  'without_taxon_id',
  'without_term_id',
  'taxon_id',
  'd1',
  'd2',
  'quality_grade',
  'captive',
  'term_id',
  'term_value_id',
  'iconic_taxa',
] as const;

/** Observation ownership/project scoping supported by search, counts, histograms and both leaderboards. */
const OBSERVER_PROJECT_PARAMS = ['user_id', 'user_login', 'project_id'] as const;
const IDENTIFICATION_PARAMS = [
  'taxon_id',
  'observation_taxon_id',
  'user_id',
  'user_login',
  'category',
  'current',
  'is_change',
  'taxon_active',
  'own_observation',
  'place_id',
  'quality_grade',
  'd1',
  'd2',
  'observed_d1',
  'observed_d2',
] as const;
const optionalText = z.string().nullable().default(null);
const IdentificationTaxonRecord = z.object({
  id: z.int(),
  name: optionalText,
  rank: optionalText,
  preferred_common_name: optionalText,
  iconic_taxon_name: optionalText,
  is_active: z.boolean().nullable().default(null),
});
const IdentificationTaxon = IdentificationTaxonRecord.nullable().default(null);
const EmbeddedObservationIdentification = z.object({
  id: z.int().optional(),
  taxon: IdentificationTaxon,
});
const IdentificationTaxonChange = z
  .object({
    id: z.int(),
    type: optionalText,
  })
  .nullable()
  .default(null);
const IdentificationPage = z.object({
  total_results: z.int().nonnegative(),
  results: z.array(
    z.object({
      id: z.int().positive(),
      user: z.object({ login: optionalText }).nullable().default(null),
      taxon: IdentificationTaxon,
      taxon_change: IdentificationTaxonChange,
      own_observation: z.boolean().nullable().default(null),
      category: optionalText,
      disagreement: z.boolean().nullable().default(null),
      current: z.boolean().nullish(),
      vision: z.boolean().nullish(),
      hidden: z.boolean().optional(),
      created_at: optionalText,
      body: optionalText,
      observation: z
        .object({
          id: z.int().positive(),
          taxon: IdentificationTaxon,
          quality_grade: z.string().nullish(),
          observed_on: optionalText,
          user: z.object({ login: optionalText }).nullable().default(null),
          place_guess: optionalText,
          identifications: z.array(EmbeddedObservationIdentification).nullish(),
        })
        .nullish(),
    }),
  ),
});
const TaxaBatchEnvelope = z.object({
  results: z.array(IdentificationTaxonRecord),
});
type ParsedIdentificationTaxon = z.infer<typeof IdentificationTaxonRecord>;

function mergeIdentificationTaxon(
  base: ParsedIdentificationTaxon,
  source: ParsedIdentificationTaxon,
): ParsedIdentificationTaxon {
  return {
    id: base.id,
    name: base.name ?? source.name,
    rank: base.rank ?? source.rank,
    preferred_common_name: base.preferred_common_name ?? source.preferred_common_name,
    iconic_taxon_name: base.iconic_taxon_name ?? source.iconic_taxon_name,
    is_active: base.is_active ?? source.is_active,
  };
}
const CategoryPage = z.object({
  results: z.array(z.object({ category: z.string(), count: z.int().nonnegative() })),
});

const TAXON_STATUS_PARAMS = [
  'ident_taxon_id_exclusive',
  'expected_nearby',
  'hrank',
  'lrank',
  'csi',
  'threatened',
  'native',
  'introduced',
  'endemic',
] as const;

const NAME_PARAMS = ['locale', 'preferred_place_id'] as const;
type NamePreferences = { locale?: string; preferred_place_id?: number };

const GROUP_COHORT_PARAMS = [
  ...AREA_PARAMS,
  ...OBSERVATION_FILTER_PARAMS,
  ...OBSERVER_PROJECT_PARAMS,
  ...TAXON_STATUS_PARAMS,
  'ident_user_id',
  'rank',
  'month',
] as const;

const LEADERBOARD_PARAMS = [
  'without_taxon_id',
  'without_term_id',
  ...AREA_PARAMS,
  ...OBSERVER_PROJECT_PARAMS,
  'term_id',
  'term_value_id',
  'month',
  'taxon_id',
  'd1',
  'd2',
  'quality_grade',
  'captive',
  'page',
  'per_page',
] as const;

/**
 * Per-endpoint parameter allowlist, copied from the spec's own parameter list
 * for each path. An unknown parameter name is not an error upstream — it returns
 * HTTP 200 and the entire 387M-record index — so one typo anywhere in this
 * module would turn a scoped query into a global one with no signal at any
 * layer. A new filter needs a probe before it is added here.
 */
const PARAMETER_ALLOWLIST: Readonly<Record<Endpoint, ReadonlySet<string>>> = {
  controlled_terms: new Set(),
  'taxa/autocomplete': new Set([...NAME_PARAMS, 'q', 'rank', 'per_page']),
  taxa: new Set([
    ...NAME_PARAMS,
    'all_names',
    'id',
    'is_active',
    'q',
    'rank',
    'page',
    'per_page',
    'order_by',
    'order',
  ]),
  search: new Set([...NAME_PARAMS, 'q', 'sources', 'per_page', 'page']),
  observations: new Set([
    ...NAME_PARAMS,
    'rank',
    ...AREA_PARAMS,
    ...OBSERVATION_FILTER_PARAMS,
    ...OBSERVER_PROJECT_PARAMS,
    ...TAXON_STATUS_PARAMS,
    'ident_user_id',
    'unobserved_by_user_id',
    'month',
    'acc_below',
    'obscuration',
    'created_d1',
    'created_d2',
    'updated_since',
    'identifications',
    'licensed',
    'photo_licensed',
    'license',
    'photo_license',
    'sounds',
    'q',
    'search_on',
    'order_by',
    'order',
    'page',
    'per_page',
    'id_below',
  ]),
  'observations/iconic_taxa_counts': new Set([...GROUP_COHORT_PARAMS, ...NAME_PARAMS]),
  'observations/iconic_taxa_species_counts': new Set([...GROUP_COHORT_PARAMS, ...NAME_PARAMS]),
  'observations/taxonomy': new Set(GROUP_COHORT_PARAMS),
  'observations/species_counts': new Set([
    ...NAME_PARAMS,
    ...GROUP_COHORT_PARAMS,
    'unobserved_by_user_id',
    'page',
    'per_page',
  ]),
  'observations/histogram': new Set([
    ...AREA_PARAMS,
    ...OBSERVATION_FILTER_PARAMS,
    ...OBSERVER_PROJECT_PARAMS,
    'interval',
    'date_field',
    'created_d1',
    'created_d2',
  ]),
  'observations/observers': new Set(LEADERBOARD_PARAMS),
  'observations/identifiers': new Set(LEADERBOARD_PARAMS),
  'observations/popular_field_values': new Set([
    ...AREA_PARAMS,
    ...OBSERVATION_FILTER_PARAMS,
    ...OBSERVER_PROJECT_PARAMS,
    'created_d1',
    'created_d2',
  ]),
  'identifications/similar_species': new Set([
    ...NAME_PARAMS,
    ...AREA_PARAMS,
    'taxon_id',
    'd1',
    'd2',
    'quality_grade',
    'captive',
  ]),
  places: new Set(),
  'places/autocomplete': new Set(['q', 'per_page']),
  identifications: new Set([
    ...NAME_PARAMS,
    ...IDENTIFICATION_PARAMS,
    'order_by',
    'order',
    'per_page',
    'page',
    'id_below',
  ]),
  'identifications/categories': new Set(IDENTIFICATION_PARAMS),
  'places/nearby': new Set(['nelat', 'nelng', 'swlat', 'swlng', 'per_page']),
};

/** Drop boundary geometry before projecting and reject invalid rows before inferring misses. */
const SuggestedTaxon = z.looseObject({
  id: z.int().positive(),
  name: optionalText,
  rank: optionalText,
  matched_term: optionalText,
});
const TaxonSearchHit = z.looseObject({
  type: optionalText,
  record: SuggestedTaxon.nullable().default(null),
});

const PlaceEnvelope = z.object({
  results: z.array(
    z.object({
      id: z.int().positive(),
      name: z.string().nullable().default(null),
      display_name: z.string().nullable().default(null),
      place_type: z.int().nullable().default(null),
      admin_level: z.int().nullable().default(null),
      location: z.string().nullable().default(null),
      slug: z.string().nullable().default(null),
      ancestor_place_ids: z.array(z.int()).nullable().default(null),
      bounding_box_geojson: z.object({ coordinates: z.unknown() }).nullable().default(null),
    }),
  ),
});

/**
 * TTLs, in seconds, for the surfaces whose content moves on the order of hours
 * to months and whose raw payloads are the largest here. Observation search,
 * species counts, leaderboards, and observation detail are deliberately absent —
 * freshness is what this server is for.
 */
const TAXON_TTL_SECONDS = 21_600;
const CACHE_TTL_SECONDS: Readonly<Partial<Record<Endpoint, number>>> = {
  controlled_terms: 86_400,
  taxa: TAXON_TTL_SECONDS,
  'places/autocomplete': 21_600,
  'places/nearby': 21_600,
  'observations/histogram': 3_600,
  'observations/popular_field_values': 3_600,
  'identifications/similar_species': 21_600,
};

export type QueryValue = string | number | boolean | readonly (string | number)[] | undefined;
export type QueryParams = Readonly<Record<string, QueryValue>>;

type RequestSpec = {
  endpoint: Endpoint;
  /** Which caller field supplied preferred_place_id for this request. */
  establishmentLookup?: true;
  /** Path segment appended to the endpoint — an id or comma-joined id list. */
  path?: string;
  params?: QueryParams;
};

type SupplementalFetchOptions = {
  redirect: 'manual';
  signal: AbortSignal;
};

type PrimaryWaiter = {
  readonly cleanup: () => void;
  readonly reject: (err: unknown) => void;
  readonly resolve: () => void;
  settled: boolean;
  readonly signal: AbortSignal;
};

type SupplementalWaiter = {
  readonly ctx: Context;
  readonly deadline: number;
  readonly reject: (err: unknown) => void;
  readonly resolve: (payload: unknown) => void;
};

type SupplementalEntry = {
  readonly coalesceKey: string;
  readonly controller: AbortController;
  deferred: boolean;
  dispatched: boolean;
  readonly key: string;
  settled: boolean;
  readonly shouldCache: ((payload: unknown) => boolean) | undefined;
  readonly spec: RequestSpec;
  readonly waiters: Set<SupplementalWaiter>;
};

/** `/search` labels each hit with its record kind; these are the four observed. */
const SEARCH_TYPE_TO_KIND: Readonly<Record<string, CandidateKind>> = {
  Taxon: 'taxon',
  Place: 'place',
  Project: 'project',
  User: 'user',
};

/** Numeric taxon queries stay on autocomplete and have at most one match, even with a page. */
export function isNumericTaxonQuery(q: string): boolean {
  return /^[1-9]\d*$/.test(q);
}

export class INaturalistService {
  private readonly userAgent: string;
  private readonly minRequestIntervalMs: number;
  private readonly maxConcurrentRequests: number;
  private readonly dailyRequestBudget: number;

  /** Earliest wall-clock time the next outbound request may start. */
  private nextStartAt = 0;
  private active = 0;
  private readonly primaryQueue: PrimaryWaiter[] = [];
  private primaryTimer: ReturnType<typeof setTimeout> | undefined;
  private primaryTimerTarget = Number.POSITIVE_INFINITY;
  private readonly supplementalInFlight = new Map<string, SupplementalEntry>();
  private readonly supplementalQueue: SupplementalEntry[] = [];
  private supplementalTimer: ReturnType<typeof setTimeout> | undefined;
  private supplementalTimerTarget = Number.POSITIVE_INFINITY;
  private supplementalProcessing = false;
  private budgetDate = '';
  private budgetUsed = 0;

  constructor(config: {
    userAgent: string;
    minRequestIntervalMs: number;
    maxConcurrentRequests: number;
    dailyRequestBudget: number;
  }) {
    this.userAgent = config.userAgent;
    this.minRequestIntervalMs = config.minRequestIntervalMs;
    this.maxConcurrentRequests = config.maxConcurrentRequests;
    this.dailyRequestBudget = config.dailyRequestBudget;
  }

  // ─── Traffic shaping ────────────────────────────────────────────────────────

  /**
   * Verifies that the per-UTC-day ceiling still has room without spending a
   * unit, rolling the counter over at UTC midnight. Exhaustion fails loudly so
   * the ceiling is never mistaken for an upstream outage.
   */
  private assertBudgetAvailable(): void {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== this.budgetDate) {
      this.budgetDate = today;
      this.budgetUsed = 0;
    }
    if (this.budgetUsed >= this.dailyRequestBudget) {
      throw rateLimited(
        `This server has spent its daily iNaturalist request budget of ${this.dailyRequestBudget} for ${today} (UTC).`,
        {
          reason: 'rate_budget_exhausted',
          retryable: false,
          dailyRequestBudget: this.dailyRequestBudget,
          utcDate: today,
          recovery: {
            hint: 'The upstream daily request allowance is spent; retry after the next UTC midnight, or raise INATURALIST_DAILY_REQUEST_BUDGET only if this deployment does not share an egress IP.',
          },
        },
      );
    }
  }

  /**
   * Counts one outbound request against the per-UTC-day ceiling. The counter is
   * per process and resets on restart — a guard rail for a shared egress IP, not
   * an accounting system.
   */
  private consumeBudget(): void {
    this.assertBudgetAvailable();
    this.budgetUsed += 1;
  }

  private clearPrimaryTimer(): void {
    if (this.primaryTimer !== undefined) {
      clearTimeout(this.primaryTimer);
      this.primaryTimer = undefined;
      this.primaryTimerTarget = Number.POSITIVE_INFINITY;
    }
  }

  private armPrimaryTimer(targetAt: number): void {
    if (this.primaryTimer !== undefined && this.primaryTimerTarget === targetAt) {
      return;
    }
    this.clearPrimaryTimer();
    const delay = Math.max(0, targetAt - Date.now());
    this.primaryTimerTarget = targetAt;
    this.primaryTimer = setTimeout(() => {
      this.primaryTimer = undefined;
      this.primaryTimerTarget = Number.POSITIVE_INFINITY;
      this.pumpPrimaryQueue();
    }, delay);
  }

  /**
   * Dispatches ready FIFO primary waiters when both a concurrency slot and the
   * shared start-interval window are open. Start spacing bounds the sustained
   * rate; the in-flight cap bounds the burst. Slot, start window, and daily
   * budget are claimed atomically at dispatch so a cancelled waiter leaves none
   * of them spent.
   */
  private pumpPrimaryQueue(now = Date.now()): void {
    for (;;) {
      const waiter = this.primaryQueue[0];
      if (!waiter) {
        this.clearPrimaryTimer();
        break;
      }
      if (waiter.settled) {
        this.primaryQueue.shift();
        continue;
      }
      if (waiter.signal.aborted) {
        this.primaryQueue.shift();
        waiter.settled = true;
        waiter.cleanup();
        waiter.reject(waiter.signal.reason);
        continue;
      }
      if (this.active >= this.maxConcurrentRequests) {
        this.clearPrimaryTimer();
        break;
      }
      if (now < this.nextStartAt) {
        this.armPrimaryTimer(this.nextStartAt);
        break;
      }
      try {
        this.consumeBudget();
      } catch (err) {
        this.primaryQueue.shift();
        waiter.settled = true;
        waiter.cleanup();
        waiter.reject(err);
        continue;
      }
      this.primaryQueue.shift();
      waiter.settled = true;
      waiter.cleanup();
      this.active += 1;
      this.nextStartAt = now + this.minRequestIntervalMs;
      waiter.resolve();
    }
  }

  private acquireDispatchTurn(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(signal.reason);
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        if (waiter.settled) return;
        waiter.settled = true;
        waiter.cleanup();
        const idx = this.primaryQueue.indexOf(waiter);
        const wasHead = idx === 0;
        if (idx !== -1) this.primaryQueue.splice(idx, 1);
        reject(signal.reason);
        if (this.primaryQueue.length === 0) {
          this.clearPrimaryTimer();
          this.pumpSupplementalQueue();
        } else if (wasHead) {
          this.pumpPrimaryQueue();
        }
      };
      const waiter: PrimaryWaiter = {
        cleanup: () => {
          signal.removeEventListener('abort', onAbort);
        },
        reject,
        resolve,
        settled: false,
        signal,
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.primaryQueue.push(waiter);
      this.pumpPrimaryQueue();
    });
  }

  private releaseSlot(): void {
    this.active -= 1;
    this.pumpPrimaryQueue();
    if (this.primaryQueue.length === 0) {
      this.pumpSupplementalQueue();
    }
  }

  private async paced<T>(ctx: Context, run: () => Promise<T>): Promise<T> {
    ctx.signal.throwIfAborted();
    this.assertBudgetAvailable();
    await this.acquireDispatchTurn(ctx.signal);
    try {
      return await run();
    } finally {
      this.releaseSlot();
    }
  }

  // ─── Request pipeline ───────────────────────────────────────────────────────

  private buildUrl(spec: RequestSpec): string {
    const allowed = PARAMETER_ALLOWLIST[spec.endpoint];
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(spec.params ?? {})) {
      if (value === undefined) continue;
      if (!allowed.has(key)) {
        throw internalError(`Parameter "${key}" is not on the allowlist for ${spec.endpoint}.`, {
          endpoint: spec.endpoint,
          parameter: key,
        });
      }
      if (Array.isArray(value)) {
        if (value.length === 0) continue;
        query.set(key, value.join(','));
        continue;
      }
      query.set(key, String(value));
    }
    query.sort();
    const path = spec.path ? `${spec.endpoint}/${spec.path}` : spec.endpoint;
    const qs = query.toString();
    return qs ? `${BASE_URL}/${path}?${qs}` : `${BASE_URL}/${path}`;
  }

  /**
   * `ctx.state` keys are restricted to `[a-zA-Z0-9_.\-/]`, so a URL cannot be a
   * key. base64url's alphabet is legal as-is.
   */
  private cacheKey(spec: RequestSpec): string {
    const url = this.buildUrl(spec);
    return `inat/${spec.endpoint}/${Buffer.from(url, 'utf8').toString('base64url')}`;
  }

  /** Cache availability is optional. Programming errors and caller cancellation still propagate. */
  private cacheFailure(message: string, key: string, err: unknown, ctx: Context): void {
    ctx.signal.throwIfAborted();
    // Node fetch wraps transport faults from a remote store in a TypeError.
    if (err instanceof TypeError && !(err.cause instanceof Error && 'code' in err.cause)) throw err;
    if (err instanceof ReferenceError || err instanceof RangeError) throw err;
    ctx.log.debug(message, { key, error: err instanceof Error ? err.message : String(err) });
  }

  /** Best-effort read; a miss and a storage failure both fall through to a live fetch. */
  private async readCache<T>(key: string, ctx: Context): Promise<T | null> {
    try {
      return await ctx.state.get<T>(key);
    } catch (err) {
      this.cacheFailure('Cache read failed; falling through to a live fetch', key, err, ctx);
      return null;
    }
  }

  private async writeCache(key: string, value: unknown, ttl: number, ctx: Context): Promise<void> {
    try {
      await ctx.state.set(key, value, { ttl });
    } catch (err) {
      this.cacheFailure('Cache write failed; the response is still returned', key, err, ctx);
    }
  }

  /**
   * Primary requests retry fetch plus parse. Every attempt passes through
   * the same pacing gate and counts against the daily budget.
   */
  private async request<T>(spec: RequestSpec, ctx: Context): Promise<T> {
    const ttl = CACHE_TTL_SECONDS[spec.endpoint];
    const key = ttl === undefined ? undefined : this.cacheKey(spec);
    if (key !== undefined) {
      const cached = await this.readCache<T>(key, ctx);
      if (cached !== null) {
        ctx.log.debug('Serving from the response cache', { endpoint: spec.endpoint });
        return cached;
      }
    }

    const url = this.buildUrl(spec);
    ctx.log.debug('Calling iNaturalist', { endpoint: spec.endpoint });

    const payload = await withRetry(
      () =>
        this.paced(ctx, async () => {
          try {
            const response = await this.fetchJson(url, spec.endpoint, ctx);
            return response as T;
          } catch (err) {
            throw mapUpstreamError(err, spec);
          }
        }),
      {
        operation: `INaturalist.${spec.endpoint}`,
        context: ctx,
        baseDelayMs: RETRY_BASE_DELAY_MS,
        signal: ctx.signal,
      },
    );

    if (key !== undefined && ttl !== undefined) await this.writeCache(key, payload, ttl, ctx);
    return payload;
  }

  private async fetchJson(
    url: string,
    endpoint: Endpoint,
    ctx: Context,
    options?: SupplementalFetchOptions,
  ): Promise<unknown> {
    const response = await fetchWithTimeout(url, TIMEOUT_MS, ctx, {
      // A redirect would spend another request outside the supplemental pacing slot.
      redirect: options?.redirect ?? 'follow',
      headers: { 'User-Agent': this.userAgent, Accept: 'application/json' },
      signal: options?.signal ?? ctx.signal,
      expectedStatuses: [...EXPECTED_STATUSES],
    });
    const text = await response.text();

    // An edge or maintenance page is upstream degradation, not malformed data,
    // so it is thrown as transient and the retry gets a chance to clear it.
    if (HTML_BODY.test(text)) {
      throw serviceUnavailable('iNaturalist returned an HTML page instead of JSON.', {
        endpoint,
      });
    }
    try {
      return JSON.parse(text) as unknown;
    } catch (err) {
      throw serializationError(
        'iNaturalist returned a body that is not valid JSON.',
        { endpoint },
        { cause: err },
      );
    }
  }

  // ─── Reference vocabulary ───────────────────────────────────────────────────

  /** The annotation vocabulary. Seven attributes, ~6.6 KB, cached 24 h. */
  async getControlledTerms(ctx: Context): Promise<ControlledTerm[]> {
    const payload = await this.request<INaturalistEnvelope<RawControlledTerm>>(
      { endpoint: 'controlled_terms' },
      ctx,
    );
    return (payload.results ?? []).map(projectControlledTerm);
  }

  /** The decoded vocabulary `projectObservation` reads when annotations are expanded. */
  async getControlledTermIndex(ctx: Context): Promise<ControlledTermIndex> {
    return buildControlledTermIndex(await this.getControlledTerms(ctx));
  }

  /**
   * Which annotations identifiers have actually recorded for a taxon, with
   * counts. `/controlled_terms/for_taxon` is not used: it tests exact
   * `taxon_ids` membership rather than ancestry and comes back empty for most
   * taxa, so observed usage answers the same question honestly.
   */
  async getObservedUsage(taxonId: number, ctx: Context): Promise<ObservedUsage[]> {
    const payload = await this.request<INaturalistEnvelope<RawPopularFieldValue>>(
      { endpoint: 'observations/popular_field_values', params: { taxon_id: taxonId } },
      ctx,
    );
    return (payload.results ?? []).map(projectObservedUsage).sort((a, b) => b.count - a.count);
  }

  // ─── Name resolution ────────────────────────────────────────────────────────

  /** Only place autocomplete caches name suggestions. All optional routes share the same pacer. */
  private async requestNames<T>(
    spec: RequestSpec,
    ctx: NameLookupContext,
    row: z.ZodType<T>,
  ): Promise<INaturalistEnvelope<T>> {
    if (!ctx.namePriority) return this.request(spec, ctx);
    const page = z.object({
      total_results: z.int().nonnegative().optional(),
      results: z.array(row),
    });
    const payload =
      spec.endpoint === 'places/autocomplete'
        ? await this.readSupplemental(spec, ctx, (body) => page.safeParse(body).success)
        : await this.fetchSupplemental(spec, this.cacheKey(spec), ctx);
    ctx.signal.throwIfAborted();
    if (payload === undefined) throw serviceUnavailable('Additional name lookup unavailable.');
    const parsed = page.safeParse(payload);
    if (!parsed.success)
      throw serializationError('iNaturalist returned malformed name suggestions.', {
        endpoint: spec.endpoint,
      });
    const { total_results, results } = parsed.data;
    return total_results === undefined ? { results } : { total_results, results };
  }

  /** Word-start name matching or exact ID lookup; explicit pages browse names in ID order. */
  async autocompleteTaxa(
    params: NamePreferences & {
      q: string;
      rank?: string | undefined;
      limit: number;
      page?: number;
    },
    ctx: NameLookupContext,
  ): Promise<{ total: number; candidates: ResolvedCandidate[] }> {
    const browse = params.page !== undefined && !isNumericTaxonQuery(params.q);
    const payload = await this.requestNames<RawTaxon>(
      {
        endpoint: browse ? 'taxa' : 'taxa/autocomplete',
        params: {
          locale: params.locale,
          preferred_place_id: params.preferred_place_id,
          q: params.q,
          rank: params.rank,
          per_page: params.limit,
          ...(browse ? { page: params.page, order_by: 'id', order: 'asc' } : {}),
        },
      },
      ctx,
      SuggestedTaxon,
    );
    const candidates: ResolvedCandidate[] = [];
    for (const raw of readResultsArray(payload, browse ? 'taxa' : 'taxa/autocomplete')) {
      const record = projectTaxonRecord(raw);
      if (!record) continue;
      candidates.push({
        kind: 'taxon',
        id: record.id,
        name: record.name,
        ...(record.common_name ? { common_name: record.common_name } : {}),
        ...(record.rank ? { rank: record.rank } : {}),
        ...projectTaxonLifecycle(raw),
        ...(raw.matched_term ? { matched_term: raw.matched_term } : {}),
        ...(record.observations_count === undefined
          ? {}
          : { observations_count: record.observations_count }),
        ...(record.photo ? { photo: record.photo } : {}),
      });
    }
    return { total: payload.total_results ?? candidates.length, candidates };
  }

  /**
   * The scored cross-kind search. Each raw record is 11.8–15.5 KB and is
   * projected to the candidate fields before anything is returned.
   */
  async searchRecords(
    params: NamePreferences & {
      q: string;
      sources?: string | undefined;
      limit: number;
      page?: number;
      projectDescription?: boolean;
    },
    ctx: NameLookupContext,
  ): Promise<{ total: number; candidates: ResolvedCandidate[] }> {
    const payload = await this.requestNames<RawSearchResult>(
      {
        endpoint: 'search',
        params: {
          q: params.q,
          sources: params.sources,
          per_page: params.limit,
          page: params.page,
          locale: params.locale,
          preferred_place_id: params.preferred_place_id,
        },
      },
      ctx,
      TaxonSearchHit,
    );
    const results = readResultsArray(payload, 'search');

    const candidates: ResolvedCandidate[] = [];
    for (const hit of results) {
      const record = hit.record;
      const kind = SEARCH_TYPE_TO_KIND[hit.type ?? ''];
      if (!record || !kind || typeof record.id !== 'number') continue;
      const photo = projectPhoto(record.default_photo);
      const matched = hit.matches?.[0];
      candidates.push({
        kind,
        id: record.id,
        // `||`, not `??`: a member with no display name arrives as null or "".
        name: record.name || record.title || record.login || null,
        ...(kind === 'project' ? projectCandidate(record, params.projectDescription) : {}),
        ...(kind === 'user' && record.login ? { login: record.login } : {}),
        ...(record.preferred_common_name ? { common_name: record.preferred_common_name } : {}),
        ...(record.rank ? { rank: record.rank } : {}),
        // Place, project, and user records share this builder; lifecycle is a taxon's alone.
        ...(kind === 'taxon' ? projectTaxonLifecycle(record) : {}),
        ...(record.display_name ? { display_name: record.display_name } : {}),
        ...(record.slug ? { slug: record.slug } : {}),
        ...(matched ? { matched_term: matched } : {}),
        ...(typeof hit.score === 'number' ? { score: hit.score } : {}),
        ...(typeof record.observations_count === 'number'
          ? { observations_count: record.observations_count }
          : {}),
        ...(photo ? { photo } : {}),
      });
    }
    return { total: payload.total_results ?? candidates.length, candidates };
  }

  /**
   * Degradable broader taxon search used only after an unpaged, non-numeric,
   * alphanumeric `type: "taxon"` autocomplete returns zero hits. Operational,
   * upstream, and daily-budget failures degrade to `{ ok: false }` while caller
   * cancellation and programmer errors propagate untouched.
   */
  async searchTaxaFallback(
    q: string,
    ctx: Context,
    preferences: NamePreferences = {},
  ): Promise<{ ok: true; total: number; candidates: ResolvedCandidate[] } | { ok: false }> {
    const result = await optionalNameLookup(ctx, (bounded) =>
      this.searchRecords({ q, sources: 'taxa', limit: 100, ...preferences }, bounded),
    );
    if (!result) return { ok: false };
    const candidates = result.candidates.filter((candidate) => candidate.kind === 'taxon');
    return { ok: true, total: result.total, candidates };
  }

  // ─── Places ─────────────────────────────────────────────────────────────────

  /** A valid empty results array means none of these IDs resolved. */
  async getPlaces(ids: readonly number[], ctx: Context): Promise<ProjectedPlace[]> {
    const payload = await this.request<unknown>({ endpoint: 'places', path: ids.join(',') }, ctx);
    const parsed = PlaceEnvelope.safeParse(payload);
    if (!parsed.success)
      throw serializationError(
        'iNaturalist returned malformed place records.',
        { endpoint: 'places' },
        { cause: parsed.error },
      );
    return parsed.data.results.map(projectPlace);
  }

  /** Display-name prefix or analyzed-word matching; upstream caps size at 20 with no offset. */
  async autocompletePlaces(
    q: string,
    perPage: number,
    ctx: NameLookupContext,
  ): Promise<{ total: number; places: ProjectedPlace[] }> {
    const payload = await this.requestNames<RawPlace>(
      { endpoint: 'places/autocomplete', params: { q, per_page: perPage } },
      ctx,
      PlaceEnvelope.shape.results.element,
    );
    const places = readResultsArray(payload, 'places/autocomplete').map(projectPlace);
    return { total: payload.total_results ?? places.length, places };
  }

  /** Places covering a map area. `results` here is an object, not an array. */
  async nearbyPlaces(
    bbox: { nelat: number; nelng: number; swlat: number; swlng: number },
    perPage: number,
    ctx: Context,
  ): Promise<{ total: number; standard: ProjectedPlace[]; community: ProjectedPlace[] }> {
    const payload = await this.request<{
      total_results?: number;
      results?: { standard?: RawPlace[]; community?: RawPlace[] };
    }>({ endpoint: 'places/nearby', params: { ...bbox, per_page: perPage } }, ctx);

    const standard = (payload.results?.standard ?? []).map(projectPlace);
    const community = (payload.results?.community ?? []).map(projectPlace);
    return {
      total: payload.total_results ?? standard.length + community.length,
      standard,
      community,
    };
  }

  /** Identification ID is the stable sort key and exclusive cursor. */
  async searchIdentifications(
    filters: QueryParams,
    pagination: { per_page: number; page: number } | { per_page: number; id_below: string },
    ctx: Context,
    preferences: NamePreferences = {},
  ) {
    const parsed = IdentificationPage.safeParse(
      await this.request(
        {
          endpoint: 'identifications',
          params: { ...filters, ...preferences, ...pagination, order_by: 'id', order: 'desc' },
        },
        ctx,
      ),
    );
    if (!parsed.success)
      throw serializationError(
        'iNaturalist returned an invalid identification page. Retry the search.',
      );

    const rows = parsed.data.results;

    // Tier 1 (0 extra requests): index named taxa already embedded in this page.
    const embeddedIdentTaxa = new Map<number, ParsedIdentificationTaxon>();
    const pageObservationTaxa = new Map<number, ParsedIdentificationTaxon>();
    for (const row of rows) {
      for (const embedded of row.observation?.identifications ?? []) {
        if (
          embedded.taxon &&
          embedded.taxon.name !== null &&
          !embeddedIdentTaxa.has(embedded.taxon.id)
        ) {
          embeddedIdentTaxa.set(embedded.taxon.id, embedded.taxon);
        }
      }
      const obsTaxon = row.observation?.taxon;
      if (obsTaxon && obsTaxon.name !== null && !pageObservationTaxa.has(obsTaxon.id)) {
        pageObservationTaxa.set(obsTaxon.id, obsTaxon);
      }
    }

    const tier1Taxa = rows.map((row) => {
      if (!row.taxon || row.taxon.name !== null) return row.taxon;
      const taxonId = row.taxon.id;
      const exactEmbedded = row.observation?.identifications?.find(
        (oi) => oi.id === row.id && oi.taxon?.id === taxonId && oi.taxon.name !== null,
      )?.taxon;
      const source =
        exactEmbedded ?? embeddedIdentTaxa.get(taxonId) ?? pageObservationTaxa.get(taxonId);
      return source ? mergeIdentificationTaxon(row.taxon, source) : row.taxon;
    });

    // Tier 2 (supplemental fallback): only for IDs still unnamed after Tier 1.
    const stillUnnamedIds = [
      ...new Set(
        tier1Taxa
          .filter(
            (taxon): taxon is ParsedIdentificationTaxon => taxon !== null && taxon.name === null,
          )
          .map((taxon) => taxon.id),
      ),
    ];

    const fallbackTaxa = new Map<number, ParsedIdentificationTaxon>();
    if (stillUnnamedIds.length > 0) {
      ctx.signal.throwIfAborted();
      const cachedReads = await Promise.all(
        stillUnnamedIds.map(async (id) => {
          const cached = await this.readCache<unknown>(
            this.cacheKey({ endpoint: 'taxa', path: String(id), params: preferences }),
            ctx,
          );
          return [id, cached] as const;
        }),
      );
      ctx.signal.throwIfAborted();

      const uncachedIds: number[] = [];
      for (const [id, cached] of cachedReads) {
        const parsedCached = TaxaBatchEnvelope.safeParse(cached);
        const match = parsedCached.success
          ? parsedCached.data.results.find((entry) => entry.id === id && entry.name !== null)
          : undefined;
        if (match) fallbackTaxa.set(id, match);
        else uncachedIds.push(id);
      }

      if (uncachedIds.length > 0) {
        uncachedIds.sort((a, b) => a - b);
        for (let offset = 0; offset < uncachedIds.length; offset += 200) {
          const chunk = uncachedIds.slice(offset, offset + 200);
          const payload = await this.readSupplemental(
            {
              endpoint: 'taxa',
              params: { id: chunk, is_active: 'any', per_page: chunk.length, ...preferences },
            },
            ctx,
            (body) => TaxaBatchEnvelope.safeParse(body).success,
          );
          ctx.signal.throwIfAborted();
          const parsedBatch = TaxaBatchEnvelope.safeParse(payload);
          if (!parsedBatch.success) continue;
          for (const entry of parsedBatch.data.results) {
            if (entry.name !== null && !fallbackTaxa.has(entry.id)) {
              fallbackTaxa.set(entry.id, entry);
            }
          }
        }
      }
    }

    return {
      total_results: parsed.data.total_results,
      identifications: rows.map((raw, index) => {
        const tier1 = tier1Taxa[index] ?? null;
        const fallback = tier1?.name === null ? fallbackTaxa.get(tier1.id) : undefined;
        const resolvedTaxon = tier1 && fallback ? mergeIdentificationTaxon(tier1, fallback) : tier1;
        return {
          id: raw.id,
          ...proposalFields({ ...raw, taxon: resolvedTaxon }),
          current: raw.current ?? null,
          from_vision: raw.vision ?? null,
          own_observation: raw.own_observation,
          observation: raw.observation
            ? {
                id: raw.observation.id,
                taxon: projectTaxonSummary(raw.observation.taxon),
                quality_grade: raw.observation.quality_grade ?? null,
                observed_on: raw.observation.observed_on,
                observer: raw.observation.user?.login ?? null,
                place_guess: raw.observation.place_guess,
              }
            : null,
        };
      }),
    };
  }

  /** Buckets cover the whole filter set. Missing buckets have no inferred count. */
  async identificationCategories(filters: QueryParams, ctx: Context) {
    const spec = { endpoint: 'identifications/categories', params: filters } as const;
    const parsed = CategoryPage.safeParse(
      await this.fetchSupplemental(spec, this.cacheKey(spec), ctx),
    );
    ctx.signal.throwIfAborted();
    return parsed.success ? parsed.data.results : null;
  }

  // ─── Observations ───────────────────────────────────────────────────────────

  async searchObservations(
    params: QueryParams,
    include: ReadonlySet<ObservationExpansion>,
    ctx: Context,
    preloadedTerms?: ControlledTerm[] | null,
  ): Promise<{
    total: number;
    observations: ProjectedObservation[];
    controlledTerms?: ControlledTerm[];
  }> {
    const [controlledTerms, payload] = await Promise.all([
      include.has('annotations') && preloadedTerms === undefined
        ? this.getControlledTerms(ctx)
        : preloadedTerms,
      this.request<INaturalistEnvelope<RawObservation>>({ endpoint: 'observations', params }, ctx),
    ]);
    const terms = controlledTerms ? buildControlledTermIndex(controlledTerms) : undefined;
    const observations = (payload.results ?? []).map((raw) =>
      projectObservation(raw, { include, ...(terms ? { terms } : {}) }),
    );
    return {
      total: payload.total_results ?? observations.length,
      observations,
      ...(controlledTerms ? { controlledTerms } : {}),
    };
  }

  /**
   * Resolves a batch of observation ids in one upstream request. Unresolvable
   * ids are omitted from the response rather than reported, so the requested set
   * is reconciled against what came back and the misses are named per id.
   * A repeated id is requested and reported once. Upstream answers the batch
   * sorted by id as a string, so the records are put back in the order they
   * were asked for.
   *
   * The identification and comment threads and the filled observation fields
   * share one `arrayLimit` entry budget across the distinct records that came
   * back — `threadCap` of that count per array per record, from absolute index
   * `arrayOffset` of each array sorted by id — so a heavily discussed record
   * cannot carry a reply many times the size of the rest of the batch. Detail is
   * never cached: every page re-downloads the whole record.
   */
  async getObservations(
    ids: readonly number[],
    include: ReadonlySet<ObservationExpansion>,
    ctx: Context,
    {
      arrayOffset = 0,
      arrayLimit,
      ...preferences
    }: NamePreferences & { arrayOffset?: number; arrayLimit?: number } = {},
  ): Promise<{ observations: ProjectedObservation[]; unresolved: number[] }> {
    const requested = [...new Set(ids)];
    const [terms, payload] = await Promise.all([
      include.has('annotations') ? this.getControlledTermIndex(ctx) : undefined,
      this.request<INaturalistEnvelope<RawObservation>>(
        { endpoint: 'observations', path: requested.join(','), params: preferences },
        ctx,
      ),
    ]);

    const byId = new Map((payload.results ?? []).map((raw) => [raw.id, raw]));
    const resolved = requested.flatMap((id) => byId.get(id) ?? []);
    const arrayPage = { offset: arrayOffset, size: threadCap(resolved.length, arrayLimit) };
    const observations = resolved.map((raw) =>
      projectObservation(raw, {
        include,
        detail: true,
        arrayPage,
        ...(terms ? { terms } : {}),
      }),
    );
    return { observations, unresolved: requested.filter((id) => !byId.has(id)) };
  }

  // ─── Aggregates ─────────────────────────────────────────────────────────────

  /** Resolve all exclusion IDs before the upstream can silently ignore one. */
  getExcludedTaxa(ids: number[], ctx: Context) {
    return lookupTaxa(ids, (endpoint, params) => this.request({ endpoint, params }, ctx));
  }

  /** Rank groups across the full cohort, then resolve common names for this page. */
  getGroupCounts(
    groupBy: GroupBy,
    params: QueryParams & { page: number; per_page: number },
    ctx: Context,
  ) {
    return groupCounts(groupBy, params, (endpoint, query) =>
      this.request({ endpoint, params: query }, ctx),
    );
  }

  /**
   * Leaf taxa in an area, pre-aggregated upstream and ranked by count.
   * Positions are absolute, counted from the page offset against the raw row
   * index — so a row dropped for carrying no taxon leaves a gap rather than
   * renumbering the rows after it.
   */
  async getSpeciesCounts(
    params: QueryParams & { page: number; per_page: number },
    ctx: Context,
  ): Promise<{ total: number; species: SpeciesCount[] }> {
    const payload = await this.request<INaturalistEnvelope<RawTaxonCount>>(
      { endpoint: 'observations/species_counts', params },
      ctx,
    );
    const offset = (params.page - 1) * params.per_page;
    const species = (payload.results ?? [])
      .map((raw, index) =>
        projectSpeciesCount(
          raw,
          offset + index + 1,
          typeof params.place_id === 'number' ? params.place_id : undefined,
        ),
      )
      .filter((row): row is SpeciesCount => row !== null);
    return { total: payload.total_results ?? species.length, species };
  }

  /**
   * Phenology buckets for one interval. Upstream nests the table under the
   * interval name, so the interval that was requested is what reads it back.
   */
  async getHistogram(
    params: QueryParams & { interval: string },
    ctx: Context,
  ): Promise<HistogramBucket[]> {
    const payload = await this.request<RawHistogram>(
      { endpoint: 'observations/histogram', params },
      ctx,
    );
    return histogramBuckets(payload, params.interval);
  }

  /**
   * Monthly phenology curves for every annotation attribute/value pair recorded
   * in the cohort, sorted descending by `total` with deterministic id tie-breaks.
   * Uses the primary request pipeline (pacing, retry, 422 mapping, 1 h cache).
   */
  async getAnnotationSeries(params: QueryParams, ctx: Context): Promise<AnnotationSeries[]> {
    const payload = await this.request<INaturalistEnvelope<RawPopularFieldValue>>(
      { endpoint: 'observations/popular_field_values', params },
      ctx,
    );
    return readResultsArray(payload, 'observations/popular_field_values')
      .map(projectAnnotationSeries)
      .sort(
        (a, b) =>
          b.total - a.total ||
          (a.term_id ?? Number.POSITIVE_INFINITY) - (b.term_id ?? Number.POSITIVE_INFINITY) ||
          (a.term_value_id ?? Number.POSITIVE_INFINITY) -
            (b.term_value_id ?? Number.POSITIVE_INFINITY),
      );
  }

  /**
   * One page of a leaderboard, normalised across the two endpoints' differing
   * result shapes. Ranks are absolute, counted from the page offset.
   */
  async getLeaderboard(
    kind: LeaderboardKind,
    params: QueryParams & { page: number; per_page: number },
    ctx: Context,
  ): Promise<{ total: number; entries: LeaderboardEntry[] }> {
    const payload = await this.request<INaturalistEnvelope<RawLeaderboardEntry>>(
      {
        endpoint: kind === 'observers' ? 'observations/observers' : 'observations/identifiers',
        params,
      },
      ctx,
    );
    const offset = (params.page - 1) * params.per_page;
    const entries = (payload.results ?? []).map((raw, index) =>
      projectLeaderboardEntry(raw, offset + index + 1, kind),
    );
    return { total: payload.total_results ?? entries.length, entries };
  }

  /**
   * The confusion graph. Each upstream result is a full 5.7–11.7 KB taxon
   * record and the endpoint publishes no page size, so the whole set arrives
   * and is projected before the caller's own limit is applied.
   */
  async getSimilarSpecies(
    params: QueryParams,
    ctx: Context,
  ): Promise<{ total: number; similar: SimilarSpecies[] }> {
    const payload = await this.request<INaturalistEnvelope<RawTaxonCount>>(
      { endpoint: 'identifications/similar_species', params },
      ctx,
    );
    const similar = (payload.results ?? [])
      .map((raw) =>
        projectSimilarSpecies(
          raw,
          typeof params.place_id === 'number' ? params.place_id : undefined,
        ),
      )
      .filter((row): row is SimilarSpecies => row !== null);
    return { total: payload.total_results ?? similar.length, similar };
  }

  /**
   * The taxon profile, projected. Returns `null` for the empty `results` array
   * upstream answers a missing id with — it never returns a 404.
   */
  async getTaxon(
    taxonId: number,
    ctx: Context,
    { place_id, ...preferences }: NamePreferences & { all_names?: true; place_id?: number } = {},
  ): Promise<ProjectedTaxonDocument | null> {
    const separate = place_id !== undefined && place_id !== preferences.preferred_place_id;
    const bounded = separate
      ? {
          ...ctx,
          signal: AbortSignal.any([
            ctx.signal,
            AbortSignal.timeout(
              Math.max(0, Date.parse(ctx.timestamp) + SUPPLEMENTAL_CUTOFF_MS - Date.now()),
            ),
          ]),
        }
      : ctx;
    const path = String(taxonId);
    const payload = await this.request<INaturalistEnvelope<RawTaxonDocument>>(
      { endpoint: 'taxa', path, params: preferences },
      bounded,
    );
    bounded.signal.throwIfAborted();
    const raw = payload.results?.[0];
    const doc = projectTaxonDocument(raw, preferences.all_names);
    if (!doc || place_id === undefined) return doc;
    // A different preferred place also changes common names throughout the profile.
    const source = separate
      ? (
          await this.request<INaturalistEnvelope<RawTaxonDocument>>(
            {
              endpoint: 'taxa',
              path,
              params: { preferred_place_id: place_id },
              establishmentLookup: true,
            },
            bounded,
          )
        ).results?.[0]
      : raw;
    bounded.signal.throwIfAborted();
    if (source?.id !== taxonId || doc.id !== taxonId)
      throw serializationError(
        'iNaturalist did not return the requested taxon for its establishment lookup. Retry the lookup.',
      );
    return { ...doc, establishment: projectEstablishment(source, place_id) };
  }

  /**
   * Best-effort follow-up to a successful scoped query. Read the profile cache
   * before projection, since the profile defaults a missing is_active to false.
   * Never let a mismatched or malformed follow-up populate the profile cache.
   */
  async getTaxonLifecycle(
    taxonId: number,
    ctx: Context,
  ): Promise<ReturnType<typeof projectTaxonLifecycle>> {
    const payload = await this.readSupplemental(
      { endpoint: 'taxa', path: String(taxonId) },
      ctx,
      (body) => isCacheableTaxonProfile(body, taxonId),
    );
    const parsed = TaxonStatusEnvelope.safeParse(payload);
    if (!parsed.success || parsed.data.results[0].id !== taxonId) return {};
    const [raw] = parsed.data.results;
    const ids = SuccessorIds.safeParse(raw.current_synonymous_taxon_ids);
    if (!ids.success) {
      return { is_active: raw.is_active };
    }
    return projectTaxonLifecycle({
      is_active: raw.is_active,
      current_synonymous_taxon_ids: ids.data ?? null,
    });
  }

  /**
   * Best-effort follow-up to check annotation filter IDs against the shared
   * 24-hour `/controlled_terms` cache without blocking or failing primary queries.
   */
  async getControlledTermsSupplemental(ctx: Context): Promise<ControlledTerm[] | undefined> {
    const payload = await this.readSupplemental(
      { endpoint: 'controlled_terms' },
      ctx,
      isCacheableControlledTerms,
    );
    const parsed = ControlledTermsEnvelope.safeParse(payload);
    if (!parsed.success) return;
    return parsed.data.results.map(projectControlledTerm);
  }

  private async readSupplemental(
    spec: RequestSpec,
    ctx: Context,
    shouldCache: (payload: unknown) => boolean,
  ): Promise<unknown> {
    ctx.signal.throwIfAborted();
    const key = this.cacheKey(spec);
    const cached = await this.readCache<unknown>(key, ctx);
    ctx.signal.throwIfAborted();
    const payload = cached ?? (await this.fetchSupplemental(spec, key, ctx, shouldCache));
    ctx.signal.throwIfAborted();
    return payload;
  }

  /**
   * Non-blocking supplemental lookup: waits for free start windows in strict
   * FIFO order without reserving slots or start times, re-reading the cache
   * after waits and coalescing concurrent same-tenant misses with per-caller
   * signal and deadline isolation.
   */
  private async fetchSupplemental(
    spec: RequestSpec,
    key: string,
    ctx: Context,
    shouldCache?: (payload: unknown) => boolean,
  ): Promise<unknown> {
    ctx.signal.throwIfAborted();
    const now = Date.now();
    /**
     * Primaries stay in primaryQueue until dispatch, so each queued primary and
     * earlier FIFO supplemental check still needs one interval beyond
     * nextStartAt. Account for those starts without reserving them or extending
     * the caller cutoff.
     */
    const queuedStarts = this.primaryQueue.length + this.supplementalQueue.length;
    const deadline = Math.min(
      Math.max(now, this.nextStartAt) +
        queuedStarts * this.minRequestIntervalMs +
        SUPPLEMENTAL_FETCH_MS,
      Date.parse(ctx.timestamp) + SUPPLEMENTAL_CUTOFF_MS,
    );
    if (now >= deadline) return;

    const coalesceKey = `${ctx.tenantId ?? ''}:${key}`;
    let entry = this.supplementalInFlight.get(coalesceKey);
    const created = entry === undefined;
    if (!entry) {
      if (Math.max(now, this.nextStartAt) + MIN_FETCH_WINDOW_MS > deadline) return;
      if (
        now >= this.nextStartAt &&
        this.supplementalQueue.length === 0 &&
        this.active >= this.maxConcurrentRequests
      ) {
        return;
      }
      entry = {
        coalesceKey,
        controller: new AbortController(),
        deferred: false,
        dispatched: false,
        key,
        settled: false,
        shouldCache,
        spec,
        waiters: new Set(),
      };
      this.supplementalInFlight.set(coalesceKey, entry);
      this.supplementalQueue.push(entry);
    }

    const activeEntry = entry;
    return await new Promise<unknown>((resolve, reject) => {
      let detached = false;
      let waiter: SupplementalWaiter;
      const detach = () => {
        if (detached) return;
        detached = true;
        clearTimeout(deadlineTimer);
        ctx.signal.removeEventListener('abort', onAbort);
        activeEntry.waiters.delete(waiter);
      };
      const onAbort = () => {
        detach();
        if (activeEntry.waiters.size === 0 && !activeEntry.settled) {
          this.cancelSupplementalEntry(activeEntry, ctx.signal.reason);
        }
        reject(ctx.signal.reason);
      };
      const onDeadline = () => {
        detach();
        if (activeEntry.waiters.size === 0 && !activeEntry.settled) {
          this.cancelSupplementalEntry(
            activeEntry,
            new DOMException('Supplemental lookup timed out.', 'TimeoutError'),
          );
        }
        resolve(undefined);
      };
      const deadlineTimer = setTimeout(onDeadline, Math.max(0, deadline - Date.now()));
      ctx.signal.addEventListener('abort', onAbort, { once: true });
      waiter = {
        ctx,
        deadline,
        reject: (err) => {
          detach();
          reject(err);
        },
        resolve: (payload) => {
          detach();
          resolve(payload);
        },
      };
      activeEntry.waiters.add(waiter);

      if (created) {
        this.pumpSupplementalQueue();
        if (!activeEntry.dispatched && !activeEntry.settled) {
          activeEntry.deferred = true;
        }
      }
    });
  }

  private clearSupplementalTimer(): void {
    if (this.supplementalTimer !== undefined) {
      clearTimeout(this.supplementalTimer);
      this.supplementalTimer = undefined;
      this.supplementalTimerTarget = Number.POSITIVE_INFINITY;
    }
  }

  private armSupplementalTimer(targetAt: number): void {
    if (this.supplementalTimer !== undefined && this.supplementalTimerTarget <= targetAt) {
      return;
    }
    this.clearSupplementalTimer();
    const delay = Math.max(0, targetAt - Date.now());
    this.supplementalTimerTarget = targetAt;
    this.supplementalTimer = setTimeout(() => {
      this.supplementalTimer = undefined;
      this.supplementalTimerTarget = Number.POSITIVE_INFINITY;
      this.pumpSupplementalQueue();
    }, delay);
  }

  private evictSupplementalInFlight(entry: SupplementalEntry): void {
    if (this.supplementalInFlight.get(entry.coalesceKey) === entry) {
      this.supplementalInFlight.delete(entry.coalesceKey);
    }
  }

  private removeQueuedSupplemental(entry: SupplementalEntry): boolean {
    const wasHead = this.supplementalQueue[0] === entry;
    if (!entry.dispatched) {
      entry.dispatched = true;
      const idx = this.supplementalQueue.indexOf(entry);
      if (idx !== -1) this.supplementalQueue.splice(idx, 1);
    }
    return wasHead;
  }

  private cancelSupplementalEntry(entry: SupplementalEntry, reason: unknown): void {
    entry.settled = true;
    this.evictSupplementalInFlight(entry);
    const wasHead = this.removeQueuedSupplemental(entry);
    entry.controller.abort(reason);
    if (wasHead || this.supplementalQueue.length === 0) {
      this.clearSupplementalTimer();
      this.pumpSupplementalQueue();
    }
  }

  private settleSupplementalEntry(entry: SupplementalEntry, payload: unknown): void {
    if (entry.settled) return;
    entry.settled = true;
    this.evictSupplementalInFlight(entry);
    this.removeQueuedSupplemental(entry);
    for (const waiter of [...entry.waiters]) {
      waiter.resolve(payload);
    }
  }

  private rejectSupplementalEntry(entry: SupplementalEntry, err: unknown): void {
    if (entry.settled) return;
    entry.settled = true;
    this.evictSupplementalInFlight(entry);
    this.removeQueuedSupplemental(entry);
    for (const waiter of [...entry.waiters]) {
      waiter.reject(err);
    }
  }

  private maxWaiterDeadline(entry: SupplementalEntry): number {
    let max = 0;
    for (const waiter of entry.waiters) {
      if (waiter.deadline > max) max = waiter.deadline;
    }
    return max;
  }

  private liveWaiter(entry: SupplementalEntry): SupplementalWaiter | undefined {
    for (const waiter of entry.waiters) {
      if (!waiter.ctx.signal.aborted) return waiter;
    }
    return;
  }

  private async readCacheForEntry(entry: SupplementalEntry): Promise<unknown> {
    for (const waiter of [...entry.waiters]) {
      if (waiter.ctx.signal.aborted) continue;
      try {
        return await this.readCache<unknown>(entry.key, waiter.ctx);
      } catch (err) {
        if (waiter.ctx.signal.aborted) continue;
        throw err;
      }
    }
    return null;
  }

  private async writeCacheForEntry(
    entry: SupplementalEntry,
    payload: unknown,
    ttl: number,
  ): Promise<void> {
    for (const waiter of [...entry.waiters]) {
      if (waiter.ctx.signal.aborted) continue;
      try {
        await this.writeCache(entry.key, payload, ttl, waiter.ctx);
        return;
      } catch (err) {
        if (waiter.ctx.signal.aborted) continue;
        throw err;
      }
    }
  }

  private pumpSupplementalQueue(): void {
    if (this.supplementalProcessing || this.supplementalTimer !== undefined) return;
    void this.drainSupplementalQueue();
  }

  private async drainSupplementalQueue(): Promise<void> {
    this.supplementalProcessing = true;
    try {
      for (;;) {
        const entry = this.supplementalQueue[0];
        if (!entry) {
          this.clearSupplementalTimer();
          break;
        }
        if (entry.settled || entry.waiters.size === 0) {
          this.removeQueuedSupplemental(entry);
          continue;
        }

        if (entry.deferred && CACHE_TTL_SECONDS[entry.spec.endpoint] !== undefined) {
          let cached: unknown;
          try {
            cached = await this.readCacheForEntry(entry);
          } catch (err) {
            this.rejectSupplementalEntry(entry, err);
            continue;
          }
          if (entry.settled || entry.waiters.size === 0) {
            this.removeQueuedSupplemental(entry);
            continue;
          }
          if (cached !== null) {
            this.settleSupplementalEntry(entry, cached);
            continue;
          }
        }

        const now = Date.now();
        if (this.primaryQueue.length > 0) {
          this.pumpPrimaryQueue(now);
        }
        const maxDeadline = this.maxWaiterDeadline(entry);
        if (Math.max(now, this.nextStartAt) + MIN_FETCH_WINDOW_MS > maxDeadline) {
          this.settleSupplementalEntry(entry, undefined);
          continue;
        }
        if (now < this.nextStartAt) {
          entry.deferred = true;
          this.armSupplementalTimer(this.nextStartAt);
          break;
        }
        if (this.active >= this.maxConcurrentRequests) {
          this.settleSupplementalEntry(entry, undefined);
          continue;
        }

        entry.dispatched = true;
        this.supplementalQueue.shift();
        void this.executeSupplementalFetch(entry, now);
      }
    } finally {
      this.supplementalProcessing = false;
    }
  }

  private async executeSupplementalFetch(entry: SupplementalEntry, now: number): Promise<void> {
    const waiter = this.liveWaiter(entry);
    if (!waiter) {
      this.evictSupplementalInFlight(entry);
      return;
    }
    try {
      this.consumeBudget();
    } catch (err) {
      this.finishSupplementalError(entry, err);
      return;
    }
    this.active += 1;
    this.nextStartAt = now + this.minRequestIntervalMs;
    let payload: unknown;
    try {
      const url = this.buildUrl(entry.spec);
      payload = await this.fetchJson(url, entry.spec.endpoint, waiter.ctx, {
        redirect: 'manual',
        signal: entry.controller.signal,
      });
    } catch (err) {
      this.finishSupplementalError(entry, preferredPlaceError(err, entry.spec) ?? err);
      return;
    } finally {
      this.releaseSlot();
    }

    if (entry.settled || entry.waiters.size === 0) {
      this.evictSupplementalInFlight(entry);
      return;
    }

    const ttl = CACHE_TTL_SECONDS[entry.spec.endpoint];
    if (ttl !== undefined && (entry.shouldCache === undefined || entry.shouldCache(payload))) {
      try {
        await this.writeCacheForEntry(entry, payload, ttl);
      } catch (err) {
        this.rejectSupplementalEntry(entry, err);
        return;
      }
    }

    this.settleSupplementalEntry(entry, payload);
  }

  private finishSupplementalError(entry: SupplementalEntry, err: unknown): void {
    if (entry.settled || entry.waiters.size === 0 || entry.controller.signal.aborted) {
      this.evictSupplementalInFlight(entry);
      return;
    }
    if (isDegradableSupplementalError(err)) {
      this.settleSupplementalEntry(entry, undefined);
      return;
    }
    this.rejectSupplementalEntry(entry, err);
  }
}

/**
 * Turns the upstream failures that carry meaning into typed ones. All are 422s
 * a caller can fix, told apart by the body: `Unknown taxon_id N` names an id
 * that does not exist, `Taxon N is not genus or finer` names a real taxon too
 * coarse for `/identifications/similar_species`, `Unknown user_id X` names an
 * observer that does not exist — upstream words an unknown `user_login` the
 * same way — `Unknown ident_user_id: [X]` and `Unknown unobserved_by_user_id X`
 * name the user behind those two selectors, and `Unknown project_id: [X]` a
 * project. The reason each carries
 * is what routes the agent to its recovery: the framework fills the calling
 * tool's declared `recovery` for that reason onto the wire.
 *
 * The upstream path stays out of the returned `data`: that object reaches the
 * caller on `structuredContent.error.data`, where the REST path names nothing
 * the caller can act on that the recovery hint does not already say. `request`
 * already logs the endpoint against this same request, which is where triage
 * reads it.
 */
function readResultsArray<T>(payload: INaturalistEnvelope<T>, endpoint: Endpoint): T[] {
  if (
    typeof payload !== 'object' ||
    payload === null ||
    (payload.results !== undefined && !Array.isArray(payload.results))
  ) {
    throw serializationError('iNaturalist returned an unexpected response envelope.', {
      endpoint,
    });
  }
  return payload.results ?? [];
}

/** A search query can echo error-like text. Match only the precise API error for the sent ID. */
function preferredPlaceError(err: unknown, spec: RequestSpec) {
  const place = spec.params?.preferred_place_id;
  if (
    typeof place !== 'number' ||
    !(err instanceof McpError) ||
    err.data?.status !== 422 ||
    typeof err.data.body !== 'string'
  )
    return;
  const expected = `Unknown preferred_place_id ${place}`;
  const body = err.data.body.trim();
  if (body !== expected) {
    if (!body.startsWith('{')) return;
    let value: unknown;
    try {
      value = JSON.parse(body);
    } catch (error) {
      if (error instanceof SyntaxError) return;
      throw error;
    }
    if (!z.object({ error: z.literal(expected) }).safeParse(value).success) return;
  }
  const field = spec.establishmentLookup ? 'place_id' : 'names_place_id';
  return validationError(`iNaturalist does not recognize that ${field}.`, {
    reason: 'unknown_place_id',
    retryable: false,
  });
}

function mapUpstreamError(err: unknown, spec: RequestSpec): unknown {
  if (!(err instanceof McpError)) return err;
  const preference = preferredPlaceError(err, spec);
  if (preference) return preference;
  const { endpoint } = spec;
  // /v1/search takes none of the ID filter parameters below; do not let an
  // echoed query string in a 422 body spoof a typed unknown_*_id error.
  if (endpoint === 'search') return err;
  const status = err.data?.status;
  const body = err.data?.body;
  if (status !== 422 || typeof body !== 'string') return err;
  if (body.includes('Unknown taxon_id')) {
    return validationError('iNaturalist does not recognize that taxon_id.', {
      reason: 'unknown_taxon_id',
      retryable: false,
    });
  }
  if (body.includes('Unknown place_id')) {
    return validationError('iNaturalist does not recognize that place_id.', {
      reason: 'unknown_place_id',
      retryable: false,
    });
  }
  if (body.includes('is not genus or finer')) {
    return validationError(
      'iNaturalist lists look-alikes only for a genus or a finer rank, and that taxon_id is coarser.',
      { reason: 'taxon_rank_too_coarse', retryable: false },
    );
  }
  for (const field of ['ident_user_id', 'unobserved_by_user_id'] as const) {
    if (body.includes(`Unknown ${field}`)) {
      return validationError(`iNaturalist does not recognize the user given as ${field}.`, {
        reason: 'unknown_user',
        retryable: false,
      });
    }
  }
  if (body.includes('Unknown user_id')) {
    return validationError(
      endpoint === 'identifications'
        ? 'iNaturalist does not recognize that identifier.'
        : 'iNaturalist does not recognize that observer.',
      {
        reason: 'unknown_user',
        retryable: false,
      },
    );
  }
  if (body.includes('Unknown project_id')) {
    return validationError('iNaturalist does not recognize that project_id.', {
      reason: 'unknown_project_id',
      retryable: false,
    });
  }
  return err;
}

// ─── Init / Accessor ──────────────────────────────────────────────────────────

let _service: INaturalistService | undefined;

export function initINaturalistService(): void {
  _service = new INaturalistService(getServerConfig());
}

export function getINaturalistService(): INaturalistService {
  if (!_service) {
    throw new Error(
      'INaturalistService not initialized — call initINaturalistService() in setup()',
    );
  }
  return _service;
}
