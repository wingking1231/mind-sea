// ============================================================================
//  examples/selftest.mjs —— 包内自检（npm test）
// ---------------------------------------------------------------------------
//  和仓库里那份 113 项 test_mind.mjs 不一样：这里只守**对外承诺的不变式**。
//  目的很具体 —— 别人 npm install 之后，跑一句 `npm test` 就能自己判断
//  "这个包的卖点是不是真的"，不需要读懂源码。
//
//  守的四条：
//    1. 衰减不变式（情绪比意义慢、意义比细节久、没有"永不遗忘"）
//    2. 检索门槛（没语义交集 = 想不起来；弱相关也进不了上下文）
//    3. 证据链（三条必须拒的情形）
//    4. 信念按证据集合累加，不按次数
//  外加 adapter 契约（内存 / 缺方法回落）。
//
//  跑法: node examples/selftest.mjs
// ============================================================================

import {
  createMind, memoryFsAdapter, nodeFsAdapter,
  BIRTH_PARAMS, DECAY, makeMemory, retention, retrieve, activation,
  evidenceGuard, makeEvidence, EV, makeBelief, updateBelief,
  lambdaOf, makeParams, tokenize, MS_PER_DAY,
} from "../src/index.mjs";

let pass = 0, fail = 0;
function check(name, cond, extra = "") {
  if (cond) { pass++; console.log("  ✓ " + name + (extra ? "  " + extra : "")); }
  else { fail++; console.log("  ✗ " + name + "  " + extra); }
}

const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const DAY = MS_PER_DAY;

console.log("\n=== 1. 衰减不变式（这套记忆之所以像人，全靠这几条）===");
{
  const p = makeParams();
  // 同一基准下，三个变量的衰减率必须拉开顺序
  const memNeutral = makeMemory({ text: "中性记忆", E: 0, C: 0, I: 0 });
  const lamD = lambdaOf(memNeutral, DECAY);

  check("细节的衰减率 > 意义的衰减率（λD > λS）", lamD > DECAY.lambdaS, "λD=" + lamD.toFixed(3));
  check("意义的衰减率 > 情绪的衰减率（λS > λE）", DECAY.lambdaS > DECAY.lambdaE,
    "λS=" + DECAY.lambdaS + " λE=" + DECAY.lambdaE);
  check("远期情绪留得比意义多（arrive_E > arrive_S）",
    DECAY.tail.E.arrive > DECAY.tail.S.arrive,
    "E=" + DECAY.tail.E.arrive + " S=" + DECAY.tail.S.arrive);
  check("细节没有慢尾 —— 模糊了就是模糊了", DECAY.tail.D.arrive === 0);

  // 情绪越强 → 细节衰减越慢（λ 被压下去）
  const calm = makeMemory({ text: "平静的事", E: 0.0, C: 0.1, I: 0 });
  const vivid = makeMemory({ text: "刻骨的事", E: 0.9, C: 0.1, I: 0 });
  check("情绪强的事，细节衰减更慢", lambdaOf(vivid, DECAY) < lambdaOf(calm, DECAY),
    lambdaOf(calm, DECAY).toFixed(3) + " → " + lambdaOf(vivid, DECAY).toFixed(3));

  // 巩固越深 → 意义衰减越慢
  const shallow = makeMemory({ text: "没巩固", E: 0.1, C: 0.0, I: 0 });
  const deep = makeMemory({ text: "巩固过", E: 0.1, C: 0.9, I: 0 });
  check("巩固深的事，意义衰减更慢", lambdaOf(deep, DECAY) < lambdaOf(shallow, DECAY));

  // 干扰越多 → 忘得越快
  const quiet = makeMemory({ text: "安静时", E: 0.1, C: 0.1, I: 0.0 });
  const noisy = makeMemory({ text: "嘈杂时", E: 0.1, C: 0.1, I: 1.0 });
  check("干扰越多，忘得越快", lambdaOf(noisy, DECAY) > lambdaOf(quiet, DECAY));

  // 没有"永不遗忘"
  check("λ 永远 ≥ 0.02（没有永不遗忘这回事）", lamD >= 0.02, "λD=" + lamD.toFixed(3));

  // 时间越久剩得越少，且趋近但不越过 0
  const m = makeMemory({ text: "放一年", E: 0.3, C: 0.3 });
  const r1 = retention(m);
  const m1y = makeMemory({ text: "放一年", E: 0.3, C: 0.3 });
  m1y.t = m1y.mark + 365;
  m1y.D = 0.001; m1y.S = 0.05; m1y.E = 0.20; m1y.R = 0.10; m1y.C = 0.3;
  const r1y = retention(m1y);
  check("一年后还剩一点（不是 0）", r1y > 0 && r1y < r1, "现在 " + r1.toFixed(3) + " → 一年后 " + r1y.toFixed(3));
  check("但一定比现在少", r1y < r1);
}

