# Changelog

All notable changes to this project. Each entry links to its full per-version file in [changelog/](changelog/).

## [0.6.1](changelog/0.6.x/0.6.1.md) — 2026-12-28

Choose local common names independently of the search area, resolve scientific citations and place names, and compare observation counts by taxonomic group.

## [0.6.0](changelog/0.6.x/0.6.0.md) — 2026-12-25 · ⚠️ Breaking

Add annotation phenology curves, taxon children paging, broader taxon fallback, identification context, and strict user-filter validation.

## [0.5.0](changelog/0.5.x/0.5.0.md) — 2026-12-19

Search current and withdrawn identifications and filter contributor rankings by annotation, month and captive status.

## [0.4.1](changelog/0.4.x/0.4.1.md) — 2026-12-15

FIFO supplemental pacing with post-query annotation checks, in-process histogram bucket slicing, opt-in observation place_ids, blank_query validation, and retired-taxon and accuracy notices.

## [0.4.0](changelog/0.4.x/0.4.0.md) — 2026-12-14 · ⚠️ Breaking

Observation search returns whole pages of up to 200 sightings and can match every taxon in an identification pair.

## [0.3.3](changelog/0.3.x/0.3.3.md) — 2026-11-11

Observation threads page past their 40-entry cap, new filters select identifiers and unobserved taxa, and records carry outlinks, hidden flags, taxon-typed fields, and IUCN codes. Zero-hit and captive guidance name the filters at fault.

## [0.3.2](changelog/0.3.x/0.3.2.md) — 2026-10-31

Discovery paging and explicit histogram windows.

## [0.3.1](changelog/0.3.x/0.3.1.md) — 2026-10-31

Observation filters and aggregate scope

## [0.3.0](changelog/0.3.x/0.3.0.md) — 2026-10-26

Bounded observation discovery, complete rendered evidence, and caller guidance across iNaturalist workflows.

## [0.2.2](changelog/0.2.x/0.2.2.md) — 2026-10-08

Framework ^0.13.6 → ^0.13.14: tool errors carry a request id, argument repair accepts numeric strings, lone strings for lists, and null optionals, and the Docker image installs its dependencies without emulation.

## [0.2.1](changelog/0.2.x/0.2.1.md) — 2026-09-23

next_cursor now only continues an id-descending page, a page past the end names the last page instead of reading as zero matches, get_species_counts rows carry an absolute position, and search/species-counts/histogram gain observer, project, licence, and annotation filters.

## [0.2.0](changelog/0.2.x/0.2.0.md) — 2026-09-23

Long identification and comment threads, and filled observation fields, are now capped per by-id record with disclosed counts; inaturalist_get_similar_species returns a typed error for a taxon coarser than genus, and batch order and identifications_count's meaning are corrected.

## [0.1.3](changelog/0.1.x/0.1.3.md) — 2026-09-22

Invalid geography, date order, and rank order are now rejected before the request instead of reaching upstream as a retried 500 or a silent zero-result narrowing, and find_places, resolve_name, and every zero-hit notice get matching corrections.

## [0.1.2](changelog/0.1.x/0.1.2.md) — 2026-09-20

The public hosted instance at https://inaturalist.caseyjhand.com/mcp is now published as a streamable-http remote in server.json and documented in the README.

## [0.1.1](changelog/0.1.x/0.1.1.md) — 2026-09-19

Ten keyless, read-only tools and two resources over the iNaturalist v1 API, with every oversized response projected in-process, the filters upstream silently ignores rejected before the request, and outbound traffic self-paced under a daily budget.
