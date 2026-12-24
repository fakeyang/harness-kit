# Harness 约束方法论

[English](methodology.md) | 简体中文

这篇文档讲清 `harness-kit` 的核心模型：约束如何被设计、生成、验证、审计和升级成同一个闭环，以及为什么核心不变量（invariants）是这样设计的。精确的字段 schema 和 CLI 参数见 [manifest.md](manifest.md)、[lifecycle.md](lifecycle.md) 和 [upgrade.md](upgrade.md)；代码分层见 [architecture.md](architecture.md)。

## 1. 要解决的根本问题

LLM 编码 Agent 很擅长提出看似合理的检查、写出配置文件，但独立工作一段时间后通常会在三处翻车：

1. **生成永远不会真正拦错的门禁。** 脚本因找不到文件而崩溃退出非零，看起来像报错；路径被配置意外忽略，坏输入反而退出 0；只跑一次看退出码为 0 的 smoke 检查就被当成「已验证」。
2. **覆盖项目的自主权。** 生成物进了仓库以后，团队一定会自己改 hook、CI workflow 和 lint 配置。后续升级如果直接重渲染文件，就会把本地改动抹掉；或者只改了 manifest 声明，让声明和 CI 实际执行的内容脱节。
3. **老项目根本推不动。** 一个存量违规 500 条的项目直接开阻断门禁，要么被人关掉，要么绕行；而永久非阻断（`|| true`）又等于没门禁。

`harness-kit` 通过把**判断**和**执行策略**分开来解决这三件事：

- **Agent** 负责访谈负责人、从真实故障模式出发挑选候选约束、解释 trade-off。
- **CLI** 是无模型、确定性的：负责渲染计划、算文件哈希、跑自测夹具、检查磁盘接线，并输出结构化 JSON 计划。
- **目标项目**拥有每一个生成文件。运行时完全不依赖或 import `harness-kit`；hook 和 CI 直接调用原生工具与项目自有的检查脚本。

## 2. 五条核心不变量

代码里其他所有逻辑，本质上都是这五条不变量的实现。

### I1. 原生优先（Native-first）：不造规则引擎，不绑运行时

一条约束 = 声明式元数据 + 一条原生工具命令、一个项目自有检查脚本、一份工具配置或一个纯文件模板（`src/core/types.ts` 里的 `ConstraintDefinition`）。

元数据告诉工具约束需要什么（`files`、`packages`、`stages`）、怎么执行（`checkCommand` 用参数数组表示，绝不用 shell 字符串拼接）、怎么证明有效（`selftest`）、报错后怎么修（`remediation`）。`harness-kit` 自己不解释 lint 或类型规则。哪怕明天卸载这个工具，生成出来的脚本和 hook 照样能跑。

### I2. 每个门禁都必须证明自己能失败

`selftest.mode: "fixture"` 强制要求 `positiveArgs`、`negativeArgs` 和 `negativeMustContain`（`src/app/selftest.ts`）：

- 正例夹具退出码必须为 `0`。
- 反例夹具退出码必须非零，**并且** stdout 或 stderr 里包含 `negativeMustContain`。

强制匹配输出文本是刻意为之：单凭非零退出码，可能只是路径写错或编译器崩溃。`negativeMustContain` 匹配的是**完整**命令输出，而不是 `SelftestResult.checks[].output` 里截断到 4,000 字符的展示片段。

夹具统一放在 `.harness/fixtures/` 下，并被正常的 lint/format/typecheck/test 配置排除，保证故意写坏的输入绝不会把日常项目检查搞红。

另外两个更弱的自测模式会被如实标注，绝不冒充证明：

- `smoke` 只证明 `checkCommand` 退出码为 `0`；`audit` 发 `selftest-smoke`（`info`）。
- `file`（用于 `stages: []` 的纯文件约束）只检查列出的文件存在、是项目根目录内的常规文件、内容非纯空白、`.json` 结尾可解析。`audit` 发 `selftest-file`（`info`），明确说明文件在并不等于业务门禁生效。

### I3. 工具意图和项目所有权用哈希协调，绝不盲覆盖

