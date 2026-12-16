// ============================================================================
//  mind/evidence.mjs —— 证据链 + 六维关系信念
// ---------------------------------------------------------------------------
//  这是整套系统里**最能防止她胡说八道**的一层。反推自 小凌 #14 的测试输出：
//
//    EvidenceGuard:
//      合法 Observation            → (True, 'OK')
//      假证据                      → (False, '存在无效源记录 ID: ["R9999"]')
//      Observation 里混入推断      → (False, 'Observation 中混入了推断')
//      合法 Inference              → (True, 'OK')
//      无证据 Inference            → (False, '存在无效 Observation ID: ["OBS_NOT_EXIST"]')
//
//    First Memory Chain:
//      R0045「别人在旁边我很紧张不敢动，但在你旁边我特别放松」
//        → OBS_EV005_001 → INF_EV005_001（置信度 0.65，evidence_verified）
//
//  ★ 三段式的意义：
//      事实（Evidence）  = 原文，一个字都不许改
//      观察（Observation）= 对原文的**转述**，必须挂 source 指向事实
//      推断（Inference） = 结论，必须挂 sources 指向观察，并且带置信度
//    每一层只能引用**上一层**，不能跳级、不能凭空造。
//    这样"她认为你讨厌她"这句话永远能追溯到你到底说过什么。
// ============================================================================

import { clamp01 } from "./params.mjs";
import { newId } from "./memory.mjs";

export const EV = Object.freeze({
  FACT: "fact",        // 事实：原文
  OBS: "obs",          // 观察：对事实的转述
  INF: "inf",          // 推断：结论
});

/** 六维关系：每一维都是一条独立的 Belief，互不覆盖。 */
export const DIMS = Object.freeze(["safety", "trust", "closeness", "tension", "uncertainty", "attachment"]);

export const DIM_LABEL = Object.freeze({
  safety: "安全感", trust: "信任", closeness: "亲近",
  tension: "张力", uncertainty: "不确定", attachment: "依恋",
});

// ---------------------------------------------------------------------------
//  推断词表：Observation 里出现这些词，就说明它已经不是"转述"而是"结论"了。
//  ★ 这份表是元规则的一部分，不针对任何具体的人设。
//
//  ★ 2026-11-02 修（重要）：原来这张表里混进了**日常对话的常用词**，
//    导致正常聊天被大面积误拦（实测「喜欢你，想你」「我喜欢吃火锅」直接被判"混入推断"丢掉）。
//    根因：这套 guard 的本意是"别把『她喜欢你』这种结论当事实存"，
//    但它用的是 `text.includes(word)` 全文匹配 —— 只要句子里有"喜欢"就拦，
//    分不清"我喜欢吃火锅"（陈述）和"她喜欢我"（推断）。
//
//    现在的做法：
//      1) 只保留**真正表示"下结论"**的词（所以/因此/说明/意味着/证明/显然…）
//      2) 「喜欢/讨厌/爱/想/觉得」这类**既可以是陈述也可以是推断**的词，
//         改成只在**第三人称 + 这些词**的组合里才拦
//      3) 增加 THIRD_PERSON 专门判这种模式
const INFER_WORDS = [
  "所以", "因此", "说明", "意味着", "证明", "反映出", "表明",
  "显然", "必然", "由此可见", "可见", "推断", "推测",
];

// 这些词单独出现不算推断，但"第三人称 + 这些词"就是推断
const JUDGE_WORDS = ["喜欢", "讨厌", "爱", "在意", "重视", "瞧不起", "看不起", "嫌弃",
  "认为", "觉得", "感觉", "估计", "肯定", "一定", "可能", "大概", "或许", "应该"];

// 第三人称主语（用于判"她喜欢你"这种）
const THIRD_PERSON = ["他", "她", "它", "他们", "她们", "这人", "那个人", "对方", "群友"];

const hasInferenceWord = (text) => {
  const t = String(text || "");
  // ① 明确的下结论词 → 直接算推断
  if (INFER_WORDS.some((w) => t.includes(w))) return true;
  // ② 第三人称 + 判断词 → 算推断（"她喜欢你" / "他觉得你不行"）
  for (const subj of THIRD_PERSON) {
    const i = t.indexOf(subj);
    if (i < 0) continue;
    const rest = t.slice(i + subj.length, i + subj.length + 12);
    if (JUDGE_WORDS.some((w) => rest.includes(w))) return true;
  }
  // ③ 第一/第二人称 + 判断词 → 是正常说话，不算推断
  return false;
};

/**
 * 造一个证据节点。**永远不改原文。**
 * @param {object} o
 * @param {string} o.kind  EV.FACT / EV.OBS / EV.INF
 * @param {string} o.text
 * @param {string} [o.sourceId]   OBS 必填：指向 fact 的 id
 * @param {string[]} [o.sources]  INF 必填：指向 obs 的 id
 * @param {number} [o.confidence] INF 必填：0..1
 * @param {string} [o.speaker]
 * @param {number} [o.ts]
 */
