<div align="center">
  <h1>@cyanheads/inaturalist-mcp-server</h1>
  <p><b>Search wildlife sightings, read identification threads, rank taxa by area, chart phenology, and find look-alike taxa from iNaturalist via MCP. STDIO or Streamable HTTP.</b>
  <div>11 Tools • 2 Domain Resources • 1 Skill</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.6.0-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/inaturalist-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.6.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/inaturalist-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/inaturalist-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.5.0-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/inaturalist-mcp-server/releases/latest/download/inaturalist-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22inaturalist-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Finaturalist-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://inaturalist.caseyjhand.com/mcp](https://inaturalist.caseyjhand.com/mcp)

</div>

---

## Overview

Search iNaturalist’s 387M+ georeferenced observations of plants, animals, and fungi by area, date, taxon, and annotation. Check current and non-current identifications (withdrawals and taxon-change replacements) across sightings or read one record’s thread. Chart when a taxon appears, rank the taxa in an area, and explore related taxa through shared identification evidence. No API key required.

### Tools

| Tool | Description |
|:---|:---|
| `inaturalist_list_reference` | Decode the controlled vocabularies the other tools filter on: annotation attributes and values, quality grades, licences, ranks, iconic taxa, conservation-status codes |
| `inaturalist_resolve_name` | Resolve a common or scientific name to a taxon id, or a place, project, or observer name to its id, as ranked candidates |
| `inaturalist_find_places` | Resolve names or place IDs, or list places covering a map area |
| `inaturalist_search_observations` | Search georeferenced sightings by area, date, taxon, quality grade, annotation, conservation status, observer, project, and licence |
| `inaturalist_search_identifications` | Find current or non-current proposals (withdrawals and proposals replaced after a taxon change) by identifier, proposed taxon, observation taxon, taxon-change status, place, and date |
| `inaturalist_get_observation` | Fetch up to 10 observations by id with their community identification thread and consensus taxon |
| `inaturalist_get_species_counts` | Rank leaf taxa or compare iconic groups, orders, families or genera for the same area and period, optionally within a project or for one observer |
| `inaturalist_get_histogram` | Build a phenology histogram for a taxon in an area: which months, weeks, or years it is recorded in |
| `inaturalist_get_leaderboard` | Rank the most active observers or identifiers for an area, period, and taxon |
| `inaturalist_get_similar_species` | Rank related taxa by observations carrying identifications of both taxa, for a genus-or-finer taxon |
| `inaturalist_get_taxon` | Fetch a taxon profile: taxonomic path, conservation listings by authority, encyclopedia summary, photos, and children |

### Resources

| Resource | Description |
|:---|:---|
| `inaturalist://taxa/{taxon_id}` | Taxon profile by numeric taxon id, as injectable context |
| `inaturalist://observations/{observation_id}` | One observation with its identification thread expanded, as injectable context |

Both resources mirror data also reachable through `inaturalist_get_taxon` and `inaturalist_get_observation`, for clients that don't surface MCP resources.

The published [inaturalist-guide](./skills/inaturalist-guide/SKILL.md) covers identifier provenance, matched cohorts, annotations, and evidence coverage across calls. It ships with npm, plugin, MCPB, and Docker installs; clients supporting MCP skill discovery can retrieve it directly. The SDK also exposes skill resources alongside the two domain resources.

## Capability reference

Use `locale` for common names in a language such as `es`, or `names_place_id` for names used in a place. For example, taxon 4626 (*Gavia immer*) is Common Loon by default and Great Northern Diver with `names_place_id: 6857`. A place preference can override the language. Neither preference limits the search area. These options apply to taxon resolution, taxon profiles, observation search and detail, identification search, species counts and similar species.

Observation search, species counts, histograms and both leaderboards accept exclusions. For Ohio moths, use `{"place_id":31,"taxon_id":47157,"without_taxon_id":[47224]}` to exclude butterflies and their descendants. Add `"without_term_id": 1` to find records missing Life Stage. Use one attribute ID from `inaturalist_list_reference`. A voted-down annotation can prevent a record matching either the positive filter or the exclusion.