`manifest.files` 里每个被跟踪文件都记录 `ownership`、干净的基线哈希 `sha256`、`templateId` 和 `templateVersion`：

| Ownership | 含义                          | `init` / `add` 遇到磁盘已有文件                       | `upgrade` 行为                                     |
| --------- | ----------------------------- | ----------------------------------------------------- | -------------------------------------------------- |
| `managed` | 生成且意图跟随模板更新        | 冲突报错，除非 `--adopt`（保留原字节并标为 `manual`） | 当前哈希等于基线才 `update`；否则只写 `<path>.new` |
| `seeded`  | 起手骨架，之后归项目所有      | **跳过且不跟踪**（文件不动、不进 `manifest.files`）   | 新版本只发 `notify-only` 提示，绝不修改            |
| `manual`  | 项目自有（或 `--adopt` 收编） | 收编时保留当前字节和哈希                              | `notify-only`；若用于 stage，`audit` 会检查接线    |

所有写操作统一走两阶段（`src/core/change-set.ts`）：

1. **计划（Plan）**：构造 `ChangeSet`（`create` / `update` / `merge` / `delete` / `skip` 变更列表，加目标 manifest 和 `expectedManifestHash`），不碰磁盘。`src/app/` 里的用例绝不直接写项目文件。
2. **执行（Apply）**：先预检全部输出路径、`expectedHash` 并用 `validateManifest` 校验 manifest，再用原子重命名写文件（`merge` 写成 `<path>.new`），**最后**才写 `manifest.json`。

manifest 最后写非常关键：它是「提交点」——只有目标文件内容真正落盘之后，对应哈希才会被记为干净基线。

### I4. Manifest 只表达意图，磁盘上的接线才是真相

`audit`（`src/app/audit.ts`）绝不会因为 `manifest.constraints[].mode` 写着 `enforce` 就相信它真在阻断，而是用 `hasActiveWiring`（`src/app/wiring.ts`）去核对 `.githooks/pre-commit`、`.githooks/pre-push` 和 `.github/workflows/ci.yml` 的真实字节内容：

- `enforce` 要求出现精确的期望命令行（或 CI `run:` 步骤），没有 `|| true`、没有 `continue-on-error: true`（匹配器会跳过注释行、剥离行尾注释）。
- `report` 要求 shell hook 里是 `cmd || true`、CI 步骤带 `continue-on-error: true`。

Manifest 里的 `checkCommand` **永远是底层检查命令**（即使处于 `ratchet` 模式）。不同模式的渲染与比对统一走 `expectedWiringText`（`src/core/ratchet.ts`）：

- `enforce` -> `checkCommand`
- `report` -> 在 stage 文件上按非阻断包装（`|| true` / `continue-on-error: true`）的 `checkCommand`
- `ratchet` -> `node scripts/harness-ratchet.mjs ... -- <checkCommand>`，按阻断方式接线（只有新违规、基线异常或工具崩溃才让包装脚本退出 1）

因为 `checkCommand` 从不被替换成包装脚本字符串，所以 `ratchet` 切回 `enforce` 和跑 fixture 自测都不会丢失底层命令。

同理，`planUpgrade` 只有在 stage 文件应用后确实会跑新命令时（本次计划已干净重写，或磁盘上已经接好了新命令），才把目录里变更后的 `checkCommand` 写进 manifest。否则保留旧 `checkCommand` 并发 `constraint-update-deferred` 通知，避免 manifest 承诺一个还卡在 `.new` sidecar 里没合并的接线。

### I5. 共享门禁的切换按连通分量原子决策

多条约束会写同一个 stage 文件（例如 `ts/lint` 和 `ts/format` 都会写 `.githooks/pre-commit`）。只改其中一条的 `mode` 而另一条不动，部分文件更新成功就会出现自相矛盾的 hook 内容。

`upgrade`（`--enforce`、`--report`、`--ratchet`）因此把请求切模式的约束按**共享 stage 文件路径连成的连通分量**分组（`src/app/upgrade.ts`）：

