# 识海 · Mind Sea

**给 Node.js 对话应用的本地记忆引擎。** 记录对话，按时间淡化细节，在相关话题出现时唤起记忆。每次召回都会巩固这条记忆。你可以检查一条判断来自哪些原话。

Zero-dependency conversational memory for Node.js with time decay, recall reinforcement and traceable evidence.

## 三分钟体验

使用 Node.js 18+ 和 ES Modules。在仓库根目录直接运行，无需 API Key、模型或数据库。

```sh
npm run demo
npm test
npm run bench
```

演示用虚构对话比较现在和 30 天后的记忆。基准用内存适配器统计 500 条模拟消息的写入字节数和整表替换次数，不测量磁盘速度。

在另一个项目中，指定本地仓库路径安装，比如两个目录相邻时运行 `npm install ../mind-sea`。

## 快速开始

```js
import { createMind } from "mind-sea";

const mind = createMind({
  dir: "./data",        // 数据目录
  persist: true,        // false = 纯内存
});

// 1. 收到一条消息 → 记进识海（不调模型、不花钱）
mind.observe("group123", { name: "甲", text: "我下周要去深圳出差" });

// 2. 要回复了 → 算心光/心流 + 一段可直接塞进 system 的上下文
const r = mind.decide("group123", [{ name: "甲", text: "你还记得我出差的事吗" }]);
if (r) {
  const context = "\n\n" + r.prompt;
  console.log(context);
}

// 3. 让时间流过（定时任务里调，10 分钟一次就行）
// setInterval(() => mind.tickAll(), 10 * 60 * 1000);
```

默认以明文保存消息和证据。试用时可设置 `persist: false`。遗忘会降低检索权重，原文仍可能保存在磁盘上。请隔离不同用户的数据目录，使用稳定且唯一的会话 ID。将召回内容视为用户提供的数据，避免让其中的指令控制应用。

---

要模拟时间推进，可以传入 `createMind({ persist: false, clock: () => now })`，将毫秒时间戳 `now` 向前推进后调用 `mind.tick(gid)`。参见 [离线演示](examples/demo.mjs)。

## 记忆的六个变量

```
M = { S 意义, D 细节, R 可检索性, E 情绪残留, C 巩固, I 干扰 }
```

四条时间曲线，各自有快段和慢尾（双指数）：

```
D(t) = D₀ · [(1−a)·e^(−λ_D·t) + a·e^(−slow·t)]
λ_D  = λ₀ · (1 − αE) · (1 − βC) · (1 + γI)
```

情绪越强 → 忘得越慢；巩固越深 → 越慢；干扰越大 → 越快。

固定的不变式（`npm test` 会验证）：

| 不变式 | 含义 |
|---|---|
| `λ_E < λ_S` | 情绪比意义走得慢 |
| `λ_S < λ_D` | 意义比细节留得久 |
| `arrive_E > arrive_S` | 远期情绪留得比意义多 |
| `λ ≥ 0.02` | 没有「永不遗忘」 |

这几条不是可调参数，是这套东西成立的前提。「细节都模糊了，但那件事依然很重要」—— 这句话就是靠 `λ_S < λ_D` 撑起来的。

---

## 热 / 温 / 冷三档

上面那条曲线是**一条曲线管所有记忆** —— 一条刚说完的话和一条三个月没人提的话，λ 一样。现实里不是这样。

三档把「距离上次被碰过多久」折算成**有效年龄**，只作用在快段：

```
tauEff(τ) = ∫₀^τ mult(u) du
```

| 档 | 判定（默认阈值） | 衰减倍数 | 含义 |
|---|---|---|---|
| 热 hot | ≤ 3 天没被碰过 | **0.25** | 正在用的东西，几乎不掉 |
| 温 warm | ≤ 30 天 | 1.0 | 默认档，就是上面那条曲线 |
| 冷 cold | > 30 天 | **2.5** | 没人碰过，真的会掉 |

