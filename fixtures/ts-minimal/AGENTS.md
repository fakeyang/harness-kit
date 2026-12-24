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

## Product delivery workflow

- Planner is the main agent: expand a short request into a high-level product and technical spec, split work into sprints, confirm and freeze each sprint contract, and coordinate acceptance while leaving implementation details to the Generator.
- Generator is a separate coding subagent that works on one sprint at a time: implement, run tests, and self-evaluate, then rework any items that fail Evaluator review.
- Evaluator is an independent subagent that did not write the code: confirm testable behavior with Planner before coding; after coding, accept against a fixed local commit SHA by reading the diff and running real checks, choosing CLI, API, database, or Playwright drivers to fit the project type. Judge contract dimensions such as `productDepth`, `functionality`, `visualDesign`, and `codeQuality` against the contract's hard thresholds — any dimension below threshold fails. Evaluator never edits source files and never runs git mutations.
- Git order: Generator self-evaluates, then the main agent creates a local branch commit (no push); Evaluator verifies that fixed commit SHA; rework produces a new commit and a fresh evaluation of the new SHA; only after acceptance does the main agent push or open a PR as authorized by the user.
- Hooks and CI can only check generated artifacts; they cannot prove that Planner, Generator, and Evaluator were genuinely independent agents. Cap rework at 2 rounds, after which Planner reports the remaining disagreements and risks to the user.