- 该分量涉及的**所有** stage 文件都干净（`managed`、当前哈希等于记录哈希、无 `.new`）-> 全部原地重写，manifest `mode` 在同一次 apply 里一起更新。
- 否则，只要所有 stage 文件都允许生成 sidecar -> 分量内**所有** stage 文件都写目标模式的 `.new`；请求切换的约束保持 `mode` 不变、记 `pendingMode`，原目标文件和基线哈希都不动。
- 只要有任何一个 stage 文件缺失、属于 `manual`/`seeded`，或已有冲突 `.new` -> 整个分量推迟，发 `mode-change-deferred` 通知。

`resolve --apply`（`src/app/resolve.ts`）只有在一条约束的**所有** stage 文件在磁盘上都以 `pendingMode` 模式真实运行期望命令时，才把 `pendingMode` 提升为 `mode`。部分合并时保留 `pendingMode` 直到其余 sidecar 也合并完；如果 sidecar 没了却没达到目标接线，则保留旧 `mode`、清掉 `pendingMode` 并给警告。中间的文件重渲染通过 `constraintsForRenderedStageFile` 按文件保留磁盘上已经合并好的 `pendingMode` 写法，所以后续改另一条约束绝不会把第一条约束已合并一半的接线退回去。

## 3. Catalog、Preset 与增量生命周期

适配器对外分三层：

- `catalogConstraints(facts)`：**全量**目录。`validateSelection`、`audit`、`add`、`retire` 和 `upgrade` 必须读这一层，否则不在默认子集里的约束会被误判成「未知」或「已从适配器移除」。
- `presets`（`minimal`、`governance`）：命名 id 集合。`minimal` 是 6 个 `ts/*` 约束加 `repo/agents-md`（共 7 个 id）；`governance` 仍是原来的 4 个 `repo/*` 项。`repo/agents-md` 是唯一进入 `minimal` 的治理项：它不增加 npm 依赖，却让每个新项目默认带上 agent 协作交付约定和确定的章节/行数检查；其余纯文件 `repo/*` 模板留在 `minimal` 之外保持可选，避免默认最小集堆满只检查文件存在的模板。
- `buildPlan(facts, selection)`：通过 `resolveSelection`（`src/core/selection.ts`）解析 `preset` / `constraints` / `exclude` / `report` / `ratchet`，对所需 `files` 和 `packages` 去重，并用 `computePreset` 计算标签。

`computePreset` 只在「约束 **id 集合与 preset 完全相等** 且 **全部约束 mode 等于目录默认 mode**」时才返回 `minimal` 或 `governance`，否则返回 `custom`。因此目录在命名 preset 之外新增约束不会改变老项目的 preset 标签，`add`/`retire` 拼出来的混合集合也会变成 `custom`。但如果 preset 自身定义变了（如 `minimal` 新增 `repo/agents-md`），重算就会受影响：只含旧 6 个 id 的老 manifest 在下次重算（如 `upgrade`）时会变成 `custom`，而 `upgrade` 依然不会自动补加 `repo/agents-md`。

增量命令尊重磁盘现状：

- `add` 如果要为了接线去重写一个本地改过、归 `manual`、或旁边还有 `.new` 的 stage 文件，会直接报 `add-conflict`——一个未接线的 manifest 声明比直接拒绝更糟糕。
- `retire` 只删除退役约束独占且未改过的 `managed` 文件。共享文件（比如 `ts/test` 和 `ts/coverage` 共用的 `vitest.config.ts`）、`seeded` 文件和本地改过的文件保留在磁盘；属于 `seeded`/改过而留下的文件会列进 `left` 并移出 manifest 跟踪。仍被需要的 stage 文件会重渲染（干净直接改，改过走 `.new`）。

## 4. 生命周期状态模型

每条命令实际上都在让两台相互独立的状态机联动：**约束 mode 状态**与**文件合并状态**。

### 约束 mode 状态

