/**
 * @fileoverview Tests for the shared taxon document markdown renderer —
 * `renderTaxonDocument` — which must render on field presence alone, never by
 * branching on a `kind` the type doesn't even carry. Covers the full-record
 * render, a sparse/empty-arrays render, and the standalone section blocks a
 * `sections` selection returns one at a time.
 * @module tests/mcp-server/tools/taxon-document.test
 */

import { describe, expect, it } from 'vitest';
import {
  ConservationSchema,
  ConservationStatusSchema,
  renderTaxonDocument,
  TAXON_ALWAYS_KEEP,
  TAXON_SECTIONS,
  TAXON_SUMMARY_KEYS,
  TaxonDocumentSchema,
} from '@/mcp-server/tools/taxon-document.js';
import type { ConservationStatus } from '@/services/inaturalist/types.js';
import { projectedTaxonDocument } from '../../helpers/fixtures.js';
import { markdownNodes, markdownText } from '../../helpers/rendering-commonmark.js';

describe('literal taxon rendering', () => {
  it('preserves encyclopedia strings and each URL independently of scalar encoding', () => {
    const summary = '  <b>butterfly</b> &amp; *literal*\r\n\ntrailing\n';
    const url = 'https://example.test/a_(b)?q=&amp;';
    const doc = projectedTaxonDocument({
      common_name: '  <b>Monarch</b>\r\n# literal  ',
      encyclopedia: { wikipedia_summary: summary, wikipedia_url: url },
      conservation: {
        statuses: [
          {
            status: '[EN]',
            authority: 'A &amp; B',
            iucn: 30,
            iucn_code: 'VU',
            place: null,
            place_id: null,
            url,
          },
        ],
        global_status: null,
      },
    });
    const before = structuredClone(doc);
    const rendered = renderTaxonDocument(doc).join('\n');
    expect(markdownText(rendered)).toContain(summary);
    expect(markdownText(rendered)).toContain('  <b>Monarch</b>\r\n# literal  ');
    expect(
      markdownNodes(rendered)
        .filter((node) => node.type === 'link')
        .map((node) => node.destination),
    ).toEqual(expect.arrayContaining([url]));
    expect(markdownNodes(rendered).filter((node) => node.type === 'html_inline')).toEqual([]);
    expect(doc).toEqual(before);
  });
});

describe('section vocabulary', () => {
  it('names the six default sections and the opt-in names section', () => {
    expect(TAXON_SECTIONS).toEqual([
      'summary',
      'taxonomy',
      'children',
      'conservation',
      'photos',
      'encyclopedia',
      'names',
    ]);
  });

  it('always keeps id, name, and rank on any selection', () => {
    expect(TAXON_ALWAYS_KEEP).toEqual(['id', 'name', 'rank']);
  });

  it('summary keys are the flat document-root scalars, not any section object', () => {
    for (const key of TAXON_SUMMARY_KEYS) {
      expect(TAXON_SECTIONS as readonly string[]).not.toContain(key === 'id' ? 'nonexistent' : key);
    }
    expect(TAXON_SUMMARY_KEYS).toContain('id');
    expect(TAXON_SUMMARY_KEYS).toContain('vision');
  });
});