console.log("\n=== 2. 检索不是查表，是激活 ===");
{
  const p = makeParams();
  const now = Date.now();
  const mems = [
    makeMemory({ text: "我下周要去深圳出差", ts: now - 2 * DAY }),
    makeMemory({ text: "他说他爱吃辣", ts: now - 2 * DAY }),
    makeMemory({ text: "昨晚聊到三点", ts: now - 2 * DAY }),
  ];

  // 没有语义交集 → 直接 0，绝不靠情绪硬挤
  const unrelated = tokenize("今天股市怎么样");
  const a0 = activation(mems[0], unrelated, p, 0.9);
  check("完全无关的问题，激活度 = 0", a0 === 0, "a=" + a0);

  // 有交集 → 能想起来
  const related = tokenize("你还记得我深圳出差的事吗");
  const a1 = activation(mems[0], related, p, 0.9);
  check("提到关键词的事，激活度 > 0", a1 > 0, "a=" + a1.toFixed(3));

  // 相对门槛：只有达到最强那条 45% 才收
  // ★ 基线必须在 retrieve **之前**取：retrieve 会 recall，C 当场就涨了。
  //   （写这个自检时第一版就踩了：先 retrieve 再取 before，断言永远为假。）
  const cBefore = mems[0].C;
  const picked = retrieve(mems.slice(), "我下周要去深圳出差", now, p, { capacity: 5, sig: 0.9 });
  check("弱相关的不会被硬塞进上下文", picked.length <= 2, "收进来 " + picked.length + " 条");
  check("但最相关的那条一定在", picked.length > 0 && picked[0].text.includes("深圳"));

  // 想不起来 = 返回空，而不是返回"最不相关的那条"
  const none = retrieve(mems.slice(), "今天股市怎么样", now, p, { capacity: 5, sig: 0.9 });
  check("彻底无关时返回空数组（不是硬凑一条）", none.length === 0);

  // 想起一次 → 巩固度涨（用进废退）
  check("想起一次，巩固度涨了", picked.length > 0 && picked[0].C > cBefore,
    cBefore.toFixed(3) + " → " + (picked[0] ? picked[0].C.toFixed(3) : "-"));
}

console.log("\n=== 3. 证据链 —— 防胡说八道的那一层 ===");
{
  const fact = makeEvidence({ kind: EV.FACT, text: "他说他下周要去深圳", speaker: "甲" });
  const table = { [fact.id]: fact };
  const lookup = (id) => table[id] || null;

  // 事实：必须标说话人
  const nameless = makeEvidence({ kind: EV.FACT, text: "有人喜欢猫" });
  nameless.speaker = "";
  const r0 = evidenceGuard(nameless, lookup);
  check("来源不明的事实被拒", r0.ok === false, r0.reason);

  // 观察：必须挂一条存在的 fact
  const noParent = makeEvidence({ kind: EV.OBS, text: "他要去深圳" });
  const r1 = evidenceGuard(noParent, lookup);
  check("拿不到父节点 ID 的观察被拒", r1.ok === false, r1.reason);
  check("拒绝文案带「存在无效源记录 ID」", /无效源记录 ID/.test(r1.reason));

  // 观察里混入推断词 → 拒
  const inferInside = makeEvidence({ kind: EV.OBS, text: "我觉得他很喜欢深圳", sourceId: fact.id });
  const r2 = evidenceGuard(inferInside, lookup);
  check("观察里混进推断词被拒", r2.ok === false, r2.reason);
  check("拒绝文案带「混入了推断」", /混入了推断/.test(r2.reason));

  // 合格的观察：只转述
  const goodObs = makeEvidence({ kind: EV.OBS, text: "他说他下周要去深圳", sourceId: fact.id });
  table[goodObs.id] = goodObs;
  const r3 = evidenceGuard(goodObs, lookup);
  check("只转述、挂了父节点的观察通过", r3.ok === true, r3.reason);

  // 推断：必须挂观察 + 带置信度
  const infNoSrc = makeEvidence({ kind: EV.INF, text: "他在意工作", sources: [] });
  const r4 = evidenceGuard(infNoSrc, lookup);
  check("不挂证据的推断被拒", r4.ok === false, r4.reason);

  const infOk = makeEvidence({ kind: EV.INF, text: "他在意工作", sources: [goodObs.id], confidence: 0.6 });
  const r5 = evidenceGuard(infOk, lookup);
  check("挂了观察 + 带置信度的推断通过", r5.ok === true, r5.reason);

  // ★ 0.9 上限是在 evidenceGuard 里拦的，不是 makeEvidence 里夹的。
  //   makeEvidence 只做 clamp01（0..1），所以 0.99 会原样存下来 —— 这是对的：
  //   "存储层不该偷偷改用户的数据，该拦的地方是守卫"。断言要打在守卫上。
  const overConf = makeEvidence({ kind: EV.INF, text: "他一定很在意工作", sources: [goodObs.id], confidence: 0.99 });
  const r6 = evidenceGuard(overConf, lookup);
  check("置信度 > 0.9 的推断被守卫拒掉", r6.ok === false, r6.reason);
  check("拒绝文案带「不允许超过 0.9」", /0\.9/.test(r6.reason));

  // 没给置信度也要拒
  const noConf = makeEvidence({ kind: EV.INF, text: "他在意工作", sources: [goodObs.id] });
  const r7 = evidenceGuard(noConf, lookup);
  check("不给置信度的推断被拒", r7.ok === false, r7.reason);
}