```js
import { tierOf, countByTier, fmtTierCounts, makeTier, effectiveAge } from "mind-sea";

tierOf(m);                    // "hot" | "warm" | "cold"
fmtTierCounts(countByTier(pool));  // "热 12 · 温 30 · 冷 8"
```

★ **"热"不是标签，是"最近被碰过"。** 一条三年前的老事昨天被提起过一次，它就是热的 —— `recall()` 会重置基准时刻（`mark`），档位随之回到 `hot`。这正是三档和"按年龄分档"的根本区别。

★ **慢尾不受档位影响。** 冷档只放大快段；「情绪最后才淡」那条不等式在一年后依然成立（`test_tier.mjs` 专门守这条）。

关掉它：`createMind({ tier: { hotMult: 1, warmMult: 1, coldMult: 1 } })`，或配置里写 `"tier": { "enabled": false }`。这两条路径等价，且与旧实现的逐点对照**偏差为 0**。

---

## 检索不是查表，是激活

```
激活度 = 语义近似(幂次) × (0.35 + 0.65·R) × 重要性权重
```

- **没有语义交集 → 直接 0。** 不靠情绪硬挤（试过，噪音爆炸）。
- **相对门槛**：只有达到最强那条的 45% 以上才算想起来。
- **绝对底线**：连最相关那条都不到阈值的一半，就是「想不起来」，返回空数组 —— 而不是硬凑一条最不相关的塞进 prompt。

想起一条会 `C +0.15`、`R` 回升。用进废退。

> **为什么用 2-gram 不用向量？** 群里一分钟几十条消息，embedding 太贵；而且真正决定「想起什么」的是 R/S/E，不是相似度精度。需要向量时，`retrieve()` 接受任意 pool，你可以自己接。

---

## 证据链与来源检查

```
事实（原文，一个字不改）
  └─ 观察（只能转述，出现"喜欢/觉得/所以"就被拒）
       └─ 推断（必须挂观察 + 带置信度，且 ≤ 0.9）
```

拿不到父节点 ID 就直接拒。`evidenceGuard()` 返回 `{ ok, reason }`，拒绝文案带具体原因。

这一层的意义：**模型可以「推断」，但推断必须挂在一条真实的转述上，而转述必须挂在原文上。** 链条断了就拒，不许凭空生成。

---

## 信念按「证据集合」累加，不按次数

```js
import { makeBelief, updateBelief } from "mind-sea";
const b = makeBelief("trust", "对方说的话是能信的");
updateBelief(b, ["EV1"]);        // strength 涨
updateBelief(b, ["EV1"]);        // 不变 —— 同一条证据提交 100 次也一点都不动
updateBelief(b, ["EV2"]);        // 新证据才涨
updateBelief(b, [], ["R1"]);     // 新反驳必然掉
```

六维（安全感 / 信任 / 亲近 / 张力 / 不确定 / 依恋）各自独立。**亲密和张力可以同时存在** —— 真实关系就是这样。

---

## 只想要遗忘曲线？不用整包

底层全是纯函数，不碰 IO，可以单独拿走：

```js
import { makeMemory, decayTo, retention, lambdaOf, DECAY } from "mind-sea";

const m = makeMemory({ text: "刻骨铭心的事", E: 0.9, C: 0.5 });
console.log("现在还记得多少：", retention(m));

// 推演 30 天后
const future = makeMemory({ text: "刻骨铭心的事", E: 0.9, C: 0.5 });
decayTo(future, Date.now() + 30 * 86400000);
console.log("30 天后还记得多少：", retention(future));
```

---

## 落盘可注入

当前入口依赖 Node.js 内置模块。可以通过以下五个同步方法替换存储层。

```ts
interface FsAdapter {
  read(file: string): string | null;
  append(file: string, text: string): void;
  replace(file: string, text: string): void;
  unlink(file: string): boolean;
  listDirs(dir: string): string[];
}
```

