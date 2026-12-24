# AGENTS.md

Instructions for AI coding agents working on the `harness-kit` repository itself. For how to use the tool on other projects, see `skills/harness-kit/SKILL.md` and `README.md`.

## Commands

Use `pnpm` (lockfile: `pnpm-lock.yaml`, CI uses pnpm 12.6.0) and Node.js >=22.18 (CI uses Node 24).

```sh
pnpm install
pnpm run check    # oxlint + prettier check + whitespace/line-budget check + typecheck + build + fast offline unit tests; required before finishing work
pnpm run lint     # oxlint --config .oxlintrc.json . (always keep --config so nested fixture configs are not merged)
pnpm run format   # prettier --write on src/, tests/, scripts/, .github/workflows/ and root config JSON
pnpm run format:check
pnpm run check:whitespace # scripts/check-whitespace.mjs: no trailing whitespace, LF, final newline, AGENTS/SKILL <=150 lines
pnpm run test:e2e # real E2E: builds dist, installs fixture/temp project deps from registry, runs real selftests (pnpm + npm + subset/add/retire). Needs network (~2-5 min); CI runs it in the parallel `e2e` job
pnpm run typecheck
pnpm run build    # compile src/ to dist/ with tsconfig.build.json
pnpm test

# Run the CLI from source or from the build output:
pnpm run harness -- <inspect|plan|init|add|retire|selftest|audit|upgrade|resolve|baseline> [--root <dir>] [--json]
node dist/cli/main.js --help

# Real end-to-end verification on the committed fixture (requires fixture dependencies installed):
pnpm --dir fixtures/ts-minimal install
node src/cli/main.ts audit --root fixtures/ts-minimal
node src/cli/main.ts selftest --root fixtures/ts-minimal
```

- The repo root dogfoods a selected subset directly through `package.json` scripts rather than through an initialized `.harness/` manifest: Oxlint (including `no-empty` for empty catch blocks, `no-debugger`, and `correctness` rules), Prettier, and `scripts/check-whitespace.mjs` (also enforcing the <=150-line budget on `AGENTS.md` and `skills/harness-kit/SKILL.md`) run inside `pnpm run check`. Root stays on `typescript@^7.1.2`, so do not copy the generated `check-no-empty-catch.mjs`, `check-no-unknown-cast.mjs`, or `check-architecture.mjs` (they require the TypeScript 6 compiler API) into the root.
- `fixtures/` is excluded from root Oxlint and Prettier configs because committed fixtures contain intentional anti-patterns and generated target files. Do not run `init` at the repo root.
- Unit tests in `tests/*.test.ts` (`pnpm test`, split by domain with shared helpers in `tests/helpers.ts`) are fast and offline; its selftests use small stub scripts and do not replace real-tool verification. `tests/e2e.ts` (`pnpm run test:e2e`) exercises the built `dist/cli/main.js` with real package installs, real selftests, real project `checkCommand`s, and real git hook execution. Note: `tests/*.test.ts` glob intentionally excludes `tests/e2e.ts`.
- `node:test` suites create temporary directories in the OS temp dir and clean them up. When manually testing `init` in a throwaway Git checkout, pass `--no-hooks` so `git config core.hooksPath` is not modified.

## Git workflow

