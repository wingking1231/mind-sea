// ============================================================================
//  mind/memory.mjs —— 识海：一条记忆的六个变量、怎么衰减、怎么被想起来
// ---------------------------------------------------------------------------
//  取自小凌 #20 的手写笔记（原文照抄）：
//
//      M = { S, D, R, E, C, I }
//      S 意义强度 significance      D 细节完整度 detail integrity
//      R 可检索性 retrieval         E 情绪残留 emotional residue
//      C 巩固程度 consolidation     I 干扰程度 interference
//
//      D(t) = D₀ · e^(−λ_D t)，  λ_D = λ₀(1−αE)(1−βC)(1+γI)
//      S(t) = S₀ · e^(−λ_S t)，  λ_S < λ_D
//      E(t) = E₀ · e^(−λ_E t)
//
//  这三个式子合起来做的事情就是一句话：
//      **细节先糊，意义后走，情绪最后才淡。**
//
//  ★ 这套东西的全部价值在"检索不是查表，是激活"：
//     一条记忆能不能被想起来，取决于它此刻的 激活度 =
//         语义相关度 × R(可检索性) × S(还重要吗) × 情绪加成
//     低于 activation_threshold 就是想不起来 —— 她会真的"想不起来"，
//     而不是把陈芝麻烂谷子全塞进上下文。
// ============================================================================

import { clamp01, lambdaOf, decayValue, DECAY, toDays, MS_PER_DAY,
  TIER, TIER_ORDER, TIER_LABEL, makeTier, tierAt, tierMult, effectiveAge } from "./params.mjs";
import { tokenize, overlap } from "./text.mjs";
import { MEM_TYPE, classify, profileOf } from "./kind.mjs";

export { TIER, TIER_ORDER, TIER_LABEL, makeTier, tierAt, tierMult, effectiveAge };

export const MEM_KIND = Object.freeze({
  USER: "user",     // 用户说的
  BOT: "bot",       // 她自己说的（注意：自己的话也是记忆）
  SYS: "sys",       // 系统/事实
});

/**
 * 造一条初始记忆。
 *
 * @param {object} o
 * @param {string} o.text      原文（会截断，别放整篇）
 * @param {string} o.speaker   谁说的（uid 或名字）
 * @param {string} [o.kind]    user / bot / sys
 * @param {number} [o.S]       意义强度（调用方可以按规则初判，默认按长度/是否提问给个弱初值）
 * @param {number} [o.E]       情绪残留
 * @param {number} [o.C]       巩固
 * @param {number} [o.I]       干扰
 * @param {number} [o.ts]      发生时间（毫秒）
 * @param {object} [o.meta]    任意附加信息（场景/天气/话题…）
 */
export function makeMemory(o) {
  const text = String(o.text || "").slice(0, 300);
  const ts = Number(o.ts) || Date.now();
  const kind = o.kind || MEM_KIND.USER;
  // ★ 2026-10-31：先判语义类型（六分类），再按类型取 E/C 出厂初值。
  //   调用方显式给了 E/C 就用给的（旧代码兼容），没给才用类型档案。
  const mtype = o.mtype || classify(text, { isBot: kind === MEM_KIND.BOT });
  const prof = profileOf(mtype);
  // 弱初值：只是"新东西大概值多少"，后面全靠互动推动。
  // 不敢在这里凭内容打高分 —— 那等于写死人格。
  const baseS = 0.20 + Math.min(0.15, text.length / 2000);
  const baseE = o.E == null ? prof.E : o.E;
  const baseC = o.C == null ? prof.C : o.C;
  return {
    id: o.id || newId("MEM"),
    kind,
    // ★ 语义类型：fact / event / prefer / promise / relation / emotion
    //   只做标签与检索加权，不参与衰减公式（衰减仍由 E/C 驱动）。
    mtype,
    speaker: String(o.speaker || ""),
    text,
    ts,
    // 出生（createdAt）和"上次衰减算到哪（t）"分开存，方便补算离线时间
    createdAt: ts,
    // mark = 上次重设基准的时刻（天）；markMs = 同一时刻的整数毫秒（算时间差用）
    mark: toDays(ts),
    markMs: Math.round(ts),
    t: toDays(ts),
    S: clamp01(o.S == null ? baseS : o.S),
    D: clamp01(o.D == null ? 1 : o.D),
    R: clamp01(o.R == null ? 1 : o.R),
    E: clamp01(baseE),
    C: clamp01(baseC),
    I: clamp01(o.I == null ? 0 : o.I),
    // ★ 基准值：衰减永远从这组值出发算，而不是在上一轮结果上再乘
    S0: clamp01(o.S == null ? baseS : o.S),
    D0: clamp01(o.D == null ? 1 : o.D),
    R0: clamp01(o.R == null ? 1 : o.R),
    E0: clamp01(baseE),
    hits: 0,                 // 被想起过几次
    lastHit: 0,
    meta: o.meta && typeof o.meta === "object" ? o.meta : {},
  };
}

