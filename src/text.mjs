// ============================================================================
//  mind/text.mjs —— 极轻的中文分词/相似度（不引依赖，不快也得快）
// ---------------------------------------------------------------------------
//  为什么不用向量模型：
//    群里一分钟几十条，每来一条就调一次 embedding 既贵又慢，
//    而这套系统对"相似度"的要求其实很低 —— 它只要知道"这跟刚才说的是不是一回事"。
//    真正决定激活度的是 R/S/E 这些状态量，不是相似度的精度。
//
//  ★ 词元规则：汉字按 1-gram + 2-gram 取，英文数字按整词，标点全丢。
//    2-gram 已经足够把"周末去看车"和"看车计划"连起来。
// ============================================================================

const STOP = new Set([
  "的", "了", "是", "在", "我", "你", "他", "她", "它", "们", "啊", "呀", "吧", "呢",
  "吗", "哦", "嗯", "哈", "就", "也", "都", "还", "又", "很", "太", "这", "那", "个",
  "和", "与", "有", "没", "不", "要", "会", "能", "到", "把", "被", "给", "让", "去",
  "来", "说", "看", "对", "着", "过", "得", "地", "一", "二", "三", "上", "下", "中",
]);

const isHan = (ch) => /[\u4e00-\u9fff]/.test(ch);

/**
 * 切成词元集合（去重，便于算重叠率）。
 * @param {string} s
 * @returns {string[]}
 */
export function tokenize(s) {
  const text = String(s || "").toLowerCase();
  const out = new Set();
  // 英文/数字整词
  for (const w of text.match(/[a-z0-9_]{2,}/g) || []) out.add(w);
  // 汉字的 1-gram 与 2-gram
  const runs = text.match(/[\u4e00-\u9fff]+/g) || [];
  for (const run of runs) {
    for (let i = 0; i < run.length; i++) {
      const c = run[i];
      if (!STOP.has(c)) out.add(c);
      if (i + 1 < run.length) out.add(run.slice(i, i + 2));
    }
  }
  return [...out];
}

/** 重叠率（对称）：|A∩B| / |A∪B|，范围 0..1 */
export function overlap(a, b) {
  if (!a || !b || !a.length || !b.length) return 0;
  const setB = b instanceof Set ? b : new Set(b);
  let inter = 0;
  for (const x of a) if (setB.has(x)) inter++;
  const uni = a.length + (setB.size || 0) - inter;
  return uni <= 0 ? 0 : inter / uni;
}

/** 余弦（用词元频次当向量），给需要更细一点的地方用 */
export function cosine(a, b) {
  const fa = freq(a), fb = freq(b);
  let dot = 0, na = 0, nb = 0;
  for (const [k, v] of fa) { na += v * v; const w = fb.get(k); if (w) dot += v * w; }
  for (const v of fb.values()) nb += v * v;
  if (!na || !nb) return 0;
  return dot / Math.sqrt(na * nb);
}

function freq(tokens) {
  const m = new Map();
  for (const t of tokens) m.set(t, (m.get(t) || 0) + 1);
  return m;
}

/** 中文长度（汉字数），判断"是不是敷衍"用 */
export function hanLen(s) {
  return (String(s || "").match(/[\u4e00-\u9fff]/g) || []).length;
}

/** 截断到最多 n 个汉字左右，不动英文词 */
export function ellipsis(s, n = 40) {
  const t = String(s || "");
  return t.length > n ? t.slice(0, n) + "…" : t;
}