### `inaturalist_list_reference` <sub>tool</sub>

- `topic` picks one table: `controlled_terms` (fetched live), `quality_grades`, `licenses`, `ranks`, `iconic_taxa`, or `conservation_status_codes` (the `iucn` levels listings carry, all but `NE` and `DD` valid as `csi`); `taxon_id`, valid only with `controlled_terms`, adds `observed_usage`, the worldwide annotation pairs recorded for that taxon across every quality grade (wild and captive) with counts including voted-down annotations
- `source` is `upstream` or `static`; annotation attributes and their values carry numeric ids to pass as `term_id` and `term_value_id`, since labels repeat across attributes

---

### `inaturalist_resolve_name` <sub>tool</sub>

- `q` (leading and trailing whitespace trimmed) plus `type`: `taxon` (default; word-start name matching, falling back once to broader taxon search on unpaged non-numeric alphanumeric 0-hit autocomplete, or exact positive-integer numeric ID — padded numeric strings included — with optional `rank` checked on numeric lookups too) or `place` / `project` / `user` / `any` (scored cross-kind search with limited spelling tolerance). Whitespace-only `q` fails as `blank_query`. `limit` defaults to 10. Taxon suggestions and numeric lookups accept up to 30, explicit taxon name pages up to 500, and all other types up to 100
- Omit `page` for relevance-ranked suggestions. When an unpaged non-numeric alphanumeric `type: "taxon"` lookup still has no matches after any scientific-name retry, the tool retries once via `/v1/search?sources=taxa&per_page=100` (rank-filtered before slicing, disclosing the top-100 ceiling when `rank` is set and `total_results > 100`, guiding callers to narrow `q` without `page`, and degrading softly to `found: false` with an unavailable notice if broader search fails). Explicit taxon name pages browse ascending taxon IDs from page 1; their multilingual match population can differ from autocomplete. Keep the limit fixed; `page × applied limit` must stay within 10,000. Numeric taxon IDs have one page
- Each candidate carries `kind` and `id`, plus `login` on users, `score` on cross-kind search and broader taxon fallback, and `is_active` on taxa with `current_synonymous_taxon_ids` when the taxon is inactive. A true miss returns `found: false` with `guidance` (including explicit guidance when `q` contains no letters or digits); an empty page beyond matching records retains `found: true`. Every reply discloses `totalCount`, `truncated`, `shown`, and `cap`
- On unpaged taxon searches, try scientific citations such as `Quercus alba L.` or `Bombus sp.`. Read the notice before using a simplified match. `sp.` asks for the genus, and `aff.` or `nr.` describes a comparison with a related taxon
- Project candidates include the project type, link and published criteria. Umbrellas report a subproject count. Request `include: ["project_description"]` for the description with link targets. A collection or umbrella restricts which records your filters can match. Traditional projects use entry rules and can contain older records that fail them

---

### `inaturalist_find_places` <sub>tool</sub>

- Supply one of `place_id`, a place name in `q`, or all four corners (`nelat`, `nelng`, `swlat`, `swlng`). Mixed or incomplete inputs fail as `invalid_geography`. A whitespace-only name fails as `blank_query`
- Pass public `place_ids` from observation search or detail as `place_id`, e.g. `{"place_id":[31,1438]}`. Each element is capped at 2,147,483,647. Submit up to 100 IDs (50 in strict mode). The first 50 distinct IDs are attempted in order. `places[]` contains matches, `unresolved` lists misses and `deferred` lists IDs for the next call. Look for `admin_level: 20` when grouping by county
- A name returns `places[]` by display-name prefix or analyzed words. A box returns `standard[]` and `community[]`. Both accept `per_page` (default 10, served maximum 20 per list, strict maximum input 30). Each place carries `id`, `bbox`, `ancestor_place_ids`, `place_type`, `admin_level`, and `location`, with boundary polygons stripped
- Name autocomplete has no pagination; narrow the text or use a smaller map area to explore further matches. `cap` is the applied size for names and twice that size for a box's two lists, including empty replies
- For names such as `Franklin County, Ohio`, check the notice for alternate spellings or region codes. Confirm the place ID and ancestry, especially when a place spans states. The same lookup helps unpaged `inaturalist_resolve_name` calls with `type: "place"`