let _seq = 0;
export function newId(prefix = "ID") {
  _seq = (_seq + 1) % 1e6;
  return prefix + "_" + Date.now().toString(36) + "_" + _seq.toString(36);
}

/**
 * ★ 把一条记忆推进到 now 时刻（原地改，返回推进了多少天）。
 *
 * 幂等：同一条记忆用同一个 now 反复调，结果不变（因为推进后 t 就停在 now）。
 * 所以"回复前补算一次"、"定时任务补算一次"可以同时存在，不会重复衰减。
 *
 * ★ 关键实现细节：所有量都从 **mark 时刻的基准值（v0）** 出发、按 (now − mark)
 *   一次性算出来，而不是"在上一轮结果上再乘一遍"。
 *   原因：
 *     1. 分段推进与一次推进会得到不同结果（每一步都乘一次尾项会把慢尾也乘掉）
 *     2. 想起一次（recall）会把 v0 抬高，之后从新基准继续算，语义更清楚
 *   所以每条记忆都带着一组 v0（S0/D0/R0/E0）和 mark（= 上次重设基准的时刻）。
 *
 * @param {object} m
 * @param {number} nowMs
 * @param {object} [cfg] DECAY
 * @returns {number} 推进了多少天（0 = 时间没动）
 */
export function decayTo(m, nowMs, cfg = DECAY, tierCfg = TIER) {
  const now = toDays(nowMs);
  const mark = Number(m.mark != null ? m.mark : (m.t || 0));
  if (!(now > mark)) return 0;            // ★ 时间没往前走就一点都别动（幂等）
  // ★ 2026-11-01：被"固定"的记忆免疫时间衰减。
  //   语义（对齐抖音那条 SYNAPSE 视频）：钉住 = 不随时间变淡，**但检索仍按相关度** ——
  //   它不会因为被钉住就强行挤进意识，只是"一直都在，随时查得到"。
  //   ⚠ 只跳过**时间**这一项，不跳过 recall()：想起一次照样涨 C/R（用进废退仍成立）。
  if (m.meta && m.meta.pinned) {
    m.t = now;
    return 0;
  }
  // ★ tau 必须用**两个毫秒时间相减**再转天，绝对不能拿"天"浮点数相减：
  //   mark 大约 2×10⁴（天），同时它又是 ms/86400000 算出来的，
  //   用 `now天 − mark天` 会丢掉最后几位有效数字 —— 表现为"同一个时刻调两次，
  //   D 从 0.5318094642 变成 0.5318094623"（差在第 9 位）。
  //   单元测试用 === 比较就会随机挂，实际运行里则是"想起一次细节会莫名跳一点"。
  //   存一个 markMs（整数毫秒）专门用来算时间差，彻底避开这个问题。
  const markMs = Number.isFinite(m.markMs)
    ? m.markMs
    : Math.round(mark * MS_PER_DAY);
  const tau = (Number(nowMs) - markMs) / MS_PER_DAY;
  // 旧的/手工造的数据可能没有 v0 字段：用当前值兜底，保证不会算出 NaN
  const D0 = Number.isFinite(m.D0) ? m.D0 : m.D;
  const S0 = Number.isFinite(m.S0) ? m.S0 : m.S;
  const E0 = Number.isFinite(m.E0) ? m.E0 : m.E;
  const R0 = Number.isFinite(m.R0) ? m.R0 : m.R;
  const ld = lambdaOf(m, cfg);
  // ★ 2026-11-02：热/温/冷三档 → 有效年龄。
  //   只喂给快段，慢尾仍用真实 tau（见 decayValue 的说明）。
  const tauEff = effectiveAge(tau, tierCfg);
  m.D = decayValue(D0, tau, ld, cfg.tail && cfg.tail.D, tauEff);
  // 意义：巩固越深，衰减越慢（用 C 压低 λ）
  m.S = decayValue(S0, tau, cfg.lambdaS * (1 - 0.8 * clamp01(m.C)), cfg.tail && cfg.tail.S, tauEff);
  m.E = decayValue(E0, tau, cfg.lambdaE, cfg.tail && cfg.tail.E, tauEff);
  m.R = decayValue(R0, tau, cfg.lambdaR, cfg.tail && cfg.tail.R, tauEff);
  m.t = now;
  return tau;
}