```text
目录默认（enforce）或 --report / --ratchet 选择
        |
        v
  manifest mode: enforce | report | ratchet
        |  对已选约束请求 upgrade --<mode>
        v
  [连通分量全部干净？] --是--> stage 文件重写 + manifest.mode 同步更新
        |
       否
        v
  写 .new sidecar，manifest.mode 不变，记录 pendingMode = 目标模式
        |  负责人把 .new 合并进目标文件后运行 resolve --apply
        v
  所有 stage 在磁盘上都按 pendingMode 接线？ --是--> mode = pendingMode，清除 pendingMode
        |--否，仍有 sidecar--> 保留 mode 和 pendingMode
        |--否，sidecar 已消失--> 保留旧 mode，清除 pendingMode，发警告
```

只要带 stage 的约束仍处于 `report`，`audit` 就发 `report-mode` **warning**（提醒收紧，不改变退出码）。而没有有效基线的 `ratchet` 会让 `audit` 报 **error**，同时让 hook fail-closed。

### 文件合并状态（`managed` 文件）

```text
干净状态（sha256(磁盘) == manifest.sha256，templateVersion == 当前目录版本）
  | 目录模板版本升级
  |-- 哈希匹配基线 -> 原地 update（渲染字节相同则只更新记录版本/哈希、不写盘）
  |-- 哈希不同 -----> 写 <path>.new，记 pendingMergeTargetSha256，保留旧 sha256 和版本号
                         |
                负责人改目标文件后运行 resolve --apply
                         |
          比较四方内容哈希（绝不用 mtime）：目标、.new、基线 sha256、pendingMergeTargetSha256
          |-- 目标哈希 == .new 哈希 -------------------------------------> 已合并：记录目标当前 sha256 和新版本号
          |-- 目标相对 pendingMergeTargetSha256 有改动，且不同于旧基线 ---> 已合并（接受非逐字相同的手工合并）
          |-- 没动过 / 还原回旧基线 / 无记录哈希的旧 sidecar 且不一致 ----> 保留旧 sha256 和版本号 + 警告
```

未合并分支在 `resolve --apply` 后仍会删掉 `.new` 文件，但不碰目标文件。因为 `sha256` 留的是旧基线，下一次 `upgrade` 依然能看出目标被本地改过并提 `merge`，不会覆盖；而还原成基线字节的目标会被识别为干净状态并直接 `update`。

## 5. Ratchet 与基线不变量

对老项目，`ratchet` 位于 `report`（非阻断看报告）和 `enforce`（全部违规阻断）之间：

- 基线数据放在 `.harness/ratchet-baseline.json`（`version: 1`，结构 `{ constraints: { id: [{ hash, label }] } }`），并**提交进 git** 供人审阅。
- Manifest 的 `baseline: { path, sha256 }` 记录上一次官方 `baseline --apply` 写出的内容哈希。
- 指纹是**多重集（multiset）**——保留重复项的哈希列表，同一文件两处一模一样的报错计为 2 条。`oxlint` 和 `tsc` 哈希不含行号（代码在文件内上下移动不会让基线失效）；`tsc` 会把缩进续行拼进完整错误信息再算哈希，避免首行相同但细节不同的重载报错互相顶替。
- 包装脚本只有当每个指纹哈希的当前出现次数都 `<=` 基线次数时才放行。工具崩溃、被信号终止（`exitCode === null`）、`tsc` 全局配置错（没有文件坐标的 `error TS...` 行）、基线缺失或与 `manifest.baseline.sha256` 哈希不符，一律退出 `1`。
- 在 `manifest.baseline` 已存在时，`baseline --apply` 严格**只减不增**：已有基线条目与当前结果做多重集交集；不在基线里的当前违规记为 `unabsorbedNew` 报告出来但**绝不写进基线**。已在 manifest 里选了 ratchet 模式但在有效基线文件中尚无条目的目标约束，会补做初始捕获。已登记基线文件缺失、损坏或哈希对不上时一律拒绝执行，要求从版本控制还原。
- 当 `manifest.baseline` 不存在时，`baseline --apply` 完全根据当前工具输出捕获初始条目（磁盘上若有旧残留文件，直接通过 `ChangeSet` 覆盖它，不读它的条目）。一旦没有任何约束处于 `ratchet` 模式或 `pendingMode: "ratchet"`，`upgrade`/`retire`/`resolve` 会从 manifest 里移除 `baseline` 字段，保证遗留基线文件不会造成误报卡死。

