// ============================================================================
//  mind/index.mjs —— 门面：bot.mjs 只 import 这一个
// ---------------------------------------------------------------------------
//  对外动作和 soul/engine.mjs 保持一致，方便两边同时存在于 bot.mjs：
//
//    observe(gid, msg)   收到一条消息 → 记进识海（不调模型、不花钱）
//    decide(gid, batch)  要回复了   → 算心光/心流 + 一段上下文
//    tick(gid) / tickAll()  让时间流过（衰减 / 归档）
//    status(gid)         「识海」指令 → 人话打印她现在记得什么
//
//  ★★ 降级契约（和灵魂引擎完全一样，这条比功能重要）：
//    enabled=false、或任何一步抛错 → 一律返回 null。
//    调用方拿到 null 就走原来的老逻辑，行为与没有识海时**完全一致**。
//    任何情况下都不许把机器人搞坏。
//
//  ★ 与 soul/ 的关系：
//    soul/ 管"她此刻是什么心情"（情绪、需求、愿不愿意答）
//    mind/ 管"她记得什么、相信什么"（记忆、证据、关系判断）
//    两边各注入一段文字，互不依赖；任一边挂了另一边照常工作。
// ============================================================================

import path from "node:path";
import { makeParams, clamp01, makeTier, TIER, TIER_ORDER, TIER_LABEL } from "./params.mjs";
import { createStore, safeId } from "./store.mjs";
import { makeMemory, retrieve, decayTo, interferenceFor, fmtMemory, retention, MEM_KIND,
  projectAt, explainRetrieve, isPinned, setPinned,
  tierOf, countByTier, fmtTierCounts } from "./memory.mjs";
import { MEM_TYPE, TYPE_LABEL, TYPE_ORDER, queryBias, countByType, fmtTypeCounts, classify } from "./kind.mjs";
import {
  EV, DIMS, DIM_LABEL, makeEvidence, evidenceGuard, stamp, makeBelief, updateBelief, dimHints, fmtBelief,
} from "./evidence.mjs";
import { lightOf, flowOf } from "./xinguang.mjs";
import { buildContext, buildExtractPrompt, parseExtract } from "./prompt.mjs";
import { hanLen } from "./text.mjs";

export { BIRTH_PARAMS, DECAY, TIER, TIER_ORDER, TIER_LABEL, makeTier, tierAt, tierMult, effectiveAge } from "./params.mjs";
export { DIMS, DIM_LABEL, EV } from "./evidence.mjs";
export { MEM_TYPE, TYPE_LABEL, TYPE_ORDER, countByType, fmtTypeCounts, classify } from "./kind.mjs";
export { fmtTime } from "./prompt.mjs";
export { buildExtractPrompt, parseExtract } from "./prompt.mjs";
// ★ 2026-11-02（开源化）：把底层积木也放出来。
//   只导出 createMind 的话，宿主只能整块用；而真正想复用的是
//   "衰减函数 / 检索打分 / 证据链校验"这几个纯函数（它们不碰 IO、不碰存储）。
//   这也是这个包对外的价值主张：可以只拿走遗忘曲线，不要整套存储。
export { createStore, nodeFsAdapter, memoryFsAdapter, resolveAdapter, safeId, TABLES } from "./store.mjs";
export { makeMemory, decayTo, retention, activation, retrieve, explainRetrieve,
  projectAt, isPinned, setPinned, salience, forgotten, fmtMemory, MEM_KIND,
  tierOf, countByTier, fmtTierCounts } from "./memory.mjs";
export { makeEvidence, evidenceGuard, stamp, makeBelief, updateBelief, dimHints, fmtBelief } from "./evidence.mjs";
export { tokenize, overlap, cosine, hanLen } from "./text.mjs";
export { lightOf, flowOf } from "./xinguang.mjs";
export { makeParams, lambdaOf, decayValue, MS_PER_DAY, toDays } from "./params.mjs";
export { buildContext } from "./prompt.mjs";

const DAY = 86_400_000;
const MEM_KEEP_DAYS = 180;   // 超过半年且已经淡到想不起来 → 不再参与检索
const STALE_MS = 24 * 3600_000; // 一天没动的记忆一次性补算，避免每条消息都遍历

