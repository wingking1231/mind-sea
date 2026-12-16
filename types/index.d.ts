/**
 * mind-sea —— 会遗忘的记忆引擎
 *
 * 六变量双指数衰减（S/D/R/E/C/I）+ 证据链 + 六维关系信念。
 * 零外部依赖，落盘可注入，面向 Node.js。
 */

// ===========================================================================
//  落盘 adapter
// ===========================================================================

/**
 * 落盘契约。全部同步，全部自己吞异常（不许抛）。
 *
 * 默认实现是 `nodeFsAdapter()`；传 `"memory"` 用内存版；也可以自己实现。
 */
export interface FsAdapter {
  /** 读整个文件；读不到返回 null，不抛。 */
  read(file: string): string | null;
  /** 追加文本（通常是「一行 JSON + \n」），自己负责建父目录。 */
  append(file: string, text: string): void;
  /** 整文件替换。默认实现是「写 .tmp 再 rename」的原子写。 */
  replace(file: string, text: string): void;
  /** 删文件；删不掉返回 false，不抛。 */
  unlink(file: string): boolean;
  /** 列出某目录下的**子目录名**（不是文件名）；读不到返回 []。 */
  listDirs(dir: string): string[];
}

/** 基于 node:fs 的默认 adapter（原子写 + Windows EPERM 重试）。 */
export declare function nodeFsAdapter(): FsAdapter;

/** 纯内存 adapter：不碰磁盘，给测试 / 演练 / 无盘运行时用。 */
export declare function memoryFsAdapter(): FsAdapter & { _files: Map<string, string> };

/**
 * 把用户传入的 spec 规整成合法 adapter。
 * - `undefined` / `"node"` / `"fs"` → node:fs
 * - `"memory"` → 内存
 * - 合法对象 → 原样用
 * - 缺方法 / 类型不认识 → **回落**默认实现并打一条 log（不抛）
 */
export declare function resolveAdapter(
  spec?: FsAdapter | "node" | "fs" | "memory" | null,
  log?: (msg: string) => void,
): FsAdapter;

// ===========================================================================
//  记忆节点
// ===========================================================================

/** 说话人：用户 or 机器人自己。 */
export declare const MEM_KIND: Readonly<{ USER: "user"; BOT: "bot" }>;

/** 语义类型（只做检索加权与标签，不参与衰减公式）。 */
export declare const MEM_TYPE: Readonly<{
  FACT: "fact";
  EVENT: "event";
  PREFER: "prefer";
  PROMISE: "promise";
  RELATION: "relation";
  EMOTION: "emotion";
}>;

export type MemType = "fact" | "event" | "prefer" | "promise" | "relation" | "emotion";

export declare const TYPE_LABEL: Readonly<Record<MemType, string>>;
export declare const TYPE_ORDER: readonly MemType[];

/**
 * 一条记忆。六个变量都会随时间衰减：
 * S 意义 / D 细节 / R 可检索性 / E 情绪残留 / C 巩固 / I 干扰。
 *
 * `S0 D0 R0 E0` 是**基准值** —— 衰减永远从这组值出发算，
 * 不是在上一轮结果上再乘（否则会指数叠乘，几天就归零）。
 */
export interface Memory {
  id: string;
  kind: "user" | "bot";
  mtype: MemType;
  speaker: string;
  text: string;
  /** 出生时间（毫秒） */
  ts: number;
  createdAt: number;
  /** 上次重设基准的天数 */
  mark: number;
  markMs: number;
  /** 上次衰减算到的天数 */
  t: number;
  S: number;
  D: number;
  R: number;
  E: number;
  C: number;
  I: number;
  S0: number;
  D0: number;
  R0: number;
  E0: number;
  /** 被想起过几次 */
  hits: number;
  lastHit: number;
  meta: Record<string, unknown>;
}

export interface MakeMemoryOptions {
  text: string;
  ts?: number;
  kind?: "user" | "bot";
  mtype?: MemType;
  speaker?: string;
  id?: string;
  S?: number;
  D?: number;
  R?: number;
  E?: number;
  C?: number;
  I?: number;
  meta?: Record<string, unknown>;
}

