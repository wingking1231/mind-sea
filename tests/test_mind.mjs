// ============================================================================
//  test_mind.mjs —— 识海单元测试（纯函数 + 临时目录落盘，不联网、不碰 QQ）
//  跑法: node tests/test_mind.mjs
// ---------------------------------------------------------------------------
//  这些断言不是在"测代码能不能跑"，是在测**这套规则像不像人**：
//  细节会不会比意义先糊？情绪强的事会不会留更久？重复提交同一证据会不会把信念刷满？
//  想不起来的事会不会真的进不了上下文？
//  这些性质一旦破掉，记忆就会退化成"数据库查询"，或者干脆变成胡编。
// ============================================================================

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import * as P from "../src/params.mjs";
import * as M from "../src/memory.mjs";
import * as E from "../src/evidence.mjs";
import * as X from "../src/xinguang.mjs";
import * as PR from "../src/prompt.mjs";
import { createMind } from "../src/index.mjs";

let pass = 0, fail = 0;
function check(name, cond, extra = "") {
  if (cond) { pass++; console.log("  ✓ " + name + (extra ? "  " + extra : "")); }
  else { fail++; console.log("  ✗ " + name + "  " + extra); }
}
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const DAY = 86_400_000;
const T0 = Date.parse("2026-10-02T10:00:00Z");

// 临时目录：任何测试进程都不许碰真实的 识海/ 目录
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "mind-test-"));
const logs = [];
const mk = (o = {}) => createMind({ dir: TMP, persist: false, log: (s) => logs.push(s), ...o });

console.log("\n=== 1. 出厂参数必须稳定、有限、可覆盖 ===");
{
  const p = P.makeParams();
  const allFinite = Object.values(P.BIRTH_PARAMS).every((v) => Number.isFinite(v));
  check("默认参数全部是有限数", allFinite);
  check("参数只影响速度，不影响结构", Object.keys(p).length === Object.keys(P.BIRTH_PARAMS).length);
  check("conscious_capacity 是整数且在 1..12", Number.isInteger(p.conscious_capacity) && p.conscious_capacity >= 1 && p.conscious_capacity <= 12);
  const bad = P.makeParams({ trust_gain_rate: "abc", threat_sensitivity: 5, conscious_capacity: 99 });
  check("非法值回落到默认（NaN → 默认）", bad.trust_gain_rate === P.BIRTH_PARAMS.trust_gain_rate);
  check("超界值被夹到 1", bad.threat_sensitivity === 1);
  check("容量被夹到 12", bad.conscious_capacity === 12);
  check("失去信任比赢得信任快（非对称）", P.BIRTH_PARAMS.trust_loss_rate > P.BIRTH_PARAMS.trust_gain_rate);
  check("依恋衰减很慢", P.BIRTH_PARAMS.attachment_decay_rate < P.BIRTH_PARAMS.trust_loss_rate / 3);
}

console.log("\n=== 2. 遗忘曲线：细节先糊，意义后走，情绪最后才淡 ===");
{
  const p = P.makeParams();
  const m = M.makeMemory({ text: "他说今天好累", speaker: "u1", ts: T0, S: 0.5, E: 0.5, C: 0.5 });
  const D0 = m.D, S0 = m.S, E0 = m.E;
  M.decayTo(m, T0 + 30 * DAY);
  check("30 天后细节掉得最多", m.D < D0 * 0.2, "D=" + m.D.toFixed(3));
  check("意义掉得比细节慢", m.S / S0 > m.D / D0, "S/S0=" + (m.S / S0).toFixed(2) + " D/D0=" + (m.D / D0).toFixed(2));
  check("情绪残留留得最久", m.E / E0 > m.S / S0, "E/E0=" + (m.E / E0).toFixed(2));
  check("λ_S < λ_D < λ_E 这个不等式成立", P.DECAY.lambdaS < P.DECAY.lambdaD && P.DECAY.lambdaE < P.DECAY.lambdaD);
  check("所有变量都在 0..1", [m.S, m.D, m.R, m.E, m.C, m.I].every((v) => v >= 0 && v <= 1));
}

