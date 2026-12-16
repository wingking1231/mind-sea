// ============================================================================
//  mind/xinguang.mjs —— 心光（注意）与心流（念头游走）
// ---------------------------------------------------------------------------
//  反推自小凌 #13 的调试输出：
//
//    【当前心光】
//    - 方向: external           ← 此刻注意力朝外还是朝内
//    - 注意强度: 0.525
//    - 可用心光: 1.000
//    - 关系相关度: 0.600
//    - 不确定性: 0.400
//    【当前心流】
//    - 模式: 回应外界
//    - 心光方向: external
//    - 工作容量: 1.000
//
//  以及 #14 的：  WS → Deliberator → Result
//                  ASS: Workspace → Deliberator → Result
//
//  ★ 两者的分工：
//      心光 = **看什么**（决定哪几条记忆进入意识，容量有限）
//      心流 = **怎么想**（在已经进入意识的东西之间找关联，走几步）
//    心流绝不能自己发明记忆 —— 它只能在心光给的集合里游走。
//    这条约束是"她不会越聊越飘"的关键。
// ============================================================================

import { clamp01 } from "./params.mjs";
import { tokenize, overlap } from "./text.mjs";

/**
 * 计算此刻的心光。
 *
 * ★ 注意：这里**不能**用字数来抬注意强度。
 *   实测（test_mind 第 12 节）发现：一句"周末看车那事定了吗"只有 9 个字，
 *   如果强度里带 0.2×(字数/40)，她坐在那儿等很久之后半衰的值会把
 *   "被直接问"的那份稀释掉，最后连"看车"都想不起来 —— 这是纯 bug 不是设计。
 *   注意强度只由**是否被直接问**和**是否是问句**决定；字数只影响"愿意说多少"，
 *   那是回复长度的事，不是注意的事。疲惫、不确定只做衰减。
 *
 * @param {object} o
 * @param {string} o.text       当前输入
 * @param {boolean} [o.mentioned] 是否点名/被直接问
 * @param {number} [o.social]   关系亲近度 0..1（用六维里的 closeness）
 * @param {number} [o.uncertainty] 当前不确定感
 * @param {object} [o.needs]    需求缺口 {social, rest, growth}
 * @param {number} [o.energy]   能量 0..1
 * @param {object} p            BirthParams
 */
export function lightOf(o, p) {
  const text = String(o.text || "");
  const q = /[?？]|吗|呢|为什么|怎么|啥|什么/.test(text) ? 1 : 0;
  const direct = o.mentioned === true;
  // 方向：有新输入/被叫 → 朝外；没有 → 朝内（发呆、回想）
  const external = direct || q ? 1 : 0.5;
  const energy = o.energy == null ? p.energy_setpoint : clamp01(o.energy);
  const tired = energy < p.energy_warning_threshold ? p.fatigue_sensitivity : 0;
  // 注意强度：被直接问 0.85 起步，只有问句 0.6，都没有 0.3；累的时候再打折
  const base = direct ? 0.85 : q ? 0.60 : 0.30;
  const intensity = clamp01(base - tired * 0.4);
  // 容量：能同时顾及几件事。注意强度高 + 选择性高 → 容量小但每件更清楚
  const cap = clamp01(0.35 + 0.65 * intensity) * (1 - 0.3 * p.attention_selectivity);
  return {
    direction: external >= 0.75 ? "external" : "internal",
    intensity,
    capacity: clamp01(cap),
    social: clamp01(o.social),
    uncertainty: clamp01(o.uncertainty == null ? p.metacognitive_uncertainty : o.uncertainty),
  };
}

/**
 * 心流：在已经进入意识的那几条记忆之间游走几跳。
 *
 * 规则：
 *   1. 起点 = 心光里激活度最高的那条
 *   2. 每一跳只跳到"和当前这条有词元交集"的邻居，交集越大越可能跳过去
 *   3. 走过的节点不重复走（避免车轱辘话）
 *   4. 跳数受 thought_persistence 限制 —— 她不是每次都想很深
 *
 * @param {object[]} pool  已进入意识的记忆（候选邻居）
 * @param {object} start   起点记忆
 * @param {string} query   当前输入（也算一个"线索节点"，但不是记忆）
 * @param {object} p       BirthParams
 * @returns {{path: object[], trail: string[], output: string}}
 */
export function flowOf(pool, start, query, p) {
  const path = [];
  const visited = new Set();
  let cur = start;
  const maxHops = 1 + Math.round(clamp01(p.thought_persistence) * 3); // 1..4 跳
  const trail = [];
  const toks = new Map(pool.map((m) => [m, new Set(tokenize(m.text))]));
  for (let hop = 0; hop < maxHops && cur; hop++) {
    path.push(cur);
    visited.add(cur.id);
    // 从当前节点出发，找最有"共同词"的邻居
    let best = null;
    let bestScore = 0;
    const ct = toks.get(cur) || new Set(tokenize(cur.text));
    for (const m of pool) {
      if (visited.has(m.id)) continue;
      const s = overlap([...ct], toks.get(m) ? [...toks.get(m)] : tokenize(m.text));
      const weighted = s * (0.5 + 0.5 * clamp01(m.S));
      if (weighted > bestScore) { bestScore = weighted; best = m; }
    }
    // 跳不过去就算了 —— 宁可停下，也不要为了"想出个结论"乱连
    if (!best || bestScore < 0.05) break;
    trail.push(hop + ":" + bestScore.toFixed(2));
    cur = best;
  }
  // 输出：把路径拼成一句"她在想什么"。★ 这只是描述，不是台词。
  const output = path.map((m) => String(m.text).slice(0, 18)).join(" → ");
  return { path, trail, output };
}

/**
 * 把心光 + 心流压成给模型看的几行。
 * ★ 不给结论，只给状态 —— 结论必须由模型自己在提示词约束下生成。
 */
export function xinguangLines(light, flow) {
  const l = [];
  l.push("· 方向: " + light.direction + "  注意强度: " + light.intensity.toFixed(3) +
    "  可用心光: " + light.capacity.toFixed(3) +
    "  关系相关度: " + light.social.toFixed(3) +
    "  不确定性: " + light.uncertainty.toFixed(3));
  l.push("· 模式: " + (light.direction === "external" ? "回应外界" : "向内回想"));
  if (flow && flow.path.length > 1) {
    l.push("· 心流走位: " + flow.path.map((m) => String(m.text).slice(0, 14)).join(" → "));
  }
  return l;
}