export declare function makeMemory(o: MakeMemoryOptions): Memory;

/** 原地把记忆衰减到 `nowMs`，返回被改动的字段数。 */
export declare function decayTo(
  m: Memory,
  nowMs: number,
  cfg?: typeof DECAY,
  tierCfg?: TierConfig,
): number;

/** 0..1，这条记忆现在还剩多少"还认得出来"。 */
export declare function retention(m: Pick<Memory, "S" | "D" | "R" | "E" | "C">): number;

/** 单条记忆对某个查询的激活度（0 = 想不起来）。 */
export declare function activation(
  m: Memory,
  qTokens: string[],
  p: typeof BIRTH_PARAMS,
  sig?: number,
): number;

export interface RetrieveOptions {
  /** 一次最多想起几条，1..12 */
  capacity?: number;
  /** 提问本身的分量，0..1 */
  sig?: number;
  /** 相对门槛：达到最强那条的这个比例才收，默认 0.45 */
  relFloor?: number;
  /** 绝对底线（额外叠加，默认用 activation_threshold 的一半） */
  minAbs?: number;
  /** 按问题类型加权，如 `{ promise: 1.5 }` */
  typeBias?: Record<string, number>;
  /** 热/温/冷三档配置，默认 TIER */
  tierCfg?: TierConfig;
}

/** **真检索**：会 recall（涨 C/R、hits+1）并回写。 */
export declare function retrieve(
  pool: Memory[],
  query: string,
  nowMs: number,
  p: typeof BIRTH_PARAMS,
  opt?: RetrieveOptions,
): Memory[];

export interface ExplainHit {
  id: string;
  text: string;
  score: number;
  kept: boolean;
  [k: string]: unknown;
}

export interface ExplainStats {
  total: number;
  scanned: number;
  matched: number;
  kept: number;
  dropped: number;
  best: number;
  floor: number;
  absFloor: number;
  relFloor: number;
  days: number;
  query: string;
}

/** **看检索**：同一套公式，但绝对只读（不 recall、不回写）。 */
export declare function explainRetrieve(
  pool: Memory[],
  query: string,
  nowMs: number,
  p: typeof BIRTH_PARAMS,
  opt?: RetrieveOptions & { days?: number; scan?: number },
): { hits: ExplainHit[]; stats: ExplainStats };

/** 把一条记忆投影到 `days` 天后（不改原对象）。 */
export declare function projectAt(
  m: Memory,
  nowMs: number,
  days?: number,
  cfg?: typeof DECAY,
  tierCfg?: TierConfig,
): Pick<Memory, "S" | "D" | "R" | "E" | "C"> & {
  tauDays: number;
  pinned: boolean;
  /** ★ 2026-11-02：投影到那一刻它在哪一档 */
  tier: MemoryTier;
  tierMult: number;
  tauEff: number;
};

/** 热 / 温 / 冷。判定依据是「距离上次被碰过（mark）多久」，不是「创建多久」。 */
export type MemoryTier = "hot" | "warm" | "cold";

export declare const TIER_ORDER: readonly ["hot", "warm", "cold"];
export declare const TIER_LABEL: Readonly<Record<MemoryTier, string>>;

/**
 * 三档配置。默认值见 `TIER`：hotDays 3 / warmDays 30 / hotMult 0.25 / warmMult 1 / coldMult 2.5。
 *
 * 全部设成 1（hotMult = warmMult = coldMult = 1）= 关闭三档，与 0.1.0 的行为**逐点一致**。
 */
export interface TierConfig {
  /** 热档截止：多少天内算热，默认 3 */
  hotDays: number;
  /** 温档截止：多少天内算温，之后是冷，默认 30 */
  warmDays: number;
  /** 热档衰减倍数，默认 0.25（只花 1/4 预算） */
  hotMult: number;
  /** 温档衰减倍数，默认 1（就是原来的曲线） */
  warmMult: number;
  /** 冷档衰减倍数，默认 2.5 */
  coldMult: number;
}

