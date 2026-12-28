# Developer Protocol

**Server:** inaturalist-mcp-server
**Version:** 0.6.0
**Framework:** [@cyanheads/mcp-ts-core](https://www.npmjs.com/package/@cyanheads/mcp-ts-core) `^0.13.29`
**Engines:** Bun ≥1.5.0, Node ≥24.0.0
**MCP SDK:** `@modelcontextprotocol/server` ^2.6.0
**Zod:** ^4.6.7

> **Read the framework docs first:** `node_modules/@cyanheads/mcp-ts-core/CLAUDE.md` contains the full API reference — builders, Context, error codes, exports, patterns. This file covers server-specific conventions only.

---

## Domain

Read-only, keyless access to the iNaturalist v1 API (`https://api.inaturalist.org/v1/`) — georeferenced citizen-science sightings, current and non-current identifications (withdrawals and taxon-change replacements) across records, the community thread behind each record, taxon profiles, phenology histograms, the similar-species confusion graph, places, controlled vocabularies, and observer/identifier leaderboards. Eleven tools, two domain resource templates, one published caller skill with SDK skill discovery/resource surfaces, no prompts, one service.

`docs/design.md` is the as-built contract: the response projection tables, route limits and payload measurements, the input-validation rules, the licensing posture, and a Decisions Log explaining why each is the way it is. Read it before changing a tool's surface — most of what looks arbitrary was measured against the live API.

Two upstream properties shape every decision and are treated as engineering constraints rather than caveats:

- **Responses are enormous and cannot be trimmed upstream.** The `fields=` partial-response parameter is accepted and ignored, so every response is projected in-process.
- **The API silently widens a query it does not understand.** An unknown parameter name returns HTTP 200 and the entire global index; a malformed date drops the date filter. Every parameter is sent from a per-endpoint allowlist, and anything upstream would widen, narrow to zero, or 500 on is rejected in-process first — except inputs upstream indexes beyond its published vocabulary or text analyzer (unlisted annotation IDs and non-whitespace symbol/emoji `q`), which run upstream and disclose mismatches or recovery post-fetch.

---

## What's Next?

When the user asks what's next or needs direction, suggest options based on the current project state. Common next steps:

1. **Re-run the `setup` skill** — ensures CLAUDE.md, skills, structure, and metadata are populated and up to date with the current codebase
2. **Run the `design-mcp-server` skill** — if the tool/resource surface hasn't been mapped yet, work through domain design
3. **Add tools/resources/prompts** — scaffold new definitions using the `add-tool`, `add-app-tool`, `add-resource`, `add-prompt` skills
4. **Add services** — scaffold domain service integrations using the `add-service` skill
5. **Add tests** — scaffold tests for existing definitions using the `add-test` skill
6. **Field-test definitions** — exercise tools/resources/prompts with real inputs using the `field-test` skill, get a report of issues and pain points
7. **Run `devcheck`** — lint, format, typecheck, and security audit
8. **Run the `security-pass` skill** — audit handlers for MCP-specific security gaps: output injection, scope blast radius, input sinks, tenant isolation
9. **Run the `polish-docs-meta` skill** — finalize README, CHANGELOG, metadata, and agent protocol for shipping
10. **Run the `maintenance` skill** — investigate changelogs, adopt upstream changes, and sync skills after `bun update --latest`

Tailor suggestions to what's actually missing or stale — don't recite the full list every time.

---

## Core Rules

- **Logic throws, framework catches.** Tool/resource handlers are pure — throw on failure, no `try/catch`. Plain `Error` is fine; the framework catches, classifies, and formats. Use error factories (`notFound()`, `validationError()`, etc.) when the error code matters.
- **Use `ctx.log`** for request-scoped logging. No `console` calls.
- **Use `ctx.state`** for tenant-scoped storage. Never access persistence directly.
- **Need input the caller didn't supply?** `return ctx.requestInput(...)` and read `ctx.inputs` when the handler is re-entered. Never `await` for user input mid-handler.
- **Secrets in env vars only** — never hardcoded.
- **Cut noise.** Add only what earns its place: no speculative generality, no guards for states the framework already prevents (Zod-validated params, classified errors), no abstraction until a third caller proves it, no option nothing sets.
- **Close the loop on issues.** When implementing work tracked by a GitHub issue, comment on the issue with what landed and close it. Do both — a comment without a close leaves stale issues open; a close without a comment leaves no record of what shipped. The comment is for future readers — state the concrete changes, not the conversation that produced them.

---

## Patterns

Search returns each fetched page in full on both surfaces. Use `per_page` to control response size, including when expanding media or public containing `place_ids`. Detail strings stay complete, with no universal byte ceiling. By-id lookup accepts up to 100 submitted IDs by default, deduplicates in first-seen order, attempts ten distinct IDs, and separates deferred work from attempted misses; strict mode restores the ten-submitted-ID schema limit. Its identification, comment, and observation-field arrays are sorted by ascending `id` and paged by `array_offset` / `array_limit`; `next_array_offset` continues them, and `max(0, <array>_total - array_limit)` (with the applied `array_limit`) fetches one array's newest entries on a single-ID call. `ObservationSchema` carries nullable `comments_count` across search, detail, and the observation resource (rendering `**Comments:** <n|not published>` beside `**Identifications:**` while keeping comment bodies opt-in); identifications carry `taxon_change` (`{ id, type } | null`) and `taxon.is_active` (`boolean | null`, via `IdentificationTaxonSchema`, scoped to identification taxa only). Observation search, detail and the resource carry `faves_count`, ordered `tags` and `species_guess`. Preserve unknowns, empty labels and empty tag lists. Only the assigned observation taxon carries the location flags `native`, `introduced`, `endemic` and `threatened`.

Default species counts rank leaf taxa, including hybrids and coarser identifications, with subspecies rolled up to species; retain the `species` field name. Search and species counts share establishment/conservation/rank-level and observed-month filters and the `ident_user_id` / `unobserved_by_user_id` user selectors, while exact `rank` is species-count-only. Across search, species counts, histograms, and leaderboards, `user_login`, `ident_user_id`, and `unobserved_by_user_id` trim surrounding whitespace, keep `""` unset, and reject whitespace-only strings, lowercase `"any"`, and comma-separated lists pre-I/O without changing advertised JSON Schemas (matching `inaturalist_search_identifications`). Search adds accuracy (`acc_below`, disclosing when returned rows have obscured, missing, or `>= acc_below` public `coordinate.accuracy_m`), obscuration, independent upload-date bounds, updated-since date/datetime, and identification-agreement filters. On search, `page` walks the first 10,000 results cleanly under `observed_on`, `created_at`, `updated_at`, and `id`, while paging under `votes`, `species_guess`, `geo_score`, or `random` can repeat and skip records (disclosed on every non-empty page where `total_results > applied per_page`, routing callers to `order_by: "id"`, `order: "desc"`, and `next_cursor`). Search and by-id detail both accept `include: ["place_ids"]` to relay upstream public containing place IDs; the observation resource omits `place_ids`. Observation records retain nullable full `created_at`/`updated_at` strings on both surfaces.

For `group_by`, rank the full cohort before paging. The group count is `total_results` and `species` stays empty. Compare the independent observation count with all groups for ungrouped coverage. The counts can refresh separately. Never derive it by adding direct counts and `count_without_taxon` because Life can appear in both. Join iconic groups by ID. Limit `order`, `family` and `genus` trees to cohorts with at most 60,000 leaf taxa. Reject grouped `unobserved_by_user_id` before requesting data.

Pass `locale` and `names_place_id` to every supported naming path, including retries and identification hydration. Cache raw variants by full URL. Request `all_names` only for an explicit taxon `names` selection. Leave the six default sections and resource unchanged. Keep naming geography independent of establishment geography. On leaf and similar-species rows check the listing’s place ID before attributing a status. On taxon profiles a different `place_id` requires its own preferred-place lookup.

For observation detail and the corresponding resource, group `quality_metrics` votes by criterion. Preserve unavailable votes as null and a known absence as `[]`. For a strict public accuracy cutoff, check the returned `coordinate.accuracy_m` even on open observations. Pass public `place_ids` into `inaturalist_find_places` as `place_id` (elements capped at `UPSTREAM_INT_MAX`, `2,147,483,647`, advertised in JSON Schema `items.maximum`). It attempts the first 50 distinct IDs from up to 100 submissions (50 in strict mode). Treat `deferred` as unattempted and `unresolved` as attempted misses.

On search and species counts, send `ident_taxon_id` as `ident_taxon_id_exclusive` to require every ID. A single current, non-hidden identification can match several ancestors. `expected_nearby` filters scored observations before aggregation. Forward `false` explicitly. Neither boolean includes unscored records.

In `inaturalist_search_identifications`, `taxon_id` filters the proposal and `observation_taxon_id` filters the assigned taxon. `current: false` covers both withdrawals and proposals replaced after a taxon change; optional `is_change` and `taxon_active` boolean filters forward to both `/identifications` and `/identifications/categories` and are omitted from `applied_filters` (with `current: false`, use `taxon_active: true` for withdrawals on active taxa or `false` for proposals on retired taxa. `is_change: true` selects proposals a taxon change added). User selectors refer to the identifier. Check status for each supplied taxon. Use `place_id` for geography. Send the inclusive UTC end of the creation day for `d2` on both the search and category routes. Keep observation dates separate. Relay `taxon_change`, `taxon.is_active`, `own_observation` (search-only), and `observation.{observed_on, observer, place_guess}` (`place_guess` blockquoted, `null`/`""` distinct, no login inference, 0 extra requests). Resolve missing proposal taxon names in two tiers: Tier 1 reuses embedded `observation.identifications` / `observation.taxon` (0 extra requests); Tier 2 checks `/taxa/{id}` cache entries then runs one supplemental `GET /taxa?id=<ids>&is_active=any&per_page=<n>` batch (never writing partial batch records to `/taxa/{id}` profile keys), failing soft to `name: null` + notice + `name unavailable`. Fetch category counts through the supplemental queue without caching or pagination and preserve the reported total independently of the buckets.

Primary requests in `INaturalistService` share one abortable FIFO `primaryQueue` and claim concurrency slot, `nextStartAt`, and daily budget unit atomically at dispatch; pre-queue checks reject aborted or budget-exhausted calls immediately, and cancelling while queued exits without inflating `nextStartAt` or spending budget. After a successful query scoped by `taxon_id`, search, species counts, histograms, leaderboards, similar species and controlled-term usage check the cached raw taxon through the service's FIFO supplemental queue (which counts `primaryQueue.length`, yields to ready primaries without dropping while `active < maxConcurrentRequests`, wakes when `primaryQueue` empties, and uses signal-isolated same-tenant coalescing). Preserve the requested ID and results; disclose inactivity and any successors, distinguish missing status from inactivity, and propagate caller cancellation. On `inaturalist_get_taxon`, populate `output.notice` whenever an inactive taxon profile omits `summary` (`sections` without `summary`, or an overflow `outline`); optional `children_limit` (uncapped positive int) and `children_offset` (non-negative int, defaulted to 0) slice `children` in upstream descending `observations_count` order pre-overflow so large genera can return `kind: "full"`, reporting `children_total`, `next_children_offset`, and optional `truncated` enrichment whenever `children` is returned (`TaxonDocumentSchema` / `inaturalist://taxa/{taxon_id}` unchanged), reusing the 6 h cache across pages, failing as `children_paging_not_applicable` after `unknown_section` when `sections` omits `"children"`, and carrying child-count guidance on outlines plus past-end offset notice/rendering. Observation search, species counts, histograms and both leaderboard kinds check supplied `term_id` / `term_value_id` post-query against the 24-hour cached `/controlled_terms` vocabulary (reusing the in-memory decode fetch on search when `include` contains `annotations`), disclosing cross-attribute values and unlisted IDs in `notice` without rejecting unlisted pairs.

For shared exclusions, validate `without_taxon_id` against active and inactive taxa and `without_term_id` against published attributes. Disclose an unavailable vocabulary check. Preserve the original positive annotation filters. Keep every annotation’s nullable `vote_score`. A negative score excludes a positive match but can still prevent a match on the exclusion.

`INATURALIST_CLAMP_LIMITS` defaults on. Clamp search to 200, species counts and leaderboards to 500, place name and box lists to 20, similar species to 24 and by-ID `array_limit` to 1,500. Name resolution caps taxon autocomplete and numeric IDs at 30, explicit taxon name pages at 500 and other types at 100. Run all pre-I/O validations (area, dates, annotation, ranks, observer, `result_window_exceeded`) before `applyLimit` across all tools (`get_similar_species`, `get_species_counts`, `search_observations`, `resolve_name`) so rejected calls emit zero clamp logs/counters. Emit one notice, log and counter increment per clamp. Check page windows against the applied size (10,000 for search and names, 500 for leaderboards). Off restores strict input maxima, including 30 places per name or box list, 50 similar species, and `array_limit` rejected above 1,500; their served ceilings remain 20 and 24 in both modes. Empty optional filter arrays are ignored with a composed notice; nonempty annotation values still require nonempty attributes. `include: []` is unchanged. `captive: true` selects captive/cultivated records only, and false selects wild records only. On leaderboards, default to false and omit the upstream filter for explicit null to request the combined cohort. Captive records are graded casual, so pair true with "casual" in quality_grade, or a notice discloses the grade-inconsistent cohort. Histogram upload bounds `created_d1`/`created_d2` are independent of observation bounds `d1`/`d2`; `date_field` selects bucketing only. Search's optional boolean `sounds` filters records separately from expansion. Unknown places map to `unknown_place_id` with `inaturalist_find_places` recovery on the tools that filter by place.

Name resolution trims `q` after the `blank_query` check (and in `nameLimit`) so padded numeric IDs like `" 48662 "` hit singleton lookup; without `page` it retains relevance ordering, and on an unpaged non-numeric alphanumeric `type: "taxon"` miss after any scientific-name retry falls back once via `/v1/search?sources=taxa&per_page=100` (rank-filtered before slicing, top-100 ceiling disclosure when `total_results > 100`, narrow-`q` truncation guidance without `page`, service-layer degradation to `found: false` + unavailable notice while propagating cancellation/programmer errors). `score` appears on cross-kind search and broader taxon fallback. Explicit taxon-name pages use `/taxa` with ascending ID order from page 1 and may match a different multilingual population from autocomplete; positive-integer numeric taxon IDs (`/^[1-9]\d*$/`) remain singleton autocomplete lookups and enforce `rank` when supplied. Whitespace-only `q` fails pre-I/O as `blank_query` on `inaturalist_resolve_name` and `inaturalist_find_places` (while `""` stays unset on optional `q`), and zero-hit non-alphanumeric `q` (`!/[\p{L}\p{N}]/u`) returns explicit recovery guidance across `inaturalist_resolve_name`, `inaturalist_find_places`, and `inaturalist_search_observations`. Reject explicit `page × applied limit > 10,000` before `applyLimit`. Place-name autocomplete forwards the applied `per_page` up to 20 and offers no offsets. Similar-species counts are symmetric observations carrying current, non-hidden identifications of both taxa, including ancestors; the retained `misidentification_count` name does not imply directional corrections or an exhaustive list. `inaturalist_get_similar_species` states its research-grade, wild-only defaults in its description, echoes `applied_filters: { quality_grade, captive }` on every response, and on zero hits names the searched `quality_grade` and suggests adding `"needs_id"` (unless `captive: true` or already included). Check genus-only notation against the scientific name. Preserve qualifier warnings and literal common names. For unpaged geographic suggestions, merge only ancestry-verified coded additions with the literal hits and preserve original scores. Relay typed project rules and subproject counts from the same search reply. Decode project descriptions only on request.

Absolute histograms derive only the selected date family's missing lower bound from its upper bound or today UTC (year/month: 100 calendar years; week: ten years; day: one year; hour: seven days), disclose `applied_filters.window_start`, and add no upper bound. When a generated window yields a zero total, suggest an earlier lower bound on that date family or a seasonal interval first. Seasonal curves have no generated start. The 25,000-bucket cap slices the ordered upstream series in-process from `bucket_offset` (default 0) and returns `next_bucket_offset` (`number | null`); `total` sums the complete upstream window. Continuation repeats the call with `bucket_offset: next_bucket_offset` (and explicit `d1` or `created_d1` matching `window_start` when generated) so slices walk the cached window without gaps or overlap; an offset at or past the returned bucket count on a non-empty window emits a past-end notice instead of filter-loosening guidance. On `inaturalist_get_histogram`, `by_annotation: true` fetches cohort-filtered `/observations/popular_field_values` (1 h cache) alongside `/observations/histogram`, requires `interval: "month_of_year"` and `date_field: "observed"` (`by_annotation_not_applicable`), returns sorted `annotation_series` on both surfaces (`[]` with explicit text on empty cohorts), leaves `bucket_offset` scoped to `buckets`, and explains how voted-down annotations can raise counts above single-value filtered histograms and `total` can exceed the 12-month sum on undated casual records; `inaturalist_list_reference` `observed_usage` states worldwide all-grade wild-and-captive scope.

Render upstream strings as literal CommonMark text, preserving CR/LF, HTML, entities, and whitespace. NUL-containing strings use labeled JSON string literals; photo and audio URLs render with short labels (`[medium](<...>)`, `[square](<...>)`, `[large](<...>)`, `[audio](<...>)`) with single-URL fallback, `not published` markers, and literal fallback when unlinkable. Present empty expansions, zero counts, and null/empty descriptions remain distinguishable. Search derives its schema from the shared observation schema, omitting only fifteen unreachable detail fields; detail and resource schemas stay full.

### Tool

Abridged from `src/mcp-server/tools/definitions/inaturalist-get-similar-species.tool.ts` — the shared area shape, the typed error contract, unconditional truncation disclosure, and `format()` parity.

```ts
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { applyLimit, LIMIT_CAPS, limitSchema, SERVED_CAPS } from '@/mcp-server/tools/limit-policy.js';
import { areaInputShape, resolveArea } from '@/mcp-server/tools/observation-filters.js';
import { getINaturalistService } from '@/services/inaturalist/inaturalist-service.js';

export const inaturalistGetSimilarSpecies = tool('inaturalist_get_similar_species', {
  description: 'Rank related taxa by observations carrying current, non-hidden identifications of both taxa, including ancestors. Counts are symmetric co-identification evidence, not directional corrections.',
  annotations: { readOnlyHint: true, openWorldHint: true },
  input: z.object({
    taxon_id: z.number().int().min(1).describe('Numeric taxon id to find look-alikes for.'),
    ...areaInputShape,
    limit: limitSchema(LIMIT_CAPS.similarSpecies, 20, 'Maximum related taxa to return.', SERVED_CAPS.similarSpecies),
  }),
  output: z.object({
    taxon_id: z.number().describe('The taxon the look-alikes were found for.'),
    similar_species: z.array(SimilarSpeciesSchema).describe('Ranked by co-identification count.'),
  }),
  enrichment: {
    truncated: z.boolean().describe('True when the limit cut the confusion set.'),
    shown: z.number().describe('How many look-alikes this response carries.'),
    cap: z.number().describe('The limit that was applied.'),
  },
  errors: [
    { reason: 'invalid_geography', code: JsonRpcErrorCode.ValidationError,
      when: 'An area was given partially, in two forms at once, with a radius of 0 or less, or with nelat south of swlat.',
      recovery: 'Pass lat, lng and a radius above 0 together, or all four of nelat, nelng, swlat and swlng with nelat at or north of swlat, or a single place_id from inaturalist_find_places.' },
  ],

  async handler(input, ctx) {
    const area = resolveArea(input);
    if (!area.ok) {
      throw ctx.fail('invalid_geography', area.message);
    }
    const { applied: limit, notice } = applyLimit(input.limit, SERVED_CAPS.similarSpecies, ctx, 'inaturalist_get_similar_species', 'limit');
    if (notice) ctx.enrich.notice(notice);

    const { similar } = await getINaturalistService().getSimilarSpecies(
      { ...area.value, taxon_id: input.taxon_id },
      ctx,
    );
    const shown = similar.slice(0, limit);
    ctx.log.info('Fetched a confusion set', { taxonId: input.taxon_id, shown: shown.length });

    // Declared required, so written on every path — `ctx.enrich.truncated()`
    // overwrites these only where the limit actually cut the set.
    ctx.enrich({ truncated: false, shown: shown.length, cap: limit });
    return { taxon_id: input.taxon_id, similar_species: shown };
  },

  // format() populates content[] — the markdown twin of structuredContent.
  // Different clients read different surfaces (Claude Code → structuredContent,
  // Claude Desktop → content[]); both must carry the same data.
  // Enforced at lint time: every field in `output` must appear in the rendered text.
  format: (result) => [{
    type: 'text',
    text: result.similar_species
      .map((s, i) => `${i + 1}. **${s.common_name ?? 'no common name'}** (*${s.name}*) — ${s.misidentification_count} observations identified as both · taxon_id ${s.taxon_id}`)
      .join('\n'),
  }],
});
```

### Resource

Abridged from `src/mcp-server/resources/definitions/inaturalist-taxon.resource.ts`. A URI param arrives as a string, so the numeric shape is enforced by regex and converted in the handler; `cacheHint` matches the service's own TTL for that surface; a miss throws through `ctx.fail` against the declared `not_found` reason, so the error carries `data.reason` and the recovery hint.

```ts
import { resource, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { TaxonDocumentSchema } from '@/mcp-server/tools/taxon-document.js';
import { getINaturalistService } from '@/services/inaturalist/inaturalist-service.js';

export const inaturalistTaxonResource = resource('inaturalist://taxa/{taxon_id}', {
  name: 'inaturalist-taxon',
  description: 'Taxon profile by numeric iNaturalist taxon id — taxonomic path, conservation listings, encyclopedia summary, photos, and children.',
  mimeType: 'application/json',
  cacheHint: { ttlMs: 21_600_000, cacheScope: 'public' },
  params: z.object({
    taxon_id: z.string().regex(/^[1-9]\d*$/).describe('Numeric iNaturalist taxon id, e.g. 48662.'),
  }),
  output: TaxonDocumentSchema,
  errors: [
    { reason: 'not_found', code: JsonRpcErrorCode.NotFound,
      when: 'iNaturalist answered with an empty results array for that taxon id.',
      recovery: 'Resolve the organism name with inaturalist_resolve_name and read the resource at the taxon id it returns.' },
  ],

  async handler(params, ctx) {
    const taxonId = Number(params.taxon_id);
    const doc = await getINaturalistService().getTaxon(taxonId, ctx);
    if (!doc) {
      throw ctx.fail('not_found', `iNaturalist holds no taxon with id ${taxonId}.`, { taxon_id: taxonId });
    }
    return doc;
  },
});
```

### Prompts

None, deliberately. The server is lookup- and discovery-oriented: the workflow chain lives in the `createApp()` `instructions` string and the tool descriptions, where every client sees it, rather than in a template most clients never surface. Adding one is a design change — see the Decisions Log in `docs/design.md`.

### Server config

Abridged from `src/config/server-config.ts`. There is no API key — four traffic settings govern requests to `api.inaturalist.org`; `INATURALIST_CLAMP_LIMITS` controls compatible limit normalization. All five settings are optional with defaults.

```ts
// src/config/server-config.ts — lazy-parsed, separate from framework config
import { z } from '@cyanheads/mcp-ts-core';
import { config, parseEnvConfig } from '@cyanheads/mcp-ts-core/config';

const ServerConfigSchema = z.object({
  clampLimits: z.stringbool().default(true).describe('Clamp oversized list limits; false restores strict rejection.'),
  userAgent: z
    .string()
    .default(() => `inaturalist-mcp-server/${config.mcpServerVersion} (+https://github.com/cyanheads/inaturalist-mcp-server)`)
    .describe('User-Agent sent on every request. Keep a contact URL in any override.'),
  minRequestIntervalMs: z.coerce.number().int().min(0).default(1100).describe('Minimum spacing between outbound request starts, ms.'),
  maxConcurrentRequests: z.coerce.number().int().min(1).default(4).describe('Maximum outbound requests in flight.'),
  dailyRequestBudget: z.coerce.number().int().min(1).default(9000).describe('Outbound requests allowed per UTC day.'),
});