---

### `inaturalist_search_observations` <sub>tool</sub>

- One area form plus `taxon_id`, `d1`/`d2`, `quality_grade`, `captive`, `term_id`+`term_value_id`, `iconic_taxa`, `hrank`/`lrank`, `csi`, `threatened`/`native`/`introduced`/`endemic`, `user_id` or `user_login`, `ident_user_id`, `unobserved_by_user_id`, `project_id`, and `q`+`search_on`; applied `per_page` up to 200, default 10; optional `sounds` filters for audio-bearing records, while `include` expands `photos`, `annotations`, `sounds`, `place_ids` (identification threads live on `inaturalist_get_observation`)
- `page × applied per_page` must stay within 10,000. `page` walks the first 10,000 results cleanly under `observed_on`, `created_at`, `updated_at`, and `id`; paging under `votes`, `species_guess`, `geo_score`, or `random` can repeat and skip records (disclosed on every non-empty multi-page response). For a complete walk or past 10,000, start with `order_by: "id"` and `order: "desc"`, then pass `next_cursor` as `cursor` without `page`. Returns `total_results` (a live estimate), `has_more`, and `applied_filters`
- `license` / `photo_license` take the seven CC codes, OR-joined; `photo_license` matches any photo under the code, independent of the record's own `license_code`
- Search returns the entire page, including each record’s `outlinks` (such as a GBIF occurrence for citation). Reduce `per_page` for smaller replies, especially when expanding media
- Search, by-ID lookup and the observation resource include `faves_count` (the field behind `order_by: "votes"`), `tags` in their original order and the observer’s `species_guess`. The assigned taxon’s `native`, `introduced`, `endemic` and `threatened` flags refer to the observation location. False means the flag is unset. A missing value is unknown
- With `include: ["annotations"]`, read `vote_score` alongside each label. A negative score excludes the annotation from positive term filters. Zero still qualifies. A missing score is unknown
- `ident_taxon_id` matches **all** listed taxa across current, non-hidden identifications and their ancestors. One identification can match multiple IDs. `taxon_id` independently filters the assigned taxon
- `expected_nearby` selects observations with a geomodel score of at least 1 (`true`) or below 1 (`false`). Omit it to include unscored observations. A low score alone establishes neither rarity nor misidentification
- `acc_below` accepts positive fractional metres up to 2,147,483,647 and filters upstream measured accuracy strictly below the threshold, excluding missing accuracy; returned `coordinate.accuracy_m` reports public coordinate uncertainty (with a notice when any returned row is obscured, lacks public coordinates or accuracy, or has `coordinate.accuracy_m >= acc_below`). Even open records can exceed the threshold. For a strict public cutoff, request `obscuration: ["none"]` and retain only open rows with a known `coordinate.accuracy_m` below the threshold. `obscuration` accepts `obscured`, `private`, and `none`; it checks both observer and taxon geoprivacy, with `none` requiring both to be open/unset. `month` accepts observed calendar months 1–12
- `created_d1`/`created_d2` independently bound upload dates; `updated_since` accepts a calendar date or ISO datetime with timezone. `identifications` selects `most_agree`, `some_agree`, or `most_disagree`. `user_login`, `ident_user_id`, and `unobserved_by_user_id` (here and across species counts, histograms, and leaderboards) trim surrounding whitespace, treat `""` as unset, and reject whitespace-only strings, `"any"`, and comma-separated lists before I/O. Search, by-id records, and observation resources preserve nullable `created_at`, `updated_at`, and `comments_count` (keeping comment bodies opt-in)

---

### `inaturalist_search_identifications` <sub>tool</sub>