export declare const TIER: Readonly<TierConfig>;

/** 规整三档配置：非法值回落默认、越界夹紧，保证三个 mult 都 > 0。 */
export declare function makeTier(over?: Partial<TierConfig> | null): TierConfig;

/** 某个「距上次被碰过多少天」落在哪一档。 */
export declare function tierAt(tauDays: number, cfg?: TierConfig): MemoryTier;

/** 档位对应的衰减倍数。 */
export declare function tierMult(tier: MemoryTier, cfg?: TierConfig): number;

/**
 * 有效年龄：把真实天数按分段倍数**积分**成"相当于衰减了多少天"。
 *
 * ★ 必须是纯函数（只依赖 τ 和 cfg）—— 这是 `decayTo` 幂等的前提：
 *   分段推进和一次性推进必须得到同一个结果。
 */
export declare function effectiveAge(tauDays: number, cfg?: TierConfig): number;

/** 这条记忆现在在哪一档。**只读**，不衰减、不写盘。钉住的一律按 hot 算。 */
export declare function tierOf(m: Memory, nowMs?: number, cfg?: TierConfig): MemoryTier;

/** 三档各自的条数。 */
export declare function countByTier(
  pool: Memory[],
  nowMs?: number,
  cfg?: TierConfig,
): Record<MemoryTier, number>;

/** 一行「热 12 · 温 30 · 冷 8」。 */
export declare function fmtTierCounts(counts: Record<MemoryTier, number>): string;

export declare function isPinned(m: Memory): boolean;
export declare function setPinned(m: Memory, on: boolean, nowMs?: number): Memory;
export declare function salience(m: Memory, p: typeof BIRTH_PARAMS): number;
export declare function forgotten(m: Memory): boolean;
export declare function fmtMemory(m: Memory): string;

// ===========================================================================
//  证据链
// ===========================================================================

/** 证据节点类型：事实（原文）/ 观察（转述）/ 推断（结论）。 */
export declare const EV: Readonly<{ FACT: "fact"; OBS: "obs"; INF: "inf" }>;
export type EvKind = "fact" | "obs" | "inf";

/** 六维关系。每一维是一条独立信念，互不覆盖 —— 亲密和张力可以同时存在。 */
export declare const DIMS: readonly ["safety", "trust", "closeness", "tension", "uncertainty", "attachment"];
export type Dim = "safety" | "trust" | "closeness" | "tension" | "uncertainty" | "attachment";
export declare const DIM_LABEL: Readonly<Record<Dim, string>>;

export interface EvidenceNode {
  id: string;
  kind: EvKind;
  text: string;
  /** OBS 必填：指向 fact */
  sourceId: string | null;
  /** INF 必填：指向 obs */
  sources: string[] | null;
  /** INF 必填：0..0.9 */
  confidence: number | null;
  speaker: string;
  ts: number;
  verified: boolean;
  verifyNote: string;
  memId: string | null;
  [k: string]: unknown;
}

export interface MakeEvidenceOptions {
  kind: EvKind;
  text: string;
  id?: string;
  sourceId?: string;
  sources?: string[];
  confidence?: number;
  speaker?: string;
  ts?: number;
  memId?: string;
}

export declare function makeEvidence(o: MakeEvidenceOptions): EvidenceNode;

/**
 * 证据链守卫 —— 这一层是防幻觉的核心。
 *
 * - FACT：必须标说话人（不允许来源不明的记忆）
 * - OBS：必须挂一条存在的 fact，且**不许出现推断词**（喜欢/觉得/所以…）
 * - INF：必须挂至少一条存在的 obs，且必须带 confidence ≤ 0.9
 *
 * 拿不到父节点 ID 直接拒。
 */
export declare function evidenceGuard(
  node: Pick<EvidenceNode, "kind" | "text"> & Partial<EvidenceNode>,
  lookup: (id: string) => EvidenceNode | null | undefined,
): { ok: boolean; reason: string };

