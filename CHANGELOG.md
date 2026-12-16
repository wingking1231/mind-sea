# Changelog

## 0.2.1 — 2026-12-16

- 消息和证据改为增量追加，避免每次观察重写两张历史表。
- 保存召回巩固和关系变化，恢复末尾被截断的 JSONL 后允许继续追加。
- 修复匿名消息去重和乱序导入，收紧会话目录名校验。
- 支持通过 clock 注入模拟时间，修复召回时误用系统时间导致分档错位。
- 新增离线恢复测试、写入量基准和跨平台 CI 配置示例。

## 0.2.0 — 2026-11-02

**热 / 温 / 冷三档记忆**（`TIER`）。

### 新增

- **三档衰减**（`params.mjs` 的 `TIER` / `makeTier` / `tierAt` / `tierMult` / `effectiveAge`）。
  灵感来自抖音「你管这叫代码，我们管这叫（ai）爱」里那句「热记忆冷记忆温记忆层层叠叠」
  「前面的就记不住了」。

  原来的双指数衰减是**一条曲线管所有记忆** —— 一条刚说完的话和一条三个月没人提的话，
  用的是同一个 λ。现实里不是这样：正在用的东西几乎不掉，没人碰的东西掉得飞快。

  三档把「距离上次被碰过多久」折算成**有效年龄**：

  ```
  tauEff(τ) = ∫₀^τ mult(u) du
  ```

  - `0 .. hotDays`（默认 3 天）→ `hotMult`（0.25，只花 1/4 的预算）
  - `hotDays .. warmDays`（默认 30 天）→ `warmMult`（1.0，就是原来的曲线）
  - `warmDays` 以后 → `coldMult`（2.5，2.5 倍速，真的会掉）

  ★ **只作用在快段，慢尾仍按真实 τ** —— "情绪最后才淡"这条人性不等式
  不能因为进了冷档就被推翻（`test_tier.mjs` 第 4 节专门守这条）。

  ★ **"热"不是标签，是"最近被碰过"**：一条三年前的老事昨天被提起过一次，它就是热的
  （`recall()` 会重置 `mark`，档位随之回到 hot）。这正是三档和"按年龄分档"的根本区别。

- **`tierOf()` / `countByTier()` / `fmtTierCounts()`**（`memory.mjs`），全部只读纯函数。
- `projectAt()` 的返回值新增 `tier` / `tierMult` / `tauEff` 三个字段。
- `explainRetrieve()` 的每条命中新增 `tier` / `tierMult`。
- `createMind({ tier })` 接受档位配置；`mind.tier` 是只读快照，`mind.tierOf(m)` 是绑定好配置的判定函数。
- `status()` 多打一行「冷热 热 N · 温 N · 冷 N（热 ≤3天 / 温 ≤30天）」。

### 行为兼容性

★ **默认开启，但历史数据不漂**。`test_tier.mjs` 第 1 节把三档配置成
`hotMult = warmMult = coldMult = 1`（等价于关闭），与旧实现的逐点对照结果
**最大偏差 0.0e+0**（七种时间跨度 × 三种记忆强度 × 四个变量）。

要完全回到旧行为，`config.json` 里写：

```json
"mind": { "tier": { "enabled": false } }
```

或者手动把三个 mult 都设成 1 —— 这两条路径在测试里验证过是同一条。

### 关键实现细节

`decayValue(v0, tau, lambda, tail, tauEff)` 新增第 5 个参数。**不传时行为与以前一字不差**，
所以老调用方（面板里那些直接算 `projectAt` 的地方、外部使用者）不需要改任何代码。

`effectiveAge` 必须是**只依赖 τ 的纯函数** —— 这是 `decayTo` 幂等性的数学前提：
分段推进和一次性推进必须得到同一个结果。`test_tier.mjs` 第 2 节验证了
「100 天 / 步长 0.5 的逐段累加 = 一次算」以及「跨档边界拆分仍然相等」。

## 0.1.0 — 2026-11-02

首个可发布版本。从私有 QQ 机器人项目里的 `mind/` 目录抽成独立包。

### 新增

- **可注入落盘 adapter**（`FsAdapter` 契约）。核心逻辑不再直接依赖 `node:fs`，
  内置 `nodeFsAdapter()` / `memoryFsAdapter()`，也可以传自己的 Redis / SQLite / KV 实现。
  传错 adapter 不会崩，回落默认实现并打日志。
- **TypeScript 类型定义**（`types/index.d.ts`），覆盖门面、纯函数、存储与 adapter 契约。
- **包内自检** `examples/selftest.mjs`（`npm test`），守四条对外承诺的不变式：
  衰减顺序、检索门槛、证据链三条拒绝、信念按证据集合累加。
- **底层积木全部导出**：`retention` / `lambdaOf` / `decayValue` / `retrieve` /
  `evidenceGuard` / `updateBelief` 等纯函数可单独使用，不必整包接入。

### 变更

- `index.mjs` 的 `listGids()` 改走 adapter 的 `listDirs()`，不再直接调 `fs.readdirSync`。
  之前 store 走 adapter、listGids 走 fs，等于 IO 有两套实现 ——
  换到无盘运行时会出现「一半能跑一半炸」的移植坑。
- 移除了 `index.mjs` 里未使用的 `fs` 导入。

### 行为兼容性

- 默认参数、衰减公式、检索门槛、证据链规则**一字未改**。
- 落盘文件格式（四张 JSONL）与目录结构完全不变，可直接读取既有数据。
- 原有 113 项单元测试在抽出前后全部通过。

### 来源

反推自「小凌的创造者」抖音 #13 / #14 / #19 / #20 四条视频里的行为与约束，
重新实现的一份可运行版本（原作者未开源）。
