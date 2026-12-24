# harness-kit

English | [简体中文](README.zh-CN.md)

`harness-kit` is a standalone generator and auditor for project-specific harness constraints. It helps an agent and a project owner design constraints, generate repository-owned checks, verify that those checks can actually fail, audit drift, and upgrade generated artifacts safely.

The generated artifacts are copied into the target project and remain owned by that project. The target project does not depend on `harness-kit` at runtime.

## Current scope

The first vertical slice supports TypeScript/Node projects and generates:

- Oxlint lint configuration
- Prettier format configuration
- TypeScript type checking
- Vitest tests and coverage
- Positive and negative selftest fixtures for lint, format, typecheck, test, and coverage
- A project-owned `no-empty-catch` check with positive and negative fixtures
- Git hooks and a GitHub Actions workflow
- `.harness/manifest.json`

Python support arrives after the TypeScript flow is verified end to end.

The first TypeScript slice pins `typescript@^6.0.3` because the project-owned `no-empty-catch` check (and the optional `no-unknown-cast` and `architecture` checks) use the TypeScript 6 JavaScript compiler API. TypeScript 7 exposes a different native API; supporting it is a later adapter change.

## Agent integration (skill and plugins)

`harness-kit` is driven by a CLI, and this repository also ships an agent skill (`skills/harness-kit/SKILL.md`) that teaches coding agents how to interview the project owner, choose constraints, run dry-run plans, get approval, and verify with `selftest` and `audit`. It follows the cross-agent [Agent Skills](https://agentskills.io/specification) standard (`name: harness-kit`, directory `skills/harness-kit/`).

### Install the skill (cross-agent via `npx skills`)

The [`skills`](https://github.com/vercel-labs/skills) installer (Node >=22.20) detects installed agents and places skills into shared/agent directories (`.agents/skills/` for Kimi Code, Codex, Cursor, etc., plus `.claude/skills/` links for Claude Code) and records `skills-lock.json` for team sharing:

```sh
npx skills add fakeyang/harness-kit          # project-level (recommended, committed with team)
npx skills add fakeyang/harness-kit -g       # user-level (all projects)
npx skills add fakeyang/harness-kit --list   # preview before installing
```

Once published to npm and installed as a project devDependency, `npx skills sync -y` also syncs the skill bundled inside `node_modules/harness-kit/skills/` with your dependencies.

### Install as an editor plugin

Both plugin manifests package the same `./skills/` directory (no duplicated skill copy):

- **Kimi Code** (user-level install via `kimi.plugin.json`): run in Kimi Code and then reload:

  ```text
  /plugins install https://github.com/fakeyang/harness-kit
  /reload
  ```

  Invoke manually with `/skill:harness-kit:harness-kit` (or let the model invoke it automatically by description).

- **Claude Code** (`.claude-plugin/plugin.json` and `.claude-plugin/marketplace.json`): run in a shell (or use the matching `/plugin marketplace add` and `/plugin install` commands inside Claude Code):
  ```sh
  claude plugin marketplace add fakeyang/harness-kit
  claude plugin install harness-kit@harness-kit
  ```
  Invoke in a Claude Code session with `/harness-kit:harness-kit`.

### CLI prerequisite

The skill contains workflow instructions only; running constraints requires the `harness-kit` CLI (Node >=22.18). The package is **not yet published to npm** (the npm name is currently unregistered). Until it is published, install the CLI from a checkout:

```sh
git clone https://github.com/fakeyang/harness-kit.git
cd harness-kit
pnpm install
pnpm run build
npm install -g .
```

For a local directory, `npm install -g .` symlinks the checkout into global `node_modules` without running `prepack`; without a prebuilt `dist/cli/main.js` it does not even create the global `bin` link. Build `dist/` first as shown above, keep the checkout directory in place afterwards, and ensure the npm global bin directory is on `PATH`.

After npm publication, `npm install -g harness-kit` (global) or `pnpm add -D harness-kit` (project-local `pnpm exec harness-kit`) can be used instead. Do not run `init` at a repository root you only wanted to inspect; `plan` is read-only.

### Windows users: use WSL2

harness-kit is currently verified on Linux and macOS (CI runs on `ubuntu-latest`), and **native Windows is not supported yet** (direct `.cmd` spawning for `pnpm`/`npx` and POSIX executable-bit checks are not yet adapted). The recommended way to use harness-kit on Windows is inside **WSL2**:

1. Install a WSL2 distribution such as Ubuntu (`wsl --install` in an elevated PowerShell, then restart if prompted).
2. Inside the WSL terminal, install Node.js >=22.18, `git`, and `pnpm` (or use `npm`).
3. Clone both the harness-kit checkout and your target project into the **WSL filesystem** (for example `~/code/harness-kit` and `~/code/my-app`), **not** under `/mnt/c/...` — `/mnt/c` is slower and mixes Windows filesystem permission semantics.
4. Run the CLI installation steps above (`pnpm install && pnpm run build` then `npm install -g .` from the checkout) inside the WSL terminal, and run all `harness-kit` commands (`plan`, `init`, `add`, `baseline`, `selftest`, `audit`, `upgrade`, `resolve`) from inside WSL. If you use an AI coding agent, run that agent's session inside WSL as well so its commands and git hooks execute in the same Linux environment.

Capture ratchet baselines (`baseline --apply`) in the same Linux/WSL environment as CI so violation fingerprints do not drift between operating systems. Once the package is published to npm, you can replace the checkout install step with `npm install -g harness-kit` inside WSL.

## Development

```sh
pnpm install
pnpm run build
pnpm run harness -- inspect --root fixtures/ts-minimal
pnpm run harness -- plan --root fixtures/ts-minimal
pnpm run harness -- init --root fixtures/ts-minimal
pnpm run harness -- add --root fixtures/ts-minimal --constraints ts/coverage
pnpm run harness -- retire --root fixtures/ts-minimal --constraints ts/coverage
pnpm run harness -- selftest --root fixtures/ts-minimal
pnpm run harness -- audit --root fixtures/ts-minimal
pnpm run harness -- upgrade --root fixtures/ts-minimal
```

`pnpm run build` compiles `src/` into `dist/` (and `npm pack` runs it automatically via `prepack`). Once installed as a package, the CLI is available as `harness-kit`; from a checkout you can run `node src/cli/main.ts` directly on Node 22.18+ or `node dist/cli/main.js` after building. `pnpm run check` runs Oxlint, the Prettier format check, the whitespace/final-newline/document-length check, type checking, the build, and the fast offline test suite (including an offline pack-and-install check of the packaged CLI). `pnpm run test:e2e` runs the real end-to-end suite (`tests/e2e.ts`): it installs the committed fixture's locked dependencies, checks clean temporary projects with `pnpm` and `npm` (default minimal selection), with `yarn` (a `ts/lint` + `ts/format` + `ts/typecheck` subset that also verifies `.yarn` artifacts are ignored by lint/format), and with `bun` (a `ts/lint` + `ts/typecheck` subset; real install, selftest, project `checkCommand`s, git hook execution and failure blocking, and `audit`), and checks subset, `add`, and `retire` lifecycles with real package installs and self-tests, downloading packages from the npm registry. CI runs `pnpm run check` and `pnpm run test:e2e` in separate parallel jobs.

To customize constraints on a project:

- `plan` / `init` accept `--preset minimal` (default: seven constraints — the six `ts/*` constraints plus `repo/agents-md`, adding zero extra npm packages) or `--preset governance` (`repo/agents-md`, `repo/pr-template`, `repo/issue-templates`, `repo/dependabot`, all with zero extra npm packages). `repo/agents-md` is the only `repo/*` constraint in default `minimal` (chosen so every new default project gets a workflow convention and deterministic `AGENTS.md` check without new dependencies); the other three governance items stay opt-in outside `minimal`. `repo/agents-md` seeds `AGENTS.md` (including an instruction-level `## Product delivery workflow` section: Planner main agent expands a short request into a high-level spec and freezes sprint contracts; Generator subagent implements one sprint at a time with tests and self-evaluation; independent read-only Evaluator subagent confirms testable behavior before coding and verifies a fixed local commit SHA after coding by reading the diff and running CLI/API/DB/Playwright checks against contract dimensions `productDepth`, `functionality`, `visualDesign`, `codeQuality` and hard thresholds, never editing source or running git mutations; git order is self-eval -> main-agent local commit without push -> fixed-SHA acceptance -> rework commit and re-check, capped at 2 rework rounds before Planner reports disagreements to the user, and push/PR only after acceptance with user authorization; hooks/CI check artifacts only and cannot prove three independent agents) plus a zero-dependency check on `pre-push` and `ci` requiring non-empty `## Commands` and `## Conventions` sections and <=150 lines. The other three seed `seeded` GitHub files only (PR template with unverified-items section, issue templates without hardcoded GitHub Issue Types, Dependabot for `github-actions` + `npm` with weekly schedule and 7-day cooldown) and use `selftest.mode: "file"` (`audit` reports `selftest-file` info, not a command gate). `--preset` is mutually exclusive with `--constraints`/`--exclude`. Existing `seeded` `AGENTS.md` files are skipped byte-for-byte and left untracked, but the generated `check-agents-md.mjs` in `pre-push`/CI still validates their existing sections and line count at run time. `--exclude repo/agents-md` opts out with `preset: "custom"`. Legacy manifests with the old six constraints recompute from `preset: "minimal"` to `"custom"` on `upgrade`/`add`/`retire`/`resolve` manifest writes; `upgrade` never auto-adds `repo/agents-md` (use `add --constraints repo/agents-md --apply` to opt in on an existing project). Optional `repo/sprint-contract` is outside both `minimal` and `governance` (`category: "test"`, `stages: []`, default `enforce`, zero extra npm packages, no ratchet): it generates a managed executable `scripts/check-sprint-evidence.mjs`, seeded `docs/sprints/README.md` plus `example.contract.json`/`example.evaluation.json` (hash-matched and passing so the default command exits 0 right after `init`), and good/bad fixture directory pairs. Its `fixture` selftest passes the good directory alone and the bad directory alone (schema-valid and hash-matching but failing `functionality` threshold with `negativeMustContain: "evaluation failed: functionality"`). It pairs `<stem>.contract.json` and `<stem>.evaluation.json` in `docs/sprints` (or positional directory args), checking frozen schema, exact raw-byte `contractSha256` (any whitespace byte change fails), 40-hex `commitSha` format, `contractId`, exact acceptance id sets (required failures block, optional failures do not), ordered `commandResults` prefix matching `contract.commands` with every result exit 0 (extras allowed but also must exit 0), empty `unverified`, and `score >= threshold` for the four dimensions (`visualDesign.score` may be `null` only when its threshold is 0). `evaluation.passed` must equal the computed result; mismatches emit `passed mismatch`, and valid failing evaluations exit 1 with `evaluation failed: ...`. Missing evaluations, orphan evaluations, and no-contract directories fail. Because `stages: []`, it wires and rewrites no hooks/CI, `--report` emits no `report-mode` warning, `--no-ci` changes nothing, and `--ratchet` fails `invalid-ratchet-constraint`; run `node scripts/check-sprint-evidence.mjs` directly or in a project-owned CI job. It never executes contract `commands` or git, and `commitSha` is format-only — passing cannot prove commands ran, evidence is truthful, the commit matches the tested code, or agents were independent. `retire` deletes its `managed` script/fixtures and leaves `seeded` `docs/sprints/` files untracked on disk. Optional `ts/playwright-evaluation` is outside both `minimal` and `governance` (`category: "test"`, `stages: []`, default `enforce`, `packages: ['@playwright/test']` in `ALL_REQUIRED_PACKAGES`, no `ratchetExtractor`). It adds a seeded `playwright.harness.config.ts` (`testDir: './e2e'`, `reporter: 'list'` so runs never start an HTML report server or generate HTML reports, `outputDir` under `node_modules/.cache/harness-playwright/project` so outputs stay in ignored `node_modules` rather than root `test-results`/`playwright-report`, `baseURL` from `HARNESS_EVALUATION_BASE_URL ?? 'http://127.0.0.1:3000'`, `trace: 'retain-on-failure'`, `screenshot: 'only-on-failure'`, and **no** `webServer` — configure `webServer` or start the app/set the env URL yourself), a seeded `e2e/example.spec.ts` (`page.goto('/')` + body visible; `.spec.ts` outside `src/` so default Vitest `include: ['src/**/*.test.ts']` never picks it up, and outside default `tsconfig.json` `include: ['src/**/*.ts', 'vitest.config.ts']` along with `playwright.harness.config.ts` — Playwright transpiles them itself; shared tsconfig/Vitest templates are unchanged), and four managed `.harness/fixtures/playwright/` files (config resolving paths with `node:path` `resolve(process.cwd(), ...)` — ESM/CJS compatible, no `import.meta`/`__dirname` — Chromium headless, `workers: 1`, `reporter: 'list'`, `webServer` on `127.0.0.1:4179` with `reuseExistingServer: false`, plus `server.mjs` serving `<h1>Harness evaluation ready</h1>` via `node:http` only on `127.0.0.1:4179`, `good.spec.ts` asserting that heading, and `bad.spec.ts` asserting absent `Intentional missing heading` with `negativeMustContain: "Intentional missing heading"`). Selftest passes only the good or bad `.spec.ts` positional argument (no flags), so Playwright runs just that one spec in its own fixture browser/server setup. Like other `stages: []` command constraints it wires no hooks/CI, allows `--report` without `report-mode` warnings, ignores `--no-ci`, and rejects `--ratchet` (`invalid-ratchet-constraint`). **Important:** the npm package `@playwright/test` does **not** bundle browsers — after installing packages you must explicitly install Chromium (`pnpm exec playwright install chromium`, or `pnpm exec playwright install --with-deps chromium` on Linux CI/WSL2 Debian/Ubuntu where OS libraries are needed), and run `node`/`pnpm exec playwright test --config playwright.harness.config.ts` (or `HARNESS_EVALUATION_BASE_URL=...`) against a running app. Playwright results/traces/screenshots are **browser evaluation evidence**, not a `repo/sprint-contract` product evaluation report (they can be cited as evidence inside one). `retire` deletes the managed fixture files and leaves seeded config/example untracked on disk; `removedPackages` lists `@playwright/test` but `retire` never uninstalls packages or browser caches. Native Windows is unsupported — use WSL2. Two optional catalog constraints are outside `governance` preset: `repo/pr-ai-declaration` (`.github/PULL_REQUEST_TEMPLATE/ai-declaration.md`, an extra selectable PR template with an AI declaration table) and `repo/github-agents-md` (`.github/AGENTS.md` for CI/agent guardrails). Another optional TypeScript constraint `ts/no-unknown-cast` is outside `minimal`: a `typescript@^6.0.3` AST script on `pre-push`/`ci` rejecting `as unknown` casts (including `as (unknown)` and `<unknown>` forms; supports `enforce`/`report`, not `ratchet`). Optional `ts/architecture` adds a TypeScript 6 AST dependency-direction check on `pre-push`/`ci`, configured by seeded `.harness/architecture.json` `{ from, forbid }` directory rules. It covers relative imports, re-exports, dynamic imports, import-equals, and `require`; package imports and tsconfig aliases are not resolved. It supports `enforce`, `report`, `ratchet`, and `--no-ci`. Optional `ts/no-explicit-any` uses a separate managed `.oxlintrc-no-explicit-any.json` on `pre-commit`/`ci`, leaving the shared `.oxlintrc.json` unchanged; it supports `enforce`, `report`, `ratchet`, and `--no-ci`.
- `plan` / `init` also accept `--constraints ts/lint,ts/typecheck` (any catalog ids, including the `repo/*` governance and optional constraints), `--exclude ts/coverage`, and `--report ts/lint` (non-blocking rollout via `|| true` in hooks and `continue-on-error: true` in CI). Explicit subsets and `--report` selections use preset `custom`, and `audit` emits a `report-mode` warning until constraints are tightened with `upgrade --enforce ts/lint --apply` (or set via `upgrade --report`). Locally modified stage files receive `.new` sidecars and finish through merge + `resolve --apply`.
- `--no-ci` (on `plan`/`init`/`add`) records effective `stages` without `ci` in `manifest.constraints[].stages` and skips generating `.github/workflows/ci.yml` (config files, `checkCommand`, and self-tests still run/generate; `ts/coverage` becomes a `stages: []` constraint with its config and fixture selftest intact). `audit` checks only declared `stages`, `upgrade` preserves them, and `retire` cleans unused stage files. If other constraints on `add` still use `ci`, existing `ci.yml` stays and is not rewritten by `add --no-ci`. `preset` labels are unchanged (`computePreset` compares ids and `mode`, not `stages`). Use `--no-ci` for hook-only setups (e.g. non-GitHub repos); `--no-hooks` by contrast only avoids changing `core.hooksPath`.
- `plan` / `init` / `add` accept `--ratchet ts/lint` and `upgrade` accepts `upgrade --ratchet ts/lint --apply` (also `upgrade --enforce` to switch back) for ratchet-capable command constraints (`ts/lint`, `ts/format`, `ts/typecheck`, `ts/no-empty-catch`, `ts/architecture`, `ts/no-explicit-any`): hook/CI run a generated baseline wrapper (`scripts/harness-ratchet.mjs`) that compares violation fingerprints against `.harness/ratchet-baseline.json` and blocks new violations while allowing grandfathered ones. After installing packages, run `harness-kit baseline` (dry run) then `harness-kit baseline --apply` to capture initial baselines and commit `.harness/ratchet-baseline.json` with `manifest.json`. Ratchet hooks and `audit` fail closed (`baseline-missing` / `baseline-modified` errors) until a valid baseline exists; `add --ratchet --apply` and `upgrade --ratchet --apply` exit non-zero on post-apply `audit` errors (`baseline-missing` before initial capture), so run `baseline --apply` as a separate following step (not chained with `&&`); `baseline --apply` only captures initial baselines or shrinks existing ones (never absorbs new violations) and exits non-zero when its post-apply `audit` reports errors (warnings alone do not); a recorded baseline that is missing, corrupted, or hand-edited must be restored from version control rather than re-captured, and switching all ratchet constraints back to `enforce`/`report` clears `manifest.baseline` so re-entering ratchet needs a fresh `baseline --apply`. Fingerprints ignore line numbers for `oxlint`/`tsc` (with multi-line `tsc` messages merged) and per-file paths for `prettier`/`no-empty-catch`.
- When conflicting files already exist, `init --adopt` keeps them unchanged and tracks them as `manual` so `audit` checks their wiring (and expected hook executable bits via the template `mode`, without chmodding adopted files). Run `plan` on an initialized project to see tracked files instead of conflicts.
- `add --constraints a,b` (and optional `--report` / `--adopt` / `--no-hooks`) adds catalog constraints to an initialized project; `retire --constraints a,b` retires them. Both are dry runs by default and apply with `--apply` (plus optional `--selftest`). `add` updates hooks/CI and reports `missingPackages` + `installCommand`; it fails preflight with `add-conflict` on locally modified, `manual`, or missing non-`managed` stage files or unresolved `.new` sidecars on stage files it would rewrite (merge and `resolve --apply` sidecars first), and with `hooks-conflict` on a non-`.githooks` `core.hooksPath` unless `--no-hooks` is passed (which never changes `core.hooksPath`). `retire` deletes only unmodified `managed` files exclusive to retired constraints, keeps shared/seeded/locally modified files on disk, and reports `removedPackages` without uninstalling packages.
- Package managers: `pnpm`, `npm`, `yarn`, and `bun` are supported. Commands run via `pnpm exec`, `npx --no-install`, `yarn <bin>`, or `bunx --no-install` so missing binaries fail instead of auto-downloading. Generated CI renders per-PM install steps: pnpm pins `pnpm/action-setup@v4` to the `package.json` `packageManager` version (default `10`) with `pnpm install --frozen-lockfile`; npm uses `npm ci`; yarn runs `corepack enable` with `actions/setup-node@v4` `cache: yarn` and `yarn install --immutable` for `yarn@>=2` (`--frozen-lockfile` for Yarn 1 or missing `packageManager` spec); bun uses `actions/setup-node@v4` (Node 24), `oven-sh/setup-bun@v2`, and `bun install --frozen-lockfile`. Yarn Berry projects need `nodeLinker: node-modules` in `.yarnrc.yml` (hooks run `node scripts/...` outside Yarn PnP). Generated `.oxlintrc.json` and `.prettierignore` ignore `.yarn` so tracked `.yarn/releases` and `.yarn/sdks` are not linted or format-checked.
- `upgrade` reports `notices` for missing files and newer `seeded`/`manual` templates, never silently overwrites modified `managed` files, and defers catalog command changes when modified hook/CI files can only receive `.new` sidecars. After merging sidecars, review `resolve` and apply with `resolve --apply` (`--selftest` can run self-tests after `upgrade/add/retire --apply`, and `selftest --constraints a,b` filters self-tests). If `resolve` runs on an unmerged target, it removes only the sidecar with a warning and keeps the previous baseline hash and `templateVersion`, so local edits stay protected by `merge` on a later `upgrade`.

For the core constraint model, invariants, and a worked lifecycle example, read [docs/methodology.md](docs/methodology.md) ([中文](docs/methodology.zh-CN.md)). Detailed references: [docs/architecture.md](docs/architecture.md), [docs/lifecycle.md](docs/lifecycle.md), [docs/manifest.md](docs/manifest.md), and [docs/upgrade.md](docs/upgrade.md).

## License

[MIT](LICENSE) © 2026 YangCai
