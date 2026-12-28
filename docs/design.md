# inaturalist-mcp-server — Design

## MCP Surface

### Tools

| Name | Description | Key Inputs | Annotations |
|:-----|:------------|:-----------|:------------|
| `inaturalist_list_reference` | Decode the vocabularies the other tools take as input: annotation attributes and values, quality grades, license codes, taxonomic ranks, iconic taxa, and IUCN conservation-status codes. | `topic`, `taxon_id` | `readOnlyHint: true`, `openWorldHint: true` |
| `inaturalist_resolve_name` | Resolve a common or scientific name to a taxon id, or a place, project, or observer name to its id. Returns ranked candidates with the identifiers the other tools take. | `q`, `type`, `rank`, `page`, `limit`, `include`, `locale`, `names_place_id` | `readOnlyHint: true`, `openWorldHint: true` |
| `inaturalist_search_observations` | Search georeferenced wildlife sightings by area, date, taxon, quality grade, annotation, conservation status, observer, project, and licence. Returns a projected record per sighting with coordinates, licence, photo, and identification counts. | `place_id` \| `lat`+`lng`+`radius` \| bbox, `taxon_id`, `d1`/`d2`, `quality_grade`, `captive`, `term_id`/`term_value_id`, `iconic_taxa`, `user_id` \| `user_login`, `ident_user_id`, `ident_taxon_id`, `expected_nearby`, `unobserved_by_user_id`, `project_id`, `license`/`photo_license`, `page` \| `cursor`, `per_page`, `include`, `without_taxon_id`, `without_term_id`, `locale`, `names_place_id` | `readOnlyHint: true`, `openWorldHint: true` |
| `inaturalist_search_identifications` | Search current or non-current taxon proposals (withdrawals and proposals replaced after a taxon change) and inspect category counts. | `taxon_id`, `observation_taxon_id`, `user_id` \| `user_login`, `category`, `current`, `is_change`, `taxon_active`, `own_observation`, `place_id`, `quality_grade`, `d1`/`d2`, `observed_d1`/`observed_d2`, `page` \| `cursor`, `per_page`, `include_category_counts`, `locale`, `names_place_id` | `readOnlyHint: true`, `openWorldHint: true` |
| `inaturalist_get_observation` | Fetch up to 10 observations by id with their community identification thread — who identified what, whether each identification agrees, and the community consensus taxon. | `observation_id[]`, `include`, `array_offset`, `array_limit`, `locale`, `names_place_id` | `readOnlyHint: true`, `idempotentHint: true`, `openWorldHint: true` |
| `inaturalist_get_species_counts` | Rank groups or leaf taxa recorded in an area and period, most-observed first. Answers "what lives here" without paging through individual sightings. | `place_id` \| `lat`+`lng`+`radius` \| bbox, `d1`/`d2`, `taxon_id`, `quality_grade`, `user_id` \| `user_login`, `ident_user_id`, `ident_taxon_id`, `expected_nearby`, `unobserved_by_user_id`, `project_id`, `page`, `per_page`, `group_by`, `without_taxon_id`, `without_term_id`, `locale`, `names_place_id` | `readOnlyHint: true`, `openWorldHint: true` |
| `inaturalist_get_histogram` | Build a phenology histogram for a taxon in an area — which months, weeks, or years it is recorded in, optionally alongside per-annotation monthly curves. | `taxon_id`, `place_id` \| `lat`+`lng`+`radius` \| bbox, `interval`, `date_field`, `term_id`/`term_value_id`, `iconic_taxa`, `by_annotation`, `bucket_offset`, `without_taxon_id`, `without_term_id` | `readOnlyHint: true`, `openWorldHint: true` |
| `inaturalist_get_taxon` | Fetch a taxon profile: taxonomic path, per-authority conservation statuses, encyclopedia summary, photo gallery, immediate children (optionally paged), and observation counts. | `taxon_id`, `sections`, `children_limit`, `children_offset`, `place_id`, `locale`, `names_place_id` | `readOnlyHint: true`, `idempotentHint: true`, `openWorldHint: true` |
| `inaturalist_get_similar_species` | Rank related taxa by observations carrying identifications of both taxa, for follow-up identification research. | `taxon_id`, `place_id` \| `lat`+`lng`+`radius` \| bbox, `d1`/`d2`, `quality_grade`, `captive`, `limit`, `locale`, `names_place_id` | `readOnlyHint: true`, `openWorldHint: true` |
| `inaturalist_find_places` | Resolve a name or batch of place IDs, or list the places containing a map area. Returns each place's bounding box for follow-up area searches. | `place_id` \| `q` \| bbox (`nelat`,`nelng`,`swlat`,`swlng`), `per_page` | `readOnlyHint: true`, `openWorldHint: true` |
| `inaturalist_get_leaderboard` | Rank the most active observers or identifiers for an area, period, and taxon. | `kind`, `place_id` \| `lat`+`lng`+`radius` \| bbox, `taxon_id`, `d1`/`d2`, `quality_grade`, `captive`, `month`, `term_id`, `term_value_id`, `per_page`, `without_taxon_id`, `without_term_id` | `readOnlyHint: true`, `openWorldHint: true` |

No tool declares `title`; the framework advertises one derived from the name in Title Case (`inaturalist_get_observation` → `Inaturalist Get Observation`). The snake_case `name` is the identity everywhere.

### Resources

| URI Template | Description | Pagination |
|:-------------|:------------|:-----------|
| `inaturalist://taxa/{taxon_id}` | Taxon profile as injectable context — the same projected document `inaturalist_get_taxon` returns, minus the section-selection arm. | No |
| `inaturalist://observations/{observation_id}` | One observation with its identification thread — the same projection `inaturalist_get_observation` returns for a single id. | No |

Resource `name` values are `inaturalist-taxon` and `inaturalist-observation`. Neither declares `title`, so the framework advertises the `name` as its title. Both mirror data already reachable through tools, so a tool-only client loses nothing.

### Prompts

None. The server is lookup- and discovery-oriented; the workflow chain lives in the server `instructions` string and the tool descriptions, and no recurring interaction pattern needs a template.

### Published caller skill

`skills/inaturalist-guide/SKILL.md` supplies cross-tool identifier, cohort, annotation, and evidence-coverage gates. `createApp({ skills: 'skills' })` registers it for SDK skill discovery and resource delivery. The server exposes eleven tools and two domain resource templates in addition to SDK skill resources. The guide ships in npm, plugin, MCPB, and Docker installations; client support determines how it is discovered and loaded.

---

## Overview

Read-only access to iNaturalist — 387M+ georeferenced citizen-science observations of plants, animals, and fungi, with photos, the community identification thread behind each record, per-taxon phenology, annotations, places, and related taxa ranked by shared identification evidence.

The audience is naturalists, hikers, conservation biologists, park rangers, wildlife photographers, foragers, educators, and agents doing spatial reasoning about local flora and fauna. The server wraps the keyless read subset of `https://api.inaturalist.org/v1/` — one upstream, one service, no API key, no account, no writes.

Two properties shape every decision below and are treated as first-class engineering constraints rather than caveats: **responses are enormous and cannot be trimmed upstream**, and **the API silently widens a query it does not understand instead of rejecting it**.

Composes with servers covering institutional specimen records, avian checklists, fish taxonomy, botanical nomenclature, phylogenetic trees, and geocoding — this server contributes the observation, identification-thread, and phenology layer.

---

## Requirements

- Read-only. No writes, no account operations, no authenticated surfaces.
- Keyless. The spec declares an optional `Authorization` api-token on `/observations` and `/observations/{id}`; every probe succeeded without it, and authentication only unlocks private coordinates the server must not seek.
- Search observations by point-and-radius, place id, or bounding box; by date range, taxon, quality grade, annotation, conservation status, rank band, iconic taxon, observer, project, licence, and captivity.
- Resolve a common or scientific name to a taxon id, and a place name or map area to a place id.
- Read one observation's identification thread and the community consensus taxon.
- Per-taxon phenology histograms and per-area taxon rankings.
- The similar-species confusion graph, optionally scoped to an area.
- Relay licence and attribution on every record and every photo, verbatim.
- Honour the upstream rate posture from a shared egress IP: the published terms allow a maximum of 100 requests per minute, ask callers to stay at or below 60 per minute, and ask for under 10,000 requests per day; the terms also state the API is intended to support application development, not data scraping, and that blocks may be instituted without notification.
- Every input that upstream would silently widen, narrow to zero, or 500 on is rejected in-process with a typed error before a request is made — except inputs upstream indexes beyond its published vocabulary or text analyzer (cross-attribute or unlisted annotation IDs, and non-whitespace symbol/emoji `q`), which run upstream and disclose mismatches or recovery post-fetch while whitespace-only `q` on `inaturalist_resolve_name` and `inaturalist_find_places` fails pre-I/O as `blank_query`.

---

## User Goals

1. **"What's been seen near me lately?"** — a point and radius, wild organisms only, recent first. → `inaturalist_search_observations`
2. **"What lives here?"** — the leaf taxa of an area, ranked by how often they are recorded. → `inaturalist_get_species_counts`
3. **"When does this bloom / appear here?"** — monthly or weekly phenology for a taxon in a place. → `inaturalist_get_histogram`
4. **"What is this commonly confused with?"** — the look-alike set before committing to a field identification. → `inaturalist_get_similar_species`
5. **"Tell me about this organism."** — taxonomy, conservation status by authority, photos, encyclopedia summary. → `inaturalist_get_taxon`
6. **"Turn this name into an id."** — a common or scientific name, a place name, a project, an observer. → `inaturalist_resolve_name`, `inaturalist_find_places`
7. **"Why is this record identified as it is?"** — the identification thread, who agreed, and the community consensus. → `inaturalist_get_observation`
8. **"Show me only adults / only flowering / only tracks and scat."** — annotation-filtered search. → `inaturalist_list_reference` then `inaturalist_search_observations`
9. **"Who knows this area or this group?"** — the most active observers and identifiers. → `inaturalist_get_leaderboard`
10. **"Which threatened taxa are recorded here?"** — conservation-status-filtered search. → `inaturalist_list_reference` then `inaturalist_search_observations`

---

## Response projection

**The upstream partial-response parameter does not work.** `GET /observations?fields=id&per_page=1` returned a complete 16,091-byte record — the `fields=` parameter is accepted and ignored. The only upstream trim is `only_id=true`, which returns `[{"id": …}]` and nothing else (3 ids in 110 bytes). Everything else is projected in-process.

Measured payloads, all from live probes on 2026-09-19:

| Request | Raw bytes | Note |
|:--|--:|:--|
| `/observations?per_page=2` | 94,872 | ~47 KB per observation; `identifications[]` and `comments[]` are embedded in *search* results |
| `/observations?per_page=999` | 4,318,378 | `per_page` silently clamps to 200; 200 full records |
| `/observations/{id}` | 50,671 | `identifications` 28,497 B, `non_owner_ids` 14,925 B — the latter is a near-duplicate of the former |
| `/taxa/{id}` | 95,133 | `taxon_photos` 27,377 · `listed_taxa` 26,462 · `conservation_statuses` 18,611 · `ancestors` 13,251 · `children` 6,827 |
| `/identifications/similar_species?taxon_id=48662` | 228,989 | 24 results, 5,754–11,669 B each — each is a full taxon record |
| `/places/nearby` (2+2 results) | 268,112 | `standard` alone is 246,887 B, all of it `geometry_geojson` polygons |
| `/places/autocomplete?q=Seattle` | 117,949 | 10 results, same cause |
| `/search?q=monarch&per_page=8` | 78,285 | Taxon record 11,790 B, Project record 15,522 B |
| `/observations/species_counts?per_page=501` | 662,109 | `per_page` clamps to 500 |
| `/observations/species_counts?per_page=5` | 5,898 | pre-aggregated and small at sane page sizes |
| `/observations/histogram` | 153 | month_of_year; 439 B for week_of_year |
| `/controlled_terms` | 6,613 | 7 attributes, static-ish |

### The projected observation record

The default record for `inaturalist_search_observations`. Every field name below was read from a live response; the `maps to` column names the upstream key.

| Output field | Type | Maps to | Notes |
|:--|:--|:--|:--|
| `id` | number | `id` | Also the cursor value — see Pagination. |
| `uuid` | string | `uuid` | Stable across the id sequence. |
| `url` | string | `uri` | The upstream key is `uri`; the output field is `url`. |
| `observed_on` | string \| null | `observed_on` | `YYYY-MM-DD`. Null when the observer recorded no date. |
| `observed_at` | string \| null | `time_observed_at` | ISO 8601 with offset. |
| `created_at` / `updated_at` | string \| null | same | Full upload/update timestamp strings, preserved on search, by-id and resource records. |
| `taxon` | object \| null | `taxon` | `{ id, name, rank, common_name, iconic_taxon_name }` from `taxon.{id,name,rank,preferred_common_name,iconic_taxon_name}`. Also relay `native`, `introduced`, `endemic` and `threatened` on the assigned taxon only. Each is nullable. False means the flag is unset for that observation. The taxon itself is null when unidentified. |
| `place_guess` | string \| null | `place_guess` | Free text written by the observer. Untrusted — see below. |
| `species_guess` | string \| null | `species_guess` | Observer label, independent of the community identification. |
| `tags` | string[] \| null | `tags` | Preserve order, duplicates and empty strings. Null distinguishes unavailable tags from an empty list. |
| `faves_count` | number \| null | `faves_count` | Faves behind `order_by: "votes"`. Individual votes can give a different count. |
| `coordinate` | object \| null | `location`, `public_positional_accuracy` | `location` is the string `"lat,lng"`; split to `{ lat, lng, accuracy_m }`. Null when the observation has no public coordinate. |
| `obscured` | boolean | `obscured` | True when the true coordinate is withheld. Never resolved or approximated. |
| `geoprivacy` | string \| null | `geoprivacy` | `obscured` / `obscured_private` / `open` / `private`; observer-set. |
| `taxon_geoprivacy` | string \| null | `taxon_geoprivacy` | Same vocabulary; set automatically for threatened taxa. |
| `quality_grade` | enum | `quality_grade` | `research` / `needs_id` / `casual`. |
| `license_code` | string \| null | `license_code` | Relayed verbatim. **Null means all rights reserved** — never coerced to a string. |
| `captive` | boolean | `captive` | True for zoo animals and garden plantings. |
| `photo` | object \| null | `photos[0]` | `{ square_url, medium_url, attribution, license_code, open }` — see Photos. |
| `photo_count` | number | `photos.length` | So an agent knows `include: ["photos"]` is worth spending. |
| `sound_count` | number | `sounds.length` | |
| `observer` | string | `user.login` | The `user` object carries 22 keys including a real name; only `login` is relayed. |
| `identifications_count` | number | `identifications_count` | Upstream's tally of identifications currently agreeing or disagreeing with the community taxon — equal to `agreements + disagreements` on every one of 270 sampled records. **Not the thread size**: `agreements` omits the observer's matching identification while `disagreements` can include an observer's conflicting identification (136264660: `agreements: 2, disagreements: 1, identifications_count: 3`), and neutral or withdrawn identifications are excluded — 116370592 has 14 identifications from 14 non-owners and `identifications_count: 6`, the six made at the community taxon itself. The thread size is `identifications_total` on `inaturalist_get_observation`. |
| `agreements` | number | `num_identification_agreements` | Identifications currently at the community taxon, the observer's matching identification excluded (402402822: the observer's matching identification plus one other, `agreements: 1`). |
| `disagreements` | number | `num_identification_disagreements` | Identifications currently disagreeing with the community taxon, including an observer's own conflicting identification when present. |
| `comments_count` | number \| null | `comments_count` | Upstream total comment count on the record, including hidden comments; null when omitted. Preserved on search, detail, and observation resource while comment bodies stay opt-in via `include: ["comments"]` on `inaturalist_get_observation`. |
| `community_taxon_id` | number \| null | `community_taxon_id` | The consensus taxon; differs from `taxon.id` while a thread is contested. |
| `outlinks` | `{ source: string \| null, url: string \| null }[]`, optional | `outlinks` | The record's copies in external databases, verbatim in upstream order (GBIF on 90, ALA 8, EDDMapS 2, and GloBI 1 of 200 random records). An empty array means no copies. The field is absent when upstream sent no `outlinks` array. GBIF links appear on research-grade CC0, CC BY, and CC BY-NC records once exported. A null `url` renders `<source> (no URL published)`. A null `source` renders the label `source not recorded`. |

Dropped outright by default: `non_owner_ids` (duplicate of `identifications`), `place_ids` (40+ integers per record with no labels — available opt-in via `include: ["place_ids"]` on search and by-id detail, omitted on the observation resource), `project_ids`, `ident_taxon_ids`, `preferences`, `flags`, `votes`, `faves`, `reviewed_by`, `oauth_application_id`, `site_id`, `map_scale`, `spam`, `created_at_details`, `observed_on_details`, `geojson` (redundant with `location`), and the full `user` and `taxon` sub-objects beyond the fields above.

### `include` — opt-in expansion

`inaturalist_search_observations` accepts `include: ("photos" | "annotations" | "sounds" | "place_ids")[]`. It deliberately does **not** accept `identifications` or `comments`: one observation's `identifications` measured 28,497 bytes, so a 20-record page would reintroduce the problem the projection exists to solve. The thread lives on `inaturalist_get_observation`, which resolves up to 10 ids in a single upstream request.

`inaturalist_get_observation` accepts `include: ("identifications" | "comments" | "photos" | "annotations" | "sounds" | "place_ids")[]`, default `["identifications"]`.

Detail and the observation resource also group `quality_metrics` by metric code. Each entry counts `agree` and `disagree` votes without voter identities. An empty array means no votes. Unavailable data is null. The counts can explain objections to a date or location but do not determine the grade on their own.

| Expansion | Adds | Projection |
|:--|:--|:--|
| `photos` | `photos[]` | `{ square_url, medium_url, attribution, license_code, open }` per photo. |
| `annotations` | `annotations[]` | `{ attribute, value, attribute_id, value_id, by, vote_score }` — decoded, see Annotations. |
| `sounds` | `sounds[]` | `{ url, attribution, license_code }`. |
| `place_ids` | `place_ids[]` | Public containing place IDs (`number[]`), `[]` when the record carries no public location (`**Place IDs:** none` in `format()`). Pass the IDs as `place_id` to `inaturalist_find_places`. Omitted on `inaturalist://observations/{observation_id}`. |
| `identifications` | `identifications[]`, `identifications_total`, `identifications_shown`, `identifications_hidden` | `{ id, taxon: {id,name,rank,common_name,iconic_taxon_name,is_active}, taxon_change: {id,type} \| null, by, current, category, disagreement, from_vision, body, created_at, hidden? }` from `{id, taxon, taxon_change, user.login, current, category, disagreement, vision, body, created_at, hidden}`. `taxon` uses `IdentificationTaxonSchema` (adding nullable `is_active`, scoped to identification taxa only). `current: false` covers both withdrawals and proposals replaced after a taxon change. `category` is `improving` / `supporting` / `leading` / `maverick`. `hidden` is relayed only when upstream sent it; `identifications_hidden` counts `hidden: true` over the whole array before any cut, the same on every page, and hidden entries keep their place and stay in `identifications_total`. Paged per record on the by-id surfaces — see Response size budget: the by-id array cap. |
| `comments` | `comments[]`, `comments_total`, `comments_shown`, `comments_hidden` | `{ id, by, body, created_at, hidden? }`. Paged and counted the same way. |

### Photos

The upstream spec states that the hosting domain reflects the licence: photos under `inaturalist-open-data.s3.amazonaws.com` carry open licences, photos under `static.inaturalist.org` do not. Both cases were observed — an open `cc0` photo on the S3 domain, and a `license_code: null` / `"(c) Kelly Yeates, all rights reserved"` photo on `static.inaturalist.org`.

Per photo the server emits:

- `square_url` — `photos[].url` verbatim. The upstream value is always the 75px square variant.
- `medium_url` — derived by replacing only the size qualifier in the path segment (`…/photos/737155276/square.jpg` → `…/photos/737155276/medium.jpg`). The spec documents this substitution and states every variant shares the same extension. Available qualifiers: `original`, `large`, `medium`, `small`, `thumb`, `square`. Derived by string substitution on the last path segment only; if the segment does not match the expected shape, `medium_url` is omitted rather than guessed.
- `attribution` — verbatim, never reformatted. Example: `"(c) Alejandro Lopez, some rights reserved (CC BY-NC-SA), uploaded by Alejandro Lopez"`.
- `license_code` — verbatim, nullable.
- `open` — boolean, derived from the host: `true` for `inaturalist-open-data.s3.amazonaws.com`, `false` for `static.inaturalist.org`, and `false` for any other host, since an unrecognised host is not evidence of an open licence.

**Photos are linked, never proxied.** No tool fetches image bytes, and no tool emits base64 image content. A URL plus its attribution and licence is the whole contract.

### Annotations

Upstream annotations carry no labels — only `{ controlled_attribute_id, controlled_value_id, concatenated_attr_val, user_id, user, votes, vote_score }`, where the embedded `user` is a full 22-key profile. Decoding requires `/controlled_terms`, which the service caches.

Project `{ attribute, value, attribute_id, value_id, by, vote_score }`. Preserve IDs even when the vocabulary supplies no matching labels. A negative score marks a voted-down annotation. Positive term filters exclude it, but `popular_field_values` can count it in `observed_usage` and `annotation_series`. A zero score qualifies. Missing scores stay null.

