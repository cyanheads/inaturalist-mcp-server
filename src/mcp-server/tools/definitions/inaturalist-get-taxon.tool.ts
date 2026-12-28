/**
 * @fileoverview Fetches a taxon profile — taxonomy, conservation listings,
 * photos, encyclopedia summary, and children — with an outline arm for a taxon
 * whose projected document still overflows the response budget.
 * @module mcp-server/tools/definitions/inaturalist-get-taxon.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  DEFAULT_OUTLINE_BUDGET_BYTES,
  formatOutline,
  OUTLINE_VARIANT,
  outlineOnOverflow,
  type SectionMeta,
  selectSections,
} from '@cyanheads/mcp-ts-core/utils';
import {
  namePreferenceInputShape,
  namePreferenceParams,
} from '@/mcp-server/tools/name-preferences.js';
import {
  renderTaxonDocument,
  TAXON_ALWAYS_KEEP,
  TAXON_SECTIONS,
  TAXON_SUMMARY_KEYS,
  TaxonDocumentSchema,
  taxonExtras,
} from '@/mcp-server/tools/taxon-document.js';
import { inactiveTaxonNotice } from '@/mcp-server/tools/taxon-status-notice.js';
import { getINaturalistService } from '@/services/inaturalist/inaturalist-service.js';
import type { ProjectedTaxonDocument, TaxonChild } from '@/services/inaturalist/types.js';

/** How many rejected section names the failure message repeats back, and how much of each. */
const ECHOED_UNKNOWN_SECTIONS = 3;
const ECHOED_SECTION_CHARS = 40;

/**
 * Names the rejected sections without mirroring the request back.
 *
 * `sections` is an unbounded array of unbounded strings, so echoing every
 * unknown entry lets one call inflate its own failure into an arbitrarily large
 * message — and that message is rendered into `content[]` and
 * `structuredContent.error` alike, straight into the agent's context. A handful
 * of names is all a caller needs to spot the typo; the valid list follows it
 * either way.
 */
function describeUnknownSections(unknown: readonly string[]): string {
  const shown = unknown
    .slice(0, ECHOED_UNKNOWN_SECTIONS)
    .map((section) =>
      section.length > ECHOED_SECTION_CHARS
        ? `${section.slice(0, ECHOED_SECTION_CHARS)}…`
        : section,
    )
    .join(', ');
  const rest = unknown.length - ECHOED_UNKNOWN_SECTIONS;
  return rest > 0 ? `${shown} and ${rest} more` : shown;
}

/**
 * Measures the document as the six named sections rather than as one section
 * per top-level key: the twelve root scalars are one thing an agent asks for,
 * and outlining them individually would list twelve sections of a few bytes
 * each alongside the ones that actually carry the weight.
 */
function taxonSections(doc: ProjectedTaxonDocument): SectionMeta[] {
  const summary = Object.fromEntries(TAXON_SUMMARY_KEYS.map((key) => [key, doc[key]]));
  return [
    { name: 'summary', bytes: JSON.stringify(summary).length },
    { name: 'taxonomy', bytes: JSON.stringify(doc.taxonomy).length },
    { name: 'children', bytes: JSON.stringify(doc.children).length },
    { name: 'conservation', bytes: JSON.stringify(doc.conservation).length },
    { name: 'photos', bytes: JSON.stringify(doc.photos).length },
    { name: 'encyclopedia', bytes: JSON.stringify(doc.encyclopedia).length },
  ];
}

/**
 * Slices `children` in-process in upstream's descending `observations_count`
 * order without mutating the cached document.
 */
function sliceChildren(
  children: readonly TaxonChild[],
  offset: number,
  limit: number | undefined,
): {
  children: TaxonChild[];
  childrenTotal: number;
  nextChildrenOffset: number | null;
  isPastEnd: boolean;
} {
  const childrenTotal = children.length;
  const sliced =
    limit === undefined ? children.slice(offset) : children.slice(offset, offset + limit);
  const hasMore = limit !== undefined && offset < childrenTotal && limit < childrenTotal - offset;
  return {
    children: sliced,
    childrenTotal,
    nextChildrenOffset: hasMore ? offset + limit : null,
    isPastEnd: childrenTotal > 0 ? offset >= childrenTotal : offset > 0,
  };
}

