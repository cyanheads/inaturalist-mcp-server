---
name: inaturalist-guide
description: Use inaturalist_* tools to compare local wildlife records, chart annotated life stages, or assess community identification evidence. Resolve identifiers across calls and check cohort, annotation, and coverage gates before drawing conclusions.
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.5"
---

## Scope

Use public iNaturalist sightings and community identifications for local species discovery, recorded seasonality, and identification research. Access is keyless and read-only. The server does not classify an uploaded image, recover hidden coordinates, or access authenticated records.

## Identifiers

- `inaturalist_resolve_name` returns typed candidates: taxon IDs, observer user IDs and logins, and project IDs. Check the candidate's kind, scientific name, and rank before using its ID; a common-name match alone may not identify the organism intended. Check `is_active` before following a taxon ID. If the ID is inactive, inspect `current_synonymous_taxon_ids` and confirm which successor covers the intended organism, especially after a split. An empty list means no recorded successor. An unavailable status leaves the question open. A successful lookup can still return sightings under a retired ID.
- `inaturalist_find_places` returns place IDs with administrative context and containment information. Select the intended place before using it in another tool; similarly named places need not cover the same area. When resolving a numeric `place_id` (such as from `include: ["place_ids"]`) through `inaturalist_resolve_name` with `type: "place"`, select the candidate whose `id` equals that `place_id`, because short numeric queries also match place names containing the digits.
- `inaturalist_search_observations` returns observation IDs for `inaturalist_get_observation` and the observation resource. Species-count and similar-species results return taxon IDs for `inaturalist_get_taxon`.
- `inaturalist_get_leaderboard` entries and observation records carry observer logins. Use a login directly for observer filtering, or resolve that user when a numeric ID is needed. An identifier's login names the contributor, not the observer of every record they identified.
- `inaturalist_list_reference` supplies annotation attribute IDs and each attribute's value IDs. Its taxon-scoped observed usage also carries those pairs; retain both IDs together.

## Gates

1. Before comparing counts, curves, and individual sightings, keep the area, date range, taxon, and quality selection consistent across tools that support them. Read the applied defaults. Tools have different filter surfaces; do not describe unmatched cohorts as the same population.
2. Treat taxon rankings and histograms as records of sightings, not an exhaustive inventory or a measurement of organism abundance. A zero result establishes no matching records under the chosen filters, not biological absence. Check the selected place and taxon, defaults, and pagination notice before widening the search.
3. Choose an annotation value from its returned parent attribute. Labels can repeat across attributes: an Egg value under Life Stage is distinct from an Egg value under Evidence of Presence. Empty taxon-scoped usage does not make the full controlled vocabulary invalid. Cross-attribute `term_value_id` selections and IDs unlisted in `controlled_terms` are disclosed in post-query notices rather than rejected up front, because upstream indexes some real annotation pairs outside `/controlled_terms`.
4. Distinguish wild and captive cohorts. Where the tool accepts `captive`, false selects wild records and true selects captive or cultivated records only; true does not combine both groups. iNaturalist grades captive records casual, so pair `captive: true` with `"casual"` in `quality_grade`; without it the call returns only records whose grade disagrees with their captive flag, and a notice says so.
5. Before describing identification agreement, inspect the community taxon, disagreement fields, and identification thread together. Compare total and shown counts before making claims about the whole thread; hidden identifications (`hidden: true`) stay in the thread and in `identifications_total`, so read `identifications_hidden` and say so when citing a hidden entry; when the returned thread is incomplete, follow `next_array_offset` as `array_offset` with the same ids and `include`, or raise `array_limit`. By-id identifications, comments, and observation fields are sorted by ascending `id`, which is creation order, so the newest entries sit at the end; for the tail of one array on a single-ID call, set `array_offset` to `max(0, <array>_total - array_limit)` using the applied `array_limit` (one array per call, since all three share `array_offset`).
6. Check coverage before claiming a list is complete. Search returns a whole page. For long walks, start in descending ID order and follow `next_cursor`. Only `inaturalist_get_observation` can defer IDs beyond the first ten distinct attempts. Re-call with those `deferred` IDs and the same `include`. A contributor missing from the top-500 leaderboard may still have contributions. Counts can change between calls.

## Core chain

Resolve the organism and location, choose aggregate or individual evidence for the question, then retrieve the specific records needed to substantiate the answer. Carry the selected identifiers forward; do not substitute names or unrelated candidate IDs between calls.

