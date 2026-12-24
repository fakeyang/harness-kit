# harness-kit

[English](README.md) | 简体中文

`harness-kit` 是一个独立的生成器和审计器，用于为具体项目设计、生成、验证和升级 harness 约束。它帮助 agent 和项目负责人一起设计约束、生成由项目自己维护的检查、验证这些检查确实能够失败、审计约束与生成物是否发生漂移，并安全地升级生成产物。

生成的产物会复制到目标项目中，由该项目长期维护。目标项目在运行时不依赖 `harness-kit`。

## 当前范围

首个垂直切片支持 TypeScript/Node 项目，可以生成：

- Oxlint lint 配置
- Prettier 格式配置
- TypeScript 类型检查
- Vitest 测试与覆盖率
- 针对 lint、format、typecheck、test、coverage 的正例与负例自测 fixture
- 项目自有的 `no-empty-catch` 检查及其正例、负例 fixture
- Git hooks 与 GitHub Actions workflow
- `.harness/manifest.json`

Python 支持将在 TypeScript 流程完成端到端验证后加入。

首个 TypeScript 切片固定使用 `typescript@^6.0.3`，因为项目自有的 `no-empty-catch` 检查（以及可选的 `no-unknown-cast`、`architecture` 检查）使用了 TypeScript 6 的 JavaScript 编译器 API。TypeScript 7 提供了不同的原生 API，相关支持属于后续适配器改动。

## Agent 集成（技能与插件）

