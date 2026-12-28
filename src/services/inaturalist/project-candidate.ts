/** @fileoverview Project metadata embedded in scored iNaturalist search records. */
import { z } from '@cyanheads/mcp-ts-core';
import { serializationError } from '@cyanheads/mcp-ts-core/errors';
import { projectDescription } from './project-description.js';

const scalar = z
  .union([
    z.string().describe('Text, date or quality grade.'),
    z.number().describe('Numeric ID or other number.'),
    z.boolean().describe('Boolean rule such as members_only.'),
    z.null().describe('Explicit null from the project.'),
  ])
  .describe('Individual project criterion value.');

/** Search indexes a separate typed copy of each value. Only relay the original. */
export const ProjectCriterion = z
  .object({
    field: z.string().describe('Search parameter name as published by the project.'),
    value: z
      .union([
        ...scalar.options,
        z.array(scalar).describe('Ordered values for a multi-value rule.'),
      ])
      .describe('Project value with its original type.'),
  })
  .describe('One project search parameter.');

const ProjectRecord = z.object({
  slug: z.string().nullish(),
  project_type: z.string().nullish(),
  is_new_style_project: z.boolean().nullish(),
  is_umbrella: z.boolean().nullish(),
  search_parameters: z.array(ProjectCriterion).nullish(),
  subproject_ids: z.array(z.number()).nullish(),
  description: z.string().nullish(),
});

/** Fields carried on a project hit in /search. */
export type RawProject = z.input<typeof ProjectRecord>;

/** Project only data supported by this record, preserving missing lists as unknown. */
export function projectCandidate(record: unknown, includeDescription = false) {
  const parsed = ProjectRecord.safeParse(record);
  if (!parsed.success) {
    throw serializationError(
      'iNaturalist returned malformed project criteria.',
      {
        endpoint: 'search',
      },
      { cause: parsed.error },
    );
  }
  const data = parsed.data;
  const umbrella = data.project_type === 'umbrella' || data.is_umbrella === true;
  const type =
    data.project_type ||
    (umbrella
      ? 'umbrella'
      : data.is_new_style_project === false && data.project_type !== undefined
        ? 'traditional'
        : undefined);
  const children = umbrella
    ? (data.subproject_ids ?? data.search_parameters?.find((c) => c.field === 'project_id')?.value)
    : undefined;
  const criteria = data.search_parameters?.filter((c) => !umbrella || c.field !== 'project_id');
  return {
    ...(type ? { project_type: type } : {}),
    ...(data.slug
      ? { url: `https://www.inaturalist.org/projects/${encodeURIComponent(data.slug)}` }
      : {}),
    ...(criteria ? { criteria } : {}),
    ...(Array.isArray(children) ? { subproject_count: children.length } : {}),
    ...(includeDescription && data.description != null
      ? { description: projectDescription(data.description) }
      : {}),
  };
}
