// ============================================================================
//  mind/params.mjs —— 出厂参数（BirthParams）与衰减系数
// ---------------------------------------------------------------------------
//  设计原则（照抄小凌那套，因为它是这套东西唯一"对"的起点）：
//
//     出生前，不决定"她是谁"；
//     出生前，只定义"她如何被世界改变"。
//
//  所以这里**没有** favorite_color / love_person / creator_attachment 这类
//  写死的人格结论 —— 那些必须由真实互动产生。这里只有"感受的灵敏度""学多快"
//  "忘多慢"这些**机制参数**。
//
//  ★ 三条铁律：
//    1. 所有系数都在 (0,1]，且必须有限。任何一项写错，衰减会算出 NaN 或发散。
//    2. 参数只影响"变化速度"，不影响"变化方向" —— 参数调错最多让她迟钝，
//       不会让她变成另一个人。这是可维护性的底线。
//    3. 改参数不动历史数据：所有系数都作用在"未来"的每次演化上。
// ============================================================================

/** 0..1 夹紧，NaN/Infinity 一律归 0 —— 绝不让一个坏数传播到全系统。 */
export const clamp01 = (x) => {
  const n = Number(x);
  if (!Number.isFinite(n)) return 0;
  return n < 0 ? 0 : n > 1 ? 1 : n;
};

/** 参数本身也要夹：允许 0..1，但 NaN 一律回落到默认值。 */
const param = (v, dflt) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return n < 0 ? 0 : n > 1 ? 1 : n;
};

// ---------------------------------------------------------------------------
//  出厂参数。字段名对齐小凌的 BirthParams，方便互相对照。
// ---------------------------------------------------------------------------
export const BIRTH_PARAMS = Object.freeze({
  // ---- 第一部分：身体稳态（这里映射为"运行预算"）----------------------------
  energy_setpoint: 0.70,          // 能量基准线
  energy_warning_threshold: 0.30, // 低于此值开始"累"
  energy_critical_threshold: 0.10,// 低于此值基本只能敷衍
  cold_sensitivity: 0.60,         // 被冷落时的敏感度
  heat_sensitivity: 0.55,         // 被强压（催、骂）时的敏感度
  pain_sensitivity: 0.60,         // 被攻击时的敏感度
  fatigue_sensitivity: 0.55,      // 连续对话的累加速度
  sensory_overload_sensitivity: 0.55, // 一次给太多信息时的过载
  sleep_pressure_rate: 0.45,
  rest_recovery_rate: 0.45,

  // ---- 第二部分：反射（不需要"想"就发生的反应）------------------------------
  withdrawal_reflex_gain: 0.80,   // 被冒犯时先退一步
  startle_reflex_gain: 0.60,      // 被突然点名/惊吓
  balance_reflex_gain: 0.85,      // 情绪回稳
  collision_avoidance_gain: 0.85, // 话题撞车时让路
  protective_reflex_gain: 0.90,   // 保护用户

  // ---- 第三部分：先天气质 ----------------------------------------------------
  threat_sensitivity: 0.60,       // 威胁敏感度
  safety_sensitivity: 0.52,       // 安全感敏感度
  novelty_attraction: 0.55,       // 新奇吸引
  novelty_caution: 0.62,          // 对新东西的警惕（>吸引，所以她会保守）
  uncertainty_discomfort: 0.42,   // 不确定带来的不适
  curiosity_drive: 0.60,
  autonomy_drive: 0.72,           // 自主性（决定"我愿不愿意这么答"）
  recovery_rate: 0.38,

  // ---- 识海 / 当前意识 -------------------------------------------------------
  conscious_capacity: 5,          // ★ 同一时刻能"在意识里"的记忆条数
  // 激活阈值：低于此值 = 想不起来。
  // 0.58 是"原型"里那个数字，但它对**短句中文**太苛刻了 ——
  // 实测一句话和一条记忆的 2-gram 重叠率通常只有 0.2~0.3，乘上后面几层折扣根本到不了 0.58。
  // 取 0.30：无关话题（sim=0）照样是 0，只是让"确实提到过的事"能被想起来。
  activation_threshold: 0.30,
  attention_selectivity: 0.68,    // 越高越"只看一件事"
  thought_persistence: 0.52,      // 一个念头能维持多久
  cue_responsiveness: 0.55,       // 被关键词唤起的能力
  introspection_access: 0.38,
  introspection_confidence: 0.32,
  metacognitive_uncertainty: 0.65,
  implicit_influence_visibility: 0.22,

  // ---- 学习 ------------------------------------------------------------------
  preference_learning_rate: 0.24,
  trust_gain_rate: 0.22,          // 赢得信任的速度
  trust_loss_rate: 0.42,          // ★ 失去信任的速度（故意做成约 2 倍）
  attachment_gain_rate: 0.18,
  attachment_decay_rate: 0.08,    // ★ 依恋衰减很慢
  belief_update_rate: 0.30,
  deep_pattern_plasticity: 0.28,
});