For more name candidates, start explicit browsing at page 1 with a fixed limit. Taxon name browsing uses ascending ID order and can match a different multilingual population from relevance autocomplete; do not append browse pages to an autocomplete list as if they continued it. Numeric taxon IDs are singleton lookups. Place autocomplete has no offsets: narrow the name or explore a smaller area rather than claiming exhaustive recovery.

## Workflows

### Local wildlife and seasonality

For what has been recorded in an area, start with `inaturalist_get_species_counts` rather than enumerating sightings. Use its taxon IDs with `inaturalist_get_histogram` for recorded seasonality and `inaturalist_search_observations` for examples from the same cohort. A monthly curve describes when observations were recorded; it does not establish that an organism cannot occur in another month.

Species counts rank leaf taxa, including hybrids and coarser identifications; subspecies roll up to their species. Read `total_results` as a taxon count, not species richness; the returned array is still named `species`.

To investigate unexpected sightings, carry `expected_nearby: false` from the ranking into the observation search. Inspect location accuracy and identification evidence before drawing conclusions: `acc_below` filters upstream measured `positional_accuracy`, whereas returned `coordinate.accuracy_m` reports public uncertainty (kilometre-scale when obscured and omitted when private), so pair `acc_below` with `obscuration: ["none"]` when open points within the threshold are required. Request `include: ["place_ids"]` on search or by-id detail when public containing place IDs are needed. The geomodel scores individual observations, so a taxon can appear in both rankings. Omit the filter for a baseline that includes unscored records.

For a particular life stage or reproductive state, resolve the organism, inspect `inaturalist_list_reference` controlled terms with taxon-scoped usage, and select the matching attribute/value pair before requesting the histogram or sightings. Use observation-date bucketing for phenology; upload-date bucketing answers a different question.

Annotation arrays are membership sets, not positional pairs: multiple attributes or values match any one annotation, rather than requiring both annotations. For adult males, filter on the rarer annotation and request `include: ["annotations"]`, then retain records carrying the other annotation too. To estimate an intersection count, query A, B, and their union with otherwise identical filters, then calculate A + B minus the union. Counts come from a live index and may drift between calls; this is an estimate, not a stable census.

On histograms, `d1`/`d2` filter observation dates and `created_d1`/`created_d2` independently filter upload dates. `date_field` chooses the bucket date without changing either filter family; retain both families when comparing cohorts.

For absolute curves, compare the disclosed effective window starts before comparing totals; a generated start can differ from the intended historical cohort. For an empty curve, try an earlier start on the bucketed date or switch to a seasonal interval. Check the other date range too. When a curve exceeds 25,000 buckets, repeat the call with `bucket_offset` set to `next_bucket_offset`, retaining all other filters and upper bounds — and pass the disclosed `window_start` explicitly as `d1` (or `created_d1` for `date_field: "created"`) when the start was generated, so subsequent slices stay pinned to the same window without gaps or overlap.

### Identification evidence

Start with `inaturalist_get_similar_species` for a genus or finer taxon. Follow a candidate into `inaturalist_get_taxon` to check the concept. A retired taxon can even rank its own successor first. If there are no local matches, check the global ranking before drawing conclusions about recorded alternatives.

To inspect the pair, pass the starting ID and the candidate ID to `inaturalist_search_observations` with the same area, dates, grade and captive setting. For example, `{"place_id":46,"ident_taxon_id":[1579017,5097]}` finds Washington sightings with current, non-hidden identifications covering both taxa. Leave `taxon_id` unset unless you also want to restrict the assigned taxon.

Read the matching threads with `inaturalist_get_observation`. One identification can satisfy both a taxon and its ancestor. The ranking alone cannot tell you which identification came first, whether anyone corrected it, or how similar the organisms look.

### Local contributors and source context

Use `inaturalist_get_leaderboard` to distinguish observation activity from identification activity. Follow a returned login into observer-filtered searches or species counts when the question concerns that person's sightings; identifier activity does not mean that person observed the records.

Histogram and both leaderboard kinds accept an observer (`user_id` or `user_login`) and `project_id`. Carry those selectors into supported tools when comparing cohorts. On observers, the observer selector returns that person's own row; on identifiers it ranks people who identified that observer's sightings, rather than identifications authored by that observer.

For injectable source context, read `inaturalist://observations/{observation_id}` for a record with its first 40 identifications (use `inaturalist_get_observation` with `array_offset` for the rest), or `inaturalist://taxa/{taxon_id}` for a whole projected taxon profile. Use `inaturalist_get_taxon` instead when an outline or selected sections are needed. Preserve each record's licensing, attribution, and coordinate uncertainty when presenting evidence.
