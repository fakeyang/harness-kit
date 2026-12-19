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
pnpm run harness -- inspect --root fixtures/ts-minimal
pnpm run harness -- plan --root fixtures/ts-minimal
pnpm run harness -- init --root fixtures/ts-minimal
pnpm run harness -- selftest --root fixtures/ts-minimal
pnpm run harness -- audit --root fixtures/ts-minimal
pnpm run harness -- upgrade --root fixtures/ts-minimal
```

详见 [docs/architecture.md](docs/architecture.md)、[docs/lifecycle.md](docs/lifecycle.md)、[docs/manifest.md](docs/manifest.md) 和 [docs/upgrade.md](docs/upgrade.md)。

## 许可证

[MIT](LICENSE) © 2026 YangCai
