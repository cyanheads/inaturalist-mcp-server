/** @fileoverview Name parsing boundaries and linear-time member description conversion. */
import { describe, expect, it } from 'vitest';
import { blockquote, inlineText } from '@/mcp-server/tools/observation-record.js';
import { placeVariants } from '@/mcp-server/tools/place-name-recovery.js';
import { scientificName } from '@/mcp-server/tools/scientific-name.js';
import { projectDescription } from '@/services/inaturalist/project-description.js';

describe('postal lookup', () => {
  it.each([
    ['Franklin County Ohio', 'Franklin County, US, OH', 31],
    ['Atlanta, Georgia, United States', 'Atlanta, US, GA', 23],
    ['Ohio, United States', 'Ohio, US', 1],
    ['Ohio, USA', 'Ohio, US', 1],
    ['Ontario, Canada', 'Ontario, CA', 6712],
    ['London, Ontario', 'London, CA, ON', 6883],
    ['Charleston West Virginia', 'Charleston, US, WV', 33],
    ['Victoria, California', 'Victoria, US, CA', 14],
    ['Victoria, British Columbia', 'Victoria, CA, BC', 7085],
    ['Montréal, Québec', 'Montréal, CA, QC', 13336],
    ['Washington, DC', 'Washington, US, DC', 5],
    ['Charlottetown Prince Edward Island', 'Charlottetown, CA, PE', 9116],
    ['Saint Croix County', 'St. Croix County', undefined],
    ['St. Paul', 'Saint Paul', undefined],
    ['Ft. Lauderdale', 'Fort Lauderdale', undefined],
    ['Mount Rainier', 'Mt. Rainier', undefined],
    ['Mt. Rainier National Park', 'Mount Rainier National Park', undefined],
  ] as const)('finds %s', (q, text, id) => {
    expect(placeVariants(q, true)[0]).toMatchObject({ q: text, id });
  });
  it.each([
    'California',
    'Ohio',
    'West Virginia',
    'Paris, France',
    'Franklin County, OH',
    'London, England',
    '!!!',
  ])('does not change %s', (q) => {
    expect(placeVariants(q, true)).toEqual([]);
  });
  it('requires a miss to swap words or infer a missing comma', () => {
    expect(placeVariants('Franklin County Ohio', false)).toEqual([]);
    expect(placeVariants('Fort Worth', false)).toEqual([]);
    expect(placeVariants('Mt. Rainier, Washington', true)).toEqual([
      { q: 'Mt. Rainier, US, WA', base: 'Mt. Rainier', id: 46 },
      { q: 'Mount Rainier, US, WA', base: 'Mount Rainier', id: 46 },
    ]);
  });
});

describe('annotated names', () => {
  it.each([
    ['Quercus L.', 'Quercus'],
    ['Quercus spp.', 'Quercus'],
    ['Bombus sp', 'Bombus'],
    ['Salix spp', 'Salix'],
    ['Carex sp. A', 'Carex'],
    ['Carex sp. nov.', 'Carex'],
    ['Bombus Latreille, 1802', 'Bombus'],
    ['Quercus alba L.', 'Quercus alba'],
    ['Bombus affinis Cresson, 1863', 'Bombus affinis'],
    ['Trillium grandiflorum (Michx.) Salisb.', 'Trillium grandiflorum'],
    ['Pinus contorta var. latifolia Engelm. ex S.Watson', 'Pinus contorta latifolia'],
    ['Acer saccharum subsp. nigrum', 'Acer saccharum nigrum'],
    ['Acer saccharum ssp. nigrum', 'Acer saccharum nigrum'],
    ['Trillium grandiflorum f. roseum', 'Trillium grandiflorum roseum'],
    ['Quercus × alvordiana L.', 'Quercus × alvordiana'],
    ['Bombus (Bombus) affinis Cresson, 1863', 'Bombus (Bombus) affinis'],
    ['Polygonia c-album L.', 'Polygonia c-album'],
    ['Adalia 2-punctata L.', 'Adalia 2-punctata'],
    ['Bombus cf. affinis', 'Bombus affinis'],
    ['Bombus aff. affinis', 'Bombus affinis'],
    ['Bombus nr. affinis', 'Bombus affinis'],
  ])('interprets %s', (q, clean) => expect(scientificName(q)?.q).toBe(clean));
  it.each([
    'Virginia Creeper.',
    'Douglas Fir.',
    'Blue Jay',
    'Coopers hawk',
    'Danaus plexipus',
    'Quercus x alvordiana',
    'Bombus (Bombus) affinis',
    '!!!',
    '48662',
    'Quercus alba',
  ])('preserves %s', (q) => expect(scientificName(q)).toBeUndefined());
});

describe('description rendering', () => {
  it('decodes once, preserves anchor destinations and never interprets member text as markup', () => {
    expect(
      projectDescription(
        '<p>Birds &amp; bees</p><STYLE>bad</STYLE><script>bad</script><div>&lt;a&gt; <a HREF="/help?a=1&amp;b=2"><b>Help</b></a><br>&#x1f41d;</div>',
      ),
    ).toBe('Birds & bees\n<a> Help (/help?a=1&b=2)\n🐝');
    expect(projectDescription('<a href="https://example.test">Open')).toBe(
      'Open (https://example.test)',
    );
    expect(projectDescription('a\nb &amp;lt;')).toBe('a\nb &lt;');
  });
  const shapes = [
    (n: number) => `Acer alba ${'L. var. a '.repeat(n / 10)}`,
    (n: number) => '1'.repeat(n),
    (n: number) => '<a'.repeat(n / 2),
    (n: number) => '<a>'.repeat(Math.floor(n / 3)),
    (n: number) => '<a href="'.concat('&amp;'.repeat(n / 5)),
    (n: number) => `${'§1 x'.repeat(n / 4)}\ny`,
    (n: number) => '  \r\n'.repeat(n / 4),
    (n: number) => '<!--'.repeat(n / 4),
  ];
  function cost(text: string, runs: number) {
    const start = process.threadCpuUsage();
    for (let index = 0; index < runs; index++) {
      const output = projectDescription(text);
      inlineText(output);
      blockquote(output);
      placeVariants(text, true);
      scientificName(text);
    }
    const cpu = process.threadCpuUsage(start);
    return (cpu.user + cpu.system) / runs;
  }
  it.each(shapes.map((shape, index) => ({ shape, index })))(
    'bounds scanner CPU across 64× growth, shape $index',
    ({ shape }) => {
      const small = shape(5000);
      cost(small, 3);
      for (let n = 10000; n <= 320000; n *= 2) {
        const large = shape(n);
        let ratio = Number.POSITIVE_INFINITY;
        for (let run = 0; run < 3; run++) {
          const baseline = cost(small, 5);
          const elapsed = cost(large, 1);
          expect(elapsed).toBeLessThan(2000000);
          ratio = Math.min(ratio, elapsed / Math.max(baseline, 1));
        }
        if (n === 320000) expect(ratio).toBeLessThan(256);
      }
    },
    0,
  );
});