let _config: z.infer<typeof ServerConfigSchema> | undefined;
export function getServerConfig() {
  // Load .env before parseEnvConfig snapshots variables, including schema policy.
  void config.mcpServerVersion;
  _config ??= parseEnvConfig(ServerConfigSchema, {
    clampLimits: 'INATURALIST_CLAMP_LIMITS',
    userAgent: 'INATURALIST_USER_AGENT',
    minRequestIntervalMs: 'INATURALIST_MIN_REQUEST_INTERVAL_MS',
    maxConcurrentRequests: 'INATURALIST_MAX_CONCURRENT_REQUESTS',
    dailyRequestBudget: 'INATURALIST_DAILY_REQUEST_BUDGET',
  });
  return _config;
}
```

`parseEnvConfig` maps Zod schema paths → env var names so errors name the variable (`INATURALIST_USER_AGENT`) not the path (`userAgent`). Throws `ConfigurationError`, which the framework prints as a clean startup banner when the call runs in `setup()`; a call at import, such as a module-scope `disabledTool()` gate, exits on the raw stack instead.

Adding a var means three files: this schema, `server.json` `environmentVariables[]` on **both** package entries, and `.env.example`. `lint:packaging` checks the `server.json` ↔ `manifest.json` pairing.

For env booleans use `z.stringbool()`, never `z.coerce.boolean()` — `Boolean("false")` is `true`, so a coerced flag can't be disabled through the environment. `z.stringbool()` parses `true/false`, `1/0`, `yes/no`, `on/off`, `y/n`, and `enabled/disabled` (any case) and rejects anything else, so `=false` actually disables.

### Server identity and instructions

`createApp()` accepts optional identity fields forwarded to the SDK's `initialize` response and the server manifest (`/.well-known/mcp.json`):

```ts
await createApp({
  name: 'my-mcp-server',
  title: 'My Server',                         // human-readable display name
  websiteUrl: 'https://github.com/owner/repo', // canonical homepage URL
  description: 'One-line description.',        // wins over MCP_SERVER_DESCRIPTION
  icons: [{ src: 'https://example.com/icon.png', sizes: ['48x48'], mimeType: 'image/png' }],
  instructions: 'Use shortcut alpha for the most common case.', // session-level context
});
```

`instructions` is optional server-level orientation, sent on every `initialize` as session-level context. Use it for deployment guidance (connection aliases, regional notes, scope hints) instead of repeating the same context across tool descriptions. Client adoption is uneven, but there's no downside when set.

**This server's identity is `name: 'inaturalist-mcp-server'` and `title: 'inaturalist-mcp-server'` — the bare hyphenated repo name on both, never a Title Case display name.** `lint:packaging` enforces the pair against the unscoped `package.json` name. `description` is never set here: `package.json` is the canonical source and the framework derives the served description from it. The `instructions` string in `src/index.ts` carries the workflow chain — resolve names to ids first, one area form, the research-grade and wild-only defaults, cursor past 10,000, and the licensing posture — and is the reason this server ships no prompts.

### Session posture and shutdown

Two more `createApp()` options shape how the server runs rather than how it presents itself:

```ts
await createApp({
  sessionMode: 'stateless',          // or { default: 'stateful', require: 'stateful' }
  setup(core) { startMyWatcher(core.config); },
  async teardown() { await stopMyWatcher(); },
});
```

`sessionMode` declares the HTTP session posture in `src/` instead of leaving it to a deployment's `MCP_SESSION_MODE`, which still wins whenever it carries a meaningful value (an empty string and an unsubstituted `${…}` placeholder read as unset and fall through to the option). Add `require: 'stateful'` when a tool asks the caller for input mid-handler via `ctx.requestInput`: startup then fails with a `ConfigurationError` rather than serving a mode in which a 2025-era client can never answer the prompt. Stdio is never refused.

`teardown(core)` is the `setup()` counterpart — release a watcher, socket, or non-`unref()`'d timer there. It runs after the transport stops and before the logger closes, on every shutdown path, and a signal-triggered shutdown then exits the process explicitly (0, or 1 if a step never settles within the framework's 10 s ceiling).

---

## Context

Handlers receive a unified `ctx` object. Key properties:

| Property | Description |
|:---------|:------------|
| `ctx.log` | Request-scoped logger — `.debug()`, `.info()`, `.notice()`, `.warning()`, `.error()`. Auto-correlates requestId, traceId, tenantId. Dual-sink: Pino **and** `notifications/message` to the client, so treat it as client-visible. |
| `ctx.state` | Tenant-scoped KV — `.get(key)`, `.set(key, value, { ttl? })`, `.delete(key)`, `.getMany(keys)`, `.list(prefix, { cursor, limit })`. Accepts any JSON-serializable value; reads return its JSON form (a `Date` comes back as an ISO string). |
| `ctx.enrich` | Success-path agent context — `ctx.enrich(...)` or `.notice()` / `.total()` / `.truncated()`. Carries the applied-filter echo, the zero-hit guidance, and the truncation trio every list tool declares as **required** enrichment and therefore writes on every path. Reaches `structuredContent` and `content[]`. |
| `ctx.signal` | `AbortSignal` for cancellation, threaded into every upstream fetch. |
| `ctx.requestId` | Request ID — the one every log record of the call carries and its error envelope returns as `data.requestId`. |
| `ctx.tenantId` | Tenant ID from JWT; `'default'` for stdio or HTTP with auth off. |

---

## Errors

Handlers throw — the framework catches, classifies, and formats.

**Recommended: typed error contract.** Declare `errors: [{ reason, code, when, recovery, retryable?, severity?, thrownBy? }]` on `tool()` / `resource()` to receive `ctx.fail(reason, …)` typed against the reason union. TypeScript catches typos at compile time, `data.reason` is auto-populated for observability, linter enforces conformance against the handler body. `recovery` is required (≥ 5 words, lint-validated) — the single source of truth for the agent's next move. The framework puts it on the wire whenever a failure carrying that `reason` arrives without a hint — a bare `ctx.fail('reason')` or a service throw with `data: { reason }` — as `data.recovery.hint`, mirrored into `content[]` text unless the message already contains it verbatim; override with an explicit `{ recovery: { hint: '...' } }` when dynamic runtime context matters. A declared `retryable` reaches the same failures the same way, as `data.retryable`, unless the throw sets its own. Every error envelope also carries `data.requestId`, the id the server's log records for that call carry, and `content[]` closes with `(reason … · request <id>)`. Mark an entry the service layer throws with `thrownBy: 'service'` so `error-contract-unthrown` skips it — lint-only metadata, nothing at runtime reads it. Baseline codes (`InternalError`, `ServiceUnavailable`, `Timeout`, `ValidationError`, `SerializationError`, `RequestCancelled`) bubble freely and don't need declaring.

```ts
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';

