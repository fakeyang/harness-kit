# AGENTS.md

Instructions for AI coding agents working on the `harness-kit` repository itself. For how to use the tool on other projects, see `skill/SKILL.md` and `README.md`.

## Commands

Use `pnpm` (lockfile: `pnpm-lock.yaml`, CI uses pnpm 12.6.0) and Node.js >=22.18 (CI uses Node 24).

```sh
pnpm install
pnpm run check    # typecheck + build + fast offline unit tests; required before finishing work
pnpm run test:e2e # real E2E: builds dist, installs fixture/temp project deps from registry, runs real selftests (pnpm + npm + subset). Needs network (~2-5 min); CI runs it in the parallel `e2e` job
pnpm run typecheck
pnpm run build    # compile src/ to dist/ with tsconfig.build.json
pnpm test

# Run the CLI from source or from the build output:
pnpm run harness -- <inspect|plan|init|add|retire|selftest|audit|upgrade|resolve> [--root <dir>] [--json]
node dist/cli/main.js --help

# Real end-to-end verification on the committed fixture (requires fixture dependencies installed):
pnpm --dir fixtures/ts-minimal install
node src/cli/main.ts audit --root fixtures/ts-minimal
node src/cli/main.ts selftest --root fixtures/ts-minimal
```

- The repo root does not run Oxlint or Prettier on itself. Do not run `init` at the repo root unless intentionally adopting harness-kit on this repository.
- `tests/harness-kit.test.ts` (`pnpm test`) is fast and offline; its selftests use small stub scripts and do not replace real-tool verification. `tests/e2e.ts` (`pnpm run test:e2e`) exercises the built `dist/cli/main.js` with real package installs, real selftests, real project `checkCommand`s, and real git hook execution. Note: `tests/*.test.ts` glob intentionally excludes `tests/e2e.ts`.
- `node:test` suites create temporary directories in the OS temp dir and clean them up. When manually testing `init` in a throwaway Git checkout, pass `--no-hooks` so `git config core.hooksPath` is not modified.

## Git workflow

- Do local development on branch `fakeyang` (never commit directly to local `master`).
- When development is complete and `pnpm run check` (plus `pnpm run test:e2e` when relevant) passes: commit on `fakeyang`, push to `origin fakeyang` (`git push -u origin fakeyang`), and open a pull request from `fakeyang` into `master`.
- Only commit or push when the user explicitly asks.

## Runtime and module rules

