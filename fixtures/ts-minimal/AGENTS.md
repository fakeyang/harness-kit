# ts-minimal

Instructions for AI coding agents and contributors working on this repository.

## Commands

- Package manager: pnpm
- Install dependencies: `pnpm install`
- `pnpm exec oxlint .`
- `pnpm exec prettier --check .`
- `pnpm exec tsc --noEmit`
- `pnpm exec vitest run`
- `pnpm exec vitest run --coverage`
- `node scripts/check-no-empty-catch.mjs`
- `node scripts/check-agents-md.mjs`

## Conventions

- Keep changes minimal, reviewable, and consistent with existing project patterns.
- Never commit secrets or credentials; read them from environment variables.
- Keep this file within 150 lines with non-empty Commands and Conventions sections.

## Delivery principles

- Planner (the main agent) clarifies goals, boundaries, and acceptance intent at a high level without prescribing code details.
- Generator completes one coherent change at a time, runs project checks, and self-checks before handing off.
- Evaluator is independent, does not edit the implementation, and verifies with real evidence using capabilities supplied by the host AI tool (or existing project test commands).
- Failed evaluation returns to Generator for rework and re-verification; unverifiable items must be reported honestly to the user, never treated as passing.
- If work does not converge, bring the issue back to the user. Agent creation, communication, and tools belong to the host AI tool.
- harness-kit, hooks, and CI check artifacts and code checks, not agent independence or interaction protocols.