/**
 * 重设基准：把当前值记成新的 v0，并把 mark 推到 now。
 * ★ 只在"世界变了"的时候调（想起一次、被改写、导入），不要每轮都调 ——
 *   每轮都重设等于取消衰减（因为 tau 永远是 0）。
 */
export function remark(m, nowMs = Date.now()) {
  m.S0 = clamp01(m.S); m.D0 = clamp01(m.D); m.E0 = clamp01(m.E); m.R0 = clamp01(m.R);
  m.markMs = Math.round(Number(nowMs));
  m.mark = m.markMs / MS_PER_DAY;
  m.t = m.mark;
  return m;
}

/**
 * 想起一次：巩固度上涨、可检索性回升、干扰被压制。
 * ★ 这是唯一会把"要忘掉的东西"拉回来的入口 —— 所以她想起越多，
 *   那段记忆就越牢，这是"用进废退"。
 */
export function recall(m, gain = DECAY.consolidateGain, nowMs = Date.now()) {
  m.C = clamp01(m.C + gain);
  m.R = clamp01(Math.max(m.R, 0.35) + 0.10);
  m.hits = (Number(m.hits) || 0) + 1;
  m.lastHit = nowMs;
  return remark(m, nowMs);      // 想到过 → 从"现在这个更牢的状态"重新开始衰减
}

/**
 * 计算一条记忆此刻的"激活度"（能不能被想起来）。
 *
 * 不只看相似度 —— 相似度只是入口。真正决定能不能想起来的是：
 *   · 可检索性 R（最近有没有想起来过）
 *   · 意义 S（还重不重要）
 *   · 情绪 E（越是心动/受伤的事越容易突然冒出来）
 *
 * @param {object} m     已经 decayTo 到当下
 * @param {string[]} qTokens 当前输入的词元
 * @param {object} p     BirthParams
 * @param {number} [sig] 当前这次提问本身的"重要性"（0..1，默认按"被直接问"取 0.6）
 */
export function activation(m, qTokens, p, sig = 0.6) {
  const sim = overlap(qTokens, tokenize(m.text));
  // ★★ 没有语义交集 = 根本勾不出来，直接 0。
  //   之前这里留了一条"情绪牵引"的后门（E×S×cue），想法是"突然难过却想不起为什么"，
  //   但实测它造成的后果是：180 天后问"周末看车那事定了吗"，
  //   她居然同时蹦出"下周要去深圳出差"和"今天好热" —— 全是噪音。
  //   真正的"情绪飘上来"应该由**心光**在"向内回想"时处理（见 xinguang.mjs），
  //   不该混进关键词检索里。检索只认线索，不认情绪。
  if (sim <= 0) return 0;
  // ★ 相似度 0.03 和 0.25 之间必须能区分开。
  //   这里用**幂次**而不是线性：sim 0.03 → 0.11，sim 0.25 → 0.63，差 6 倍。
  //   （之前试过 0.55 + sim×3.0，结果是"下周去深圳出差"因为一个"周"字拿到 0.65 的
  //     sem，和"周末看车"的 1.0 只差一档 —— 噪音照样能挤进意识。
  //    幂次天然把"只沾一个字"压到很低，而"说同一件事"拉到很高。）
  const sem = Math.pow(sim, 0.8) * 2.2;
  const semC = Math.min(1, sem);
  const emo = clamp01(m.E) * p.cue_responsiveness;           // 有交集时，情绪只做放大
  const importance = clamp01(m.S) * (0.55 + 0.45 * clamp01(m.C));
  // ★ 注意 importance 用的是**这段记忆自己**的 S；而公式里还有一个 sig ——
  //   "这次问的事有多重要"。现实里能不能想起来，一半取决于问题本身的分量：
  //   随口一句"嗯"勾不出往事，但"周末看车那事定了吗"一定能。
  //   这里保留记忆自己的 importance 作为第二重权重（它越重要越容易被勾出来）。
  const weight = 0.55 * clamp01(sig) + 0.45 * (0.45 + 0.55 * importance);
  // ★ 乘法：任何一项为 0 就压到 0。想不起来就是想不起来，不做加权平均的慈悲。
  const a = semC * (0.35 + 0.65 * clamp01(m.R)) * weight;
  return clamp01(a + emo * a * 0.8);                          // 情绪只放大已有的激活，不能凭空造
}

