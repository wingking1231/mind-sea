// ============================================================================
//  mind/demo.mjs —— 不联网、不碰 QQ 的演示：直接看这套识海在干什么
//  跑法: node examples/demo.mjs
// ---------------------------------------------------------------------------
//  它做的事：
//    1. 模拟一段真实对话（包括"谢谢你一直陪我"和"今天好热"这种噪音）
//    2. 打印此刻的心光 / 心流 / 被想起来的记忆
//    3. 把时钟往前推 30 天，再看一次 —— 对比"记得什么"的变化
//    4. 打印给模型的完整上下文（这就是要拼进 system 的那段）
// ============================================================================

import { createMind } from "../src/index.mjs";
import { tierOf, countByTier, fmtTierCounts, recall } from "../src/memory.mjs";

const DAY = 86_400_000;
let now = Date.now();
const mind = createMind({ clock: () => now, persist: false, selfName: "小海" });
const g = "demo";
const t0 = Date.now() - 3 * DAY;      // 假装三天前开始聊

const log = (s) => console.log(s);
const rule = (t) => console.log("\n" + "─".repeat(64) + "\n" + t);

rule("① 三天前，他们说了一些话");
const script = [
  ["小雨", "我准备周末去看车", t0],
  ["小雨", "预算大概十万，不知道够不够", t0 + 60_000],
  ["路人甲", "今天好热啊", t0 + 120_000],
  ["小雨", "谢谢你一直陪我聊天，真的很安心", t0 + 180_000],
  ["小雨", "下周可能还要去趟深圳出差", t0 + 240_000],
];
for (const [name, text, ts] of script) {
  mind.observe(g, { name, text, ts });
  log("  " + name + "：" + text);
}

rule("② 现在她收到一句『周末看车那事定了吗』");
const d1 = mind.decide(g, [{ name: "小雨", text: "周末看车那事定了吗？", mentioned: true }]);
log("心光：" + JSON.stringify(d1.light));
log("想起来的 " + d1.memories.length + " 条：");
for (const m of d1.memories) log("  · " + m.text + "   (S" + m.S.toFixed(2) + " R" + m.R.toFixed(2) + " E" + m.E.toFixed(2) + ")");

rule("③ 给她模型的完整上下文");
console.log(d1.prompt);

rule("④ 把时钟推到 30 天后，同一句话再问一次");
now += 30 * DAY;
mind.tick(g);
const d2 = mind.decide(g, [{ name: "小雨", text: "周末看车那事定了吗？", mentioned: true }]);
log("想起来的 " + d2.memories.length + " 条：");
for (const m of d2.memories) log("  · " + m.text + "   (R" + m.R.toFixed(3) + " S" + m.S.toFixed(3) + " D" + m.D.toFixed(3) + ")");
if (!d2.memories.length) log("  （想不起来了 —— 这正是设计意图：细节淡了就不再占意识）");

rule("⑤ 但『谢谢你一直陪我』这种情绪记忆，30 天后还在");
const all = mind.dump(g).memories;
for (const m of all) {
  if (/谢谢|安心/.test(m.text)) log("  · " + m.text + "   E=" + m.E.toFixed(3) + "（情绪残留）");
}

rule("⑥ 她的六维关系");
for (const b of mind.allBeliefs(g)) log("  " + b.dim.padEnd(12) + " " + b.strength.toFixed(2) + "  支撑 " + b.support.length + " 条");

rule("⑦ 热 / 温 / 冷三档：同一批记忆，两种命运");
// ★ 2026-11-02 新增。演示的核心是：**档位看的是"最近被碰过多久"，不是"创建多久"**。
{
  const pool = mind.dump(g).memories;

  log("  现在这批记忆的档位：" + fmtTierCounts(countByTier(pool, now)));
  for (const m of pool.slice(0, 4)) {
    log("    · [" + tierOf(m, now) + "] " + m.text.slice(0, 24));
  }
  // 造一条"三年前的老事"——注意：档位看的是这条记忆自己的时间戳（mark），
  // 不是"它什么时候被写进库"。所以即使刚刚入库，只要 ts 是三年前，它就是冷的。
  const old = mind.observe(g, { name: "小雨", text: "三年前那次海边旅行，你还记得吗", ts: now - 3 * 365 * DAY });
  if (old) {
    log("  一条 ts=三年前的记忆刚入库 → " + tierOf(old, now) + "（档位跟着它自己的时间戳走）");
  }
  // 反过来：recall 一次（= 被想起来一次）会把基准时刻 mark 推到当下 → 立刻回到热档
  if (old) {
    const before = tierOf(old, now);
    recall(old, undefined, now);                             // 这就是"她突然想起三年前那件事"
    log("  那条三年前的冷记忆被想起一次：" + before + " → " + tierOf(old, now) + "（mark 被推到当下）");
  }
  log("  ★ 关键：档位是「距上次被碰过多久」，不是「创建多久」。");
  log("    一条老事只要昨天被提起过（recall 会把 mark 推到当下），它就回到热档 ——");
  log("    这正是视频里那句「她一直在努力记住我们」。");
}

rule("⑧ 『识海』指令会打印什么");
console.log(mind.status(g));