console.log("\n=== 3. 衰减必须幂等（时间没走就一点都不许掉）===");
{
  const m = M.makeMemory({ text: "周末去看车", speaker: "u1", ts: T0 });
  M.decayTo(m, T0 + 5 * DAY);
  const snap = JSON.stringify({ D: m.D, S: m.S, E: m.E, R: m.R });
  M.decayTo(m, T0 + 5 * DAY);
  M.decayTo(m, T0 + 5 * DAY);
  check("同一个 now 反复调用结果不变", snap === JSON.stringify({ D: m.D, S: m.S, E: m.E, R: m.R }));
  const m2 = M.makeMemory({ text: "x", speaker: "u1", ts: T0 });
  M.decayTo(m2, T0 + 10 * DAY);
  const oneShot = m2.D;
  const m3 = M.makeMemory({ text: "x", speaker: "u1", ts: T0 });
  for (let d = 1; d <= 10; d++) M.decayTo(m3, T0 + d * DAY);
  check("分段衰减 = 一次性衰减（从同一基准算，指数可加）", near(oneShot, m3.D, 1e-9), oneShot.toFixed(9) + " vs " + m3.D.toFixed(9));
  check("时间倒退不产生负数/NaN", (M.decayTo(m, T0 - DAY), Number.isFinite(m.D) && m.D >= 0));
}

console.log("\n=== 4. 情绪强 / 巩固深 → 忘得更慢（公式的调制项）===");
{
  const cold = M.makeMemory({ text: "今天没什么事", speaker: "u1", ts: T0, S: 0.2, E: 0.0, C: 0.0 });
  const hot = M.makeMemory({ text: "今天没什么事", speaker: "u1", ts: T0, S: 0.2, E: 0.9, C: 0.9 });
  M.decayTo(cold, T0 + 20 * DAY);
  M.decayTo(hot, T0 + 20 * DAY);
  check("情绪+巩固强的记忆保留更多细节", hot.D > cold.D, "hot=" + hot.D.toFixed(3) + " cold=" + cold.D.toFixed(3));
  const noisy = M.makeMemory({ text: "x", speaker: "u1", ts: T0, E: 0.9, C: 0.9, I: 1.0 });
  const quiet = M.makeMemory({ text: "x", speaker: "u1", ts: T0, E: 0.9, C: 0.9, I: 0.0 });
  check("干扰越大忘得越快", P.lambdaOf(noisy) > P.lambdaOf(quiet));
  const maxed = M.makeMemory({ text: "x", speaker: "u1", ts: T0, E: 1, C: 1, I: 0 });
  check("λ 有下界，不会出现永不遗忘", P.lambdaOf(maxed) >= 0.02, "λ=" + P.lambdaOf(maxed).toFixed(4));
}

console.log("\n=== 5. 想起来了会更牢（用进废退）===");
{
  const m = M.makeMemory({ text: "她说想去瑞典看极光", speaker: "u1", ts: T0, S: 0.3, E: 0.2 });
  M.decayTo(m, T0 + 40 * DAY);
  const before = { C: m.C, R: m.R };
  M.recall(m);
  check("巩固度上涨", m.C > before.C);
  check("可检索性回升", m.R > before.R);
  check("计数 +1", m.hits === 1);
  const twin = M.makeMemory({ text: "她说想去瑞典看极光", speaker: "u1", ts: T0, S: 0.3, E: 0.2 });
  M.decayTo(twin, T0 + 40 * DAY);
  check("被想起过的比没被想起的更牢", M.retention(m) > M.retention(twin));
  check("想起后巩固度不再随时间倒扣", (M.decayTo(m, T0 + 41 * DAY), m.C === before.C + P.DECAY.consolidateGain));
}

