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

放到通用的「需求 → Agent 生成代码 → 原生执行器执行 → 验证器验收 → 反馈修订」循环里——也就是 [Coding2Anything: Code as an Interface for Generation](https://arxiv.org/abs/2612.11844) 综述跨领域讨论的 Coding2Anything 范式——harness-kit 的定位很具体：它不是宿主 Agent 的工具调用支架，而是**项目侧验证器（门禁与检查）及其观测反馈信号的生产者与生命周期治理者**。综述点透的核心区分在这里同样成立：**执行成功（脚本跑完、退出码符合某一类条件）不等于任务验收通过**；验收必须绑定到具体需求与可观测结果。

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

正例与反例夹具分别防住两类验收失效：反例防「给假修复发学分」（false credit，包括脚本因路径写错或崩溃而非零退出），正例防「误杀合法替代实现」（false rejection）。本仓库刚落地的 `ts/no-empty-catch` 修复就是现成例子：它的报错和 remediation 都建议开发者说明「为什么忽略是安全的」（`Handle the error, log it, or record why it is safe to ignore.`），如果脚本把纯注释空 catch 也判违规，就会误杀它自己建议的合法写法。现在带非空说明注释的空 catch 放行（正例），空注释或纯星号注释仍拦截（负例），同时报错格式逐字节不变，保证 ratchet 指纹兼容。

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
- `retire` 只删除退役约束独占且未改过的 `managed` 文件。共享文件（比如 `ts/test` 和 `ts/coverage` 共用的 `vitest.config.ts`）、`seeded` 文件和本地改过的文件保留在磁盘；属于 `seeded`/改过而留下的文件会列进 `left` 并移出 manifest 跟踪。仍被需要的 stage 文件会重渲染（干净直接改，改过走 `.new`）。对已从目录移除的约束，`retire` 会取消跟踪模板已不存在的文件、原字节保留在磁盘（绝不删除无法校验的内容）；有已知模板和其他未退役 unknown 约束保护的文件继续按保守原则保留。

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

## 6. 编辑一致性与验收面

一次修改必须同时满足两组要求：$R_{new}$（本次新需求）和 $R_{keep}$（此前仍有效的既有约束）。[Coding2Anything: Code as an Interface for Generation](https://arxiv.org/abs/2612.11844) 综述（4.2.4 节）引用了 SpreadsheetBench 2 Verified 的一个典型教训：某次提交通过了全部 64 项修改检查，却在 200 项回归检查中失败了 24 项：原本应保持留空的单元格被填上了 `N/A`。根因是 Agent **拿自己的填表计划当作期望状态，只检查计划之外的单元格**，计划本身的错误就成了自检盲区。

harness-kit 已有的机制通过外化约束范围来避免「自检范围来自 Agent 计划」：

- Manifest 把约束清单外化成版本化、哈希保护的声明（`ownership`、`sha256`、`templateVersion`）并存入版本控制，而不是对话里临时列的一张清单。
- `audit`、`selftest` 和 `resolve` 核对磁盘真实文件、stage 接线和工具输出：`audit` 比对磁盘哈希与 manifest 并验证接线，`selftest` 在正反夹具上执行 `checkCommand`，`resolve` 比较内容哈希并检查磁盘接线，而不是相信 Agent 自己汇报的结论。
- 已登记的 `ratchet` 基线只减不增：`baseline --apply` 将已有条目与当前指纹做多重集交集、绝不吸收新违规，防止存量违规被新增替换或通过刷新基线洗白。

残余盲区在于：**验收面本身仍可在当次 diff 内被放宽**。在使用 TypeScript 适配器的项目里，验收面包括：

- Lint/typecheck/coverage 配置文件与阈值：`.oxlintrc.json`、`tsconfig.json`、`vitest.config.ts` 等。
- `scripts/check-*.mjs` 等自研检查脚本，以及 `.harness/` 下的规则配置如 `.harness/architecture.json`。
- 测试代码及其断言，包括测试被删除、跳过或期望被放宽。

当前代码事实在这个面上存在明确的可见性空隙：

- 本地修改已跟踪的 `managed` 配置时，`audit` 只发 `file-modified` **warning**（不增加 errors，仅 warning 时退出码仍为 0）。修改未跟踪、在磁盘上被跳过的 `seeded` 配置（如项目已有的 `tsconfig.json`）时，因为它不在 `manifest.files` 里，**连哈希 warning 都不发**；修改已跟踪的非 `managed` 文件也只产生 `info` 级的 `file-modified`。
- Hook 与 CI 只跑原生 `checkCommand`，使用的是修改后的规则/阈值，所以放宽配置后 CI 会真实变绿。Ratchet 包装脚本比对的是违规指纹多重集并校验基线文件哈希等于 `manifest.baseline.sha256`，因此**关掉一条规则让基线违规消失，只会让当前多重集变小，照样通过 ratchet**。

由此落地的交付原则把这项判断交给 Evaluator 与负责人，而不是交给 hook/CI 机械执行：种子 `AGENTS.md` 的 `Delivery principles` 与根 `AGENTS.md` 的工作流要求 Evaluator **把放宽验收面的改动单独列出**（门禁配置/阈值、检查脚本、规则 JSON、削弱或跳过的测试），只有**负责人显式批准**才算验收通过；**CI 绿灯本身不等于批准放宽门禁**。`audit` 的 `file-modified` warning 保留为该审阅的可见线索；同时这条原则仍是交付建议，而不是由工具强制的多 Agent 交互协议。

针对这个边界，另外两种替代方案被明确放弃：

- **让 hook/CI 去跑 `harness-kit audit`，或在 CI 里锁死这些配置哈希。** 让 hook/CI 调 `harness-kit` 违反 I1：目标项目的门禁会依赖 harness-kit 运行时，卸载后无法干净原生运行。在 CI 锁死配置哈希违反 I3：配置归项目所有，负责人有权有意调阈值，而 `tsconfig.json` 等 `seeded` 文件的设计初衷就是归项目所有。而且文本层面的哈希比对无法区分「负责人有意调整」与「Agent 为过门禁偷改」。
- **把验收面改动做成 hook/CI 的硬性机械阻断。** 合法规则或阈值演进需要人判断意图，硬性阻断只会逼出绕过手段。把审阅责任交给独立只读 Evaluator 加负责人显式批准（同时保留 `audit` warning 可见性）比机械锁哈希更稳，也守住了 I1 与 I3 的边界。

## 7. 端到端贯穿实例

假设一个老 pnpm TypeScript 仓库有 40 个存量 Oxlint 报错，负责人想上 lint 门禁但不想一上来卡死开发。

1. **设计（`inspect`、`plan`）**：Agent 先跑 `inspect`，提议 `ts/lint`（`stages: ["pre-commit", "ci"]`、`packages: ["oxlint"]`）。负责人确认先用 `report` 模式跑一段。
2. **生成（`init`）**：执行 `harness-kit init --constraints ts/lint --report ts/lint`，生成 `.oxlintrc.json`、lint 夹具、`.githooks/pre-commit`（`pnpm exec oxlint . || true`）、CI（`continue-on-error: true`）和 manifest（`preset: "custom"`）。
3. **验证（`selftest`、`audit`）**：`selftest` 证明 `oxlint` 对 `good.ts` 通过、对 `bad.ts` 因 `no-debugger` 报错退出。`audit` 0 error、1 条 `report-mode` warning。注意：`audit` 的 warning 不改变命令退出码，只有 error 会让退出码变成 1。
4. **推广后收紧（`upgrade --enforce`）**：团队看完噪音报告后，跑 `harness-kit upgrade --enforce ts/lint` 提出干净重写（去掉 `|| true` 和 `continue-on-error: true`），确认后用 `--apply` 写入。
5. **本地改 hook 撞上切模式**：之后负责人在 `.githooks/pre-commit` 里手工加了一行环境变量导出，此时有人执行 `upgrade --report ts/lint`。因为 hook 哈希已与 manifest 不符，`upgrade` 不动原文件，而是写 `.githooks/pre-commit.new`、记 `pendingMode: "report"`（和 `pendingMergeTargetSha256`），保持 `mode: "enforce"`。`audit` 此时会报 `file-modified`（本地改过的 hook 哈希不符）和 `merge-pending` 警告；`report-mode` 只有在 `mode` 本身变成 `"report"`（`resolve --apply` 提升后）才会出现，而 `wiring-not-found` 只在磁盘 hook 不符合 `enforce` 接线时报——此时磁盘 hook 仍保留原 enforce 命令，所以暂时没有 wiring error。
6. **合并并 resolve**：负责人把 `.new` 合并进 `.githooks/pre-commit`（保留环境变量行，同时把 lint 行改成 `... || true`），CI 的干净 sidecar 也合并好。`resolve --apply` 对比哈希，发现目标既不同于 sidecar 写入时的旧内容、也不同于基线哈希，就记录新目标哈希；核对所有 stage 在磁盘上确实按 `|| true` 接线后，把 `mode` 提升为 `"report"`、清掉 `pendingMode` 并删除 `.new` 文件。
7. **模板升级撞上本地改动**：之后 harness-kit 新版本把 `.oxlintrc.json` 模板版本升了 1。`upgrade` 检查 `.oxlintrc.json` 哈希：如果负责人定制过，就提 `merge` 生成 `.oxlintrc.json.new`——绝不覆盖。只有完成真实合并并跑完 `resolve`，`templateVersion` 才会前进。
8. **替代路径：ratchet 治存量**：负责人也可以不走第 2 步的 `report`，改用 `init --constraints ts/lint --ratchet ts/lint`，装完依赖后执行 `harness-kit baseline --apply` 快照当前指纹。此后 hook 跑包装脚本，拦截任何新增 lint 错误，同时容忍基线里的 40 条旧账。团队每月修掉一批旧错后跑 `baseline --apply` 收缩基线；归零后用 `upgrade --enforce ts/lint --apply` 切全阻断（这一步同时清掉 `manifest.baseline`）。

## 8. 刻意做的取舍与被否掉的方案

- **为什么不造约束 DSL 或规则解释器？** DSL 会笨拙地重造一遍各原生工具，还把项目锁死在 harness-kit 上。Native-first 限制了通用表达力，但换来的是生成物里每个检查都是仓库里任何人都能读懂、直接运行的普通脚本。
- **为什么 `upgrade` 从不自动加新约束？** 约束会改变项目的构建契约和包依赖。目录新增的条目只放在可选的 `suggestions` 里、通过 `add` 显式引入，升级工具版本绝不会悄悄给 CI 塞新步骤。
- **为什么 `seeded` 文件已存在时是跳过且不跟踪，而不是跟踪后再合并？** `tsconfig.json`、`AGENTS.md` 这类文件从第一天起就完全属于项目。在磁盘已有时强行按 `seeded` 跟踪，会导致跟踪状态失真或未来误改风险。纯文件约束在 `selftest` 里用声明的 `selftest.files` 去查磁盘真实文件（即便未跟踪也能查文件在不在），`repo/agents-md` 则由 hook/CI 上的检查脚本在运行时校验内容小节——代价是未跟踪的 `seeded` 文件收不到模板版本升级提醒。
- **为什么 sidecar 写出后不把 `manifest.mode` 直接改掉，而要 `pendingMode`？** 提前改 `mode` 会让 manifest 声称已经是 report/enforce，而没合并的目标文件还在跑旧模式，触发 `audit` 报 `wiring-not-found` 并误导负责人。代价是多一份状态（`pendingMode` + `pendingMergeTargetSha256`）和 `constraintsForRenderedStageFile` 的按文件保留逻辑；换来的是部分合并期间 manifest 不说谎。
- **为什么基线严格只减不增，而不是每次 `baseline --apply` 都直接刷成当前结果？** 如果把当前违规刷进已有基线，任何人只要跑一下 `baseline --apply` 就能把新违规合法化，ratchet 就名存实亡了。只减不增意味着减少基线条目的唯一办法就是真正把底层违规修掉。初始捕获只在每轮 ratchet 采用时发生一次（除非退出全部 ratchet 清掉 `manifest.baseline` 后重新开始）。
- **为什么把选择、接线文本、ratchet 比对做成纯函数？** `selection.ts` 和 `ratchet.ts` 的纯函数被模板、`upgrade`、`resolve`、`audit` 和 `baseline` 共用，保证各方渲染和检查的命令字符串一字不差。目前剩下的结构风险是过程编排代码偏大：`upgrade.ts` 和 `retire.ts` 过程式逻辑较多，主要靠回归测试和独立审查守住不变量，还没有完全收敛成一个小型状态机 reducer。

- **为什么推荐独立角色，却不定义多 Agent 交互协议？** 多 Agent 编排、消息传递、agent 创建、工具能力供给（如浏览器）和评价方式都高度依赖宿主环境并随宿主 AI 工具演进。对适用的开发任务，harness-kit 推荐在宿主支持时使用不同 Agent 或独立执行上下文承担 Planner、Generator、Evaluator，否则同一 agent 很容易把顺序角色扮演误当成独立验收。没有采用强制 JSON 契约 schema、固定 commit SHA 握手、硬性轮次上限或驱动选择，是因为那会把某一种宿主工作流强加给下游项目，把语义协作变成脆弱的机械仪式。因此 harness-kit 推荐工作流，但不提供、不强制、不验证宿主编排；它仍约束工程产物与代码质量，agent 沟通、工具与评价方式归宿主 AI 工具负责。
- **为什么 `AGENTS.md` 种子简短的 `Delivery principles`，又为什么放进默认 `minimal`？** 种子原则让独立角色推荐可执行：Planner 可作为主协调 agent 但不实现；Generator 交付一个连贯且有适当回归测试的改动并报告真实检查结果，自检明确不算独立验收；未参与规划和实现的 fresh、独立、只读 Evaluator 根据实际 diff 与执行证据验收。评价失败必须返工复验，无证据验收项保持未验证而不能报告通过，不得模拟角色分离；宿主没有独立 agent 时仍运行适用检查，并明确披露未执行独立评价。这些是交付建议，不是消息协议。hook、CI 和 harness-kit 检查生成物并运行项目检查；它们不能创建 agent 或证明独立性（I2），模板文本断言也只证明文件里写了这些指令。`repo/agents-md` 留在默认 `minimal`（零新增 npm 包）让新项目自带共同约定起点，纯文件 `repo/*` 治理模板仍可选。又由于 `AGENTS.md` 是 `seeded`、升级处置仅为 `notify-only`，`repo/agents-md` 模板版本保持 `1`，避免给老项目留下消不掉的 `template-update-available` 警告。

## 9. 各关注点对应的代码位置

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