### One fat document: `inaturalist_get_taxon`

`/taxa/{id}` is 95 KB for a common species. Order of operations matters:

1. **Project first.** Drop `listed_taxa` entirely (26 KB of per-country checklist membership; `listed_taxa_count` is kept as a scalar). Drop the full taxon record duplicated inside each `taxon_photos[].taxon` (the bulk of that 27 KB). Trim `ancestors` and `children` to `{ id, name, rank, common_name, observations_count }`. Trim `conservation_statuses` to `{ status, authority, iucn, iucn_code, place, place_id, url }`. That alone brings the monarch record to roughly 11 KB.
2. **Slice children (when paged), then disclose overflow.** `inaturalist_get_taxon` slices `children` in-process from `children_offset` (default 0) up to `children_limit` before measuring overflow, so large genera can fit `kind: "full"` while keeping `TaxonDocumentSchema` and `inaturalist://taxa/{taxon_id}` unpaged. Run `outlineOnOverflow()` from `@cyanheads/mcp-ts-core/utils` over the *projected* (and child-sliced) document with the default 24,000-byte budget (section byte sizes in an outline still report the full cached document). `taxonomy`, `children`, `conservation`, `photos`, and `encyclopedia` are nested keys; `summary` is a virtual section covering the flat scalar fields at the document root (`id`, `name`, `rank`, and the rest — see `inaturalist_get_taxon` below), measured as one group for overflow accounting rather than emitted as a nested `summary` object. A taxon with hundreds of conservation statuses or children overflows and returns the outline (with child count and `children_limit`/`children_offset` guidance); a typical species returns `kind: "full"`.
3. **Re-call with `sections`.** Selection keeps `id`, `name` and `rank`. Requests sharing the same taxon, language, naming place and `all_names` setting can reuse the cached raw profile. Requesting `names` changes the upstream payload. The default outline measures only the default sections.

Output is a flat object with a `kind: 'full' | 'outline'` discriminator and presence-based optional arms, per the outline-on-overflow contract; `format()` renders each arm on field presence, never by branching on `kind`.

### Page sizes and payload measurements

Search returns the whole projected page on both surfaces, including every requested expansion. Lower `per_page` for smaller replies, especially with media. These limits count records and impose no byte ceiling.

| Tool | Default | Applied maximum | Paging window |
|:--|--:|--:|:--|
| `inaturalist_search_observations` | 10 | 200 | 10,000 by page, then use an ID-descending cursor walk |
| `inaturalist_search_identifications` | 10 | 200 | 10,000 by page, then use descending identification IDs |
| `inaturalist_get_species_counts` | 25 | 500 | Extends beyond 10,000 taxa |
| `inaturalist_get_leaderboard`, either kind | 25 | 500 | 500 ranks |
| `inaturalist_resolve_name`, unpaged taxon name or numeric taxon ID | 10 | 30 | Relevance suggestions or a single numeric match |
| `inaturalist_resolve_name`, explicit taxon name page | 10 | 500 | 10,000 in ascending taxon-ID order |
| `inaturalist_resolve_name`, place, project, user or any | 10 | 100 | 10,000 scored matches |

On 2026-12-14, species counts returned 500 rows on page 21 at size 500. Taxon autocomplete advertised 30 but returned 31 suggestions for `blue`, so the server also slices candidates locally.

Historical samples from `place_id: 97394` on 2026-09-19 informed the small defaults. The original sizing targets were 24,000 bytes at the default and 50,000 at the maximum, counting both JSON and Markdown. The search sample predates `outlinks`.

| Tool | Sample rows | Reply bytes | Approx. bytes per row | Estimated default reply |
|:--|--:|--:|--:|--:|
| Observation search | 25 | 49,319 | 1,973 | 19,700 B |
| Species counts | 50 | 42,780 | 856 | 21,400 B |
| Leaderboard | 250 | 34,182 | 137 | 3,400 B |

Histograms retain up to 25,000 buckets per slice from `bucket_offset` (default 0), report `next_bucket_offset`, and sum all upstream buckets in `total`. Synthetic 25,000-row fixtures with five-digit counts measured 1,475,604 bytes for daily replies and 1,975,606 for hourly replies. Eight-digit hourly counts reached 2,125,610 bytes.

### Response size budget: the by-id array cap

Upstream's by-id path, behind `inaturalist_get_observation` and the `inaturalist://observations/{observation_id}` resource, has no page size, and three arrays are what grows: 5890862 carried 1,114 identifications, 1,377 comments, and 906 filled observation fields when first measured (2026-09-23) and 1,139, 1,393, and 923 by November 2026; threads only grow. Before any cap, one id measured 624,791 bytes with the default `include`, 1,147,654 bytes with `comments` added, and 504,204 bytes as a resource read. With only the threads capped, relaying the 906 fields whole still added 86–94 KB to each reply.

**The rule.** `identifications[]`, `comments[]`, and `observation_fields[]` share one `array_limit` budget (default 40, ceiling 1,500) across the records a call returns: each array on each record keeps `min(array_limit, max(4, floor(array_limit / records returned)))` entries from `array_offset`, an absolute index into the array sorted by ascending `id` — at the default, 40 for one id and for the resource, 20 for two, 4 for nine or ten. A repeated id is one record returned, although upstream answers it once per repetition. The thread arrays are sorted and cut before projection, so a 1,114-entry thread costs 40 projections; observation fields are counted after blank values are dropped, so the cap measures fields a reader could see. Each capped array carries its `_total` / `_shown` pair — the entries upstream holds against the entries on this page — and each thread arm its `_hidden` count, on every response, under-cap ones included: `identifications_*` and `comments_*` whenever the arm was included, `observation_fields_*` on every by-id record. Totals count the whole array and are identical on every page; an `array_offset` past the end returns empty arrays, unchanged totals, and `next_array_offset` null. The response carries `array_offset` and `next_array_offset`, the offset that continues every capped array of every record, null when none continues. On a cut, the tool writes one `notice` naming each cut id with the arrays it cut and the recovery: pass `array_offset` = `next_array_offset` with the same `observation_id` and `include`, or raise `array_limit`. No tool wraps upstream `/identifications?observation_id=`, so the notice names none. The resource takes no offset and has no enrichment trailer; its counts are the disclosure, and `inaturalist_get_observation` with `array_offset` pages the rest. `agreements`, `disagreements`, and `community_taxon_id` still summarize the whole thread, and `description` — one string — is never cut.

**Sorted by `id`.** Upstream order is stable across repeated reads and roughly ascending, but not sorted: on 5890862 at its 2026-09-23 size, 16 of 1,114 identifications and 386 of 1,377 comments were dated earlier than the entry before them (116370592: 2 of 14 and 1 of 12). Sorting by `id` gives creation order: `created_at` contradicts upstream order on 89 and 86 of the 100 most-voted records, and `id` order on none (November 2026). New entries append, so offsets stay valid as a thread grows. The tail of one array on a single-ID call is `array_offset = max(0, <array>_total − array_limit)` using the applied `array_limit` (one array tail per call, since all three arrays share `array_offset`), and the headings and the notice name the kept range by ascending id.

**Per-entry cost** across both surfaces of the reply, from a sample of 61 records: identifications mean 557 B, p90 591 B; comments mean 378 B, p90 603 B. On 5890862 the 40 kept identifications measured about 21,400 bytes, its 40 comments 12,053, and its 40 kept observation fields 3,301 (~83 B each).

Measured live on 2026-09-23 with the cap on all three arrays, whole `tools/call` reply (or `resources/read` reply). The batch is 5890862, 106687320, 322939816, 66463326, 264619200, 3704154, 101960556, 189784392, 116370592, 402402822, returned in that order.

| Call | Reply |
|:--|--:|
| 5890862, default `include` | 28,050 B |
| 5890862, `identifications` + `comments` | 40,102 B |
| 10-id batch, default `include` | 53,155 B |
| 10-id batch, `identifications` + `comments` | 66,853 B |
| `inaturalist://observations/5890862` | 25,336 B |
| 402402822 (two-entry thread, no fields — the common case) | 3,836 B |

At `array_limit` 1,500, 5890862 with `identifications` + `comments` takes its whole thread in one reply of 1,274,385 B (`structuredContent` 689,326 B, `content[]` 577,436 B).

These are historical samples, not a single-id or batch guarantee. The array cap bounds entry counts; complete descriptions, bodies, and other strings remain unbounded, so neither a single detail record nor a batch has a universal 50,000-byte ceiling.

### Places: geometry stripped to a bounding box

Every place payload embeds `geometry_geojson`, and it dominates: `/places/nearby` returned 246,887 bytes of `standard` results for two places. Each record also carries `bounding_box_geojson`, a five-point polygon of ~196 bytes.

Every place response drops `geometry_geojson` and reduces `bounding_box_geojson` to `bbox: { swlat, swlng, nelat, nelng }` by taking the min and max of its coordinates. Relayed as computed from upstream coordinates and not repaired: the North America record returned a degenerate box spanning longitudes 0.0132 to -0.0033, which is what upstream holds for a place crossing the antimeridian. A degenerate or zero-area box is passed through with no correction.

### Untrusted upstream text

`wikipedia_summary`, identification `body`, comment `body`, `place_guess`, `species_guess`, `tags`, and every photo `attribution` are written by third parties. `wikipedia_summary` additionally contains inline HTML (`<b>`, `<i>`) and is relayed verbatim rather than stripped.

`format()` renders all such free text inside a markdown blockquote, so a reading model sees it as quoted third-party content rather than instruction. Nothing in an upstream string is ever executed, followed, or used to select a code path.

### `format()` rendering contract

`format()` is the markdown twin of `structuredContent`, not a summary: every terminal field in a tool's `output` appears in the rendered text, which the `format-parity` lint enforces. Per-tool renderings are specified in the Tools — detail sections; these rules apply across all of them.

| Rule | Applies to |
|:--|:--|
| One `##` heading per record, carrying the taxon's common name and scientific name, or the record's own title. A record whose heading value is absent renders a placeholder constant rather than an empty heading. | Every list-returning tool |
| `license_code: null` renders as `All rights reserved`, never as an empty value or a dash. Any other value renders as the code itself. | Every record-bearing tool |
| Photo and audio links render with short labels — `[medium](<...>)` · `[square](<...>)` (or `[square](<...>)` alone when no medium variant was derived, `square_url not published` when `medium_url` exists without `square_url`, `no image URL published` when neither exists; `[large](<...>)` or `large_url not published` on taxon photos; `[audio](<...>)` or `no audio URL published` on sounds) — falling back to literal `label (url)` text when CR/LF/NUL prevents a single-line link, followed by verbatim quoted `attribution`, licence, and `open licence` / `licence not open` flag on photos. | Every tool that returns photos or sounds |
| `obscured: true` renders the coordinate as `obscured locality — accurate to ±{accuracy_m} m`, never as a sighting position. `obscured: false` renders `lat, lng (±{accuracy_m} m)`. | Observation records |
| Upstream free text — `wikipedia_summary`, identification and comment bodies, `place_guess`, tags, attributions — renders inside a `>` blockquote. | Every tool that surfaces it |
| Both surfaces carry complete strings and every projected search record. Only by-ID requests can defer unattempted IDs. | Tools with per-record arrays |
| The enrichment trailer carries applied defaults, totals, notices, and truncation — never hand-authored into `format()`, since `ctx.enrich` already reaches both surfaces. | Every tool |
| A field renders only when the response carries its key. A field a selection left out is omitted rather than shown as absent; null-case text (`no common name`, `not published`) is reserved for a value upstream genuinely left null. | Tools returning a slice of a record (`inaturalist_get_taxon` with `sections`) |

---

## Input validation

Empty optional filter arrays (`license`, `photo_license`, `ident_taxon_id`, `without_taxon_id`, `csi`, `month`, `obscuration`, `term_id`, `term_value_id`, `iconic_taxa`) read as omitted, with one composed notice naming each ignored field. Nonempty `term_value_id` with empty `term_id` still fails as `unpaired_annotation_value`. `include: []` retains its existing expansion meaning. Repeated `quality_grade` members normalize in first-seen order, with disclosure before applied-filter echoes and requests.

Common-name preferences use `locale` and `names_place_id` (`preferred_place_id` on the wire). They apply to observation search and detail, identification search and its supplemental proposal lookups, species counts, similar species, taxon profiles and taxon resolution. A regional preference can change the language. Keep the original nullable or optional name representation on each route. Geographic scope never implies a naming preference. Attribute an unknown preferred place to the input that requested it (`unknown_place_id`).

Search, species counts, histograms (including annotation series) and both leaderboard kinds share exclusion filters. Deduplicate `without_taxon_id` and verify batches against active and inactive taxa before querying. Unknown IDs fail as `unknown_taxon_id`. Disclose inactive taxa without substituting successors. `without_term_id` takes one published attribute. A successful vocabulary check rejects an unlisted attribute as `unknown_term_id`. An unavailable check leaves a notice. This requirement only applies to the exclusion. A voted-down annotation can prevent a match on either side. Return applied exclusions and name them in zero-hit guidance.

Exactly empty optional enum strings read as omitted, including defaulted enums: search's `hrank`, `lrank`, `search_on`, `order_by`, and `order`; histogram's `date_field` and `interval`; name resolution's `rank` and `type`. Advertised enum/default schemas are unchanged. Whitespace and unknown values remain invalid, and required `topic` and `kind` enums still reject blanks. Whitespace-only `q` (`q.trim() === ""`) fails pre-I/O as `blank_query` on `inaturalist_resolve_name` and `inaturalist_find_places` (after `invalid_geography` when `q` is combined with a bounding box), while `""` stays unset on optional `q`; non-whitespace symbol/emoji `q` (`!/[\p{L}\p{N}]/u`) runs upstream because symbols/emojis match real records, and adds explicit non-alphanumeric guidance only on a zero-hit response across `inaturalist_resolve_name`, `inaturalist_find_places`, and `inaturalist_search_observations`.

An upstream 422 `Unknown place_id` maps to non-retryable `ValidationError` reason `unknown_place_id` on both searches, species counts, histogram, leaderboard (both kinds), and similar species. Recovery names `inaturalist_find_places`; caller data contains neither the upstream body nor URL/path.

The API answers almost any malformed query with HTTP 200 and a plausible-looking result set. Everything in this table was reproduced live on 2026-09-19.

