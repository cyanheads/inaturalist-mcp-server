/**
 * @fileoverview Group a complete iNaturalist cohort before paging the ranked rows.
 * @module services/inaturalist/group-counts
 */
import { z } from '@cyanheads/mcp-ts-core';
import { serializationError, validationError } from '@cyanheads/mcp-ts-core/errors';
import type { Endpoint, QueryParams } from './inaturalist-service.js';

/** Taxonomic groupings supported on species counts. */
export const GROUPS = ['iconic_taxon', 'order', 'family', 'genus'] as const;
export type GroupBy = (typeof GROUPS)[number];
export const TREE_LEAF_LIMIT = 60_000;
type Request = (endpoint: Endpoint, params: QueryParams) => Promise<unknown>;
const id = z.int().positive();
const count = z.int().nonnegative();
const total = z.object({ total_results: count });
const taxon = z.object({
  id,
  name: z.string().nullish(),
  preferred_common_name: z.string().nullish(),
});
const iconic = total.extend({
  results: z.array(z.object({ taxon_id: id, count: id, taxon: taxon.nullish() })),
});
const tree = z.object({
  size: count,
  count_without_taxon: count,
  results: z.array(
    z.object({
      id,
      parent_id: id.nullish(),
      name: z.string().nullish(),
      rank: z.string().min(1),
      direct_obs_count: count,
      descendant_obs_count: id,
    }),
  ),
});

function invalid(): never {
  throw serializationError(
    'iNaturalist returned incomplete or inconsistent group counts. Retry the query or narrow the area, period or taxon.',
  );
}

function read<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  return parsed.success ? parsed.data : invalid();
}

type Group = {
  taxon_id: number;
  name: string | null;
  common_name: string | null;
  observation_count: number;
  leaf_taxon_count: number;
};

function iconicRows(observations: unknown, leaves: unknown): Group[] {
  const counts = read(iconic, observations);
  const taxa = read(iconic, leaves);
  const byId = new Map(taxa.results.map((row) => [row.taxon_id, row]));
  if (
    counts.results.length !== counts.total_results ||
    taxa.results.length !== taxa.total_results ||
    byId.size !== taxa.total_results ||
    byId.size !== counts.total_results
  )
    invalid();
  return counts.results.map((row) => {
    const leaf = byId.get(row.taxon_id);
    if (
      !leaf ||
      leaf.count > row.count ||
      (row.taxon && row.taxon.id !== row.taxon_id) ||
      (leaf.taxon && leaf.taxon.id !== row.taxon_id)
    )
      invalid();
    byId.delete(row.taxon_id);
    return {
      taxon_id: row.taxon_id,
      name: row.taxon?.name ?? leaf.taxon?.name ?? null,
      common_name: row.taxon?.preferred_common_name ?? leaf.taxon?.preferred_common_name ?? null,
      observation_count: row.count,
      leaf_taxon_count: leaf.count,
    };
  });
}

/**
 * Walk the flat parent links from the root. Direct observations count toward
 * coverage even on internal nodes. A terminal group is itself a leaf. Stop
 * accumulating new leaves below a species, but still verify those branches.
 */
function rankedRows(body: unknown, rank: GroupBy, observations: number): Group[] {
  const { size, count_without_taxon, results } = read(tree, body);
  const nodes = new Map(results.map((row) => [row.id, row]));
  if (size !== results.length || size !== nodes.size) invalid();
  if (!size) {
    if (count_without_taxon !== observations) invalid();
    return [];
  }
  type Node = (typeof results)[number];
  const root = nodes.get(48460);
  if (!root || root.parent_id != null) invalid();
  // Only nodes reachable from the root can pass the final coverage check.
  const children = Map.groupBy(results, (node) => node.parent_id);
  const groups: Group[] = [];
  const pending: { node: Node; group: Group | undefined; rolled: boolean }[] = [
    { node: root, group: undefined, rolled: false },
  ];
  let visited = 0;
  for (let next = pending.pop(); next; next = pending.pop()) {
    const { node, rolled } = next;
    let group = next.group;
    visited++;
    if (node.rank === rank) {
      if (group) invalid();
      group = {
        taxon_id: node.id,
        name: node.name ?? null,
        common_name: null,
        observation_count: node.descendant_obs_count,
        leaf_taxon_count: 0,
      };
      groups.push(group);
    }
    const descendants = children.get(node.id);
    const isSpecies = node.rank === 'species';
    if (group && !rolled && (isSpecies || !descendants)) group.leaf_taxon_count++;
    /** The independently cached population can differ from this tree. Validate
     * node totals against their children, never against a different snapshot. */
    let subtotal = node.direct_obs_count;
    if (descendants)
      for (const child of descendants) {
        subtotal += child.descendant_obs_count;
        pending.push({ node: child, group, rolled: rolled || isSpecies });
      }
    if (subtotal !== node.descendant_obs_count) invalid();
  }
  if (visited !== size) invalid();
  return groups;
}