/** Guidance when `children_offset` sits at or beyond the taxon's published children. */
function pastEndChildrenNotice(offset: number, total: number): string {
  if (total === 0) {
    return `children_offset ${offset} is past the end: this taxon publishes no immediate children (children_total 0). Omit children_offset or pass children_offset: 0.`;
  }
  const noun = total === 1 ? 'child taxon' : 'child taxa';
  const validRange = total === 1 ? 'valid offset 0' : `valid offsets 0–${total - 1}`;
  const remedy =
    total === 1 ? 'children_offset: 0' : `children_offset: 0 or a smaller offset below ${total}`;
  return `children_offset ${offset} is past the end: this taxon publishes ${total} ${noun} (${validRange}). Pass ${remedy}.`;
}

/**
 * Appends children-paging guidance to an overflow outline when the taxon
 * publishes children, keeping the outline accurate even when a supplied
 * `children_limit` / `children_offset` still did not fit the budget.
 */
function outlineChildrenNotice(
  doc: ProjectedTaxonDocument,
  slicedChildren: readonly TaxonChild[],
  hasChildrenPaging: boolean,
): string | undefined {
  const total = doc.children.length;
  if (total === 0) return undefined;
  const noun = total === 1 ? 'child taxon' : 'child taxa';
  if (!hasChildrenPaging) {
    return `The children section holds ${total} ${noun}; pass children_limit (and children_offset) to page children in descending observations_count order, either on the full profile or with sections:["children"].`;
  }
  const sliceBytes = JSON.stringify(slicedChildren).length;
  const otherSectionsOverflow =
    JSON.stringify({ ...doc, children: [] }).length > DEFAULT_OUTLINE_BUDGET_BYTES;
  return otherSectionsOverflow
    ? `The children section holds ${total} ${noun} (this slice of ${slicedChildren.length} is ${sliceBytes} bytes), while other sections still exceed the budget; pair children_limit and children_offset with sections:["children"] or request individual sections.`
    : `The children section holds ${total} ${noun} (this slice of ${slicedChildren.length} is ${sliceBytes} bytes); pass a smaller children_limit (and children_offset) to fit the full profile, or pair them with sections:["children"].`;
}