/**
 * 识海检索：从一群人里挑出此刻"在意识里"的那几条。
 *
 * ★ 除了"激活度够不够阈值"，还加了一道**相对门槛**：
 *   只有激活度达到"最强那条"的 45% 以上才算想起来。
 *   理由：绝对阈值挡不住"沾一个字的边"的噪音（一句"下周去深圳出差"
 *   因为一个"周"字能拿到 0.34 的激活度），而相对门槛天然把
 *   "最相关的那条"和"只是沾边"分开 —— 意识本来就有焦点。
 *
 * @param {object[]} pool   候选（会被原地 decayTo）
 * @param {string} query    当前输入
 * @param {number} nowMs
 * @param {object} p        BirthParams
 * @param {object} [opt]
 * @param {number} [opt.capacity] 覆盖 conscious_capacity
 * @param {number} [opt.sig]      本次提问的分量（0..1），默认 0.6
 * @param {number} [opt.relFloor] 相对门槛（默认 0.45）
 * @param {number} [opt.minAbs]   绝对底线（默认取 activation_threshold 的 0.6 倍）
 * @param {object} [opt.tierCfg]  热/温/冷三档配置（默认 TIER）
 */
export function retrieve(pool, query, nowMs, p, opt = {}) {
  const cap = Math.max(1, Math.min(12, Number(opt.capacity) || p.conscious_capacity || 5));
  const sig = opt.sig == null ? 0.6 : clamp01(opt.sig);
  const relFloor = opt.relFloor == null ? 0.45 : clamp01(opt.relFloor);
  // ★ 绝对底线跟着"最好的那条"走：如果连最相关的一条都只有 0.1 的激活度，
  //   那说明"根本没想起来"，不该硬凑一条进上下文。
  const absFloor = Math.max(Number(opt.minAbs) || 0, (p.activation_threshold || 0) * 0.5);
  // ★ 2026-10-31：按问题类型加权。问"你答应过我什么"就优先捞承诺，
  //   问"我喜欢啥"就优先捞偏好。只在明确问的时候加权（见 queryBias）。
  const bias = opt.typeBias || {};
  const tierCfg = opt.tierCfg || TIER;
  const q = tokenize(query);
  const scored = [];
  for (const m of pool) {
    decayTo(m, nowMs, DECAY, tierCfg);
    const a = activation(m, q, p, sig);
    if (a > 0) {
      const w = bias[m.mtype] || 1;
      scored.push({ m, a: clamp01(a * w) });
    }
  }
  if (!scored.length) return [];
  scored.sort((x, y) => y.a - x.a);
  const best = scored[0].a;
  const floor = best * relFloor;
  const keep = scored.filter((s) => s.a >= Math.max(absFloor, floor));
  // 注意力选择性：越高越倾向于只拿最靠前的那条，而不是全都塞进去
  const sel = clamp01(p.attention_selectivity);
  const take = Math.max(1, Math.min(cap, Math.round(cap * (1 - sel * 0.5))));
  const picked = keep.slice(0, take).map((s) => s.m);
  for (const m of picked) recall(m, undefined, nowMs);
  return picked;
}

/**
 * 识海检索的**解释版**：跑同一套公式，但**不 recall、不写回**，只把过程吐出来。
 *
 * ★ 2026-11-01：给面板的「激活轨迹」用（对齐抖音 SYNAPSE 那个界面）。
 *   视频里检索框下面那行「唤起 5 条 · 关联 1 条 · 读取 8/56 条正文」，
 *   右侧再按「直接匹配」逐条列出 —— 这就是把 retrieve() 的中间态暴露出来。
 *
 * ⚠ 和 retrieve() 的分工必须清楚：
 *   · retrieve() 是**真检索**，会 recall（涨 C/R、hits+1）
 *   · explainRetrieve() 是**看检索**，绝对只读 —— 面板点一下不能把她记忆的巩固度刷高
 *   两者的打分公式一字不差（同一个 activation / 同一个相对门槛），
 *   所以"面板里看到会想起哪些"和"她真的想起哪些"不会对不上。
 *
 * @param {object[]} pool   候选（**不会**被 decayTo，也不会被 recall）
 * @param {string} query
 * @param {number} nowMs
 * @param {object} p
 * @param {object} [opt] 同 retrieve，另有：
 * @param {number} [opt.days] 额外推演几天（时间滑块联动）
 * @param {number} [opt.scan] 只扫描前 N 条（默认全扫）
 * @returns {{hits:object[], stats:object}}
 */