errors: [
  { reason: 'no_match', code: JsonRpcErrorCode.NotFound,
    when: 'No item matched the query',
    recovery: 'Broaden the query or check the spelling and try again.' },
],
async handler(input, ctx) {
  const item = await db.find(input.id);
  if (!item) throw ctx.fail('no_match', `No item ${input.id}`);
  return item;
}
```

**Declare contracts inline on each tool.** The contract is part of the tool's public surface — one file should give the full picture. Don't extract a shared `errors[]` constant; per-tool repetition is the intended cost of locality.

**Fallback (no contract entry fits):** throw via factories or plain `Error`.

```ts
// Error factories — explicit code
import { notFound, serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
throw notFound('Item not found', { itemId });
throw serviceUnavailable('API unavailable', { url }, { cause: err });

// Plain Error — framework auto-classifies from message patterns
throw new Error('Item not found');           // → NotFound
throw new Error('Invalid query format');     // → ValidationError

// McpError — when no factory exists for the code
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
throw new McpError(JsonRpcErrorCode.InitializationFailed, 'Connection failed', { pool: 'primary' });
```

See framework CLAUDE.md and the `api-errors` skill for the full auto-classification table, all available factories, and the contract reference.

---

## Structure

```text
src/
  index.ts                                  # createApp() — identity, instructions, registration, service init
  config/
    server-config.ts                        # INATURALIST_* env vars (Zod schema)
  services/
    inaturalist/
      inaturalist-service.ts                # Allowlisted client, pacer, concurrency cap, daily budget, TTL cache
      projections.ts                        # Raw upstream payload → projected domain record
      types.ts                              # Domain types
      vocabularies.ts                       # Spec-derived static tables (ranks, iconic taxa, csi, licences)
  mcp-server/
    tools/
      definitions/
        inaturalist-*.tool.ts               # Eleven tool definitions
      observation-filters.ts                # Shared area/date/filter Zod shapes + in-process validators
      observation-record.ts                 # ObservationSchema, PhotoSchema, and their renderers
      taxon-document.ts                     # TaxonDocumentSchema, section names, document renderer
    resources/definitions/
      inaturalist-taxon.resource.ts         # inaturalist://taxa/{taxon_id}
      inaturalist-observation.resource.ts   # inaturalist://observations/{observation_id}
```

No `prompts/` directory — see Prompts above. See `docs/tree.md` for the full module and test inventory. `skills/inaturalist-guide/SKILL.md` is the published caller guide.

---

## Naming

| What | Convention | Example |
|:-----|:-----------|:--------|
| Files | kebab-case with suffix | `search-docs.tool.ts` |
| Tool/resource/prompt names | snake_case | `search_docs` |
| Directories | kebab-case | `src/services/doc-search/` |
| Descriptions | Single string or template literal, no `+` concatenation | `'Search items by query and filter.'` |

---

## Skills

Two skill trees live at the project root, written for different readers:

| Tree | For | Written by |
|:-----|:----|:-----------|
| `framework-skills/` | The agent developing this server — framework skills (`metadata.audience: external`) plus any development-time skills of the server's own | `init` and the `maintenance` sync (framework skills); you (your own) |
| `skills/` | The agents that install the server and call its tools — tool chains, identifier sources, gates | You, deliberately, with the `add-skill` skill. Absent by default; usually none is needed |

Development skills are modular instructions. Read them directly when a task matches — e.g., `framework-skills/add-tool/SKILL.md` when adding a tool. `bun run list-skills` prints the full registry. Their directory is deliberately not `skills/`: Claude Code and Codex auto-load a plugin's root `skills/`, so a server that ships `.claude-plugin/` or `.codex-plugin/` would hand them to every agent that installs it.

The published `skills/inaturalist-guide/SKILL.md` covers identifier provenance, cohort matching, annotation parentage, and evidence coverage. It is registered through `createApp({ skills: 'skills' })`; SDK skill discovery and resources supplement the two domain templates.

A published skill in root `skills/` reaches plugin installs and the `.mcpb` bundle as-is, ships in the npm package and the Docker image, and reaches MCP clients when the server opts in with `createApp({ skills: 'skills' })`. `lint:packaging` validates the tree.

**Agent skill directory:** Copy `framework-skills/` into the directory your agent discovers (Claude Code: `.claude/skills/`, others: equivalent). Skills then load as context without referencing `framework-skills/` paths. After framework updates, run the `maintenance` skill — Phase B re-syncs the agent directory.

Available skills:

| Skill | Purpose |
|:------|:--------|
| `setup` | Post-init project orientation |
| `design-mcp-server` | Design tool surface, resources, and services for a new server |
| `add-tool` | Scaffold a new tool definition |
| `add-app-tool` | Scaffold an MCP App tool + paired UI resource |
| `add-resource` | Scaffold a new resource definition |
| `add-prompt` | Scaffold a new prompt definition |
| `add-skill` | Author a skill the server publishes in root `skills/` for the agents that use it — when one earns its place, structure, validation, delivery |
| `add-service` | Scaffold a new service integration |
| `add-test` | Scaffold test file for a tool, resource, or service |
| `field-test` | Exercise tools/resources/prompts with real inputs, verify behavior, report issues |
| `tool-defs-analysis` | Read-only audit of MCP definition language across the surface — voice, leaks, defaults, recovery hints, output descriptions |
| `security-pass` | Audit server for MCP-flavored security gaps: output injection, scope blast radius, input sinks, tenant isolation |
| `code-simplifier` | Post-session cleanup against `git diff` — modernize syntax, consolidate duplication, align with the codebase |
| `polish-docs-meta` | Finalize docs, README, metadata, and agent protocol for shipping |
| `git-wrapup` | Land working-tree changes as a commit stack — version bump, changelog, verify, commit by concern, release commit on top. No tag, no push to main; opens the release PR when the project declares release PR mode |
| `release-pr-review` | Review pass on an open release PR — simplifier + correctness review, fixes as ordinary commits on top of the stack, PR body kept in sync. Release PR mode only |
| `release-and-publish` | Fast-forward merge (release PR mode) + tag + push + npm + MCP Registry + GH Release + Docker. Picks up from `git-wrapup` |
| `maintenance` | Investigate changelogs, adopt upstream changes, sync skills to agent dirs |
| `orchestrations` | Chain task skills into a gated multi-phase pipeline — build-out, QA-fix, update-ship — when you can spawn sub-agents |
| `report-issue-framework` | File a bug or feature request against `@cyanheads/mcp-ts-core` via `gh` CLI |
| `report-issue-local` | File a bug or feature request against this server's own repo via `gh` CLI |
| `techniques` | Catalog of response/data-shaping techniques — overflow handling, payload shaping, retrieval patterns |
| `api-auth` | Auth modes, scopes, JWT/OAuth |
| `api-canvas` | DataCanvas: register tabular data, run SQL, export, plus the `spillover()` helper for big result sets — Tier 3 opt-in |
| `api-config` | AppConfig, parseConfig, env vars |
| `api-context` | Context interface, RequestContext, logger, state, multi-round-trip input |
| `api-errors` | McpError, JsonRpcErrorCode, error patterns |
| `api-linter` | Definition linter rule catalog — invoked by `bun run lint:mcp` and `devcheck` |
| `api-mirror` | MirrorService: persistent self-refreshing local mirror (embedded SQLite + FTS5) of a bulk upstream dataset — Tier 3 opt-in |
| `api-services` | LLM, Speech, Graph services |
| `api-testing` | createMockContext, test patterns |
| `api-utils` | Formatting, parsing, security, pagination, scheduling, telemetry helpers |
| `api-telemetry` | OTel catalog: spans, metrics, completion logs, env config, cardinality rules |
| `api-workers` | Cloudflare Workers runtime |

**Chaining skills into pipelines.** When the user wants a multi-phase effort — build this server out, QA-and-fix the surface, update-and-ship — *and you can spawn sub-agents*, `framework-skills/orchestrations/SKILL.md` sequences the task skills above into a gated pipeline with verification at each step. Read it to drive the run. Optional: skip it if you can't orchestrate sub-agents, and ignore it entirely if you were *spawned* as one — you've already been scoped to a single phase.

When you complete a skill's checklist, check the boxes and add a completion timestamp at the end (e.g., `Completed: 2026-03-11`).

---

## Commands

**Runtime:** Scripts use Bun's native TypeScript execution — `bun run <cmd>` is the standard invocation. `npm run <cmd>` also works (npm delegates to bun).

| Command | Purpose |
|:--------|:--------|
| `bun run build` | Compile TypeScript |
| `bun run rebuild` | Clean + build |
| `bun run clean` | Remove build artifacts |
| `bun run devcheck` | Lint + format + typecheck + security + changelog sync |
| `bun run audit:fix` | `bun audit fix` — upgrade vulnerable packages to the lowest safe version within existing ranges (`--dry-run` previews, `--latest` rewrites ranges). First response when `devcheck` flags a transitive advisory; then `bun update <name>`, then `bun dedupe` |
| `bun run audit:refresh` | Delete `bun.lock` and reinstall. Last resort after `audit:fix`, `bun update <name>`, and `bun dedupe` — re-resolves every ranged dep (the framework pin included) and rewrites the lockfile as `lockfileVersion: 2` |
| `bun run lint:mcp` | Run the MCP definition linter standalone (rule catalog: `api-linter` skill) |
| `bun run lint:packaging` | Packaging surface checks — `package.json` `author`, `server.json`/`manifest.json` env-var parity, `.mcpbignore` coverage, plugin manifests, the published `skills/` tree, one `@opentelemetry/api` version for the framework and the OTel SDK (run by devcheck) |
| `bun run list-skills` | Print the skill registry |
| `bun run tree` | Generate directory structure doc |
| `bun run format` | Auto-fix formatting (safe fixes only) |
| `bun run format:unsafe` | Also apply Biome's unsafe autofixes — review the diff; they can change behavior |
| `bun run test` | Run tests (Vitest — use `bun run test`, not `bun test`) |
| `bun run test:coverage` | Run tests with Istanbul coverage |
| `bun run release:github` | Create the GitHub Release from the annotated tag (driven by `release-and-publish`) |
| `bun run start:stdio` | Production mode (stdio) |
| `bun run start:http` | Production mode (HTTP) |
| `bun run changelog:build` | Regenerate `CHANGELOG.md` from `changelog/*.md` |
| `bun run changelog:check` | Verify `CHANGELOG.md` is in sync (used by devcheck) |
| `bun run bundle` | Build, pack, and clean a `.mcpb` for one-click Claude Desktop install |

**CI is one file.** `.github/workflows/codeql.yml` (scaffolded) is the only GitHub Actions workflow: CodeQL is GitHub-owned end to end, and the file runs only while the repo's CodeQL *default setup* is turned off. Verification — `devcheck`, tests, the release gates — runs locally; don't add a workflow that re-runs it.

---

## Bundling

`npm run bundle` produces a `.mcpb` extension bundle for one-click install in Claude Desktop. `mcpb pack` reads `.mcpbignore`, not `.gitignore`, so every root path the bundle must not ship — source, tests, docs, caches, logs, agent docs, plugin manifests, gitignored local files — needs a root-anchored line there (`/docs/`, never `docs/`, which also strips `node_modules/*/docs/`); `lint:packaging` names each missing or unanchored line. Root `skills/` ships on purpose. The pack step is followed by `scripts/clean-mcpb.ts`, which prunes dev dependencies (`mcpb clean`) and strips five classes of `node_modules/**` content that root-anchored `.mcpbignore` patterns cannot reach: dependency-shipped agent docs — `framework-skills/`, `skills/`, `.claude/`, `.agents/`, `AGENTS.md`, and `CLAUDE.md` at a package's root, and `SKILL.md` anywhere (a `skills/` deeper in a package is runtime code and stays); platform-specific native bindings, which would otherwise lock the bundle to the platform it was packed on; node-gyp build output beside a `binding.gyp` (`config.gypi`, Makefiles, `obj.target/`, `.deps/`, object files and debug symbols), which records the packing machine's paths — compiled `*.node` addons stay; build-only package files — the framework's `changelog/`, `scripts/`, `templates/`, and config bases (`biome.json`, `vitest.config.base.mjs`, `config/tsconfig.base.json`), and `better-sqlite3`'s `deps/` and `src/` C sources; and dependency test suites — a `test/`, `tests/`, or `__tests__/` directory at a package's root, and `*.test.*` and `*.spec.*` scripts anywhere (a `tests/` deeper in a package can be runtime code and stays). A server using DataCanvas therefore ships a portable bundle without the DuckDB native — `@duckdb/node-api` is an optional peer loaded lazily, so canvas tools report an actionable install hint and every other tool works normally. MCPB is stdio-only — HTTP and Cloudflare Workers deployments are unaffected. Consumers who don't need it can delete `manifest.json` and `.mcpbignore`; `lint:packaging` skips cleanly.

**Adding an env var requires both files:** `server.json` (registry discovery, `environmentVariables[]`) and `manifest.json` (bundle install UX, `mcp_config.env` + `user_config`). `lint:packaging` (run by `devcheck`) verifies the env var names match, that every `user_config` option is wired into `mcp_config.env` as `"X": "${user_config.X}"` (the host substitutes nothing else — `"${X}"` reaches the server as that literal string), and that an optional string option carries `"default": ""`.

**README install badges** (Claude Desktop `.mcpb`, Codex, GitHub Copilot) and the `encodeURIComponent` config-generation command are ship-time concerns — run the `polish-docs-meta` skill, which carries the badge format, layout, and generation snippets in `framework-skills/polish-docs-meta/references/readme.md`.

---

## Changelog

Directory-based, grouped by minor series via the `.x` semver-wildcard convention. Source of truth: `changelog/<major.minor>.x/<version>.md` (e.g. `changelog/0.1.x/0.1.0.md`) — one file per release, shipped in the npm package. At release, author the per-version file with a concrete version and date, then run `npm run changelog:build` to regenerate the rollup. `changelog/template.md` is a **pristine format reference** — never edited or moved; read it for the frontmatter + section layout when scaffolding. `CHANGELOG.md` is a **navigation index** (header + link + summary per version), regenerated by `npm run changelog:build` — devcheck hard-fails on drift; never hand-edit it.

Each per-version file opens with YAML frontmatter:

```markdown
---
summary: "One-line headline, ≤350 chars"  # required — powers the rollup index
breaking: false                            # optional — true flags breaking changes
security: false                            # optional — true ONLY for a source-code security fix, never a dependency CVE bump
---

# 0.1.0 — YYYY-MM-DD
...
```

`breaking: true` renders a `· ⚠️ Breaking` badge — use it when consumers must update code on upgrade (signature changes, removed APIs, config renames). `security: true` renders a `· 🛡️ Security` badge and pairs with a `## Security` body section — set it only for a security fix in this server's *own source code*, never for a routine dependency or transitive CVE bump (record those under `## Dependencies`). When both are set, badges render `· ⚠️ Breaking · 🛡️ Security`.

`agent-notes` is an optional free-form field for maintenance agents processing the release downstream. Content here won't appear in the rendered CHANGELOG — it's consumed by agents running the `maintenance` skill. Use it for adoption instructions that don't fit the human-facing sections: new files to create, fields to populate, one-time migration steps. Omit entirely when there's nothing to say.

**Section order:** the Keep a Changelog sequence — Added, Changed, Deprecated, Removed, Fixed, Security — then `Dependencies` last. Include only sections with entries — don't ship empty headers.

**Tag annotations** render as GitHub Release bodies via `--notes-from-tag`. They must be structured markdown — never a flat comma-separated string. Subject omits the version number (GitHub prepends it). See `changelog/template.md` for the full format reference.

---

## Publishing

**Every release goes through a release PR, straight-through** — `git-wrapup`'s "Release PR mode", mode `straight-through`. One run: `git-wrapup` lands the commit stack on `release/<version>`, pushes it, and opens the PR (title = the release commit subject, body = the release digest: theme line, `## Changes`, `## Gates`, changelog link last); `release-and-publish` then fast-forwards `main` locally with `git merge --ff-only`, creates the tag on `main`'s tip, pushes `main` and the tag, deletes the branch, and publishes. A caller's brief may run a given release as `gated` instead — a `release-pr-review` pass on the open PR before `release-and-publish`. **Never merge through the GitHub UI or `gh pr merge`**: squash and rebase-merge are disabled in the repo settings because both rewrite the stack (rebase-merge also strips the SSH signatures), and a merge commit breaks the linear history.

---

## Imports

```ts
// Framework — z is re-exported, no separate zod import needed
import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';

// Server's own code — via path alias
import { getMyService } from '@/services/my-domain/my-service.js';
```

---

## Checklist

- [ ] Zod schemas: all fields have `.describe()`, only JSON-Schema-serializable types (no `z.custom()`, `z.date()`, `z.bigint()`, `z.symbol()`, `z.void()`, `z.map()`, `z.set()`, `z.function()`, `z.nan()`; no `.transform()` in `output`, though one in `input` lists as its input type)
- [ ] Optional nested objects: handler guards for empty inner values from form-based clients (`if (input.obj?.field && ...)`, not just `if (input.obj)`). Regex/length constraints: declare them plainly on a `readOnlyHint: true` tool, where the framework reads a refused `''` as unset; on a tool that writes, wrap the field in the `blankAsUnset` helper from `add-tool`.
- [ ] JSDoc `@fileoverview` + `@module` on every file
- [ ] `ctx.log` for logging, `ctx.state` for storage
- [ ] Handlers throw on failure — error factories or plain `Error`, no try/catch
- [ ] `format()` renders all data the LLM needs — different clients forward different surfaces (Claude Code → `structuredContent`, Claude Desktop → `content[]`); both must carry the same data
- [ ] If wrapping external API: raw/domain/output schemas reviewed against real upstream sparsity/nullability before finalizing required vs optional fields
- [ ] If wrapping external API: normalization and `format()` preserve uncertainty; do not fabricate facts from missing upstream data
- [ ] If wrapping external API: tests include at least one sparse payload case with omitted upstream fields
- [ ] Registered in `createApp()` arrays (directly or via barrel exports)
- [ ] Tests use `createMockContext()` from `@cyanheads/mcp-ts-core/testing`
- [ ] Every new upstream parameter is added to that endpoint's allowlist in `inaturalist-service.ts` and probed live first — an unlisted name is never sent, and an unknown one returns the whole global index with HTTP 200
- [ ] Where all three forms are supported, an area is accepted in exactly one form, validated as a unit through `resolveArea()` — never a bare `lat`, and never two forms at once
- [ ] Verify each `per_page` or `limit` ceiling against its upstream route. Test full pages on both surfaces and check continuation with a page size that leaves a partial final window.
- [ ] Truncation enrichment (`truncated`, `shown`, `cap`) is declared required and written on every branch, zero-hit pages included
- [ ] `license_code` and photo `attribution` are relayed verbatim and nullable — a null licence is never coerced, attribution is never reformatted, photos are linked rather than proxied, and an obscured coordinate is rendered as a locality
- [ ] `plugin.json` + `mcp.json` (Agent Plugins 1.0.0 — read by Codex, GitHub Copilot, VS Code, Kiro) populated — `plugin.json` `name` = the unscoped repo name (lowercase `a-z`, `0-9`, `-`, `.` only); `version`, `description`, `author`, `homepage`, `repository`, `license`, `keywords` from `package.json`; no other top-level field, `extensions` included. `mcp.json` holds one `"type": "stdio"` entry keyed by the unscoped name, `npx -y <full package name>`, and the same fixed `env` as `.codex-plugin/mcp.json`. Neither file carries a user-supplied variable (no `""`, no `${…}` besides `${PLUGIN_ROOT}`/`${PLUGIN_DATA}`): keys reach Codex through `.codex-plugin/mcp.json` `env_vars`, which works only while `.codex-plugin/plugin.json` keeps `"mcpServers": "./.codex-plugin/mcp.json"`
- [ ] `.codex-plugin/plugin.json` populated — `name`, `version`, `description`, `repository`, `license` from `package.json`; `interface.displayName` = the unscoped repo name (never the npm scope — `lint:packaging` enforces this); `interface.shortDescription` from `package.json` description
- [ ] `.codex-plugin/mcp.json` updated — server name key is the unscoped repo name; every user-supplied variable (API key, contact email, instance URL) is listed in `env_vars` so Codex forwards it from the user's environment. Never write `"KEY": ""` into `env` — an empty value replaces the user's exported key and is read as unset
- [ ] `.claude-plugin/plugin.json` populated — `name`, `version`, `description`, `author`, `repository`, `license`, `keywords` from `package.json`; inline `mcpServers` entry keyed by the unscoped repo name. Every user-supplied variable is declared under `userConfig` (`type`, `title`, `description`; `sensitive: true` for keys and tokens; `required: true` or `default: ""`) and referenced from `env` as `"KEY": "${user_config.<option>}"` — mirror the `user_config` block in `manifest.json`. Never write `"KEY": ""` into `env`
- [ ] `npm run devcheck` passes
