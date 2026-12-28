# inaturalist-mcp-server - Directory Structure

Generated on: 2026-12-28 16:43:52

```text
inaturalist-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── changelog/
│   ├── 0.1.x/
│   ├── 0.2.x/
│   ├── 0.3.x/
│   ├── 0.4.x/
│   ├── 0.5.x/
│   ├── 0.6.x/
│   └── template.md
├── docs/
│   └── design.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   └── tool-defs-analysis/
│       └── SKILL.md
├── scripts/
│   ├── build-changelog.ts
│   ├── build.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── release-github.ts
│   └── tree.ts
├── skills/
│   └── inaturalist-guide/
│       └── SKILL.md
├── src/
│   ├── config/
│   │   └── server-config.ts
│   ├── mcp-server/
│   │   ├── resources/
│   │   │   └── definitions/
│   │   │       ├── inaturalist-observation.resource.ts
│   │   │       └── inaturalist-taxon.resource.ts
│   │   └── tools/
│   │       ├── definitions/
│   │       │   ├── inaturalist-find-places.tool.ts
│   │       │   ├── inaturalist-get-histogram.tool.ts
│   │       │   ├── inaturalist-get-leaderboard.tool.ts
│   │       │   ├── inaturalist-get-observation.tool.ts
│   │       │   ├── inaturalist-get-similar-species.tool.ts
│   │       │   ├── inaturalist-get-species-counts.tool.ts
│   │       │   ├── inaturalist-get-taxon.tool.ts
│   │       │   ├── inaturalist-list-reference.tool.ts
│   │       │   ├── inaturalist-resolve-name.tool.ts
│   │       │   ├── inaturalist-search-identifications.tool.ts
│   │       │   └── inaturalist-search-observations.tool.ts
│   │       ├── establishment.ts
│   │       ├── limit-policy.ts
│   │       ├── name-preferences.ts
│   │       ├── name-suggestions.ts
│   │       ├── observation-exclusions.ts
│   │       ├── observation-filters.ts
│   │       ├── observation-record.ts
│   │       ├── place-name-recovery.ts
│   │       ├── scientific-name.ts
│   │       ├── taxon-document.ts
│   │       └── taxon-status-notice.ts
│   ├── services/
│   │   └── inaturalist/
│   │       ├── group-counts.ts
│   │       ├── inaturalist-service.ts
│   │       ├── project-candidate.ts
│   │       ├── project-description.ts
│   │       ├── projections.ts
│   │       ├── types.ts
│   │       └── vocabularies.ts
│   └── index.ts
├── tests/
│   ├── config/
│   │   ├── limit-characterization.test.ts
│   │   ├── limit-policy.test.ts
│   │   └── server-config.test.ts
│   ├── helpers/
│   │   ├── failing-upstream.ts
│   │   ├── fake-inaturalist-service.ts
│   │   ├── fixtures.ts
│   │   └── rendering-commonmark.ts
│   ├── mcp-server/
│   │   ├── resources/
│   │   │   └── definitions/
│   │   │       ├── inaturalist-observation.resource.test.ts
│   │   │       └── inaturalist-taxon.resource.test.ts
│   │   └── tools/
│   │       ├── definitions/
│   │       │   ├── inaturalist-find-places.tool.test.ts
│   │       │   ├── inaturalist-get-histogram.tool.test.ts
│   │       │   ├── inaturalist-get-leaderboard.tool.test.ts
│   │       │   ├── inaturalist-get-observation.tool.test.ts
│   │       │   ├── inaturalist-get-similar-species.tool.test.ts
│   │       │   ├── inaturalist-get-species-counts.tool.test.ts
│   │       │   ├── inaturalist-get-taxon.tool.test.ts
│   │       │   ├── inaturalist-list-reference.tool.test.ts
│   │       │   ├── inaturalist-resolve-name.tool.test.ts
│   │       │   ├── inaturalist-search-identifications.tool.test.ts
│   │       │   ├── inaturalist-search-observations.tool.test.ts
│   │       │   └── name-recovery.test.ts
│   │       ├── name-normalization.test.ts
│   │       ├── observation-aggregates.test.ts
│   │       ├── observation-filters.test.ts
│   │       ├── observation-record.test.ts
│   │       ├── place-and-leaderboard-queries.test.ts
│   │       ├── quality-grade-compatibility.test.ts
│   │       ├── query-contracts.test.ts
│   │       ├── ranking-limits.test.ts
│   │       ├── taxon-document.test.ts
│   │       ├── taxon-preferences.test.ts
│   │       ├── taxon-status.test.ts
│   │       └── window-recovery.test.ts
│   ├── scripts/
│   │   └── clean-mcpb.test.ts
│   ├── services/
│   │   └── inaturalist/
│   │       ├── inaturalist-service-aggregates.test.ts
│   │       ├── inaturalist-service.test.ts
│   │       ├── projections-taxon.test.ts
│   │       ├── projections.test.ts
│   │       ├── taxon-profile-cache.test.ts
│   │       └── vocabularies.test.ts
│   └── smoke/
│       └── definitions.smoke.test.ts
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CITATION.cff
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