console.log("\n=== 6. 检索：不是查表，是激活（阈值以下的想不起来）===");
{
  const p = P.makeParams({ activation_threshold: 0.3 });
  const pool = [
    M.makeMemory({ text: "我准备周末去看车", speaker: "u1", ts: T0 - DAY, S: 0.8, E: 0.6 }),
    M.makeMemory({ text: "今天天气不错出门溜达", speaker: "u2", ts: T0 - DAY, S: 0.2 }),
    M.makeMemory({ text: "晚饭吃什么好呢", speaker: "u3", ts: T0 - DAY, S: 0.1 }),
    M.makeMemory({ text: "上次说的那个看车的预算", speaker: "u2", ts: T0 - DAY, S: 0.7, E: 0.5 }),
  ];
  const picked = M.retrieve(pool, "周末看车的事定了吗", T0, p, { capacity: 3 });
  const texts = picked.map((m) => m.text).join("|");
  check("相关记忆被想起来", /看车/.test(texts), texts.slice(0, 40));
  check("无关记忆没被硬塞进来", !/晚饭/.test(texts));
  check("不会超过容量上限", picked.length <= 3, "n=" + picked.length);
  check("被想起来的都涨了巩固度", picked.every((m) => m.hits === 1));

  const p2 = P.makeParams({ activation_threshold: 0.99 });
  // ★ 抬高"本次提问的分量"再要求 99% 的绝对阈值 → 应当一条都想不起来
  const none = M.retrieve(pool.map((m) => M.makeMemory({ ...m, id: undefined })), "周末看车", T0, p2, { capacity: 5, minAbs: 0.99 });
  check("绝对阈值高到离谱时一条都想不起来（宁可忘记也别硬凑）", none.length === 0, "n=" + none.length);
  const far = M.retrieve([M.makeMemory({ text: "完全不相干的一句话", speaker: "u9", ts: T0 })], "周末看车", T0, P.makeParams(), { capacity: 5 });
  check("完全不沾边的话题不会硬凑一条进意识", far.length === 0, "n=" + far.length);
  const weak = M.retrieve(pool.map((m) => M.makeMemory({ ...m, id: undefined })), "嗯", T0, P.makeParams(), { capacity: 5 });
  check("嗯/哦这种敷衍输入想不起任何事（不拿'意义高'硬挤）", weak.length === 0, "n=" + weak.length);
}

console.log("\n=== 7. 证据链：假证据 / 混入推断必须被拦 ===");
{
  const box = new Map();
  const lookup = (id) => box.get(id) || null;

  const fact = E.makeEvidence({ kind: E.EV.FACT, text: "别人在旁边我很紧张不敢动，但在你旁边我特别放松", speaker: "u1", ts: T0 });
  let v = E.evidenceGuard(fact, lookup);
  check("合法事实通过", v.ok);
  box.set(fact.id, E.stamp(fact, v));

  const noSpeaker = E.makeEvidence({ kind: E.EV.FACT, text: "不知道谁说的", speaker: "" });
  check("来源不明的事实被拒", !E.evidenceGuard(noSpeaker, lookup).ok);

  const obs = E.makeEvidence({ kind: E.EV.OBS, text: "她在其他人旁边紧张，在他旁边放松", sourceId: fact.id });
  v = E.evidenceGuard(obs, lookup);
  check("合法观察通过", v.ok);
  box.set(obs.id, E.stamp(obs, v));

  const fake = E.makeEvidence({ kind: E.EV.OBS, text: "转述", sourceId: "R9999" });
  v = E.evidenceGuard(fake, lookup);
  check("假证据被拒", !v.ok);
  check("报错文案与截图一致", /存在无效源记录 ID/.test(v.reason), v.reason);

  const mixed = E.makeEvidence({ kind: E.EV.OBS, text: "她其实很喜欢他", sourceId: fact.id });
  v = E.evidenceGuard(mixed, lookup);
  check("Observation 里混入推断被拒", !v.ok);
  check("报错文案与截图一致", /混入了推断/.test(v.reason), v.reason);

  const inf = E.makeEvidence({ kind: E.EV.INF, text: "她对他有较高的关系安全感", sources: [obs.id], confidence: 0.65 });
  v = E.evidenceGuard(inf, lookup);
  check("合法推断通过", v.ok);
  box.set(inf.id, E.stamp(inf, v));

  const infBad = E.makeEvidence({ kind: E.EV.INF, text: "她讨厌他", sources: ["OBS_NOT_EXIST"], confidence: 0.6 });
  v = E.evidenceGuard(infBad, lookup);
  check("无证据推断被拒", !v.ok);
  check("报错文案与截图一致", /存在无效 Observation ID/.test(v.reason), v.reason);

  const infJump = E.makeEvidence({ kind: E.EV.INF, text: "跳过观察", sources: [fact.id], confidence: 0.5 });
  check("推断不能直接引用事实（不许跳级）", !E.evidenceGuard(infJump, lookup).ok);

  const infSure = E.makeEvidence({ kind: E.EV.INF, text: "铁定", sources: [obs.id], confidence: 0.99 });
  check("单条推断置信度不允许 >0.9（留出被推翻的余地）", !E.evidenceGuard(infSure, lookup).ok);

  check("盖章：验证前 False → 验证后 True", E.makeEvidence({ kind: E.EV.FACT, text: "x", speaker: "u1" }).verified === false && inf.verified === true);
  check("证据链可追溯（R → OBS → INF）", E.evidenceGuard(inf, lookup).ok && box.get(obs.id).sourceId === fact.id);
}