这里的 manifest 哈希是本地完整性元数据，不是密码学签名：它能拦住误改和常规手改放水，也有「禁止手改 manifest」的规则约束，但挡不住故意同时改基线文件和 manifest 哈希的人。

## 6. 端到端贯穿实例

假设一个老 pnpm TypeScript 仓库有 40 个存量 Oxlint 报错，负责人想上 lint 门禁但不想一上来卡死开发。

1. **设计（`inspect`、`plan`）**：Agent 先跑 `inspect`，提议 `ts/lint`（`stages: ["pre-commit", "ci"]`、`packages: ["oxlint"]`）。负责人确认先用 `report` 模式跑一段。
2. **生成（`init`）**：执行 `harness-kit init --constraints ts/lint --report ts/lint`，生成 `.oxlintrc.json`、lint 夹具、`.githooks/pre-commit`（`pnpm exec oxlint . || true`）、CI（`continue-on-error: true`）和 manifest（`preset: "custom"`）。
3. **验证（`selftest`、`audit`）**：`selftest` 证明 `oxlint` 对 `good.ts` 通过、对 `bad.ts` 因 `no-debugger` 报错退出。`audit` 0 error、1 条 `report-mode` warning。注意：`audit` 的 warning 不改变命令退出码，只有 error 会让退出码变成 1。
4. **推广后收紧（`upgrade --enforce`）**：团队看完噪音报告后，跑 `harness-kit upgrade --enforce ts/lint` 提出干净重写（去掉 `|| true` 和 `continue-on-error: true`），确认后用 `--apply` 写入。
5. **本地改 hook 撞上切模式**：之后负责人在 `.githooks/pre-commit` 里手工加了一行环境变量导出，此时有人执行 `upgrade --report ts/lint`。因为 hook 哈希已与 manifest 不符，`upgrade` 不动原文件，而是写 `.githooks/pre-commit.new`、记 `pendingMode: "report"`（和 `pendingMergeTargetSha256`），保持 `mode: "enforce"`。`audit` 此时会报 `file-modified`（本地改过的 hook 哈希不符）和 `merge-pending` 警告；`report-mode` 只有在 `mode` 本身变成 `"report"`（`resolve --apply` 提升后）才会出现，而 `wiring-not-found` 只在磁盘 hook 不符合 `enforce` 接线时报——此时磁盘 hook 仍保留原 enforce 命令，所以暂时没有 wiring error。
6. **合并并 resolve**：负责人把 `.new` 合并进 `.githooks/pre-commit`（保留环境变量行，同时把 lint 行改成 `... || true`），CI 的干净 sidecar 也合并好。`resolve --apply` 对比哈希，发现目标既不同于 sidecar 写入时的旧内容、也不同于基线哈希，就记录新目标哈希；核对所有 stage 在磁盘上确实按 `|| true` 接线后，把 `mode` 提升为 `"report"`、清掉 `pendingMode` 并删除 `.new` 文件。
7. **模板升级撞上本地改动**：之后 harness-kit 新版本把 `.oxlintrc.json` 模板版本升了 1。`upgrade` 检查 `.oxlintrc.json` 哈希：如果负责人定制过，就提 `merge` 生成 `.oxlintrc.json.new`——绝不覆盖。只有完成真实合并并跑完 `resolve`，`templateVersion` 才会前进。
8. **替代路径：ratchet 治存量**：负责人也可以不走第 2 步的 `report`，改用 `init --constraints ts/lint --ratchet ts/lint`，装完依赖后执行 `harness-kit baseline --apply` 快照当前指纹。此后 hook 跑包装脚本，拦截任何新增 lint 错误，同时容忍基线里的 40 条旧账。团队每月修掉一批旧错后跑 `baseline --apply` 收缩基线；归零后用 `upgrade --enforce ts/lint --apply` 切全阻断（这一步同时清掉 `manifest.baseline`）。

## 7. 刻意做的取舍与被否掉的方案