export function makeEvidence(o) {
  const kind = o.kind;
  const ts = Number(o.ts) || Date.now();
  return {
    id: o.id || newId(kind === EV.FACT ? "R" : kind === EV.OBS ? "OBS" : "INF"),
    kind,
    text: String(o.text || "").slice(0, 400),
    sourceId: o.sourceId ? String(o.sourceId) : null,
    sources: Array.isArray(o.sources) ? o.sources.map(String) : null,
    confidence: o.confidence == null ? null : clamp01(o.confidence),
    speaker: String(o.speaker || ""),
    ts,
    verified: false,
    verifyNote: "",
    memId: o.memId ? String(o.memId) : null,   // 挂在哪条记忆上（可选）
  };
}

/**
 * ★ EvidenceGuard：入库前的唯一闸门。
 *
 * @param {object} node 待入库的证据节点
 * @param {(id: string) => object|null} lookup  按 id 找已存在的证据
 * @returns {{ok: boolean, reason: string}}
 */
export function evidenceGuard(node, lookup) {
  if (!node || typeof node !== "object") return { ok: false, reason: "节点为空" };
  const text = String(node.text || "").trim();
  if (!text) return { ok: false, reason: "文本为空" };
  if (!Object.values(EV).includes(node.kind)) return { ok: false, reason: "未知的节点类型: " + node.kind };

  if (node.kind === EV.FACT) {
    // 事实节点没有前置条件 —— 它本身就是源头。但必须标出是谁说的。
    if (!node.speaker) return { ok: false, reason: "事实节点必须标明说话人（不允许来源不明的记忆）" };
    return { ok: true, reason: "OK" };
  }

  if (node.kind === EV.OBS) {
    const src = node.sourceId ? lookup(node.sourceId) : null;
    if (!src) return { ok: false, reason: '存在无效源记录 ID: ["' + (node.sourceId || "") + '"]' };
    if (src.kind !== EV.FACT) return { ok: false, reason: "观察只能引用事实，实际引用了 " + src.kind };
    if (hasInferenceWord(text)) return { ok: false, reason: "Observation 中混入了推断（含推断词）" };
    return { ok: true, reason: "OK" };
  }

  // INF
  const list = Array.isArray(node.sources) ? node.sources : [];
  if (!list.length) return { ok: false, reason: "推断必须至少挂一条证据" };
  const bad = [];
  for (const sid of list) {
    const s = lookup(sid);
    if (!s) bad.push(sid);
    else if (s.kind !== EV.OBS) bad.push(sid + "(类型 " + s.kind + ")");
  }
  if (bad.length) return { ok: false, reason: '存在无效 Observation ID: ["' + bad.join('","') + '"]' };
  if (node.confidence == null) return { ok: false, reason: "推断必须给出置信度" };
  if (node.confidence > 0.9) return { ok: false, reason: "单条推断的置信度不允许超过 0.9（留出被推翻的余地）" };
  return { ok: true, reason: "OK" };
}

/** 盖章（通过 guard 的节点才有证） */
export function stamp(node, verdict) {
  node.verified = !!verdict.ok;
  node.verifyNote = verdict.reason;
  return node;
}

// ---------------------------------------------------------------------------
//  信念（关系六维）
// ---------------------------------------------------------------------------
/**
 * 造一条"空信念"。
 * ★ strength 从 0 开始，不是 0.5 —— "没证据"和"证据一半"是两件事。
 */
export function makeBelief(dim, text, o = {}) {
  return {
    id: o.id || newId("BEL"),
    dim,
    text: String(text || ""),
    strength: 0,          // 由证据推出来的强度，不是直接赋值
    support: [],          // 支撑它的证据 id（集合，去重）
    refute: [],           // 反驳它的证据 id
    updatedAt: Number(o.ts) || Date.now(),
  };
}

/**
 * ★ 信念更新：按"证据集合"累加，不按次数累加。
 *
 * 小凌那条测试原文是：加入 EV005 后 strength 0.13，**重复提交同一证据仍 0.13**。
 * 这个细节很重要：否则同一件事被反复提起（群里刷屏），信念就会被刷到 1.0，
 * 人不是这么记住事情的。
 *
 * @param {object} b       信念
 * @param {string[]} supportIds 本次提交的支撑证据
 * @param {string[]} [refuteIds]
 * @param {object} p       BirthParams
 */