export declare function stamp(node: EvidenceNode, verdict: { ok: boolean; reason: string }): EvidenceNode;

export interface Belief {
  id: string;
  dim: Dim;
  text: string;
  /** 由证据推出来的强度，不是直接赋值 */
  strength: number;
  /** 支撑它的证据 id（集合，去重） */
  support: string[];
  /** 反驳它的证据 id */
  refute: string[];
  updatedAt: number;
}

export declare function makeBelief(dim: Dim, text: string, o?: { id?: string; ts?: number }): Belief;

/**
 * 按**证据集合**累加，不按次数累加。
 * 同一条证据提交 100 次，强度一点都不动 —— 否则群里刷屏就能把信念刷到 1.0。
 */
export declare function updateBelief(
  b: Belief,
  supportIds?: string[],
  refuteIds?: string[],
  p?: typeof BIRTH_PARAMS,
): Belief;

export declare function dimHints(text: string): Dim[];
export declare function fmtBelief(b: Belief): string;

// ===========================================================================
//  出厂参数与衰减系数
// ===========================================================================

/**
 * 出厂参数。**只有机制参数，没有写死的人格结论。**
 *
 * 所有系数都在 (0,1]；参数只影响"变化速度"，不影响"变化方向" ——
 * 调错最多让她迟钝，不会让她变成另一个人。
 */
export declare const BIRTH_PARAMS: Readonly<Record<string, number>>;

/** 衰减系数。四条时间曲线各自有快段和慢尾。 */
export declare const DECAY: Readonly<{
  lambdaD: number;
  lambdaS: number;
  lambdaE: number;
  lambdaR: number;
  tail: Readonly<Record<"S" | "E" | "R" | "D", Readonly<{ arrive: number; slow: number }>>>;
  alpha: number;
  beta: number;
  gamma: number;
  consolidateGain: number;
  interferenceScale: number;
}>;

/** 用覆盖项生成一套参数；非法值一律回落默认。 */
export declare function makeParams(over?: Record<string, number>): typeof BIRTH_PARAMS;

export declare function lambdaOf(m: Memory, cfg?: typeof DECAY): number;
/**
 * 双指数衰减（快段 + 慢尾）。
 *
 * ★ `tauEff` 是**有效年龄**（热/温/冷三档的落点），只作用于快段，慢尾仍按 `tauDays`。
 *   不传 `tauEff` 时行为与 0.1.0 一字不差。
 */
export declare function decayValue(
  v0: number,
  tauDays: number,
  lambda: number,
  tail?: { arrive: number; slow: number },
  tauEff?: number,
): number;
export declare const MS_PER_DAY: number;
export declare function toDays(ms: number): number;

// ===========================================================================
//  文本相似度（中文 1-gram / 2-gram，零依赖）
// ===========================================================================

export declare function tokenize(s: string): string[];
export declare function overlap(a: string[], b: string[]): number;
export declare function cosine(a: Map<string, number>, b: Map<string, number>): number;
export declare function hanLen(s: string): number;

// ===========================================================================
//  心光 / 心流
// ===========================================================================

export interface Light {
  direction: "external" | "internal";
  intensity: number;
  capacity: number;
  social: number;
  uncertainty: number;
}

export interface Flow {
  path: unknown[];
  trail: unknown[];
  output: string;
}

export declare function lightOf(
  o: { text: string; mentioned?: boolean; social?: number; uncertainty?: number; energy?: number },
  p: typeof BIRTH_PARAMS,
): Light;

export declare function flowOf(
  pool: Memory[],
  start: Memory,
  query: string,
  p: typeof BIRTH_PARAMS,
): Flow;

export declare function xinguangLines(light: Light, flow: Flow): string[];

// ===========================================================================
//  提示词
// ===========================================================================

export interface BuildContextOptions {
  self?: string;
  user?: string;
  roleDesc?: string;
  light?: Light;
  flow?: Flow;
  memories?: Memory[];
  beliefs?: Belief[];
  facts?: EvidenceNode[];
}