| Input | Verified upstream behaviour | Server rule |
|:--|:--|:--|
| Unknown parameter name (`bogus_param=xyz`) | 200, `total_results: 387,388,207` — the entire global index | Only parameter names on the confirmed allowlist are ever sent. The allowlist is copied from the spec's own parameter list for each path; a new filter needs a probe before it ships. |
| `quality_grade=bogus` | 200, `total_results: 0` | Strict enum `research \| needs_id \| casual`, array-valued, joined with commas (`research,needs_id` verified to narrow correctly). |
| `iconic_taxa=Birds` | 200, `total_results: 0` — silently narrowed to nothing | Strict enum of the 14 spec values: `Actinopterygii, Amphibia, Animalia, Arachnida, Aves, Chromista, Fungi, Insecta, Mammalia, Mollusca, Plantae, Protozoa, Reptilia, unknown`. |
| `lat` without `lng`/`radius` | 200, `total_results: 387,388,228` — went global | The coordinate triple is validated as a unit: all three or none. |
| `radius` alone | 200, `total_results: 387,389,093` — went global | Same rule, enforced from both directions. |
| `d1=notadate` | 200, `total_results: 4,660,461` — identical to the unfiltered place total, so the date filter was dropped entirely | `d1` and `d2` must match `^\d{4}-\d{2}-\d{2}$`. Anything else is rejected before the request. A blank string is the one exception: form clients submit every optional string field, blank when untouched, so a blank `d1`, `d2`, `q`, or `cursor` is treated as unset rather than as a malformed value. |
| `d1=2026-02-30`, `d1=2025-13-01` (well-shaped, not a real day) — verified 2026-09-22 | 200 on `/observations/species_counts?place_id=14`: `d1=2026-02-30&d2=2026-03-05` returned 51,499, identical to `d2` alone; `d1=2025-13-01` returned 54,336, identical to no date at all — the bound is dropped | Calendar validity is refined onto the same schema as the pattern, so an impossible day fails exactly as `notadate` does, on `d1` and `d2` independently. The advertised JSON Schema still carries only the pattern. Leap days follow the proleptic Gregorian calendar upstream applies: `d2=0000-02-29` narrows to zero results (a real day), while `1900-02-29` and `0100-02-29` are dropped like `2026-02-30`. |
| `d1` after `d2` — verified 2026-09-22 | 200, `total_results: 0` | Rejected in-process as `inverted_date_range` on every tool taking `d1`/`d2`. Equal bounds are a valid single day. |
| `hrank` finer than `lrank` (`hrank=family&lrank=order`) — verified 2026-09-22 | 200, `total_results: 0`. Upstream compares rank *levels*: `hrank=hybrid&lrank=species` and `hrank=variety&lrank=subspecies` both return the full band | Rejected in-process as `inverted_rank_range` when `hrank`'s level is below `lrank`'s. Ranks sharing a level (genus/genushybrid 20, species/hybrid 10, subspecies/variety/form 5) are valid in either order, as is an equal pair. Every adjacent pair of distinct levels, inverted, returns 0 upstream, so the rejection set is exactly upstream's empty set. |
| `radius=0` — verified 2026-09-22 | **500** `Elasticsearch error`, retried four times (~14 s) before surfacing as an upstream fault; a negative radius answers the same 500. Any positive radius answers 200, down to `radius=1e-12` | `invalid_geography` before any request: `radius` must be greater than 0. The bound lives in the handler rather than the schema so the failure carries the area recovery hint. |
| Bounding box with `nelat` south of `swlat` — verified 2026-09-22 | **500** `Elasticsearch error` on `/observations/species_counts` and `/places/nearby` alike, retried as above | `invalid_geography` before any request, on every area-scoped tool and on `inaturalist_find_places`' own box. `nelng` west of `swlng` is an antimeridian-crossing box and stays valid — `nelat=66&nelng=-170&swlat=52&swlng=170` answers 200 on every area endpoint and `/places/nearby` (1,623 species on `/observations/species_counts`). Equal latitudes are served too, so `nelat == swlat` passes. |
| `term_value_id` without `term_id` | 200, `total_results: 4,660,477` — the filter was ignored | `term_value_id` requires `term_id`; the pair is validated together. |
| `per_page=999` on observation search | 200, clamped to 200 with no signal, 4.3 MB body | Apply the [route limit](#page-sizes-and-payload-measurements) before computing offsets, ranks, windows or continuation. Each clamp emits one notice, log entry and counter increment. Strict mode rejects oversized requests before I/O. |
| `page × per_page > 10,000` on observation search | **403** Result window is too large | Reject as `result_window_exceeded`. Restart in descending ID order and follow `next_cursor` or narrow the filters. |
| `place_id=abc`, or `place_id > 2147483647` on `inaturalist_find_places` | **500** `{"error":"Error","status":500}` | `place_id` is a positive integer in the schema; `inaturalist_find_places` additionally caps `place_id` array elements at `UPSTREAM_INT_MAX` (`2,147,483,647`, advertised in JSON Schema `items.maximum`), matching `project_id`, `acc_below`, `cursor`, and identification IDs. |
| `id_below=notanumber` or `id_below > 2147483647` (`cursor`); `project_id > 2147483647` | **500** upstream | `cursor` keeps its `^[1-9]\d*$` pattern and adds an int32 ceiling refinement; the shared `project_id` schema advertises maximum 2147483647. Values at the ceiling reach upstream: cursor is accepted and an unknown project maps to `unknown_project_id`. |
| `taxon_id=999999999` (as a filter) | **422** `{"error":"Unknown taxon_id 999999999","status":422}` | Mapped to a typed `unknown_taxon_id` routing to `inaturalist_resolve_name`. |
| `user_id=999999999`, `user_login=zz-no-such-login-xq9` — verified 2026-09-24 | **422** `{"error":"Unknown user_id 999999999","status":422}` — an unknown login is worded the same way, `Unknown user_id zz-no-such-login-xq9`, on `/observations` and `/observations/species_counts` alike | Mapped to a typed `unknown_user` routing to `inaturalist_resolve_name` type `user`. Surrounding whitespace is trimmed; whitespace-only values, lowercase `"any"`, and comma-separated lists are rejected pre-I/O without changing advertised JSON Schemas (matching `inaturalist_search_identifications`). |
| `project_id=999999999` — verified 2026-09-24 | **422** `{"error":"Unknown project_id: [999999999]","status":422}` | Mapped to a typed `unknown_project_id` routing to `inaturalist_resolve_name` type `project`. `project_id` is a positive integer in the schema; upstream also accepts a slug, but `inaturalist_resolve_name` returns the id. |
| `user_login=` or `project_id=` (blank) — verified 2026-09-24 | 200, `total_results: 388,573,266` — the whole global index | A blank `user_login` (`""`) reads as unset, like a blank `q` or `d1`; whitespace-only strings, `"any"`, and comma lists fail validation before I/O. `project_id` is an integer and cannot be blank. |
| `user_id=1&user_login=loarie` (a mismatched pair) — verified 2026-09-24 | 200, `total_results: 0` | Rejected in-process as `conflicting_observer`: a matching pair is redundant and a mismatched one matches nothing. |
| `ident_user_id=999999999`, `unobserved_by_user_id=999999999` — as of November 2026 | **422** `{"error":"Unknown ident_user_id: [999999999]","status":422}` and `{"error":"Unknown unobserved_by_user_id 999999999","status":422}`, on `/observations` and `/observations/species_counts` alike; an unknown login is worded the same way | Mapped to `unknown_user`, with a message naming the field, since neither wording contains `Unknown user_id`. Each field takes an id or a single login in one parameter, as upstream does. |
| `ident_user_id=` or `unobserved_by_user_id=` (blank / whitespace / `"any"` / comma list) | 200 unfiltered on blank or `"any"`, or widens on comma list | A blank `""` reads as unset, like `user_login`; string values trim surrounding whitespace and reject whitespace-only strings, lowercase `"any"`, and comma-separated lists pre-I/O without changing advertised JSON Schemas (across search, species counts, histogram, and leaderboard). |
| `license=bogus`, `license=null`, `license=cc_by` — verified 2026-09-24 | 200, `total_results: 0`. `license=CC0` and `CC-BY` answer exactly as `cc0` and `cc-by` | `license` and `photo_license` are arrays over the seven `LICENSE_CODES`, each value lowercased before the enum; anything else — the `licenses` topic's `null` entry included — is refused at the schema. |
| `term_value_id` without `term_id` on `/observations/histogram` — verified 2026-09-24 | 200, the unfiltered curve (Jan / Jul 3,254 / 8,399 for taxon 48662 in place 14, with or without it) | Rejected in-process as `unpaired_annotation_value`, the same rule as search and species counts. Cross-attribute `term_value_id` selections (`term_id=1&term_value_id=18`) and IDs unlisted in `/controlled_terms` (`term_id=22&term_value_id=62`, which matches real records) run upstream and are disclosed post-query against the 24-hour cached `/controlled_terms` vocabulary on search, species counts, and histogram. |
| `/taxa/abc` (path) | **422** `{"error":"Error","status":422}` — no usable message | `taxon_id` is a positive integer in the schema; the server authors the message. |
| `/taxa/999999999` (path) | 200, `total_results: 0` — not a 404 | Empty `results` is the not-found signal for every by-id path. |
| `/observations/999999999999` (path) | 200, `total_results: 0` | Same. A multi-id request silently omits ids it cannot resolve — `/observations/401617560,401644181,999999999999` returned `total_results: 2` — so a missing id is reported per-id in `unresolved`. |

### Pagination

Observation search supports two ways to continue. Every route uses the applied page size for its own [paging window](#page-sizes-and-payload-measurements).

- **`page`** (1-based, default 1) walks the first 10,000 results cleanly under `observed_on`, `created_at`, `updated_at`, and `id`; paging under `votes`, `species_guess`, `geo_score`, or `random` can repeat and skip records because upstream does not stabilize ties or reshuffles per request. Every non-empty multi-page response under those four orderings (`total_results > applied per_page`, including mid-walk, window-edge, and the `has_more: false` final page) discloses that instability and routes callers to `order_by: "id"`, `order: "desc"`, and `next_cursor`. `page × per_page > 10,000` is refused in-process (before `applyLimit()`) rather than sent.
- **`cursor`** continues past the window. The value is the `id` of the last record on the previous page, sent upstream as `id_below`. Verified contiguous: `order_by=id&order=desc&per_page=3` returned ids `401666986, 401666956, 401666942`; re-calling with `id_below=401666942` returned `401666869, 401666817, 401666811`.
- A cursor is only a correct continuation under id ordering, so **supplying `cursor` forces `order_by=id&order=desc`**, and the applied ordering is echoed in the enrichment block. Supplying `cursor` and `page` together is a typed error rather than a silent precedence rule.
- **`next_cursor` is issued only when the applied ordering is `id desc`** — requested outright, or forced by a cursor. Under any other ordering `id_below` is not a continuation: verified 2026-09-24 on `place_id=1&taxon_id=48662&per_page=3`, an `observed_on asc` page (1899-11-30, 1899-11-30, 1958-07-04) continued by its last id jumped to 2021, a default-ordered page's cursor repeated one of its own records, and an `id asc` page's cursor (6171) returned page 1 again, reversed. `id asc` is excluded too, since only `id_below` is sent. Every other ordering gets `Raise page to {n} to continue`, and a page whose successor would cross 10,000 gets `re-run with order_by "id" and order "desc" and follow next_cursor, or narrow the filters` — the same route the `result_window_exceeded` recovery names.
- **A cursor walk ends on the full page that reaches the below-cursor total.** Under a cursor `total_results` counts only the records below it: verified 2026-11-11 on the default research-grade, wild cohort, `id_below=200000000` reported 115,008,815 and `id_above=199999999` 111,029,766, within 34 of the unfiltered 226,038,547, and cursors 47, 42, 40, 39 and 38 reported 5, 3, 2, 1 and 0. So `has_more` compares `per_page` with that total, as the page path compares `page × per_page`: a full page whose total equals `per_page` reports `has_more: false` and no `next_cursor`, rather than sending the caller after an empty page.
- **An empty page with `total_results > 0` is past the end, not a zero-hit.** On the page path of `inaturalist_search_observations`, and on `inaturalist_get_species_counts` and `inaturalist_get_leaderboard`, the notice names the last page holding results, `ceil(total_results / per_page)`, and says the filters did not empty it. A page at or before that one that still comes back empty means upstream's count ran ahead of its rows, and the notice says so rather than naming a "last page" the request did not pass. The zero-match guidance applies only when `total_results` is 0.
- `total_results` drifts between calls on a live index (4,660,480 then 4,660,477 seconds apart). It is reported as an upstream estimate, not a stable count.

---

## Provenance and licensing

The API is open; the records are not uniformly open. Every record-bearing response carries:

| Signal | Source | Rule |
|:--|:--|:--|
| `license_code` | `license_code` on the observation | Verbatim, nullable. **Null means all rights reserved.** Never coerced to `""`, `"unknown"`, or a default licence. |
| Photo `attribution` | `photos[].attribution` | Verbatim, never reformatted, never truncated in `structuredContent`. |
| Photo `license_code` | `photos[].license_code` | Verbatim, nullable, independent of the observation's own licence. |
| Photo `open` | hosting domain | `inaturalist-open-data.s3.amazonaws.com` → `true`; anything else → `false`. |
| `obscured` | `obscured` | Surfaced, never resolved. When true, `coordinate.accuracy_m` carries `public_positional_accuracy` (26,839 m on the probed record) and `format()` labels the point as an obscured locality rather than a sighting position. |
| `quality_grade` | `quality_grade` | On every record. |
| `url` | `uri` | So a human can reach the source record and its full attribution. |

Observer identity collapses to `user.login`. The upstream `user` object carries `name`, `orcid`, `icon_url`, counts, and preferences; a hosted relay must not ship 20 full profiles per page nobody asked for, and the real name is not needed to credit an observation.

Photos are linked, never proxied or re-hosted.

---

## Tools — detail

Shared conventions below: every param table's `maps to` column names the verified upstream parameter; a blank means the parameter is handled in-process. Identification search accepts only `place_id` for geography. The observation-based tools accept an area in exactly one of three forms — `place_id`, the `lat`+`lng`+`radius` triple, or the `nelat`+`nelng`+`swlat`+`swlng` bbox — validated as a unit and refused when mixed or partial.

**Truncation disclosure is unconditional.** Every tool that caps a list returns `truncated`, `shown` and `cap`, including zero-hit and under-cap pages. The framework validates the merged result against `output.extend(enrichment)`, so omitting required fields on any branch fails the call.

**Supplemental lookups (taxon status, annotation vocabulary, identification taxon names, category counts and optional name searches).** Search, species counts, histogram, both leaderboard kinds, similar species and controlled-term usage check a supplied `taxon_id` after the primary query succeeds, even for empty results, reading the raw `/taxa/{id}` response from the six-hour profile cache. Identification search also checks a supplied `observation_taxon_id`, and resolves any proposal taxon still unnamed after Tier 1 embedded-data reuse by checking `/taxa/{id}` cache entries then issuing one supplemental `GET /taxa?id=<ids>&is_active=any&per_page=<n>` batch (chunked by 200, never writing partial batch records into `/taxa/{id}` profile keys). Observation search, species counts, histogram and both leaderboard kinds likewise check supplied `term_id` / `term_value_id` post-query against the 24-hour cached `/controlled_terms` vocabulary (reusing the in-memory decode fetch on search when `include` contains `annotations`). A cache miss can cost one single-attempt supplemental request when time and capacity allow: supplemental checks count waiting primaries (`primaryQueue.length`), wait in a FIFO queue for the next open pacing start window, yield to ready primaries without dropping while `active < maxConcurrentRequests`, wake when `primaryQueue` empties, re-check `ctx.state` after waiting, and coalesce concurrent same-tenant misses behind an isolated upstream `AbortController` so one caller's abort or deadline expiry never cancels sibling callers or caches failures. Unscoped calls and `ident_taxon_id` alone trigger no taxon check; calls without `term_id` trigger no controlled-terms check.

Only explicit `is_active: false` on a matching profile identifies a retired taxon. A notice on both surfaces names the original ID and lists the published `current_synonymous_taxon_ids`. Multiple IDs can indicate a split. An empty list means no recorded successor, while an unpublished list leaves successors unknown. The caller chooses whether to repeat the query with a successor. Active taxa add no notice. A skipped or unavailable check preserves the answer and reports unknown status with a pointer to `inaturalist_get_taxon` (or unchecked annotation IDs with a pointer to `inaturalist_list_reference` topic `controlled_terms`). Caller cancellation and primary failures propagate.

### `inaturalist_list_reference`

Decodes the vocabularies used by the other tools. Static topics require no upstream request. Controlled terms use a cached vocabulary, with observed usage and a taxon status check when scoped.

| Param | Type | Maps to | Notes |
|:--|:--|:--|:--|
| `topic` | enum, required | — | `controlled_terms` \| `quality_grades` \| `licenses` \| `ranks` \| `iconic_taxa` \| `conservation_status_codes` |
| `taxon_id` | int ≥ 1, optional | `taxon_id` | Only valid with `topic: "controlled_terms"`. Adds observed annotation usage for that taxon. |

Sources per topic:

| Topic | Source | Content |
|:--|:--|:--|
| `controlled_terms` | `GET /controlled_terms`, cached 24 h | 7 attributes verified live: Life Stage (1), Sex (9), Flowers and Fruits (12), Alive or Dead (17), Evidence of Presence (22), Established (33), Leaves (36). Each with `{ id, label, multivalued, values: [{ id, label, blocking }] }`. |
| `quality_grades` | Static, spec-derived | `research`, `needs_id`, `casual`, with the data-quality criteria the spec exposes as filters: accurate, date, evidence, location, needs_id, recent, subject, wild. |
| `licenses` | Static, spec enum | `cc-by`, `cc-by-nc`, `cc-by-nd`, `cc-by-sa`, `cc-by-nc-nd`, `cc-by-nc-sa`, `cc0`, plus the null case meaning all rights reserved. |
| `ranks` | Static, API spec and `Taxon.ranks` source | The 35 usable ranks, excluding `root` and `subkingdom`. Level notes cover the eight spec-documented rungs plus ten supplemental source-table ranks, including fractional levels. |
| `iconic_taxa` | Static, spec enum | The 14 values. |
| `conservation_status_codes` | Static, spec enum | Nine entries decoding the `iucn` level a taxon's conservation listings carry: the `csi` codes `LC, NT, VU, EN, CR, EW, EX` with notes `iucn 10.` … `iucn 70.`, then `NE` (`iucn 0.`) and `DD` (`iucn 5.`), each noted as carried on listings and not a `csi` value. A taxon's `conservation_statuses[].status` is authority-specific free text (`"Special Concern"`, `"G4"`, `"Sujeta a protección especial"` all observed) while `csi` is the normalised search filter over the `iucn` level. |

With `taxon_id`, the `controlled_terms` topic adds an `observed_usage` array from `GET /observations/popular_field_values?taxon_id=`, projected to `{ attribute, term_id, value, term_value_id, count }` from `controlled_attribute.{label,id}`, `controlled_value.{label,id}`, and `count` — worldwide across every quality grade, wild and captive (not filtered by area, quality grade, or captivity). For taxon 48662 that is Life Stage (1) = Adult (2) 336,576, Alive or Dead = Alive 128,365, Life Stage = Larva 127,161, and so on. The ids are named for the filter parameters they feed, and they ride because labels repeat across attributes: "Egg" is value 7 under Life Stage and value 30 under Evidence of Presence, and "Cannot Be Determined" is value 20 under both Sex and Alive or Dead. A missing id is `null`, never invented. `inaturalist_list_reference` omits the per-entry `month_of_year` breakdown; cohort-filtered monthly curves ride `inaturalist_get_histogram` (`by_annotation: true`).

`/controlled_terms/for_taxon` is **not** used: it matches a term's `taxon_ids` exactly rather than by ancestry, so it returned zero results for taxon 48662 (monarch), zero for 52669 (a fern), zero for 47158 (Insecta), and only "Flowers and Fruits" for 47126 (Plantae). Observed usage counts answer the same question honestly.

**Output:** `topic`, `entries[]` (shape varies by topic; `{ id, label, values[] }` for `controlled_terms`, `{ code, label, notes }` for the static topics), `observed_usage[]` (optional), `source` (`"upstream"` or `"static"`).

**format():** the topic name and its source as a header line, then one `- ` bullet per entry — `**{label}** · id {id} · multivalued: {bool}` for `controlled_terms`, with each value on an indented line below as `{value label} (id {value id}, blocking: {bool})`, and `**{label}** · code {code}` for the static topics, with `notes` on an indented line below. When `observed_usage` is present it follows as its own `### Observed usage (worldwide, all quality grades, wild and captive)` list, `{attribute} = {value} — {count} observations · term_id {term_id} · term_value_id {term_value_id}`, most-used first, with `not published` for a null id.

**Errors:**

| reason | code | when | recovery |
|:--|:--|:--|:--|
| `taxon_id_not_applicable` | `ValidationError` | `taxon_id` was supplied with a topic other than `controlled_terms`. | `Drop taxon_id, or set topic to controlled_terms where taxon-scoped annotation usage applies.` |
| `unknown_taxon_id` | `ValidationError` | iNaturalist answered 422 because the taxon_id does not exist. | `Resolve the organism name with inaturalist_resolve_name and pass the taxon id it returns.` (`thrownBy: 'service'`) |
| `rate_budget_exhausted` | `RateLimited` | The daily request budget for the current UTC day is spent. | Same string as `inaturalist_search_observations`. (`thrownBy: 'service'`, not retryable) |

If `observed_usage` is empty, a notice explains that the full vocabulary still applies. Any taxon status guidance joins the same notice.

### `inaturalist_resolve_name`

The name-to-id front door. A miss is a result, not a failure.

| Param | Type | Maps to | Notes |
|:--|:--|:--|:--|
| `q` | string, 1–100, required | `q` | Leading and trailing whitespace is trimmed in the handler (and in `nameLimit`) after the `blank_query` check, so padded numeric IDs like `" 48662 "` hit numeric singleton lookup. Taxa match word starts within a name (falling back once to broader taxon search on unpaged non-numeric alphanumeric 0-hit autocomplete) or an exact positive-integer numeric ID (`/^[1-9]\d*$/`); other types use analyzed record text with limited spelling tolerance. Whitespace-only `q` fails pre-I/O as `blank_query`. |
| `type` | enum, default `taxon` | `sources` | `taxon` \| `place` \| `project` \| `user` \| `any`. Taxon name browsing uses `/taxa`; other taxon calls use `/taxa/autocomplete` (with one fallback to `/search?sources=taxa&per_page=100` on unpaged non-numeric alphanumeric misses). Other types route to `/search` with `sources` set to `places` / `projects` / `users`, or omitted for `any`. |
| `rank` | enum, optional | `rank` | One of the 35 usable ranks, including `complex` and `section`. Only honoured on `type: "taxon"` — `/search` has no rank filter. Enforced in-process on numeric taxon singleton lookups (where `/taxa/autocomplete` ignores `rank`) and on broader taxon fallback candidates before slicing. |
| `limit` | positive int, default 10 | `per_page` | Maximum 30 for autocomplete and numeric taxon IDs, 500 for explicit taxon name pages, 100 for every `/search` type. Strict mode advertises 500 and validates the selected route before I/O. Pre-I/O `result_window_exceeded` runs before `applyLimit()`. A local slice enforces the applied size even when autocomplete returns related taxa beyond it. `totalCount` retains upstream’s `total_results` (`0` or `1` on numeric taxon singleton lookups after rank filtering, or the verified match count within the top 100 when a ranked broader taxon fallback exceeds 100 upstream hits). |
| `page` | positive int, optional | `page` | Explicit taxon name pages use `/taxa` with `order_by=id&order=asc` from page 1. Keep `limit` unchanged; `page × applied limit` must not exceed 10,000. Numeric taxon IDs stay singleton autocomplete lookups, with later pages empty (`found: true` when page 1 matched, `found: false` when rank or ID missed). |

**Routing:** without `page`, taxon calls retain relevance-ranked `/taxa/autocomplete?q=&rank=&per_page=` suggestions. When an unpaged, non-numeric, alphanumeric `type: "taxon"` lookup still has no match after any scientific-name retry, `searchTaxaFallback()` retries once via `GET /search?q=&sources=taxa&per_page=100` (rank-filtered in-process before slicing to `limit`, disclosing the top-100 ceiling when `rank` is set and `total_results > 100`, emitting narrow-`q` truncation guidance without `page`, and degrading operational/budget errors to `found: false` + unavailable notice while propagating caller cancellation and programmer errors). Explicit nonnumeric taxon pages browse `/taxa?q=&rank=&per_page=&page=&order_by=id&order=asc`; multilingual name matching can yield a different population from autocomplete, so browse pages do not continue its relevance list. Other literal searches use `GET /search?q=&sources=&per_page=&page=` with limited spelling tolerance (returns `{ type, score, matches[], record }`; observed types: `Taxon`, `Place`, `Project`, `User`).

Alternate place spellings, optional genus checks, scientific-name retries and broader taxon searches yield to queued primary requests. If a check cannot run, the notice identifies the unavailable lookup. A direct taxon request with explicit genus notation such as `Bombus sp.` uses a primary request. On unpaged queries, verify a genus-only expression against the scientific genus, respecting `rank`. Preserve literal common names. On a miss, retry recognized citations, rank markers and comparison qualifiers before broader search. Disclose the changed text and distinguish uncertain or related taxa. In mixed search, keep original hits before considering a taxon retry.

For unpaged place resolution and name-based place lookup, add autocomplete suggestions for spelled-out US and Canadian regions. Check coded candidates against ancestor IDs because a code can denote different places. Preserve the literal hits, deduplicate by ID, and distinguish recovered suggestion counts from complete upstream totals. An explicit page resumes the literal search from page 1. Also try alternate Saint, Mount and Fort spellings on misses.

The output includes `found`, `candidates[]` and optional `guidance` for a miss. Every response includes `totalCount`, `truncated`, `shown` and applied `cap`. A single `notice` combines clamp, broader-search fallback, and paging guidance. An empty explicit page with matches retains `found: true`. Past-end guidance names the last page at the applied `limit`. A later page for a matched numeric taxon ID points to page 1 as its only page.

Each candidate: `kind` (`taxon` \| `place` \| `project` \| `user`), `id`, `name` (scientific name, place name, project title, or an observer's display name — falling back to the login when the observer set none), `login` (optional, users only — the record's `login`, the same value `inaturalist_get_leaderboard`'s `entries[].login` and an observation's `observer` carry, so a user candidate joins to both), `common_name` (optional), `rank` (optional), `is_active` (optional, taxa — whenever upstream sends it), `current_synonymous_taxon_ids` (optional, inactive taxa only — the successor ids, `[]` when none is recorded), `display_name` (optional, places), `slug` (optional, places and projects), `matched_term` (optional — `matched_term` on the autocomplete route, the first entry of `matches[]` on the search route), `score` (optional, cross-kind search and broader taxon fallback), `observations_count` (optional), `photo` (optional, projected). Only project candidates with a slug carry a constructed `url`.

On project hits, project `project_type`, the link from the slug, and ordered `criteria` from `search_parameters`. Keep typed values and repeated fields. Umbrellas report `subproject_count` in place of the project ID list. Treat traditional criteria as entry rules. Collection and umbrella membership further restricts observation searches. `include: ["project_description"]` decodes member HTML and keeps link destinations without another request.

**format():** `found` first as `{n} candidates`, `No match`, or `No candidates on this page`, then one `## ` heading per candidate — `{common_name} ({name})` for taxa, `{display_name}` for places, `{name}` otherwise — carrying `kind`, `id`, `rank`, `is_active {bool}`, the successor text (`current_synonymous_taxon_ids 134693, 326296 (pass one as taxon_id for the current taxon)`, or `none recorded`), `slug`, `matched_term`, `score`, and `observations_count` on a single pipe-separated line, plus the photo block. On a miss, `guidance` renders as its own paragraph rather than the enrichment trailer, because it is the primary result.

Search-route records are 11.8 KB (Taxon) to 15.5 KB (Project) each and are projected to the fields above before anything is returned.

**Errors:**

| reason | code | when | recovery |
|:--|:--|:--|:--|
| `rank_not_applicable` | `ValidationError` | `rank` was supplied with a `type` other than `taxon`. | `Drop rank, or set type to taxon where the rank filter applies; list valid ranks with inaturalist_list_reference topic ranks.` |
| `blank_query` | `ValidationError` | `q` contains only whitespace characters. | `Pass a non-empty name or numeric taxon id in q containing non-whitespace characters.` |
| `result_window_exceeded` | `ValidationError` | Explicit `page × applied limit` exceeds 10,000. | Use an earlier page, narrow the query, or add a taxon rank filter. |
| `rate_budget_exhausted` | `RateLimited` | The daily request budget for the current UTC day is spent. | Same string as `inaturalist_search_observations`. (`thrownBy: 'service'`, not retryable) |

**Miss (`found: false`) guidance, per condition:**

| Condition | `guidance` |
|:--|:--|
| Any route, zero matches, `q` contains no letters or digits (`!/[\p{L}\p{N}]/u`) | `q contains no letters or numbers to match. Pass a name or identifier containing letters or digits.` |
| Taxon route, zero matches | `No taxon matched that text. Try fewer words, check the spelling, or try the scientific name; taxon matching uses word starts within a name.` |
| Taxon route, zero matches, `rank` was set | `No taxon of that rank matched that text. Re-run without rank, or list valid ranks with inaturalist_list_reference topic ranks.` |
| Search route (`place` / `project` / `user`), zero candidates | `No place, project, or observer matched that text. Try fewer words, or set type to any to search every record kind at once.` |
| `type: "any"`, zero matches | `Nothing matched that text across taxa, places, projects, or observers. Try fewer words or a different spelling.` |

### `inaturalist_search_observations`

The spine of the surface.

Search additionally forwards `acc_below` (positive fractional metres through 2,147,483,647, filtering upstream measured `positional_accuracy` strictly below the threshold and excluding missing measured accuracy while returned `coordinate.accuracy_m` reports public uncertainty — emitting a notice when any returned row is obscured, lacks public coordinates or accuracy, or has `coordinate.accuracy_m >= acc_below`), `obscuration` (array of `obscured`, `private`, `none`), observed `month` (integer array 1–12), `created_d1`/`created_d2` (inclusive upload calendar bounds independent of `d1`/`d2`), `updated_since` (calendar date or timezone-bearing ISO datetime), and `identifications` (one of `most_agree`, `some_agree`, `most_disagree`). Obscuration matches observer or taxon geoprivacy; `none` requires both to be open/unset. For a strict public threshold, retain only open rows with a known `coordinate.accuracy_m` below it. Even open rows can exceed the measured limit. Existing calendar validation handles upload dates; Zod's ISO datetime validator enforces calendar and timezone validity for update timestamps. Empty optional date/enum strings are unset; empty month/obscuration arrays are omitted with composed notice. Inverted upload dates use `inverted_date_range`, with recovery naming both date families.

All observation projections, including search, by-id and JSON resources, carry nullable `created_at`, `updated_at`, and `comments_count` without shortening strings. All three keys render on the text surface, including nulls (`**Comments:** <n|not published>` beside `**Identifications:**`). Zero-hit guidance includes only supplied nonempty optional filters, while past-end pages retain pagination guidance. Pre-I/O validations (including `result_window_exceeded`) run before `applyLimit()`.

| Param | Type | Maps to | Notes |
|:--|:--|:--|:--|
| `place_id` | int ≥ 1, optional | `place_id` | From `inaturalist_find_places`. Non-numeric values 500 upstream, so the schema enforces the integer. |
| `lat` | number −90…90, optional | `lat` | Requires `lng` and `radius`. |
| `lng` | number −180…180, optional | `lng` | Requires `lat` and `radius`. |
| `radius` | number, optional; applied max 20,040 by default | `radius` | **Kilometres**, greater than 0 — zero and negative values fail as `invalid_geography`. Regional and continental radii are supported; oversized values clamp to 20,040 with a composed notice, log and counter. The lat/lng/radius filter remains present at the ceiling, since an unfiltered search can include records without matching coordinates. Strict mode advertises and enforces the legacy maximum of 500. Requires `lat` and `lng`. |
| `nelat` / `nelng` / `swlat` / `swlng` | number, optional | same | All four or none. `nelat` must be at or north of `swlat`; `nelng` west of `swlng` is an antimeridian-crossing box and is accepted. |
| `taxon_id` | int ≥ 1, optional | `taxon_id` | Matches the taxon and its descendants. |
| `ident_taxon_id` | positive int array, optional | `ident_taxon_id_exclusive` | Comma-joined. Every ID must occur among current, non-hidden identifications or their ancestors. One identification can satisfy several IDs. Withdrawn identifications do not count. An unknown ID can yield zero matches. The assigned `taxon_id` and the identifier in `ident_user_id` are independent filters. |
| `expected_nearby` | boolean, optional | `expected_nearby` | `true` requires an indexed geomodel score (`geo_score`) of at least 1 at the observation’s location. `false` requires a score below 1. Both exclude unscored observations. Omit the filter to include them. |
| `d1` / `d2` | string `YYYY-MM-DD`, optional | `d1` / `d2` | Observed on or after / on or before. A malformed or calendar-invalid value drops the filter upstream, so both the pattern and calendar validity are enforced in the schema; `d1` after `d2` fails as `inverted_date_range`. |
| `quality_grade` | enum array, default `["research"]` | `quality_grade` | Joined with commas. Widening to `needs_id` roughly doubles the corpus and lowers identification confidence. |
| `captive` | boolean, default `false` | `captive` | `false` selects wild records only; `true` selects captive or cultivated records only, never both cohorts. Captive and cultivated records are graded `casual`, so pair `true` with `"casual"` in `quality_grade`; without it the call still runs and the captive cohort notice below discloses the grade-inconsistent cohort. |
| `term_id` | int array, optional | `term_id` | Annotation attribute ids from `inaturalist_list_reference`. Multiple distinct ids match any one annotation, not all annotations. Checked post-query against the 24-hour cached `/controlled_terms` vocabulary to disclose unlisted IDs in `notice`. |
| `term_value_id` | int array, optional | `term_value_id` | Requires `term_id`; ignored upstream on its own. Arrays are membership sets, not positional attribute/value pairs: one annotation must match an attribute and a value from the supplied sets. Multiple distinct members produce a composed union notice on search, species counts and histogram, and a post-query `/controlled_terms` check discloses unowned cross-attribute values and unlisted IDs. |
| `iconic_taxa` | enum array, optional | `iconic_taxa` | The 14 spec values. |
| `hrank` / `lrank` | enum, optional | `hrank` / `lrank` | Highest (coarsest) / lowest (finest) taxonomic rank of the identification. Compared by rank level, as upstream does; an `hrank` below `lrank`'s level fails as `inverted_rank_range`. |
| `csi` | enum array, optional | `csi` | `LC, NT, VU, EN, CR, EW, EX`; global listings plus listings at exactly `place_id`, excluding ancestor-place listings. |
| `threatened` / `native` / `introduced` / `endemic` | boolean, optional | same | Taxon status relative to the observation's location. |
| `user_id` | int ≥ 1, optional | `user_id` | One observer, from `inaturalist_resolve_name` type `user` → `id`. Mutually exclusive with `user_login`. |
| `user_login` | string, optional | `user_login` | One observer, by the `login` on a resolve_name user candidate, a leaderboard entry, or an observation's `observer`. Blank `""` reads as unset; surrounding whitespace is trimmed, and whitespace-only strings, `"any"`, and comma lists fail pre-I/O without changing advertised JSON Schemas. Mutually exclusive with `user_id`. |
| `ident_user_id` | int ≥ 1 \| string, optional | `ident_user_id` | Records carrying an identification by this user, as a numeric id or a single login from `inaturalist_resolve_name` type `user`. The user's own observations count. Blank `""` reads as unset; string values trim surrounding whitespace and reject whitespace-only strings, `"any"`, and comma lists pre-I/O. |
| `unobserved_by_user_id` | int ≥ 1 \| string, optional | `unobserved_by_user_id` | Records of taxa this user has never observed, as a numeric id or a single login from `inaturalist_resolve_name` type `user`. Blank `""` reads as unset; string values trim surrounding whitespace and reject whitespace-only strings, `"any"`, and comma lists pre-I/O. |
| `project_id` | int 1…2147483647, optional | `project_id` | One project, from `inaturalist_resolve_name` type `project` → `id`. The upstream signed-int ceiling prevents retried 500 failures. |
| `licensed` | boolean, optional | `licensed` | The observation's own licence is not null — any licence, the NC and ND variants included. |
| `photo_licensed` | boolean, optional | `photo_licensed` | At least one photo's licence is not null. |
| `license` | enum array, optional | `license` | The observation's own `license_code` is one of these — the seven `LICENSE_CODES` (`cc-by`, `cc-by-nc`, `cc-by-nd`, `cc-by-sa`, `cc-by-nc-nd`, `cc-by-nc-sa`, `cc0`), comma-joined as OR. Each value is lowercased before the enum, since upstream reads `CC0` as `cc0`. Probed on `place_id=14&quality_grade=research`: `cc0` 668,197, `cc-by` 1,483,169, `cc-by,cc0` 2,151,366 of 16,274,317. |
| `photo_license` | enum array, optional | `photo_license` | At least one photo carries one of these codes, matched independently of the record's own licence — a `license=cc-by&photo_license=cc0` record came back with `license_code: "cc-by"` and `cc0` photos. |
| `q` | string, optional | `q` | Free text over observation properties. |
| `search_on` | enum, optional | `search_on` | `names` \| `tags` \| `description` \| `place`. Requires `q`. |
| `order_by` | enum, default `observed_on` | `order_by` | `created_at` \| `geo_score` \| `id` \| `observed_on` \| `random` \| `species_guess` \| `updated_at` \| `votes`. `observed_on`, `created_at`, `updated_at`, and `id` page cleanly within 10,000 results; `votes`, `species_guess`, `geo_score`, and `random` can repeat and skip records across pages (disclosed on every non-empty page where `total_results > applied per_page`). Forced to `id` when `cursor` is supplied. `id` with `order: "desc"` is the only ordering that issues `next_cursor` — see Pagination. |
| `order` | enum, default `desc` | `order` | |
| `page` | int ≥ 1, default 1 | `page` | Refused in-process (before `applyLimit()`) when `page × applied per_page > 10000`. Stable under `observed_on`, `created_at`, `updated_at`, and `id`; unstable under `votes`, `species_guess`, `geo_score`, and `random`. |
| `cursor` | string, `^[1-9]\d*$`, value ≤ 2147483647, optional | `id_below` | The `next_cursor` from a previous id-descending page — always a decimal observation id. Malformed and int32-overflow values fail schema validation before upstream can answer 500. Mutually exclusive with `page`. |
| `per_page` | positive int, applied max 200, default 10 | `per_page` | The entire page is returned. Strict mode rejects values above 200. |
| `include` | enum array, optional | — | `photos` \| `annotations` \| `sounds` \| `place_ids`. |
| `sounds` | boolean, optional | `sounds` | `true` selects records with recordings, `false` selects records without them, and omission leaves media unrestricted. This filters records independently of `include: ["sounds"]`, which expands audio arrays. The zero-hit notice names `sounds` when supplied. |

The output includes `total_results`, `observations[]` (every projected sighting on the page), `has_more` (boolean) and optional `next_cursor` (string, only when `has_more` and the applied ordering is `id desc`). `SearchObservationSchema` omits the fifteen detail-only fields from the shared full schema. Only photos, annotations, sounds, and public containing `place_ids` are expandable here.

The omitted fields are `quality_metrics`, `identifications`, `identifications_total`, `identifications_shown`, `identifications_hidden`, `comments`, `comments_total`, `comments_shown`, `comments_hidden`, `community_taxon`, `identification_disagreements_count`, `description`, `observation_fields`, `observation_fields_total`, and `observation_fields_shown`. Search retains `community_taxon_id`, identification tallies, `outlinks`, and media/`place_ids` expansions. Detail and JSON resource schemas retain the full observation schema (the resource never requests `place_ids`).

`format()` writes a header with `total_results`, the number returned, `has_more`, and optional `next_cursor`. Each observation has a taxon heading, IDs and URL, an `**Outlinks:**` line (links joined by ` · `, or `none`), dates, locality, coordinate uncertainty, quality and captivity, licensing, identification tallies, `**Comments:** <n|not published>`, photo/sound counts, and an optional `**Place IDs:**` line (`place_ids.join(', ')` or `none`). Only `### Photos`, `### Annotations`, and `### Sounds` expansion blocks (plus `**Place IDs:**`) can appear on search.

**Errors:**

| reason | code | when | recovery |
|:--|:--|:--|:--|
| `invalid_geography` | `ValidationError` | An area was given partially, in two forms at once, with a radius of 0 or less, or with nelat south of swlat. | `Pass lat, lng and a radius above 0 together, or all four of nelat, nelng, swlat and swlng with nelat at or north of swlat, or a single place_id from inaturalist_find_places.` |
| `inverted_date_range` | `ValidationError` | `d1` is after `d2`, or `created_d1` is after `created_d2`. | `Pass d1 on or before d2 and created_d1 on or before created_d2; observation and upload bounds are independent, inclusive calendar dates.` |
| `inverted_rank_range` | `ValidationError` | `hrank` is a finer rank than `lrank`. | `Set hrank to the coarser rank and lrank to the finer one, equal bounds select a rank level, including ranks sharing that level; list the ranks with inaturalist_list_reference topic ranks.` |
| `result_window_exceeded` | `ValidationError` | `page × per_page` would exceed the upstream 10,000-result window. | `Past 10,000 results only the cursor continues, and only on an id-descending walk: re-run with order_by "id" and order "desc", then pass each page's next_cursor as cursor. Otherwise narrow the filters to bring the records into the first 10,000.` |
| `conflicting_pagination` | `ValidationError` | Both `page` and `cursor` were supplied. | `Pass page alone to walk the first 10,000 results, or cursor alone to continue past that window.` |
| `unpaired_annotation_value` | `ValidationError` | `term_value_id` without `term_id`. | `Pass term_id alongside term_value_id; list the valid attribute and value pairs with inaturalist_list_reference topic controlled_terms.` |
| `conflicting_observer` | `ValidationError` | `user_id` and `user_login` were both supplied. | `Pass one observer, as user_id or user_login — each names the observer on its own, and a mismatched pair matches nothing.` |
| `unknown_taxon_id` | `ValidationError` | Upstream answered 422 `Unknown taxon_id`. | `Resolve the organism name with inaturalist_resolve_name and pass the taxon id it returns.` (`thrownBy: 'service'`) |
| `unknown_place_id` | `ValidationError` | Upstream answered 422 `Unknown place_id`. | Resolve the place with `inaturalist_find_places` and use a returned place ID. `thrownBy: 'service'`; also declared by species counts, histogram, leaderboard, and similar species. |
| `unknown_user` | `ValidationError` | Upstream answered 422 because `user_id`, `user_login`, `ident_user_id`, or `unobserved_by_user_id` names no user. | `Resolve the user with inaturalist_resolve_name type user and pass the id or login it returns.` (`thrownBy: 'service'`) |
| `unknown_project_id` | `ValidationError` | Upstream answered 422 `Unknown project_id`. | `Resolve the project name with inaturalist_resolve_name type project and pass the id it returns.` (`thrownBy: 'service'`) |
| `search_on_without_query` | `ValidationError` | `search_on` without `q`. | `Pass q alongside search_on, or drop search_on to search every observation property.` |
| `rate_budget_exhausted` | `RateLimited` | The daily request budget for the current UTC day is spent. | `The upstream daily request allowance is spent; retry after the next UTC midnight, or raise INATURALIST_DAILY_REQUEST_BUDGET only if this deployment does not share an egress IP.` (`thrownBy: 'service'`, not retryable; declared on every tool) |

Enrichment includes `applied_filters` for defaults and forced cursor ordering. One `notice` combines normalization, clamp, ignored-array, annotation union/membership, captive-cohort, taxon-status, coordinate-accuracy mismatch, empty-page and continuation guidance. `truncated`, `shown` and `cap` appear on every response. `total_results` stays in output.

**Zero-hit notice fragments, composed by condition:**

| Condition | Fragment |
|:--|:--|
| `q` was given and contains no letters or digits (`!/[\p{L}\p{N}]/u`) | Short-circuits the generic filter list with `q contains no letters or numbers to match. Pass query text containing letters or digits in q, or omit q.` (or `…or omit both q and search_on.` when `search_on` is set). |
| Any supplied filter among `ident_taxon_id`, `expected_nearby` (including `false`), `introduced`, `native`, `threatened`, `endemic`, `csi`, `hrank`, `lrank`, `iconic_taxa`, `month`, `acc_below`, `obscuration`, `created_d1`, `created_d2`, `updated_since`, `identifications`, `q`, `license`, `photo_license`, `licensed`, `photo_licensed` | Suggest dropping one filter at a time. With `search_on` supplied the `q` entry reads `drop search_on or drop q with it`, since dropping `q` alone fails as `search_on_without_query`. |
| `taxon_id` was given | Confirm the taxon or drop the filter. The shared taxon status check supplies any successor information. |
| An observer was given | `No sightings by that observer match the other filters. Confirm {user_id \| user_login} with inaturalist_resolve_name type user, or drop it.` |
| `ident_user_id` was given | `No sightings identified by that user match the other filters. Confirm ident_user_id with inaturalist_resolve_name type user, or drop it.` |
| `unobserved_by_user_id` was given | `No sightings of taxa that user has not observed match the other filters. Confirm unobserved_by_user_id with inaturalist_resolve_name type user, or drop it.` |
| A project was given | `No sightings in that project match the other filters. Confirm project_id with inaturalist_resolve_name type project, or drop it.` |
| An annotation filter was given (and no `annotationMembershipNotice` already fired) | `No sightings carry that annotation. Check the valid attribute and value pairs with inaturalist_list_reference topic controlled_terms.` With `taxon_id` set: `…Check which annotations exist for this taxon with inaturalist_list_reference topic controlled_terms and taxon_id.` |
| `sounds` was given | `sounds: {true \| false} selected records {with \| without} sound attachments. Omit sounds to search either cohort.` |
| A date range was given | `No sightings fall in {d1 ?? 'any start'}…{d2 ?? 'any end'}. Widen the range, or call inaturalist_get_histogram with only the filters it supports. Dropping unsupported filters can change which sightings the histogram counts.` |
| A `place_id` was given | `No sightings in that place match the other filters. Confirm place_id with inaturalist_find_places, or drop it.` |
| A radius was given | `No sightings within {radius} km of that point. Raise radius, or search a named area with a place_id from inaturalist_find_places.` |
| A bounding box was given | `No sightings inside that bounding box. Widen the box, or search a named area with a place_id from inaturalist_find_places.` |
| `quality_grade` is exactly `["research"]` and `captive` is false | `Only research-grade records were searched. Add "needs_id" to quality_grade to include sightings whose identification is not yet community-confirmed.` |
| `captive` is false | `Only wild records were searched. To search captive/cultivated-only records, use captive: true with "casual" in quality_grade in a separate call.` |
| No fragment above applies | `No sightings matched. Relax one filter at a time.` |

Fragments compose in the order above, and each names a filter once. The two cohort hints come last because they describe what was searched rather than what the caller chose; under `captive: true` the research-grade hint is withheld, since captive records are graded `casual` and `needs_id` would not widen the search. The `No sightings matched` fallback appears only when no fragment applies. No fragment names a filter the call did not supply, an empty array already reported as ignored included. These apply only when `total_results` is 0; an empty page with matches upstream gets the past-the-end notice instead (see Pagination) — `Page 40 is past the end: 93 records match, so the last page holding results at per_page 25 is 4. Request page 4 or lower — the filters are not what emptied this page.` An empty page under a `cursor` has no page offset, and upstream's total counts only what lies below the cursor, so it gets `No records below cursor {cursor} match these filters, so the id-descending walk is complete.` A walk normally ends one page earlier (see Pagination); an empty cursor page means nothing lies below the cursor, or the records below it were deleted or stopped matching after it was issued.

**Captive cohort notice:** with `captive: true` and no `"casual"` in `quality_grade`, every response on search, species counts, histogram, leaderboards, and similar species carries `Captive and cultivated records are graded casual, so captive: true without "casual" in quality_grade matches only records whose grade disagrees with their captive flag. Add "casual" to quality_grade for captive or cultivated records.` It joins the call's other notices (clamp, ignored-array, zero-hit guidance) rather than replacing them. The call is not rejected, because the grade-inconsistent records are a real cohort and rejection would refuse calls that return correct records; `casual` is never added for the caller, since a defaulted and an explicit `["research"]` cannot be told apart.

`truncated` equals `has_more`. Both are true only when the page filled and the reported total exceeds the records through this page. `shown` counts all returned observations and `cap` is the applied `per_page`. Under `id desc`, continuation names `next_cursor`. Stable non-`id desc` orderings name the next page when it fits, or recommend restarting in descending ID order at the window edge. Under `votes`, `species_guess`, `geo_score`, and `random`, every non-empty multi-page response (`total_results > applied per_page`, including mid-walk, window-edge, and the `has_more: false` final page) discloses that paging can repeat and skip records and routes callers to `order_by: "id"`, `order: "desc"`, and `next_cursor`.

### `inaturalist_search_identifications`

`GET /identifications` selects proposals. The observation index only matches current identifications, so non-current proposals require a separate search. `current` defaults to `true`; `current: false` covers both withdrawals and proposals replaced after a taxon change. Optional boolean filters `is_change` (select or exclude the proposals a change added) and `taxon_active` (pair `true` with `current: false` to isolate withdrawals on active taxa, or `false` for retired taxa) forward to both `/identifications` and `/identifications/categories` and are omitted from `applied_filters`. `taxon_id` scopes the proposed taxon and `observation_taxon_id` scopes the assigned taxon. `user_id` and `user_login` are mutually exclusive identifier selectors. `category`, `own_observation`, `place_id` and `quality_grade` further filter the rows.

`d1` and `d2` bound creation dates in UTC. A bare `d2` stops at midnight, so send the end of the day on both endpoints. `observed_d1` and `observed_d2` independently bound sighting dates. Validate both ranges before I/O. Keep the upstream distinction between a rejected taxon filter and an empty result for an unmatched observation taxon.

Return each identification with its author, timestamp, proposed taxon (`IdentificationTaxonSchema`, carrying nullable `is_active`), `taxon_change` (`{ id, type } | null`), `own_observation` (`boolean | null`, search-only), category, current and disagreement flags, vision provenance, and literal body, plus `observation.{id, taxon, quality_grade, observed_on, observer, place_guess}` (0 extra requests; `place_guess` blockquoted with `null` and `""` distinct, no login inference). Missing proposal taxon names resolve in two tiers: Tier 1 reuses named taxa already embedded in `observation.identifications` / `observation.taxon` on the same page (0 extra requests); Tier 2 checks `/taxa/{id}` cache entries then runs one supplemental `GET /taxa?id=<ids>&is_active=any&per_page=<n>` batch (chunked by 200, never writing partial batch records to `/taxa/{id}` profile keys), failing soft to `name: null` + notice + `name unavailable`. Page by descending identification ID. Supply `next_cursor` as `cursor` to continue with `id_below`.

`include_category_counts: true` adds a request to `/identifications/categories` with the same filters (including `is_change` and `taxon_active`), excluding page size, page and cursor. Report the buckets as returned. Their sum can differ from `total_results`, so never fill missing categories or derive the search total from that response. The supplemental queue coalesces identical concurrent requests within a tenant. Counts are never cached. Unavailable counts return `null` alongside the primary page and a notice.

### `inaturalist_get_observation`

| Param | Type | Maps to | Notes |
|:--|:--|:--|:--|
| `observation_id` | int array, 1–100 submitted by default | path `id` | Deduplicate in first-seen order, attempt the first ten distinct IDs in one request, and return the remainder as `deferred`. With clamping disabled, accept at most ten submitted IDs. |
| `include` | enum array, default `["identifications"]` | — | `identifications` \| `comments` \| `photos` \| `annotations` \| `sounds` \| `place_ids`. The two thread arms share the `array_limit` budget; the `.describe()` states the rule and names `identifications_total`. |
| `array_offset` | int ≥ 0, default 0 | — | Absolute index into every capped array (`identifications`, `comments`, `observation_fields`), each sorted by ascending `id`. Pass the previous reply's `next_array_offset` to continue; for the newest entries of one array on a single-ID call, pass `max(0, <array>_total - array_limit)` using the applied `array_limit` (one array per call, since all three share `array_offset`). Past the end returns empty arrays with their totals. |
| `array_limit` | positive int, default 40, applied max 1,500 | — | Entry budget per capped array, shared across the records returned. Oversized values clamp by default; strict mode rejects values above 1,500. |

**Output:** `observations[]` — resolved attempted IDs in requested order, once per distinct ID — with the full observation schema and selected expansions. Detail adds `community_taxon`, `identification_disagreements_count`, `description`, and `observation_fields` with total/shown counts. `unresolved[]` carries `{ observation_id }` for attempted misses; ordered `deferred[]` carries the same shape for unattempted IDs, and is empty when nothing was deferred. `array_offset` echoes the page's offset; `next_array_offset` (number or null) is the offset that continues every capped array of every record, null when none holds entries past this page.

Upstream answers `/observations/{ids}` sorted by id as a string — requesting 5890862, 106687320, 322939816, … returned 101960556, 106687320, 116370592, … — so `getObservations()` puts the records back in the requested order before they leave the service. It takes `{ arrayOffset, arrayLimit }` options, derives each record's share with `threadCap(records, arrayLimit)`, and sorts and pages the capped arrays before projecting them. Detail is never cached, so every page re-downloads the whole record.

| Detail field | Type | Maps to | Notes |
|:--|:--|:--|:--|
| `description` | string \| null | `description` | The observer's own note — host plant, behaviour, habitat, count ("caterpillar on narrow-leaf milkweed along fisherman's access rd" on 402402822). Third-party free text. 23% of 272 sampled observations carry one. |
| `observation_fields` | `{ name: string \| null, value: string, datatype: string \| null, taxon? }[]` | `ofvs[].name`, `ofvs[].value`, `ofvs[].datatype`, `ofvs[].taxon` | Observation-field values filled in on the record, usually by a project, sorted by ascending field-value `id`. An entry whose `value` is blank or whitespace is dropped; every other value is relayed verbatim, the string `"null"` included. 10% of sampled observations carry any, and all values seen are strings. `taxon` is the five-field summary when upstream resolved a taxon-type value (412088410 Host → Miscanthus 125625); a free-text value in a taxon-type field (5890862 `Species: Ondatra zibethicus`) carries none. A null `datatype` renders `(datatype not recorded)`. The tail is long — 5890862 carried 906 on 2026-09-23 and 923 by November 2026 — so the list takes the same per-record share and `array_offset` paging as the thread arrays, counted after blanks are dropped, with `observation_fields_total` / `observation_fields_shown` beside it. |

`non_owner_ids` (14,925 bytes on the probed record, a near-duplicate of `identifications`) is dropped. `searchObservations()` never sets the detail arm, so a search record carries neither `description` nor `observation_fields`.

**format():** the search record layout (including `**Comments:** <n|not published>`) plus community consensus, detail disagreement count, description, observation fields, and selected identification/comment threads (each identification rendering `taxon.is_active`, `taxon_change`, and `name unavailable` when a proposed taxon name is null). Present-empty arrays render their heading and `none`; counts render even at zero. An absent description is omitted, null renders `no description`, an empty string renders `empty string`, and nonempty text is quoted literally. Observation fields render `- **Name** (datatype): value`, plus ` — <taxon line>` when upstream resolved a taxon. Capped headings show shown/total counts and the kept entry range by ascending id (`### Identification thread — 40 of 1114 shown: entries 1–40 by ascending id`; a page past the end reads `0 of {total} shown, array_offset {n} is past the last entry`). Each included thread renders `**identifications_hidden:** {n} — hidden entries across the whole thread, the same on every page` or `**comments_hidden:** {n} — hidden entries across all comments, the same on every page` under its heading, and each identification flag line or comment line carries `hidden: true|false` when upstream sent it. A closing `**Array page:** array_offset {n} · next_array_offset {n | null — no capped array continues past this page}` line precedes the `**Unresolved ids:**` and `**Deferred ids:**` lists, which distinguish attempted misses from unattempted work.

**Errors:**

| reason | code | when | recovery |
|:--|:--|:--|:--|
| `not_found` | `NotFound` | No attempted ID resolved and no deferred IDs remain. | `Check the observation ids, or find current ones for this area with inaturalist_search_observations.` |
| `rate_budget_exhausted` | `RateLimited` | The daily request budget for the current UTC day is spent. | Same string as `inaturalist_search_observations`. (`thrownBy: 'service'`, not retryable) |

Partial success is the norm: attempted IDs that resolve come back in `observations`, attempted misses in `unresolved`, and unattempted IDs in ordered `deferred`. `not_found` applies only when no attempted record resolves and `deferred` is empty. Re-call with deferred IDs and the same `include`; the per-record array share still depends on the number of resolved records.

**Enrichment:** `truncated` (required, written on every path) is true when a capped array of any record holds entries past this page, and one composed `notice` retains all applicable clamp, unresolved-ID, array-cut, and deferred-ID segments. Deferred guidance re-calls `inaturalist_get_observation` with those IDs and the same `include`. Array-cut guidance names each affected ID with the entries kept against the total, the kept range by ascending id, and `next_array_offset` with the same `observation_id` and `include`, plus raising `array_limit` while it is below its ceiling.

### `inaturalist_get_species_counts`

Counts leaf taxa, including hybrids and coarser identifications; subspecies roll up to their species. Field names remain `total_results` and `species`.

Search and species counts share `introduced`, `native`, `threatened`, `endemic`, `csi`, `hrank`, `lrank`, and observed `month` (integer array, 1–12). These fragments are deliberately absent from tools whose endpoint or handler does not forward them. `csi` includes global statuses and listings at exactly `place_id`, excluding ancestor-place listings; status flags refer to each observation's indexed taxon at its location. Species counts additionally accepts exact `rank` from `RANKS`; `rank=species` is distinct from a species-level band that also includes hybrid. Inverted rank levels fail as `inverted_rank_range` before a request. Empty month/csi arrays are omitted with composed guidance; zero-hit remedies name supplied nonempty filters only.

| Param | Type | Maps to | Notes |
|:--|:--|:--|:--|
| area params | as above | same | One form, validated as a unit. |
| `taxon_id` | int ≥ 1, optional | `taxon_id` | Narrows to a clade — birds within a park, say. |
| `ident_taxon_id` | positive int array, optional | `ident_taxon_id_exclusive` | Require all IDs across current, non-hidden identifications and their ancestors before counting. Leaf counts need not sum to the observation total. |
| `expected_nearby` | boolean, optional | `expected_nearby` | Score at least 1 for `true`, below 1 for `false`. Only omission includes unscored observations. The same taxon can appear in both rankings. |
| `d1` / `d2` | `YYYY-MM-DD`, optional | same | |
| `quality_grade` | enum array, default `["research"]` | `quality_grade` | |
| `captive` | boolean, default `false` | `captive` | As on search: pair `true` with `"casual"` in `quality_grade`, or the captive cohort notice discloses the grade-inconsistent cohort. |
| `term_id` / `term_value_id` | int arrays, optional | same | Same pairing rule and post-query `/controlled_terms` membership/unlisted notice as search. |
| `iconic_taxa` | enum array, optional | `iconic_taxa` | |
| `user_id` / `user_login` / `project_id` | as on `inaturalist_search_observations` | same | One observer or one project; the same pairing rule and blank-login handling. Probed with no quality or captive filter: `user_id=1` and `user_login=kueda` both 11,698 taxa, `project_id=227779` 73,833, against 597,770 unfiltered. |
| `ident_user_id` / `unobserved_by_user_id` | as on `inaturalist_search_observations` | same | Taxa recorded in records the user identified, the user's own observations counting, and taxa the user has never observed. Each takes an id or a login. Probed on `place_id=1282` in November 2026: `unobserved_by_user_id=134993` and its login both left 14,203 of 15,928 taxa. |
| `per_page` | positive int, applied max 500, default 25 | `per_page` | Strict mode rejects values above 500. Pre-I/O validations run before `applyLimit()`. |
| `page` | int ≥ 1, default 1 | `page` | Species counts can page beyond 10,000 taxa. |

**Default output:** `total_results` (leaf taxa matching), `species[]` — `{ position, taxon_id, name, common_name, rank, iconic_taxon_name, observation_count, establishment_means?, photo }`, from `results[].count` and `results[].taxon`. `position` is the row's absolute place in the ranking, counted from page 1: the service computes `(page − 1) × per_page + index + 1` from the raw row index, as `getLeaderboard` does, so a row dropped for carrying no taxon leaves a gap rather than renumbering the rest. `rank` stays the taxonomic rank.

For a `place_id`, leaf and similar-species rows carry `establishment_means`. Only a listing whose own place ID matches the area supplies a value. An ancestor listing or a naming preference cannot establish local status.

**Grouping.** `group_by` returns ranked `groups`, an empty `species` array and a group count in `total_results`. Each group carries its absolute position, taxon ID, names, observation count and leaf-taxon count. Sort by descending observations then ascending taxon ID before slicing. Subtract all groups from the independent observation total for `ungrouped_observation_count`. This is an estimate because the totals can refresh separately. Reject negative remainders. Adding the taxonomy response’s unassigned count to its direct counts would count observations assigned to Life twice. Grouped `unobserved_by_user_id` fails as `incompatible_grouping` because the aggregate endpoints use a different leaf population.

Join both iconic endpoints by taxon ID for `iconic_taxon`. Broad cohorts can undercount leaves. For `order`, `family` or `genus`, check the leaf total first and ask for a narrower cohort above 60,000 (`group_cohort_too_large`). The taxonomy response grows with the entire selection. Use descendant counts including direct records, roll terminal subspecies up to their species and count a terminal group itself. Fetch names for the requested page in batches. Incomplete counts fail instead of producing an empty ranking.

**format():** `total_results` as a header line, then a numbered list ranked by `observation_count` — `{position}. **{common_name}** (*{name}*) — {observation_count} observations · {rank} · {iconic_taxon_name} · taxon_id {taxon_id}` — with the photo block indented under each entry. Page 3 at `per_page` 3 numbers its rows 7, 8, 9.

**Errors:** `invalid_geography`, `inverted_date_range`, `inverted_rank_range`, `unpaired_annotation_value`, `conflicting_observer`, `unknown_taxon_id`, `unknown_place_id`, `unknown_user` (covering all four user selectors), `unknown_project_id`, `rate_budget_exhausted` — same reasons, codes, and recovery strings as on `inaturalist_search_observations`.

Enrichment includes `applied_filters`, an optional `notice` (combining clamp, ignored-array, annotation union/membership, captive-cohort, taxon-status, empty-page and zero-hit guidance) and `truncated`, `shown`, `cap` on every response. A full page with more taxa to follow also carries `truncationCeiling`, the last count on the page. Under `captive: true` without `"casual"` in `quality_grade`, every response includes the captive cohort notice.

When `total_results` is zero, the notice includes `No taxa recorded for those filters.` It suggests dropping supplied filters one at a time (`ident_taxon_id`, `expected_nearby` including `false`, `introduced`, `native`, `threatened`, `endemic`, `csi`, `hrank`, `lrank`, `rank`, `iconic_taxa`, `month`). It skips empty arrays already reported as ignored. Further remedies cover widening supplied dates or area, confirming or dropping the taxon, observer, identifier, unobserved-by user or project, and checking annotation attributes and values with `inaturalist_list_reference` for the selected taxon (suppressed when `annotationMembershipNotice` already diagnosed the mismatch or unlisted ID). It suggests adding `"needs_id"` unless already selected or `captive` is true. An empty page past the end names the last page instead (see [Pagination](#pagination)).

### `inaturalist_get_histogram`

Histogram and both leaderboard endpoints accept `user_id` or `user_login`, plus `project_id`, through the shared observer/project fragment and endpoint allowlists. Blank login is unset; the observer pair fails as `conflicting_observer` before requests. Unknown selectors map to `unknown_user` or `unknown_project_id`, with `inaturalist_resolve_name` recovery. Histogram cache identity includes every supplied selector. Zero-hit notices name observer/project only when supplied; defaults, bucket keys and ranking positions are unchanged.

On the observers leaderboard, an observer selector selects that observer's own row. On identifiers, it selects contributors who identified that observer's sightings, not identifications authored by the named observer.

| Param | Type | Maps to | Notes |
|:--|:--|:--|:--|
| `taxon_id` | int ≥ 1, optional | `taxon_id` | Omit for all taxa in the area. |
| area params | as above | same | |
| `interval` | enum, default `month_of_year` | `interval` | `year` \| `month` \| `week` \| `day` \| `hour` \| `month_of_year` \| `week_of_year`. Absolute intervals generate the selected family's missing lower bound: year/month subtract 100 calendar years, week ten years, day one year, hour seven days, anchored to that family's upper bound or today UTC. Seasonal curves generate no bound. |
| `date_field` | enum, default `observed` | `date_field` | `observed` or `created` selects the bucket date only; it does not reinterpret either date-filter pair. |
| `created_d1` / `created_d2` | `YYYY-MM-DD`, optional | same | Inclusive upload-date bounds; same blank-as-unset, calendar validity, and `inverted_date_range` rules as observation bounds. Equal bounds select one upload calendar day; UTC bucket keys are not clipped to the input strings. |
| `d1` / `d2` | `YYYY-MM-DD`, optional | same | Observation-date bounds, independent of `date_field`. Blank values are unset; invalid calendar dates and inverted bounds are rejected. |
| `quality_grade` | enum array, default `["research"]` | `quality_grade` | |
| `captive` | boolean, default `false` | `captive` | As on search: pair `true` with `"casual"` in `quality_grade`, or the captive cohort notice discloses the grade-inconsistent cohort. |
| `term_id` / `term_value_id` | int arrays, optional | same | One life stage or reproductive state — the curve per annotation pair. Same pairing rule and post-query `/controlled_terms` membership/unlisted notice as search. For taxon 48662 in place 14, research grade and wild: unfiltered Jan / Jul 3,161 / 8,190, Larva (`1`/`6`) 721 / 1,985, Adult (`1`/`2`) 2,129 / 5,062. |
| `iconic_taxa` | enum array, optional | `iconic_taxa` | The 14 spec values, comma-joined as OR. Place 14 unfiltered sums 16,274,309; `Aves` 3,912,205, `Insecta` 2,106,479. |
| `by_annotation` | boolean, optional | — | When `true`, fetches `/observations/popular_field_values` (widened to all histogram cohort filters, cached 1 h) alongside `/observations/histogram` to return monthly phenology curves (`annotation_series`) for every annotation value recorded in the cohort. Requires `interval: "month_of_year"` and `date_field: "observed"`, otherwise fails as `by_annotation_not_applicable`. |
| `bucket_offset` | int ≥ 0, default 0 | — | Zero-based index into the ordered upstream bucket sequence (never forwarded upstream; scoped to `buckets` only, leaving `annotation_series` unaffected). Pass the previous reply's `next_bucket_offset` with the same filters — and explicit `d1` or `created_d1` matching `window_start` when the start was generated — to walk slices past 25,000 buckets without gaps or overlap. |

**Output:** `interval`, `buckets[]` — `{ key, count }` in upstream key order, up to 25,000 buckets starting at `bucket_offset` — `total` (the histogram-window sum across *every* upstream bucket, including any outside this slice, not an all-time taxon count), `next_bucket_offset` (`number | null`, null when no buckets remain after this slice), and optional `annotation_series[]` (present only when `by_annotation: true`, sorted descending by `total` with deterministic `term_id`/`term_value_id` tie-breaks; `[]` on empty cohorts). Each series entry carries `{ attribute, term_id, value, term_value_id, total, buckets }` with 12 monthly buckets (`"1"…"12"`). Because `annotation_series` comes from `/observations/popular_field_values`, counts can include voted-down annotations that a single-value filtered histogram excludes and `total` can exceed the 12-month sum when undated casual records match. The array form keeps ordering explicit; full UTC keys are retained without clipping to date-only filter strings.

**format():** a header naming `interval`, the upstream-window `total`, buckets shown, and `next_bucket_offset` (`null` when exhausted), then a two-column markdown table of `key` and `count`. When `annotation_series` is present, a `### Annotation series` block follows — rendering each series (`- {attribute} = {value} — total {total} · term_id {id} · term_value_id {id} · months: 1: …, …, 12: …`) or `No annotated observations were recorded for this cohort.` when empty. The applied-filter trailer includes the effective absolute `window_start` on the text surface as well as structured output.

**Errors:** `invalid_geography`, `inverted_date_range`, `unpaired_annotation_value`, `by_annotation_not_applicable` (`by_annotation: true` when `interval !== "month_of_year"` or `date_field !== "observed"`), `unknown_taxon_id`, `unknown_place_id`, `conflicting_observer`, `unknown_user`, `unknown_project_id`, `rate_budget_exhausted` — same strings; inverted-date validation also covers `created_d1` after `created_d2`.

**Enrichment:** `applied_filters` with optional absolute-only `window_start`, `truncated`/`shown`/`cap` (required on every path), and `notice`, which carries the captive cohort notice under `captive: true` without `"casual"` in `quality_grade`, annotation union/membership notices, taxon-status notices, slice continuation, and past-end `bucket_offset` guidance. Caller-supplied lower bounds remain intact. Generated bounds use UTC calendar subtraction, clamp leap days, and floor at `0000-01-01`; no upper bound is generated and the other date family remains independent.

**Bucket cap:** slice up to 25,000 buckets in upstream key order starting at `bucket_offset`, with `total` summing every upstream bucket in the window. This is a row cap with no byte guarantee; explicit wide ranges are still fully fetched once and cached for one hour before slicing. When buckets remain after the slice, `next_bucket_offset` is `bucket_offset + 25000` and `notice` names the first omitted bucket key alongside `bucket_offset: next_bucket_offset` (and explicit `d1` or `created_d1` matching `window_start` when generated, pinning the cached window across midnight UTC). When `bucket_offset` is at or past the returned bucket count on a non-empty window (`total > 0`), `buckets` is `[]`, `next_bucket_offset` is `null`, and `notice` reports `bucket_offset {offset} is past the end` with the valid offset range instead of filter-loosening guidance.

**Zero-hit guidance** uses the sum across all upstream buckets. If the total is zero and the server generated a start, the notice first suggests an earlier `d1` (observed) or `created_d1` (created), or a seasonal interval. At `0000-01-01` only a seasonal interval can remove the generated bound. Explicit starts, seasonal intervals and nonzero totals skip this remedy.

The notice distinguishes the generated start from supplied bounds. For example, an observed hourly curve with `d2=2020-01-31` and `created_d1=2024-02-02` has a generated `d1=2020-01-24`. Both date filters constrain the result. A zero total alone cannot identify which filter excluded records.

Other remedies cover supplied taxon, area, observer, project, annotation and iconic-taxon filters. Annotation guidance checks `term_id` (or `term_id`/`term_value_id` pairs when values were supplied) with `inaturalist_list_reference`, and is suppressed when `annotationMembershipNotice` already fired. For wild records the tool suggests adding `"needs_id"` to a research-only taxon query or relaxing `quality_grade` when no taxon was given. Captive records are graded `casual`, so the notice skips that remedy for `captive: true`.

### `inaturalist_get_taxon`

| Param | Type | Maps to | Notes |
|:--|:--|:--|:--|
| `taxon_id` | int ≥ 1, required | path `id` | `/taxa/abc` answers 422 with an empty message, so the integer is enforced in the schema. |
| `sections` | string array, optional | — | Omit for the default document, or an outline when it overflows. |
| `place_id` | positive int, optional | `preferred_place_id` | Exact establishment location. Fetch separately if the profile needs other naming preferences. |
| `locale`, `names_place_id` | language tag, place ID | `locale`, `preferred_place_id` | Names can follow local usage while the encyclopedia summary and URL depend on language. |
| `children_limit` | int ≥ 1, optional | — | Maximum immediate children to return (uncapped positive integer), sliced in-process in upstream descending `observations_count` order before overflow measurement. Valid when `sections` is omitted, empty, or includes `"children"`; otherwise fails as `children_paging_not_applicable` (checked after `unknown_section`). |
| `children_offset` | int ≥ 0, optional | — | Zero-based index into immediate children (defaulted to 0 in the handler). Pass `next_children_offset` to page from the six-hour cached profile (0 extra upstream requests). Valid when `sections` is omitted, empty, or includes `"children"`; past the end returns `children: []` with `children_total`, `next_children_offset: null`, and a past-end notice. |

**Output:** a flat object with `kind: 'full' | 'outline'`.

Full arm: `id`, `name`, `rank`, `rank_level`, `common_name`, `iconic_taxon_name`, `is_active`, `current_synonymous_taxon_ids` (the successor taxon ids after a taxonomic change: null on an active taxon, `[]` on an inactive taxon with no recorded successor, several after a split, where the caller chooses), `extinct`, `observations_count`, `listed_taxa_count`, `vision` (boolean — whether the taxon is covered by the upstream image classifier), plus `children_total` (number) and `next_children_offset` (`number | null`) whenever `children` is returned (tool-only; `TaxonDocumentSchema` and `inaturalist://taxa/{taxon_id}` stay unchanged), plus the sections:

| Section | Content | Source |
|:--|:--|:--|
| `summary` | The scalars above, flat at the document root — not a nested `summary` key. | top-level keys |
| `taxonomy` | `ancestors[]` as `{ id, name, rank, common_name }`. | `ancestors` (13,251 B raw) |
| `children` | `{ id, name, rank, common_name, observations_count }`. | `children` (6,827 B raw) |
| `conservation` | `{ status, authority, iucn, iucn_code, place, place_id, url }` per entry, plus `global_status` from the singular `conservation_status`, upstream's headline global status — often null for a Least Concern taxon, whose global listings still appear in `statuses` with no place. `iucn` is the level upstream assigns the listing whatever its authority; `iucn_code` is the code that level maps to, null when `iucn` is null or off the published scale. Read nullable `place_id` from `place.id`, independently of the display name. Reuse it with `csi` on observation search and species counts. | `conservation_statuses`, `conservation_status` (18,611 + 542 B raw) |
| `photos` | `{ square_url, medium_url, large_url, attribution, license_code, open }` — this endpoint returns every size variant upstream, so nothing is derived here. | `taxon_photos[].photo` (27,377 B raw) |
| `encyclopedia` | `wikipedia_summary` verbatim (contains inline HTML) and `wikipedia_url` with underscores for spaces in article titles and URL encoding for unsafe characters. | (555 + 46 B raw) |
| `names` | Opt-in list of `name`, `locale`, `lexicon`, `is_valid` in source order. Group rendered rows by lexicon with original positions and scientific names first. False indicates an unaccepted name, including possible misspellings. | `names` with `all_names=true` |

Outline arm: `sections[]` (`{ name, bytes }`, largest first, measured from the full cached document) and `notice` (prepending the retired-taxon successor disclosure when `is_active` is `false`, and appending the child count plus `children_limit`/`children_offset` guidance whenever the taxon publishes children). A `sections` selection on an inactive taxon that omits `summary` likewise populates `output.notice` with `inactiveTaxonNotice(doc.id, doc.current_synonymous_taxon_ids)`, and a past-end `children_offset` populates `output.notice` with past-end guidance.

`listed_taxa` (26,462 B) is dropped; `listed_taxa_count` is kept. The taxon record publishes no canonical web URL for itself — `wikipedia_url` is the only link it carries, and no other link is constructed. Observations supply their page URL on `uri`. Project links use the slug. With `place_id`, the taxon tool adds `establishment` for the requested ID. Leave the place name or means null if the corresponding exact-place information is unavailable. Neither this addition nor `names` changes the taxon resource.

**format():** the two arms render on field presence, independently — never by branching on `kind`, which would fail parity against the linter's all-fields sample. The full arm renders `## {common_name} ({name})` then the scalars as a pipe-separated line, where `current_synonymous_taxon_ids` reads `current_synonymous_taxon_ids 134693, 326296 (pass one as taxon_id for the current taxon)`, `current_synonymous_taxon_ids none recorded` for an empty list, or `current_synonymous_taxon_ids not published` for null — each heading value and scalar only when the response carries its key, so a selection without `summary` (`sections: ["children"]`) reads `## Plantae` over `id 47126 · name Plantae · rank kingdom`, never `## no common name (Plantae)` over a row of `not published` — then a `### ` block per section: taxonomy as a `Kingdom › Phylum › … › Species` rank path, children as a list preceded by `children_total {n} · shown {n} · next_children_offset {n | null}` (and an explicit past-end italic line when `children` is empty past `children_total > 0`), conservation as a `**Global status:**` line (`none published` when absent) followed by one `- status … · authority … · iucn 30 (VU) · place … (place_id …) · url …` line per listing (`iucn 35 (off the published scale)` for a level off the scale, `iucn not published` when null, `place global` when the listing has none), photos as the standard short-label photo block plus `[large](<...>)` (or `large_url not published`), and `encyclopedia` as a blockquote followed by `wikipedia_url`. When `!result.sections && result.notice`, `format()` renders `> {result.notice}` so an inactive `sections` slice without `summary` or a past-end children slice carries its notice on both surfaces without duplicating `formatOutline()`'s notice on the outline arm. The outline arm renders through `formatOutline()` from `@cyanheads/mcp-ts-core/utils`.

**Errors:**

| reason | code | when | recovery |
|:--|:--|:--|:--|
| `not_found` | `NotFound` | Upstream answered 200 with an empty `results` array. | `Resolve the organism name with inaturalist_resolve_name and retry with the taxon id it returns.` |
| `unknown_section` | `ValidationError` | `sections` named a key the projected document does not carry. | Choose a listed section, including the opt-in `names` section. |
| `children_paging_not_applicable` | `ValidationError` | `children_limit` or `children_offset` was supplied with a `sections` selection that omits `"children"` (checked after `unknown_section`). | `Include "children" in sections, omit sections to fetch the whole profile, or drop children_limit and children_offset.` |
| `rate_budget_exhausted` | `RateLimited` | The daily request budget for the current UTC day is spent. | Same string as `inaturalist_search_observations`. (`thrownBy: 'service'`, not retryable) |

**Enrichment:** `sections_applied` — the sections this response carries, empty when the whole profile came back rather than a named slice — plus optional `truncated` (`boolean`, set whenever `children` is returned and `true` when `next_children_offset !== null`; omitted when `children` is not returned). `output.notice` is a plain output field (from `outlineOnOverflow()`, or populated with `inactiveTaxonNotice` / `pastEndChildrenNotice`), not routed through enrichment.

### `inaturalist_get_similar_species`

| Param | Type | Maps to | Notes |
|:--|:--|:--|:--|
| `taxon_id` | int ≥ 1, required | `taxon_id` | Genus or finer. Verified 2026-09-23 across the full lineage kingdom → subtribe (`rank_level` 70 down to 24): every rank coarser than genus answers HTTP 422 `{"error":"Taxon 3 is not genus or finer","status":422}`; genus (20) and species (10) succeed. The tool description and the `.describe()` state the floor. |
| area params | as above | same | Verified to work: unscoped returned 24 look-alikes in 228,989 bytes; `place_id=46` returned 3 in 24,642 bytes. |
| `d1` / `d2`, `quality_grade`, `captive` | as above | same | These filters narrow the confusion set. Defaults to research-grade (`["research"]`), wild-only (`captive: false`) records — stated in the tool description and echoed in `applied_filters` on every response. `captive: true` pairs with `"casual"` in `quality_grade`, as on search. |
| `limit` | positive int, served max 24, default 20 | — | Applied in-process (after pre-I/O area and date validations). Strict mode retains the accepted maximum 50, then clamps to 24 just as default mode does. Upstream serves at most 24 and publishes no pagination; the list may omit further taxa. |

**Output:** `taxon_id`, `similar_species[]` — `{ taxon_id, name, common_name, rank, observations_count, misidentification_count, establishment_means?, photo }` from `results[].taxon` and `results[].count`. Each upstream result is a full 5.7–11.7 KB taxon record and is projected to roughly 250 bytes.

The `misidentification_count` field counts observations carrying current, non-hidden identifications of both taxa, including ancestor taxa. Shared identifications establish neither a correction nor its direction.

To inspect a pair, pass both IDs to `inaturalist_search_observations` with the same area, dates, grade and captive setting, then retrieve the threads with `inaturalist_get_observation`. For example, `{"place_id":46,"ident_taxon_id":[1579017,5097]}` searches Washington without restricting the assigned taxon. Adding `taxon_id` narrows the results to a particular assignment.

**format():** a header naming the queried `taxon_id` and returned related taxa, then a numbered list ranked by `misidentification_count` — `{n}. **{common_name}** (*{name}*) — {misidentification_count} observations identified as both · {rank} · {observations_count} observations · taxon_id {taxon_id}` — with each photo block underneath.

**Errors:** `unknown_taxon_id`, `unknown_place_id`, `invalid_geography`, `inverted_date_range`, `rate_budget_exhausted` — same strings — plus:

| reason | code | when | recovery |
|:--|:--|:--|:--|
| `taxon_rank_too_coarse` | `ValidationError` | iNaturalist answered 422 because the taxon is coarser than genus, such as a family, order, or class. | `Pass a genus or species id: resolve a specific organism by name with inaturalist_resolve_name, or walk children with inaturalist_get_taxon down to a genus, which takes several calls from a class (order, family, subfamily, tribe, subtribe, genus).` (`thrownBy: 'service'`, not retryable) |

**Enrichment:** `applied_filters` (`{ quality_grade, captive }`, rendered in the enrichment trailer on every response), `totalCount`, `notice`, truncation disclosure (`truncated`, `shown`, `cap`) on every response, plus `truncationCeiling` when `limit` cut the list. `notice` carries the captive cohort notice under `captive: true` without `"casual"` in `quality_grade`.

**Zero-hit notice:** names the searched `quality_grade` (`No related taxa were returned for quality_grade …`), which does not establish rarity of misidentification, and suggests only the applicable widening steps: dropping supplied area or `d1`/`d2` filters and adding `"needs_id"` to `quality_grade` (unless `captive: true` or `"needs_id"` is already included). A nonempty result may also be incomplete at upstream's 24-taxon ceiling; raising the requested limit cannot recover an exhaustive set.

### `inaturalist_find_places`

Supply a name, a bounding box or a list of place IDs.

| Param | Type | Maps to | Notes |
|:--|:--|:--|:--|
| `q` | string 1–100, optional | `q` | Routes to `/places/autocomplete`. Display-name prefix or analyzed-word matching, not a universal whole-name-prefix rule. A blank string reads as unset, so a form client submitting an untouched `q` alongside a box reaches the nearby arm; whitespace-only `q` fails pre-I/O as `blank_query` (after `invalid_geography` when combined with any bbox corner). |
| `place_id` | 1–100 positive integers ≤ 2,147,483,647 (`UPSTREAM_INT_MAX`, advertised in `items.maximum`), 50 maximum in strict mode | `/places/{id}` | Deduplicate in request order and fetch the first 50 distinct IDs together. The response includes boundary geometry even when it is discarded during projection. |
| `nelat` / `nelng` / `swlat` / `swlng` | number, optional | same | All four together. Routes to `/places/nearby`, where the spec marks all four required. `nelat` south of `swlat` answers HTTP 500 there, so it fails as `invalid_geography` first; `nelng` west of `swlng` (antimeridian) is accepted. |
| `per_page` | positive int, served max 20, default 10 | `per_page` | Forwarded for names and boxes; bounds `standard` and `community` independently on nearby. Strict mode accepts up to 30, then applies the same served ceiling 20. Autocomplete has no page or offset support. |

**Output:** `places[]` for autocomplete and ID lookup; `standard[]` and `community[]` for the nearby arm, which returns `results` as an object with those two keys. Each place: `id`, `name`, `display_name`, `place_type` (int \| null), `admin_level` (int \| null), `bbox` (`{ swlat, swlng, nelat, nelng }`), `ancestor_place_ids`, `location` (`{ lat, lng }`), `slug`. No `url` — the place record carries a `slug` but no URL of its own, and none is constructed.

Relay raw `place_type` and `admin_level` values, including nulls. The API documents `admin_level` values −10 (continent), 0 (country), 10 (state), 20 (county), 30 (town) and 100 (park).

**format():** one `## {display_name}` heading per place, then `name`, `id`, `slug`, `place_type`, and `admin_level` on a pipe-separated line, the `bbox` as `SW {swlat}, {swlng} → NE {nelat}, {nelng}`, the centre from `location`, and `ancestor_place_ids` as a trailing containment chain. The nearby arm renders `### Standard places` and `### Community places` as separate blocks so the two lists never merge.

**Errors:**

| reason | code | when | recovery |
|:--|:--|:--|:--|
| `invalid_geography` | `ValidationError` | Missing or mixed selectors, an incomplete box or `nelat` south of `swlat`. | Supply only `place_id`, only `q` or all four corners with `nelat` at or north of `swlat`. |
| `blank_query` | `ValidationError` | `q` contains only whitespace characters. | `Pass a place name in q containing non-whitespace characters, or omit q and pass all four of nelat, nelng, swlat and swlng to list places covering a map area.` |
| `rate_budget_exhausted` | `RateLimited` | The daily request budget for the current UTC day is spent. | Same string as `inaturalist_search_observations`. (`thrownBy: 'service'`, not retryable) |

**Enrichment:** `totalCount`, `notice`, and `truncated`/`shown`/`cap` on every response. `cap` is the applied `per_page` for names and twice that for nearby's two lists, including misses. Nearby truncation fires if either list reaches its applied size and names that list; at the served ceiling it suggests shrinking the box. Its `totalCount` counts returned places rather than the full population; autocomplete's count covers all name matches. For more name matches, raise the size up to 20 or narrow the text; a smaller map area explores a different set, not an exhaustive continuation.

For ID lookup, `totalCount` counts distinct requested IDs, `shown` counts resolved places and `cap` is 50. Return matches in request order, successful omissions in `unresolved` and unattempted IDs in `deferred`. Only deferred work sets `truncated`. Retry with those IDs. A successful response with no matches lists every attempted ID as unresolved.

**Name search zero-hit notice:** no place matched; try whole words or the beginning of the official display name, or pass a map bounding box — or, when `q` contains no letters or digits (`!/[\p{L}\p{N}]/u`), pass a place name containing letters or digits or a four-corner bounding box. It does not claim every match must start at the beginning of a name.

### `inaturalist_get_leaderboard`

| Param | Type | Maps to | Notes |
|:--|:--|:--|:--|
| `kind` | enum, required | — | `observers` → `/observations/observers`; `identifiers` → `/observations/identifiers`. |
| area params | as above | same | |
| `taxon_id` | int ≥ 1, optional | `taxon_id` | |
| `d1` / `d2` | `YYYY-MM-DD`, optional | same | |
| `quality_grade` | enum array, default `["research"]` | `quality_grade` | |
| `captive` | boolean or null, default false | `captive` | False selects wild records, true selects captive or cultivated records and null omits the filter for a combined ranking. |
| `month` | integer array, 1–12 | `month` | Observed months. |
| `term_id` / `term_value_id` | positive integer arrays | same | As for species counts. Values require attributes. |
| `per_page` | positive int, applied max 500, default 25 | `per_page` | Strict mode rejects values above 500. The applied size determines the page offset and absolute ranks. |
| `page` | int ≥ 1, default 1 | `page` | Refused in-process when `page × per_page > 500` — see below. |

The two endpoints return different shapes and are normalised: `observers` gives `{ user_id, observation_count, species_count, user }`, `identifiers` gives `{ user_id, count, user }`. Both kinds echo `quality_grade` and `captive` in `applied_filters`. Use `captive: null` to recover the combined ranking. Adding wild and captive counts can double-count contributors.

**Both endpoints rank only the top 500**, even when `total_results` reports millions of people. Both returned 100 rows at page 5 × 100 and zero at page 6 × 100. A page crossing the boundary can be partial. On 2026-12-14 both routes returned 200 rows at page 2 × 300 and zero rows at page 2 × 500. The tool requires the entire requested page to fit within the window.

**Output:** `kind`, `count_metric` (`"observations"` or `"identifications"` — names what `count` measures), `total_results`, `entries[]` — `{ rank, login, count, species_count? }`, where `species_count` is present on the observers arm only.

Top taxa for an area is not a `kind` here; `inaturalist_get_species_counts` already answers it and the tool description says so.

An exactly full final page reports `truncated: false`, including when exactly 500 people match. If a full page has more matches, the notice suggests the next page only when it fits. If the page ends below rank 500 but another page would cross it, request `page: 1, per_page: 500` to include the remaining addressable ranks. At rank 500 the notice recommends narrowing the filters.

**format():** a header line naming `kind`, `count_metric`, and `total_results`, then a numbered list — `{rank}. **{login}** — {count} {count_metric}{ · {species_count} species}` — where the species clause renders only on the observers arm.

**Errors:**

| reason | code | when | recovery |
|:--|:--|:--|:--|
| `invalid_geography` | `ValidationError` | An area was given partially, in two forms at once, with a radius of 0 or less, or with nelat south of swlat. | Same string as `inaturalist_search_observations`. |
| `inverted_date_range` | `ValidationError` | `d1` is after `d2`. | Same string as `inaturalist_search_observations`. |
| `unknown_taxon_id` | `ValidationError` | Upstream answered 422 `Unknown taxon_id`. | Same string as `inaturalist_search_observations`. (`thrownBy: 'service'`) |
| `unpaired_annotation_value` | `ValidationError` | Nonempty `term_value_id` without attributes. | Supply `term_id` or omit the values. |
| `leaderboard_window_exceeded` | `ValidationError` | `page × applied per_page` would exceed 500. | Request page 1 with `per_page` 500 or keep the product at or below 500. Narrow the area, dates or taxon to rank a smaller field. |
| `unknown_place_id` | `ValidationError` | Upstream answered 422 `Unknown place_id`, on either leaderboard kind. | Resolve the place with `inaturalist_find_places` and use a returned place ID. `thrownBy: 'service'`. |
| `rate_budget_exhausted` | `RateLimited` | The daily request budget for the current UTC day is spent. | Same string as `inaturalist_search_observations`. (`thrownBy: 'service'`, not retryable) |

**Enrichment:** `applied_filters`, `notice`, truncation disclosure (`truncated`, `shown`, `cap`) on every response. `total_results` is not duplicated into enrichment — it already rides `output`.

**Zero-hit notice:** `Nobody has recorded observations matching those filters.` (`Nobody has made identifications…` for `kind: "identifiers"`), followed by the remedies for the filters the call supplied, composed as on `inaturalist_get_species_counts` — `taxon_id`, dates, area, annotation, month and captive filters are named only when given. It applies only when `total_results` is 0; an empty page with people matching gets the past-the-end notice (see Pagination). Inside the 500-entry window a page is never past the end of a field of 500 or more, since `leaderboard_window_exceeded` refuses any page past it first.

Both leaderboard kinds also declare `conflicting_observer`, `unknown_user`, and `unknown_project_id`, using the observer/project validation and name-resolution recovery described for histogram. Observer/project selectors are named in zero-hit guidance only when supplied.

---

## Resources — detail

| Aspect | `inaturalist://taxa/{taxon_id}` | `inaturalist://observations/{observation_id}` |
|:--|:--|:--|
| `name` | `inaturalist-taxon` | `inaturalist-observation` |
| Params | `taxon_id` (positive integer) | `observation_id` (positive integer) |
| Output | The projected taxon document, always the full arm — a resource read has no way to ask for sections, so the handler returns the projected document whatever its size. | The projected observation with `comments_count` and `identifications` expanded — its first 40 by ascending `id` (each carrying `taxon_change` and `taxon.is_active`), with `identifications_total`, `identifications_shown`, and `identifications_hidden` as the cut's only disclosure, since a resource has no enrichment trailer — plus `quality_metrics`, `outlinks`, `description`, and `observation_fields`, likewise its first 40 by ascending `id` with `observation_fields_total` and `observation_fields_shown`; `inaturalist_get_observation` with `array_offset` pages the rest. |
| `mimeType` | `application/json` | `application/json` |
| Cache hint | `{ ttlMs: 21_600_000, cacheScope: 'public' }` — matches the service's 6 h taxon TTL. | `{ ttlMs: 900_000, cacheScope: 'public' }` — an observation's thread accrues identifications. |
| Miss | `ctx.fail('not_found')` against the declared `not_found` entry on an empty `results` array: code -32001, `data.reason`, and `data.recovery.hint`. | `ctx.fail('not_found')` against the declared `not_found` entry when upstream returns no observation for the id: code -32001, `data.reason` `not_found`, and `data.recovery.hint`. |
| Tool coverage | `inaturalist_get_taxon` | `inaturalist_get_observation` |
| Completion | None. Both params are opaque integers with no bounded vocabulary. | None. |

---

## Services

| Service | Wraps | Used By |
|:--|:--|:--|
| `INaturalistService` | `https://api.inaturalist.org/v1/` — taxa, observations, places, projects, controlled terms, identifications | Every tool and both resources |

One upstream, one base URL, one rate regime, one response envelope (`{ total_results, page, per_page, results }` on every endpoint probed). Splitting it would buy nothing.

### Responsibilities

| Concern | Decision |
|:--|:--|
| **Parameter allowlist** | The service sends only parameter names verified for each endpoint. An unknown parameter can return the entire global index with HTTP 200. |
| **Pacing, concurrency, and dispatch queue** | Primary requests share one abortable FIFO queue (`primaryQueue`). A pre-queue check rejects already-aborted or budget-exhausted calls immediately. At dispatch (`pumpPrimaryQueue`), the queue atomically claims an in-flight slot (default max 4), the shared start window (`nextStartAt`, default interval 1,100 ms ≈ 54 requests/minute, under the 60/min ask and 100/min ceiling), and one daily budget unit. Cancelling while queued removes the waiter immediately without inflating `nextStartAt` or spending budget. Start spacing bounds the sustained rate; the in-flight cap bounds the burst. |
| **Daily budget** | Count outbound requests per process per UTC day, with a default ceiling of 9,000 against the published target of under 10,000. Restarting resets the count. Checked pre-queue and spent atomically at dispatch; exhaustion fails a primary request with `rate_budget_exhausted`. If only a supplemental name, taxon, controlled-terms or category lookup is affected, a notice preserves the primary answer. |
| **Caching** | Tenant-scoped `ctx.state` works independently of session mode. A cache miss or read failure allows a live fetch. A write failure leaves the fetched response usable. |
| **Cache keys** | `ctx.state` keys must match `^[a-zA-Z0-9_.\-/]+$`, so a URL cannot be a key. Keys are `inat/<surface>/<base64url of the canonical query string>` — base64url's alphabet is legal in that charset. |
| **User-Agent** | Sent on every request. Default `inaturalist-mcp-server/<version> (+https://github.com/cyanheads/inaturalist-mcp-server)` — a descriptive client name with a contact URL, per the terms' ask for identifiable clients. |
| **Primary requests** | `withRetry` wraps fetch and parse with a 2,000 ms base delay. Each attempt uses `fetchWithTimeout` (15 s) with `ctx.signal`. All requests use the fixed base URL and endpoint allowlists. |
| **Supplemental lookups (`/taxa/{id}`, `/taxa?id=…&is_active=any`, `/controlled_terms`, `/identifications/categories`, optional place and taxon suggestions)** | Allow one attempt without retries. Allow four seconds beyond the estimated start, accounting for `nextStartAt` and one interval per queued primary (`primaryQueue.length`) and earlier supplemental check. The deadline stays within 55 seconds of the request timestamp. Skip dispatch when no waiter has at least 500 ms left at the earliest available start, preserving the window and daily budget. Supplemental checks wait in a FIFO queue, pump ready primaries ahead of themselves (`pumpPrimaryQueue`) without dropping while `active < maxConcurrentRequests`, wake when `primaryQueue` empties, re-read `ctx.state` for cacheable routes after waiting, and coalesce concurrent same-tenant misses behind an isolated upstream `AbortController` (evicting without caching when all waiters cancel or expire, and never failing sibling callers when one waiter aborts). |
| **Not-found mapping** | Upstream signals a missing by-id record as HTTP 200 with `results: []`, never 404. The service returns `null` for that case so each tool takes its own `not_found` path. |
| **422 mapping** | `mapUpstreamError()` matches the body. `{"error":"Unknown taxon_id N","status":422}` is mapped to `data: { reason: 'unknown_taxon_id' }`, `{"error":"Taxon N is not genus or finer","status":422}` from `/identifications/similar_species` to `data: { reason: 'taxon_rank_too_coarse' }`, `Unknown user_id X` (also upstream's wording for an unknown `user_login`) to `unknown_user`, `Unknown place_id X` to `unknown_place_id`, and `Unknown project_id: [X]` to `unknown_project_id`, all `ValidationError`, not retryable, with the recovery from the calling tool's contract and no upstream path in `data` — so the tool contract's reason reaches the wire. `/taxa/abc`'s bare `{"error":"Error","status":422}` never occurs, because the schema rejects the non-integer first. |
| **HTML guard** | A response body starting with `<!DOCTYPE html` or `<html` is thrown as a transient error rather than a serialization error — an edge or maintenance page is upstream degradation, not malformed data. |

### Cached surfaces

| Surface | TTL | Why |
|:--|--:|:--|
| `GET /controlled_terms` | 24 h | 7 rows, 6,613 bytes, and the annotation vocabulary is the surface every other tool routes recovery to. |
| `GET /taxa/{id}` | 6 h | Profiles change slowly. Only reuse a response for the same query parameters. Status checks use the default profile. |
| `GET /places/autocomplete`, `GET /places/nearby` | 6 h | Place boundaries are near-static. |
| `GET /observations/histogram` | 1 h | Aggregated across years; one more hour does not change a phenology curve. |
| `GET /observations/popular_field_values` | 1 h | Per-annotation usage and monthly phenology curves share the histogram cache horizon. |
| `GET /identifications/similar_species` | 6 h | The confusion graph moves slowly and the raw payload is the largest on the surface. |

Place lookups by ID, observation and identification searches, category counts, species counts, leaderboards, and observation detail are **never cached**. Freshness is what this server is for, and upstream already sets `cache-control: public, max-age=120` on its own responses.

No rate-limit headers are returned (no `X-RateLimit-*`, no `Retry-After` on the probed responses), so pacing is entirely self-imposed — there is no upstream signal to react to.

---

## Config

| Env Var | Required | Description |
|:--|:--|:--|
| `INATURALIST_USER_AGENT` | No | `User-Agent` sent on every request. Default: `inaturalist-mcp-server/<version> (+https://github.com/cyanheads/inaturalist-mcp-server)`. Keep a contact URL in any override. |
| `INATURALIST_MIN_REQUEST_INTERVAL_MS` | No | Minimum spacing between outbound request starts. Default `1100`. |
| `INATURALIST_MAX_CONCURRENT_REQUESTS` | No | Maximum requests in flight. Default `4`. |
| `INATURALIST_DAILY_REQUEST_BUDGET` | No | Outbound requests allowed per UTC day. Default `9000`. |
| `INATURALIST_CLAMP_LIMITS` | No | Strict boolean, default `true`. Clamp to the [route limits](#page-sizes-and-payload-measurements), 20 places per name or box list, 24 similar species, 1,500 by-ID array entries and a 20,040 km radius. Allow 100 submitted observation IDs and attempt the first ten distinct IDs. Each clamp contributes one notice, log and counter increment. `false` rejects requests above the applicable input maximum before I/O. Place ID batches accept up to 100 IDs and attempt the first 50 distinct IDs. Strict mode accepts 50 submitted place IDs and allows a 500 km radius, ten submitted IDs, 30 places and 50 similar species. Places and similar species still serve at most 20 and 24 respectively. |

No API key. All five server-specific environment variables are optional and declared on both `server.json` package entries. The clamping flag uses strict boolean parsing; invalid boolean text fails startup.

`createApp()` declares `sessionMode: 'stateless'` — no handler calls `ctx.requestInput`, so nothing needs a live session, and the posture belongs in source rather than being left to the `auto` default.

---

## Server Instructions

[`src/index.ts`](../src/index.ts) defines the `createApp()` instructions and sets both `name` and `title` to `inaturalist-mcp-server`.

---

## Implementation Order

1. `src/config/server-config.ts` — optional traffic settings and limit-clamping policy, lazy `parseEnvConfig`.
2. `INaturalistService` — allowlist, pacer, concurrency cap, daily budget, TTL cache, projection helpers (`projectObservation`, `projectTaxonRecord`, `projectPlace`, `projectPhoto`, `decodeAnnotations`, `parseLocation`, `bboxFromPolygon`).
3. `inaturalist_list_reference` — static tables, controlled terms and optional taxon-scoped usage. Other tools refer callers here to check vocabulary IDs.
4. `inaturalist_resolve_name` — the entry point for every other tool's identifiers.
5. `inaturalist_find_places` — the second identifier source; exercises the bbox projection.
6. `inaturalist_search_observations` — the spine; exercises the full validation and projection layer.
7. `inaturalist_get_observation` — batch fetch and the identification-thread projection.
8. `inaturalist_get_species_counts`, `inaturalist_get_histogram`, `inaturalist_get_leaderboard` — the aggregate trio; they share the area-and-filter validator built in step 6.
9. `inaturalist_get_taxon` — projection plus `outlineOnOverflow` / `selectSections`.
10. `inaturalist_get_similar_species`.
11. Resources.

Each step is independently testable against recorded upstream payloads.

---

## API Reference

Base URL `https://api.inaturalist.org/v1/`. The published spec lists 86 paths, 41 of them GET with no declared security. Everything below was exercised live on 2026-09-19.

### Endpoints used

| Endpoint | Purpose | Auth in spec |
|:--|:--|:--|
| `GET /taxa/autocomplete` | Word-start name matching or exact numeric taxon ID, with relevance-ranked suggestions. | keyless |
| `GET /taxa` | Explicit taxon name browsing (`q`, `rank`, `page`, `per_page`, `order_by=id`, `order=asc`), plus supplemental `id` + `is_active=any` batch resolution for missing identification proposal taxon names. | keyless |
| `GET /search` | Name → Taxon / Place / Project / User, scored. `sources` filters by kind. | keyless |
| `GET /taxa/{id}` | Taxon profile. Accepts a comma-separated id list. | keyless |
| `GET /identifications/similar_species` | Confusion graph. Accepts the full observation filter set; no pagination parameters. | keyless |
| `GET /observations` | Observation search. 105 parameters. | optional api-token |
| `GET /observations/{id}` | Observation detail. Accepts a comma-separated id list; unresolvable ids are omitted. | optional api-token |
| `GET /observations/species_counts` | Leaf taxa ranked by observation count. `per_page` max 500. | keyless |
| `GET /observations/iconic_taxa_counts` and `GET /observations/iconic_taxa_species_counts` | Iconic group and leaf totals. | keyless, undocumented |
| `GET /observations/taxonomy` | Complete parent-linked tree for rank totals. | keyless, undocumented |
| `GET /observations/histogram` | Phenology. `interval` default `month_of_year`, `date_field` default `observed`. | keyless |
| `GET /observations/observers` · `/identifiers` | Leaderboards; different result shapes. | keyless |
| `GET /observations/popular_field_values` | Worldwide annotation usage counts for a taxon (`inaturalist_list_reference`) and cohort-filtered monthly annotation curves (`inaturalist_get_histogram` `by_annotation: true`). | keyless |
| `GET /controlled_terms` | Annotation vocabulary, 7 attributes. | keyless |
| `GET /identifications` · `/identifications/categories` | Proposal search and optional category totals. | keyless |
| `GET /places/{id}` | Comma-separated place IDs. | keyless |
| `GET /places/autocomplete` | Display-name prefix or analyzed-word matching. `per_page` is forwarded, default 10, served maximum 20; no offsets. | keyless |
| `GET /places/nearby` | Places covering a bbox. All four corners required; `results` is `{ standard, community }`. | keyless |

The optional api-token on the two observation paths only unlocks coordinates hidden from the public. Every probe succeeded without it and the server never sends one.

### Verified vocabularies

| Vocabulary | Values |
|:--|:--|
| `quality_grade` | `casual`, `needs_id`, `research` |
| `license` / `photo_license` | `cc-by`, `cc-by-nc`, `cc-by-nd`, `cc-by-sa`, `cc-by-nc-nd`, `cc-by-nc-sa`, `cc0` |
| `iconic_taxa` | `Actinopterygii`, `Amphibia`, `Animalia`, `Arachnida`, `Aves`, `Chromista`, `Fungi`, `Insecta`, `Mammalia`, `Mollusca`, `Plantae`, `Protozoa`, `Reptilia`, `unknown` |
| `rank` / `hrank` / `lrank` | `stateofmatter`, `kingdom`, `phylum`, `subphylum`, `superclass`, `class`, `subclass`, `infraclass`, `subterclass`, `superorder`, `order`, `suborder`, `infraorder`, `parvorder`, `zoosection`, `zoosubsection`, `superfamily`, `epifamily`, `family`, `subfamily`, `supertribe`, `tribe`, `subtribe`, `genus`, `genushybrid`, `subgenus`, `section`, `subsection`, `complex`, `species`, `hybrid`, `subspecies`, `variety`, `form`, `infrahybrid` |
| `rank_level` | 70 kingdom, 60 phylum, 50 class, 40 order, 30 family, 20 genus, 10 species, 5 subspecies. Supplemental source-table ranks: complex 11, subsection 12, section 13, subgenus 15, infrahybrid 5, zoosection 34, zoosubsection 33.5, parvorder 34.5, subterclass 44, infraclass 45. Fractional levels are compared without rounding. |
| `csi` | `LC`, `NT`, `VU`, `EN`, `CR`, `EW`, `EX` |
| `iucn` level (conservation listings) | 0 NE, 5 DD, 10 LC, 20 NT, 30 VU, 40 EN, 50 CR, 60 EW, 70 EX, from the API specification's `RawConservationStatus.iucn`. The level upstream assigns any authority's listing, and the level `csi` matches. |
| `geoprivacy` / `taxon_geoprivacy` | `obscured`, `obscured_private`, `open`, `private` |
| `interval` | `year`, `month`, `week`, `day`, `hour`, `month_of_year`, `week_of_year` |
| `order_by` (observations) | `created_at`, `geo_score`, `id`, `observed_on`, `random`, `species_guess`, `updated_at`, `votes` |
| identification `category` | `improving`, `supporting`, `leading`, `maverick` |
| `search_on` | `names`, `tags`, `description`, `place` |
| `sources` (`/search`) | `places`, `projects`, `taxa`, `users` |
| annotation attributes | Life Stage (1), Sex (9), Flowers and Fruits (12), Alive or Dead (17), Evidence of Presence (22), Established (33), Leaves (36) |

### Terms of use, as published in the spec

Maximum 100 requests per minute, with an ask to stay at or below 60 per minute and under 10,000 per day. The API is stated to be intended for application development, not data scraping, and blocks may be instituted without notification. Photos on `inaturalist-open-data.s3.amazonaws.com` are shared under open licences; photos on `static.inaturalist.org` are not, and a photo's domain can change when its licence changes.

---

## Known Limitations

- **No upstream field selection.** `fields=` is accepted and ignored, so every byte is fetched before being projected away. Projection saves the agent's context, not the network.
- **Counts drift under the query.** `total_results` moved by three between two calls seconds apart. It is an estimate of a live index.
- **Place codes can be absent.** Preserve nulls and use published administrative levels only where present.
- **`/controlled_terms/for_taxon` matches exactly, not by ancestry**, so it is empty for most taxa. Observed annotation usage is served from `popular_field_values` instead.
- **Bounding boxes can be degenerate upstream** for places crossing the antimeridian. Relayed as given, not repaired.
- **A photo's licence can change**, which moves it between hosting domains. The `open` flag reflects the domain at fetch time, not a permanent property.
- **Obscured coordinates cannot be resolved**, by design. A threatened-taxon record reports a locality with an accuracy radius in the tens of kilometres.
- **A single oversized section stays oversized.** `selectSections` returns what the agent named; a taxon whose `conservation` section alone exceeds the outline budget comes back whole, because truncating a section the agent asked for by name is the failure the outline exists to prevent.
- **The daily request counter is per process.** A restart resets it, and two processes behind one egress IP do not share it.
- **Search and detail replies have no universal byte ceiling.** Search returns every projected record. Detail limits the number of entries in thread and observation-field arrays. A single record can exceed 50,000 bytes.
- **Leaderboards expose only the first 500 ranks.** A fixed page size that does not divide 500 can leave ranks unreachable. Use page 1 with `per_page` 500 to cover the full window.
- **Geomodel coverage varies by observation.** A low score alone establishes neither rarity nor misidentification. A baseline without `expected_nearby` also includes observations with no indexed score.

---

## Out of Scope

- **Computer vision.** The v1 spec publishes 86 paths and none of them is a `/computervision/*` endpoint; image scoring is not part of this API surface. The keyless proxy for classifier coverage is the taxon record's `vision` boolean, which `inaturalist_get_taxon` surfaces.
- **Observation fields.** There is no `/observation_fields` path in v1. `/observation_field_values` exists but publishes only POST, PUT, and DELETE — writes. This covers the write path only: the filled values already embedded in a record (`ofvs[]`) are relayed on the by-id surfaces as `observation_fields`.
- **All writes.** No POST, PUT, or DELETE, on any path, under any configuration. Every registered tool and resource is `readOnlyHint: true`.
- **Authenticated surfaces.** `/users/me`, messages, updates, and vote endpoints need a 24-hour token this server never obtains. It also never sends an `Authorization` header on the two observation paths where the spec marks one optional, so hidden coordinates stay hidden.

---

## Decisions Log

| Decision | Rationale |
|:--|:--|
| **Projection happens in-process, unconditionally, on every response.** | `fields=` is accepted and ignored upstream, and `only_id=true` is the sole trim. Two observations measured 94,872 bytes; 200 measured 4.3 MB. There is no configuration in which relaying raw payloads is viable. |
| **Project first, then `outlineOnOverflow`.** | Running the outline over the raw 95 KB taxon record would outline `listed_taxa` — 26 KB of per-country checklist membership nobody asked for. Dropping known-noise fields before measuring means the overflow path fires on genuinely large taxa instead of on every taxon. |
| **`inaturalist_search_observations` excludes `identifications` and `comments` from `include`.** | One observation's `identifications` array measured 28,497 bytes. A 20-record page would reintroduce exactly the problem the projection exists to solve. The thread lives on `inaturalist_get_observation`, which resolves up to 10 ids in one upstream request. |
| **`inaturalist_get_observation` attempts up to ten distinct IDs per call.** | One comma-separated request resolves the batch, conserving the shared daily budget. The default policy accepts up to 100 submitted IDs and returns unattempted IDs in `deferred`. Strict mode accepts ten submitted IDs. |
| **Report attempted misses separately from unattempted IDs.** | `/observations/401617560,401644181,999999999999` silently omitted the unknown ID. Resolved records belong in `observations` and attempted misses in `unresolved`. Fail as `not_found` only when nothing resolved and no deferred IDs remain. |
| **`inaturalist_get_taxon` takes one id, though the path accepts a list.** | The outline-and-`sections` contract is per-document: `outlineOnOverflow` measures one payload and `selectSections` projects one document. A batch arm would need a per-document outline, which the technique does not define. |
| **`inaturalist_resolve_name` returns `{ found: false, guidance }` for true misses rather than throwing.** | A miss is an expected outcome with spelling, word-start, or rank recovery. An empty explicit page with matches retains `found: true` and pagination guidance so it cannot be mistaken for absence. |
| **Route name limits by lookup type.** | Autocomplete lacks reliable offsets and can return extra suggestions, so relevance results are sliced at the applied limit (up to 30). Numeric IDs stay singletons. Explicit taxon name pages browse `/taxa` in ascending ID order from page 1, up to 500 per page, with potentially different multilingual matches. Scored `/search` pages serve up to 100. Explicit pages must fit within 10,000 at the applied size. |
| **Place and similar-species input maxima stay 30/50 while served sizes are 20/24.** | Accepted calls remain valid in strict mode, while every route reports the size upstream actually serves. Place names forward `per_page` but have no offsets; related taxa have no paging, so neither ceiling promises exhaustiveness. |
| **`misidentification_count` keeps its public name and type but describes symmetric co-identification.** | Upstream counts observations with current, non-hidden identifications of both taxa, including ancestors. Calling these directional corrections would infer an identification history the count does not encode. |
| **Require every `ident_taxon_id` through `ident_taxon_id_exclusive`.** | Upstream’s plain `ident_taxon_id` accepts either member of a pair. On 2026-12-14 the pair 1579017 and 5097 in place 46 matched 125 wild research-grade observations with the exclusive parameter and 4,514 with the plain parameter. Independent indexing means that `ident_user_id` can match a different identification on the same observation. |
| **Apply `expected_nearby` before aggregating.** | The score belongs to an observation at its location. For taxon 3 in place 1282 from 2026-01-01, wild research-grade observations numbered 30,243 without the filter, 28,447 with `true` and 28 with `false` on 2026-12-14. Neither boolean includes unscored records. Filtering a finished taxon ranking cannot recover those subsets. |
| **Check the requested taxon after the primary query and preserve its results.** | Inactive taxon 5112 yielded zero taxa in place 46, yet had recorded annotation usage and ranked its successor 1579017 first among related taxa. Empty results alone cannot detect retirement. Checking after success reserves the available request budget for the main answer and leaves any choice after a split to the caller. |
| **`inaturalist_get_leaderboard` has no `species` arm.** | It would return exactly what `inaturalist_get_species_counts` already returns. A duplicate arm is cognitive load at tool-selection time; a cross-reference in the description costs nothing. |
| **`inaturalist_find_places` and `inaturalist_resolve_name` both reach places, and both stay.** | They answer different questions: `resolve_name` scores a name across every record kind and returns an id; `find_places` returns the bounding box, place type, and ancestry an area search needs, and carries the bbox arm that answers "what places cover this map view." |
| **Both `page` and `cursor` are exposed, and supplying both is an error.** | `page` is what an agent reaches for and walks cleanly inside the 10,000-record window under `observed_on`, `created_at`, `updated_at`, and `id`; `votes`, `species_guess`, `geo_score`, and `random` can repeat and skip records across pages and disclose that instability on every non-empty multi-page response. `cursor` is the only thing that works past 10,000 (or for a complete walk), and only on an id-descending walk. A silent precedence rule between them would make a deep page quietly return the wrong records. |
| **A cursor forces `order_by=id&order=desc`, and the forced ordering is echoed.** | `id_below` is only a correct continuation under id ordering; under any other sort it filters by id while ordering by something else, silently skipping records. Forcing it is right, and echoing it is required because it changes what the result means. |
| **Only `id desc` can issue `next_cursor`.** | A cursor under the default ordering repeated a record, while `id asc` returned the first page reversed. Even though `created_at desc` tracked `id desc` in samples, upstream documents no equivalence. Other orderings use the next page while it fits and recommend a new descending-ID walk or narrower filters at the window boundary. |
| **An empty page with `total_results > 0` gets a past-the-end notice naming the last page, not the zero-match guidance.** | `species_counts?place_id=1&per_page=50&page=2000` answered 200 with no rows beside `total_results: 99,891`, and the old notice told the agent to widen filters that were not the cause. The last page is `ceil(total_results / per_page)`. A page at or before it that still came back empty is told apart rather than called "past the end", since naming a last page it has not passed would contradict itself. The leaderboard's 500-entry window needs no term in the formula: `leaderboard_window_exceeded` refuses any page past 500 before it is sent, so a field of 500 or more never produces a past-the-end page. |
| **Species-count rows carry an absolute `position`, not a second `rank`.** | `rank` already holds the taxonomic rank on these rows, so reusing the leaderboard's field name would break the output contract, and renaming `rank` would break it the other way. The service computes the position from the page offset and the raw row index, as the leaderboard does, so a dropped taxonless row leaves a gap instead of renumbering every row after it. |
| **`user_id` and `user_login` together are refused as `conflicting_observer`.** | A matching pair is redundant, and a mismatched pair answers zero with HTTP 200 — the silent-narrowing shape this server rejects everywhere else. Either field alone covers every use. `project_id` stays an integer: upstream also takes a slug, but `inaturalist_resolve_name` returns the id and accepting slugs later is additive. |
| **Licence-code filters take the seven `LICENSE_CODES`, lowercased before the enum.** | Upstream answers `bogus`, `null`, and `cc_by` with zero and no error, so the enum is strict; it reads `CC0` and `CC-BY` exactly as `cc0` and `cc-by`, so a case variant is a certain one-to-one mapping and is normalised rather than rejected. The `licenses` topic's `null` entry is not a filter value, and a test pins `LICENSE_CODES` to that topic minus it. |
| **The histogram takes the annotation pair and `iconic_taxa`, `observed_usage` rows carry `term_id` / `term_value_id`, and annotation tools check `/controlled_terms` post-query.** | Phenology is usually asked per life stage or flowering state, and the allowlist already carried the three filters. Labels alone could not feed them back: "Egg" and "Cannot Be Determined" each name values under two attributes. Checking `term_id` / `term_value_id` post-query against the 24-hour cached `/controlled_terms` vocabulary (via the supplemental queue, or reusing the in-memory decode fetch on `include: ["annotations"]`) diagnoses unowned cross-attribute values (`term_id: [1], term_value_id: [18]`) on non-empty union calls as well as zero-hit ones, while disclosing unlisted IDs (`22\|62` matches real records despite omission from `/controlled_terms`) instead of rejecting them pre-I/O. |
| **Defaults that change result meaning are echoed in every response.** | `quality_grade: ["research"]` and `captive: false` are safe defaults on the two parameters that most determine what an answer means. An agent cannot reason about a filter it cannot see, so both ride the enrichment block on every call, not just empty ones. |
| **`license_code` is relayed as a nullable string, never coerced.** | Null means all rights reserved, which is a fact about the record. Substituting `"unknown"` or `""` would turn a legal constraint into a formatting artefact. `format()` renders the null case in words; `structuredContent` keeps the null. |
| **Photo `medium_url` is derived; nothing else about a photo is.** | The spec documents the size-qualifier substitution and the shared extension, so the derivation is upstream-sanctioned rather than guessed — and the endpoint that already returns every variant (`/taxa/{id}`) is relayed as-is instead. A path segment that does not match the expected shape yields no `medium_url` at all. |
| **The photo `open` flag is derived from the hosting domain.** | The spec states the domain reflects the licence. An unrecognised host resolves to `false`, because not recognising a host is not evidence that a photo is openly licensed. |
| **Photos are linked, never proxied.** | Re-serving images would put this server in the redistribution path for content whose licences it does not control, and would blow any sane context budget. A URL with its verbatim attribution and licence is the whole contract. |
| **Observer identity collapses to `login`.** | The upstream `user` object carries 22 keys including a real name and an ORCID. None of it is needed to credit an observation, and a hosted relay should not ship 20 profiles per page nobody asked for. |
| **The server never sends an `Authorization` header.** | The spec marks an optional api-token on the two observation paths whose only effect is unlocking coordinates hidden from the public. Obscured localities are a protection for threatened taxa, and a read-only public relay has no business seeking around it. |
| **Every parameter is sent from a per-endpoint allowlist.** | An unknown parameter name returns HTTP 200 and the entire 387M-record index. Without an allowlist, one typo anywhere in the service turns a scoped query into a global one with no signal at any layer. |
| **A malformed date is rejected rather than sent.** | `d1=notadate` returned the unfiltered place total — upstream drops the filter entirely. A result set that looks fine and silently ignores the date range is worse than a rejection the agent can fix. |
| **A calendar-invalid date is rejected at the schema, beside the pattern.** | `2026-02-30` drops the bound upstream exactly as `notadate` does, so it fails at the same layer with the same `invalid_arguments` envelope. A refinement rather than `z.iso.date()` keeps the advertised JSON Schema pattern unchanged. |
| **Inverted ordered pairs and 500-answering areas are rejected in the handler, with typed reasons.** | `d1` after `d2` and an inverted `hrank`/`lrank` answer 200 with zero results; `radius=0` and `nelat` south of `swlat` answer 500 and burn four retries. Cross-field or recoverable, they fail as `inverted_date_range`, `inverted_rank_range`, and `invalid_geography` so the caller gets a recovery hint a schema rejection cannot carry. |
| **`hrank`/`lrank` compare rank levels, not enum position.** | Upstream serves `hrank=hybrid&lrank=species` and `hrank=variety&lrank=subspecies` in full, because those ranks share a level; an index comparison would reject valid bands. |
| **`term_value_id` requires `term_id`, enforced in-process.** | Sent alone it is silently ignored and the caller gets the unfiltered corpus back believing it was annotation-filtered. |
| **Pacing and the concurrency cap are two knobs, not one.** | Probed call durations ranged from 9 ms to 3.2 s. A single serial lane would fall far below the target rate whenever a slow call landed; start spacing bounds the sustained rate, the in-flight cap bounds the burst. |
| **A per-UTC-day request budget, failing loudly at exhaustion.** | The published ask is under 10,000 requests a day per IP, and a hosted deployment shares one egress IP across every tenant. Degrading silently at the ceiling would look like an upstream outage; a typed failure names the actual constraint. |
| **Require the entire leaderboard page to fit within 500 ranks.** | Both routes can silently return a partial page crossing rank 500 or an empty page starting beyond it. Rejecting both cases avoids treating a ranking limit as exhaustion. Page 1 at size 500 includes every addressable rank. |
| **Only the static-ish surfaces are cached.** | Controlled terms, taxa, places, histograms, and the similar-species graph change on the order of hours to months and account for the largest raw payloads. Observation search is never cached — freshness is the product. |
| **The cache rides `ctx.state`, best-effort, with base64url keys.** | `ctx.state` is independent of session mode and needs no stateful sessions. Its key charset excludes `?`, `&`, and `=`, so a URL cannot be a key; base64url's alphabet is legal as-is. Every read and write is wrapped so a storage failure falls through to a live fetch. |
| **No DataCanvas, and no dataframe tools.** | `species_counts`, `histogram`, and `popular_field_values` arrive pre-aggregated for direct domain workflows. Absolute histograms can still be large and use disclosed windows and bucket continuation. Observation search is discovery over categorical metadata. Nothing on this surface emits a `canvas_id` or registers a `dataframe_query` / `dataframe_describe` pair. |
| **No prompts.** | The server is lookup- and discovery-oriented. The workflow chain belongs in the `instructions` string and the tool descriptions, where every client sees it, rather than in a template most clients never surface. |
| **Two domain resources, mirroring two tools, plus one published caller skill.** | Stable taxon and observation URIs supply source context. `skills/inaturalist-guide/SKILL.md`, registered through `createApp({ skills: 'skills' })`, supplies cross-tool evidence gates; the SDK adds skill discovery and skill resource surfaces. |
| **`sessionMode: 'stateless'`.** | No handler calls `ctx.requestInput`, so nothing needs a live session. Declaring it in source beats leaving it to the `auto` default, which resolves to stateful. |
| **No `title` on any tool or resource; `name` is the identity.** | The server's own identity is the bare hyphenated repo name on every surface. No definition sets a display title, so `tools/list` carries the framework's Title Case derivation of each name (`Inaturalist Get Observation`) and resources advertise their `name` as the title. |
| **Upstream free text renders inside a blockquote with literal syntax escaping.** | Quoting marks third-party provenance without interpreting HTML or Markdown. Parsed text retains the original value, including line separators and entity strings; NUL-containing values use the labeled JSON representation. |
| **`/controlled_terms/for_taxon` is not used.** | It matched zero terms for a butterfly, a fern, and Insecta, and one term for Plantae — it tests exact `taxon_ids` membership rather than ancestry. `popular_field_values` answers the real question with real counts. |
| **Truncation disclosure is required enrichment and is written on every path, not only where the cap bit.** | The framework validates merged enrichment against `output.extend(enrichment)`, so a required field written on one branch only does not degrade to a missing field on the others — every other path fails the call outright, and a zero-hit page returns a validation error in place of its own zero-hit notice. Writing `truncated: false` with `shown` and `cap` unconditionally also earns its keep on its own terms: a page states what it returned against what was asked for whether or not anything was cut. |
| **Use route ceilings and small defaults. Return the entire projected search page.** | The former 50,000-byte budget split a 25-record search with photos, annotations and sounds into 15 records and ten IDs requiring a separate detail lookup. Choosing the page size up front keeps each search self-contained and gives callers control over the cost of expansions. |
| **A caller-facing error carries no upstream path or body.** | `unknown_taxon_id` reaches the agent on `structuredContent.error.data`, and the REST path it came from names nothing the caller can act on that the declared recovery does not already say. The endpoint stays on the request's own log line, which is where triage wants it. The captured upstream error body stays server-side too: the framework keeps `data.body` off client envelopes unless a call sets `exposeBody`, and no call here does, so an unmapped upstream failure reaches the agent without upstream's text. The server- and upstream-fault errors keep theirs — an allowlist violation, an HTML error page, an unparseable body — because there the path *is* the diagnostic and the caller is not its audience. |
| **Rendered upstream strings preserve literal text after CommonMark parsing.** | Inline encoders preserve CR/LF with character references instead of creating physical heading breaks; quoted text preserves its separators, HTML, entities, and whitespace. NUL-containing values use a labeled JSON string literal for lossless recovery. URLs use a separate link encoder; vocabulary codes render as prose rather than escaped text inside code spans. |
| **The unknown-section rejection names a bounded sample of what it rejected.** | `sections` is an unbounded array of unbounded strings, and naming every unknown entry let one call inflate its own failure message to 106 KB — mirrored into `content[]` and `structuredContent.error` alike, straight into the agent's context. Three names, 40 characters each, plus a count of the rest is all a caller needs to find the typo, and the valid section list follows it regardless. The bound sits in the handler rather than on the schema so the typed `unknown_section` contract and its recovery hint still fire; a `maxItems` on the input would pre-empt them with a framework `invalid_arguments` rejection instead. |
| **Absolute histograms disclose a selected-family lower bound and slice up to 25,000 buckets from `bucket_offset`.** | Explicit UTC starts prevent upstream's hidden defaults from changing historical cohorts. The 25,000-row cap retains long monthly curves as well as dense daily/hourly ranges, accepting higher caller cost without a byte guarantee. All buckets in the window are already fetched and cached for one hour; `total` retains their window sum, and `bucket_offset` / `next_bucket_offset` walk remaining slices in-process without gaps, overlap, or extra upstream requests once `d1` or `created_d1` pins a generated `window_start`. |
| **Lead empty absolute histograms with a remedy for a generated start.** | A short generated window can hide older records. An earlier explicit start or a seasonal view addresses that restriction. Changing resolution alone may leave the window unchanged because year and month both span 100 years by default. |
| **`cursor` validates positive decimal syntax and shares the 2147483647 ceiling with `project_id`.** | Malformed or overflowing `id_below` and overflowing `project_id` answer 500 and consume retries; schema validation prevents those requests. The cursor pattern remains advertised alongside its runtime ceiling refinement, and shared project inputs advertise `maximum`. `blankAsUnset` still runs first, so a blank cursor is unset. |
| **Share the by-ID array limit across resolved records.** | One heavily discussed ID measured 624,791 bytes uncapped. At the default limit of 40, the same record measured 28,050 bytes with identifications or 40,102 with comments too. Ten IDs measured 53,155 and 66,853 bytes respectively. Sharing bounds the growth of each array across the batch while per-record totals and shown counts disclose coverage. |
| **Sort by-ID arrays by ascending `id` and page with one `array_offset` and `array_limit` (default 40, ceiling 1,500).** | Identification and comment timestamps contradicted upstream order on 89 and 86 of the 100 most-voted records respectively, and ID order on none. New entries append, so one `next_array_offset` walks every array as threads grow. The ceiling exceeds the longest measured array (1,393 comments on 5890862 in November 2026). |
| **Include `outlinks` on search, by-ID detail and the observation resource whenever published.** | An external occurrence link can establish provenance directly from a search result. Including the same links on each surface keeps citations available without a separate lookup. |
| **`identifications_count` is described as upstream's agree-plus-disagree tally, and no thread-size field was added beside it.** | It equalled `agreements + disagreements` on all 270 sampled records: `agreements` omits the observer's matching identification while `disagreements` can include an observer's conflicting identification (136264660: `agreements: 2, disagreements: 1, identifications_count: 3`), and non-committal or withdrawn identifications are excluded, so describing it as the thread size misled by up to 8 of 14 entries. The thread size already rides `identifications_total` wherever the thread is included. |
| **The observer's `description` and non-blank `observation_fields` are relayed on the by-id detail arm only.** | The description is often the most useful field on a sighting (host plant, behaviour, habitat) and was being dropped. Search never carries them: a 25-record page would pay for 25 notes nobody asked for. Blank values are dropped because an empty project field tells a reader nothing; every other value is relayed verbatim, the string `"null"` included. The fields take the thread arrays' per-record share, counted after blanks are dropped, because the tail is long: 5890862 carried 906 on 2026-09-23, which relayed whole added 86–94 KB to every reply that included it. `description` is one string and stays whole. |
| **A batch comes back in the requested order.** | Upstream answers `/observations/{ids}` sorted by id as a string, so a caller pairing the reply with its own `observation_id` array matched the wrong records. The service reorders to the requested ids, leaving unresolved ids out in place and a repeated id once; the order is stated on `observations`. |
| **A rank coarser than genus fails as a typed `taxon_rank_too_coarse`, matched on the 422 body like `unknown_taxon_id`.** | Upstream refuses every rank above genus with the same 422, and surfaced untyped it read as a generic upstream fault with no recovery. The recovery names both routes to a genus — resolving a specific organism by name, or walking `children` down from the coarse taxon — and says the walk takes several calls, so the caller can pick the cheaper one. |
| **`inaturalist_get_taxon` renders a heading value or scalar only when the response carries its key.** | A `sections` selection without `summary` omits those keys from `structuredContent`, and rendering them with null-case text told a `content[]` reader that Plantae has no common name, no observations, and no vision coverage — all false. Null-case text stays for a value upstream genuinely left null. |
| **`captive: true` without `"casual"` in `quality_grade` is disclosed by a notice, not rejected, and `casual` is never added for the caller.** | Captive and cultivated records are graded casual, so that call matches only records whose grade disagrees with their captive flag: in November 2026 worldwide, 7 research-grade and 26 needs-ID captive records existed. Rejecting would refuse calls that return correct records, and auto-adding `casual` would swap community-confirmed records for casual ones; a defaulted and an explicit `["research"]` are also indistinguishable after parsing. |
| **`iucn_code` is decoded from the scale the API's own specification publishes.** | `RawConservationStatus.iucn` in `/v1/swagger.json` maps NOT_EVALUATED = 0 through EXTINCT = 70, and every listing sampled carried one of those nine values. The code is the equivalence upstream assigns, the same level `csi` matches, so it is labelled as such and the authority's own `status` stays beside it. One level table feeds the listing decode and the `conservation_status_codes` topic. |
| **`inaturalist_resolve_name` taxon candidates relay `is_active` and, when inactive, `current_synonymous_taxon_ids`.** | Upstream name matching returns active taxa only, so a numeric id is how an inactive taxon reaches a caller, and without the flag its candidate read as current. Relaying upstream's successor array, `[]` included, gives a caller holding an id from an older paper or dataset the route to the current taxon. |
| **Unpaged alphanumeric taxon misses fall back once to `/search?sources=taxa&per_page=100`.** | `/taxa/autocomplete` misses some common or slightly misspelled names that `/search?sources=taxa` resolves. Running the broader search once only on an unpaged, non-numeric, alphanumeric 0-hit autocomplete preserves autocomplete ranking for hits, applies `rank` filtering before slicing, discloses the top-100 ceiling when `total_results > 100`, and degrades operational/budget failures softly to `found: false` with a notice. |
| **Identification proposal taxon names resolve in two tiers without polluting `/taxa/{id}` cache keys.** | `/identifications` occasionally omits `taxon.name` on proposals. Tier 1 reuses named taxa already embedded in `observation.identifications` / `observation.taxon` at zero extra cost; Tier 2 checks `/taxa/{id}` cache entries then issues one supplemental `GET /taxa?id=...&is_active=any` batch without writing partial batch records under `/taxa/{id}` full-profile keys, failing soft to `name: null` + notice + `name unavailable`. |
| **`inaturalist_get_taxon` slices `children` pre-overflow via `children_limit` / `children_offset`.** | Large genera overflow the 24 KB outline budget solely because of `children`. Slicing in-process in upstream descending `observations_count` order before `outlineOnOverflow()` lets large genera return `kind: "full"` while keeping `TaxonDocumentSchema` and `inaturalist://taxa/{taxon_id}` unpaged and reusing the six-hour profile cache across pages. |
| **`inaturalist_get_histogram` `by_annotation: true` pairs `/observations/popular_field_values` with `/observations/histogram`.** | Callers charting phenology across life stages or flowering states previously needed one histogram call per annotation value. Widening `/observations/popular_field_values` to the histogram cohort filters (cached 1 h) returns every recorded annotation's 12-month curve in one call while gating on `interval: "month_of_year"` + `date_field: "observed"` (`by_annotation_not_applicable`). |
| **Single-value user filters reject whitespace-only strings, `"any"`, and comma lists pre-I/O.** | `user_login`, `ident_user_id`, and `unobserved_by_user_id` across search, species counts, histogram, and leaderboard trim surrounding whitespace, treat `""` as unset, and fail pre-I/O on invalid multi-value or placeholder strings without changing advertised JSON Schemas, preventing silent widening on `"any"` or comma lists. |
| **Primary requests claim slot, start window, and daily budget atomically from one FIFO queue.** | Pre-reserving `nextStartAt` or spending budget before acquiring a slot leaked pacing time and budget whenever a queued caller cancelled. Holding waiters in `primaryQueue` until dispatch ensures cancelled waiters spend nothing while supplemental lookups yield to ready primaries and wake when `primaryQueue` empties. |
| **Photo and audio links use short labels (`[medium]`, `[square]`, `[large]`, `[audio]`).** | Repeating long S3/CDN URLs as both link text and destination bloated Markdown context on media-heavy pages without adding information. Short labels keep every URL intact in the link destination with single-URL fallback, explicit `not published` markers, and literal fallback when CR/LF/NUL prevents a single-line link. |