export function updateBelief(b, supportIds = [], refuteIds = [], p) {
  const add = (arr, ids) => {
    let added = 0;
    for (const id of ids) if (!arr.includes(id)) { arr.push(id); added++; }
    return added;
  };
  const nS = add(b.support, supportIds);
  const nR = add(b.refute, refuteIds);
  if (!nS && !nR) return 0;      // 没有新证据 → 强度一点都不动
  const s = b.support.length;
  const r = b.refute.length;
  // ★ 这里必须写成"1 −"的形式：
  //     s/(s+3)      → 1 条 0.25、2 条 0.40、3 条 0.50（证据越多越接近饱和）
  //     (1 − r/(r+2)) → 没有反驳是 1、1 条反驳 0.33、反驳越多越接近 0
  //   两者相乘才是"有力的支撑会被反驳显著削弱"。
  //   写成 r/(r+2) 就反了 —— 反驳越多反而越"有证据"，那样她会越被骂越信任你。
  const base = s / (s + 3);
  const penaltyKeep = 1 - r / (r + 2);
  const target = clamp01(base * penaltyKeep);
  const rate = clamp01((p && p.belief_update_rate) || 0.30);
  const before = b.strength;
  b.strength = clamp01(before + (target - before) * Math.max(rate, 0.5));
  // ★ 兜底：只要有**新的**反驳进来，强度就必须掉一点（哪怕只掉 2%）。
  //   否则"反驳把 target 拉低、但 target 仍高于当前 strength"时，
  //   强度会原地不动 —— 从使用者的角度看就是"她被打脸了却毫无反应"。
  if (nR > 0 && b.strength >= before) {
    b.strength = clamp01(before * 0.92 - 0.01);
  }
  b.updatedAt = Date.now();
  return b.strength - before;
}

/**
 * 文本 → 六维触发器。注意：这里只产生"该不该更新某一维"的**线索**，
 * 真正落库前仍要走 evidenceGuard（推断必须挂 observation）。
 *
 * ★ 2026-11-02 修（重要）：
 *   原来每条线索都带一个 `word`，但**没有方向**。调用方（index.mjs:218）
 *   一律 `updateBelief(b, [inf.id], [], p)` —— 全部塞进 support，refute 永远是空。
 *   后果：骂她（「讨厌你」「滚」「骗子」）被当成"支撑证据"，她的「亲近」和「张力」
 *   反而上升。用户看到的是"越骂她她越粘人"，跟设计的"关系成长"完全相反。
 *
 *   现在每条线索多带一个 `pol`（polarity）：
 *     pol = +1  支持这一维（关系往正向走）
 *     pol = -1  反驳这一维（关系往负向走）
 *     pol =  0  中性（只表示"这件事跟这一维有关"，不推动强度）
 *   调用方按 pol 分流到 support / refute。
 */
export function dimHints(text) {
  const t = String(text || "");
  const hints = [];
  const hit = (dim, w, pol) => hints.push({ dim, word: w, pol });

  // ---- 安全感 ----
  if (/谢谢|辛苦了|有你|陪我|安心|放心|不害怕|踏实/.test(t)) hit("safety", "安心", +1);
  if (/不相信|骗|骗子|敷衍|骗人|不可信|放鸽子|又忘/.test(t)) hit("safety", "不可信", -1);

  // ---- 信任 ----
  if (/答应|做到|说了就|靠谱|守约|一直|都会/.test(t)) hit("trust", "言行一致", +1);
  if (/食言|反悔|说话不算|放我鸽子|骗我/.test(t)) hit("trust", "食言", -1);

  // ---- 亲近 ----
  if (/喜欢你|想你|在乎|离不开|专属|最亲|心头肉/.test(t)) hit("closeness", "亲近", +1);
  if (/讨厌你|滚|烦人|离我远点|别烦我/.test(t)) hit("closeness", "疏远", -1);

  // ---- 张力（这一维"越高越紧张"，所以冲突是 +、修补是 -）----
  // ★ 2026-11-02：先判"修补"，命中修补就**不再判冲突**。
  //   否则「对不起，别生气」里的「生气」会同时命中冲突（+）和修补（-），
  //   两个方向互相抵消，等于道歉没效果。
  if (/对不起|抱歉|我错了|别生气|原谅|是我不对/.test(t)) {
    hit("tension", "修补", -1);
  } else if (/生气|无语|过分|讨厌你|滚|骂|贱|傻逼|闭嘴/.test(t)) {
    hit("tension", "冲突", +1);
  }

  // ---- 不确定（问句只是"她在意这件事"，方向中性）----
  if (/\?|？|为什么|怎么|到底|到底是不是|你确定/.test(t)) hit("uncertainty", "疑问", 0);

  // ---- 依恋 ----
  if (/想你|别走|陪我|一直在|不要离开|晚安/.test(t)) hit("attachment", "依恋", +1);
  if (/再见|走了|不聊了|下线|拜拜/.test(t)) hit("attachment", "离开", -1);

  return hints;
}

/** 给控制台的一行 */
export function fmtBelief(b) {
  return (DIM_LABEL[b.dim] || b.dim) + " " + b.strength.toFixed(2) +
    " (" + b.support.length + "证/" + b.refute.length + "反)";
}
