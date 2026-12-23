# Architecture

## Purpose

`harness-kit` is a constraint-engineering tool. It helps an agent and a project owner decide which harness constraints a project needs, generate those constraints as project-owned files, prove that they can fail, audit drift, and upgrade them safely.

It is not:

- a runtime library imported by the target project;
- a new rule engine or a universal constraint DSL;
- a replacement for the project's formatter, linter, type checker, or test runner;
- an LLM. The calling agent performs design judgment and user interaction.

The generated checks use native project tools. The tool is involved only when constraints are designed, generated, verified, audited, or upgraded.

## Layers

```text
skill / (later) DSH plugin
            |
            v
    CLI (src/cli)
            |
            v
application use cases (src/app)
  |                        |
  v                        v
core (src/core)      stack adapters (src/adapters)
  ^                        |
  |________________________|
  (adapters depend on core types/helpers; core never imports adapters or app)
```

The CLI entry point `src/cli/main.ts` is a thin command dispatcher; argument parsing/validation lives in `src/cli/args.ts` and human/JSON output formatting in `src/cli/format.ts`. It does not contain template logic, manifest rules, or file-writing policy.

The application layer coordinates use cases and selects the stack adapter (`adapterFor` in `src/app/adapters.ts`). It never writes project files directly; it produces a `ChangeSet` and delegates application of that change set to the core.

The core layer (`src/core/`) owns stack-agnostic domain rules and IO primitives:

- project fact detection (`project.ts` probes the filesystem for `ProjectFacts`: stack label, package manager, existing CI/config files);
- manifests and their versions (`manifest.ts`), constraint metadata (`types.ts`), and the shared stage-to-file mapping (`stages.ts` `stageFile`, the single definition used by both adapters and application code);
- pure preset/selection resolution and preset-label computation (`selection.ts` `resolveSelection` and `computePreset`, shared by adapters and `validateSelection` so selection rules never drift);
- ownership (`managed`, `seeded`, `manual`), file hashes, and path containment;
- change plans, preconditions, and preflight/apply (`change-set.ts`), backed by atomic file writes (`files.ts`) and the argument-array command runner (`commands.ts`);
- audit findings and selftest results.

Adapters (`src/adapters/`) own language- and stack-specific knowledge. Each adapter exposes `presets` (`PresetDefinition` entries of `{ name, constraints }`; omitting `--preset` defaults to the `minimal` preset, falling back to `presets[0]` when no `minimal` preset is defined) and `catalogConstraints(facts)` (the full catalog of constraints, including opt-in presets' members). `buildPlan(facts, selection)` returns the selected constraints for `preset` / `constraints` / `exclude` / `report` (default `minimal` when omitted); callers that inspect the full catalog (`validateSelection`, `audit` known-id filtering, `add`, `retire`, `upgrade`) must use `catalogConstraints(facts)` rather than a default `buildPlan` so constraints outside `minimal` remain known for add/retire/upgrade/audit. Each constraint declares the files and packages it needs so subset selection filters constraints, files, hooks/CI stages, and `requiredPackages` consistently. Adapters decide:

- native tool names, commands, and package specs;
- template rendering and file templates;
- fixture paths and selftest command arguments;
- which constraints and stages belong to a constraint;

while stage identifiers map to on-disk paths through core `stageFile` so adapters and `audit`/`upgrade` never disagree on stage file locations.

## Plan and apply

Every file-mutating operation goes through the same two phases.

1. A use case renders proposed content and builds a `ChangeSet`.
2. The core validates and applies the `ChangeSet`.

Each file change records:

- `path`;
- `action`: `create`, `update`, `merge`, `delete`, or `skip`;
- `ownership`;
- the expected current hash, when updating or deleting;
- the proposed content and hash;
- whether confirmation is required.

Before writing anything, apply checks every path and every hash. It refuses to overwrite a modified managed file. It writes `merge` proposals as `<path>.new` instead of replacing the original. The manifest is written last, after all file operations succeed.

`init`, `add`, `retire`, `upgrade`, and `resolve` share this path, so file-mutation safety does not depend on a second implementation. Manifest writes on non-`init` change sets verify `expectedManifestHash` before any file operation. Atomic file writes preserve an existing file's permission bits when `mode` is omitted, and `delete` prunes empty parent directories inside the project root without touching non-empty directories.

## Generated artifacts

Generated files are copied into the target project. They are not loaded from the tool at runtime:

- `.oxlintrc.json`;
- `.prettierrc.json` and `.prettierignore`;
- `vitest.config.ts`;
- `scripts/check-no-empty-catch.mjs`;
- `.harness/fixtures/...`;
- `.githooks/pre-commit` and/or `.githooks/pre-push` (only for stages used by the selected constraints);
- `.github/workflows/ci.yml` (only when selected constraints include the `ci` stage);
- `.harness/manifest.json`.

`tsconfig.json` is seeded only when the target project lacks one. A project-owned file is never silently replaced during initialization.

## Native-first constraint definitions

There is no rule interpreter. A constraint is a metadata record plus one of:

- a command that invokes an existing tool;
- a project-owned check script;
- a config file that changes an existing tool's behavior;
- a pure-file template with `stages: []`, `checkCommand: []`, and `selftest: { mode: "file", files: [...] }` (file-presence/content selftest only, no hook or CI wiring).

For example, "no empty catch" is metadata plus a TypeScript-compiler-API script plus fixture files. "Type checking" is metadata plus a command that invokes `tsc --noEmit`. The metadata exists so the tool can audit wiring, self-tests, ownership, and retirement; it does not execute arbitrary rule logic.

## Agent entry points

The portable skill supplies the design workflow and guardrails. It calls the same CLI as the DSH plugin. A DSH plugin, when added, must be a thin wrapper around the same commands and core code. It must not have its own templates or upgrade policy.

The CLI is deterministic and model-free. It exports JSON as well as human-readable output so an agent can reason over a plan without scraping prose.