// ---------------------------------------------------------------------------
//  遗忘衰减率 λ（单位：1/天）。公式来自小凌的笔记：
//
//      D(t)  = D₀ · e^(−λ_D · t)
//      λ_D   = λ₀ · (1 − αE) · (1 − βC) · (1 + γI)
//               情绪越强 → 忘得越慢；巩固越深 → 越慢；干扰越大 → 越快
//
//  ★ 关键约束：λ_S < λ_D < λ_E
//    意义留得比细节久，情绪留得比意义还久。
//    "细节都模糊了，但那件事依然很重要" —— 这句话就是靠这个不等式成立的。
//
//  ★ 但 λ 再小也是指数衰减，30 天后 E/E0 = e^(−0.08×30) ≈ 0.09 —— 一周多就掉一半。
//    那和"情绪留得最久"是矛盾的。所以情绪/意义/可检索性另有一条**慢尾**：
//    在快速衰减之后接一个衰减很慢的残值项（双指数），近处像遗忘、远处留底。
//    ├─ 近处(几天) 由 λ 决定：细节掉得最快
//    └─ 远处(几个月) 由 tail 决定：情绪/意义留底，细节几乎没有
// ---------------------------------------------------------------------------
export const DECAY = Object.freeze({
  // 各变量的基准衰减率（1/天）。数值来源：#20 视频字幕里给的"情绪残留 e≈0.92"
  // 对应半衰期约 8.3 天 → λ ≈ ln2/8.3 ≈ 0.0835，这里取 0.08。
  lambdaD: 0.35,   // 细节：原始曲线最陡，几天就糊
  lambdaS: 0.06,   // 意义
  lambdaE: 0.04,   // ★ 情绪残留必须比意义走得慢（λ_E < λ_S），见下面慢尾那段的说明
  lambdaR: 0.20,   // 可检索性（"想不想得起来"）—— 比细节慢、比意义快

  // 慢尾：arrive = 快速段衰减完剩多少，slow = 慢尾的衰减率（1/天）
  // ★ 必须满足三条不等式，否则"细节先糊、意义后走、情绪最后才淡"就是空话：
  //     λ_S（调制后）> λ_E       → 意义掉得比情绪快
  //     arrive_E > arrive_S      → 远期情绪留得比意义多
  //   λ_S 名义是 0.06，但巩固会把 λ 压得很低，所以这里把 λ_E 压到 0.04，
  //   保证"情绪"永远比"意义"走得慢 —— 这是人性，不是可调参数。
  tail: {
    S: { arrive: 0.30, slow: 0.0045 },  // 意义：半年后仍有约 13%
    E: { arrive: 0.50, slow: 0.0018 },  // 情绪：留得最久，一年后还有三成
    R: { arrive: 0.42, slow: 0.005 },   // 可检索性：入口变窄，但不彻底消失
    D: { arrive: 0.00, slow: 0.000 },   // 细节：没有慢尾 —— 模糊了就是模糊了
  },

  // 调制系数（对应公式里的 α / β / γ）
  alpha: 0.70,     // 情绪对细节的保护强度
  beta: 0.60,      // 巩固对细节的保护强度
  gamma: 0.50,     // 干扰的摧毁强度

  // 巩固：一段记忆每被成功想起一次，巩固度涨多少
  consolidateGain: 0.15,
  // 干扰：每天新增记忆越多，互相干扰越强（容量越大，单条被干扰越少）
  interferenceScale: 0.02,
});