describe('renderTaxonDocument — full record', () => {
  const doc = projectedTaxonDocument();

  it('renders the heading with common name and scientific name', () => {
    expect(renderTaxonDocument(doc).join('\n')).toContain('## Monarch (Danaus plexippus)');
  });

  it('renders the root scalars on one pipe-separated line', () => {
    const text = renderTaxonDocument(doc).join('\n');
    expect(text).toContain('id 48662');
    expect(text).toContain('rank species');
    expect(text).toContain('rank_level 10');
    expect(text).toContain('iconic_taxon_name Insecta');
    expect(text).toContain('is_active true');
    expect(text).toContain('extinct false');
    expect(text).toContain('observations_count 250000');
    expect(text).toContain('listed_taxa_count 42');
    expect(text).toContain('vision true');
  });

  it('renders the taxonomy section as a rank path', () => {
    const text = renderTaxonDocument(doc).join('\n');
    expect(text).toContain('### Taxonomy');
    expect(text).toContain('kingdom Animalia (no common name, id 1)');
  });

  it('renders the children section as a list', () => {
    const text = renderTaxonDocument(doc).join('\n');
    expect(text).toContain('### Children');
    expect(text).toContain('taxon_id 100');
    expect(text).toContain('500 observations');
  });

  it('renders the conservation section with global status and per-listing entries', () => {
    const text = renderTaxonDocument(doc).join('\n');
    expect(text).toContain('### Conservation');
    expect(text).toContain('**Global status:** none published');
    expect(text).toContain('status Special Concern');
    expect(text).toContain('place Canada');
  });

  it('renders the photos section with short photo and large links', () => {
    const text = renderTaxonDocument(doc).join('\n');
    const largeUrl = 'https://static.inaturalist.org/photos/1/large.jpg';
    expect(text).toContain('### Photos');
    expect(text).toContain(`[large](<${largeUrl}>)`);
    expect(text.split(largeUrl)).toHaveLength(2);
    expect(markdownText(text)).toContain('Photo 1: medium · square · All rights reserved');
    expect(
      markdownNodes(text)
        .filter((node) => node.type === 'link')
        .map((node) => node.destination),
    ).toContain(largeUrl);
  });

  it('keeps large_url not published when absent and literal text when unlinkable', () => {
    const withoutLarge = projectedTaxonDocument({
      photos: [
        {
          square_url: 'https://static.inaturalist.org/photos/1/square.jpg',
          medium_url: 'https://static.inaturalist.org/photos/1/medium.jpg',
          attribution: null,
          license_code: null,
          open: false,
        },
      ],
    });
    expect(renderTaxonDocument(withoutLarge)).toContain('large_url not published');

    const unlinkable = projectedTaxonDocument({
      photos: [
        {
          square_url: 'https://static.inaturalist.org/photos/1/square.jpg',
          medium_url: 'https://static.inaturalist.org/photos/1/medium.jpg',
          large_url: 'javascript:alert(1)',
          attribution: null,
          license_code: null,
          open: false,
        },
        {
          square_url: 'https://static.inaturalist.org/photos/2/square.jpg',
          medium_url: 'https://static.inaturalist.org/photos/2/medium.jpg',
          large_url: 'https://example.test/large\r\n## Forged',
          attribution: null,
          license_code: null,
          open: false,
        },
      ],
    });
    const lines = renderTaxonDocument(unlinkable);
    const jsLine = lines.find((line) => line.includes('javascript:alert')) ?? '';
    expect(markdownText(jsLine)).toBe('large (javascript:alert(1))');
    expect(markdownNodes(jsLine).filter((node) => node.type === 'link')).toEqual([]);
    const newlineLine =
      lines.find((line) => line.startsWith('large (') && line.includes('Forged')) ?? '';
    expect(newlineLine.split(/\r\n|[\r\n]/)).toHaveLength(1);
    expect(markdownText(newlineLine)).toBe('large (https://example.test/large\r\n## Forged)');
  });

  it('renders the encyclopedia section as a blockquote plus the wikipedia_url', () => {
    const text = renderTaxonDocument(doc).join('\n');
    expect(text).toContain('### Encyclopedia');
    expect(markdownText(text)).toContain('The <b>monarch butterfly</b> is a milkweed butterfly.');
    expect(markdownText(text)).toContain(
      'wikipedia_url: https://en.wikipedia.org/wiki/Monarch_butterfly',
    );
    expect(markdownNodes(text).filter((node) => node.type === 'html_inline')).toEqual([]);
  });
});