export function createMind(opts = {}) {
  const clock = typeof opts.clock === "function" ? opts.clock : Date.now;
  const enabled = opts.enabled !== false;
  const persist = opts.persist !== false;
  const dir = opts.dir || process.cwd();
  const p = makeParams(opts.params || {});
  const doLog = typeof opts.log === "function" ? opts.log : () => {};
  /**
   * 可选：异步抽取。给了才用（会花 token），没给就只走规则层。
   * 约定签名：async ({text, speaker}) => {obs?: string, inference?: {text, confidence}}
   */
  const extractor = typeof opts.extract === "function" ? opts.extract : null;
  const maxInject = Math.max(1, Math.min(12, Number(opts.maxInject) || p.conscious_capacity));
  const sub = opts.sub || "识海";
  const root = path.join(dir, sub);
  // ★ 2026-11-02：热/温/冷三档配置。非法值一律回落默认（makeTier 里夹紧），
  //   所以 config 里写错了最多是"档位没生效"，绝不会让衰减算出 NaN。
  const tierCfg = makeTier(opts.tier || {});

  // ★ 2026-11-02：fsAdapter 一路透传下去。listGids 也走它，
  //   否则同一个包里 IO 就有两套实现（store 走 adapter，listGids 直接调 fs），
  //   换到无盘运行时必然只有 listGids 炸 —— 那种"一半能跑一半不能"的移植坑最难查。
  const store = createStore({
    dir, sub, persist, compactAt: opts.compactAt, log: doLog,
    fsAdapter: opts.fsAdapter,
  });

  const gidOf = (v) => {
    const g = safeId(v);
    if (!g) throw new Error("非法会话 id: " + v);
    return g;
  };

  // ---------------------------------------------------------------- 运行时状态
  function defaultState(now = clock()) {
    return {
      ver: 1,
      createdAt: now,
      lastTick: now,
      turns: 0,
      energy: p.energy_setpoint,
    };
  }
  function loadState(gid) {
    const base = defaultState();
    const raw = store.getState(gid);
    if (!raw) return base;
    const st = { ...base, ...raw };
    if (!Number.isFinite(Number(st.energy))) st.energy = base.energy;
    return st;
  }
  const saveState = (gid, st) => { st.updatedAt = clock(); store.putState(gid, st); };

  // ---------------------------------------------------------------- 信念
  /**
   * 六维的"文本"是固定语义，不是人设，也不展示给用户看；
   * 被推动的只有 strength / support / refute。
   */
  const DIM_TEXT = {
    safety: "和对方相处时是安全的",
    trust: "对方说的话是能信的",
    closeness: "和对方是亲近的",
    tension: "和对方之间存在张力",
    uncertainty: "对方的想法我还看不准",
    attachment: "我已经习惯了对方的存在",
  };
  const beliefId = (gid, dim) => "BEL_" + gid + "_" + dim;

  function getBelief(gid, dim) {
    return store.get(gid, "belief", beliefId(gid, dim)) ||
      makeBelief(dim, DIM_TEXT[dim] || dim, { id: beliefId(gid, dim) });
  }
  function allBeliefs(gid) {
    const out = [];
    for (const d of DIMS) {
      const b = getBelief(gid, d);
      if (b.support.length || b.refute.length || b.strength > 0) out.push(b);
    }
    return out;
  }

  // ---------------------------------------------------------------- 观察（规则层）
  function observe(gid, raw = {}) {
    if (!enabled) return null;
    try {
      const g = gidOf(gid);
      const now = Number(raw.ts) || clock();
      const text = String(raw.text || "").trim();
      if (!text) return null;

      // ★ 去重：同一个人 30 秒内说完全一样的话不算新记忆（群友复读机）
      const recent = store.ensure(g, "mem");
      const kind = raw.self ? MEM_KIND.BOT : MEM_KIND.USER;
      const speaker = String(raw.name || (raw.self ? "" : "?"));
      const dayStart = new Date(now).setHours(0, 0, 0, 0);
      let todayCount = 0;
      for (const entry of recent.values()) {
        if (entry.ts > now) continue;
        if (entry.ts >= dayStart) todayCount++;
        if (now - entry.ts < 30_000 && entry.kind === kind &&
            entry.speaker === speaker && entry.text === text.slice(0, 300)) return null;
      }
      const st = loadState(g);

      const m = makeMemory({
        text,
        speaker,
        kind,
        // ★ 2026-10-31：E/C 不再写死，由 makeMemory 按语义类型取出厂值
        //   （承诺/关系记得牢、情绪 E 最高、纯事实最容易忘）。
        //   原来这里固定 E=emotionOf(text)、C=0.05/0.10，会把"我答应你"和
        //   "今天天气不错"当成同等重要 —— 分类后两者初值差 3 倍。
        I: interferenceFor(todayCount, p),
        ts: now,
        meta: raw.meta || {},
      });

      // 事实证据：原文一个字不改
      let fact = null;
      if (kind === MEM_KIND.USER) {
        fact = makeEvidence({ kind: EV.FACT, text, speaker: m.speaker, ts: now, memId: m.id });
        const v = evidenceGuard(fact, () => null);
        stamp(fact, v);
        if (v.ok) store.put(g, "ev", fact);
        else doLog("[mind] 事实被拦: " + v.reason);
        m.meta.factId = fact.id;
      }
      store.put(g, "mem", m);
      if (fact?.verified) ruleObserve(g, m, fact, now);

      st.turns = (Number(st.turns) || 0) + 1;
      st.energy = clamp01((Number(st.energy) || 0) - p.fatigue_sensitivity * 0.01);
      st.lastTick = Math.max(st.lastTick || 0, now);
      saveState(g, st);

      // 可选：模型抽取（异步，绝不影响回复）
      if (extractor && fact) {
        Promise.resolve()
          .then(() => extractor({ text: m.text, speaker: m.speaker }))
          .then((out) => {
            const parsed = typeof out === "string" ? parseExtract(out) : out;
            if (parsed) applyExtract(g, m, fact, parsed);
          })
          .catch(() => { /* 抽取失败绝不影响任何东西 */ });
      }
      return m;
    } catch (e) {
      doLog("⚠ 识海记录失败(已忽略):" + (e && e.message));
      return null;
    }
  }

  /** 规则层：能直接判出来的观察/推断，一样要过 guard 才写。 */
  function ruleObserve(g, m, fact, now) {
    const lookup = (id) => store.get(g, "ev", id);
    const obs = makeEvidence({
      kind: EV.OBS, text: m.text.slice(0, 120), sourceId: fact.id, speaker: m.speaker, ts: now, memId: m.id,
    });
    const vo = evidenceGuard(obs, lookup);
    stamp(obs, vo);
    if (!vo.ok) { doLog("[mind] 观察被拦: " + vo.reason); return; }
    store.put(g, "ev", obs);

    const hints = dimHints(m.text);
    if (!hints.length) return;
    const inf = makeEvidence({
      kind: EV.INF,
      text: "「" + m.text.slice(0, 30) + "」牵动了：" +
        hints.map((h) => DIM_LABEL[h.dim] + (h.pol > 0 ? "(+)" : h.pol < 0 ? "(-)" : "")).join("、"),
      sources: [obs.id],
      confidence: 0.45,
      ts: now,
      memId: m.id,
    });
    const vi = evidenceGuard(inf, lookup);
    stamp(inf, vi);
    if (!vi.ok) { doLog("[mind] 推断被拦: " + vi.reason); return; }
    store.put(g, "ev", inf);
    for (const h of hints) {
      // ★ 2026-11-02 修：按 pol 分流。
      //   pol > 0 → support（关系往正向走）
      //   pol < 0 → refute（关系往负向走，强度会被削弱）
      //   pol = 0 → 中性线索，不推动强度（只留证据记录）
      //   原来一律传 support，导致"骂她反而让亲近度上升"。
      if (h.pol === 0) continue;
      const b = getBelief(g, h.dim);
      if (h.pol > 0) updateBelief(b, [inf.id], [], p);
      else updateBelief(b, [], [inf.id], p);
      store.put(g, "belief", b);
    }
  }

  /** 模型抽取结果入库（一样要过 guard；过不了就只当没发生过） */
  function applyExtract(g, m, fact, out) {
    try {
      const lookup = (id) => store.get(g, "ev", id);
      if (!fact || !out || !out.obs) return;
      const obs = makeEvidence({ kind: EV.OBS, text: out.obs, sourceId: fact.id, speaker: m.speaker, memId: m.id });
      const v = evidenceGuard(obs, lookup);
      stamp(obs, v);
      if (!v.ok) { doLog("[mind] 模型观察被拦: " + v.reason); return; }
      store.put(g, "ev", obs);
      const inf0 = out.inference;
      if (!inf0 || !inf0.text) return;
      const inf = makeEvidence({
        kind: EV.INF, text: inf0.text, sources: [obs.id],
        confidence: inf0.confidence == null ? 0.4 : inf0.confidence, memId: m.id,
      });
      const vi = evidenceGuard(inf, lookup);
      stamp(inf, vi);
      if (!vi.ok) { doLog("[mind] 模型推断被拦: " + vi.reason); return; }
      store.put(g, "ev", inf);
    } catch (e) { doLog("⚠ 抽取入库失败(已忽略):" + (e && e.message)); }
  }

  // ---------------------------------------------------------------- 时间流过
  /**
   * 补算到 now：衰减 + 能量恢复。
   * ★ 幂等（decayTo 会检查时间差），所以"每条消息前补一次"和"定时再补一次"可以共存。
   */
  function tick(gid, now = clock()) {
    if (!enabled) return { decayed: 0 };
    const g = gidOf(gid);
    const st = loadState(g);
    // 能量离线恢复（不会超过基准线）
    const dt = now - (Number(st.lastTick) || now);
    if (dt > 60_000) {
      st.energy = clamp01(Math.min(p.energy_setpoint, (Number(st.energy) || 0) + p.rest_recovery_rate * (dt / DAY)));
      st.lastTick = now;
      saveState(g, st);
    }
    // ★ 已经"提前算到未来"的记忆（比如上一次 tick 传了将来的时间）不要往回退：
    //   mark 是基准时刻，如果 now 比它早，decayTo 会直接返回 0，这里是再显式挡一下，
    //   保证"tick(now)"重复调多少遍都是同一个结果。
    let decayed = 0;
    for (const m of store.ensure(g, "mem").values()) {
      const markMs = Number(m.mark != null ? m.mark : (m.t || 0)) * DAY;
      if (!(now > markMs)) continue;
      if (decayTo(m, now, undefined, tierCfg) > 0) decayed++;
    }
    if (decayed) store.flush(g, "mem");
    return { decayed };
  }

  function tickAll(now = clock()) {
    if (!enabled) return 0;
    let n = 0;
    for (const g of listGids()) {
      try { tick(g, now); n++; } catch (e) { /* 单个会话出错不影响其他 */ }
    }
    return n;
  }

  /** 列出盘上所有会话（只读目录名，不加载内容） */
  function listGids() {
    if (!persist) return [...store.gids()];
    // ★ 走 adapter 而不是直接 fs.readdirSync —— 见上面 createStore 那段的说明。
    return store.fsAdapter.listDirs(root).filter((n) => safeId(n));
  }

  // ---------------------------------------------------------------- 决策
  function decide(gid, batch = []) {
    if (!enabled) return null;
    try {
      const g = gidOf(gid);
      const now = clock();
      const st = loadState(g);
      const last = (Array.isArray(batch) && batch[batch.length - 1]) || {};
      const text = String(last.text || "");
      const mentioned = last.mentioned !== false || /[?？]/.test(text);

      const beliefs = allBeliefs(g);
      const closeness = (getBelief(g, "closeness").strength + getBelief(g, "attachment").strength) / 2;
      const light = lightOf({
        text,
        mentioned,
        social: closeness,
        uncertainty: 1 - Math.min(1, getBelief(g, "trust").strength + 0.3),
        energy: Number(st.energy) || p.energy_setpoint,
      }, p);

      const pool = [...store.ensure(g, "mem").values()];
      const alive = pool.filter((m) => !(now - m.ts > MEM_KEEP_DAYS * DAY && retention(m) < 0.12));
      // ★ 提问本身的分量：被点名、是问句、说得多 → 这是"重要的一问"，勾得动往事
      const sig = clamp01(0.35 + 0.35 * (mentioned ? 1 : 0) + 0.2 * (hanLen(text) / 20 > 1 ? 1 : hanLen(text) / 20));
      // ★ 2026-10-31：按问题类型加权（问"你答应过我什么"优先捞承诺记忆）
      const typeBias = queryBias(text);
      const picked = retrieve(alive, text, now, p, { capacity: maxInject, sig, typeBias, tierCfg });
      for (const m of picked) store.put(g, "mem", m);   // 回写（巩固度涨了）

      const flow = picked.length ? flowOf(alive, picked[0], text, p) : { path: [], trail: [], output: "" };

      const facts = [...store.ensure(g, "ev").values()]
        .filter((e) => e.kind === EV.FACT && e.verified)
        .sort((a, b) => b.ts - a.ts)
        .slice(0, 8);

      const ctx = buildContext({
        self: opts.selfName || "",
        user: last.name || String(g),
        light,
        flow,
        memories: picked,
        beliefs,
        facts,
        roleDesc: opts.roleDesc || "",
      });

      return { light, flow, memories: picked, facts, beliefs, prompt: ctx, injected: !!ctx };
    } catch (e) {
      doLog("⚠ 识海决策失败(已降级为原行为):" + (e && e.message));
      return null;
    }
  }

  // ---------------------------------------------------------------- 面板用（只读）
  /**
   * ★ 2026-11-01：给管理面板的三个只读能力。
   *
   * 为什么单独开一节而不是让面板直接读 JSONL：
   *   · 面板要算"30/180/365 天后还剩什么"，那套公式在 memory.mjs 里，
   *     在面板重写一遍 = 两份公式必然漂（这是之前吃过亏的地方）
   *   · 面板要"看检索"，但不能真的 recall —— 点一下就把巩固度刷高是错的
   *   · 面板要改 pin，那要写盘，得走 store 的原子路径
   *
   * ★ 这一节的所有函数都**只读**，除了 setPinned / backfillTypes。
   */

  /**
   * 把整个会话投影到"现在 + days 天"，返回每条记忆的未来形态。
   * **不改任何已存数据** —— 滑块拖到底也不会把她的记忆推老。
   *
   * @param {string} gid
   * @param {number} [days]  0 = 现在就现在；30/180/365 = 推演
   * @returns {{items:object[], stats:object}}
   */
  function project(gid, days = 0) {
    if (!enabled) return { items: [], stats: { total: 0, alive: 0, days: 0, enabled: false } };    try {
      const g = gidOf(gid);
      const now = clock();
      const d = Math.max(0, Math.min(3650, Number(days) || 0));
      const pool = [...store.ensure(g, "mem").values()];
      const items = pool.map((m) => {
        const pj = projectAt(m, now, d, undefined, tierCfg);
        const ret = retention({ D: pj.D, S: pj.S, E: pj.E, C: pj.C });
        // 投影后的年龄：原年龄 + 推演的天数（"180 天"那条线也要跟着往前走）
        const ageDays = (now - (Number(m.ts) || now)) / DAY + d;
        return {
          id: m.id,
          text: String(m.text || ""),
          speaker: String(m.speaker || ""),
          kind: String(m.kind || "user"),
          mtype: String(m.mtype || "fact"),
          ts: Number(m.ts) || 0,
          hits: Number(m.hits) || 0,
          pinned: !!pj.pinned,
          // ★ 2026-11-02：热/温/冷 —— 推演到 days 天后它在哪一档
          tier: pj.tier,
          tierMult: pj.tierMult,
          S: +pj.S.toFixed(4), D: +pj.D.toFixed(4),
          E: +pj.E.toFixed(4), R: +pj.R.toFixed(4),
          C: +pj.C.toFixed(4),
          retention: +ret.toFixed(4),
          // ★ 2026-11-01：修掉一个我自己刚写错的判定。
          //   机器人那边"不再参与检索"的条件是**两个**：
          //       超过 180 天  **并且**  retention < 0.12
          //   我先前只写了 retention >= 0.12，等于把"才 7 天、细节糊了但完全想得起来"的记忆
          //   也判成"淡了" —— 结果滑块拖到 30 天就全灭，那是个假象。
          //   这里改成和 retrieve 同一条线：只要还在检索池里，就算"还活着"。
          alive: isPinned(m) || !(ageDays > MEM_KEEP_DAYS && ret < 0.12),
        };
      });
      const alive = items.filter((x) => x.alive).length;
      const pinned = items.filter((x) => x.pinned).length;
      // 按类型分桶 —— 视频左栏那排「经历 23 / 事实 12 / 偏好 09…」就是它
      const byType = {};
      for (const it of items) byType[it.mtype] = (byType[it.mtype] || 0) + 1;
      const byTypeAlive = {};
      for (const it of items) if (it.alive) byTypeAlive[it.mtype] = (byTypeAlive[it.mtype] || 0) + 1;
      // ★ 2026-11-02：三档分布（视频里「热记忆冷记忆温记忆层层叠叠」就是它）
      const byTier = { hot: 0, warm: 0, cold: 0 };
      for (const it of items) byTier[it.tier] = (byTier[it.tier] || 0) + 1;
      const byTierAlive = { hot: 0, warm: 0, cold: 0 };
      for (const it of items) if (it.alive) byTierAlive[it.tier] = (byTierAlive[it.tier] || 0) + 1;
      return {
        items,
        stats: {
          total: items.length, alive, faded: items.length - alive, pinned,
          days: d, byType, byTypeAlive, byTier, byTierAlive, tier: tierCfg, enabled: true,
        },
      };
    } catch (e) {
      doLog("⚠ 识海投影失败:" + (e && e.message));
      return { items: [], stats: { total: 0, alive: 0, days: 0, enabled: true, error: String(e && e.message) } };
    }
  }

  /**
   * 解释一次检索：她**会**想起哪几条、为什么。只读，不 recall。
   * @param {string} gid
   * @param {string} query
   * @param {object} [opt] { days, capacity, sig }
   */
  function explain(gid, query, opt = {}) {
    if (!enabled) return { hits: [], stats: { total: 0, enabled: false } };
    try {
      const g = gidOf(gid);
      const now = clock();
      const days = Math.max(0, Math.min(3650, Number(opt.days) || 0));
      const pool = [...store.ensure(g, "mem").values()];
      // ★ 钉住的记忆即使超过半年也不该被"不再参与检索"这条筛掉 ——
      //   它正是因为"必须一直查得到"才被钉住的。
      const alive = pool.filter((m) =>
        isPinned(m) || !(now - m.ts > MEM_KEEP_DAYS * DAY && retention(m) < 0.12));
      const sig = opt.sig == null ? 0.6 : clamp01(Number(opt.sig));
      const typeBias = queryBias(String(query || ""));
      const r = explainRetrieve(alive, String(query || ""), now, p, {
        capacity: opt.capacity || maxInject, sig, typeBias, days, tierCfg,
      });
      return { ...r, stats: { ...r.stats, enabled: true, pool: alive.length } };
    } catch (e) {
      doLog("⚠ 识海检索解释失败:" + (e && e.message));
      return { hits: [], stats: { total: 0, enabled: true, error: String(e && e.message) } };
    }
  }

  /**
   * 钉住 / 取消钉住一条记忆（写盘）。
   * @returns {{ok:boolean, pinned?:boolean, error?:string}}
   */
  function setPin(gid, id, on) {
    if (!enabled) return { ok: false, error: "识海引擎未启用" };
    try {
      const g = gidOf(gid);
      const m = store.get(g, "mem", String(id));
      if (!m) return { ok: false, error: "找不到这条记忆" };
      setPinned(m, !!on, clock());
      if (!store.flush(g, "mem")) return { ok: false, error: "落盘失败" };
      return { ok: true, pinned: !!on, id: m.id };
    } catch (e) {
      return { ok: false, error: String(e && e.message) };
    }
  }

  /**
   * 回填老记录的 mtype（kind.mjs 是 2026-10-31 才加的，之前的记录没有这个字段）。
   *
   * ★ 幂等：已经有 mtype 的跳过，所以反复跑不会把标签刷成别的。
   * ★ dryRun 默认 true —— 面板点一下不该直接改几万条历史。
   *
   * @param {string} gid
   * @param {object} [opt] { dryRun=true, limit }
   * @returns {{ok:boolean, scanned:number, missing:number, filled:number, dryRun:boolean, sample?:object[]}}
   */
  function backfillTypes(gid, opt = {}) {
    if (!enabled) return { ok: false, error: "识海引擎未启用" };
    try {
      const g = gidOf(gid);
      const dryRun = opt.dryRun !== false;
      const limit = Math.max(1, Math.min(20000, Number(opt.limit) || 20000));
      const pool = [...store.ensure(g, "mem").values()];
      const missing = pool.filter((m) => !m.mtype);
      const sample = [];
      let filled = 0;
      for (const m of missing.slice(0, limit)) {
        const t = classify(String(m.text || ""), { isBot: m.kind === MEM_KIND.BOT });
        if (sample.length < 8) sample.push({ id: m.id, text: String(m.text || "").slice(0, 40), mtype: t });
        if (!dryRun) {
          m.mtype = t;
        }
        filled++;
      }
      // 批量更新已在表内完成，统一写回。
      //   我第一版就踩了这个坑（回填报告 5528 条，实际覆盖率还是 14.6%）。
      if (!dryRun && filled > 0) {
        const okFlush = store.flush(g, "mem");
        if (!okFlush) return { ok: false, error: "回填后落盘失败" };
      }
      return {
        ok: true, dryRun, scanned: pool.length,
        missing: missing.length, filled, sample,
      };
    } catch (e) {
      return { ok: false, error: String(e && e.message) };
    }
  }

  // ---------------------------------------------------------------- 主动想起（冷场破冰用）
  /**
   * 挑"最值得主动提起"的旧记忆：还记得牢（retention）、当时带情绪（E）、
   * 被反复想起过（C）的加权，且必须是**至少昨天**的事——今天聊完马上重提很尴尬。
   * 返回 [{id, text, speaker, ts, ageDays, retention}]，没有合适的就空数组。
   * ★ 只读不写：主动想起不该反过来推高巩固度（那是"被想起"才有的待遇）。
   */
  function recall(gid, { limit = 2, minRetention = 0.25, minAgeDays = 1 } = {}) {
    if (!enabled) return [];
    try {
      const g = gidOf(gid);
      const now = clock();
      const pool = [...store.ensure(g, "mem").values()];
      return pool
        .filter((m) => now - m.ts >= minAgeDays * DAY)
        .filter((m) => retention(m) >= minRetention)
        .filter((m) => m.kind !== MEM_KIND.BOT)          // 自己说过的话没法拿来当话题
        .filter((m) => hanLen(m.text) >= 8)              // 太短的一句话不成话题
        .map((m) => ({
          m,
          score: retention(m) * 0.5 + clamp01(m.E) * 0.3 + clamp01(m.C) * 0.2
            - (now - m.ts > 30 * DAY ? 0.10 : 0),        // 一个多月前的旧事降点权
        }))
        .sort((a, b) => b.score - a.score)
        .slice(0, Math.max(1, Math.min(5, limit)))
        .map(({ m }) => ({
          id: m.id, text: m.text, speaker: m.speaker, ts: m.ts,
          ageDays: Math.floor((now - m.ts) / DAY), retention: +retention(m).toFixed(3),
        }));
    } catch (e) { return []; }
  }

  // ---------------------------------------------------------------- 记忆巩固（临终托付）
  /**
   * 挑"快忘掉、但值得留下"的记忆：retention 已经滑向遗忘线以下，
   * 但情绪重（E 高）或被反复想起过（C 高）—— 细节要丢了，要紧的事不能丢。
   * bot.mjs 拿候选去用模型提炼成一条短事实 → 落进 facts.json → markConsolidated 回写。
   * mind/ 自己不调模型（和 extractor 一个哲学：模型的事归调用方）。
   */
  function consolidationCandidates(gid, { limit = 3, forgetLine = 0.30, minAgeDays = 3 } = {}) {
    if (!enabled) return [];
    try {
      const g = gidOf(gid);
      const now = clock();
      return [...store.ensure(g, "mem").values()]
        .filter((m) => now - m.ts >= minAgeDays * DAY)              // 太新的不用急着托付
        .filter((m) => !m.meta || !m.meta.consolidated)             // 沉淀过的不来第二遍
        .filter((m) => retention(m) < forgetLine)                   // 真的快忘了
        .filter((m) => clamp01(m.E) >= 0.40 || clamp01(m.C) >= 0.45) // 但它重要（带情绪/被反复想起）
        .filter((m) => m.kind !== MEM_KIND.BOT)
        .filter((m) => hanLen(m.text) >= 6)
        .sort((a, b) => (clamp01(b.E) + clamp01(b.C)) - (clamp01(a.E) + clamp01(a.C)))
        .slice(0, Math.max(1, Math.min(8, limit)))
        .map((m) => ({
          id: m.id, text: m.text, speaker: m.speaker, ts: m.ts,
          E: +clamp01(m.E).toFixed(3), C: +clamp01(m.C).toFixed(3),
          retention: +retention(m).toFixed(3),
        }));
    } catch (e) { return []; }
  }

  /** 把某条记忆标记为"已沉淀"：记下提炼出的事实，并给巩固度托个底（关键词将来还勾得动）。 */
  function markConsolidated(gid, memId, factText) {
    try {
      const g = gidOf(gid);
      const m = store.get(g, "mem", memId);
      if (!m) return false;
      m.meta = m.meta || {};
      m.meta.consolidated = true;
      m.meta.consolidatedAs = String(factText || "").slice(0, 100);
      m.meta.consolidatedAt = clock();
      m.C = Math.max(clamp01(m.C), 0.55);
      return store.flush(g, "mem");
    } catch (e) { doLog("⚠ 巩固标记失败(已忽略):" + (e && e.message)); return false; }
  }

  // ---------------------------------------------------------------- 人话
  function status(gid) {
    const g = gidOf(gid);
    const st = loadState(g);
    const mems = [...store.ensure(g, "mem").values()];
    const evs = [...store.ensure(g, "ev").values()];
    const beliefs = allBeliefs(g);
    const alive = mems.filter((m) => retention(m) >= 0.12);
    const top = [...mems].sort((a, b) => retention(b) - retention(a)).slice(0, 5);
    // ★ 2026-10-31：按六分类给出分布（一眼看出这套记忆健康不健康）
    const counts = countByType(mems);
    // ★ 2026-11-02：三档分布（热 = 最近还在被用，冷 = 没人碰了）
    const tiers = countByTier(mems, clock(), tierCfg);
    const out = [
      "【识海】(会话 " + g + " · 互动 " + st.turns + " 次 · 能量 " + (Number(st.energy) || 0).toFixed(2) + ")",
      "记忆  共 " + mems.length + " 条，还记得 " + alive.length + " 条；证据 " + evs.length + " 条",
      "分类  " + fmtTypeCounts(counts),
      "冷热  " + fmtTierCounts(tiers) + "（热 ≤" + tierCfg.hotDays + "天 / 温 ≤" + tierCfg.warmDays + "天）",
      "关系  " + (beliefs.map(fmtBelief).join("  ") || "（还没有形成任何判断）"),
      "最近记得的:",
      ...(top.length ? top.map((m) => "  " + fmtMemory(m)) : ["  （空的 —— 先跟她说句话）"]),
    ];
    const recent = evs.sort((a, b) => b.ts - a.ts).slice(0, 4);
    if (recent.length) {
      out.push("最近证据:");
      for (const e of recent) out.push("  " + e.id + " [" + e.kind + "] " + e.text.slice(0, 40) + (e.verified ? " ✓" : " ✗ " + e.verifyNote));
    }
    return out.join("\n");
  }

  /** 测试/调试：一次性把某会话的四张表吐出来 */
  function dump(gid) {
    const g = gidOf(gid);
    return {
      state: loadState(g),
      memories: [...store.ensure(g, "mem").values()],
      evidence: [...store.ensure(g, "ev").values()],
      beliefs: allBeliefs(g),
    };
  }

  return {
    get enabled() { return enabled; },
    params: p,
    // ★ 2026-11-02：三档配置（只读快照，给面板/status 显示阈值用）
    get tier() { return { ...tierCfg }; },
    tierOf: (m, nowMs = clock()) => tierOf(m, nowMs, tierCfg),
    observe, decide, tick, tickAll, status, dump, listGids,
    recall, consolidationCandidates, markConsolidated,
    allBeliefs, getBelief,
    // ★ 2026-11-01：面板用的只读投影 / 检索解释 / pin / 回填类型
    project, explain, setPin, backfillTypes,
    _store: store,
  };
}

// ---------------------------------------------------------------------------
//  小工具
// ---------------------------------------------------------------------------

/** 情绪残留的弱估计：只区分"平静"和"明显有感"，不猜具体情绪，更不猜人设。 */
function emotionOf(text) {
  const t = String(text || "");
  let e = 0.10;
  if (/[!！]/.test(t)) e += 0.15;
  if (/[?？]{2,}|！！/.test(t)) e += 0.10;
  if (/谢谢|喜欢|爱你|想你|开心|太好了|哈哈+|嘿嘿|好耶/.test(t)) e += 0.20;
  if (/难过|委屈|烦|生气|无语|崩溃|哭|难受|讨厌/.test(t)) e += 0.25;
  if (hanLen(t) >= 30) e += 0.10;   // 愿意说这么多，本身就有分量
  return clamp01(e);
}