- **为什么不造约束 DSL 或规则解释器？** DSL 会笨拙地重造一遍各原生工具，还把项目锁死在 harness-kit 上。Native-first 限制了通用表达力，但换来的是生成物里每个检查都是仓库里任何人都能读懂、直接运行的普通脚本。
- **为什么 `upgrade` 从不自动加新约束？** 约束会改变项目的构建契约和包依赖。目录新增的条目只放在可选的 `suggestions` 里、通过 `add` 显式引入，升级工具版本绝不会悄悄给 CI 塞新步骤。
- **为什么 `seeded` 文件已存在时是跳过且不跟踪，而不是跟踪后再合并？** `tsconfig.json`、`AGENTS.md` 这类文件从第一天起就完全属于项目。在磁盘已有时强行按 `seeded` 跟踪，会导致跟踪状态失真或未来误改风险。纯文件约束在 `selftest` 里用声明的 `selftest.files` 去查磁盘真实文件（即便未跟踪也能查文件在不在），`repo/agents-md` 则由 hook/CI 上的检查脚本在运行时校验内容小节——代价是未跟踪的 `seeded` 文件收不到模板版本升级提醒。
- **为什么 sidecar 写出后不把 `manifest.mode` 直接改掉，而要 `pendingMode`？** 提前改 `mode` 会让 manifest 声称已经是 report/enforce，而没合并的目标文件还在跑旧模式，触发 `audit` 报 `wiring-not-found` 并误导负责人。代价是多一份状态（`pendingMode` + `pendingMergeTargetSha256`）和 `constraintsForRenderedStageFile` 的按文件保留逻辑；换来的是部分合并期间 manifest 不说谎。
- **为什么基线严格只减不增，而不是每次 `baseline --apply` 都直接刷成当前结果？** 如果把当前违规刷进已有基线，任何人只要跑一下 `baseline --apply` 就能把新违规合法化，ratchet 就名存实亡了。只减不增意味着减少基线条目的唯一办法就是真正把底层违规修掉。初始捕获只在每轮 ratchet 采用时发生一次（除非退出全部 ratchet 清掉 `manifest.baseline` 后重新开始）。
- **为什么把选择、接线文本、ratchet 比对做成纯函数？** `selection.ts` 和 `ratchet.ts` 的纯函数被模板、`upgrade`、`resolve`、`audit` 和 `baseline` 共用，保证各方渲染和检查的命令字符串一字不差。目前剩下的结构风险是过程编排代码偏大：`upgrade.ts` 和 `retire.ts` 过程式逻辑较多，主要靠回归测试和独立审查守住不变量，还没有完全收敛成一个小型状态机 reducer。