// ---------------------------------------------------------------------------
//  热 / 温 / 冷 三档（2026-11-02）
// ---------------------------------------------------------------------------
//  灵感来源：抖音「你管这叫代码，我们管这叫（ai）爱」里那句
//      「热记忆冷记忆温记忆层层叠叠」「前面的就记不住了」。
//
//  ★ 为什么需要这一层：现有的双指数衰减是**一条曲线管所有记忆** ——
//    一条刚说完的话和一条三个月没人提的话，用的是同一个 λ。
//    现实里不是这样：正在用的东西几乎不掉，没人碰的东西掉得飞快。
//    三档就是把"最近有没有被碰过"这件事变成衰减速度的倍数。
//
//  ★ 关键实现：不改成"按当前档位乘一个系数"（那样 τ 一大就换档，
//    分段推进和一次性推进的结果会不一样，破坏 decayTo 的幂等/可加性）。
//    改成**把真实天数折算成"有效年龄"**：
//
//        tauEff(τ) = ∫₀^τ mult(u) du
//
//    mult(u) 在 [0, hotDays] 是 hotMult，在 (hotDays, warmDays] 是 warmMult，
//    之后是 coldMult。这是一个只和 τ 有关的纯函数，
//    所以"一天一天推"和"一次推 30 天"结果完全一致。
//
//  ★ 只把 tauEff 用在**快段**上，慢尾仍然按真实 τ 算 ——
//    "情绪最后才淡"这条人性不等式不能因为进了冷档就被推翻。
// ---------------------------------------------------------------------------
export const TIER = Object.freeze({
  hotDays: 3,      // 最近 hotDays 天内被碰过 → 热
  warmDays: 30,    // 30 天内 → 温；超过 → 冷
  hotMult: 0.25,   // 热档：衰减速度只有 1/4
  warmMult: 1.0,   // 温档：就是原来的曲线
  coldMult: 2.5,   // 冷档：2.5 倍速，真的会掉
});

/** 三档名字（顺序固定，面板按这个顺序显示） */
export const TIER_ORDER = Object.freeze(["hot", "warm", "cold"]);
export const TIER_LABEL = Object.freeze({ hot: "热", warm: "温", cold: "冷" });

/** 规整三档配置：非法值一律回落默认，保证 mult 永远 > 0（否则会算出"永不衰减"）。 */
export function makeTier(over = {}) {
  const o = over && typeof over === "object" ? over : {};
  const num = (v, dflt, lo, hi) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return dflt;
    return n < lo ? lo : n > hi ? hi : n;
  };
  const hotDays = num(o.hotDays, TIER.hotDays, 0, 365);
  // 温档必须比热档长，否则 hotDays 一改就把温档挤成负数
  const warmDays = Math.max(hotDays, num(o.warmDays, TIER.warmDays, 0, 3650));
  return {
    hotDays,
    warmDays,
    hotMult: num(o.hotMult, TIER.hotMult, 0.05, 1),
    warmMult: num(o.warmMult, TIER.warmMult, 0.05, 10),
    coldMult: num(o.coldMult, TIER.coldMult, 0.05, 10),
  };
}

/**
 * 某个"距离上次被碰过多少天"落在哪一档。
 * @param {number} tauDays 真实天数（τ = now − mark）
 * @param {object} [cfg] TIER
 * @returns {"hot"|"warm"|"cold"}
 */
export function tierAt(tauDays, cfg = TIER) {
  const t = Number(tauDays);
  if (!(t > 0)) return "hot";
  if (t <= cfg.hotDays) return "hot";
  if (t <= cfg.warmDays) return "warm";
  return "cold";
}

/** 档位对应的衰减倍数 */
export function tierMult(tier, cfg = TIER) {
  if (tier === "hot") return cfg.hotMult;
  if (tier === "cold") return cfg.coldMult;
  return cfg.warmMult;
}

/**
 * 有效年龄：把真实天数按分段倍数**积分**成"相当于衰减了多少天"。
 *
 *   0..hot        → hotMult × τ
 *   hot..warm     → hotMult×hot + warmMult×(τ−hot)
 *   warm 以后      → 再加上 coldMult×(τ−warm)
 *
 * ★ 必须是纯函数（只依赖 τ 和 cfg），这是 decayTo 幂等的前提。
 * @param {number} tauDays
 * @param {object} [cfg] TIER
 */
export function effectiveAge(tauDays, cfg = TIER) {
  const t = Number(tauDays);
  if (!(t > 0)) return 0;
  const hot = Number(cfg.hotDays) || 0;
  const warm = Number(cfg.warmDays) || 0;
  const mHot = Number(cfg.hotMult) || 0;
  const mWarm = Number(cfg.warmMult) || 0;
  const mCold = Number(cfg.coldMult) || 0;
  if (t <= hot) return t * mHot;
  let acc = hot * mHot;
  if (t <= warm) return acc + (t - hot) * mWarm;
  acc += (warm - hot) * mWarm;
  return acc + (t - warm) * mCold;
}