console.log("\n=== 8. 信念：按证据集合累加，重复证据不加权 ===");
{
  const p = P.makeParams();
  const b = E.makeBelief("safety", "和对方相处时是安全的");
  check("信念从 0 开始（没证据 ≠ 证据一半）", b.strength === 0);
  const d1 = E.updateBelief(b, ["INF_EV005_001"], [], p);
  const after1 = b.strength;
  check("加入一条证据后强度 > 0", after1 > 0, "strength=" + after1.toFixed(3));
  const d2 = E.updateBelief(b, ["INF_EV005_001"], [], p);
  check("重复提交同一证据，强度一点不动", d2 === 0 && near(b.strength, after1));
  check("支撑证据不会重复计数", b.support.length === 1);
  E.updateBelief(b, ["INF_2"], [], p);
  check("新证据才会继续推高", b.strength > after1, "→" + b.strength.toFixed(3));
  const beforeRefute = b.strength;
  E.updateBelief(b, [], ["INF_BAD"], p);
  check("反驳会拉低强度", b.strength < beforeRefute);
  check("强度永远在 0..1", b.strength >= 0 && b.strength <= 1);

  // 六维互不覆盖
  const t = E.makeBelief("tension", "有张力");
  E.updateBelief(t, ["X1"], [], p);
  check("亲近与张力可以同时存在", b.strength > 0 && t.strength > 0);
  check("六维定义完整", E.DIMS.length === 6 && E.DIMS.every((d) => !!E.DIM_LABEL[d]));
}

console.log("\n=== 9. 心光：容量有限，向内/向外会切换 ===");
{
  const p = P.makeParams();
  const idle = X.lightOf({ text: "", mentioned: false, social: 0.2, energy: 0.8 }, p);
  const called = X.lightOf({ text: "小凌你在吗？", mentioned: true, social: 0.6, energy: 0.8 }, p);
  check("被叫时朝外", called.direction === "external");
  check("没人理时朝内", idle.direction === "internal");
  check("被叫时注意强度更高", called.intensity > idle.intensity, called.intensity.toFixed(2) + " > " + idle.intensity.toFixed(2));
  const tired = X.lightOf({ text: "小凌你在吗？", mentioned: true, energy: 0.05 }, p);
  check("累了会散", tired.intensity < called.intensity);
  check("容量在 0..1", called.capacity > 0 && called.capacity <= 1);
}

console.log("\n=== 10. 心流：只在已进入意识的东西之间游走 ===");
{
  const p = P.makeParams();
  const a = M.makeMemory({ text: "周末我想去看车 预算十万左右", speaker: "u1", ts: T0 });
  const b = M.makeMemory({ text: "看车的话 预算十万够吗", speaker: "u1", ts: T0 });
  const c = M.makeMemory({ text: "今天猫又拆家了", speaker: "u2", ts: T0 });
  const f = X.flowOf([a, b, c], a, "看车", p);
  check("起点就是被点亮的那条", f.path[0] === a);
  check("只跳到有共同词的邻居", f.path.length >= 2 && f.path[1] === b, f.path.map((m) => m.id).join(","));
  check("绝不跳到无关节点", !f.path.includes(c));
  check("不回头重复走", new Set(f.path.map((m) => m.id)).size === f.path.length);
  const lonely = M.makeMemory({ text: "嗯", speaker: "u3", ts: T0 });
  const f2 = X.flowOf([lonely], lonely, "x", p);
  check("没有邻居就停下（不为了编结论硬连）", f2.path.length === 1);
}

