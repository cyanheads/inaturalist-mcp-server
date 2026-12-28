/**
 * @fileoverview Tests for the pure upstream-to-domain projection functions —
 * coordinate parsing, bounding-box reduction, photo/licence derivation,
 * annotation decoding, and the observation/place/taxon projections.
 * @module tests/services/inaturalist/projections.test
 */

import { describe, expect, it } from 'vitest';
import {
  bboxFromPolygon,
  buildControlledTermIndex,
  decodeAnnotations,
  parseLocation,
  projectAnnotationSeries,
  projectControlledTerm,
  projectObservation,
  projectObservedUsage,
  projectPhoto,
  projectPlace,
  projectTaxonRecord,
  projectTaxonSummary,
  THREAD_ENTRY_BUDGET,
  THREAD_ENTRY_FLOOR,
  threadCap,
} from '@/services/inaturalist/projections.js';
import {
  openPhoto,
  rawAnnotation,
  rawBoundingBoxPolygon,
  rawComment,
  rawControlledTerm,
  rawIdentification,
  rawObservation,
  rawObservationField,
  rawPhoto,
  rawPlace,
  rawPopularFieldValue,
  rawSound,
  rawTaxon,
} from '../../helpers/fixtures.js';

describe('parseLocation', () => {
  it('splits the "lat,lng" string, pairing it with the accuracy radius', () => {
    expect(parseLocation('47.6062,-122.3321', 15)).toEqual({
      lat: 47.6062,
      lng: -122.3321,
      accuracy_m: 15,
    });
  });

  it('returns null when the observation carries no public coordinate', () => {
    expect(parseLocation(undefined, 15)).toBeNull();
    expect(parseLocation(null, 15)).toBeNull();
  });

  it('reports null accuracy when upstream omits it, rather than fabricating a value', () => {
    expect(parseLocation('1,2', undefined)).toEqual({ lat: 1, lng: 2, accuracy_m: null });
    expect(parseLocation('1,2', null)).toEqual({ lat: 1, lng: 2, accuracy_m: null });
  });

  it('returns null for a malformed location string rather than throwing', () => {
    expect(parseLocation('not-a-coordinate', 1)).toBeNull();
    expect(parseLocation('1,2,3', 1)).toBeNull();
    expect(parseLocation('1', 1)).toBeNull();
    expect(parseLocation('abc,def', 1)).toBeNull();
  });

  it('still reports the (unresolved) coordinate and its wide accuracy radius on an obscured record', () => {
    // obscured is surfaced by the caller, never resolved here — parseLocation
    // reads whatever upstream published on `location`/`public_positional_accuracy`.
    expect(parseLocation('47.6,-122.3', 26_839)).toEqual({
      lat: 47.6,
      lng: -122.3,
      accuracy_m: 26_839,
    });
  });
});

describe('bboxFromPolygon', () => {
  it('reduces a rectangular polygon ring to its corner pair by min/max', () => {
    expect(bboxFromPolygon(rawBoundingBoxPolygon())).toEqual({
      swlat: 47.5,
      swlng: -122.4,
      nelat: 47.7,
      nelng: -122.2,
    });
  });

  it('returns null when coordinates are missing or the wrong shape', () => {
    expect(bboxFromPolygon(undefined)).toBeNull();
    expect(bboxFromPolygon(null)).toBeNull();
    expect(bboxFromPolygon({ type: 'Polygon', coordinates: undefined })).toBeNull();
    expect(bboxFromPolygon({ type: 'Polygon', coordinates: 'not-an-array' })).toBeNull();
  });

  it('relays a degenerate box exactly as computed, without repair', () => {
    // The design log records a real upstream example: a place record whose
    // bounding polygon reduces to a near-zero-width sliver once the naive
    // min/max is taken. The function still computes the min/max faithfully —
    // "degenerate" describes the upstream geometry, not a bug in the reduction.
    const degenerate = rawBoundingBoxPolygon({
      coordinates: [
        [
          [0.0132, 10],
          [-0.0033, 10],
          [-0.0033, 20],
          [0.0132, 20],
          [0.0132, 10],
        ],
      ],
    });
    expect(bboxFromPolygon(degenerate)).toEqual({
      swlat: 10,
      swlng: -0.0033,
      nelat: 20,
      nelng: 0.0132,
    });
  });

  it('does not unwrap a MultiPolygon’s extra nesting level, so it returns null', () => {
    // A MultiPolygon nests one level deeper than a Polygon (polygons -> rings
    // -> points). bboxFromPolygon only unwraps rings -> points, so every
    // "point" it sees at the outer level is itself a ring array rather than a
    // [lng, lat] pair, and none of them passes the numeric-pair check. Not a
    // documented input shape for bounding_box_geojson (upstream always
    // returns a rectangular Polygon for it), so this is a robustness note
    // rather than a contract violation — flagged here in case a future
    // caller ever feeds this function a full geometry_geojson value instead.
    const multiPolygon = {
      type: 'MultiPolygon',
      coordinates: [
        [
          [
            [-122.4, 47.5],
            [-122.2, 47.5],
            [-122.2, 47.7],
            [-122.4, 47.7],
          ],
        ],
      ],
    };
    expect(bboxFromPolygon(multiPolygon)).toBeNull();
  });
});