- Do local development on branch `fakeyang` (never commit directly to local `master`).
- When development is complete and `pnpm run check` (plus `pnpm run test:e2e` when relevant) passes: commit on `fakeyang`, push to `origin fakeyang` (`git push -u origin fakeyang`), and open a pull request from `fakeyang` into `master`.
- Only commit or push when the user explicitly asks (or follows the user's standing fakeyang-branch workflow instruction for an authorized development task).
- Never push with raw `--force`; if a force push is unavoidable, use `--force-with-lease=<branch>:<observed-oid>` with a freshly observed OID. After any push, verify the remote ref equals the expected local commit (`git ls-remote origin refs/heads/<branch>`). Keep unrelated changes in separate pull requests.
- If a PR has no CI runs (`total_count: 0`), check mergeability first: GitHub does not start `pull_request` workflows on `CONFLICTING`/`DIRTY` PRs. Resolve conflicts and push the update; empty commits or draft toggles do not help.
- `master` branch protection requires a pull request and green `checks` and `e2e` status checks (approving reviews are not required). Merge to `master` only after CI is green and the user approves merging.

## Verification and documentation discipline

- Report only checks you actually ran in this session; never report unrun or failing commands as passing. State plainly what remains unverified.
- Use focused checks while iterating. Before finishing an implementation task, `pnpm run check` must pass; also run `pnpm run test:e2e` whenever changing templates, constraints, hooks/CI wiring, `packageManager` commands, manifest rules, or `init`/`add`/`retire`/`selftest`/`audit`/`upgrade`/`resolve` behavior.
- Keep code, docs, and skill instructions in sync in the same change: CLI flags, manifest fields/validation, ownership or sidecar semantics, hook/CI rendering, and command behavior changes must update the matching files in `docs/` (`manifest.md`, `upgrade.md`, `lifecycle.md`, `architecture.md`), `README.md`, `README.zh-CN.md`, and `skills/harness-kit/SKILL.md` when affected. Record breaking changes and user migration steps (Change + Migration steps + verification command) in `docs/upgrade.md`.
- Describe shipped behavior in present tense rather than proposal-era future tense; when recording a decision or trade-off, state briefly why the main alternative was not chosen.
- Do not upgrade dependency major versions or add new dependencies without checking whether an existing dependency already covers the need, and report new dependencies to the user.

## Independent review and fix workflow

For development tasks in this repository that change code, tests, templates, manifest rules, or generated behavior, run an independent reviewer → fixer loop before reporting completion or opening a PR (only skip when the user explicitly asks to skip):

1. **Independent read-only reviewer**: launch a subagent (`explore` type, fresh context) to review the target diff or commit range. Brief it with the changed scope, the requirement to read and follow root `AGENTS.md`, and the review focus: logic bugs, edge cases, data-loss/overwrite or permission/hook risks, security, manifest/template consistency, and code/doc mismatches. Require evidence-backed findings only (`path:line`, trigger scenario, reproduction or code trace); forbid unverified speculation, unrelated refactors, and any file modification. The reviewer never edits files or runs git mutations.
2. **Main-agent triage**: the main agent verifies each reviewer finding against code or focused tests, drops false positives/duplicates with a brief reason, and prioritizes real correctness and data-safety risks over style nits. Never pass raw unverified findings straight to a fixer.
3. **Independent fixer**: launch a separate `coder` subagent to fix only the confirmed findings, add regression tests in the existing `tests/*.test.ts` suites, and respect this repo's layering, `.ts` import, manifest, template-version, and doc-sync rules. Subagents never commit, push, or open PRs; git operations stay with the main agent under `Git workflow` and explicit user authorization.
4. **Verification and re-review**: run the required project checks (`pnpm run check`, plus `pnpm run test:e2e` when applicable above). Resume the reviewer subagent to confirm confirmed issues are closed and check for regressions from the fix diff. Cap the loop at 2 rounds; report remaining disagreements or out-of-scope risks plainly to the user instead of iterating indefinitely.

## Runtime and module rules

- `"type": "module"`. Relative imports in `src/` and `tests/` must use the `.ts` extension (`allowImportingTsExtensions`).
- Node executes `.ts` directly via type stripping: use erasable TypeScript syntax only. No `enum`, parameter properties, or runtime `namespace`.
- `verbatimModuleSyntax` is enabled: use `import type` for type-only imports so Node does not import non-existent runtime symbols.
- Never rewrite source imports from `.ts` to `.js`: `tsconfig.build.json` rewrites them during `pnpm run build` via `rewriteRelativeImportExtensions`.
- `package.json` `bin` must point to `./dist/cli/main.js`, never `./src/cli/main.ts`. Node rejects type stripping inside `node_modules` (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`). Keep `files: ["dist"]` and `prepack` building `dist/`.

## Two TypeScript versions (intentional)

- harness-kit itself develops and builds with `typescript@^7.1.2` in root `package.json`.
- Generated target projects are pinned to `typescript@^6.0.3` (`requiredPackages` in `src/adapters/typescript/adapter.ts`) because the generated `scripts/check-no-empty-catch.mjs`, `scripts/check-no-unknown-cast.mjs`, and `scripts/check-architecture.mjs` use the TypeScript 6 JavaScript compiler API (`ts.createSourceFile`).
- Do not "unify" these versions. Moving generated projects to TypeScript 7 requires rewriting the check script, its fixtures, and its selftest together.

## Layering and file-write rules

See `docs/architecture.md` and `docs/upgrade.md` for full details. `docs/methodology.md` (and `docs/methodology.zh-CN.md`) explains the cross-command core invariants and state models; keep it in sync when lifecycle invariants change.

- `src/cli/`: `main.ts` is thin command dispatch and exit codes (`args.ts` for argument parsing and validation, `format.ts` for text/JSON formatting). No template logic or file-writing policy.
- `src/app/`: use cases. Never call `writeFileSync` or mutate project files directly; build a `ChangeSet` and apply it through `applyChangeSet` in `src/core/change-set.ts`.
- `src/core/`: manifest schema validation, SHA-256 hashes, ownership, path/symlink containment (`resolveInsideRoot`), and `ChangeSet` preflight/apply. Every planned path and expected hash is validated before any write; the manifest is written last.
- `src/adapters/`: stack-specific knowledge, constraints, commands, templates, fixture paths, and package requirements. Each `ConstraintDefinition` declares its `files` and `packages` so `buildPlan(facts, selection)` can filter subsets without dead files or packages. Add new stacks as sibling adapters selected through `src/app/adapters.ts` (`adapterFor`), not as new CLI implementations.
- Presets and selection: `StackAdapter.presets` (`minimal` = six `ts/*`, `governance` = `repo/agents-md`, `repo/pr-template`, `repo/issue-templates`, `repo/dependabot`) and `adapter.catalogConstraints(facts)` (full catalog, also including opt-in `ts/no-unknown-cast`, `ts/architecture`, and `ts/no-explicit-any` outside `minimal` and optional pure-file `repo/pr-ai-declaration` and `repo/github-agents-md`) are separate from `buildPlan(facts, selection)` (selected constraints, default `minimal`). Selection and preset labels go through `resolveSelection` and `computePreset` in `src/core/selection.ts` (also used by `validateSelection` in `src/app/plan.ts`); `--preset` is mutually exclusive with `--constraints`/`--exclude`. Full-catalog callers (`validateSelection`, `audit`, `add`, `retire`, `upgrade`) must use `catalogConstraints`, never default `buildPlan`. All governance constraints are opt-in (never in `minimal`), use `seeded` files (skipped untracked if present, left on disk by `retire`), and require zero npm packages: `repo/agents-md` uses a zero-dep `check-agents-md.mjs` fixture selftest on `pre-push`/`ci` (`AGENTS.md` template skips empty `checkCommand` entries), while the pure-file ones use `selftest.mode: 'file'` with `stages: []` and `checkCommand: []`.
- Keep command specifications (`checkCommand`, `selftest.command`) as argument arrays and pass them directly to `runCommand` in `src/core/commands.ts`; never join and execute them through a shell for execution. Render shell text with `commandToText` (quotes special args). Pure ratchet helpers live in `src/core/ratchet.ts`; baseline use case lives in `src/app/baseline.ts` (uses `applyChangeSet`, never direct file writes).
- `stageFile` lives once in `src/core/stages.ts` (exhaustive over the three stages) and is shared by both adapters and application code. `src/app/wiring.ts` holds the `hasActiveWiring` matcher used by `audit` and `upgrade`. `src/app/resolve.ts` handles merge-sidecar resolution via `ChangeSet`.
- Skill and plugin distribution: the user-facing agent skill lives at `skills/harness-kit/SKILL.md` (frontmatter `name` must equal directory `harness-kit`) and ships in npm `files` (`["dist", "skills"]`). `kimi.plugin.json` (`skills: "./skills/"`), `.claude-plugin/plugin.json` (uses default `skills/` scan; keep the redundant `skills` key out to avoid double scanning), and `.claude-plugin/marketplace.json` (`source: "./"`, entry name equal to manifest `name`, no redundant entry `version`) package that single skill. `version` in `kimi.plugin.json` and `.claude-plugin/plugin.json` must match `package.json` `version` and `TOOL_VERSION` (enforced by `tests/skill.test.ts`). Keep README agent/CLI install instructions accurate: the package is not on npm yet.
- `src/app/add.ts` and `src/app/retire.ts` implement incremental constraint addition and retirement on initialized projects (both dry-run by default, `--apply` writes via `applyChangeSet`). Shared adapter lookup and manifest metadata helpers live in `src/app/adapters.ts`, rendering context and package-manager helpers in `src/app/packages.ts`, and Git hook helpers in `src/app/hooks.ts` — reuse them instead of duplicating `packageManagerSpec` or `core.hooksPath` logic.

## Ownership, manifests, and upgrades

- Never hand-edit `.harness/manifest.json` in target projects or in `fixtures/ts-minimal`. It records content hashes and template versions; update it through the CLI or manifest helpers.
- `managed` files may only be `update`d when their current hash matches the manifest. On mismatch, `upgrade` writes a `<path>.new` `merge` sidecar and leaves the original and its manifest hash/version untouched (skipped when current bytes already match the new template). After the owner merges a sidecar, `resolve --apply` records the target's current hash and deletes sidecars through `applyChangeSet`; merge detection compares content hashes only (never `mtime`): target equals `.new`, or (with `pendingMergeTargetSha256` recorded) differs from both `pendingMergeTargetSha256` and the baseline `sha256`. Otherwise (unchanged, reverted to baseline, or legacy non-identical sidecar without recorded hash) it keeps both the old baseline `sha256` and old `templateVersion` (plus a `plan.warnings` entry) so a later `upgrade` proposes `merge` for local edits or cleanly `update`s a reverted baseline target; resolved entries have `pendingMergeTargetSha256` cleared. Do not hand-edit manifest hashes to do this.
- `seeded` files (e.g. `tsconfig.json`) are created once and skipped if present. Never overwrite them in `init` or `upgrade`.
- Changing rendered template output requires bumping that template's `version` in `src/adapters/typescript/templates.ts`. Otherwise `planUpgrade` (`template.version <= file.templateVersion`) will never propose the change. Deliberate exception: a `seeded` skeleton whose `upgrade` disposition is only `notify-only` may keep its version when bumping would only create unresolvable `template-update-available` warnings; record the reason in `docs/upgrade.md`. `tests/dogfood.test.ts` pins rendered hashes and versions (`TEMPLATE_PINS` plus `YARN_BUN_TEMPLATE_PINS` covering yarn/bun renders) across representative contexts to enforce this rule and requires updating pins on intentional hash changes. The same suite also tests `check-whitespace.mjs` negative fixtures in temp dirs and enforces read-only `node:fs` imports in `src/app/`.
- Updating constraints or required packages changes what manifests store; keep `plan`, `init`, `upgrade`, and `audit` behavior consistent with `docs/manifest.md` and `docs/upgrade.md`.

## Constraints and selftests

- `manifest.constraints[].stages` records effective stages, while catalog definitions keep recommended `stages`. `SelectionOptions.noCi` (`--no-ci` on `plan`/`init`/`add`) strips `ci` in `buildPlan`, driving stage-file selection (`ci.yml` omitted unless other constraints still use `ci`), manifest `stages`, and `audit`/`upgrade`/`retire` behavior. Do not change `computePreset` or `ts/ci` bytes for `noCi`; keep `preset` computed from ids and modes only.
- Every command-backed constraint must prove it can fail (`file` selftests only prove file presence/regular-file/non-whitespace content/JSON validity, and `smoke` selftests only prove exit 0). Fixture selftests require `positiveArgs`, `negativeArgs`, and a non-blank `negativeMustContain` matching the real tool's diagnostic text (never rely on exit code alone).
- Match `negativeMustContain` against full command output; `SelftestResult.checks[].output` is only a 4,000-character display excerpt.
- Keep selftest fixtures under `.harness/fixtures/` excluded from normal lint/format/typecheck/test/coverage configs so intentionally broken inputs never fail normal project commands.
- `smoke` selftests only prove `checkCommand` exits 0 (`selftest-smoke` info); do not treat them as proof that a check can fail. `file` selftests (`selftest.mode: 'file'`, `stages: []`, `checkCommand: []`, non-empty `selftest.files` relative paths) check file existence/regular-file/non-whitespace content/JSON validity via `resolveInsideRoot` and never run `checkCommand`; `audit` emits `selftest-file` info and exempts `stages: []` constraints from `report-mode` warnings. `checkCommand: []` is valid only for `file` selftests with `stages: []`.
- `manifest.hooks` is only written when local hook files are tracked (`.githooks/pre-commit` or `.githooks/pre-push`); `init` omits it otherwise (matching `add`/`retire` and `audit`).
- Generated hooks and CI must run mode-aware commands (`expectedWiringText` in `src/core/ratchet.ts`) that `audit` (`src/app/wiring.ts` `hasActiveWiring`) accepts: exact `checkCommand` for `enforce` (no `|| true` or CI `continue-on-error: true`), `cmd || true` in shell hooks and `continue-on-error: true` on CI steps for `report`, and the wrapper command (`node scripts/harness-ratchet.mjs ... -- <checkCommand>`) with no `|| true`/`continue-on-error` for `ratchet`. Always use `expectedWiringText` (never bare `commandToText(checkCommand)`) for `hasActiveWiring` / `wiredAfterApply` / `resolve` checks.
- `npm` commands use `npx --no-install` (fail fast rather than auto-downloading). Changing `checkCommand` prefixes or hook/CI template output requires bumping the affected hook/CI template `version` so `upgrade` updates wiring cleanly.
- `add` must never leave the manifest declaring commands that are unwired on disk: it rewrites unmodified tracked stage files cleanly (with no unresolved `.new` sidecar next to them) and fails with `add-conflict` on locally modified, `manual`, or missing non-`managed` stage files or unresolved `.new` sidecars on stage files to rewrite. `add` with hooks enabled also refuses a non-`.githooks` `core.hooksPath` with `hooks-conflict` (even when local hooks were already tracked); `--no-hooks` never changes `core.hooksPath`. `retire` only deletes unmodified `managed` files exclusive to retired constraints; shared/seeded/locally modified files stay on disk, needed stage files go through `.new` sidecars (`merge-pending` warnings until `resolve`), and targets with an existing conflicting `.new` are left untouched with a `merge-sidecar` notice. Stage-file rewrites (`upgrade`, `add`, `retire`) use `constraintsForRenderedStageFile` (`src/app/wiring.ts`) so already-merged on-disk `pendingMode` wiring is preserved per file.

## Maintaining `fixtures/ts-minimal`

`fixtures/ts-minimal` is a committed, initialized target project, not a scratch example. Its generated files and `.harness/manifest.json` must stay consistent with the current adapter.

When changing templates, constraints, hooks/CI rendering, or `requiredPackages`:

1. Bump the changed templates' `version` values.
2. Bring the fixture up to date via the CLI (for example `node src/cli/main.ts upgrade --root fixtures/ts-minimal --apply`, or re-initialize a clean fixture and copy the result) so manifest hashes and `templateVersion` match. Do not hand-edit generated files to match new templates without updating manifest hashes through the tool.
3. Run `audit` on the fixture (expect 0 errors and 0 warnings) and `selftest` on the fixture (expect all constraints PASS). Review `git status` afterwards so gitignored fixture artifacts are not staged and temporary files are removed.

## Supported scope limits

- Host OS scope: verified on Linux and macOS (CI runs on `ubuntu-latest`); native Windows is not supported yet (`.cmd` spawning of `pnpm`/`npx` and POSIX executable-bit checks are unadapted). On Windows recommend WSL2 (project cloned in the WSL filesystem, CLI/agent/baseline capture run inside WSL). Document native Windows as unsupported in README/SKILL changes unless Windows support is actually implemented and tested.
- TypeScript adapter supports `pnpm`, `npm`, `yarn`, and `bun`. `checkCommand` prefixes: `pnpm exec`, `npx --no-install`, `yarn <bin>` (runs local binary without downloading), `bunx --no-install` (fail fast). `ts/ci` renders per-PM install steps: pnpm via `pnpm/action-setup@v4` (version from `packageManager`, fallback `10`, frozen lockfile), npm via `npm ci`, yarn via `corepack enable` + `setup-node@v4` `cache: yarn` + `yarn install --immutable` for `yarn@>=2` (`--frozen-lockfile` for Yarn 1 or missing spec), bun via `setup-node@v4` (node 24) + `oven-sh/setup-bun@v2` + `bun install --frozen-lockfile`. Yarn Berry projects need `nodeLinker: node-modules` in `.yarnrc.yml` so bare `node scripts/...` hook commands work outside PnP.
- Python projects are detected but fail with `python-not-implemented`; there is no Python adapter yet.
- `ConstraintMode` supports `enforce` (default), `report`, and `ratchet` (selected via `--report`/`--ratchet` on `plan`/`init`/`add`; switched via `upgrade --report`/`--enforce`/`--ratchet`). Mode switches decide atomically per connected component of constraints sharing affected stage files: clean `managed` files are rewritten, modified ones get `.new` sidecars with manifest `mode` unchanged and `pendingMode` recorded (`pendingMode` allows `enforce`/`report`/`ratchet` with non-empty `stages`), and `resolve` promotes `pendingMode` to `mode` only once all stage files on disk wire the mode's expected command (via `expectedWiringText`). `audit` emits a `report-mode` warning while constraints with `stages.length > 0` stay in `report`.
- `ratchet` mode: `checkCommand` in manifest stays the underlying tool command; `ratchetExtractor` (only `ts/lint` `oxlint`, `ts/format` `prettier`, `ts/typecheck` `tsc`, `ts/no-empty-catch` `no-empty-catch`, `ts/architecture` `architecture`, `ts/no-explicit-any` `oxlint` — others fail `invalid-ratchet-constraint`) tells wrapper and `baseline` how to parse output into fingerprint multisets (SHA-256 over file+code+full collapsed message without line/col numbers; `tsc` merges indented continuation lines, normally exits `2` on type errors, and `/^error TS\d+:/` global lines fail closed; `prettier` keeps `[`-prefixed paths; `exitCode === null` or non-zero exit with zero parsed findings always fails closed). Extractor flags (`--format`, `--pretty`, `--check`/`-c` -> `--list-different`) handle `--flag=value` and never swallow a following `-` flag. Wrapper (`scripts/harness-ratchet.mjs`, template `ts/ratchet-wrapper` v3, zero-dep standalone JS) compares against `.harness/ratchet-baseline.json` and verifies its hash equals `manifest.baseline.sha256` (fail closed on mismatch/missing). `baseline` CLI (`src/app/baseline.ts` via `applyChangeSet` `command: 'baseline'`) only initializes missing baseline entries or shrinks existing ones (multiset intersection, never absorbs new violations). When `manifest.baseline` is set, a missing (`baseline-missing`), invalid (`baseline-invalid`), or modified (`baseline-modified`) baseline file is never re-captured — it must be restored from version control. When `manifest.baseline` is undefined, `planBaseline` starts from `{}` (ignoring leftover/planted disk files) and overwrites an existing baseline file via `update`. `upgrade`, `retire`, and `resolve` omit `manifest.baseline` once no constraint has `mode`/`pendingMode` `ratchet` (leaving the on-disk JSON in place; re-entering ratchet then needs `baseline --apply` again). Wrappers and `audit` (`baseline-*` errors) fail closed until baseline exists. Changing wrapper JS output requires bumping `ts/ratchet-wrapper` template version and keeping parser/flag/hash logic in parity with `src/core/ratchet.ts` `parseViolations`/`ratchetExtractorCommand` (covered by parity tests in `tests/ratchet.test.ts`).