export function explainRetrieve(pool, query, nowMs, p, opt = {}) {
  const cap = Math.max(1, Math.min(12, Number(opt.capacity) || p.conscious_capacity || 5));
  const sig = opt.sig == null ? 0.6 : clamp01(opt.sig);
  const relFloor = opt.relFloor == null ? 0.45 : clamp01(opt.relFloor);
  const absFloor = Math.max(Number(opt.minAbs) || 0, (p.activation_threshold || 0) * 0.5);
  const bias = opt.typeBias || {};
  const days = Math.max(0, Number(opt.days) || 0);
  const tierCfg = opt.tierCfg || TIER;
  const q = tokenize(query);
  const scanned = [];
  const total = pool.length;
  const list = opt.scan ? pool.slice(0, Math.max(1, Number(opt.scan))) : pool;

  for (const m of list) {
    // ★ 只读投影：钉住的记忆原样参与打分（它没变淡，所以更容易被勾出来）
    const proj = projectAt(m, nowMs, days, DECAY, tierCfg);
    // 用投影出来的值临时造一个"虚拟记忆"喂给 activation —— 不改原对象一个字段
    const ghost = {
      text: m.text, mtype: m.mtype, meta: m.meta,
      D: proj.D, S: proj.S, E: proj.E, R: proj.R, C: proj.C,
    };
    const a = activation(ghost, q, p, sig);
    const w = bias[m.mtype] || 1;
    const score = clamp01(a * w);
    if (score > 0) {
      // 语义相似度单独再算一次，好让面板能显示"为什么是它"
      const sim = overlap(q, tokenize(m.text));
      scanned.push({
        m, score,
        sim: +sim.toFixed(3),
        typeWeight: w,
        proj,
      });
    }
  }
  if (!scanned.length) {
    return {
      hits: [],
      stats: {
        total, scanned: list.length, matched: 0, kept: 0, dropped: 0,
        best: 0, floor: 0, absFloor: +absFloor.toFixed(3), relFloor,
        days, query: String(query || ""),
      },
    };
  }
  scanned.sort((x, y) => y.score - x.score);
  const best = scanned[0].score;
  const floor = best * relFloor;
  const keep = scanned.filter((s) => s.score >= Math.max(absFloor, floor));
  const sel = clamp01(p.attention_selectivity);
  const take = Math.max(1, Math.min(cap, Math.round(cap * (1 - sel * 0.5))));
  const hits = keep.slice(0, take).map((s, i) => ({
    id: s.m.id,
    text: String(s.m.text || ""),
    speaker: String(s.m.speaker || ""),
    kind: String(s.m.kind || "user"),
    mtype: String(s.m.mtype || "fact"),
    ts: Number(s.m.ts) || 0,
    hits: Number(s.m.hits) || 0,
    score: +s.score.toFixed(4),
    sim: s.sim,
    typeWeight: s.typeWeight,
    rank: i + 1,
    pinned: !!s.proj.pinned,
    // ★ 2026-11-02：档位也吐出来 —— 面板要显示"这条是热的还是冷的"
    tier: s.proj.tier,
    tierMult: s.proj.tierMult,
    // 投影后的六变量：面板可以直接画"30 天后它还剩多少"
    D: +s.proj.D.toFixed(4), S: +s.proj.S.toFixed(4),
    E: +s.proj.E.toFixed(4), R: +s.proj.R.toFixed(4), C: +s.proj.C.toFixed(4),
    retention: +retention({ D: s.proj.D, S: s.proj.S, E: s.proj.E, C: s.proj.C }).toFixed(4),
    // ★ 视频里"直接匹配"那个标签：语义相似度 ≥0.5 算直接命中，否则是沾边
    direct: s.sim >= 0.5,
  }));
  return {
    hits,
    stats: {
      total,
      scanned: list.length,
      matched: scanned.length,          // 有语义交集、能进入打分的
      kept: hits.length,                // 最终进入意识的
      dropped: scanned.length - hits.length,
      best: +best.toFixed(4),
      floor: +Math.max(absFloor, floor).toFixed(4),
      absFloor: +absFloor.toFixed(3),
      relFloor,
      days,
      query: String(query || ""),
    },
  };
}