describe('projectPhoto', () => {
  it('returns null for an absent photo', () => {
    expect(projectPhoto(undefined)).toBeNull();
    expect(projectPhoto(null)).toBeNull();
  });

  it('derives medium_url by substituting the size segment when upstream supplies none', () => {
    const photo = projectPhoto(
      rawPhoto({
        square_url: 'https://static.inaturalist.org/photos/1/square.jpg',
        medium_url: null,
      }),
    );
    expect(photo?.medium_url).toBe('https://static.inaturalist.org/photos/1/medium.jpg');
  });

  it('uses the upstream medium_url when supplied instead of deriving one', () => {
    const photo = projectPhoto(
      rawPhoto({
        square_url: 'https://static.inaturalist.org/photos/1/square.jpg',
        medium_url: 'https://static.inaturalist.org/photos/1/medium.jpg?variant=explicit',
      }),
    );
    expect(photo?.medium_url).toBe(
      'https://static.inaturalist.org/photos/1/medium.jpg?variant=explicit',
    );
  });

  it('omits medium_url rather than guessing when the path segment does not match a known size', () => {
    const photo = projectPhoto(
      rawPhoto({
        square_url: 'https://static.inaturalist.org/photos/1/cover.jpg',
        medium_url: null,
      }),
    );
    expect(photo?.medium_url).toBeUndefined();
  });

  it('derives open: true only for the S3 open-data host', () => {
    expect(projectPhoto(openPhoto())?.open).toBe(true);
  });

  it('derives open: false for the static.inaturalist.org host', () => {
    expect(projectPhoto(rawPhoto())?.open).toBe(false);
  });

  it('derives open: false for a host it does not recognize, never treating it as evidence of an open licence', () => {
    const photo = projectPhoto(
      rawPhoto({ square_url: 'https://cdn.some-other-host.example/photos/1/square.jpg' }),
    );
    expect(photo?.open).toBe(false);
  });

  it('relays a null license_code and attribution verbatim, never coercing them', () => {
    const photo = projectPhoto(rawPhoto({ license_code: null, attribution: null }));
    expect(photo).toMatchObject({ license_code: null, attribution: null });
  });

  it('falls back to url when square_url is absent', () => {
    const photo = projectPhoto({ url: 'https://static.inaturalist.org/photos/1/square.jpg' });
    expect(photo?.square_url).toBe('https://static.inaturalist.org/photos/1/square.jpg');
  });
});

describe('buildControlledTermIndex / decodeAnnotations', () => {
  it('decodes an annotation pair present in the cached vocabulary', () => {
    const index = buildControlledTermIndex([projectControlledTerm(rawControlledTerm())]);
    const [decoded] = decodeAnnotations(
      [rawAnnotation({ controlled_attribute_id: 1, controlled_value_id: 6 })],
      index,
    );
    expect(decoded).toEqual({
      attribute: 'Life Stage',
      value: 'Larva',
      attribute_id: 1,
      value_id: 6,
      by: 'the_insect_cabinet',
      vote_score: null,
    });
  });

  it('emits null labels for an id pair the vocabulary does not carry, never fabricating one', () => {
    const index = buildControlledTermIndex([projectControlledTerm(rawControlledTerm())]);
    const [decoded] = decodeAnnotations(
      [rawAnnotation({ controlled_attribute_id: 999, controlled_value_id: 999 })],
      index,
    );
    expect(decoded).toEqual({
      attribute: null,
      value: null,
      attribute_id: 999,
      value_id: 999,
      by: 'the_insect_cabinet',
      vote_score: null,
    });
  });

  it('emits null labels with no vocabulary index at all rather than throwing', () => {
    const [decoded] = decodeAnnotations([rawAnnotation()], undefined);
    expect(decoded?.attribute).toBeNull();
    expect(decoded?.value).toBeNull();
  });

  it('drops an annotation missing either id', () => {
    expect(decodeAnnotations([{ user: { login: 'x' } }], undefined)).toEqual([]);
  });

  it('returns an empty array for an absent annotations list', () => {
    expect(decodeAnnotations(undefined, undefined)).toEqual([]);
    expect(decodeAnnotations(null, undefined)).toEqual([]);
  });
});

describe('projectTaxonSummary / projectTaxonRecord', () => {
  it('projects the five-field summary', () => {
    expect(projectTaxonSummary(rawTaxon())).toEqual({
      id: 48662,
      name: 'Danaus plexippus',
      rank: 'species',
      common_name: 'Monarch',
      iconic_taxon_name: 'Insecta',
    });
  });

  it('returns null when the raw taxon carries no numeric id', () => {
    expect(projectTaxonSummary(undefined)).toBeNull();
    expect(projectTaxonSummary({})).toBeNull();
  });

  it('projects a sparse taxon without fabricating the optional fields', () => {
    const record = projectTaxonRecord({ id: 1, name: 'Bare species' });
    expect(record).toEqual({
      id: 1,
      name: 'Bare species',
      rank: null,
      common_name: null,
      iconic_taxon_name: null,
    });
    expect(record).not.toHaveProperty('rank_level');
    expect(record).not.toHaveProperty('observations_count');
    expect(record).not.toHaveProperty('photo');
  });

  it('carries rank_level, observations_count, and photo when upstream supplies them', () => {
    const record = projectTaxonRecord(rawTaxon());
    expect(record).toMatchObject({ rank_level: 10, observations_count: 250_000 });
    expect(record?.photo).not.toBeNull();
  });
});