describe('renderTaxonDocument — empty section arrays and null fields', () => {
  const sparse = projectedTaxonDocument({
    name: null,
    common_name: null,
    rank: null,
    rank_level: null,
    iconic_taxon_name: null,
    observations_count: null,
    listed_taxa_count: null,
    taxonomy: [],
    children: [],
    conservation: { statuses: [], global_status: null },
    photos: [],
    encyclopedia: { wikipedia_summary: null, wikipedia_url: null },
  });

  it('renders the unnamed-taxon placeholder when name and common_name are both absent', () => {
    expect(renderTaxonDocument(sparse).join('\n')).toContain('## *(taxon name not recorded)*');
  });

  it('renders "not recorded" / "not published" fallbacks for null scalars', () => {
    const text = renderTaxonDocument(sparse).join('\n');
    expect(text).toContain('rank not recorded');
    expect(text).toContain('rank_level not published');
    expect(text).toContain('iconic_taxon_name none assigned');
    expect(text).toContain('observations_count not published');
    expect(text).toContain('listed_taxa_count not published');
  });

  it('renders the empty-list placeholder for each empty section', () => {
    const text = renderTaxonDocument(sparse).join('\n');
    expect(text).toContain('_No ancestors published._');
    expect(text).toContain('_No child taxa published._');
    expect(text).toContain('_No listings published._');
    expect(text).toContain('_No gallery photos published._');
    expect(text).toContain('_No encyclopedia summary published._');
  });

  it('renders none-published for a missing global conservation status', () => {
    const text = renderTaxonDocument(sparse).join('\n');
    expect(text).toContain('**Global status:** none published');
    expect(text).not.toContain('none recorded');
  });
});

/**
 * Upstream assigns every listing an IUCN-equivalent level whatever its
 * authority. The decoded code rides beside the level on both surfaces, and an
 * off-scale or absent level says so rather than borrowing a neighbour's code.
 */
describe('renderTaxonDocument — iucn levels', () => {
  const listing = (iucn: number | null, iucn_code: ConservationStatus['iucn_code']) => ({
    status: 'S3N,S4B',
    authority: 'NatureServe',
    iucn,
    iucn_code,
    place: 'Washington, US',
    place_id: 46,
    url: null,
  });

  it('keeps unnamed places distinct from global listings', () => {
    const status = { ...listing(30, 'VU'), place: null, place_id: 29 };
    const text = renderTaxonDocument({
      conservation: { statuses: [status], global_status: status },
    }).join('\n');
    expect(text.match(/place_id 29/g)).toHaveLength(2);
    expect(text).not.toContain('place global');
  });

  it.each([
    [30, 'VU', 'iucn 30 (VU)'],
    [35, null, 'iucn 35 (off the published scale)'],
    [null, null, 'iucn not published'],
  ] as const)(
    'renders iucn %s with iucn_code %s on a listing and on the global status',
    (iucn, code, expected) => {
      const doc = projectedTaxonDocument({
        conservation: { statuses: [listing(iucn, code)], global_status: listing(iucn, code) },
      });
      const lines = renderTaxonDocument(doc);
      const listingLine = lines.find((line) => line.startsWith('- status S3N,S4B'));
      const globalLine = lines.find((line) => line.startsWith('**Global status:**'));
      for (const line of [listingLine, globalLine]) {
        expect(line).toBeDefined();
        expect(markdownText(line ?? '')).toContain(` · ${expected} · `);
        expect(markdownNodes(line ?? '').filter((node) => node.type === 'link')).toEqual([]);
      }
    },
  );

  it('describes the level scale, the decoded code, and the headline global status for callers', () => {
    const iucn = ConservationStatusSchema.shape.iucn.description ?? '';
    for (const pair of [
      '0 NE',
      '5 DD',
      '10 LC',
      '20 NT',
      '30 VU',
      '40 EN',
      '50 CR',
      '60 EW',
      '70 EX',
    ]) {
      expect(iucn).toContain(pair);
    }
    const code = ConservationStatusSchema.shape.iucn_code;
    expect(code.description).toContain('not an IUCN assessment');
    expect(code.description).toContain('status');
    expect(code.safeParse('VU').success).toBe(true);
    expect(code.safeParse(null).success).toBe(true);
    expect(code.safeParse('XX').success).toBe(false);
    const global = ConservationSchema.shape.global_status.description ?? '';
    expect(global).toContain('Least Concern');
    expect(global).toContain('statuses');
  });
});