- Search proposals for an observation cohort. For example, `{"taxon_id":118970,"observation_taxon_id":121519,"quality_grade":"research","current":false,"taxon_active":true}` finds withdrawn common eastern bumble bee identifications on research-grade rusty-patched bumble bee records
- `current` defaults to `true`; `current: false` covers both withdrawals and proposals replaced after a taxon change. Use `taxon_active: true` for withdrawals on active taxa or `taxon_active: false` for proposals on retired taxa. `is_change: true` selects the new identifications a taxon change added. Check the thread to see which proposal was replaced. `user_id` or `user_login` selects the identifier. Filter by `category`, `own_observation`, `place_id` and `quality_grade`. `d1`/`d2` cover identification creation dates in UTC, while `observed_d1`/`observed_d2` cover the sighting dates
- Each row relays `taxon_change` (`{ id, type } | null`), `taxon.is_active` (`boolean | null`), and `own_observation`, plus `observation.{observed_on, observer, place_guess}` (0 extra requests). Missing proposal taxon names resolve from embedded observation data first, then cached `/v1/taxa/{id}` profiles and one supplemental `/v1/taxa?id=...&is_active=any` batch when needed, failing soft with a notice
- Results run in descending identification ID order. Use `page` within the first 10,000 results or follow `next_cursor` as `cursor`. `per_page` defaults to 10 and tops out at 200. Pass a returned `observation.id` to `inaturalist_get_observation` for the thread
- `include_category_counts: true` requests category totals across the same filters (including `is_change` and `taxon_active`), independent of the page and cursor. The sum can differ from `total_results`. An unavailable breakdown is reported as unknown

---

### `inaturalist_get_observation` <sub>tool</sub>

- Submit 1–100 `observation_id`s: duplicates are removed in first-seen order, the first ten distinct IDs are attempted in one upstream request, and the rest return in `deferred`; with limit clamping disabled, at most ten submitted IDs are accepted. `include` defaults to `["identifications"]`, with `comments`, `photos`, `annotations`, `sounds`, and `place_ids` available
- Resolved records come back in `observations` in request order, attempted misses in `unresolved`; fails as `not_found` only when none resolve and nothing is deferred. Adds `community_taxon`, `description`, and filled `observation_fields` (each with `datatype`, and the five-field `taxon` when upstream resolved a taxon-type value); records also carry `comments_count` while comment bodies stay opt-in, and each identification carries `taxon_change` (`{ id, type } | null`) and `taxon.is_active` (`boolean | null`). Strings remain complete, so detail replies have no universal byte ceiling
- `quality_metrics` groups agree and disagree votes by criterion. For a casual record, check for objections to its location, date or evidence before using it. `[]` means no votes and `null` means the data was unavailable
- Identifications, comments, and observation fields are sorted by ascending id and share the `array_limit` budget (default 40, ceiling 1,500): each record keeps `min(array_limit, max(4, floor(array_limit / records returned)))` entries per array from `array_offset` and reports `*_total` beside `*_shown`; `next_array_offset` continues every array with the same ids and `include`, and `max(0, <array>_total - array_limit)` (using the applied `array_limit`) fetches the newest entries of one array on a single-ID call; each identification and comment relays upstream's `hidden` flag, and `identifications_hidden` / `comments_hidden` count hidden entries over the whole array, the same on every page

---

### `inaturalist_get_species_counts` <sub>tool</sub>

- By default, counts leaf taxa, including hybrids and coarser identifications; subspecies roll up to their species. `total_results` counts taxa, and the `species` field retains its upstream name.
- Set `group_by` to `iconic_taxon`, `order`, `family` or `genus` for ranked `groups` with observation and leaf-taxon counts. `total_results` counts groups, `species` is empty, and `ungrouped_observation_count` estimates records outside all groups across every page. Independent totals can refresh at different times. Broad iconic groups can undercount leaf taxa. Narrow the cohort for named ranks above 60,000 leaf taxa. Grouping cannot be combined with `unobserved_by_user_id`
- With `place_id`, leaf and similar-species rows report `establishment_means`. Null means no value was returned for that exact place. The observation filters can still match a listing for a wider area
- `introduced`, `native`, `threatened`, `endemic`, `csi`, `hrank`/`lrank`, and observed `month` (integer array, 1–12) are shared with search. `rank` selects one exact rank; equal rank-band bounds select a level, including both species and hybrid at level 10. Conservation codes match global listings plus listings at exactly `place_id`, excluding ancestor-place listings. Status flags describe the observation's indexed taxon at its location.
- One area form plus the search filters for taxon, dates, quality grade, captive, annotations, iconic taxa, observer, `ident_user_id` (records a user identified, their own observations included), `unobserved_by_user_id` (taxa a user has never observed), and project; applied `per_page` up to 500, default 25. Pages can extend past 10,000 taxa
- `ident_taxon_id` and `expected_nearby` filter observations before counting, as in search. A taxon can appear in both geomodel rankings, and leaf counts need not sum to the observation total
- Rows carry `position` (absolute, counted from page 1), `taxon_id`, and `observation_count`; `truncationCeiling` is the last count shown, which nothing off the page exceeds