- `"type": "module"`. Relative imports in `src/` and `tests/` must use the `.ts` extension (`allowImportingTsExtensions`).
- Node executes `.ts` directly via type stripping: use erasable TypeScript syntax only. No `enum`, parameter properties, or runtime `namespace`.
- `verbatimModuleSyntax` is enabled: use `import type` for type-only imports so Node does not import non-existent runtime symbols.
- Never rewrite source imports from `.ts` to `.js`: `tsconfig.build.json` rewrites them during `pnpm run build` via `rewriteRelativeImportExtensions`.
- `package.json` `bin` must point to `./dist/cli/main.js`, never `./src/cli/main.ts`. Node rejects type stripping inside `node_modules` (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`). Keep `files: ["dist"]` and `prepack` building `dist/`.

## Two TypeScript versions (intentional)

- harness-kit itself develops and builds with `typescript@^7.1.2` in root `package.json`.
- Generated target projects are pinned to `typescript@^6.0.3` (`requiredPackages` in `src/adapters/typescript/adapter.ts`) because the generated `scripts/check-no-empty-catch.mjs` uses the TypeScript 6 JavaScript compiler API (`ts.createSourceFile`).
- Do not "unify" these versions. Moving generated projects to TypeScript 7 requires rewriting the check script, its fixtures, and its selftest together.

## Layering and file-write rules

See `docs/architecture.md` and `docs/upgrade.md` for full details.

- `src/cli/main.ts`: thin argument parser, text/JSON formatting, and exit codes. No template logic or file-writing policy.
- `src/app/`: use cases. Never call `writeFileSync` or mutate project files directly; build a `ChangeSet` and apply it through `applyChangeSet` in `src/core/change-set.ts`.
- `src/core/`: manifest schema validation, SHA-256 hashes, ownership, path/symlink containment (`resolveInsideRoot`), and `ChangeSet` preflight/apply. Every planned path and expected hash is validated before any write; the manifest is written last.
- `src/adapters/`: stack-specific knowledge, constraints, commands, templates, fixture paths, and package requirements. Each `ConstraintDefinition` declares its `files` and `packages` so `buildPlan(facts, selection)` can filter subsets without dead files or packages. Add new stacks as sibling adapters selected through `src/app/helpers.ts` (`adapterFor`), not as new CLI implementations. (`src/catalog/` is not used.)
- Keep command specifications (`checkCommand`, `selftest.command`) as argument arrays and pass them directly to `runCommand` in `src/core/commands.ts`; never join and execute them through a shell for execution. Render shell text with `commandToText` (quotes special args).
- `src/app/wiring.ts` holds the shared stage-path (`stageFile`, exhaustive over the three stages) and `hasActiveWiring` matcher used by `audit` and `upgrade`. `src/app/resolve.ts` handles merge-sidecar resolution via `ChangeSet`.
- `src/app/add.ts` and `src/app/retire.ts` implement incremental constraint addition and retirement on initialized projects (both dry-run by default, `--apply` writes via `applyChangeSet`). Shared rendering context and hook-install helpers live in `src/app/helpers.ts` — reuse them instead of duplicating `packageManagerSpec` or `core.hooksPath` logic.

## Ownership, manifests, and upgrades

- Never hand-edit `.harness/manifest.json` in target projects or in `fixtures/ts-minimal`. It records content hashes and template versions; update it through the CLI or manifest helpers.
- `managed` files may only be `update`d when their current hash matches the manifest. On mismatch, `upgrade` writes a `<path>.new` `merge` sidecar and leaves the original and its manifest hash/version untouched (skipped when current bytes already match the new template). After the owner merges a sidecar, `resolve --apply` records the target's current hash and deletes sidecars through `applyChangeSet`; it advances `templateVersion` only when the target matches the sidecar or was modified after the sidecar was written, otherwise keeping the old `templateVersion` and emitting a `plan.warnings` entry. Do not hand-edit manifest hashes to do this.
- `seeded` files (e.g. `tsconfig.json`) are created once and skipped if present. Never overwrite them in `init` or `upgrade`.
- Changing rendered template output requires bumping that template's `version` in `src/adapters/typescript/templates.ts`. Otherwise `planUpgrade` (`template.version <= file.templateVersion`) will never propose the change.
- Updating constraints or required packages changes what manifests store; keep `plan`, `init`, `upgrade`, and `audit` behavior consistent with `docs/manifest.md` and `docs/upgrade.md`.

## Constraints and selftests

- Every constraint must prove it can fail. Fixture selftests require `positiveArgs`, `negativeArgs`, and a non-blank `negativeMustContain` matching the real tool's diagnostic text (never rely on exit code alone).
- Match `negativeMustContain` against full command output; `SelftestResult.checks[].output` is only a 4,000-character display excerpt.
- Keep selftest fixtures under `.harness/fixtures/` excluded from normal lint/format/typecheck/test/coverage configs so intentionally broken inputs never fail normal project commands.
- `smoke` selftests only prove a command exits 0; report them separately and do not treat them as proof that a check can fail.
- Generated hooks and CI must run the commands recorded in `manifest.constraints[].checkCommand` with mode-aware syntax that `audit` (`src/app/wiring.ts`) accepts: exact command for `enforce` (no `|| true` or CI `continue-on-error: true`), `cmd || true` in shell hooks and `continue-on-error: true` on CI steps for `report`.
- `npm` commands use `npx --no-install` (fail fast rather than auto-downloading). Changing `checkCommand` prefixes or hook/CI template output requires bumping the affected hook/CI template `version` so `upgrade` updates wiring cleanly.
- `add` must never leave the manifest declaring commands that are unwired on disk: it rewrites unmodified tracked stage files cleanly and fails with `add-conflict` on locally modified ones. `retire` only deletes unmodified `managed` files exclusive to retired constraints; shared/seeded/locally modified files stay on disk, and needed but locally modified stage files go through `.new` sidecars (`merge-pending` warnings until `resolve`).

## Maintaining `fixtures/ts-minimal`

`fixtures/ts-minimal` is a committed, initialized target project, not a scratch example. Its generated files and `.harness/manifest.json` must stay consistent with the current adapter.

When changing templates, constraints, hooks/CI rendering, or `requiredPackages`:

1. Bump the changed templates' `version` values.
2. Bring the fixture up to date via the CLI (for example `node src/cli/main.ts upgrade --root fixtures/ts-minimal --apply`, or re-initialize a clean fixture and copy the result) so manifest hashes and `templateVersion` match. Do not hand-edit generated files to match new templates without updating manifest hashes through the tool.
3. Run `audit` on the fixture (expect 0 errors and 0 warnings) and `selftest` on the fixture (expect all constraints PASS). Review `git status` afterwards so gitignored fixture artifacts are not staged and temporary files are removed.

## Supported scope limits

- TypeScript adapter supports `pnpm` and `npm` only; `yarn`/`bun` intentionally fail with `unsupported-package-manager`.
- Python projects are detected but fail with `python-not-implemented`; there is no Python adapter yet.
- `ConstraintMode` supports `enforce` (default) and `report` (selected via `--report` on `plan`/`init`/`add`); `ratchet` is reserved in the schema but not generated.