export const inaturalistGetTaxon = tool('inaturalist_get_taxon', {
  description:
    'Fetch a taxon profile: the taxonomic path, per-authority conservation listings, the encyclopedia summary, the photo gallery, immediate children, and observation counts. Resolve a name to a taxon id with inaturalist_resolve_name first. A taxon that overflows the response budget comes back as an outline of its sections with their byte sizes, and naming those sections in a re-call returns only those. The default sections are summary, taxonomy, children, conservation, photos, and encyclopedia. Request names explicitly for common names and scientific synonyms. Use children_limit and children_offset to page immediate children in descending observations_count order.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    ...namePreferenceInputShape,
    place_id: z
      .int()
      .positive()
      .optional()
      .describe(
        'Look up establishment at this exact place independently of names_place_id. A separate listing request may be needed.',
      ),
    taxon_id: z
      .number()
      .int()
      .min(1)
      .describe('Numeric taxon id. Resolve a name to an id with inaturalist_resolve_name.'),
    sections: z
      .array(z.string().min(1))
      .optional()
      .describe(
        'Sections to return: summary, taxonomy, children, conservation, photos, encyclopedia, names. Omit for the default profile, or its outline on overflow. Only an explicit selection returns names, including synonyms and unaccepted names. Selected sections return at any size.',
      ),
    children_limit: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe(
        'Maximum immediate children to return, sliced in upstream descending observations_count order. Omit for all children. Valid when sections is omitted, empty, or includes "children".',
      ),
    children_offset: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        'Zero-based index into immediate children (ordered by descending observations_count); omit for 0. Pass the previous reply’s next_children_offset to continue from the cached taxon profile. Valid when sections is omitted, empty, or includes "children". Past the end returns an empty children array with children_total.',
      ),
  }),

  output: z.object({
    kind: z
      .enum(['full', 'outline'])
      .describe(
        '"full" when the profile itself is returned, "outline" when it overflowed and only the section list came back.',
      ),
    ...TaxonDocumentSchema.partial().shape,
    ...taxonExtras,
    children_total: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe(
        'Total immediate children upstream published for this taxon, before slicing. Present whenever children is returned.',
      ),
    next_children_offset: z
      .number()
      .int()
      .positive()
      .nullable()
      .optional()
      .describe(
        'Pass as children_offset to fetch the next page of children from the cached taxon profile, or null when no children remain after this slice. Present whenever children is returned.',
      ),
    sections: z
      .array(
        OUTLINE_VARIANT.shape.sections.element.describe(
          'One section that can be named in a re-call, and what it costs.',
        ),
      )
      .optional()
      .describe('Available sections and their byte sizes, largest first. Present on the outline.'),
    notice: OUTLINE_VARIANT.shape.notice
      .optional()
      .describe(
        'Re-call guidance when the profile overflows to an outline, inactive-taxon successor disclosure when summary is omitted, and past-end children_offset guidance.',
      ),
  }),

  enrichment: {
    sections_applied: z
      .array(z.string())
      .describe(
        'Requested sections. Empty for the default profile or its outline, both of which omit the opt-in names list.',
      ),
    truncated: z
      .boolean()
      .optional()
      .describe(
        'True when children_limit cut the returned children list and next_children_offset continues it; omitted when children is not returned.',
      ),
  },

  enrichmentTrailer: {
    sections_applied: {
      render: (sections) =>
        sections.length === 0
          ? '**Sections applied:** none — the default profile or outline'
          : `**Sections applied:** ${sections.join(', ')}`,
    },
  },

  errors: [
    {
      reason: 'unknown_place_id',
      code: JsonRpcErrorCode.ValidationError,
      when: 'iNaturalist does not recognize place_id or names_place_id.',
      recovery:
        'Look up the place with inaturalist_find_places and retry with the corrected place_id or names_place_id.',
      retryable: false,
      thrownBy: 'service',
    },
    {
      reason: 'not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'iNaturalist answered with an empty results array for that taxon id.',
      recovery:
        'Resolve the organism name with inaturalist_resolve_name and retry with the taxon id it returns.',
    },
    {
      reason: 'unknown_section',
      code: JsonRpcErrorCode.ValidationError,
      when: 'sections named a key the projected document does not carry.',
      recovery: `Choose from ${TAXON_SECTIONS.join(', ')}. Only an explicit selection includes names.`,
    },
    {
      reason: 'children_paging_not_applicable',
      code: JsonRpcErrorCode.ValidationError,
      when: 'children_limit or children_offset was supplied with a sections selection that omits "children".',
      recovery:
        'Include "children" in sections, omit sections to fetch the whole profile, or drop children_limit and children_offset.',
    },
    {
      reason: 'rate_budget_exhausted',
      code: JsonRpcErrorCode.RateLimited,
      when: 'This server has spent its daily iNaturalist request budget for the current UTC day.',
      recovery:
        'The upstream daily request allowance is spent; retry after the next UTC midnight, or raise INATURALIST_DAILY_REQUEST_BUDGET only if this deployment does not share an egress IP.',
      retryable: false,
      thrownBy: 'service',
    },
  ],

  async handler(input, ctx) {
    const requested = input.sections ?? [];
    const unknown = requested.filter(
      (section) => !(TAXON_SECTIONS as readonly string[]).includes(section),
    );
    if (unknown.length > 0) {
      throw ctx.fail(
        'unknown_section',
        `This profile carries no section named ${describeUnknownSections(unknown)}. The sections are ${TAXON_SECTIONS.join(', ')}.`,
      );
    }

    const hasChildrenPaging =
      input.children_limit !== undefined || input.children_offset !== undefined;
    if (requested.length > 0 && !requested.includes('children') && hasChildrenPaging) {
      throw ctx.fail(
        'children_paging_not_applicable',
        'children_limit and children_offset apply only when children is returned; omit sections or include "children" in sections.',
      );
    }

    const childrenOffset = input.children_offset ?? 0;
    ctx.log.info('Fetching a taxon profile', {
      taxonId: input.taxon_id,
      sections: requested.length,
      ...(input.children_limit !== undefined ? { childrenLimit: input.children_limit } : {}),
      ...(input.children_offset !== undefined ? { childrenOffset } : {}),
    });

    const profile = await getINaturalistService().getTaxon(input.taxon_id, ctx, {
      ...namePreferenceParams(input),
      ...(requested.includes('names') ? { all_names: true } : {}),
      ...(input.place_id === undefined ? {} : { place_id: input.place_id }),
    });
    if (!profile) {
      throw ctx.fail('not_found', `iNaturalist holds no taxon with id ${input.taxon_id}.`);
    }
    const { establishment, ...doc } = profile;
    const listing = establishment ? { establishment } : {};

    if (requested.length > 0) {
      const childrenPage = requested.includes('children')
        ? sliceChildren(doc.children, childrenOffset, input.children_limit)
        : undefined;
      const keys = requested.flatMap((section) =>
        section === 'summary' ? [...TAXON_SUMMARY_KEYS] : [section],
      );
      const inactiveNotice =
        !doc.is_active && !requested.includes('summary')
          ? inactiveTaxonNotice(doc.id, doc.current_synonymous_taxon_ids)
          : undefined;
      const pastEndNotice = childrenPage?.isPastEnd
        ? pastEndChildrenNotice(childrenOffset, childrenPage.childrenTotal)
        : undefined;
      const notice = [inactiveNotice, pastEndNotice].filter(Boolean).join(' ') || undefined;

      ctx.enrich({
        sections_applied: requested,
        ...(childrenPage ? { truncated: childrenPage.nextChildrenOffset !== null } : {}),
      });

      return {
        ...selectSections(childrenPage ? { ...doc, children: childrenPage.children } : doc, keys, {
          alwaysKeep: [...TAXON_ALWAYS_KEEP],
        }),
        kind: 'full' as const,
        ...listing,
        ...(childrenPage
          ? {
              children_total: childrenPage.childrenTotal,
              next_children_offset: childrenPage.nextChildrenOffset,
            }
          : {}),
        ...(notice ? { notice } : {}),
      };
    }

    const childrenPage = sliceChildren(doc.children, childrenOffset, input.children_limit);
    const slicedDoc: ProjectedTaxonDocument = { ...doc, children: childrenPage.children };

    const outlined = outlineOnOverflow(slicedDoc, { extract: () => taxonSections(doc) });
    if (outlined.kind === 'outline') {
      ctx.enrich({ sections_applied: requested });
      const notice = [
        !doc.is_active ? inactiveTaxonNotice(doc.id, doc.current_synonymous_taxon_ids) : undefined,
        outlined.notice,
        outlineChildrenNotice(doc, childrenPage.children, hasChildrenPaging),
      ]
        .filter(Boolean)
        .join(' ');
      return { ...outlined, ...listing, notice };
    }

    ctx.enrich({
      sections_applied: requested,
      truncated: childrenPage.nextChildrenOffset !== null,
    });
    const pastEndNotice = childrenPage.isPastEnd
      ? pastEndChildrenNotice(childrenOffset, childrenPage.childrenTotal)
      : undefined;
    return {
      ...outlined,
      ...listing,
      children_total: childrenPage.childrenTotal,
      next_children_offset: childrenPage.nextChildrenOffset,
      ...(pastEndNotice ? { notice: pastEndNotice } : {}),
    };
  },

  // Each arm renders on field presence, independently — a selection carries only
  // the sections it named, and the outline carries none of them.
  format: (result) => [
    { type: 'text' as const, text: `**kind:** ${result.kind}` },
    ...(result.id === undefined && result.establishment === undefined
      ? []
      : [{ type: 'text' as const, text: renderTaxonDocument(result).join('\n') }]),
    ...(!result.sections && result.notice
      ? [{ type: 'text' as const, text: `> ${result.notice}` }]
      : []),
    ...(result.sections
      ? formatOutline({
          kind: 'outline',
          sections: result.sections,
          notice: result.notice ?? '',
        })
      : []),
  ],
});