describe('renderTaxonDocument — a single-section selection renders only that section', () => {
  it('renders only the photos block when the document carries just that key', () => {
    const doc = projectedTaxonDocument();
    const selection = { id: doc.id, name: doc.name, rank: doc.rank, photos: doc.photos };
    const text = renderTaxonDocument(selection).join('\n');

    expect(text).toContain('### Photos');
    expect(text).not.toContain('### Taxonomy');
    expect(text).not.toContain('### Children');
    expect(text).not.toContain('### Conservation');
    expect(text).not.toContain('### Encyclopedia');
  });

  it('renders nothing but the heading and scalar line for a summary-only selection', () => {
    const doc = projectedTaxonDocument();
    const summary = {
      id: doc.id,
      name: doc.name,
      rank: doc.rank,
      rank_level: doc.rank_level,
      common_name: doc.common_name,
      iconic_taxon_name: doc.iconic_taxon_name,
      is_active: doc.is_active,
      current_synonymous_taxon_ids: doc.current_synonymous_taxon_ids,
      extinct: doc.extinct,
      observations_count: doc.observations_count,
      listed_taxa_count: doc.listed_taxa_count,
      vision: doc.vision,
    };
    const lines = renderTaxonDocument(summary);

    expect(lines.some((line) => line.startsWith('## '))).toBe(true);
    expect(lines.some((line) => line.startsWith('### '))).toBe(false);
  });

  it('renders nothing at all for an empty (outline-arm) document', () => {
    expect(renderTaxonDocument({})).toEqual([]);
  });
});

/**
 * The heading and the scalar line render only the keys the response carries. A
 * selection that leaves out `summary` still keeps `id`, `name`, and `rank`, and
 * must not report the summary fields it never asked for as absent.
 */
describe('renderTaxonDocument — heading and scalar line follow the keys present', () => {
  const FULL_SCALAR_LINE =
    'id 48662 · name Danaus plexippus · common_name Monarch · rank species · rank_level 10 · iconic_taxon_name Insecta · is_active true · current_synonymous_taxon_ids not published · extinct false · observations_count 250000 · listed_taxa_count 42 · vision true';

  function summaryOf(doc: ReturnType<typeof projectedTaxonDocument>) {
    return {
      id: doc.id,
      name: doc.name,
      rank: doc.rank,
      rank_level: doc.rank_level,
      common_name: doc.common_name,
      iconic_taxon_name: doc.iconic_taxon_name,
      is_active: doc.is_active,
      current_synonymous_taxon_ids: doc.current_synonymous_taxon_ids,
      extinct: doc.extinct,
      observations_count: doc.observations_count,
      listed_taxa_count: doc.listed_taxa_count,
      vision: doc.vision,
    };
  }

  it('(a) no selection: the full heading and all twelve scalars', () => {
    const [heading, scalars] = renderTaxonDocument(projectedTaxonDocument());
    expect(heading).toBe('## Monarch (Danaus plexippus)');
    expect(scalars).toBe(FULL_SCALAR_LINE);
  });

  it('(b) a selection without summary carries no successor text', () => {
    const doc = projectedTaxonDocument({ is_active: false, current_synonymous_taxon_ids: [1] });
    const lines = renderTaxonDocument({ id: doc.id, name: doc.name, rank: doc.rank, children: [] });
    expect(lines.join('\n')).not.toContain('current_synonymous_taxon_ids');
  });

  it('(a) no selection: a genuinely null common name keeps its null-case text', () => {
    const [heading, scalars] = renderTaxonDocument(projectedTaxonDocument({ common_name: null }));
    expect(heading).toBe('## no common name (Danaus plexippus)');
    expect(scalars).toBe(
      FULL_SCALAR_LINE.replace('common_name Monarch', 'common_name no common name'),
    );
  });

  it('(b) a selection without summary: the scientific name alone, and only id, name, and rank', () => {
    const doc = projectedTaxonDocument();
    const [heading, scalars] = renderTaxonDocument({
      id: doc.id,
      name: doc.name,
      rank: doc.rank,
      photos: doc.photos,
    });
    expect(heading).toBe('## Danaus plexippus');
    expect(scalars).toBe('id 48662 · name Danaus plexippus · rank species');
  });

  it('(b) a selection without summary whose name is null keeps the unnamed-taxon placeholder', () => {
    const doc = projectedTaxonDocument();
    const [heading, scalars] = renderTaxonDocument({
      id: doc.id,
      name: null,
      rank: doc.rank,
      children: doc.children,
    });
    expect(heading).toBe('## *(taxon name not recorded)*');
    expect(scalars).toBe('id 48662 · name name not recorded · rank species');
  });

  it('(c) a selection including summary: the full heading and all twelve scalars', () => {
    const doc = projectedTaxonDocument();
    const [heading, scalars] = renderTaxonDocument({ ...summaryOf(doc), children: doc.children });
    expect(heading).toBe('## Monarch (Danaus plexippus)');
    expect(scalars).toBe(FULL_SCALAR_LINE);
  });
});

