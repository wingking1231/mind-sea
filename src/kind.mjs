// ============================================================================
//  mind/kind.mjs —— 记忆的"语义类型"六分类（2026-10-31 新增）
// ---------------------------------------------------------------------------
//  灵感来源：抖音「从绫开始」插件的记忆面板把记忆分成
//      事实 / 事件 / 偏好 / 承诺 / 关系 / 情绪
//  并给出各类型的条数分布（实测那套系统里：事实最多、情绪最少）。
//
//  ★ 为什么要分类：现有识海只有 M={S,D,R,E,C,I} 六个**机制变量**，
//    能算"忘多快"，但回答不了"这条记忆**是**什么"。分类带来的三个实际好处：
//      1. 注入 prompt 时能按类型组织（"她答应过的事"和"她喜欢什么"分开写）
//      2. 检索时能按类型加权（问"你答应过我什么"优先捞承诺，问"我喜欢啥"优先捞偏好）
//      3. 状态打印能给出分布，一眼看出这套记忆"健康不健康"
//
//  ★ 分类只用规则，不调模型（和 text.mjs 的分词哲学一致）：
//    群里一分钟几十条，每条都调模型判类型既贵又慢。
//    规则判不准的归 fact（最常见、最安全），宁可不分类也不要分错。
//
//  ★ 与 M={S,D,R,E,C,I} 的关系：
//    六分类是"标签"，不参与衰减计算 —— 衰减仍由 E/C 决定。
//    但**不同类型的默认 E/C 初值不同**（见 KIND_PROFILE），
//    因为"她答应我的事"本来就该比"今天天气不错"记牢。
// ============================================================================

import { hanLen } from "./text.mjs";

/** 六种记忆类型（顺序固定，面板按这个顺序显示） */
export const MEM_TYPE = Object.freeze({
  FACT: "fact",         // 事实：客观信息（"她住在上海"、"群号是 123"）
  EVENT: "event",       // 事件：发生过的具体事（"昨晚聊到三点"）
  PREFER: "prefer",     // 偏好：喜欢/讨厌什么（"他爱吃辣"）
  PROMISE: "promise",   // 承诺：答应过的事（"我明天提醒你"）
  RELATION: "relation", // 关系：和谁什么关系（"小满把我拉进群"）
  EMOTION: "emotion",   // 情绪：当时的感受（"那天他很难过"）
});

export const TYPE_LABEL = Object.freeze({
  fact: "事实", event: "事件", prefer: "偏好",
  promise: "承诺", relation: "关系", emotion: "情绪",
});

export const TYPE_ORDER = ["fact", "event", "prefer", "promise", "relation", "emotion"];

/**
 * ★ 每类记忆的"出厂权重"——直接决定它多难忘。
 *
 *   E 初值（情绪残留）→ 影响 λ_D（情绪越强忘得越慢）
 *   C 初值（巩固程度）→ 影响 λ_S（巩固越深意义衰减越慢）
 *
 *   数值依据：承诺和关系是人最在意的东西，情绪次之，
 *   事件再普通不过，事实（纯信息）其实最容易忘 —— 但它是检索的主干，所以给中等。
 */
export const KIND_PROFILE = Object.freeze({
  fact:    { E: 0.12, C: 0.06 },   // 纯信息：记着有用，但没什么感情色彩
  event:   { E: 0.18, C: 0.05 },   // 发生过的事
  prefer:  { E: 0.25, C: 0.10 },   // 喜好：和"她是谁"绑得紧
  promise: { E: 0.35, C: 0.18 },   // ★ 承诺：答应过的事必须记得牢
  relation: { E: 0.30, C: 0.15 },  // ★ 关系：谁和谁什么关系，比事件重要
  emotion: { E: 0.45, C: 0.08 },   // ★ 情绪：E 最高（情绪留得最久）
});

// ---------------------------------------------------------------------------
//  规则判型
// ---------------------------------------------------------------------------

/** 承诺：答应/保证/一定/记得/会帮你/明天提醒… */
const RE_PROMISE = /(答应|保证|一定|说好了|约好|承诺|我会|我来|包在我身上|记得提醒|提醒你|明天[^，。]{0,6}(给你|帮你|叫你)|下次[^，。]{0,6}(带|给|帮))/;

/** 关系：谁把谁拉进群/谁是谁的/我们/加好友/认识… */
const RE_RELATION = /(拉进|拉了|加进|进群|退群|踢|管理员|群主|好友|对象|情侣|师父|徒弟|哥哥|姐姐|弟弟|妹妹|爸爸|妈妈|老公|老婆|前任|同桌|同学|同事|认识|介绍|关系|[我他她它你][^，。]{0,3}是[^，。]{0,3}(哥|姐|弟|妹|爸|妈|叔|姨|爷|奶|朋友|同事|同学|老师|学生|老板|员工|室友|邻居|对象|情侣|男友|女友|老婆|老公))/;

