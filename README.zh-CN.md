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

首个 TypeScript 切片固定使用 `typescript@^6.0.3`，因为项目自有的 `no-empty-catch` 检查使用了 TypeScript 6 的 JavaScript 编译器 API。TypeScript 7 提供了不同的原生 API，相关支持属于后续适配器改动。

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

`pnpm run build` 会把 `src/` 编译到 `dist/`（`npm pack` 会通过 `prepack` 自动执行构建）。作为包安装后可直接使用 `harness-kit` 命令；在仓库内可在 Node 22.18+ 上直接运行 `node src/cli/main.ts`，或构建后运行 `node dist/cli/main.js`。`pnpm run check` 会依次执行 Oxlint、Prettier 格式检查、空白符/末尾换行检查、类型检查、构建和快速离线测试（包含打包后离线安装并从 `node_modules/.bin` 运行的验证）。`pnpm run test:e2e` 跑真实端到端测试（`tests/e2e.ts`）：安装已提交 fixture 的锁定依赖，并在全新临时项目上分别用 `pnpm` 和 `npm` 实测完整链路（真实安装、selftest、项目级 `checkCommand`、git hook 执行、`audit`）以及子集、`add`、`retire` 生命周期链路，会从 npm registry 下载依赖。CI 将 `pnpm run check` 和 `pnpm run test:e2e` 放在两个并行 job 中运行。

在目标项目上按需定制约束：

- `plan` / `init` 支持 `--constraints ts/lint,ts/typecheck`、`--exclude ts/coverage` 和 `--report ts/lint`（`report` 模式在 hook 中以 `|| true`、在 CI 中以 `continue-on-error: true` 非阻断运行）。显式选择子集时 `preset` 记为 `custom`。
- 已存在同名冲突文件时，`init --adopt` 保持原文件内容不变、以 `manual` 所有权记录到 manifest，并由 `audit` 检查命令接线。对已初始化项目运行 `plan` 会按 manifest 显示已跟踪文件，而不是误报冲突。
- `add --constraints a,b`（可选 `--report` / `--adopt` / `--no-hooks`）为已初始化项目补装约束；`retire --constraints a,b` 退役约束。两者默认 dry-run，`--apply` 才写入（可加 `--selftest`）。`add` 会重渲染 hook/CI 并给出 `missingPackages` 与 `installCommand`；`retire` 只删除退役约束独占且未改过的 `managed` 文件，共享文件、`seeded` 和本地改过的文件保留在磁盘并报告，`removedPackages` 仅供参考不会自动卸载依赖。
- npm 项目的命令统一走 `npx --no-install`，缺包时直接失败而不会联网拉包执行；生成的 pnpm CI 会把 `pnpm/action-setup` 版本固定为 `package.json` 的 `packageManager` 版本（缺省回退 `10`）。
- `upgrade` 会在 `notices` 中报告缺失文件和 `seeded`/`manual` 模板更新提示，绝不静默覆盖本地改过的 `managed` 文件；若 hook/CI 本地有改动只能生成 `.new` sidecar，相关命令更新会延迟写入 manifest。合并完 sidecar 后，先 dry-run 查看 `resolve`，再用 `resolve --apply` 写回哈希并清理 sidecar（`upgrade/add/retire --apply` 都可加 `--selftest` 自动跑自测，`selftest --constraints a,b` 可只跑指定约束的自测）。

详见 [docs/architecture.md](docs/architecture.md)、[docs/lifecycle.md](docs/lifecycle.md)、[docs/manifest.md](docs/manifest.md) 和 [docs/upgrade.md](docs/upgrade.md)。

## 许可证

[MIT](LICENSE) © 2026 YangCai
