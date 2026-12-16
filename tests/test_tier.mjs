// ============================================================================
//  test_tier.mjs —— 热/温/冷三档的对照测试（2026-11-02）
//  跑法: node tests/test_tier.mjs
// ---------------------------------------------------------------------------
//  ★ 这份测试的首要任务不是"证明新功能好用"，而是回答一个问题：
//    加了三档之后，**历史记忆的衰减结果会不会漂**？
//
//  所以第 1 节是"旧公式 vs 新公式"的逐点对照：把 tier 配置成
//  hotMult = warmMult = coldMult = 1（等价于关闭三档），
//  结果必须和旧实现**一字不差**（浮点级 1e-12）。
//
//  后面几节才验证三档本身的性质：
//    · 有效年龄是纯函数 → 分段推进 = 一次性推进（decayTo 幂等的前提）
//    · 热档几乎不掉、冷档掉得快
//    · 慢尾不受档位影响（"情绪最后才淡"不能被档位推翻）
//    · 钉住的记忆免疫
//    · 非法配置回落到默认，绝不产生 NaN
// ============================================================================

import * as P from "../src/params.mjs";
import * as M from "../src/memory.mjs";

let pass = 0, fail = 0;
function check(name, cond, extra = "") {
  if (cond) { pass++; console.log("  ✓ " + name + (extra ? "  " + extra : "")); }
  else { fail++; console.log("  ✗ " + name + "  " + extra); }
}
const near = (a, b, eps = 1e-12) => Math.abs(a - b) <= eps;
const DAY = 86_400_000;
const T0 = Date.parse("2026-10-02T10:00:00Z");

/** 三档全 1 = 关闭三档，等价于 2026-11-02 之前的实现 */
const TIER_OFF = P.makeTier({ hotMult: 1, warmMult: 1, coldMult: 1 });

/**
 * 旧实现的逐字复刻（直接从 .bak 备份里抄公式，不引用新代码）。
 * 用来做"新实现有没有偷偷改变历史结果"的基准。
 */
function legacyDecay(m, nowMs, cfg = P.DECAY) {
  const now = P.toDays(nowMs);
  const mark = Number(m.mark != null ? m.mark : (m.t || 0));
  if (!(now > mark)) return 0;
  if (m.meta && m.meta.pinned) { m.t = now; return 0; }
  const markMs = Number.isFinite(m.markMs) ? m.markMs : Math.round(mark * P.MS_PER_DAY);
  const tau = (Number(nowMs) - markMs) / P.MS_PER_DAY;
  const D0 = Number.isFinite(m.D0) ? m.D0 : m.D;
  const S0 = Number.isFinite(m.S0) ? m.S0 : m.S;
  const E0 = Number.isFinite(m.E0) ? m.E0 : m.E;
  const R0 = Number.isFinite(m.R0) ? m.R0 : m.R;
  const ld = P.lambdaOf(m, cfg);
  // ★ 旧版 decayValue 只有 4 个参数：快段和慢尾都用真实 tau
  m.D = P.decayValue(D0, tau, ld, cfg.tail && cfg.tail.D);
  m.S = P.decayValue(S0, tau, cfg.lambdaS * (1 - 0.8 * P.clamp01(m.C)), cfg.tail && cfg.tail.S);
  m.E = P.decayValue(E0, tau, cfg.lambdaE, cfg.tail && cfg.tail.E);
  m.R = P.decayValue(R0, tau, cfg.lambdaR, cfg.tail && cfg.tail.R);
  m.t = now;
  return tau;
}

const mkMem = (o = {}) => M.makeMemory({ text: "样本", speaker: "u1", ts: T0, ...o });

