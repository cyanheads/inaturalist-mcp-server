/** @fileoverview Recognize annotated scientific names without rewriting ordinary search text. */
const rankMarkers = new Set(['var.', 'subsp.', 'ssp.', 'f.', 'var', 'subsp', 'ssp']);
const particles = new Set(['de', 'da', 'van', 'von', 'ex', 'et', 'al.']);
const qualifier = new Map([
  ['cf.', 'The identification is uncertain (cf.).'],
  ['aff.', 'The name after aff. is a comparison taxon, not a confirmed identification.'],
  ['nr.', 'The name after nr. is a comparison taxon, not a confirmed identification.'],
]);

const genusToken = /^\p{Lu}[\p{Ll}-]+$/u;
const epithet = /^[\p{Ll}\d-]+$/u;
const initial = /^\p{Lu}\.$/u;

/** Only a genus request bypasses literal autocomplete. Other rewrites require a miss. */
export function scientificName(q: string) {
  const [genus, ...words] = q.trim().split(/\s+/u);
  const first = words[0];
  if (!genus || !genusToken.test(genus) || !first) return;
  const lastYear = words.findLastIndex((word) => /^\d{4}[a-z]?$/u.test(word));
  if (
    /^spp?\.?$/iu.test(first) ||
    initial.test(first) ||
    (genusToken.test(first.replace(/,$/u, '')) && lastYear > 0)
  ) {
    return { q: genus, genus: true, explicit: /^spp?\.$/iu.test(first), warning: undefined };
  }
  const clean = [genus];
  let warning: string | undefined;
  let changed = false;
  let hasEpithet = false;
  let inAuthor = false;
  let bareAuthor = false;
  const lastRank = words.findLastIndex((word) => rankMarkers.has(word));
  const lastClose = words.findLastIndex((word) => word.endsWith(')'));
  for (const [index, word] of words.entries()) {
    if (!hasEpithet && (/^\(\p{Lu}[\p{Ll}-]+\)$/u.test(word) || word === '×' || word === 'x')) {
      clean.push(word);
      continue;
    }
    const note = qualifier.get(word);
    if (note || (hasEpithet && rankMarkers.has(word))) {
      inAuthor = false;
      warning = note ?? warning;
      changed = true;
      continue;
    }
    if (inAuthor) continue;
    const isEpithet = epithet.test(word);
    const particle = particles.has(word);
    if (hasEpithet && (particle || !isEpithet)) {
      // A species author can precede a variety or subspecies and its own author.
      if (genusToken.test(word) && index === words.length - 1) bareAuthor = true;
      else if (
        !particle &&
        !(word.startsWith('(') && lastClose >= index) &&
        !/^\p{Lu}[\p{L}.&-]*\.$/u.test(word) &&
        !(genusToken.test(word) && lastRank > index) &&
        !(/^\p{Lu}/u.test(word) && lastYear > index)
      )
        return;
      changed = true;
      inAuthor = true;
      continue;
    }
    if (!isEpithet || !/\p{Ll}/u.test(word)) return;
    clean.push(word);
    hasEpithet = true;
  }
  if (hasEpithet && changed) return { q: clean.join(' '), genus: false, warning, bareAuthor };
  return;
}
