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

- For development tasks that change code, tests, templates, or generated behavior, the host AI tool should use separate Planner, Generator, and Evaluator agents or independent execution contexts when it supports them.
- Planner may be the main coordinating agent but does not implement the change; it clarifies goals, scope, non-goals, and verifiable acceptance criteria without prescribing code details.
- Generator completes one coherent change at a time, adds appropriate regression tests, runs relevant project checks, and reports actual results. Generator self-checks are not independent acceptance.
- Evaluator is a fresh, independent, read-only agent that did not plan or implement the change; it reviews the actual diff and verifies acceptance criteria with execution evidence.
- Failed evaluation returns to Generator for rework and re-verification. Acceptance criteria without supporting evidence remain unverified and must not be reported as passed.
- Never simulate role separation or present one agent's role-playing as independent evaluation.
- If separate agents are unavailable, run applicable project checks and explicitly report that independent evaluation was not performed.
- If work does not converge, bring the issue back to the user. Agent creation, communication, and tools belong to the host AI tool.
- harness-kit, hooks, and CI check artifacts and code checks; they do not create agents or prove agent independence.