/**
 * 新记忆入库时要算的干扰度：当天记忆越多，彼此干扰越大。
 * ★ 不设上限的后果是"什么都很清晰"，那就变成录音机了。
 */
export function interferenceFor(dayCount, p) {
  const cap = 40 + Math.round(60 * (1 - clamp01(p.sensory_overload_sensitivity)));
  return clamp01((dayCount * DECAY.interferenceScale) / Math.max(1, cap / 10));
}

/** 一条记忆还剩多少（给人看的"遗忘进度"），0 = 忘干净了 */
export function retention(m) {
  // ★ 2026-11-01：钉住的记忆不随时间变淡 —— 但"还剩多少"仍按它当前的实际值算，
  //   不伪装成 100%。它的 D/S/E 因为 decayTo 跳过了，会停在钉住那一刻的水平。
  return clamp01(0.45 * m.D + 0.30 * m.S + 0.15 * m.E + 0.10 * m.C);
}

/**
 * 纯函数版衰减：**不改 m，只返回一个"假如到了 nowMs 会变成什么样"的副本**。
 *
 * ★ 2026-11-01：给面板的时间滑块用。视频里那条「模拟时间 +0 天 / 30 / 180 / 365 天」
 *   本质就是"把整个识海推到未来某一刻，看还剩什么"。它必须**只读** ——
 *   拖动滑块不能真的把她的记忆推老，否则一次预览就把人看废了。
 *
 * 和 decayTo 的差别只有两点：不写回 m、不碰 m.t。
 * 公式一字不差地复用（同一个 lambdaOf / decayValue），所以预览和真实结果不会漂。
 *
 * @param {object} m
 * @param {number} nowMs   目标时刻
 * @param {number} [days]  相对"现在"额外推几天（0 = 就按现在算）
 * @param {object} [cfg]   DECAY
 * @returns {{D:number,S:number,E:number,R:number,C:number,tauDays:number,pinned:boolean}}
 */
export function projectAt(m, nowMs, days = 0, cfg = DECAY, tierCfg = TIER) {
  const pinned = isPinned(m);
  // 钉住的：原样返回（它不随时间变淡）
  if (pinned) {
    return {
      D: clamp01(m.D), S: clamp01(m.S), E: clamp01(m.E), R: clamp01(m.R),
      C: clamp01(m.C), tauDays: 0, pinned: true,
      tier: "hot", tierMult: 1, tauEff: 0,
    };
  }
  const markMs = Number.isFinite(m.markMs)
    ? m.markMs
    : Math.round(Number(m.mark != null ? m.mark : (m.t || 0)) * MS_PER_DAY);
  // 额外推 days 天：滑块拖到 30 就是"从 mark 到现在 + 30 天"
  const tau = (Number(nowMs) - markMs) / MS_PER_DAY + Math.max(0, Number(days) || 0);
  if (!(tau > 0)) {
    return {
      D: clamp01(m.D), S: clamp01(m.S), E: clamp01(m.E), R: clamp01(m.R),
      C: clamp01(m.C), tauDays: 0, pinned: false,
      tier: "hot", tierMult: 1, tauEff: 0,
    };
  }
  const D0 = Number.isFinite(m.D0) ? m.D0 : m.D;
  const S0 = Number.isFinite(m.S0) ? m.S0 : m.S;
  const E0 = Number.isFinite(m.E0) ? m.E0 : m.E;
  const R0 = Number.isFinite(m.R0) ? m.R0 : m.R;
  const ld = lambdaOf(m, cfg);
  // ★ 2026-11-02：和 decayTo 走**同一套**档位折算，所以面板预览不会和真实衰减漂。
  const tier = tierAt(tau, tierCfg);
  const tauEff = effectiveAge(tau, tierCfg);
  return {
    D: decayValue(D0, tau, ld, cfg.tail && cfg.tail.D, tauEff),
    S: decayValue(S0, tau, cfg.lambdaS * (1 - 0.8 * clamp01(m.C)), cfg.tail && cfg.tail.S, tauEff),
    E: decayValue(E0, tau, cfg.lambdaE, cfg.tail && cfg.tail.E, tauEff),
    R: decayValue(R0, tau, cfg.lambdaR, cfg.tail && cfg.tail.R, tauEff),
    C: clamp01(m.C),
    tauDays: tau,
    pinned: false,
    tier,
    tierMult: tierMult(tier, tierCfg),
    tauEff,
  };
}