---

### `inaturalist_get_histogram` <sub>tool</sub>

- `interval`: `month_of_year` (default) or `week_of_year` for a seasonal curve, or `year` / `month` / `week` / `day` / `hour` for absolute dates; `date_field` `observed` (default) or `created`; `taxon_id` optional, and an annotation pair (Life Stage `1` = Larva `6`) or `iconic_taxa` narrows the curve
- Set `by_annotation: true` with `interval: "month_of_year"` and `date_field: "observed"` (other combinations fail as `by_annotation_not_applicable`) to also return `annotation_series`, monthly phenology curves for every annotation value recorded in the cohort sorted descending by `total` (`[]` on empty cohorts). `bucket_offset` stays scoped to `buckets`; series can include voted-down annotations excluded by term filters, and `total` can exceed the 12-month sum on undated casual records
- Returns up to 25,000 buckets per slice from `bucket_offset` (default 0) in order, zeros included, with `next_bucket_offset` and `truncated` / `shown` / `cap`. `total` sums every upstream bucket in the histogram window, including omitted rows; it is not an all-time taxon count. The row cap is no byte guarantee
- `d1`/`d2` bound observation dates; `created_d1`/`created_d2` separately bound upload dates. `date_field` selects which date is bucketed without changing either filter pair
- Absolute intervals supply only the selected family's missing lower bound, anchored to its upper bound or today UTC: year/month subtract 100 calendar years, week 10 years, day one year, hour seven days. `applied_filters.window_start` discloses that effective start; no upper bound is added. Seasonal intervals have no generated start
- For a zero total, check `window_start` first. To include older records, set an earlier `d1` for observation dates or `created_d1` for upload dates. The other date filter still applies
- On truncation, repeat the call with `bucket_offset` set to `next_bucket_offset`, retaining all other filters and upper bounds — and pass `window_start` explicitly as `d1` or `created_d1` when the start was generated, so the cached window continues cleanly without gaps or overlap
- `user_id` or `user_login` selects an observer's sightings; `project_id` selects a project. Resolve either with `inaturalist_resolve_name`; an observer ID and login are mutually exclusive

---

### `inaturalist_get_leaderboard` <sub>tool</sub>

- `kind`: `observers` or `identifiers`, with one area form, `taxon_id`, `d1`/`d2`, and `quality_grade`; applied `per_page` up to 500, default 25
- Match the cohort with `term_id`, `term_value_id`, `month` and `captive`. Rankings default to wild records, including for casual observations. Use `captive: true` for captive or cultivated records or `captive: null` for the combined ranking
- Only the top 500 are addressable, so `page × per_page` past 500 fails as `leaderboard_window_exceeded`; entries carry `rank`, `login`, and `count` (measured per `count_metric`), plus `species_count` for observers
- If the next page would cross rank 500, request `page: 1, per_page: 500` to include the remaining ranks
- A full final page reports `truncated: false` when the matching set is exhausted
- `user_id` or `user_login` and `project_id` scope the underlying observations. On observers, an observer selector returns that observer's own row; on identifiers, it returns people who identified that observer's sightings. It does not select identifications authored by the named observer

---

### `inaturalist_get_similar_species` <sub>tool</sub>