/** 偏好：喜欢/讨厌/爱/受不了/最爱/不吃/想要… */
const RE_PREFER = /(喜欢|讨厌|爱吃|爱喝|受不了|最爱|不爱|不吃|不喝|想要|想买|迷上|上瘾|习惯|偏爱|比较喜欢|最烦)/;

/** 情绪：开心/难过/委屈/生气/崩溃/心疼/感动/烦… */
const RE_EMOTION = /(开心|高兴|快乐|难过|伤心|委屈|生气|愤怒|崩溃|哭|难受|心疼|感动|失望|焦虑|烦死|郁闷|兴奋|激动|害怕|紧张|孤独|emo|破防)/;

/** 事件：时间/动作/去了/吃了/发生了/昨天/今天/上次… */
const RE_EVENT = /(昨天|今天|刚才|上次|前天|明天|下周|周末|早上|中午|晚上|凌晨|去了|吃了|喝了|看了|买了|做了|聊了|睡了|醒|发生|结果|后来|然后)/;

/**
 * 判一条记忆的类型。
 *
 * ★ 优先级很重要（按"信息量"从高到低）：
 *    承诺 > 关系 > 偏好 > 情绪 > 事件 > 事实
 *   原因：一句"我答应明天帮你带饭"既是承诺也是事件，
 *   但**承诺**才是它真正值得记住的部分 —— 承诺忘掉会伤关系，事件忘掉无所谓。
 *
 * @param {string} text
 * @param {object} [opt]
 * @param {boolean} [opt.isBot]  她自己说的（她的承诺尤其要记）
 * @returns {string} MEM_TYPE 之一
 */
export function classify(text, opt = {}) {
  const t = String(text || "");
  if (!t) return MEM_TYPE.FACT;
  const n = hanLen(t);

  // 太短的（"嗯""好的""6"）一律当事实 —— 没有分类价值
  if (n < 4) return MEM_TYPE.FACT;

  if (RE_PROMISE.test(t)) return MEM_TYPE.PROMISE;
  if (RE_RELATION.test(t)) return MEM_TYPE.RELATION;
  if (RE_PREFER.test(t)) return MEM_TYPE.PREFER;
  // 情绪：要有情绪词，且不是纯陈述（避免"我不生气"被当成情绪记忆）
  if (RE_EMOTION.test(t) && (n >= 6 || /[!！]/.test(t))) return MEM_TYPE.EMOTION;
  if (RE_EVENT.test(t)) return MEM_TYPE.EVENT;
  return MEM_TYPE.FACT;
}

/**
 * 取某类型的出厂 E/C 初值。
 * @param {string} type
 * @returns {{E:number, C:number}}
 */
export function profileOf(type) {
  return KIND_PROFILE[type] || KIND_PROFILE.fact;
}

/**
 * 按类型算"检索加权"：问什么类型的问题，就优先捞什么类型的记忆。
 *
 * ★ 只在**明确问**的时候加权，别普遍加 —— 否则等于把偏好永远顶在意识里。
 *
 * @param {string} query 当前输入
 * @returns {object} {type: weight}，没命中的类型不在表里
 */
export function queryBias(query) {
  const q = String(query || "");
  const out = {};
  // "你答应过我什么" / "说过要…" → 承诺加权
  if (/(答应|说好|承诺|保证|你[^，。]{0,8}(要|会)[^，。]{0,8}(吗|么|没)|提醒我|说过要)/.test(q)) {
    out.promise = 1.8;
  }
  // "我喜欢什么" / "我讨厌" → 偏好加权
  if (/(我[^，。]{0,4}(喜欢|讨厌|爱|烦)|我[^，。]{0,4}(爱吃|爱吃啥)|什么口味)/.test(q)) {
    out.prefer = 1.7;
  }
  // "我们是什么关系" / "你还记得我是谁" → 关系加权
  if (/(什么关系|是谁|认识多久|还记得我|我是谁|哪个群)/.test(q)) {
    out.relation = 1.7;
  }
  // "那天你开心吗" / "当时什么感觉" → 情绪加权
  if (/(什么感觉|当时|那天|开心|难过|心情)/.test(q)) {
    out.emotion = 1.6;
  }
  // "以前发生过什么" / "上次" → 事件加权
  if (/(发生过|上次|那次|之前|后来怎么样|经过)/.test(q)) {
    out.event = 1.5;
  }
  return out;
}

/**
 * 按类型分桶统计（给「识海」指令 / 面板用）。
 * @param {object[]} mems
 * @returns {object} {fact: n, event: n, ...}，顺序按 TYPE_ORDER
 */
export function countByType(mems) {
  const out = {};
  for (const t of TYPE_ORDER) out[t] = 0;
  for (const m of mems) {
    const t = m && m.mtype && TYPE_ORDER.includes(m.mtype) ? m.mtype : MEM_TYPE.FACT;
    out[t]++;
  }
  return out;
}

/** 给状态打印用的一行分布，如「事实 12 · 事件 5 · 偏好 3 …」 */
export function fmtTypeCounts(counts) {
  return TYPE_ORDER
    .map((t) => TYPE_LABEL[t] + " " + (counts[t] || 0))
    .join(" · ");
}