/**
 * After a taxonomic change the old id is inactive and its successors are what
 * a caller should pass on. 21373 (Bufo bufo) split into two; 1522336 records
 * none; an active taxon carries null.
 */
describe('renderTaxonDocument — successors of an inactive taxon', () => {
  it.each([
    [
      'a split',
      false,
      [134693, 326296],
      'is_active false · current_synonymous_taxon_ids 134693, 326296 (pass one as taxon_id for the current taxon)',
    ],
    [
      'no recorded successor',
      false,
      [],
      'is_active false · current_synonymous_taxon_ids none recorded · ',
    ],
    [
      'an active taxon',
      true,
      null,
      'is_active true · current_synonymous_taxon_ids not published · ',
    ],
  ])('renders %s beside the inactive status', (_label, isActive, successors, expected) => {
    const [, scalars] = renderTaxonDocument(
      projectedTaxonDocument({ is_active: isActive, current_synonymous_taxon_ids: successors }),
    );
    expect(markdownText(scalars ?? '')).toContain(expected);
    if (successors?.length !== 2) expect(scalars).not.toContain('pass one as taxon_id');
  });

  it('describes the successor ids with the same pointer the render carries', () => {
    const description = TaxonDocumentSchema.shape.current_synonymous_taxon_ids.description ?? '';
    expect(description).toContain('pass one as taxon_id');
    expect(TAXON_SUMMARY_KEYS).toContain('current_synonymous_taxon_ids');
    const field = TaxonDocumentSchema.shape.current_synonymous_taxon_ids;
    expect(field.safeParse(null).success).toBe(true);
    expect(field.safeParse([]).success).toBe(true);
    expect(field.safeParse([134693, 326296]).success).toBe(true);
  });
});

/**
 * Conservation status text, authority names, and community-editable common
 * names are third-party strings rendered inline. A line break inside one ends
 * its line and lets the remainder read as structure this renderer never
 * emitted.
 */