- `taxon_id` at genus or finer, otherwise `taxon_rank_too_coarse`; an optional area, `d1`/`d2`, `quality_grade`, and `captive` scope the evidence; defaults to research-grade, wild-only records and echoes `applied_filters: { quality_grade, captive }` on every response; default `limit` 20, served maximum 24. Strict mode accepts up to 50, then applies the same served ceiling
- On zero hits, the notice names the searched `quality_grade` and suggests adding `"needs_id"` (unless `captive: true` or already included) alongside dropping any area or date filters
- The retained `misidentification_count` counts observations carrying current, non-hidden identifications of both taxa, including ancestor taxa. This is symmetric co-identification evidence, not directional corrections or visual similarity. `truncationCeiling` describes a locally cut ranking; upstream may omit further taxa and offers no pagination
- To inspect the evidence, pass both taxon IDs as `ident_taxon_id` to `inaturalist_search_observations` with the same area, dates, grade and captive setting. Read the matching threads with `inaturalist_get_observation`

---

### `inaturalist_get_taxon` <sub>tool</sub>

- One `taxon_id`; an inactive taxon carries its successor ids in `current_synonymous_taxon_ids`, and each conservation listing carries `iucn`, `iucn_code` and a nullable `place_id` to reuse with `csi`; `sections` selects from `summary`, `taxonomy`, `children`, `conservation`, `photos`, `encyclopedia` and `names`, and an unknown name fails as `unknown_section`
- Request `sections: ["names"]` for names by lexicon, including scientific synonyms and misspellings. `is_valid: false` means iNaturalist does not accept that name. The default profile and taxon resource omit the list. `locale` can also change the encyclopedia summary and whether a Wikipedia URL is available
- Supply `place_id` to check `establishment` separately from naming preferences. A null `means` leaves status unknown for that exact place
- `children_limit` (positive integer) and `children_offset` (non-negative integer, default 0) slice immediate children in upstream descending `observations_count` order before overflow measurement so large genera can return `kind: "full"`, reusing the six-hour profile cache across pages (0 extra requests). Whenever `children` is returned, the response includes `children_total`, `next_children_offset`, and optional `truncated` enrichment; passing either option with `sections` omitting `"children"` fails as `children_paging_not_applicable`
- `kind: "full"` carries the profile; `kind: "outline"` lists each section with its byte size when the profile overflows (and includes the child count plus `children_limit`/`children_offset` guidance when children exist). When `summary` is omitted on an inactive taxon (either in `sections` or on an `outline`), `notice` discloses retirement and `current_synonymous_taxon_ids`. A named section always comes back whole, so sum the outline's sizes before asking for several

---

### `inaturalist://taxa/{taxon_id}` <sub>resource</sub>

- The whole projected taxon document as `application/json`; a resource read can't name sections, so use `inaturalist_get_taxon` for the outline path
- `taxon_id` comes from `inaturalist_resolve_name`; cached for six hours

---

### `inaturalist://observations/{observation_id}` <sub>resource</sub>

- One observation as `application/json` with `comments_count`, its first 40 identifications (each carrying `taxon_change` and `taxon.is_active`), and its first 40 filled observation fields by ascending id, each with its `_total` beside its `_shown`, plus `identifications_hidden`, `quality_metrics`, and the record's `outlinks`; page the rest with `inaturalist_get_observation` `array_offset`
- `observation_id` comes from `inaturalist_search_observations`; cached for fifteen minutes

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

iNaturalist-specific:

- Keyless, read-only coverage of the iNaturalist v1 API. Upstream ignores its own `fields=` parameter, so every response is projected in-process (a common taxon record arrives at 95 KB)
- Identification search accepts a `place_id` only for geography. Observation queries support one of `place_id`, `lat`+`lng`+`radius` in kilometres (clamped at 20,040 by default; 500 maximum in strict mode), or a four-corner box. The geographic filter is retained at the ceiling. Partial or mixed forms fail as `invalid_geography`, and `d1` after `d2` as `inverted_date_range`
- Per-endpoint parameter allowlist, plus in-process rejection of input upstream would silently widen or zero out: a lone `term_value_id`, an impossible date, an unknown licence code
- Self-paced traffic: primary requests share an abortable FIFO queue claiming concurrency slot, start spacing, and daily budget atomically at dispatch (cancelling while queued spends neither budget nor start window), failing as `rate_budget_exhausted` when the per-UTC-day budget is spent. The counter is per process, so every caller of the hosted instance shares it. Taxa, places, controlled terms, histograms, annotation series (`popular_field_values`), and look-alike sets are cached; observation queries are not
- Licences relayed verbatim: a null `license_code` means all rights reserved, photo `attribution` must travel with the image, and photos are linked, never proxied. An `obscured` coordinate is a locality, and observers are identified by `login` only

