---
name: inaturalist-guide
description: Use inaturalist_* tools to compare local wildlife records, chart annotated life stages, or assess community identification evidence. Resolve identifiers across calls and check cohort, annotation, and coverage gates before drawing conclusions.
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.7"
---

## Scope

Use public iNaturalist sightings and community identifications for local species discovery, recorded seasonality, and identification research. Access is keyless and read-only. The server does not classify an uploaded image, recover hidden coordinates, or access authenticated records.

## Identifiers

- `inaturalist_resolve_name` returns typed candidates: taxon IDs, observer user IDs and logins, and project IDs. Leading and trailing whitespace in `q` is trimmed. On an unpaged non-numeric alphanumeric taxon miss, autocomplete retries once via broader taxon search (top 100 checked when `rank` is set) and discloses that in `notice` — check those candidates before using an ID. Check the candidate's kind, scientific name, and rank before using its ID; a common-name match alone may not identify the organism intended. Check `is_active` before following a taxon ID. If the ID is inactive, inspect `current_synonymous_taxon_ids` and confirm which successor covers the intended organism, especially after a split. An empty list means no recorded successor. An unavailable status leaves the question open. A successful lookup can still return sightings under a retired ID.
- For a named area, check the bounds and ancestry from `inaturalist_find_places` before selecting a match. For observation `place_ids`, pass the numbers directly as `place_id` to the same tool. Group by `admin_level` (20 for county) where published. A community place can overlap several administrative areas.
- `inaturalist_search_observations` returns observation IDs for `inaturalist_get_observation` and the observation resource. Species-count and similar-species results return taxon IDs for `inaturalist_get_taxon`.
- To search within the jurisdiction of a conservation listing, carry its `place_id` from `inaturalist_get_taxon` into search or species counts with `csi`. Those filters also match global listings. A null ID gives no local jurisdiction to filter by.
- `inaturalist_get_leaderboard` entries and observation records carry observer logins. Use a login directly for observer filtering, or resolve that user when a numeric ID is needed. An identifier's login names the contributor, not the observer of every record they identified.
- `inaturalist_list_reference` supplies annotation attribute IDs and each attribute's value IDs. Its taxon-scoped `observed_usage` carries worldwide counts across every quality grade, wild and captive (not filtered by area, grade, or captivity); retain both IDs together.

## Gates

1. Before comparing counts, curves, and individual sightings, keep the area, date range, taxon, and quality selection consistent across tools that support them. Read the applied defaults. Tools have different filter surfaces; do not describe unmatched cohorts as the same population.
2. Treat taxon rankings and histograms as records of sightings, not an exhaustive inventory or a measurement of organism abundance. A zero result establishes no matching records under the chosen filters, not biological absence. Check the selected place and taxon, defaults, and pagination notice before widening the search.
3. Choose an annotation value from its returned parent attribute. Labels can repeat across attributes: an Egg value under Life Stage is distinct from an Egg value under Evidence of Presence. Empty taxon-scoped usage does not make the full controlled vocabulary invalid. Cross-attribute `term_value_id` selections and IDs unlisted in `controlled_terms` are disclosed in post-query notices rather than rejected up front, because upstream indexes some real annotation pairs outside `/controlled_terms`.
4. Distinguish wild and captive cohorts. Where the tool accepts `captive`, false selects wild records and true selects captive or cultivated records only; true does not combine both groups. iNaturalist grades captive records casual, so pair `captive: true` with `"casual"` in `quality_grade`; without it the call returns only records whose grade disagrees with their captive flag, and a notice says so. Leaderboards default to wild records. Use `captive: null` for a combined ranking. Adding two separate rankings can double-count contributors.
5. Before describing identification agreement, inspect the community taxon, disagreement fields, and identification thread together (each identification also carries `taxon_change` and `taxon.is_active` to separate user withdrawals from taxon-change replacements on retired taxa, and each observation carries `comments_count` while comment bodies stay opt-in via `include: ["comments"]`). Compare total and shown counts before making claims about the whole thread; hidden identifications (`hidden: true`) stay in the thread and in `identifications_total`, so read `identifications_hidden` and say so when citing a hidden entry; when the returned thread is incomplete, follow `next_array_offset` as `array_offset` with the same ids and `include`, or raise `array_limit`. By-id identifications, comments, and observation fields are sorted by ascending `id`, which is creation order, so the newest entries sit at the end; for the tail of one array on a single-ID call, set `array_offset` to `max(0, <array>_total - array_limit)` using the applied `array_limit` (one array per call, since all three share `array_offset`).
6. Check coverage before claiming a list is complete. Search returns a whole page. `page` walks the first 10,000 results cleanly under `observed_on`, `created_at`, `updated_at`, and `id`; paging under `votes`, `species_guess`, `geo_score`, or `random` can repeat and skip records. For a complete walk (or past 10,000), start in descending ID order (`order_by: "id"`, `order: "desc"`) and follow `next_cursor`. For `deferred` IDs, repeat the lookup with just those IDs, keeping the same `include` for observation detail. Place lookup attempts 50 distinct IDs per call and observation lookup attempts ten. On `inaturalist_get_taxon`, use `children_limit` and `children_offset` with `next_children_offset` to page large child lists from the six-hour profile cache. A contributor missing from the top-500 leaderboard may still have contributions. Counts can change between calls.