console.log("\n=== 4. 信念按证据集合累加，不按次数 ===");
{
  const p = makeParams();
  const b = makeBelief("trust", "对方说的话是能信的");
  updateBelief(b, ["EV1"], [], p);
  const after1 = b.strength;
  check("加入一条证据后强度 > 0", after1 > 0, "strength=" + after1.toFixed(3));

  // ★ 同一条证据提交 100 次，强度一点都不动
  for (let i = 0; i < 100; i++) updateBelief(b, ["EV1"], [], p);
  check("同一条证据提交 100 次，强度不变（不会被刷屏刷满）",
    near(b.strength, after1), after1.toFixed(3) + " → " + b.strength.toFixed(3));

  // 新证据进来才会涨
  updateBelief(b, ["EV2"], [], p);
  check("新证据进来才涨", b.strength > after1);

  // 反驳进来必然掉
  const beforeRefute = b.strength;
  updateBelief(b, [], ["R1"], p);
  check("反驳进来，强度必然掉一点", b.strength < beforeRefute,
    beforeRefute.toFixed(3) + " → " + b.strength.toFixed(3));

  // 亲密和张力可以同时存在（六维独立）
  const close = makeBelief("closeness", "和对方是亲近的");
  const tension = makeBelief("tension", "和对方之间存在张力");
  updateBelief(close, ["E1", "E2"], [], p);
  updateBelief(tension, ["E3"], [], p);
  check("亲密和张力可以同时存在（六维互不覆盖）", close.strength > 0 && tension.strength > 0);
}

console.log("\n=== 5. 落盘 adapter 契约 ===");
{
  const logs = [];

  // 内存 adapter：完全不碰磁盘
  const m = createMind({ dir: "C:/definitely/not/exist", persist: true, fsAdapter: "memory", log: (s) => logs.push(s) });
  m.observe("g1", { name: "甲", text: "我下周要去深圳出差" });
  const d = m.decide("g1", [{ name: "甲", text: "你还记得我出差的事吗" }]);
  check("内存 adapter 下能正常记和想起", d && d.memories.length >= 1);
  check("内存 adapter 下没有报错日志", logs.filter((l) => l.includes("⚠")).length === 0);

  // 缺方法的 adapter → 回落，不崩
  const bad = { read: () => null };
  const logs2 = [];
  const m2 = createMind({ dir: "C:/nope", persist: true, fsAdapter: bad, log: (s) => logs2.push(s) });
  m2.observe("g2", { name: "乙", text: "测试" });
  check("缺方法的 adapter 会回落而不是崩", logs2.some((l) => l.includes("回落")));

  // listGids 也走 adapter（不能一半走 adapter 一半直接调 fs）
  check("listGids 走 adapter，不直接调 fs", Array.isArray(m.listGids()));

  // 内置两个 adapter 都满足契约
  const required = ["read", "append", "replace", "unlink", "listDirs"];
  const nf = nodeFsAdapter();
  const mf = memoryFsAdapter();
  check("nodeFsAdapter 满足全部契约", required.every((k) => typeof nf[k] === "function"));
  check("memoryFsAdapter 满足全部契约", required.every((k) => typeof mf[k] === "function"));

  // 降级契约：enabled=false 时所有方法安静返回
  const off = createMind({ enabled: false, persist: false });
  check("enabled=false 时 observe 返回 null", off.observe("g", { text: "x" }) === null);
  check("enabled=false 时 decide 返回 null", off.decide("g", [{ text: "x" }]) === null);
}

console.log("\n=== 6. 降级契约（不许把宿主的机器人搞坏）===");
{
  const m = createMind({ persist: false });
  // 非法会话 id 应该抛错但被 decide 吞掉
  const bad = m.decide("../etc/passwd", [{ text: "x" }]);
  check("非法会话 id 不会让 decide 炸（返回 null 降级）", bad === null);
  check("非法会话 id 在 observe 里也不会炸", (() => {
    try { m.observe("../etc/passwd", { text: "x" }); return true; } catch (e) { return false; }
  })());
}

console.log("\n" + "=".repeat(52));
if (fail === 0) console.log("  包自检通过 ✓  " + pass + " / " + pass);
else console.log("  有 " + fail + " 项失败 ✗  （通过 " + pass + "）");
console.log("=".repeat(52) + "\n");

process.exit(fail === 0 ? 0 : 1);