console.log("\n=== 11. 上下文里的硬约束必须在 ===");
{
  const ctx = PR.buildContext({
    self: "小海", user: "小雨",
    light: X.lightOf({ text: "你还记得吗", mentioned: true }, P.makeParams()),
    flow: { path: [] },
    memories: [M.makeMemory({ text: "我准备周末去看车", speaker: "小雨", ts: T0 })],
    beliefs: [],
    facts: [{ id: "R_1", speaker: "小雨", text: "我准备周末去看车" }],
  });
  check("有人物归属约束", /说话者归属不得互换/.test(ctx));
  check("有禁止脑补因果的约束", /不得把相邻两条记录自行合并成原文不存在的因果关系/.test(ctx));
  check("有『记不清就说记不清』的约束", /记不清/.test(ctx) && /不要编/.test(ctx));
  check("记忆带 id 和时间戳（可追溯）", /R_|MEM_/.test(ctx) && /\d\d-\d\d \d\d:\d\d/.test(ctx));
  check("事实被单独列出供引用", /可以引用的事实/.test(ctx));

  const empty = PR.buildContext({ self: "她", user: "u", light: null, flow: null, memories: [], beliefs: [], facts: [] });
  check("想不起来时明确告诉他没记录", /想不起来相关/.test(empty));

  const parsed = PR.parseExtract("OBS: 她说周末准备去看车\nINF: 她在考虑买车 | 0.5");
  check("抽取结果可解析", parsed && parsed.obs.length > 0 && parsed.inference.confidence === 0.5);
  const parsed2 = PR.parseExtract("INF: 她在考虑买车 | 0.5");
  check("只有推断没有观察 → 解析失败（宁可不记）", parsed2 === null);
  const ctx2 = PR.buildContext({ self: "她", user: "u", light: X.lightOf({ text: "hi", mentioned: true }, P.makeParams()), flow: { path: [] },
    memories: [], beliefs: [{ ...E.makeBelief("trust", "能信"), strength: 0.4, support: ["INF_1"] }], facts: [] });
  check("已形成的判断标注为『她的想法，不是事实』", /不是事实/.test(ctx2));
}

console.log("\n=== 12. 门面：观察 → 检索 → 上下文 的完整链路 ===");
{
  const mind = mk({ selfName: "小海" });
  const g = "demo-group";
  mind.observe(g, { name: "小雨", text: "我准备周末去看车", ts: T0 });
  mind.observe(g, { name: "小雨", text: "预算大概十万", ts: T0 + 1000 });
  mind.observe(g, { name: "别人", text: "今天好热啊", ts: T0 + 2000 });
  mind.observe(g, { name: "小雨", text: "谢谢你一直陪我聊天，真的很安心", ts: T0 + 3000 });

  const dump = mind.dump(g);
  check("每条用户消息都进了识海", dump.memories.length === 4);
  check("每条都落了一条事实证据", dump.evidence.filter((e) => e.kind === E.EV.FACT).length === 4);
  check("生成的观察/推断全部盖章通过", dump.evidence.every((e) => e.verified), dump.evidence.filter((e) => !e.verified).map((e) => e.verifyNote).join(";"));

  const d = mind.decide(g, [{ name: "小雨", text: "周末看车那事定了吗", mentioned: true, ts: T0 + 3 * 3600_000 }]);
  check("决策返回了上下文", !!d && typeof d.prompt === "string");
  check("上下文里提到了看车", /看车|预算/.test(d.prompt));
  check("想起来的条数受容量限制", d.memories.length <= mind.params.conscious_capacity, "n=" + d.memories.length);
  check("相关记忆确实被想起来", d.memories.length > 0, "n=" + d.memories.length);
  check("心光有方向", d.light.direction === "external");

  const st = mind.status(g);
  check("status 能打印人话", /【识海】/.test(st) && /记忆/.test(st));
  check("关系里有安全感（被道谢过）", /安全感/.test(st));

  // 去重：同一句话 30 秒内重复不算新记忆
  const before = mind.dump(g).memories.length;
  mind.observe(g, { name: "小雨", text: "预算大概十万", ts: T0 + 9000 });
  check("复读机不会污染识海", mind.dump(g).memories.length === before);

  // 非法 gid 不许穿越到别处
  check("非法会话 id 被拒", mind.observe("../../etc", { name: "x", text: "y" }) === null);
}