## Core chain

Resolve the organism and location, choose aggregate or individual evidence for the question, then retrieve the specific records needed to substantiate the answer. Carry the selected identifiers forward; do not substitute names or unrelated candidate IDs between calls.

For more name candidates, start explicit browsing at page 1 with a fixed limit. Taxon name browsing uses ascending ID order and can match a different multilingual population from relevance autocomplete; do not append browse pages to an autocomplete list as if they continued it. Numeric taxon IDs are singleton lookups. Place autocomplete has no offsets: narrow the name or explore a smaller area rather than claiming exhaustive recovery.

## Workflows

### Local wildlife and seasonality

For what has been recorded in an area, start with `inaturalist_get_species_counts` rather than enumerating sightings. Use its taxon IDs with `inaturalist_get_histogram` for recorded seasonality and `inaturalist_search_observations` for examples from the same cohort. A monthly curve describes when observations were recorded; it does not establish that an organism cannot occur in another month.

Species counts rank leaf taxa, including hybrids and coarser identifications; subspecies roll up to their species. Read `total_results` as a taxon count, not species richness; the returned array is still named `species`.

To investigate unexpected sightings, carry `expected_nearby: false` from the ranking into the observation search. Inspect location accuracy and identification evidence before drawing conclusions: `acc_below` filters upstream measured `positional_accuracy`, whereas returned `coordinate.accuracy_m` reports public uncertainty (kilometre-scale when obscured and omitted when private), and even open records can exceed the threshold. For a strict public cutoff, request `obscuration: ["none"]`, then keep only open rows with a known `coordinate.accuracy_m` below the threshold. Request `include: ["place_ids"]` on search or by-id detail when public containing place IDs are needed. The geomodel scores individual observations, so a taxon can appear in both rankings. Omit the filter for a baseline that includes unscored records.

For a particular life stage or reproductive state, resolve the organism, inspect `inaturalist_list_reference` controlled terms with taxon-scoped usage, and select the matching attribute/value pair before requesting the histogram or sightings. To compare monthly curves for every annotation value recorded in a cohort in one call, set `by_annotation: true` on `inaturalist_get_histogram` with `interval: "month_of_year"` and `date_field: "observed"`; `annotation_series` totals come from upstream annotation aggregation so counts can differ slightly from single-value filtered histograms and `total` can exceed the 12-month sum on undated casual records. Use observation-date bucketing for phenology; upload-date bucketing answers a different question.

Annotation arrays are membership sets, not positional pairs: multiple attributes or values match any one annotation, rather than requiring both annotations. For adult males, filter on the rarer annotation and request `include: ["annotations"]`, then retain records carrying the other annotation too. To estimate an intersection count, query A, B, and their union with otherwise identical filters, then calculate A + B minus the union. Counts come from a live index and may drift between calls; this is an estimate, not a stable census.