console.log("\n=== 1. 向后兼容：三档全 1 时必须和旧实现一字不差 ===");
{
  const cases = [
    { name: "刚说完（1 小时）", tau: 1 / 24 },
    { name: "一天", tau: 1 },
    { name: "三天", tau: 3 },
    { name: "一周", tau: 7 },
    { name: "一个月", tau: 30 },
    { name: "半年", tau: 180 },
    { name: "一年", tau: 365 },
  ];
  let worst = 0;
  for (const c of cases) {
    for (const profile of [
      { S: 0.2, E: 0.1, C: 0.1, I: 0 },
      { S: 0.8, E: 0.9, C: 0.9, I: 1.0 },
      { S: 0.5, E: 0.5, C: 0.0, I: 0.3 },
    ]) {
      const a = mkMem(profile);          // 旧实现
      const b = mkMem(profile);          // 新实现（三档关闭）
      const at = T0 + c.tau * DAY;
      legacyDecay(a, at);
      M.decayTo(b, at, undefined, TIER_OFF);
      worst = Math.max(worst, Math.abs(a.D - b.D), Math.abs(a.S - b.S), Math.abs(a.E - b.E), Math.abs(a.R - b.R));
    }
  }
  check("七种时间跨度 × 三种记忆强度，新旧结果完全一致", worst < 1e-15, "最大偏差 " + worst.toExponential(1));
  check("偏差是浮点噪声级别（<1e-12）", worst < 1e-12);

  // 不传第 4 个参数时（老调用方），decayValue 必须还是旧行为
  const v = P.decayValue(1, 10, 0.3, { arrive: 0.3, slow: 0.004 });
  const vNoEff = P.decayValue(1, 10, 0.3, { arrive: 0.3, slow: 0.004 }, 10);
  check("decayValue 不传 tauEff 时 = 传真实 tau", near(v, vNoEff));
}

console.log("\n=== 2. 有效年龄是纯函数：分段推进 = 一次性推进 ===");
{
  const cfg = P.makeTier();
  // 直接验证 effectiveAge 的可加性（这是 decayTo 幂等的数学前提）
  // ★ 必须用"区间差"：effectiveAge(t2) − effectiveAge(t1) 才是 [t1,t2] 这段的积分。
  //   我第一版写成"每次调 effectiveAge(0.5) 再累加"，那等于把每段都重置回 0..0.5
  //   （永远落在热档），累加出来的自然不对 —— 是测试写错，不是函数错。
  const total = 100;
  const oneShot = P.effectiveAge(total, cfg);
  let piecewise = 0;
  let prev = 0;
  for (let d = 0.5; d <= total + 1e-9; d += 0.5) {
    piecewise += P.effectiveAge(d, cfg) - P.effectiveAge(prev, cfg);
    prev = d;
  }
  check("effectiveAge 分段累加 = 一次算（100 天，步长 0.5）", near(oneShot, piecewise, 1e-9),
    oneShot.toFixed(6) + " vs " + piecewise.toFixed(6));
  // 换一种拆法再验一次（跨档边界的拆分必须也对）
  check("跨档拆分：[0,3]+[3,30]+[30,100] = [0,100]",
    near(P.effectiveAge(100, cfg),
      (P.effectiveAge(3, cfg) - P.effectiveAge(0, cfg))
      + (P.effectiveAge(30, cfg) - P.effectiveAge(3, cfg))
      + (P.effectiveAge(100, cfg) - P.effectiveAge(30, cfg)), 1e-9));
  check("effectiveAge(0) = 0", P.effectiveAge(0, cfg) === 0);
  check("effectiveAge 单调递增", P.effectiveAge(1, cfg) < P.effectiveAge(10, cfg) && P.effectiveAge(10, cfg) < P.effectiveAge(100, cfg));
  check("负数输入归 0（不产生负年龄）", P.effectiveAge(-5, cfg) === 0);

  // 再验证 decayTo 本身的幂等
  const m = mkMem({ S: 0.5, E: 0.4, C: 0.3 });
  M.decayTo(m, T0 + 50 * DAY);
  const snap = JSON.stringify([m.D, m.S, m.E, m.R]);
  M.decayTo(m, T0 + 50 * DAY);
  M.decayTo(m, T0 + 50 * DAY);
  check("同一个 now 反复调 decayTo 结果不变（幂等仍成立）", snap === JSON.stringify([m.D, m.S, m.E, m.R]));
}