Agent-friendly output:

- Applied defaults echoed: observation search, species counts, histograms, leaderboards, and similar species return `applied_filters` (research-grade and wild-only by default, plus any ordering a cursor forced). `captive: true` selects captive or cultivated records only; `false` selects wild records only. Captive records are graded casual, so pair `true` with `"casual"` in `quality_grade`; without it a notice discloses the grade-inconsistent cohort
- Zero-hit notices suggest filters to revisit and point to `inaturalist_list_reference` for vocabularies. A page past the end names the last page with results
- Search, species counts, histograms, leaderboards, similar species and controlled-term usage retain the requested `taxon_id`, reporting inactive IDs and known successors via a FIFO-paced, same-tenant coalesced supplemental check even when results are nonempty. Identification search also checks `observation_taxon_id` when supplied. Observation search, species counts, histograms and leaderboards likewise check supplied `term_id` / `term_value_id` post-query against the cached `controlled_terms` vocabulary, disclosing cross-attribute values and unlisted IDs without rejecting valid unlisted pairs. If a supplemental check is skipped or fails, the primary results remain available with a notice
- Truncation disclosed on every path: `truncated`, `shown`, and `cap`, plus `truncationCeiling` on descending rankings
- Empty filter arrays are ignored with a notice; nonempty annotation values still require a nonempty attribute array. `include: []` retains its explicit expansion selection
- An unknown `place_id` filter returns typed `unknown_place_id` guidance to resolve it with `inaturalist_find_places`
- Upstream free text renders as literal quoted content, preserving line separators, HTML, entities, and complete strings after CommonMark parsing. NUL-containing strings use a labeled JSON string literal; photo and audio URLs render with short labels (`[medium]`, `[square]`, `[large]`, `[audio]`) with literal fallback when unlinkable. Present empty expansions, zero counts, and null or empty descriptions remain visible

## Getting started

### Public Hosted Instance

A public instance is available at `https://inaturalist.caseyjhand.com/mcp` — no installation required. Point any MCP client at it via Streamable HTTP:

```json
{
  "mcpServers": {
    "inaturalist-mcp-server": {
      "type": "streamable-http",
      "url": "https://inaturalist.caseyjhand.com/mcp"
    }
  }
}
```

### Self-Hosted / Local

Add the following to your MCP client configuration file.

```json
{
  "mcpServers": {
    "inaturalist-mcp-server": {
      "type": "stdio",
      "command": "bunx",
      "args": ["@cyanheads/inaturalist-mcp-server@latest"],
      "env": {
        "MCP_TRANSPORT_TYPE": "stdio",
        "MCP_LOG_LEVEL": "info"
      }
    }
  }
}
```

Or with npx (no Bun required):

```json
{
  "mcpServers": {
    "inaturalist-mcp-server": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@cyanheads/inaturalist-mcp-server@latest"],
      "env": {
        "MCP_TRANSPORT_TYPE": "stdio",
        "MCP_LOG_LEVEL": "info"
      }
    }
  }
}
```

Or with Docker:

```json
{
  "mcpServers": {
    "inaturalist-mcp-server": {
      "type": "stdio",
      "command": "docker",
      "args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/inaturalist-mcp-server:latest"]
    }
  }
}
```

For Streamable HTTP, set the transport and start the server:

```sh
MCP_TRANSPORT_TYPE=http MCP_HTTP_PORT=3010 bun run start:http
# Server listens at http://localhost:3010/mcp
```