/** Request each aggregation through the primary client. Only page labels need taxon hydration. */
export async function groupCounts(
  groupBy: GroupBy,
  params: QueryParams & { page: number; per_page: number },
  request: Request,
) {
  const { page, per_page, locale, preferred_place_id, ...cohort } = params;
  const preferences = { locale, preferred_place_id };
  if (groupBy !== 'iconic_taxon') {
    const leaves = read(
      total,
      await request('observations/species_counts', { ...cohort, per_page: 0 }),
    );
    if (leaves.total_results > TREE_LEAF_LIMIT)
      throw validationError(
        `Grouping by ${groupBy} supports up to ${TREE_LEAF_LIMIT} leaf taxa. This cohort has ${leaves.total_results}.`,
        { reason: 'group_cohort_too_large', retryable: false },
      );
  }
  const [population, aggregate] = await Promise.all([
    request('observations', { ...cohort, per_page: 0 }),
    groupBy === 'iconic_taxon'
      ? Promise.all([
          request('observations/iconic_taxa_counts', { ...cohort, ...preferences }),
          request('observations/iconic_taxa_species_counts', { ...cohort, ...preferences }),
        ]).then(([obs, leaves]) => ({ rows: iconicRows(obs, leaves) }))
      : request('observations/taxonomy', cohort).then((body) => ({ body })),
  ]);
  const observations = read(total, population).total_results;
  const rows =
    'rows' in aggregate ? aggregate.rows : rankedRows(aggregate.body, groupBy, observations);
  const ungrouped_observation_count =
    observations - rows.reduce((sum, row) => sum + row.observation_count, 0);
  if (ungrouped_observation_count < 0) invalid();
  rows.sort((a, b) => b.observation_count - a.observation_count || a.taxon_id - b.taxon_id);
  const offset = (page - 1) * per_page;
  const groups = rows
    .slice(offset, offset + per_page)
    .map((row, index) => ({ ...row, position: offset + index + 1 }));
  if (groupBy !== 'iconic_taxon') {
    const names = await lookupTaxa(
      groups.map((row) => row.taxon_id),
      request,
      preferences,
    );
    for (const group of groups)
      group.common_name = names.get(group.taxon_id)?.preferred_common_name ?? null;
  }
  return { total: rows.length, groups, ungrouped_observation_count };
}

const batch = total.extend({
  results: z.array(
    taxon.extend({
      is_active: z.boolean().nullish(),
      current_synonymous_taxon_ids: z.array(id).nullish(),
    }),
  ),
});

/** Inactive taxa must be distinguishable from IDs missing from a complete batch. */
export async function lookupTaxa(ids: number[], request: Request, preferences: QueryParams = {}) {
  const found = new Map<number, z.infer<typeof batch>['results'][number]>();
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const expected = new Set(chunk);
    const parsed = batch.safeParse(
      await request('taxa', {
        ...preferences,
        id: chunk,
        is_active: 'any',
        per_page: chunk.length,
      }),
    );
    if (!parsed.success || parsed.data.total_results !== parsed.data.results.length) {
      throw serializationError(
        'iNaturalist returned an incomplete taxon lookup. Retry with the same IDs.',
      );
    }
    for (const row of parsed.data.results) {
      if (!expected.delete(row.id))
        throw serializationError(
          'iNaturalist returned unexpected or duplicate taxon IDs. Retry the lookup.',
        );
      found.set(row.id, row);
    }
  }
  return found;
}
