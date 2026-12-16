// ============================================================================
//  mind/接入示例.mjs —— 怎么把识海接进 bot.mjs（照着抄就行，不用改这个文件）
// ---------------------------------------------------------------------------
//  你现在的 bot.mjs 里已经有：
//      memoPush(gid, name, text)      ← 记一条群消息
//      soul.decide(gid, batch)        ← 算出心境，往 system 里注入一段
//
//  接识海只需要在这两个地方各加一行，并且**全部包在 try 里**：
//      1. 收消息时：  mind.observe(gid, { name, text })
//      2. 要回复时：  const m = mind.decide(gid, batch)
//                     if (m && m.prompt) system += "\n\n" + m.prompt
//
//  ★ 三不要：
//   · 不要把 mind.decide 的返回值直接当 system —— 它是一段"记忆与约束"，
//     应该拼在你原本的 persona 之后、历史消息之前。
//   · 不要让 observe 抛出的异常冒到主流程（它内部已经 try 了，但外层也包一下更稳）。
//   · 不要每轮都调 tickAll（那是定时任务，见文末）。
// ============================================================================

import path from "node:path";
import { createMind } from "../src/index.mjs";

/**
 * 推荐用法：在 bot.mjs 顶部创建一次，全局复用。
 *
 * @param {object} cfg config.json 里的 mind 段（可以没有，全用默认）
 * @param {string} here 项目根目录（bot.mjs 里的 HERE）
 */
export function mountMind(cfg = {}, here = process.cwd()) {
  return createMind({
    dir: here,
    sub: cfg.sub || "识海",
    enabled: cfg.enabled !== false,
    persist: cfg.persist !== false,
    selfName: cfg.selfName || "",
    roleDesc: cfg.roleDesc || "",
    maxInject: cfg.maxInject || undefined,
    params: cfg.params || {},
    log: typeof cfg.log === "function" ? cfg.log : (s) => say(s),
    // ★ 可选：要不要让模型帮你抽出"观察 / 推断"（花 token，但更准）
    //   不配的话就只走规则层：情绪词 → 六维关系，够用了。
    extract: cfg.extract ? makeLLMExtractor(cfg.extract) : undefined,
  });
}

/**
 * 用你现有的 callLLM 做一个抽取器。
 * cfg = { callLLM: 你的函数, model: "none" } —— 和 summarizeStale 里一样的调用方式。
 */
export function makeLLMExtractor(cfg) {
  const callLLM = cfg.callLLM;
  return async ({ text, speaker }) => {
    const out = await callLLM([
      {
        role: "system",
        content:
          "把用户说的话整理成『观察』和『推断』两行。\n" +
          "观察：只转述原话，绝对不能出现 喜欢/讨厌/想/觉得/其实/所以/说明 这类判断词。\n" +
          "推断：一句结论 + 0~1 的置信度（不能超过 0.9）。不确定就不给推断。",
      },
      { role: "user", content: speaker + "：" + text },
    ], "none", 0.3, 200);
    return out || null;      // 交给 index.mjs 里的 parseExtract 解析
  };
}

// ---------------------------------------------------------------------------
//  在 bot.mjs 里具体要改的三处
// ---------------------------------------------------------------------------
export const PATCH = `
// ─────────────────────────────────────────────────────────────
// ① 顶部：创建（放在 soul 之后）
import { mountMind } from "./接入示例.mjs";
const mind = mountMind(
  { ...(CFG.mind || {}), selfName: P.botName, roleDesc: roleOf(gid)?.desc || "" },
  HERE
);

// ② 收到消息时（memoPush 旁边）
try { mind.observe(gid, { name: senderName, text: rawMsg }); } catch (e) {}

// ③ 要回复时（拼 system 的地方）
let mindCtx = "";
try {
  const m = mind.decide(gid, batch);
  if (m && m.prompt) mindCtx = m.prompt;
} catch (e) {}

const system = [
  personaText,            // 你原来的
  soulCtx,               // soul.decide 给的
  mindCtx,               // ← 新加：识海给的记忆与约束
  ...history,
].filter(Boolean).join("\\n\\n");

// ④ 健康记录里加一个定时任务（每 10 分钟）
setInterval(() => { try { mind.tickAll(); } catch (e) {} }, 10 * 60 * 1000);

// ⑤ 指令：「识海」/「她记得什么」
if (/^识海$|^她记得什么/.test(text)) {
  reply(mind.status(gid));
}
`;

// ---------------------------------------------------------------------------
//  config.json 里可以加这一段（全部可选）
// ---------------------------------------------------------------------------
export const CONFIG_SAMPLE = {
  mind: {
    enabled: true,
    persist: true,
    selfName: "",          // 留空 = 用 config 里的 botName
    maxInject: 5,          // 一次最多注入几条记忆（别贪多，多了她会啰嗦）
    params: {
      conscious_capacity: 5,
      activation_threshold: 0.30,
      attention_selectivity: 0.68,
      trust_loss_rate: 0.42,
      attachment_decay_rate: 0.08,
    },
    // extract: { callLLM: fn }  // 想更准就打开（会花 token）
  },
};

// 占位，避免 lint 报错（真接的时候删掉这一行）
function say(_s) {}
void path;