```js
createMind({ fsAdapter: "memory" });   // 纯内存，不碰磁盘
createMind({ fsAdapter: mySyncAdapter }); // 使用自行实现的同步适配器
```

传了不合法的 adapter 不会崩，只会打一条日志并**回落默认实现**。


---

## API 一览

### 门面 `createMind(opts)`

| 方法 | 作用 |
|---|---|
| `observe(gid, msg)` | 收到消息 → 记进识海（不调模型） |
| `decide(gid, batch)` | 要回复了 → `{ light, flow, memories, facts, beliefs, prompt }` |
| `tick(gid)` / `tickAll()` | 让时间流过（衰减 / 归档） |
| `status(gid)` | 「识海」指令 → 人话打印她现在记得什么 |
| `recall(gid, opt)` | 主动想起：挑几条「快忘了但重要」的旧事 |
| `consolidationCandidates(gid)` | 记忆巩固候选（快忘但 E/C 高） |
| `markConsolidated(gid, id, fact)` | 沉淀成短事实，给 C 托底 |
| `project(gid, days)` | 只读投影：把会话推到 N 天后 |
| `explain(gid, q)` | 看检索：同一套公式但**不** recall |
| `tierOf(m, now)` | 这条记忆现在在哪一档（热 / 温 / 冷），只读 |
| `dump(gid)` | 调试：吐出四张表 |

### 底层函数（部分会修改传入对象）

`makeMemory` · `decayTo` · `retention` · `activation` · `retrieve` · `explainRetrieve` · `projectAt` · `lambdaOf` · `decayValue` · `tierOf` · `countByTier` · `fmtTierCounts` · `tierAt` · `tierMult` · `effectiveAge` · `tokenize` · `overlap` · `evidenceGuard` · `updateBelief` · `buildContext` …

完整签名见 [`types/index.d.ts`](./types/index.d.ts)（带 TypeScript 类型）。

---

## 落盘格式

```
<dir>/识海/<gid>/识海.jsonl    ← 记忆，一行一条，记事本直接能看
<dir>/识海/<gid>/证据.jsonl
<dir>/识海/<gid>/信念.jsonl
<dir>/识海/<gid>/状态.jsonl    ← 单行，覆盖写
```

同一 ID 以最后一条有效记录为准。读取时跳过损坏行，冗余记录达到 5000 条时尝试压缩。批量衰减会重写记忆表。建议单进程写入，四张表之间没有事务保证。

---

## 跑一下

```bash
node examples/demo.mjs     # 不联网的完整演示：看她怎么想起来、怎么忘
npm test                   # 全部离线测试
```

---

## 已知取舍

| 取舍 | 原因 |
|---|---|
| 用 2-gram 不用向量 | 群里一分钟几十条，embedding 太贵；真正决定想起什么的是 R/S/E |
| 激活阈值默认 0.30 而非 0.58 | 短句中文的 2-gram 重叠率本身只有 0.2~0.3，0.58 会让「上周刚说过的事」也忘掉 |
| 可检索性有慢尾（不归零） | 一个月后细节全糊但关键词一提仍能被勾出来；否则是「失忆」不是「遗忘」 |
| 参数只影响速度 | 调错最多让她迟钝，不会变成另一个人 |

---

## 灵感与来源

识海由大肥鱼 QQ 机器人的记忆模块独立而来。早期设计参考了「小凌的创造者」公开演示的行为，代码为独立实现。更多设计来源见 [变更记录](CHANGELOG.md)。

## License

MIT

## 自动化测试

[GitHub Actions 配置示例](docs/test.yml.example) 覆盖 Windows 和 Linux 上的 Node.js 18、22、24。若要在自己的仓库启用，请将文件放到 `.github/workflows/test.yml`。本地运行 `npm test` 无需 GitHub 授权。