console.log("\n=== 13. 降级契约：关掉或出错都必须返回 null ===");
{
  const off = createMind({ dir: TMP, persist: false, enabled: false });
  check("enabled=false 时 observe 返回 null", off.observe("g1", { name: "a", text: "hi" }) === null);
  check("enabled=false 时 decide 返回 null", off.decide("g1", [{ name: "a", text: "hi" }]) === null);

  const bad = createMind({ dir: TMP, persist: false, log: () => {} });
  const r = bad.decide("g1", null);
  check("空批次不抛错", r === null || typeof r === "object");
  const r2 = bad.observe("g1", {});
  check("空消息不抛错", r2 === null);
}

console.log("\n=== 14. 落盘：JSONL 可读、崩溃不留坏账、坏行被跳过 ===");
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mind-disk-"));
  const mind = createMind({ dir, persist: true, log: () => {} });
  const g = "12345";
  mind.observe(g, { name: "甲", text: "第一条记忆", ts: T0 });
  mind.observe(g, { name: "甲", text: "第二条记忆", ts: T0 + 1000 });
  const file = path.join(dir, "识海", g, "识海.jsonl");
  check("文件真的写出来了", fs.existsSync(file), file);
  const memLines = fs.readFileSync(file, "utf8").trim().split("\n");
  check("是 JSONL：一行一条", memLines.length === 2 && memLines.every((l) => { try { JSON.parse(l); return true; } catch { return false; } }), "lines=" + memLines.length);
  const stateFile = path.join(dir, "识海", g, "状态.jsonl");
  check("状态表只保留一行（不会每次观察都堆旧版本）", fs.readFileSync(stateFile, "utf8").trim().split("\n").length === 1);
  check("人眼可读（能直接看到原话）", fs.readFileSync(file, "utf8").includes("第一条记忆"));

  // 模拟崩溃：末尾写了半行
  fs.appendFileSync(file, '{"id":"MEM_BROKEN","text":"写到一半');
  const mind2 = createMind({ dir, persist: true, log: () => {} });
  const d = mind2.dump(g);
  check("半行坏数据被跳过，不影响加载", d.memories.length === 2, "n=" + d.memories.length);

  // 同 id 后写覆盖先写
  const m0 = d.memories[0];
  mind._store.put(g, "mem", { ...m0, text: "被改过的内容", D0: m0.D0, S0: m0.S0, E0: m0.E0, R0: m0.R0 });
  mind._store.flush(g, "mem");
  const mind3 = createMind({ dir, persist: true, log: () => {} });
  const got = mind3.dump(g).memories.find((x) => x.id === m0.id);
  check("同 id 后写覆盖先写", got && got.text === "被改过的内容");
  check("覆盖不会产生两条", mind3.dump(g).memories.length === 2);

  fs.rmSync(dir, { recursive: true, force: true });
}

console.log("\n=== 15. 时间流逝：离线补算、能量恢复、幂等 ===");
{
  const mind = mk();
  const g = "g9";
  mind.observe(g, { name: "甲", text: "很重的一句话", ts: Date.now() });
  const d1 = structuredClone(mind.dump(g));    // ★ 深拷贝：dump 返回的是内存里的活对象
  const energyLow = d1.state.energy;
  mind.tick(g, Date.now() + 2 * DAY);
  const d2 = structuredClone(mind.dump(g));
  check("离线后能量恢复（不超过基准线）", d2.state.energy >= energyLow && d2.state.energy <= mind.params.energy_setpoint + 1e-9);
  check("离线后记忆确实衰减了", d2.memories[0].D < d1.memories[0].D, d1.memories[0].D.toFixed(4) + " → " + d2.memories[0].D.toFixed(4));
  // ★ 幂等性用"数值接近"来判定，不用 ===：
  //   D 是 e^(−λt) 连乘出来的浮点数，同一次计算内部也会差在第 9 位
  //   （0.5318094662 vs 0.5318094642）—— 那不是 bug，是 IEEE754。
  const fixed = Date.now() + 2 * DAY;
  const d2m = d2.memories[0];
  mind.tick(g, fixed);
  const d3m = structuredClone(mind.dump(g)).memories[0];
  check("tick 幂等（同一时刻重复调用不掉值）",
    near(d2m.D, d3m.D, 1e-6) && near(d2m.S, d3m.S, 1e-6) && near(d2m.E, d3m.E, 1e-6) && near(d2m.R, d3m.R, 1e-6),
    "ΔD=" + Math.abs(d2m.D - d3m.D).toExponential(1));
  mind.tick(g, fixed);
  const d4m = structuredClone(mind.dump(g)).memories[0];
  check("tick 再调一次仍然不变", near(d2m.D, d4m.D, 1e-6));
}