/**
 * 这条记忆现在在哪一档（热 / 温 / 冷）。**只读**，不衰减、不写盘。
 *
 * 判定依据是「距离上次被想起（mark）过去了多久」——
 * 不是「创建了多久」。这正是三档和"年龄"的根本区别：
 * 一条三年前的事只要昨天被提起过，它就是热的。
 *
 * @param {object} m
 * @param {number} [nowMs]
 * @param {object} [cfg] TIER
 * @returns {"hot"|"warm"|"cold"}
 */
export function tierOf(m, nowMs = Date.now(), cfg = TIER) {
  if (!m) return "cold";
  if (isPinned(m)) return "hot";          // 钉住 = 一直都在，按最热算
  const markMs = Number.isFinite(m.markMs)
    ? m.markMs
    : Math.round(Number(m.mark != null ? m.mark : (m.t || 0)) * MS_PER_DAY);
  const tau = (Number(nowMs) - markMs) / MS_PER_DAY;
  return tierAt(tau, cfg);
}

/** 三档各自的条数（给 status / 面板用） */
export function countByTier(pool, nowMs = Date.now(), cfg = TIER) {
  const out = { hot: 0, warm: 0, cold: 0 };
  for (const m of pool || []) out[tierOf(m, nowMs, cfg)]++;
  return out;
}

/** 一行「热 12 · 温 30 · 冷 8」 */
export function fmtTierCounts(counts) {
  const c = counts || {};
  return TIER_ORDER.map((t) => TIER_LABEL[t] + " " + String(Number(c[t]) || 0)).join(" · ");
}

/**
 * 这条记忆是不是被钉住了（固定记忆，免疫时间衰减）。 */
export function isPinned(m) {
  return !!(m && m.meta && m.meta.pinned);
}

/**
 * 钉住 / 取消钉住一条记忆。
 *
 * ★ 为什么"钉住"要顺手 remark：钉住的那一刻，把当前值记成新基准，
 *   否则它虽然不再 decayTo，mark 还停在很久以前 —— 一旦取消钉住，
 *   下一次 decayTo 会一次性把中间那段全补算进去，看起来像"突然暴跌"。
 *   remark 之后，取消钉住就是从"现在的状态"重新开始慢慢变淡，符合直觉。
 *
 * @param {object} m
 * @param {boolean} on  true = 钉住，false = 取消
 * @param {number} [nowMs]
 * @returns {object} 同一条（原地改）
 */
export function setPinned(m, on, nowMs = Date.now()) {
  if (!m) return m;
  m.meta = m.meta && typeof m.meta === "object" ? m.meta : {};
  if (on) {
    m.meta.pinned = true;
    m.meta.pinnedAt = Number(nowMs);
    remark(m, nowMs);
  } else {
    delete m.meta.pinned;
    delete m.meta.pinnedAt;
    remark(m, nowMs);
  }
  return m;
}

/** 当前激活度（用记忆自身的 S 算 significance 因子），给 status/面板排序用 */
export function salience(m, p) {
  const importance = clamp01(m.S) * (0.55 + 0.45 * clamp01(m.C));
  return clamp01(clamp01(m.R) * (0.45 + 0.55 * importance) + clamp01(m.E) * 0.2);
}

/** 它是不是已经"想不起来了"（不只是细节模糊，而是连入口都没了） */
export function forgotten(m) {
  return m.R < 0.05 && m.S < 0.10;
}

/** 给控制台/面板用的一行 */
export function fmtMemory(m) {
  return [
    m.id,
    "[" + (m.mtype || "fact") + "]",
    m.kind === MEM_KIND.BOT ? "她" : m.speaker || "?",
    "S" + m.S.toFixed(2), "D" + m.D.toFixed(2), "R" + m.R.toFixed(2),
    "E" + m.E.toFixed(2), "C" + m.C.toFixed(2), "I" + m.I.toFixed(2),
    "×" + (m.hits || 0),
    JSON.stringify(String(m.text).slice(0, 24)),
  ].join(" ");
}