/** 把状态拼成给模型的上下文（含防幻觉硬约束）。 */
export declare function buildContext(o: BuildContextOptions): string;

export declare function fmtTime(ms: number): string;
export declare function buildExtractPrompt(factText: string): string;
export declare function parseExtract(text: string): { obs?: string; inference?: { text: string; confidence: number } };

// ===========================================================================
//  类型分类
// ===========================================================================

export declare function classify(text: string, opt?: { isBot?: boolean }): MemType;
export declare function profileOf(type: MemType): { E: number; C: number; [k: string]: unknown };
export declare function queryBias(query: string): Record<string, number>;
export declare function countByType(mems: Memory[]): Record<MemType, number>;
export declare function fmtTypeCounts(counts: Record<string, number>): string;

// ===========================================================================
//  存储（底层积木）
// ===========================================================================

export declare const TABLES: Readonly<{
  mem: "识海.jsonl";
  ev: "证据.jsonl";
  belief: "信念.jsonl";
  state: "状态.jsonl";
}>;

/** 校验会话 id（QQ 号 / 群号 / console）。非法返回 null，防 ../ 穿越。 */
export declare function safeId(v: unknown): string | null;

export interface StoreOptions {
  dir?: string;
  sub?: string;
  persist?: boolean;
  compactAt?: number;
  fsAdapter?: FsAdapter | "node" | "fs" | "memory";
  log?: (msg: string) => void;
}

export interface Store {
  put(gid: string, name: keyof typeof TABLES, row: { id: string | number } & Record<string, unknown>): Record<string, unknown>;
  get(gid: string, name: keyof typeof TABLES, id: string): Record<string, unknown> | null;
  all(gid: string, name: keyof typeof TABLES): Record<string, unknown>[];
  size(gid: string, name: keyof typeof TABLES): number;
  getState(gid: string): Record<string, unknown> | null;
  putState(gid: string, obj: Record<string, unknown>): Record<string, unknown>;
  wipe(gid: string): void;
  rewrite(gid: string, name: keyof typeof TABLES): boolean;
  ensure(gid: string, name: keyof typeof TABLES): Map<string, Record<string, unknown>>;
  gids(): string[];
  flush(gid: string, name: keyof typeof TABLES): boolean;
  readonly STATE_ID: "runtime";
  fileOf(gid: string, name: keyof typeof TABLES): string;
  readonly fsAdapter: FsAdapter;
}

export declare function createStore(opts?: StoreOptions): Store;

// ===========================================================================
//  门面
// ===========================================================================

export interface MindOptions {
  /** 用于时间推演，返回 Unix 毫秒时间戳。 */
  clock?: () => number;
  /** false = 整个识海停用，所有方法返回 null/[]（降级契约） */
  enabled?: boolean;
  /** false = 纯内存，不落盘 */
  persist?: boolean;
  /** 数据根目录 */
  dir?: string;
  /** 子目录名，默认 "识海" */
  sub?: string;
  /** 出厂参数覆盖 */
  params?: Record<string, number>;
  /** 一次最多注入几条记忆 */
  maxInject?: number;
  /** 单表超过多少行时启动压缩 */
  compactAt?: number;
  /** 落盘实现，默认 node:fs */
  fsAdapter?: FsAdapter | "node" | "fs" | "memory";
  log?: (msg: string) => void;
  /**
   * 可选：异步抽取。给了才用（会花 token），没给就只走规则层。
   */
  extract?: (input: { text: string; speaker: string }) =>
    Promise<{ obs?: string; inference?: { text: string; confidence: number } }> | { obs?: string; inference?: { text: string; confidence: number } };
  /** 注入提示词时用的自称 */
  selfName?: string;
  /** 注入提示词时用的角色设定 */
  roleDesc?: string;
  /**
   * ★ 2026-11-02：热/温/冷三档配置。
   *
   * 不传 = 用默认 TIER（热 3 天 / 温 30 天 / 冷 2.5 倍速）。
   * 传 `{ hotMult: 1, warmMult: 1, coldMult: 1 }` = 关闭三档，与 0.1.0 行为逐点一致。
   * 非法值一律回落默认（`makeTier` 里夹紧），最坏情况是"档位没生效"，绝不产生 NaN。
   */
  tier?: Partial<TierConfig> | null;
}