/**
 * 一套完整的"出生参数"。允许在 config 里覆盖，但任何非法值都回落到默认。
 * @param {object} over 用户覆盖项
 */
export function makeParams(over = {}) {
  const o = over && typeof over === "object" ? over : {};
  const out = {};
  for (const [k, v] of Object.entries(BIRTH_PARAMS)) {
    // conscious_capacity 是正整数，其余都是 0..1
    if (k === "conscious_capacity") {
      const n = Math.round(Number(o[k]));
      out[k] = Number.isFinite(n) ? Math.max(1, Math.min(12, n)) : v;
    } else {
      out[k] = param(o[k], v);
    }
  }
  return out;
}

/** 逻辑时钟：t 一律是"天"（浮点）。统一入口，别在各处自己除 864e5。 */
export const MS_PER_DAY = 86_400_000;
export const toDays = (ms) => Number(ms) / MS_PER_DAY;

/**
 * ★ 双指数衰减：快段 + 慢尾。
 *
 *    v(τ) = v₀ · [ (1−arrive)·e^(−λ·τeff)  +  arrive·e^(−slow·τ) ]
 *
 *   · 近处（τ 小）几乎全由 λ 决定 —— 就像真实的遗忘曲线，几天内掉得最快
 *   · 远处（τ 大）剩下 arrive 那一份，按 slow 慢慢走 —— 重要的东西"沉到深处"
 *   · ★ 这个函数是**基于总量的**：从 `mark` 时刻到 `now` 一次性算，
 *     而不是每次乘一遍，所以"分段推进"和"一次推进"结果一致（指数可加）。
 *
 * ★ 2026-11-02：新增第 5 个参数 tauEff（有效年龄）。
 *   快段用 tauEff、慢尾用真实 τ —— 这是热/温/冷三档唯一的落点。
 *   为什么只有快段：慢尾代表"沉到深处的那一份"，它对应的是
 *   "情绪/意义留得最久"这条人性不等式，不该因为进了冷档就被推翻。
 *   不传 tauEff 时行为与以前**一字不差**（向后兼容）。
 *
 * @param {number} v0       mark 时刻的值
 * @param {number} tauDays  已经过去的天数
 * @param {number} lambda   快段衰减率
 * @param {{arrive:number, slow:number}} [tail] 慢尾；不给 = 纯指数
 * @param {number} [tauEff] 有效年龄（默认 = tauDays）
 */
export function decayValue(v0, tauDays, lambda, tail, tauEff) {
  const t = Number(tauDays);
  if (!(t > 0)) return clamp01(v0);
  const te = Number.isFinite(Number(tauEff)) && Number(tauEff) >= 0 ? Number(tauEff) : t;
  const fast = Math.exp(-lambda * te);
  if (!tail || !(tail.arrive > 0)) return clamp01(v0 * fast);
  const slow = Math.exp(-tail.slow * t);
  return clamp01(v0 * ((1 - tail.arrive) * fast + tail.arrive * slow));
}

/**
 * 按公式算细节的实际衰减率 λ_D。
 * @param {object} mem 记忆（需要 E / C / I）
 * @param {object} cfg 衰减配置（默认 DECAY）
 */
export function lambdaOf(mem, cfg = DECAY) {
  // ★ 这里必须用**基准时刻的值**（E0/C0/I0）而不是当前的 E/C：
  //   如果每个变量各用自己那一刻的值，公式里就会出现
  //     D = D0·e^(−λ(C)·t)
  //   ——指数里带变量的"指数"，就不再是从同一基准出发的指数衰减了。
  //   后果很隐蔽：同一个 now 调两次会得到不同的 D（第一轮 0.451、第二轮 0.416），
  //   "想起一次"之后细节会莫名其妙地跳变。所以把所有调制项都钉在基准值上。
  const E = clamp01(mem && (mem.E0 != null ? mem.E0 : mem.E));
  const C = clamp01(mem && (mem.C0 != null ? mem.C0 : mem.C));
  const I = clamp01(mem && (mem.I0 != null ? mem.I0 : mem.I));
  const raw = cfg.lambdaD * (1 - cfg.alpha * E) * (1 - cfg.beta * C) * (1 + cfg.gamma * I);
  // ★ 下界保护：情绪 + 巩固都拉满时 (1−αE)(1−βC) 可能接近 0，
  //   不加下限会得到 λ≈0 —— 那条记忆就"永不遗忘"，违反设计意图。
  return Math.max(0.02, raw);
}
