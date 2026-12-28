/**
 * @fileoverview A fake INaturalistService for tool-level tests. Tool handlers
 * reach the network only through `getINaturalistService()`, so faking the
 * accessor's return value fakes the service boundary directly — the network
 * itself never enters a tool test, matching how the framework fakes an
 * upstream client at the seam the code under test actually calls.
 * @module tests/helpers/fake-inaturalist-service
 */

import { type Mock, vi } from 'vitest';
import type { INaturalistService } from '@/services/inaturalist/inaturalist-service.js';
import type { ControlledTerm } from '@/services/inaturalist/types.js';

/** Projected `/v1/controlled_terms` vocabulary matching upstream's seven published attributes. */
export const DEFAULT_CONTROLLED_TERMS: readonly ControlledTerm[] = [
  {
    id: 17,
    label: 'Alive or Dead',
    multivalued: false,
    values: [
      { id: 18, label: 'Alive', blocking: false },
      { id: 19, label: 'Dead', blocking: false },
      { id: 20, label: 'Cannot Be Determined', blocking: false },
    ],
  },
  {
    id: 33,
    label: 'Established',
    multivalued: false,
    values: [{ id: 34, label: 'Not Established', blocking: false }],
  },
  {
    id: 1,
    label: 'Life Stage',
    multivalued: false,
    values: [
      { id: 2, label: 'Adult', blocking: false },
      { id: 3, label: 'Teneral', blocking: false },
      { id: 4, label: 'Pupa', blocking: false },
      { id: 5, label: 'Nymph', blocking: false },
      { id: 6, label: 'Larva', blocking: false },
      { id: 7, label: 'Egg', blocking: false },
      { id: 8, label: 'Juvenile', blocking: false },
      { id: 16, label: 'Subimago', blocking: true },
    ],
  },
  {
    id: 36,
    label: 'Leaves',
    multivalued: true,
    values: [
      { id: 37, label: 'Breaking Leaf Buds', blocking: false },
      { id: 38, label: 'Green Leaves', blocking: false },
      { id: 39, label: 'Colored Leaves', blocking: false },
      { id: 40, label: 'No Live Leaves', blocking: true },
    ],
  },
  {
    id: 22,
    label: 'Evidence of Presence',
    multivalued: true,
    values: [
      { id: 23, label: 'Feather', blocking: false },
      { id: 24, label: 'Organism', blocking: false },
      { id: 25, label: 'Scat', blocking: false },
      { id: 29, label: 'Gall', blocking: false },
      { id: 26, label: 'Track', blocking: false },
      { id: 27, label: 'Bone', blocking: false },
      { id: 28, label: 'Molt', blocking: false },
      { id: 30, label: 'Egg', blocking: false },
      { id: 31, label: 'Hair', blocking: false },
      { id: 32, label: 'Leafmine', blocking: false },
      { id: 35, label: 'Construction', blocking: false },
    ],
  },
  {
    id: 12,
    label: 'Flowers and Fruits',
    multivalued: true,
    values: [
      { id: 13, label: 'Flowers', blocking: false },
      { id: 14, label: 'Fruits or Seeds', blocking: false },
      { id: 15, label: 'Flower Buds', blocking: false },
      { id: 21, label: 'No Flowers or Fruits', blocking: true },
    ],
  },
  {
    id: 9,
    label: 'Sex',
    multivalued: false,
    values: [
      { id: 10, label: 'Female', blocking: false },
      { id: 11, label: 'Male', blocking: false },
      { id: 20, label: 'Cannot Be Determined', blocking: false },
    ],
  },
];

/** One `vi.fn()` per public method `INaturalistService` exposes to tool handlers. */
export type FakeINaturalistService = {
  [K in keyof INaturalistService]: Mock<INaturalistService[K]>;
};

export function createFakeService(): FakeINaturalistService {
  return {
    getControlledTerms: vi.fn(),
    getControlledTermIndex: vi.fn(),
    getControlledTermsSupplemental: vi.fn(async () => [...DEFAULT_CONTROLLED_TERMS]),
    getObservedUsage: vi.fn(),
    autocompleteTaxa: vi.fn(),
    searchRecords: vi.fn(),
    searchTaxaFallback: vi.fn(async () => ({ ok: true as const, total: 0, candidates: [] })),
    autocompletePlaces: vi.fn(),
    getPlaces: vi.fn(),
    nearbyPlaces: vi.fn(),
    searchObservations: vi.fn(),
    searchIdentifications: vi.fn(),
    identificationCategories: vi.fn(),
    getObservations: vi.fn(),
    getExcludedTaxa: vi.fn(),
    getGroupCounts: vi.fn(),
    getSpeciesCounts: vi.fn(),
    getHistogram: vi.fn(),
    getAnnotationSeries: vi.fn(),
    getLeaderboard: vi.fn(),
    getSimilarSpecies: vi.fn(),
    getTaxonLifecycle: vi.fn(async () => ({ is_active: true })),
    getTaxon: vi.fn(),
  };
}

/** Narrows the fake back to the real service type for handing to a handler. */
export function asService(fake: FakeINaturalistService): INaturalistService {
  return fake as unknown as INaturalistService;
}

/** Resets every mocked method's calls and configured behavior between tests. */
export function resetFakeService(fake: FakeINaturalistService): void {
  for (const fn of Object.values(fake)) fn.mockReset();
  fake.getTaxonLifecycle.mockResolvedValue({ is_active: true });
  fake.getControlledTermsSupplemental.mockResolvedValue([...DEFAULT_CONTROLLED_TERMS]);
  fake.searchTaxaFallback.mockResolvedValue({ ok: true, total: 0, candidates: [] });
}