`harness-kit` 的核心是 CLI，本仓库同时附带一个面向 agent 的技能文件（`skills/harness-kit/SKILL.md`），教 agent 如何访谈项目负责人、挑选约束、先跑 dry-run 计划并征得同意，最后用 `selftest` 和 `audit` 验证。它遵循跨 agent 的 [Agent Skills](https://agentskills.io/specification) 开放规范（`name: harness-kit`，目录为 `skills/harness-kit/`）。

### 安装技能（跨 agent 通用：`npx skills`）

[`skills`](https://github.com/vercel-labs/skills) 安装器（需要 Node >=22.20）会自动检测已安装的 agent，把技能放进共享目录或对应 agent 目录（Kimi Code、Codex、Cursor 等放到 `.agents/skills/`，Claude Code 额外链接到 `.claude/skills/`），并生成 `skills-lock.json` 方便团队锁定版本共享：

```sh
npx skills add fakeyang/harness-kit          # 项目级安装（推荐，随团队仓库提交共享）
npx skills add fakeyang/harness-kit -g       # 用户级安装（对所有项目生效）
npx skills add fakeyang/harness-kit --list   # 安装前先预览可发现的技能
```

等后续发布到 npm 并作为项目 devDependency 安装后，也可以运行 `npx skills sync -y` 把 `node_modules/harness-kit/skills/` 里随包附带的技能同步到 agent 目录。

### 作为编辑器插件安装

两种插件清单都指向同一份 `./skills/` 目录，不会重复维护技能内容：

- **Kimi Code**（通过 `kimi.plugin.json` 安装，用户级生效）：在 Kimi Code 里执行后重载：

  ```text
  /plugins install https://github.com/fakeyang/harness-kit
  /reload
  ```

  可手动用 `/skill:harness-kit:harness-kit` 调用，或让模型根据 `description` 自动触发。

- **Claude Code**（`.claude-plugin/plugin.json` 与 `.claude-plugin/marketplace.json`）：在 shell 中执行（或在 Claude Code 会话内使用对应的 `/plugin marketplace add` 和 `/plugin install` 命令）：
  ```sh
  claude plugin marketplace add fakeyang/harness-kit
  claude plugin install harness-kit@harness-kit
  ```
  在 Claude Code 会话中用 `/harness-kit:harness-kit` 调用。

### 前置条件：安装 CLI

技能文件只是给 agent 看的操作说明，真正执行约束生成和检查还需要 `harness-kit` CLI（Node >=22.18）。**目前包尚未发布到 npm**（npm 上的包名当前还未注册）。在发布之前，可以先从仓库源码安装 CLI：

```sh
git clone https://github.com/fakeyang/harness-kit.git
cd harness-kit
pnpm install
pnpm run build
npm install -g .
```

对本地目录执行 `npm install -g .` 时，npm 只会把源码目录软链到全局 `node_modules`，**不会执行 `prepack`**；如果事先没有 `dist/cli/main.js`，npm 连全局 `bin` 链接都不会生成。因此必须像上面一样先 `pnpm run build` 再全局安装，安装后也要保留源码目录不要移动或删除，并确认 npm 全局 bin 目录在 `PATH` 中。

等发布到 npm 后，即可改用 `npm install -g harness-kit`（全局）或 `pnpm add -D harness-kit`（项目局部 `pnpm exec harness-kit`）。在只想查看配置的仓库根目录不要运行 `init`，用只读的 `plan`。

### Windows 用户：推荐使用 WSL2

harness-kit 目前在 Linux 和 macOS 上验证（CI 跑在 `ubuntu-latest`），**暂不支持原生 Windows**（直接启动 `pnpm`/`npx` 的 `.cmd` shim、以及 POSIX 可执行位检查尚未适配）。在 Windows 上推荐使用 **WSL2** 方式：

1. 在管理员 PowerShell 里执行 `wsl --install` 安装一个 WSL2 发行版（例如 Ubuntu），按提示重启。
2. 进入 WSL 终端，在其中安装 Node.js >=22.18、`git` 和 `pnpm`（或使用 `npm`）。
3. 把 harness-kit 源码仓库和你的目标项目都克隆到 **WSL 文件系统**里（例如 `~/code/harness-kit` 和 `~/code/my-app`），**不要放在 `/mnt/c/...`**——`/mnt/c` 跨文件系统速度慢，且权限位语义混杂。
4. 在 WSL 终端里按上面步骤安装 CLI（源码目录里先 `pnpm install && pnpm run build` 再 `npm install -g .`），并在 WSL 里执行所有 `harness-kit` 命令（`plan`、`init`、`add`、`baseline`、`selftest`、`audit`、`upgrade`、`resolve`）。如果使用 AI 编码 Agent，也请让该 Agent 会话运行在 WSL 内，确保它执行的命令和 git hook 都处于同一个 Linux 环境。

ratchet 基线（`baseline --apply`）请在与 CI 相同的 Linux/WSL 环境里捕获，避免违规指纹跨操作系统漂移。等包发布到 npm 后，WSL 内也可以把源码安装替换为 `npm install -g harness-kit`。

## 开发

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

`pnpm run build` 会把 `src/` 编译到 `dist/`（`npm pack` 会通过 `prepack` 自动执行构建）。作为包安装后可直接使用 `harness-kit` 命令；在仓库内可在 Node 22.18+ 上直接运行 `node src/cli/main.ts`，或构建后运行 `node dist/cli/main.js`。`pnpm run check` 会依次执行 Oxlint、Prettier 格式检查、空白符/末尾换行/文档行数上限检查、类型检查、构建和快速离线测试（包含打包后离线安装并从 `node_modules/.bin` 运行的验证）。`pnpm run test:e2e` 跑真实端到端测试（`tests/e2e.ts`）：安装已提交 fixture 的锁定依赖，并在全新临时项目上分别用 `pnpm` 和 `npm`（默认 minimal 全量）、`yarn`（`ts/lint` + `ts/format` + `ts/typecheck` 子集，并验证 `.yarn` 产物被 lint/format 忽略）以及 `bun`（`ts/lint` + `ts/typecheck` 子集）实测完整链路（真实安装、selftest、项目级 `checkCommand`、git hook 执行与违规拦截、`audit`）以及子集、`add`、`retire` 生命周期链路，会从 npm registry 下载依赖。CI 将 `pnpm run check` 和 `pnpm run test:e2e` 放在两个并行 job 中运行。

在目标项目上按需定制约束：

- `plan` / `init` 支持 `--preset minimal`（默认：7 个约束——6 个 `ts/*` 约束加 `repo/agents-md`，不新增 npm 包依赖）或 `--preset governance`（包含 `repo/agents-md`、`repo/pr-template`、`repo/issue-templates`、`repo/dependabot`，均不新增 npm 包依赖）。`repo/agents-md` 是默认 `minimal` 中唯一的 `repo/*` 约束（理由是它不增加依赖，却能让每个新项目自带 agent 交付流程约定和确定的 `AGENTS.md` 检查）；其余三个治理项仍只在 `governance` 中可选。`repo/agents-md` 生成 `seeded` 的 `AGENTS.md` 骨架（含指令级 `## Product delivery workflow` 小节：Planner 主 agent 把短需求扩成高层规格、拆分并冻结 sprint contract；Generator 子 agent 一次做一个 sprint，负责实现、测试、自评和返工；独立的只读 Evaluator 子 agent 在编码前确认可测试行为，编码后针对固定本地 commit SHA 验收，阅读 diff 并运行 CLI/API/DB/Playwright 真实检查，按 `productDepth`、`functionality`、`visualDesign`、`codeQuality` 等 contract 维度和硬阈值判定，不改源码、不做 git mutation；Git 时序为自评 -> 主 agent 本地建 commit 不 push -> 固定 SHA 验收 -> 返工新 commit 重评，最多 2 轮返工后由 Planner 向用户报告分歧，验收通过且经用户授权后由主 agent push/PR；hook/CI 只能检查生成物，不能证明三个 agent 真实独立），并在 `pre-push` 和 `ci` 上挂零新增依赖检查（要求 `## Commands`、`## Conventions` 小节非空且全文不超过 150 行）；后三个只生成 `seeded` GitHub 文件（PR 模板含未验证项小节、不带 `type:` 硬编码的 issue 模板、`github-actions` + `npm` 每周更新且带 7 天冷却的 Dependabot），自检用 `selftest.mode: "file"`（`audit` 报 `selftest-file` info，只证明文件存在非空）。`--preset` 不能与 `--constraints`/`--exclude` 同用。磁盘上已有的 `seeded` `AGENTS.md` 跳过生成、原字节保留且不纳入跟踪，但生成到 `pre-push`/CI 的 `check-agents-md.mjs` 在运行时会校验这份已有文件的章节和行数。`--exclude repo/agents-md` 可退出默认项并得到 `preset: "custom"`。旧 6 约束 manifest 在 `upgrade`/`add`/`retire`/`resolve` 重算 preset 时会从 `"minimal"` 变为 `"custom"`；`upgrade` 从不自动补加 `repo/agents-md`（老项目可用 `add --constraints repo/agents-md --apply` 主动采纳）。可选 `repo/sprint-contract` 不在 `minimal` 也不在 `governance` 内（`category: "test"`、`stages: []`、默认 `enforce`、零新增 npm 包、不支持 ratchet）：生成 managed 可执行脚本 `scripts/check-sprint-evidence.mjs`、`seeded` 的 `docs/sprints/README.md` 和 `example.contract.json`/`example.evaluation.json`（哈希匹配且通过，init 后默认命令直接退出 0），以及 good/bad 目录 fixture 对。它的 `fixture` selftest 的 positive/negative args 只放 good 目录或 bad 目录（无 flag）；bad fixture schema 合法、哈希匹配，但 `functionality` 分数低于阈值且 `passed: false`，因此 `negativeMustContain` 命中业务文案 `evaluation failed: functionality`。脚本默认扫描 `docs/sprints`（或位置参数目录），配对同目录顶层 `<stem>.contract.json` 与 `<stem>.evaluation.json`，校验 frozen schema、原始字节 `contractSha256`（多一个空格字节也失败）、40 位小写 hex `commitSha` 格式、`contractId`、与 contract 完全一致的 acceptance id 集合（缺/多/重复/未知拒绝；required 失败阻断、optional 失败不阻断）、`commandResults` 前 N 项与 `contract.commands` 按顺序完全一致（允许多余诊断命令，但所有结果含额外项 exitCode 必须为 0）、`unverified` 为空、四维 `score >= threshold`（仅 `thresholds.visualDesign === 0` 时 `visualDesign.score` 可为 `null`）。`evaluation.passed` 必须等于计算结果：不一致输出 `passed mismatch` 诊断，schema 合法但业务不通过退出 1 并输出 `evaluation failed: ...`；目录无 contract、缺 evaluation、orphan evaluation 都失败。因为 `stages: []`，它不接也不改 hook/CI，`--report` 不产生 `report-mode` 警告，`--no-ci` 不影响，`--ratchet` 报 `invalid-ratchet-constraint`；需直接运行 `node scripts/check-sprint-evidence.mjs` 或由项目自有 CI 步骤调用（`selftest` 只跑 fixture）。脚本从不执行 contract 声明的 `commands` 或 git，`commitSha` 只查格式——通过检查不能证明命令真的执行过、证据真实、commit 存在且包含被测代码或 agent 相互独立。`retire` 删除其 `managed` 脚本/fixtures，保留 `seeded` `docs/sprints/` 文件在磁盘并取消跟踪。可选 `ts/playwright-evaluation` 不在 `minimal` 也不在 `governance` 内（`category: "test"`、`stages: []`、默认 `enforce`、`packages: ['@playwright/test']` 并已同步进 `ALL_REQUIRED_PACKAGES`、不支持 ratchet）：新增 `seeded` 的 `playwright.harness.config.ts`（`testDir: './e2e'`、`reporter: 'list'` 避免生成 HTML 报告或挂起 report server、`outputDir` 放在 `node_modules/.cache/harness-playwright/project` 下从而落入已被忽略的 `node_modules` 而不是在项目根留下未忽略的 `test-results`/`playwright-report`、`baseURL` 取 `HARNESS_EVALUATION_BASE_URL ?? 'http://127.0.0.1:3000'`、`trace: 'retain-on-failure'`、`screenshot: 'only-on-failure'`，且**不预置** `webServer`——由你自行配置 `webServer` 或先启动应用/设置环境变量 URL）、`seeded` 的 `e2e/example.spec.ts`（`page.goto('/')` + body 可见断言；`.spec.ts` 后缀且在 `src/` 外，默认 Vitest `include: ['src/**/*.test.ts']` 不会匹配，且它和 `playwright.harness.config.ts` 都不在默认 `tsconfig.json` `include: ['src/**/*.ts', 'vitest.config.ts']` 内——由 Playwright 自身转译 TS，共享 tsconfig/Vitest 模板不改），以及 4 个 `managed` 的 `.harness/fixtures/playwright/` 文件（fixture 配置用 `node:path` 的 `resolve(process.cwd(), ...)` 基于项目根解析路径，不依赖 `import.meta`/`__dirname`，兼容 ESM/CJS 项目，Chromium headless、`workers: 1`、`reporter: 'list'`、`webServer` 监听 `127.0.0.1:4179` 且 `reuseExistingServer: false`；`server.mjs` 用 `node:http` 仅监听 `127.0.0.1:4179` 返回含 `<h1>Harness evaluation ready</h1>` 的页面；`good.spec.ts` 断言该 heading；`bad.spec.ts` 断言不存在的 `Intentional missing heading` 并配 `negativeMustContain: "Intentional missing heading"`）。selftest 的 positive/negative args 只放对应 `.spec.ts` 位置参数（无 flag），Playwright 每次只运行对应那一个 spec。与其他 `stages: []` 命令约束一样不接 hook/CI，`--report` 不产生 `report-mode` 警告，`--no-ci` 不影响，`--ratchet` 报 `invalid-ratchet-constraint`。**注意：** npm 包 `@playwright/test` 本身**不附带浏览器**——装完包后必须显式安装 Chromium（macOS/WSL2 用 `pnpm exec playwright install chromium`，Debian/Ubuntu Linux CI 需要系统库时用 `pnpm exec playwright install --with-deps chromium`），并在应用已启动的前提下运行 `playwright test --config playwright.harness.config.ts`（或设 `HARNESS_EVALUATION_BASE_URL`）。Playwright 结果/trace/截图只是**浏览器评价证据**，不等于 `repo/sprint-contract` 产品评价报告（可作为证据写进后者的 evidence 字段）。`retire` 删除 managed fixture、保留 seeded 配置/示例在磁盘并取消跟踪；`removedPackages` 会列出 `@playwright/test`，但 `retire` 从不自动卸载包或清理浏览器缓存。原生 Windows 不支持——请用 WSL2。目录中还有两个可选约束不在 `governance` preset 内：`repo/pr-ai-declaration`（`.github/PULL_REQUEST_TEMPLATE/ai-declaration.md`，额外可选的带 AI 声明表 PR 模板）和 `repo/github-agents-md`（`.github/AGENTS.md` CI 与 agent 约定）。另有一个可选 TS 约束 `ts/no-unknown-cast` 也不在 `minimal` 内：用 `typescript@^6.0.3` AST 脚本在 `pre-push`/`ci` 上禁止 `as unknown` 强转（含 `as (unknown)` 和 `<unknown>` 形式；支持 `enforce`/`report`，不支持 `ratchet`）。可选 `ts/architecture` 在 `pre-push`/`ci` 上运行 TypeScript 6 AST 依赖方向检查，规则由 `seeded` 的 `.harness/architecture.json` 中的 `{ from, forbid }` 目录配置决定；覆盖相对导入、再导出、动态导入、import-equals 和 `require`，不解析包导入与 tsconfig 路径别名。支持 `enforce`、`report`、`ratchet` 和 `--no-ci`。可选 `ts/no-explicit-any` 在 `pre-commit`/`ci` 上使用独立 managed 配置 `.oxlintrc-no-explicit-any.json`，不改动共享 `.oxlintrc.json`；支持 `enforce`、`report`、`ratchet` 和 `--no-ci`。
- `plan` / `init` 还支持 `--constraints ts/lint,ts/typecheck`（可选任意目录 id，包括上述 `repo/*` 约束）、`--exclude ts/coverage` 和 `--report ts/lint`（`report` 模式在 hook 中以 `|| true`、在 CI 中以 `continue-on-error: true` 非阻断运行）。显式选择子集或 `--report` 时 `preset` 记为 `custom`；`audit` 会对仍为 `report` 的约束给出 `report-mode` 警告提醒收紧，可用 `upgrade --enforce ts/lint --apply` 转为阻断模式（或 `upgrade --report` 切回非阻断）。本地改过的 stage 文件会生成 `.new` sidecar，合并后通过 `resolve --apply` 完成切换。
- `--no-ci`（用于 `plan`/`init`/`add`）在 `manifest.constraints[].stages` 中记录去掉 `ci` 后的实际生效 stages，并不生成 `.github/workflows/ci.yml`（配置文件、`checkCommand` 与 selftest 照常生成/执行；默认只在 `ci` 上的 `ts/coverage` 会变成 `stages: []` 但保留配置与 fixture 自检）。`audit` 只检查声明的 stages 接线，`upgrade` 保留 manifest 中的 stages，`retire` 按剩余约束清理不再使用的 stage 文件。在已有其他 `ci` 约束的项目上执行 `add --no-ci` 不会改动已有 `ci.yml`。`preset` 标签不受影响（`computePreset` 只比对约束 id 与 `mode`，不比对 stages）。适合非 GitHub 仓库或只想跑本地 git hooks 的场景；`--no-hooks` 则只是不修改 `core.hooksPath`，不会去掉 `ci` stage。
- `plan` / `init` / `add` 支持 `--ratchet ts/lint`，`upgrade` 支持 `upgrade --ratchet ts/lint --apply`（可用 `upgrade --enforce` 切回），适用于支持 ratchet 的命令约束（`ts/lint`、`ts/format`、`ts/typecheck`、`ts/no-empty-catch`、`ts/architecture`、`ts/no-explicit-any`）：hook/CI 运行生成的基线包装脚本（`scripts/harness-ratchet.mjs`）把违规指纹多重集与 `.harness/ratchet-baseline.json` 对比，只拦新增违规、放行历史存量。安装依赖后先跑 `harness-kit baseline`（dry-run）再跑 `harness-kit baseline --apply` 生成初始基线，并把 `.harness/ratchet-baseline.json` 与 `manifest.json` 一起提交。基线就绪前 hook 和 `audit` 均 fail-closed（`baseline-missing`/`baseline-modified` 报错）；`add --ratchet --apply` 和 `upgrade --ratchet --apply` 在 apply 后 `audit` 有 error 时返回非零（初始捕获前即 `baseline-missing`），因此 `baseline --apply` 要作为独立的下一步单独执行（不要用 `&&` 串联）；`baseline --apply` 只做初始捕获和存量收缩（绝不吸收新违规），且在 apply 后 `audit` 有 error 时以非零码退出（仅 warning 不影响退出码）；已登记基线若丢失、损坏或被手改，只能从版本控制还原（不能靠删文件重新捕获），全部 ratchet 切回 `enforce`/`report` 时会清除 `manifest.baseline`，再次进入 ratchet 需重新执行 `baseline --apply` 捕获。`oxlint`/`tsc` 指纹不含行号（防上下移动误判，且 `tsc` 多行诊断合并进 message），`prettier` 按文件、`no-empty-catch` 按文件计数。
- 已存在同名冲突文件时，`init --adopt` 保持原文件内容不变、以 `manual` 所有权记录到 manifest，并由 `audit` 检查命令接线（同时按模板 `mode` 检查 hook 可执行位，不修改原文件权限）。对已初始化项目运行 `plan` 会按 manifest 显示已跟踪文件，而不是误报冲突。
- `add --constraints a,b`（可选 `--report` / `--adopt` / `--no-hooks`）为已初始化项目补装约束；`retire --constraints a,b` 退役约束。两者默认 dry-run，`--apply` 才写入（可加 `--selftest`）。`add` 会重渲染 hook/CI 并给出 `missingPackages` 与 `installCommand`；本地改过、归属为 `manual`、磁盘缺失的非 `managed` stage 文件，或待重写 stage 文件旁仍有未解决的 `.new` sidecar，都会在预检时报 `add-conflict`（需先合并 sidecar 并运行 `resolve --apply`）；已有非 `.githooks` 的 `core.hooksPath` 时未传 `--no-hooks` 会报 `hooks-conflict`，传了 `--no-hooks` 则绝不修改 `core.hooksPath`。`retire` 只删除退役约束独占且未改过的 `managed` 文件，共享文件、`seeded` 和本地改过的文件保留在磁盘并报告，`removedPackages` 仅供参考不会自动卸载依赖。
- 包管理器：支持 `pnpm`、`npm`、`yarn` 和 `bun`。命令前缀分别为 `pnpm exec`、`npx --no-install`、`yarn <bin>` 和 `bunx --no-install`，缺二进制时都直接失败而不会联网拉包执行。生成的 CI 按包管理器渲染安装步骤：pnpm 把 `pnpm/action-setup@v4` 版本固定为 `package.json` `packageManager` 版本（缺省回退 `10`）并跑 `pnpm install --frozen-lockfile`；npm 跑 `npm ci`；yarn 跑 `corepack enable` 并配 `actions/setup-node@v4` `cache: yarn`，`yarn@>=2` 用 `yarn install --immutable`（Yarn 1 或无 `packageManager` 时用 `--frozen-lockfile`）；bun 配 `actions/setup-node@v4`（Node 24）与 `oven-sh/setup-bun@v2` 后跑 `bun install --frozen-lockfile`。Yarn Berry 项目需在 `.yarnrc.yml` 中设置 `nodeLinker: node-modules`（hook 会直接运行 `node scripts/...`，不经 Yarn PnP 加载）。生成的 `.oxlintrc.json` 与 `.prettierignore` 都会忽略 `.yarn`，即使 `.gitignore` 追踪了 `.yarn/releases` 和 `.yarn/sdks` 也不会被 lint/format 扫到。
- `upgrade` 会在 `notices` 中报告缺失文件和 `seeded`/`manual` 模板更新提示，绝不静默覆盖本地改过的 `managed` 文件；若 hook/CI 本地有改动只能生成 `.new` sidecar，相关命令更新会延迟写入 manifest。合并完 sidecar 后，先 dry-run 查看 `resolve`，再用 `resolve --apply` 写回哈希并清理 sidecar（`upgrade/add/retire --apply` 都可加 `--selftest` 自动跑自测，`selftest --constraints a,b` 可只跑指定约束的自测）。若对未合并目标执行 `resolve`，只删 sidecar 并给出 warning，保留原基线哈希和旧 `templateVersion`，后续 `upgrade` 仍会走 `merge` 保护本地改动。

核心模型、不变量与端到端实例见 [docs/methodology.zh-CN.md](docs/methodology.zh-CN.md)（英文版 [docs/methodology.md](docs/methodology.md)）。详细参考：[docs/architecture.md](docs/architecture.md)、[docs/lifecycle.md](docs/lifecycle.md)、[docs/manifest.md](docs/manifest.md) 和 [docs/upgrade.md](docs/upgrade.md)。

## 许可证

[MIT](LICENSE) © 2026 YangCai