describe('projectObservation', () => {
  it('never treats malformed votes as disagreement or an explicit empty list', () => {
    const incomplete = [{ metric: 'date', agree: null }, { agree: false }];
    const detail = { detail: true };
    expect(projectObservation({ quality_metrics: incomplete }, detail).quality_metrics).toBeNull();
    const vote = { metric: '__proto__', agree: false, user_id: 19 };
    expect(
      projectObservation({ quality_metrics: [...incomplete, vote] }, detail).quality_metrics,
    ).toEqual([{ metric: '__proto__', agree: 0, disagree: 1 }]);
  });

  it('relays creation and update timestamps verbatim on search and detail records', () => {
    const timestamps = {
      created_at: '2026-10-31T18:21:59-07:00',
      updated_at: '2026-10-31T21:14:43-07:00',
    };
    for (const detail of [false, true]) {
      expect(projectObservation({ ...rawObservation(), ...timestamps }, { detail })).toMatchObject(
        timestamps,
      );
    }
  });

  it('relays omitted and explicit-null observation timestamps as null keys', () => {
    for (const raw of [{ id: 1 }, { id: 1, created_at: null, updated_at: null }]) {
      for (const detail of [false, true]) {
        expect(projectObservation(raw, { detail })).toMatchObject({
          created_at: null,
          updated_at: null,
        });
      }
    }
  });

  it('relays outlinks verbatim and in upstream order on search and detail records', () => {
    const outlinks = [
      { source: 'GloBI', url: 'http://www.globalbioticinteractions.org/?a=1&b=2' },
      { source: 'GBIF', url: 'http://www.gbif.org/occurrence/2006102216' },
    ];
    for (const detail of [false, true]) {
      const observation = projectObservation(rawObservation({ outlinks }), { detail });
      expect(observation.outlinks).toEqual(outlinks);
    }
  });

  it('relays an empty outlinks array as [], and omits the field when upstream sent no key', () => {
    expect(projectObservation(rawObservation({ outlinks: [] })).outlinks).toEqual([]);
    const { outlinks: _omitted, ...withoutKey } = rawObservation();
    for (const detail of [false, true]) {
      expect(projectObservation(withoutKey, { detail })).not.toHaveProperty('outlinks');
    }
    expect(projectObservation({ id: 1, outlinks: null })).not.toHaveProperty('outlinks');
  });

  it('keeps an outlink whose source or url upstream left out, as null rather than dropping it', () => {
    expect(
      projectObservation(
        rawObservation({ outlinks: [{ source: 'EDDMapS' }, { url: 'https://x.test/' }] }),
      ).outlinks,
    ).toEqual([
      { source: 'EDDMapS', url: null },
      { source: null, url: 'https://x.test/' },
    ]);
  });

  it('preserves observation dates independently of detail projection', () => {
    for (const detail of [false, true]) {
      expect(projectObservation(rawObservation(), { detail })).toMatchObject({
        observed_on: '2026-06-01',
        observed_at: '2026-06-01T10:00:00-07:00',
      });
    }
  });

  it('projects the default record with no expansion arrays present', () => {
    const observation = projectObservation(rawObservation());
    expect(observation).toMatchObject({
      id: 401617560,
      uuid: 'abc-uuid-1',
      url: 'https://www.inaturalist.org/observations/401617560',
      observed_on: '2026-06-01',
      quality_grade: 'research',
      obscured: false,
      captive: false,
      photo_count: 1,
      sound_count: 0,
      observer: 'observer_one',
    });
    expect(observation.photos).toBeUndefined();
    expect(observation.annotations).toBeUndefined();
    expect(observation.sounds).toBeUndefined();
    expect(observation.identifications).toBeUndefined();
    expect(observation.comments).toBeUndefined();
    expect(observation.community_taxon).toBeUndefined();
    expect(observation.identification_disagreements_count).toBeUndefined();
  });

  it('projects an unidentified, sparse observation without fabricating facts', () => {
    const observation = projectObservation({
      id: 2,
      taxon: null,
      photos: [],
      sounds: [],
      location: null,
    });
    expect(observation.taxon).toBeNull();
    expect(observation.coordinate).toBeNull();
    expect(observation.photo).toBeNull();
    expect(observation.photo_count).toBe(0);
    expect(observation.uuid).toBeNull();
    expect(observation.license_code).toBeNull();
    expect(observation.community_taxon_id).toBeNull();
  });

  it('expands photos only when "photos" is included', () => {
    const withPhotos = projectObservation(rawObservation({ photos: [rawPhoto(), openPhoto()] }), {
      include: new Set(['photos']),
    });
    expect(withPhotos.photos).toHaveLength(2);
    expect(withPhotos.photos?.[1]?.open).toBe(true);

    const withoutPhotos = projectObservation(rawObservation({ photos: [rawPhoto(), openPhoto()] }));
    expect(withoutPhotos.photos).toBeUndefined();
  });

  it('decodes annotations against the cached vocabulary when "annotations" is included', () => {
    const index = buildControlledTermIndex([projectControlledTerm(rawControlledTerm())]);
    const observation = projectObservation(rawObservation(), {
      include: new Set(['annotations']),
      terms: index,
    });
    expect(observation.annotations).toEqual([
      {
        attribute: 'Life Stage',
        value: 'Larva',
        attribute_id: 1,
        value_id: 6,
        by: 'the_insect_cabinet',
        vote_score: null,
      },
    ]);
  });

  it('expands sounds only when "sounds" is included', () => {
    const observation = projectObservation(rawObservation({ sounds: [rawSound()] }), {
      include: new Set(['sounds']),
    });
    expect(observation.sounds).toEqual([
      {
        url: 'https://static.inaturalist.org/sounds/1.mp3',
        attribution: '(c) fieldrecorder, some rights reserved (CC BY-NC)',
        license_code: 'cc-by-nc',
      },
    ]);
  });

  it('projects an agreeing, current identification', () => {
    const observation = projectObservation(
      rawObservation({
        identifications: [
          rawIdentification({ category: 'supporting', disagreement: false, current: true }),
        ],
      }),
      { include: new Set(['identifications']) },
    );
    expect(observation.identifications?.[0]).toMatchObject({
      category: 'supporting',
      disagreement: false,
      current: true,
    });
  });

  it('projects a disagreeing identification', () => {
    const observation = projectObservation(
      rawObservation({
        identifications: [rawIdentification({ category: 'maverick', disagreement: true })],
      }),
      { include: new Set(['identifications']) },
    );
    expect(observation.identifications?.[0]).toMatchObject({
      category: 'maverick',
      disagreement: true,
    });
  });

  it('projects a withdrawn (no longer current) identification', () => {
    const observation = projectObservation(
      rawObservation({ identifications: [rawIdentification({ current: false })] }),
      { include: new Set(['identifications']) },
    );
    expect(observation.identifications?.[0]).toMatchObject({ current: false });
  });

  it('marks from_vision true for a computer-vision identification', () => {
    const observation = projectObservation(
      rawObservation({ identifications: [rawIdentification({ vision: true })] }),
      { include: new Set(['identifications']) },
    );
    expect(observation.identifications?.[0]?.from_vision).toBe(true);
  });

  it('relays taxon_change and proposed taxon.is_active on identifications without altering observation or field taxa', () => {
    const cooperRetired = rawTaxon({
      id: 5112,
      name: 'Accipiter cooperii',
      preferred_common_name: "Cooper's Hawk",
      iconic_taxon_name: 'Aves',
      is_active: false,
    });
    const cooperCurrent = rawTaxon({
      id: 1579017,
      name: 'Astur cooperii',
      preferred_common_name: "Cooper's Hawk",
      iconic_taxon_name: 'Aves',
      is_active: true,
    });
    const noActiveKey = rawTaxon({ id: 9001, name: 'Unflagged taxon' });
    const observation = projectObservation(
      rawObservation({
        id: 249553734,
        taxon: cooperCurrent,
        community_taxon: cooperCurrent,
        ofvs: [rawObservationField({ taxon: cooperCurrent })],
        identifications: [
          rawIdentification({
            id: 558049093,
            user: { login: 'krack' },
            current: false,
            category: 'maverick',
            disagreement: null,
            taxon: cooperRetired,
            taxon_change: null,
          }),
          rawIdentification({
            id: 558067180,
            user: { login: 'mabrybiggs' },
            current: true,
            category: 'maverick',
            disagreement: false,
            taxon: cooperRetired,
            taxon_change: null,
          }),
          rawIdentification({
            id: 558876055,
            user: { login: 'krack' },
            current: true,
            category: 'improving',
            disagreement: true,
            taxon: cooperCurrent,
            taxon_change: { id: 147312, type: 'TaxonSwap' },
          }),
          rawIdentification({
            id: 558966490,
            user: { login: 'marlowe_karcher' },
            current: true,
            category: 'supporting',
            disagreement: false,
            taxon: noActiveKey,
            taxon_change: { id: 147313 },
          }),
        ],
      }),
      { include: new Set(['identifications']), detail: true },
    );

    expect(observation.identifications).toMatchObject([
      {
        id: 558049093,
        current: false,
        category: 'maverick',
        disagreement: null,
        taxon_change: null,
        taxon: { id: 5112, name: 'Accipiter cooperii', is_active: false },
      },
      {
        id: 558067180,
        current: true,
        category: 'maverick',
        disagreement: false,
        taxon_change: null,
        taxon: { id: 5112, name: 'Accipiter cooperii', is_active: false },
      },
      {
        id: 558876055,
        current: true,
        category: 'improving',
        disagreement: true,
        taxon_change: { id: 147312, type: 'TaxonSwap' },
        taxon: { id: 1579017, name: 'Astur cooperii', is_active: true },
      },
      {
        id: 558966490,
        taxon_change: { id: 147313, type: null },
        taxon: { id: 9001, name: 'Unflagged taxon', is_active: null },
      },
    ]);
    for (const ident of observation.identifications ?? []) {
      expect(ident).not.toHaveProperty('own_observation');
    }
    expect(observation.taxon).not.toHaveProperty('is_active');
    expect(observation.community_taxon).not.toHaveProperty('is_active');
    expect(observation.observation_fields?.[0]?.taxon).not.toHaveProperty('is_active');
  });

  it('relays comments_count verbatim on search and detail records, and null when omitted', () => {
    for (const detail of [false, true]) {
      expect(
        projectObservation(rawObservation({ comments_count: 0, comments: [] }), { detail })
          .comments_count,
      ).toBe(0);
      expect(
        projectObservation(
          rawObservation({
            id: 377073330,
            comments_count: 3,
            comments: [1, 2, 3].map((id) => rawComment({ id })),
          }),
          { detail },
        ).comments_count,
      ).toBe(3);
      expect(
        projectObservation(rawObservation({ comments_count: null }), { detail }).comments_count,
      ).toBeNull();
      const { comments_count: _omitted, ...withoutKey } = rawObservation({
        comments: [rawComment()],
      });
      expect(projectObservation(withoutKey, { detail }).comments_count).toBeNull();
      expect(projectObservation({ id: 2, comments: [] }, { detail }).comments_count).toBeNull();
    }
  });

  it('preserves comments_count alongside comments_total, comments_shown, and comments_hidden when comments are paged', () => {
    const observation = projectObservation(
      rawObservation({
        id: 5890862,
        comments_count: 5,
        comments: [
          rawComment({ id: 10, hidden: true }),
          rawComment({ id: 20, hidden: false }),
          rawComment({ id: 30, hidden: true }),
          rawComment({ id: 40, hidden: false }),
          rawComment({ id: 50, hidden: false }),
        ],
      }),
      {
        include: new Set(['comments']),
        detail: true,
        arrayPage: { offset: 0, size: 2 },
      },
    );
    expect(observation).toMatchObject({
      comments_count: 5,
      comments_total: 5,
      comments_shown: 2,
      comments_hidden: 2,
    });
    expect(observation.comments?.map((entry) => entry.id)).toEqual([10, 20]);
  });

  it('expands comments only when "comments" is included', () => {
    const observation = projectObservation(rawObservation(), { include: new Set(['comments']) });
    expect(observation.comments).toEqual([
      {
        id: 2001,
        by: 'commenter_one',
        body: 'Great find!',
        created_at: '2026-06-01T13:00:00-07:00',
        hidden: false,
      },
    ]);
  });

  it('carries community_taxon and identification_disagreements_count only in detail mode', () => {
    const detailed = projectObservation(rawObservation(), { detail: true });
    expect(detailed.community_taxon).toEqual({
      id: 48662,
      name: 'Danaus plexippus',
      rank: 'species',
      common_name: 'Monarch',
      iconic_taxon_name: 'Insecta',
    });
    expect(detailed.identification_disagreements_count).toBe(0);

    const notDetailed = projectObservation(rawObservation());
    expect(notDetailed.community_taxon).toBeUndefined();
    expect(notDetailed.identification_disagreements_count).toBeUndefined();
  });

  it('projects every identification and comment by ascending id when no page is given', () => {
    const observation = projectObservation(
      rawObservation({
        identifications: [3, 1, 2].map((id) => rawIdentification({ id })),
        comments: [30, 10, 20].map((id) => rawComment({ id })),
      }),
      { include: new Set(['identifications', 'comments']) },
    );
    expect(observation.identifications?.map((entry) => entry.id)).toEqual([1, 2, 3]);
    expect(observation.comments?.map((entry) => entry.id)).toEqual([10, 20, 30]);
  });

  it('keeps the first page of each thread array by ascending id, with the whole total', () => {
    const observation = projectObservation(
      rawObservation({
        identifications: [5, 3, 1, 4, 2].map((id) => rawIdentification({ id })),
        comments: [50, 30, 10].map((id) => rawComment({ id })),
      }),
      {
        include: new Set(['identifications', 'comments']),
        detail: true,
        arrayPage: { offset: 0, size: 2 },
      },
    );
    expect(observation.identifications?.map((entry) => entry.id)).toEqual([1, 2]);
    expect(observation.identifications_total).toBe(5);
    expect(observation.identifications_shown).toBe(2);
    expect(observation.comments?.map((entry) => entry.id)).toEqual([10, 30]);
    expect(observation.comments_total).toBe(3);
    expect(observation.comments_shown).toBe(2);
  });

  it('pages every capped array from one absolute offset into its sorted order', () => {
    const raw = rawObservation({
      identifications: [5, 3, 1, 4, 2].map((id) => rawIdentification({ id })),
      comments: [50, 30, 10].map((id) => rawComment({ id })),
      ofvs: [40, 20, 10, 30].map((id) => ({ id, name: `f${id}`, value: 'v' })),
    });
    const pageAt = (offset: number) =>
      projectObservation(raw, {
        include: new Set(['identifications', 'comments']),
        detail: true,
        arrayPage: { offset, size: 2 },
      });

    const second = pageAt(2);
    expect(second.identifications?.map((entry) => entry.id)).toEqual([3, 4]);
    expect(second.comments?.map((entry) => entry.id)).toEqual([50]);
    expect(second.observation_fields?.map((field) => field.name)).toEqual(['f30', 'f40']);
    expect(second).toMatchObject({
      identifications_total: 5,
      identifications_shown: 2,
      comments_total: 3,
      comments_shown: 1,
      observation_fields_total: 4,
      observation_fields_shown: 2,
    });

    const past = pageAt(5);
    expect(past).toMatchObject({
      identifications: [],
      identifications_total: 5,
      comments: [],
      comments_total: 3,
      observation_fields: [],
      observation_fields_total: 4,
    });
  });

  it('keeps upstream relative order between entries sharing an id, and sorts a missing id as 0', () => {
    const { id: _omitted, ...withoutId } = rawIdentification({ body: 'no id' });
    const observation = projectObservation(
      rawObservation({
        identifications: [
          rawIdentification({ id: 2, body: 'first 2' }),
          withoutId,
          rawIdentification({ id: 2, body: 'second 2' }),
          rawIdentification({ id: 1, body: 'one' }),
        ],
      }),
      { include: new Set(['identifications']) },
    );
    expect(observation.identifications?.map((entry) => [entry.id, entry.body])).toEqual([
      [0, 'no id'],
      [1, 'one'],
      [2, 'first 2'],
      [2, 'second 2'],
    ]);
  });

  it('does not reorder the upstream arrays it reads', () => {
    const raw = rawObservation({
      identifications: [3, 1, 2].map((id) => rawIdentification({ id })),
    });
    projectObservation(raw, { include: new Set(['identifications']) });
    expect(raw.identifications?.map((entry) => entry.id)).toEqual([3, 1, 2]);
  });

  it('keeps a thread exactly at the cap whole, and reports shown equal to total', () => {
    const observation = projectObservation(
      rawObservation({ identifications: [1, 2, 3].map((id) => rawIdentification({ id })) }),
      { include: new Set(['identifications']), detail: true, arrayPage: { offset: 0, size: 3 } },
    );
    expect(observation.identifications).toHaveLength(3);
    expect(observation.identifications_total).toBe(3);
    expect(observation.identifications_shown).toBe(3);
  });

  it('reports zero for an included thread upstream returned empty or omitted', () => {
    const { comments: _omitted, ...withoutComments } = rawObservation({ identifications: [] });
    const observation = projectObservation(withoutComments, {
      include: new Set(['identifications', 'comments']),
      detail: true,
      arrayPage: { offset: 0, size: 40 },
    });
    expect(observation.identifications).toEqual([]);
    expect(observation.identifications_total).toBe(0);
    expect(observation.identifications_shown).toBe(0);
    expect(observation.comments).toEqual([]);
    expect(observation.comments_total).toBe(0);
    expect(observation.comments_shown).toBe(0);
  });

  it('carries no thread counts for an arm that was not included', () => {
    const observation = projectObservation(rawObservation(), {
      include: new Set(['identifications']),
      detail: true,
      arrayPage: { offset: 0, size: 40 },
    });
    expect(observation.identifications_total).toBe(1);
    expect(observation).not.toHaveProperty('comments');
    expect(observation).not.toHaveProperty('comments_total');
    expect(observation).not.toHaveProperty('comments_shown');

    const bare = projectObservation(rawObservation(), {
      detail: true,
      arrayPage: { offset: 0, size: 40 },
    });
    expect(bare).not.toHaveProperty('identifications_total');
    expect(bare).not.toHaveProperty('identifications_shown');
  });

  it("relays upstream's hidden flag on each entry, and omits it where upstream sent no key", () => {
    const { hidden: _noIdentKey, ...unkeyedIdentification } = rawIdentification({ id: 3 });
    const { hidden: _noCommentKey, ...unkeyedComment } = rawComment({ id: 30 });
    const observation = projectObservation(
      rawObservation({
        identifications: [
          rawIdentification({ id: 1, hidden: true, body: 'Moderated text.' }),
          rawIdentification({ id: 2, hidden: false }),
          unkeyedIdentification,
        ],
        comments: [
          rawComment({ id: 10, hidden: true, body: 'Hidden comment.' }),
          rawComment({ id: 20, hidden: false }),
          unkeyedComment,
        ],
      }),
      { include: new Set(['identifications', 'comments']), detail: true },
    );

    const [hiddenId, shownId, unkeyedId] = observation.identifications ?? [];
    expect(hiddenId).toMatchObject({ id: 1, hidden: true, body: 'Moderated text.' });
    expect(shownId).toMatchObject({ id: 2, hidden: false });
    expect(unkeyedId).not.toHaveProperty('hidden');
    const [hiddenComment, shownComment, unkeyedCommentOut] = observation.comments ?? [];
    expect(hiddenComment).toMatchObject({ id: 10, hidden: true, body: 'Hidden comment.' });
    expect(shownComment).toMatchObject({ id: 20, hidden: false });
    expect(unkeyedCommentOut).not.toHaveProperty('hidden');
    // An entry without the key is never counted as hidden.
    expect(observation).toMatchObject({
      identifications_total: 3,
      identifications_hidden: 1,
      comments_total: 3,
      comments_hidden: 1,
    });
  });

  it('counts hidden entries over the whole array on every page, and never shifts a later entry', () => {
    // Ids 1–10 served scrambled; 2, 7 and 9 hidden, 5 sent without the key.
    const hiddenIds = new Set([2, 7, 9]);
    const identification = (id: number) => {
      if (id !== 5) return rawIdentification({ id, hidden: hiddenIds.has(id) });
      const { hidden: _omitted, ...unkeyed } = rawIdentification({ id });
      return unkeyed;
    };
    const raw = rawObservation({
      identifications: [6, 2, 9, 1, 10, 4, 7, 3, 8, 5].map(identification),
      comments: [40, 10, 30, 20].map((id) => rawComment({ id, hidden: id === 30 })),
    });
    const pageAt = (offset: number) =>
      projectObservation(raw, {
        include: new Set(['identifications', 'comments']),
        detail: true,
        arrayPage: { offset, size: 3 },
      });

    const stitched: { id: number; hidden?: boolean }[] = [];
    for (const offset of [0, 3, 6, 9, 12]) {
      const page = pageAt(offset);
      expect(page).toMatchObject({
        identifications_total: 10,
        identifications_hidden: 3,
        comments_total: 4,
        comments_hidden: 1,
      });
      stitched.push(...(page.identifications ?? []));
    }
    expect(stitched.map((entry) => entry.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(stitched.filter((entry) => entry.hidden === true).map((entry) => entry.id)).toEqual([
      2, 7, 9,
    ]);
    expect(stitched.find((entry) => entry.id === 5)).not.toHaveProperty('hidden');
    expect(pageAt(12).identifications).toEqual([]);
  });

  it('reports zero hidden entries for a thread with none, and for an empty or omitted one', () => {
    const none = projectObservation(
      rawObservation({ identifications: [rawIdentification({ hidden: false })] }),
      { include: new Set(['identifications', 'comments']), detail: true },
    );
    expect(none).toMatchObject({ identifications_hidden: 0, comments_hidden: 0 });

    const { comments: _omitted, ...withoutComments } = rawObservation({ identifications: [] });
    const empty = projectObservation(withoutComments, {
      include: new Set(['identifications', 'comments']),
      detail: true,
    });
    expect(empty).toMatchObject({ identifications_hidden: 0, comments_hidden: 0 });
  });

  it('carries no hidden count for an arm that was not included', () => {
    const observation = projectObservation(
      rawObservation({ comments: [rawComment({ hidden: true })] }),
      { include: new Set(['identifications']), detail: true },
    );
    expect(observation).toHaveProperty('identifications_hidden', 0);
    expect(observation).not.toHaveProperty('comments_hidden');
    expect(projectObservation(rawObservation(), { detail: true })).not.toHaveProperty(
      'identifications_hidden',
    );
  });

  it("relays the observer's description and the filled observation-field values in detail mode", () => {
    const observation = projectObservation(
      rawObservation({
        description: 'caterpillar on narrow-leaf milkweed',
        ofvs: [
          { name: 'Habitat_Description', datatype: 'text', value: 'Garden' },
          { name: 'Blank', datatype: 'text', value: '' },
          { name: 'Whitespace', datatype: 'text', value: '   ' },
          { name: 'Missing', datatype: 'text', value: null },
          { name: 'Literal null', datatype: 'text', value: 'null' },
          { name: null, datatype: 'numeric', value: '8' },
        ],
      }),
      { detail: true },
    );
    expect(observation.description).toBe('caterpillar on narrow-leaf milkweed');
    expect(observation.observation_fields).toEqual([
      { name: 'Habitat_Description', datatype: 'text', value: 'Garden' },
      { name: 'Literal null', datatype: 'text', value: 'null' },
      { name: null, datatype: 'numeric', value: '8' },
    ]);
  });

  it('names the taxon a taxon-type field resolved to with the five summary fields only', () => {
    const observation = projectObservation(
      rawObservation({
        ofvs: [
          rawObservationField(),
          rawObservationField({
            id: 22343313,
            name: 'Species',
            value: 'Ondatra zibethicus',
            taxon: null,
          }),
          { id: 8686987, name: 'Alive', datatype: 'text', value: 'Yes' },
          { id: 8686988, name: 'No datatype key', value: 'kept' },
        ],
      }),
      { detail: true },
    );
    // Sorted by field-value id: 8686987, 8686988, 22343313, 43288312.
    const [text, unkeyed, species, host] = observation.observation_fields ?? [];
    expect(host).toEqual({
      name: 'Host',
      value: '125625',
      datatype: 'taxon',
      taxon: {
        id: 125625,
        name: 'Miscanthus',
        rank: 'genus',
        common_name: 'Silvergrasses',
        iconic_taxon_name: 'Plantae',
      },
    });
    expect(Object.keys(host?.taxon ?? {})).toEqual([
      'id',
      'name',
      'rank',
      'common_name',
      'iconic_taxon_name',
    ]);
    // A free-text value in a taxon-type field has no upstream taxon, so none is invented.
    expect(species).toEqual({ name: 'Species', value: 'Ondatra zibethicus', datatype: 'taxon' });
    expect(text).toEqual({ name: 'Alive', value: 'Yes', datatype: 'text' });
    expect(unkeyed).toEqual({ name: 'No datatype key', value: 'kept', datatype: null });
    expect(observation).toMatchObject({ observation_fields_total: 4, observation_fields_shown: 4 });
  });

  it('reports a null description and no observation fields when upstream carries none', () => {
    const observation = projectObservation(rawObservation({ ofvs: null }), { detail: true });
    expect(observation.description).toBeNull();
    expect(observation.observation_fields).toEqual([]);
  });

  it('leaves description and observation_fields off a search (non-detail) record', () => {
    const observation = projectObservation(
      rawObservation({ description: 'A note.', ofvs: [{ name: 'A', value: 'B' }] }),
    );
    expect(observation).not.toHaveProperty('description');
    expect(observation).not.toHaveProperty('observation_fields');
    expect(observation).not.toHaveProperty('observation_fields_total');
    expect(observation).not.toHaveProperty('observation_fields_shown');
  });

  it('cuts filled observation fields to the page after dropping blanks, with the filled total', () => {
    const observation = projectObservation(
      rawObservation({
        ofvs: [
          { name: 'A', value: '' },
          { name: 'B', value: '1' },
          { name: 'C', value: ' ' },
          { name: 'D', value: '2' },
          { name: 'E', value: '3' },
        ],
      }),
      { detail: true, arrayPage: { offset: 0, size: 2 } },
    );
    expect(observation.observation_fields?.map(({ name, value }) => ({ name, value }))).toEqual([
      { name: 'B', value: '1' },
      { name: 'D', value: '2' },
    ]);
    expect(observation.observation_fields_total).toBe(3);
    expect(observation.observation_fields_shown).toBe(2);
  });

  it('indexes observation-field pages over the filled fields only, sorted by value id', () => {
    const ofvs = [
      { id: 5, name: 'E', value: '5' },
      { id: 1, name: 'Blank low id', value: '' },
      { id: 4, name: 'D', value: '4' },
      { id: 2, name: 'B', value: '2' },
      { id: 3, name: 'Whitespace', value: '\t ' },
      { id: 6, name: 'F', value: '6' },
    ];
    const pageAt = (offset: number) =>
      projectObservation(rawObservation({ ofvs }), {
        detail: true,
        arrayPage: { offset, size: 2 },
      });

    expect(pageAt(0).observation_fields?.map((field) => field.name)).toEqual(['B', 'D']);
    expect(pageAt(2).observation_fields?.map((field) => field.name)).toEqual(['E', 'F']);
    expect(pageAt(2)).toMatchObject({ observation_fields_total: 4, observation_fields_shown: 2 });
    expect(pageAt(4)).toMatchObject({ observation_fields: [], observation_fields_total: 4 });
  });

  it('keeps every filled field and reports shown equal to total when no cap is given', () => {
    const observation = projectObservation(
      rawObservation({
        ofvs: [
          { name: 'A', value: '1' },
          { name: 'B', value: '2' },
        ],
      }),
      { detail: true },
    );
    expect(observation.observation_fields).toHaveLength(2);
    expect(observation.observation_fields_total).toBe(2);
    expect(observation.observation_fields_shown).toBe(2);
  });

  it('reports an obscured observation’s coordinate and wide accuracy radius without resolving it', () => {
    const observation = projectObservation(
      rawObservation({
        obscured: true,
        location: '47.6,-122.3',
        public_positional_accuracy: 26_839,
      }),
    );
    expect(observation.obscured).toBe(true);
    expect(observation.coordinate).toEqual({ lat: 47.6, lng: -122.3, accuracy_m: 26_839 });
  });

  it('omits place_ids by default even when upstream includes public place_ids', () => {
    const open = projectObservation({
      ...rawObservation({
        id: 137093687,
        location: '39.9307710943,-83.0054656336',
        public_positional_accuracy: 279,
        obscured: false,
      }),
      place_ids: [1, 31, 356, 97394],
    } as Parameters<typeof projectObservation>[0]);
    const obscured = projectObservation(
      {
        ...rawObservation({
          id: 407980251,
          location: '35.7830523717,-83.5813089058',
          public_positional_accuracy: 28_649,
          obscured: true,
          geoprivacy: 'obscured',
          taxon_geoprivacy: 'obscured',
        }),
        place_ids: [1, 45, 72645, 97394],
      } as Parameters<typeof projectObservation>[0],
      { detail: true },
    );
    expect(open).not.toHaveProperty('place_ids');
    expect(obscured).not.toHaveProperty('place_ids');
    expect(open.coordinate).toEqual({
      lat: 39.9307710943,
      lng: -83.0054656336,
      accuracy_m: 279,
    });
    expect(obscured.coordinate).toEqual({
      lat: 35.7830523717,
      lng: -83.5813089058,
      accuracy_m: 28_649,
    });
  });

  it('projects upstream public place_ids verbatim on search and detail records when "place_ids" is included', () => {
    const openIds = [
      1, 31, 356, 9853, 51894, 59613, 59651, 59956, 61551, 64422, 64423, 66741, 81418, 81457, 82256,
      82257, 97394, 116535, 118423, 148218, 229335,
    ];
    const obscuredIds = [
      1, 45, 2422, 9853, 50853, 51894, 52250, 57106, 59613, 61551, 63887, 64423, 66741, 72645,
      81418, 82256, 82257, 90754, 95097, 97394, 111970, 117815, 121080, 121699, 124637, 127684,
      128746, 135019, 137097, 143515,
    ];
    const rawOpenInput = [...openIds];
    for (const detail of [false, true]) {
      const open = projectObservation(
        rawObservation({
          id: 137093687,
          location: '39.9307710943,-83.0054656336',
          public_positional_accuracy: 279,
          obscured: false,
          place_ids: rawOpenInput,
        }),
        { include: new Set(['place_ids']), detail },
      );
      expect(open.place_ids).toEqual(openIds);
      expect(open.place_ids).not.toBe(rawOpenInput);

      const obscured = projectObservation(
        rawObservation({
          id: 407980251,
          location: '35.7830523717,-83.5813089058',
          public_positional_accuracy: 28_649,
          obscured: true,
          geoprivacy: 'obscured',
          taxon_geoprivacy: 'obscured',
          place_ids: obscuredIds,
        }),
        { include: new Set(['place_ids']), detail },
      );
      expect(obscured.place_ids).toEqual(obscuredIds);
    }
  });

  it('projects place_ids as [] when "place_ids" is included on private or sparse records', () => {
    const privateObs = projectObservation(
      rawObservation({
        id: 420343475,
        place_guess: null,
        location: null,
        public_positional_accuracy: 28_874,
        obscured: true,
        geoprivacy: 'private',
        place_ids: [],
      }),
      { include: new Set(['place_ids']) },
    );
    expect(privateObs.coordinate).toBeNull();
    expect(privateObs.place_ids).toEqual([]);

    expect(
      projectObservation(rawObservation({ id: 3, place_ids: null }), {
        include: new Set(['place_ids']),
      }).place_ids,
    ).toEqual([]);
    expect(projectObservation({ id: 4 }, { include: new Set(['place_ids']) }).place_ids).toEqual(
      [],
    );
  });
});

describe('threadCap — the batch-shared identification/comment budget', () => {
  it('pins the budget at 40 entries and the per-record floor at 4', () => {
    expect(THREAD_ENTRY_BUDGET).toBe(40);
    expect(THREAD_ENTRY_FLOOR).toBe(4);
  });

  it('gives a single record the whole budget', () => {
    expect(threadCap(1)).toBe(40);
  });

  it('splits the budget evenly across a batch, rounding down', () => {
    expect(threadCap(2)).toBe(20);
    expect(threadCap(3)).toBe(13);
    expect(threadCap(8)).toBe(5);
  });

  it('never drops below the floor, however large the batch', () => {
    expect(threadCap(9)).toBe(4);
    expect(threadCap(10)).toBe(4);
  });

  it.each([
    [1, 40, 40],
    [10, 40, 4],
    [10, 100, 10],
    [10, 20, 4],
    [1, 2, 2],
    [10, 2, 2],
    [10, 1500, 150],
    [1, 1500, 1500],
    [3, 6, 4],
  ])(
    'shares array_limit as min(limit, max(4, floor(limit / records))): %i records at %i → %i',
    (records, limit, share) => {
      expect(threadCap(records, limit)).toBe(share);
    },
  );
});

describe('projectPlace', () => {
  it('projects a place, dropping geometry_geojson and reducing the bounding polygon to a bbox', () => {
    expect(projectPlace(rawPlace())).toEqual({
      id: 1,
      name: 'Seattle',
      display_name: 'Seattle, WA, US',
      place_type: 100,
      admin_level: null,
      bbox: { swlat: 47.5, swlng: -122.4, nelat: 47.7, nelng: -122.2 },
      ancestor_place_ids: [97394, 1],
      location: { lat: 47.6062, lng: -122.3321 },
      slug: 'seattle-wa-us',
    });
  });

  it('relays raw place_type and admin_level integers without inventing a label', () => {
    const place = projectPlace(rawPlace({ place_type: 16, admin_level: 29 }));
    expect(place.place_type).toBe(16);
    expect(place.admin_level).toBe(29);
  });

  it('reports a null bbox and location, and an empty containment chain, for a sparse place', () => {
    const place = projectPlace({ id: 2 });
    expect(place.bbox).toBeNull();
    expect(place.location).toBeNull();
    expect(place.ancestor_place_ids).toEqual([]);
  });
});

describe('projectControlledTerm / projectObservedUsage', () => {
  it('projects a controlled term with its values', () => {
    expect(projectControlledTerm(rawControlledTerm())).toEqual({
      id: 1,
      label: 'Life Stage',
      multivalued: false,
      values: [
        { id: 2, label: 'Adult', blocking: false },
        { id: 6, label: 'Larva', blocking: false },
      ],
    });
  });

  it('projects observed annotation usage from popular_field_values, with the ids that feed term_id and term_value_id', () => {
    expect(projectObservedUsage(rawPopularFieldValue())).toEqual({
      attribute: 'Life Stage',
      term_id: 1,
      value: 'Adult',
      term_value_id: 2,
      count: 336_576,
    });
  });

  it('keeps a repeated value label apart by its attribute and value ids', () => {
    const lifeStageEgg = projectObservedUsage(
      rawPopularFieldValue({
        controlled_attribute: { id: 1, label: 'Life Stage' },
        controlled_value: { id: 7, label: 'Egg' },
      }),
    );
    const evidenceEgg = projectObservedUsage(
      rawPopularFieldValue({
        controlled_attribute: { id: 22, label: 'Evidence of Presence' },
        controlled_value: { id: 30, label: 'Egg' },
      }),
    );

    expect(lifeStageEgg).toMatchObject({ value: 'Egg', term_id: 1, term_value_id: 7 });
    expect(evidenceEgg).toMatchObject({ value: 'Egg', term_id: 22, term_value_id: 30 });
  });

  it('defaults a missing count to zero and a missing id to null, never inventing one', () => {
    expect(projectObservedUsage({})).toEqual({
      attribute: null,
      term_id: null,
      value: null,
      term_value_id: null,
      count: 0,
    });
  });
});

describe('projectAnnotationSeries', () => {
  it('projects a live popular_field_values row into twelve ascending monthly buckets', () => {
    // Real Larva row from live capture 01-monarch-ohio-wild-rg.json
    const row = projectAnnotationSeries({
      count: 5762,
      month_of_year: {
        '1': 0,
        '2': 0,
        '3': 0,
        '4': 6,
        '5': 70,
        '6': 445,
        '7': 1537,
        '8': 2345,
        '9': 1293,
        '10': 65,
        '11': 1,
        '12': 0,
      },
      controlled_attribute: { id: 1, label: 'Life Stage' },
      controlled_value: { id: 6, label: 'Larva' },
    });

    expect(row).toEqual({
      attribute: 'Life Stage',
      term_id: 1,
      value: 'Larva',
      term_value_id: 6,
      total: 5762,
      buckets: [
        { key: '1', count: 0 },
        { key: '2', count: 0 },
        { key: '3', count: 0 },
        { key: '4', count: 6 },
        { key: '5', count: 70 },
        { key: '6', count: 445 },
        { key: '7', count: 1537 },
        { key: '8', count: 2345 },
        { key: '9', count: 1293 },
        { key: '10', count: 65 },
        { key: '11', count: 1 },
        { key: '12', count: 0 },
      ],
    });
  });

  it('preserves upstream count as total even when undated casual records push count above the 12-month sum', () => {
    // Real Adult row from live capture 02-monarch-global.json (count 351,605 vs 12-month sum 351,187)
    const row = projectAnnotationSeries({
      count: 351_605,
      month_of_year: {
        '1': 6988,
        '2': 7213,
        '3': 11708,
        '4': 14888,
        '5': 15149,
        '6': 18059,
        '7': 60454,
        '8': 70462,
        '9': 62424,
        '10': 52590,
        '11': 21794,
        '12': 9458,
      },
      controlled_attribute: { id: 1, label: 'Life Stage' },
      controlled_value: { id: 2, label: 'Adult' },
    });

    expect(row.total).toBe(351_605);
    expect(row.buckets.reduce((sum, b) => sum + b.count, 0)).toBe(351_187);
  });

  it('falls back to the 12-month sum when count is omitted, fills missing months with 0, and sorts keys 1..12', () => {
    const row = projectAnnotationSeries({
      month_of_year: { '12': 4, '3': 7, '1': 2 },
      controlled_attribute: { id: 12, label: 'Flowers and Fruits' },
      controlled_value: { id: 13, label: 'Flowers' },
    });

    expect(row.total).toBe(13);
    expect(row.buckets.map((b) => b.key)).toEqual([
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
      '7',
      '8',
      '9',
      '10',
      '11',
      '12',
    ]);
    expect(row.buckets[0]).toEqual({ key: '1', count: 2 });
    expect(row.buckets[1]).toEqual({ key: '2', count: 0 });
    expect(row.buckets[2]).toEqual({ key: '3', count: 7 });
    expect(row.buckets[11]).toEqual({ key: '12', count: 4 });
  });

  it('defaults missing labels/ids to null and missing month_of_year to twelve zero buckets', () => {
    const row = projectAnnotationSeries({});

    expect(row).toEqual({
      attribute: null,
      term_id: null,
      value: null,
      term_value_id: null,
      total: 0,
      buckets: Array.from({ length: 12 }, (_, i) => ({ key: String(i + 1), count: 0 })),
    });
  });
});