On histograms, `d1`/`d2` filter observation dates and `created_d1`/`created_d2` independently filter upload dates. `date_field` chooses the bucket date without changing either filter family; retain both families when comparing cohorts.

For absolute curves, compare the disclosed effective window starts before comparing totals; a generated start can differ from the intended historical cohort. For an empty curve, try an earlier start on the bucketed date or switch to a seasonal interval. Check the other date range too. When a curve exceeds 25,000 buckets, repeat the call with `bucket_offset` set to `next_bucket_offset`, retaining all other filters and upper bounds — and pass the disclosed `window_start` explicitly as `d1` (or `created_d1` for `date_field: "created"`) when the start was generated, so subsequent slices stay pinned to the same window without gaps or overlap.

### Identification evidence

Start with `inaturalist_get_similar_species` for a genus or finer taxon; it defaults to research-grade, wild-only records and echoes `applied_filters: { quality_grade, captive }` on every response. Follow a candidate into `inaturalist_get_taxon` to check the concept. A retired taxon can even rank its own successor first. If there are no local matches, check the searched `quality_grade` (adding `"needs_id"` for wild records) and the global ranking before drawing conclusions about recorded alternatives.

To inspect the pair, pass the starting ID and the candidate ID to `inaturalist_search_observations` with the same area, dates, grade and captive setting. For example, `{"place_id":46,"ident_taxon_id":[1579017,5097]}` finds Washington sightings with current, non-hidden identifications covering both taxa. Leave `taxon_id` unset unless you also want to restrict the assigned taxon.

Read the matching threads with `inaturalist_get_observation`. One identification can satisfy both a taxon and its ancestor. The ranking alone cannot tell you which identification came first, whether anyone corrected it, or how similar the organisms look.

For non-current proposals, use `inaturalist_search_identifications` with `current: false`, the candidate as `taxon_id`, and the assigned taxon as `observation_taxon_id`. `current: false` covers both withdrawals and proposals replaced after a taxon change; pair with `taxon_active: true` to isolate withdrawals on active taxa, or filter taxon-change replacements with `is_change` and check `taxon_change` / `taxon.is_active`. Each row also carries `own_observation` and `observation.{observed_on, observer, place_guess}` (observer-written locality text) without extra requests. Follow `observation.id` into the thread to check the sequence. A withdrawal alone does not establish why the identifier changed their mind.

On casual observations, inspect `quality_metrics` for votes disputing location or date before citing a sighting as evidence for a site or season. An empty list means nobody voted. If the votes are unavailable, leave the reason for the grade open.

### Local contributors and source context

Use `inaturalist_get_leaderboard` to distinguish observation activity from identification activity. Follow a returned login into observer-filtered searches or species counts when the question concerns that person's sightings; identifier activity does not mean that person observed the records.

To examine the proposals behind an identifier’s ranking, pass their login as `user_login` to `inaturalist_search_identifications`. Use `include_category_counts` for a breakdown and `category` to inspect individual proposals. Keep the identification dates separate from the observation dates. Counts of proposals and counts of sightings answer different questions.

Histogram and both leaderboard kinds accept an observer (`user_id` or `user_login`) and `project_id`. Carry those selectors into supported tools when comparing cohorts. On observers, the observer selector returns that person's own row; on identifiers it ranks people who identified that observer's sightings, rather than identifications authored by that observer.

For injectable source context, read `inaturalist://observations/{observation_id}` for a record with its first 40 identifications (use `inaturalist_get_observation` with `array_offset` for the rest), or `inaturalist://taxa/{taxon_id}` for a whole projected taxon profile. Use `inaturalist_get_taxon` instead when an outline, selected sections, or paged children (`children_limit` / `children_offset`) are needed. Preserve each record's licensing, attribution, and coordinate uncertainty when presenting evidence.
