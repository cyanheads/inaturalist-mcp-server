/**
 * @fileoverview Resolves place names or IDs, or lists the places
 * covering a map area, with the bounding box an area search needs.
 * @module mcp-server/tools/definitions/inaturalist-find-places.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  applyLimit,
  clampLimits,
  LIMIT_CAPS,
  limitSchema,
  recordClamp,
  SERVED_CAPS,
} from '@/mcp-server/tools/limit-policy.js';
import {
  blankAsUnset,
  checkBoundingBox,
  HAS_ALPHANUMERIC,
  UPSTREAM_INT_MAX,
} from '@/mcp-server/tools/observation-filters.js';
import { inlineText } from '@/mcp-server/tools/observation-record.js';
import { PLACE_MISS, recoverPlaceName } from '@/mcp-server/tools/place-name-recovery.js';
import { getINaturalistService } from '@/services/inaturalist/inaturalist-service.js';
import type { BoundingBox } from '@/services/inaturalist/types.js';

const PER_PAGE_MAX = SERVED_CAPS.findPlaces;
const submittedMax = clampLimits ? LIMIT_CAPS.submittedPlaceIds : LIMIT_CAPS.placeBatch;
const PlaceIds = z.array(
  z
    .object({ place_id: z.int().positive().describe('Requested place ID.') })
    .describe('One requested place without a returned record.'),
);

const PlaceSchema = z
  .object({
    id: z.number().describe('Place id — pass it as place_id to any area-scoped tool.'),
    name: z.string().nullable().describe('Place name as iNaturalist records it.'),
    display_name: z
      .string()
      .nullable()
      .describe('Place name with its administrative context, e.g. "Seattle CCD, US, WA".'),
    place_type: z
      .number()
      .nullable()
      .describe(
        'Raw place-type integer. iNaturalist publishes no code table for it, so no label is invented — display_name carries the meaning.',
      ),
    admin_level: z
      .number()
      .nullable()
      .describe(
        'Raw administrative level, often null. Published levels include -10 continent, 0 country, 10 state, 20 county, 30 town and 100 park.',
      ),
    bbox: z
      .object({
        swlat: z.number().describe('South-west corner latitude.'),
        swlng: z.number().describe('South-west corner longitude.'),
        nelat: z.number().describe('North-east corner latitude.'),
        nelng: z.number().describe('North-east corner longitude.'),
      })
      .nullable()
      .describe(
        'Corner pair computed from the place’s bounding polygon, ready to pass as a bounding box. Relayed as computed: a place crossing the antimeridian genuinely has a degenerate box upstream and it is not repaired here.',
      ),
    ancestor_place_ids: z
      .array(z.number())
      .describe('Containment chain, outermost first. Empty when upstream records none.'),
    location: z
      .object({
        lat: z.number().describe('Centre latitude.'),
        lng: z.number().describe('Centre longitude.'),
      })
      .nullable()
      .describe('Centre point of the place.'),
    slug: z.string().nullable().describe('URL slug. The place record publishes no URL of its own.'),
  })
  .describe('One place, with the bounding box and containment chain an area search needs.');

type PlaceOutput = z.infer<typeof PlaceSchema>;

export const inaturalistFindPlaces = tool('inaturalist_find_places', {
  description:
    'Choose one way to find places. Pass place_id to look up public containing IDs from observations, q to match a display-name prefix or all analyzed query terms within it, or all four of nelat, nelng, swlat and swlng for a map area. US and Canadian names can also match postal codes like OH or ON. Each result carries its bounding box, place type, and containment chain. Name and area searches serve at most 20 places per list.',
  annotations: { readOnlyHint: true, openWorldHint: true },

  input: z.object({
    place_id: z
      .array(z.int().positive().max(UPSTREAM_INT_MAX))
      .min(1)
      .max(submittedMax)
      .optional()
      .describe(
        `Submit 1 to ${submittedMax} IDs alone. The first ${LIMIT_CAPS.placeBatch} distinct IDs are attempted in order. per_page does not apply.`,
      ),
    q: blankAsUnset(z.string().min(1).max(100).optional()).describe(
      'Place text to search. Matches the beginning of the display name or all analyzed query terms within it. Spell out a US or Canadian region after a comma for additional matches using postal codes. Mutually exclusive with the bounding box.',
    ),
    nelat: z
      .number()
      .min(-90)
      .max(90)
      .optional()
      .describe(
        'North-east corner latitude of the map area, at or north of swlat. All four corners or none.',
      ),
    nelng: z
      .number()
      .min(-180)
      .max(180)
      .optional()
      .describe(
        'North-east corner longitude of the map area. All four corners or none. West of swlng is accepted: it describes a box crossing the antimeridian.',
      ),
    swlat: z
      .number()
      .min(-90)
      .max(90)
      .optional()
      .describe('South-west corner latitude of the map area. All four corners or none.'),
    swlng: z
      .number()
      .min(-180)
      .max(180)
      .optional()
      .describe('South-west corner longitude of the map area. All four corners or none.'),
    per_page: limitSchema(
      LIMIT_CAPS.findPlaces,
      10,
      'Maximum places per list, applied to name queries and to standard and community lists separately on map queries.',
      PER_PAGE_MAX,
    ),
  }),

  output: z.object({
    places: z
      .array(PlaceSchema)
      .optional()
      .describe('Name matches or resolved places in first-requested ID order.'),
    unresolved: PlaceIds.optional().describe(
      'Attempted IDs omitted by iNaturalist. Present on ID lookups.',
    ),
    deferred: PlaceIds.optional().describe('Unattempted IDs to retry. Present on ID lookups.'),
    standard: z
      .array(PlaceSchema)
      .optional()
      .describe(
        'Curated administrative places covering the area. Present on the bounding-box arm.',
      ),
    community: z
      .array(PlaceSchema)
      .optional()
      .describe('Member-created places covering the area. Present on the bounding-box arm.'),
  }),

  enrichment: {
    totalCount: z
      .number()
      .describe(
        'Distinct requested IDs, name matches (verified distinct rows for merged searches), or the returned standard plus community places on map queries.',
      ),
    truncated: z
      .boolean()
      .describe(
        'True for deferred IDs, remaining name matches, or a standard or community list that reached per_page.',
      ),
    shown: z.number().describe('How many places this response carries.'),
    cap: z
      .number()
      .describe(
        'The attempt limit for IDs, applied per_page on name queries, or twice the applied per_page on map queries where it bounds each list separately.',
      ),
    notice: z
      .string()
      .optional()
      .describe('Guidance when nothing matched, or when the page capped the result set.'),
  },

  errors: [
    {
      reason: 'invalid_geography',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Missing, conflicting or incomplete place selectors, or nelat south of swlat.',
      recovery:
        'Pass only place_id, q, or all four of nelat, nelng, swlat and swlng with nelat at or north of swlat.',
    },
    {
      reason: 'blank_query',
      code: JsonRpcErrorCode.ValidationError,
      when: 'q contains only whitespace characters.',
      recovery:
        'Pass a place name in q containing non-whitespace characters, or omit q and pass all four of nelat, nelng, swlat and swlng to list places covering a map area.',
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
    const { q, nelat, nelng, swlat, swlng } = input;
    const supplied = [nelat, nelng, swlat, swlng].filter((corner) => corner !== undefined).length;
    if (input.place_id) {
      if (q !== undefined || supplied > 0)
        throw ctx.fail('invalid_geography', 'Pass place_id without q or bounding-box corners.');
      const ids = [...new Set(input.place_id)];
      const cap = LIMIT_CAPS.placeBatch;
      const attempted = ids.slice(0, cap);
      const deferred = ids.slice(cap).map((place_id) => ({ place_id }));
      if (deferred.length) recordClamp(ids.length, cap, ctx, 'inaturalist_find_places', 'place_id');
      const results = await getINaturalistService().getPlaces(attempted, ctx);
      const byId = new Map(results.map((place) => [place.id, place]));
      const places: PlaceOutput[] = [];
      const unresolved: z.infer<typeof PlaceIds> = [];
      for (const place_id of attempted) {
        const place = byId.get(place_id);
        if (place) places.push(place);
        else unresolved.push({ place_id });
      }
      ctx.enrich.total(ids.length);
      ctx.enrich({ truncated: deferred.length > 0, shown: places.length, cap });
      if (deferred.length)
        ctx.enrich.notice(
          `Attempted the first ${cap} distinct IDs. Pass the deferred IDs as place_id in another call.`,
        );
      return { places, unresolved, deferred };
    }

    let target: { kind: 'name'; q: string } | { kind: 'bbox'; bbox: BoundingBox };
    if (q !== undefined) {
      if (supplied > 0) {
        throw ctx.fail(
          'invalid_geography',
          'A place-name query and a bounding box cannot be combined.',
        );
      }
      if (q.trim() === '') {
        throw ctx.fail('blank_query', 'q must contain at least one non-whitespace character.');
      }
      target = { kind: 'name', q };
    } else {
      if (
        nelat === undefined ||
        nelng === undefined ||
        swlat === undefined ||
        swlng === undefined
      ) {
        throw ctx.fail(
          'invalid_geography',
          `The bounding box is incomplete — ${supplied} of four corners were supplied, and no q was given.`,
        );
      }
      const boxProblem = checkBoundingBox({ nelat, swlat });
      if (boxProblem) {
        throw ctx.fail('invalid_geography', boxProblem);
      }
      target = { kind: 'bbox', bbox: { nelat, nelng, swlat, swlng } };
    }

    const service = getINaturalistService();
    const { applied: perPage, notice: clampNotice } = applyLimit(
      input.per_page,
      PER_PAGE_MAX,
      ctx,
      'inaturalist_find_places',
      'per_page',
    );
    const withClamp = (notice: string) => [clampNotice, notice].filter(Boolean).join(' ');

    if (target.kind === 'name') {
      ctx.log.info('Resolving a place name');
      const original = await service.autocompletePlaces(target.q, perPage, ctx);
      const { total, rows, incomplete, notice } = await recoverPlaceName(
        target.q,
        { rows: original.places, total: original.total },
        service,
        ctx,
        (place) => place,
      );
      const places = rows.slice(0, perPage);
      const nameNotice = (message?: string) =>
        [clampNotice, notice, message].filter(Boolean).join(' ');
      ctx.enrich.total(total);
      // The baseline disclosure rides every path — the enrichment block declares
      // these three as required, and `ctx.enrich.truncated` below overwrites them
      // when the upstream slice left further matches.
      ctx.enrich({ truncated: false, shown: places.length, cap: perPage });
      if (places.length === 0) {
        ctx.enrich.notice(
          nameNotice(
            HAS_ALPHANUMERIC.test(target.q)
              ? `No place matched that text. Try whole words or the beginning of the official display name, or pass a bounding box to list places covering a map area. ${PLACE_MISS}`
              : 'q contains no letters or numbers to match. Pass a place name containing letters or digits, or omit q and pass a four-corner bounding box (nelat, nelng, swlat, swlng) to list places covering a map area.',
          ),
        );
      } else if (incomplete || total > places.length) {
        ctx.enrich.truncated({
          shown: places.length,
          cap: perPage,
          guidance: nameNotice(
            perPage < PER_PAGE_MAX
              ? `More places may match. Raise per_page (max ${PER_PAGE_MAX}), or add a word to narrow the query. Upstream publishes no paging.`
              : 'More places may match, but upstream serves at most 20 and publishes no paging. Add a word to narrow the query, or pass a bounding box to explore a map area.',
          ),
        });
      } else if (notice || clampNotice) ctx.enrich.notice(nameNotice());
      return { places };
    }

    ctx.log.info('Listing places covering a map area');
    const { total, standard, community } = await service.nearbyPlaces(target.bbox, perPage, ctx);
    // per_page bounds each list on its own, so the response ceiling is twice
    // it, and only a list that reached per_page can have been cut.
    const shown = standard.length + community.length;
    const cap = perPage * 2;
    const filled = [
      ...(standard.length >= perPage ? ['standard'] : []),
      ...(community.length >= perPage ? ['community'] : []),
    ];
    ctx.enrich.total(total);
    ctx.enrich({ truncated: false, shown, cap });
    if (shown === 0) {
      ctx.enrich.notice(
        withClamp(
          'No place covers that box. Widen the corners, or resolve a named area with q instead.',
        ),
      );
    } else if (filled.length > 0) {
      const which =
        filled.length === 2
          ? `The standard and community lists each reached per_page ${perPage}`
          : `The ${filled[0]} list reached per_page ${perPage}`;
      ctx.enrich.truncated({
        shown,
        cap,
        guidance: withClamp(
          perPage < PER_PAGE_MAX
            ? `${which}, so more places may cover this area. Raise per_page (max ${PER_PAGE_MAX}) to list more.`
            : `${which}, so more places may cover this area. Use a narrower box to explore a smaller area.`,
        ),
      });
    } else if (clampNotice) ctx.enrich.notice(clampNotice);
    return { standard, community };
  },

  format: (result) => {
    const lines: string[] = [];
    if (result.places) lines.push(...renderPlaces(result.places));
    if (result.unresolved && result.deferred) {
      if (!result.places?.length) lines.push('No places resolved.');
      lines.push(
        `**Unresolved IDs:** ${result.unresolved.map((row) => row.place_id).join(', ') || 'none'}`,
        `**Deferred IDs:** ${result.deferred.map((row) => row.place_id).join(', ') || 'none'}`,
      );
    }
    if (result.standard) {
      lines.push('### Standard places');
      lines.push(...renderPlaces(result.standard));
    }
    if (result.community) {
      lines.push('### Community places');
      lines.push(...renderPlaces(result.community));
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});

function renderPlaces(places: readonly PlaceOutput[]): string[] {
  const lines: string[] = [];
  for (const place of places) {
    const heading = place.display_name ?? place.name;
    lines.push('', `## ${heading === null ? '*(name not published)*' : inlineText(heading)}`);
    lines.push(
      [
        `name ${inlineText(place.name ?? 'not published')}`,
        `id ${place.id}`,
        `slug ${inlineText(place.slug ?? 'none')}`,
        `place_type ${place.place_type ?? 'none'}`,
        `admin_level ${place.admin_level ?? 'none'}`,
      ].join(' · '),
    );
    lines.push(
      place.bbox
        ? `**Bounding box:** SW ${place.bbox.swlat}, ${place.bbox.swlng} → NE ${place.bbox.nelat}, ${place.bbox.nelng}`
        : '**Bounding box:** not published',
    );
    lines.push(
      place.location
        ? `**Centre:** ${place.location.lat}, ${place.location.lng}`
        : '**Centre:** not published',
    );
    lines.push(
      `**Contained by:** ${place.ancestor_place_ids.length ? place.ancestor_place_ids.join(' › ') : 'no containment chain recorded'}`,
    );
  }
  return lines;
}