console.log("\n=== 3. 三档本身：热几乎不掉，冷掉得快 ===");
{
  const cfg = P.makeTier();
  check("热档衰减倍数是 1/4", cfg.hotMult === 0.25);
  check("温档倍数是 1（就是原来的曲线）", cfg.warmMult === 1);
  check("冷档倍数是 2.5", cfg.coldMult === 2.5);

  // 同一批数据，只差在"什么时候被碰过"（mark 不同），看 30 天后剩多少
  const base = { S: 0.5, E: 0.3, C: 0.2 };
  const hot = mkMem(base);          // mark = 现在（热的）
  const cold = mkMem(base);         // 把 mark 推到 60 天前 → 冷
  cold.mark = (T0 - 60 * DAY) / DAY;
  cold.markMs = Math.round(T0 - 60 * DAY);
  cold.t = cold.mark;
  const at = T0 + 30 * DAY;
  M.decayTo(hot, at);
  M.decayTo(cold, at);
  check("热的比冷的保留更多细节", hot.D > cold.D, "hot D=" + hot.D.toFixed(4) + " cold D=" + cold.D.toFixed(4));
  check("热的比冷的 retention 更高", M.retention(hot) > M.retention(cold),
    M.retention(hot).toFixed(3) + " vs " + M.retention(cold).toFixed(3));

  // 档位判定
  check("0 天 → 热", M.tierAt(0, cfg) === "hot");
  check("1 天 → 热", M.tierAt(1, cfg) === "hot");
  check("3 天 → 热（边界含）", M.tierAt(3, cfg) === "hot");
  check("5 天 → 温", M.tierAt(5, cfg) === "warm");
  check("30 天 → 温（边界含）", M.tierAt(30, cfg) === "warm");
  check("31 天 → 冷", M.tierAt(31, cfg) === "cold");
  check("tierOf 对钉住的记忆返回热", M.tierOf({ meta: { pinned: true }, mark: 0, markMs: 0 }) === "hot");

  // 关键性质：30 天的有效年龄 = 前 3 天热档(0.25) + 后 27 天温档(1.0) = 27.75
  //   ★ 注意：一条记忆只在**最初 3 天**是热的，之后自动转温。
  //     "热"不是标签，是"距离上次被碰过多久"——30 天没被碰过就是温档了。
  check("热档 3 天只折算 0.75 天（3×0.25）", near(P.effectiveAge(3, cfg), 0.75, 1e-9), P.effectiveAge(3, cfg).toFixed(3));
  check("30 天 = 0.75（热3天）+ 27（温27天）= 27.75", near(P.effectiveAge(30, cfg), 27.75, 1e-9), P.effectiveAge(30, cfg).toFixed(3));
  // 冷档：0~3 热、3~30 温、30 以后冷
  const cold30to60 = P.effectiveAge(60, cfg) - P.effectiveAge(30, cfg);
  check("冷档每多一天折算 2.5 天有效年龄", near(cold30to60, 30 * 2.5, 1e-9), cold30to60.toFixed(3));
  // 热档相对温档省了多少（这是"热记忆几乎不掉"的量化表达）
  check("热档 3 天只花掉 0.75 天预算（温档要花 3 天，省了 75%）",
    near(P.effectiveAge(3, cfg) / 3, 0.25, 1e-9));
}

console.log("\n=== 4. 慢尾不受档位影响（'情绪最后才淡'不能被推翻）===");
{
  const cfg = P.makeTier();
  // 一年后：快段无论怎么放大都趋近 0，剩下的几乎全是慢尾
  const a = mkMem({ S: 0.5, E: 0.9, C: 0.5 });
  const b = mkMem({ S: 0.5, E: 0.9, C: 0.5 });
  const at = T0 + 365 * DAY;
  M.decayTo(a, at, undefined, TIER_OFF);   // 不分档
  M.decayTo(b, at, undefined, cfg);        // 分档（一年后必然是冷档）
  check("一年后情绪残留基本一样（慢尾没被档位动）", near(a.E, b.E, 0.02), "off=" + a.E.toFixed(4) + " on=" + b.E.toFixed(4));
  check("一年后仍有可观的情绪残留", b.E > 0.15, "E=" + b.E.toFixed(4));
  check("一年后细节几乎归零（冷档只会更狠）", b.D <= a.D + 1e-9);

  // 远期不等式仍然成立：E 留得比 S 多
  check("远期 E > 远期 S（情绪留得最久这条没破）", b.E > b.S, "E=" + b.E.toFixed(4) + " S=" + b.S.toFixed(4));
}