### Prerequisites

- [Bun v1.5.0](https://bun.sh/) or higher (or Node.js v24+).
- No API key: the iNaturalist v1 API is keyless. The published terms ask clients to identify themselves, so a `User-Agent` with a contact URL is sent by default; keep one in any `INATURALIST_USER_AGENT` override.

### Installation

1. **Clone the repository:**

```sh
git clone https://github.com/cyanheads/inaturalist-mcp-server.git
```

2. **Navigate into the directory:**

```sh
cd inaturalist-mcp-server
```

3. **Install dependencies:**

```sh
bun install
```

4. **Configure environment (optional):**

```sh
cp .env.example .env
# edit .env to override defaults — no required vars
```

## Configuration

| Variable | Description | Default |
|:---|:---|:---|
| `INATURALIST_USER_AGENT` | `User-Agent` sent on every request to `api.inaturalist.org`. Keep a contact URL in any override. | `inaturalist-mcp-server/<version> (+<repo url>)` |
| `INATURALIST_MIN_REQUEST_INTERVAL_MS` | Minimum gap between outbound request starts, in ms. The default holds the rate near 54 per minute. | `1100` |
| `INATURALIST_MAX_CONCURRENT_REQUESTS` | Maximum outbound requests in flight. | `4` |
| `INATURALIST_DAILY_REQUEST_BUDGET` | Outbound requests allowed per UTC day, counted in-process and reset on restart. | `9000` |
| `INATURALIST_CLAMP_LIMITS` | Clamp oversized requests to the limits above, with one notice, log and counter increment per clamp. Set `false` to reject overshoots. In strict mode the radius maximum is 500 km, by-ID requests accept ten IDs, and places and similar species accept up to 30 and 50 but still return at most 20 and 24 respectively. | `true` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_PORT` | HTTP server port. | `3010` |
| `MCP_SESSION_MODE` | HTTP session mode: `stateless`, `stateful`, or `auto`. | `stateless` |
| `MCP_AUTH_MODE` | Authentication: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (`debug`, `info`, `notice`, `warning`, `error`). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). | `<project-root>/logs` |
| `STORAGE_PROVIDER_TYPE` | Storage backend for the response cache: `in-memory`, `filesystem`, `supabase`, `cloudflare-kv/r2/d1`. | `in-memory` |
| `OTEL_ENABLED` | Enable [OpenTelemetry](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for the full list of optional overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

- **Build and run the production version:**

  ```sh
  # One-time build
  bun run rebuild

  # Run the built server
  bun run start:stdio
  # or
  bun run start:http
  ```

- **Run checks and tests:**

  ```sh
  bun run devcheck  # Lint, format, typecheck, security
  bun run test      # Vitest test suite
  bun run lint:mcp  # Validate MCP definitions against spec
  ```

### Docker

```sh
docker build -t inaturalist-mcp-server .
docker run --rm -p 3010:3010 inaturalist-mcp-server
```

The Dockerfile defaults to HTTP transport, stateless session mode, and logs to `/var/log/inaturalist-mcp-server`. OpenTelemetry peer dependencies are installed by default — build with `--build-arg OTEL_ENABLED=false` to omit them.

## Project structure

| Directory | Purpose |
|:---|:---|
| `src/index.ts` | `createApp()` entry point: identity, server instructions, tool and resource registration, service init. |
| `src/config` | Server-specific environment variable parsing and validation with Zod. |
| `src/mcp-server/tools` | Tool definitions (`*.tool.ts`) plus the shared filter, observation-record, and taxon-document helpers. |
| `src/mcp-server/resources` | Resource definitions (`*.resource.ts`): taxon and observation. |
| `src/services/inaturalist` | iNaturalist service layer: allowlisted client, pacer, daily budget, cache, and response projections. |
| `tests/` | Unit, integration, and smoke tests, mirroring the `src/` structure. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for logging, `ctx.state` for storage
- Register new tools and resources in the `createApp()` arrays in `src/index.ts`
- Wrap external API calls: validate raw → normalize to domain type → return output schema; never fabricate missing fields

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

This project is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details.