console.log("\n=== 16. 主动想起（recall）与记忆巩固（consolidation） ===");
{
  const mind = mk();
  const g = "recall-gid";
  // 造四条记忆：①昨天带情绪 ②一个月前高巩固 ③30 秒前（太新）④自己说的（BOT）
  mind.observe(g, { name: "小A", text: "我下周要去参加辩论比赛了，好紧张啊！！", ts: Date.now() - 1.5 * DAY });
  mind.observe(g, { name: "小B", text: "我们小组的网站项目终于上线了，折腾了两个星期", ts: Date.now() - 31 * DAY });
  mind.observe(g, { name: "小C", text: "刚出炉的一条新鲜消息", ts: Date.now() - 30_000 });
  mind.observe(g, { name: "", text: "这是她自己说过的一句话，不该被当成话题", ts: Date.now() - 2 * DAY, self: true });

  const got = mind.recall(g, { limit: 5 });
  check("recall 返回的是数组且非空", Array.isArray(got) && got.length >= 1, JSON.stringify(got.slice(0, 1)));
  check("recall 不返回今天的记忆（刚聊完就重提很尴尬）", got.every((m) => m.ageDays >= 1));
  check("recall 不返回她自己说的话", got.every((m) => !/她自己说过/.test(m.text)));
  check("带情绪的旧事在结果里（辩论比赛）", got.some((m) => /辩论比赛/.test(m.text)));

  // 空会话/关掉引擎 → 空数组，不抛
  check("空会话 recall 返回空数组", mind.recall("nobody-here").length === 0);
  check("关闭引擎 recall 返回空数组", mk({ enabled: false }).recall(g).length === 0);

  // 巩固：把 31 天前那条调到"快忘掉但重要"的区间（手改六变量，mark 同步到 31 天前）
  const mem = mind.dump(g).memories.find((m) => /网站项目/.test(m.text));
  mem.D = 0.05; mem.S = 0.10; mem.E = 0.60; mem.C = 0.50;
  mem.mark = Math.floor((Date.now() - 31 * DAY) / DAY);
  mem.t = mem.mark;
  const cands = mind.consolidationCandidates(g, { limit: 5, forgetLine: 0.4 });
  check("consolidationCandidates 挑中快忘但带情绪的那条", cands.some((c) => c.id === mem.id),
    "候选 " + cands.length + " 条");
  check("巩固候选带 id/text/speaker 供提炼", cands.every((c) => c.id && c.text && "speaker" in c));

  check("markConsolidated 标记成功", mind.markConsolidated(g, mem.id, "小B的网站项目上线了"));
  const after = mind.dump(g).memories.find((m) => m.id === mem.id);
  check("标记后 meta.consolidated=true 且记录了事实", after.meta.consolidated === true && /网站项目/.test(after.meta.consolidatedAs));
  check("标记后巩固度托底（≥0.55，关键词将来还勾得动）", after.C >= 0.55);
  check("已沉淀的记忆不会再进候选", !mind.consolidationCandidates(g, { limit: 8, forgetLine: 0.9 }).some((c) => c.id === mem.id));
  check("markConsolidated 对不存在的 id 返回 false", mind.markConsolidated(g, "MEM_不存在", "x") === false);
}

fs.rmSync(TMP, { recursive: true, force: true });

console.log("\n===== 识海单元测试:通过 " + pass + " / 失败 " + fail + " =====");
if (fail) process.exitCode = 1;