export interface ObserveInput {
  text: string;
  name?: string;
  ts?: number;
  /** 这条是机器人自己说的 */
  self?: boolean;
  meta?: Record<string, unknown>;
}

export interface DecideResult {
  light: Light;
  flow: Flow;
  memories: Memory[];
  facts: EvidenceNode[];
  beliefs: Belief[];
  /** 拼好的、可直接塞进 system 的上下文 */
  prompt: string;
  injected: boolean;
}

export interface ProjectItem {
  id: string;
  text: string;
  [k: string]: unknown;
}

export interface ProjectResult {
  items: ProjectItem[];
  stats: { total: number; alive: number; days: number; enabled: boolean; [k: string]: unknown };
}

export interface Mind {
  readonly enabled: boolean;
  readonly params: typeof BIRTH_PARAMS;
  /** ★ 2026-11-02：三档配置的只读快照（给面板显示阈值用，不写死数字） */
  readonly tier: TierConfig;
  /** ★ 2026-11-02：这条记忆现在在哪一档（已绑定好实例的 tier 配置） */
  tierOf(m: Memory, nowMs?: number): MemoryTier;

  /**
   * 收到一条消息 → 记进识海（不调模型、不花钱）。
   * 成功时返回新建的 Memory（去重 / 空文本 / 停用时返回 null）。
   */
  observe(gid: string, raw: ObserveInput): Memory | null;
  /** 要回复了 → 算心光/心流 + 一段上下文。失败返回 null（调用方走老逻辑）。 */
  decide(gid: string, batch?: ObserveInput[]): DecideResult | null;
  /** 让时间流过（衰减 / 归档）。 */
  tick(gid: string, now?: number): { decayed: number };
  tickAll(now?: number): number;
  /** 「识海」指令 → 人话打印她现在记得什么（多行文本，用 \n 连接）。 */
  status(gid: string): string;
  /** 调试：一次性吐出四张表。 */
  dump(gid: string): {
    state: Record<string, unknown>;
    memories: Memory[];
    evidence: EvidenceNode[];
    beliefs: Belief[];
  };
  listGids(): string[];

  /** 主动想起：挑几条"快忘了但重要"的旧事。 */
  recall(gid: string, opt?: { limit?: number; minRetention?: number; minAgeDays?: number }): Memory[];
  /** 记忆巩固的候选（retention 低但 E/C 高）。 */
  consolidationCandidates(gid: string, opt?: { limit?: number; forgetLine?: number; minAgeDays?: number }): Memory[];
  /** 把一条记忆标记为"已沉淀成短事实"，并给 C 托底。 */
  markConsolidated(gid: string, memId: string, factText: string): boolean;

  allBeliefs(gid: string): Belief[];
  getBelief(gid: string, dim: Dim): Belief;

  /** 只读投影：把整个会话推到 N 天后（滑块拖到底也不会改真实数据）。 */
  project(gid: string, days?: number): ProjectResult;
  /** 看检索：同一套公式但不 recall。 */
  explain(gid: string, query: string, opt?: RetrieveOptions & { days?: number; scan?: number }): { hits: ExplainHit[]; stats: ExplainStats };
  setPin(gid: string, id: string, on: boolean): { ok: boolean; pinned?: boolean; id?: string; error?: string };
  backfillTypes(gid: string, opt?: { dryRun?: boolean }): { ok: boolean; changed?: number; error?: string };

  /** 底层 store（需要自己拼存储时用） */
  readonly _store: Store;
}

/**
 * 造一个识海实例。
 *
 * **降级契约**：`enabled:false` 或任何一步抛错 → 一律返回 null/[]，
 * 调用方拿到 null 就走原来的老逻辑，行为与没有识海时完全一致。
 */
export declare function createMind(opts?: MindOptions): Mind;
