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

The first TypeScript slice pins `typescript@^6.0.3` because the project-owned `no-empty-catch` check uses the TypeScript 6 JavaScript compiler API. TypeScript 7 exposes a different native API; supporting it is a later adapter change.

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

`pnpm run build` compiles `src/` into `dist/` (and `npm pack` runs it automatically via `prepack`). Once installed as a package, the CLI is available as `harness-kit`; from a checkout you can run `node src/cli/main.ts` directly on Node 22.18+ or `node dist/cli/main.js` after building. `pnpm run check` runs Oxlint, the Prettier format check, the whitespace/final-newline check, type checking, the build, and the fast offline test suite (including an offline pack-and-install check of the packaged CLI). `pnpm run test:e2e` runs the real end-to-end suite (`tests/e2e.ts`): it installs the committed fixture's locked dependencies, checks clean temporary projects with both `pnpm` and `npm` (real install, selftest, project `checkCommand`s, git hook execution, and `audit`), and checks subset, `add`, and `retire` lifecycles with real package installs and self-tests, downloading packages from the npm registry. CI runs `pnpm run check` and `pnpm run test:e2e` in separate parallel jobs.

To customize constraints on a project:

- `plan` / `init` accept `--constraints ts/lint,ts/typecheck`, `--exclude ts/coverage`, and `--report ts/lint` (non-blocking rollout via `|| true` in hooks and `continue-on-error: true` in CI). Explicit subsets use preset `custom`.
- When conflicting files already exist, `init --adopt` keeps them unchanged and tracks them as `manual` so `audit` checks their wiring. Run `plan` on an initialized project to see tracked files instead of conflicts.
- `add --constraints a,b` (and optional `--report` / `--adopt` / `--no-hooks`) adds catalog constraints to an initialized project; `retire --constraints a,b` retires them. Both are dry runs by default and apply with `--apply` (plus optional `--selftest`). `add` updates hooks/CI and reports `missingPackages` + `installCommand`; `retire` deletes only unmodified `managed` files exclusive to retired constraints, keeps shared/seeded/locally modified files on disk, and reports `removedPackages` without uninstalling packages.
- npm commands run via `npx --no-install` so missing binaries fail instead of auto-downloading; generated pnpm CI pins `pnpm/action-setup` to the `package.json` `packageManager` version (default `10`).
- `upgrade` reports `notices` for missing files and newer `seeded`/`manual` templates, never silently overwrites modified `managed` files, and defers catalog command changes when modified hook/CI files can only receive `.new` sidecars. After merging sidecars, review `resolve` and apply with `resolve --apply` (`--selftest` can run self-tests after `upgrade/add/retire --apply`, and `selftest --constraints a,b` filters self-tests).

See [docs/architecture.md](docs/architecture.md), [docs/lifecycle.md](docs/lifecycle.md), [docs/manifest.md](docs/manifest.md), and [docs/upgrade.md](docs/upgrade.md).

## License

[MIT](LICENSE) © 2026 YangCai
