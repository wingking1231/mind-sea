// ============================================================================
//  mind/prompt.mjs —— 把状态拼成给模型的上下文
// ---------------------------------------------------------------------------
//  骨架直接来自小凌 #13 的真实调试输出（原文照抄约束，因为这几条约束
//  是这套系统"不乱编"的最主要来源）：
//
//    【历史记忆人物映射】
//    - 帅帅: 当前用户。
//    - Zero_Ling: 小凌当前人格所继承的历史记忆来源中的说话者。
//    - 历史记录中的说话者归属不得互换。
//    - 使用记忆时必须保持原始事实边界。
//    - 不得把相邻两条记录自行合并成原文不存在的因果关系。
//
//  ★ 这五条不是"设定"，是**防幻觉的硬约束**。多人群聊里最常见的事故
//   就是"把 A 说的话当成 B 说的"，以及"把两条相邻消息脑补成因果"。
// ============================================================================

import { DIM_LABEL } from "./evidence.mjs";
import { xinguangLines } from "./xinguang.mjs";

const pad = (s, n) => String(s == null ? "" : s).slice(0, n);

/** 时间戳 → "10-07 21:13" */
export function fmtTime(ms) {
  const d = new Date(Number(ms) || Date.now());
  const p2 = (x) => String(x).padStart(2, "0");
  return p2(d.getMonth() + 1) + "-" + p2(d.getDate()) + " " + p2(d.getHours()) + ":" + p2(d.getMinutes());
}

/**
 * @param {object} o
 * @param {string} o.self       她自己的名字（当前昵称）
 * @param {string} o.user       当前用户/群的标识
 * @param {object} o.light      心光
 * @param {object} o.flow       心流
 * @param {object[]} o.memories 本次进入意识的记忆（已按激活度排序）
 * @param {object[]} o.beliefs  六维信念
 * @param {object[]} o.facts    最近的事实证据（带 id，方便模型引用）
 * @param {object} [o.params]   BirthParams
 * @param {string} [o.roleDesc] 角色设定原文（来自群设置/persona）
 */
export function buildContext(o) {
  const L = [];
  const beliefs = Array.isArray(o.beliefs) ? o.beliefs : [];
  const memories = Array.isArray(o.memories) ? o.memories : [];
  const facts = Array.isArray(o.facts) ? o.facts : [];

  // ---- 0. 身份与边界 ---------------------------------------------------------
  L.push("【你是谁】");
  L.push("你叫「" + pad(o.self || "她", 20) + "」。你有自己记得的事、自己的判断和自己的习惯。");
  if (o.roleDesc) L.push("角色设定：" + pad(o.roleDesc, 600));
  L.push("");

  // ---- 1. 人物归属（硬约束）--------------------------------------------------
  L.push("【人物归属 · 硬约束】");
  L.push("- 当前对话对象：" + pad(o.user || "对方", 40) + "。");
  L.push("- 下面【记忆】里的每一行都标了说话人；记忆中的说话者归属不得互换。");
  L.push("- 使用记忆时必须保持原始事实边界：只说记录里写了的事，不替记忆补充细节。");
  L.push("- 不得把相邻两条记录自行合并成原文不存在的因果关系。");
  L.push("- 不确定的事情就说不知道 / 记不清，不要编一个合理的故事补上。");
  L.push("");

  // ---- 2. 心光 / 心流 --------------------------------------------------------
  if (o.light) {
    L.push("【当前状态】");
    for (const line of xinguangLines(o.light, o.flow)) L.push(line);
    if (beliefs.length) {
      L.push("· 关系：" + beliefs.map((b) => (DIM_LABEL[b.dim] || b.dim) + b.strength.toFixed(2)).join("  "));
    }
    L.push("");
  }

  // ---- 3. 想起来的记忆 -------------------------------------------------------
  L.push("【此刻想得起来的记忆】");
  if (!memories.length) {
    L.push("（想不起来相关的。如果对方提到以前的事而你没记录，直接说记不清，不要编。）");
  } else {
    let lastName = null;
    for (const m of memories) {
      const who = m.kind === "bot" ? (o.self || "你") : (m.speaker || "?");
      const tag = "[" + m.id + " " + fmtTime(m.ts) + "]";
      L.push(tag + " " + who + "：" + pad(m.text, 120));
      lastName = who;
    }
    void lastName;
  }
  L.push("");

  // ---- 4. 带 id 的事实（供推断引用）-----------------------------------------
  if (facts.length) {
    L.push("【可以引用的事实】（要下结论时，结论必须能回到这些原话）");
    for (const f of facts.slice(0, 8)) {
      L.push("- " + f.id + " " + (f.speaker || "?") + "：" + pad(f.text, 100));
    }
    L.push("");
  }

  // ---- 5. 已形成的判断 -------------------------------------------------------
  const formed = beliefs.filter((b) => b.strength >= 0.15 && b.support.length > 0);
  if (formed.length) {
    L.push("【她目前的判断】（是她的想法，不是事实；可以被推翻）");
    for (const b of formed) {
      L.push("- " + (DIM_LABEL[b.dim] || b.dim) + "：" + pad(b.text, 60) +
        "（强度 " + b.strength.toFixed(2) + "，依据 " + b.support.length + " 条）");
    }
    L.push("");
  }

  return L.join("\n").trim();
}

/**
 * 让模型把一句话说成"观察 + 推断"的结构化输出（异步、可选）。
 * ★ 这个函数只负责**给提示词**，不做校验 —— 校验永远在 evidenceGuard 那一侧。
 */
export function buildExtractPrompt(factText) {
  return [
    "把下面这句话整理成两条：",
    "① 观察（只转述原话，不许出现：喜欢/讨厌/想/觉得/其实/所以/说明 这类词）",
    "② 推断（一句结论 + 0~1 的置信度，且不能超过 0.9）",
    "",
    "原话：" + String(factText || "").slice(0, 300),
    "",
    "严格按这个格式输出两行，不要别的内容：",
    "OBS: <观察>",
    "INF: <推断> | <置信度>",
  ].join("\n");
}

/** 解析 buildExtractPrompt 的输出。解析不出来就返回 null（宁可不记，也不记错）。 */
export function parseExtract(text) {
  const t = String(text || "");
  const obs = (t.match(/OBS\s*[:：]\s*(.+)/) || [])[1];
  const inf = (t.match(/INF\s*[:：]\s*(.+)/) || [])[1];
  if (!obs) return null;
  let inference = null;
  if (inf) {
    const parts = inf.split(/[|｜]/);
    const conf = Number(String(parts[1] || "").trim());
    inference = {
      text: String(parts[0] || "").trim(),
      confidence: Number.isFinite(conf) ? Math.max(0, Math.min(0.9, conf)) : null,
    };
    if (!inference.text) inference = null;
  }
  return { obs: obs.trim(), inference };
}