- **为什么 `ts/playwright-evaluation` 把浏览器安装和应用 `webServer` 留给用户，它的证据又和 `repo/sprint-contract` 是什么关系？** Playwright 浏览器自动化重且依赖环境：npm 上的 `@playwright/test` 包本身不附带浏览器二进制，下载 Chromium（以及 Linux 上用 `--with-deps` 装系统库）属于大块网络和系统变更，必须先经主人同意；而每个业务应用的启动命令和 baseURL 也各不相同。如果把它塞进默认 `minimal` 或挂进 hook/CI，会悄悄引入浏览器下载，并因 harness-kit 不知道如何启动业务服务而卡住提交。因此它保持可选、`stages: []`，种子 `playwright.harness.config.ts` 不预置 `webServer`；自检则用自带的本地 `node:http` fixture 服务和两个真实 spec 在真实无头 Chromium 里证明检查能过、也能因断言失败而失败。它的产出（通过/失败结果、trace、截图）是原始浏览器评价证据——真正按冻结 contract 维度与阈值做验收判断的是 `repo/sprint-contract`（或 Evaluator 审查），浏览器测试退出码本身不等于产品评价报告。
- **为什么 `repo/sprint-contract` 设为可选且不挂 stage（`stages: []`），只做只读 JSON/哈希检查？** 采用三 agent 交付模式的项目可以从冻结 sprint contract 与 Evaluator 证据对账中受益，但很多项目走线性流程或自有 CI，harness-kit 不应把这套仪式强加进默认 `minimal`/`governance` 或改接 hook/CI——保持可选且 `stages: []`，`add`/`retire` 就不会碰任何 stage 文件。即便接上 stage，机械门禁能查的也只是 JSON 自洽性，因此工具把它留作显式运行的命令（或由项目自有 CI 调用），不让人误以为文件在就等于门禁在跑。检查脚本刻意只校验确定的事实：schema 形状、contract 原始字节 SHA-256 与 evaluation 的绑定、阈值比较、acceptance id 与 command 前缀顺序匹配、记录的 exit code 字段。它从不执行 `contract.commands`——验证器在运行验证时悄悄执行被审命令会带来意外副作用——所以它和 `selftest` 一样只证明记录的结构与一致性，不能证明命令真的执行过或证据诚实。`commitSha` 只查格式，文件检查也无法证明 agent 真实独立（I2）。
- **为什么 Planner/Generator/Evaluator 交付流程写进 `AGENTS.md`/`SKILL.md` 指令而不是 harness 门禁，又为什么放进默认 `minimal`？** Planner（主 agent）把短需求扩成高层规格并冻结 sprint contract；Generator（编码子 agent）一次做一个 sprint，负责实现、测试、自评和返工；Evaluator（独立的只读子 agent，不改源码、不做 git mutation）在编码前确认可测试行为，编码后针对固定的本地 commit SHA 验收——阅读 diff、跑真实检查（按项目类型选 CLI、API、数据库或 Playwright 驱动），按 `productDepth`、`functionality`、`visualDesign`、`codeQuality` 等 contract 维度和硬阈值打分，任一不达标即返工，返工最多 2 轮，之后由 Planner 向用户报告剩余分歧和风险。固定的 Git 时序（Generator 自评 -> 主 agent 本地建 commit 不 push -> Evaluator 按固定 SHA 验收 -> 返工产生新 commit 并重评 -> 用户授权后主 agent push/PR）是给 Agent 看的协作约定，不是 hook 或 CI 能证明发生过的事实：脚本可以检查有没有这段标题或文字，却无法证明真的存在三个相互独立的 agent。把它硬做成机械门禁就违反了 I2。因此工具在 `repo/agents-md` 种子里写入 `## Product delivery workflow` 小节、在 `SKILL.md` 里说明这条约定，而 `check-agents-md.mjs` 只校验它能证明的结构项（`## Commands`、`## Conventions` 和 150 行预算）。把 `repo/agents-md` 放进默认 `minimal`（零新增 npm 包）让新项目默认获得这套约定，同时不强迫老项目采用；纯文件 `repo/*` 模板不进默认 `minimal`，因为它们只增加模板文件而非确定性的项目检查。又由于 `AGENTS.md` 是 `seeded`、升级处置仅为 `notify-only`，`repo/agents-md` 模板版本保持 `1`，避免给老项目留下消不掉的 `template-update-available` 警告。

## 8. 各关注点对应的代码位置

| 关注点                                         | 代码位置                                 |
| ---------------------------------------------- | ---------------------------------------- |
| 元数据、所有权、模式、计划类型                 | `src/core/types.ts`                      |
| Manifest schema 校验与规范化                   | `src/core/manifest.ts`                   |
| 选择校验与 preset 标签计算                     | `src/core/selection.ts`                  |
| 两阶段预检与执行、manifest 最后写              | `src/core/change-set.ts`                 |
| 路径包含校验与原子写入                         | `src/core/paths.ts`、`src/core/files.ts` |
| Mode 感知的接线匹配                            | `src/app/wiring.ts`                      |
| Ratchet 命令文本、解析器、多重集比对、基线格式 | `src/core/ratchet.ts`                    |
| 基线捕获 / 只减更新用例                        | `src/app/baseline.ts`                    |
| Sidecar 合并解析与 `pendingMode` 提升          | `src/app/resolve.ts`                     |
| Upgrade 决策表、连通分量模式切换、通知         | `src/app/upgrade.ts`、`docs/upgrade.md`  |
| 增量添加 / 退役                                | `src/app/add.ts`、`src/app/retire.ts`    |
| 全量审计检查                                   | `src/app/audit.ts`                       |
| Agent 访谈、审批与红线手册                     | `skills/harness-kit/SKILL.md`            |