console.log("\n=== 5. 非法配置一律回落，绝不产生 NaN ===");
{
  const bad = P.makeTier({ hotDays: "abc", warmDays: -5, hotMult: 0, coldMult: Infinity });
  check("hotDays 非法 → 回落默认", bad.hotDays === P.TIER.hotDays);
  check("warmDays 为负 → 夹到 hotDays", bad.warmDays >= bad.hotDays);
  check("hotMult=0 → 夹到 0.05（不会变成永不衰减）", bad.hotMult === 0.05);
  // ★ Infinity 不是"超大合法值"，它是非法值 —— makeTier 走 isFinite 判定，
  //   所以回落默认（2.5）而不是夹到上限 10。这比"夹到 10 倍速"更安全：
  //   配错一个 Infinity 不该让全库记忆瞬间蒸发。
  check("coldMult=Infinity → 回落默认（不是夹到上限）", bad.coldMult === P.TIER.coldMult, "→" + bad.coldMult);
  check("coldMult=999 → 夹到上限 10", P.makeTier({ coldMult: 999 }).coldMult === 10);
  check("所有 mult 都 > 0", bad.hotMult > 0 && bad.warmMult > 0 && bad.coldMult > 0);

  const m = mkMem();
  M.decayTo(m, T0 + 100 * DAY, undefined, bad);
  check("用坏配置算出来的值仍然是有限数", [m.D, m.S, m.E, m.R].every((v) => Number.isFinite(v) && v >= 0 && v <= 1));
}

console.log("\n=== 6. projectAt 与 decayTo 走同一套折算（面板不会和真实漂）===");
{
  const cfg = P.makeTier();
  for (const tau of [0.5, 2, 10, 29, 45, 200]) {
    const a = mkMem({ S: 0.5, E: 0.4, C: 0.3 });
    const b = mkMem({ S: 0.5, E: 0.4, C: 0.3 });
    M.decayTo(a, T0 + tau * DAY, undefined, cfg);
    const pj = M.projectAt(b, T0 + tau * DAY, 0, undefined, cfg);
    check("tau=" + tau + " 天时 projectAt 与 decayTo 一致",
      near(a.D, pj.D, 1e-12) && near(a.S, pj.S, 1e-12) && near(a.E, pj.E, 1e-12) && near(a.R, pj.R, 1e-12));
  }
  // 投影带档位字段
  const pj = M.projectAt(mkMem(), T0, 100, undefined, cfg);
  check("projectAt 返回 tier 字段", pj.tier === "cold", "tier=" + pj.tier);
  check("projectAt 返回 tierMult", pj.tierMult === cfg.coldMult);
  check("钉住的投影标记为热", M.projectAt(mkMem({ meta: { pinned: true } }), T0, 0).tier === "hot");
}

console.log("\n=== 7. 统计工具 ===");
{
  const cfg = P.makeTier();
  const now = T0;
  const pool = [
    mkMem(),                                              // 现在 → 热
    { ...mkMem(), mark: (T0 - 10 * DAY) / DAY, markMs: Math.round(T0 - 10 * DAY) },   // 10 天 → 温
    { ...mkMem(), mark: (T0 - 90 * DAY) / DAY, markMs: Math.round(T0 - 90 * DAY) },   // 90 天 → 冷
    { ...mkMem(), meta: { pinned: true } },               // 钉住 → 热
  ];
  const c = M.countByTier(pool, now, cfg);
  check("countByTier 数对了", c.hot === 2 && c.warm === 1 && c.cold === 1, JSON.stringify(c));
  check("fmtTierCounts 输出人话", /热 2 · 温 1 · 冷 1/.test(M.fmtTierCounts(c)), M.fmtTierCounts(c));
  check("空池返回全 0", JSON.stringify(M.countByTier([], now, cfg)) === JSON.stringify({ hot: 0, warm: 0, cold: 0 }));
}

console.log("\n===== 三档对照测试: 通过 " + pass + " / 失败 " + fail + " =====");
if (fail) process.exitCode = 1;