describe('line breaks in taxon text cannot forge markdown structure', () => {
  const FORGERY = '## Forged heading';

  const forgedLines = (lines: readonly string[]): string[] =>
    lines
      .join('\n')
      .split(/\r\n|[\r\n]/)
      .filter((line) => line.startsWith(FORGERY));

  it('does not let a common name break out of the document heading', () => {
    const doc = projectedTaxonDocument({ common_name: `Monarch\n${FORGERY}` });
    expect(forgedLines(renderTaxonDocument(doc))).toEqual([]);
  });

  it('does not let a conservation authority break out of its listing line', () => {
    const doc = projectedTaxonDocument({
      conservation: {
        statuses: [
          {
            status: `Special Concern\r${FORGERY}`,
            authority: `Some Authority\n${FORGERY}`,
            iucn: 30,
            iucn_code: 'VU',
            place: null,
            place_id: null,
            url: null,
          },
        ],
        global_status: null,
      },
    });
    expect(forgedLines(renderTaxonDocument(doc))).toEqual([]);
  });

  it('does not let an ancestor or child name break out of its line', () => {
    const doc = projectedTaxonDocument({
      taxonomy: [{ id: 1, name: `Animalia\n${FORGERY}`, rank: 'kingdom', common_name: null }],
      children: [
        {
          id: 2,
          name: `Danaus\n${FORGERY}`,
          rank: 'genus',
          common_name: null,
          observations_count: 5,
        },
      ],
    });
    expect(forgedLines(renderTaxonDocument(doc))).toEqual([]);
  });

  it('keeps the encyclopedia summary quoted across a bare CR', () => {
    const doc = projectedTaxonDocument({
      encyclopedia: {
        wikipedia_summary: `A butterfly.\r${FORGERY}`,
        wikipedia_url: `https://example.test\n${FORGERY}`,
      },
    });
    const lines = renderTaxonDocument(doc);
    expect(markdownText(lines.join('\n'))).toContain(`A butterfly.\r${FORGERY}`);
    expect(forgedLines(lines)).toEqual([]);
  });
});

describe('renderTaxonDocument — children paging metadata', () => {
  it('renders children_total, shown count, and next_children_offset when provided', () => {
    const doc = projectedTaxonDocument();
    const text = renderTaxonDocument({
      ...doc,
      children_total: 1341,
      next_children_offset: 20,
    }).join('\n');
    expect(text).toContain('### Children');
    expect(text).toContain('children_total 1341 · shown 1 · next_children_offset 20');
    expect(text).toContain('taxon_id 100');
  });

  it('renders next_children_offset null on the final page', () => {
    const doc = projectedTaxonDocument();
    const text = renderTaxonDocument({
      ...doc,
      children_total: 1,
      next_children_offset: null,
    }).join('\n');
    expect(text).toContain('children_total 1 · shown 1 · next_children_offset null');
  });

  it('keeps _No child taxa published._ when children_total is 0', () => {
    const doc = projectedTaxonDocument({ children: [] });
    const text = renderTaxonDocument({
      ...doc,
      children_total: 0,
      next_children_offset: null,
    }).join('\n');
    expect(text).toContain('children_total 0 · shown 0 · next_children_offset null');
    expect(text).toContain('_No child taxa published._');
  });

  it.each([
    [1341, '1341 published child taxa'],
    [1, '1 published child taxon'],
  ] as const)(
    'renders a past-end indicator instead of _No child taxa published._ when children is empty and children_total is %i',
    (total, expectedPhrase) => {
      const doc = projectedTaxonDocument({ children: [] });
      const text = renderTaxonDocument({
        ...doc,
        children_total: total,
        next_children_offset: null,
      }).join('\n');
      expect(text).toContain(`children_total ${total} · shown 0 · next_children_offset null`);
      expect(text).toContain(
        `_No children in this slice (children_offset is past the end of ${expectedPhrase})._`,
      );
      expect(text).not.toContain('_No child taxa published._');
    },
  );

  it('keeps TaxonDocumentSchema free of tool-only children paging fields', () => {
    expect('children_total' in TaxonDocumentSchema.shape).toBe(false);
    expect('next_children_offset' in TaxonDocumentSchema.shape).toBe(false);
  });
});
