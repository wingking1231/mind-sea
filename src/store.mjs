// Node.js 同步存储。每个会话独立保存，追加行按 id 合并，状态和批量快照原子替换。
// 自定义适配器在文件不存在时返回 null，读写错误应抛出异常。
import fs from "node:fs";
import path from "node:path";

// ---------------------------------------------------------------------------
//  默认 adapter：node:fs 同步实现（和改造前完全等价）
// ---------------------------------------------------------------------------
export function nodeFsAdapter() {
  return {
    read(file) {
      try { return fs.readFileSync(file, "utf8"); } catch (e) { if (e.code === "ENOENT") return null; throw e; }
    },
    append(file, text) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, text, "utf8");
    },
    /**
     * 原子替换（先写 .tmp 再 rename）。
     * ★ 2026-10-28：Windows Defender 实时扫描会短暂锁住 .tmp，rename 报 EPERM。
     *   加同步重试（最多 6 次，每次等 15ms）躲过扫描窗口。
     */
    replace(file, text) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + ".tmp";
      fs.writeFileSync(tmp, text, "utf8");
      for (let i = 0; i < 6; i++) {
        try {
          fs.renameSync(tmp, file);
          return;
        } catch (e) {
          if (i === 5) {
            try { fs.unlinkSync(tmp); } catch (_) {}
            throw e;
          }
          const until = Date.now() + 15;
          while (Date.now() < until) { /* spin */ }
        }
      }
    },
    unlink(file) {
      try { fs.unlinkSync(file); return true; } catch (e) { return false; }
    },
    listDirs(dir) {
      try {
        return fs.readdirSync(dir, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => d.name);
      } catch (e) { return []; }
    },
  };
}

/** 内存 adapter：不碰磁盘，给测试 / 演练 / 无盘运行时用。 */
export function memoryFsAdapter() {
  const files = new Map();
  return {
    read: (file) => (files.has(file) ? files.get(file) : null),
    append(file, text) { files.set(file, (files.get(file) || "") + text); },
    replace(file, text) { files.set(file, text); },
    unlink: (file) => { files.delete(file); return true; },
    listDirs(dir) {
      const out = new Set();
      for (const f of files.keys()) {
        if (!f.startsWith(dir + path.sep)) continue;
        const rel = f.slice(dir.length + 1);
        if (rel.includes(path.sep)) out.add(rel.split(path.sep)[0]);
      }
      return [...out];
    },
    _files: files,
  };
}

const REQUIRED = ["read", "append", "replace", "unlink", "listDirs"];

/**
 * 把用户传进来的东西规整成一个合法 adapter。
 * - 不传 / 传 "node" → 默认 fs 实现
 * - 传 "memory"      → 内存实现
 * - 传对象且 5 个方法齐 → 原样用
 * - 其它（缺方法 / 类型错）→ **回落默认**，并给一条 log
 *   ★ 回落而不是抛：adapter 配错不该让整个记忆库罢工。
 */
export function resolveAdapter(spec, log) {
  const doLog = typeof log === "function" ? log : () => {};
  if (spec === "memory") return memoryFsAdapter();
  if (!spec || spec === "node" || spec === "fs") return nodeFsAdapter();
  if (typeof spec === "object") {
    const missing = REQUIRED.filter((k) => typeof spec[k] !== "function");
    if (!missing.length) return spec;
    doLog("⚠ fsAdapter 缺少方法 [" + missing.join(", ") + "]，已回落默认 node:fs");
    return nodeFsAdapter();
  }
  doLog("⚠ fsAdapter 类型不认识（" + typeof spec + "），已回落默认 node:fs");
  return nodeFsAdapter();
}

/** 逐行解析 JSONL；坏行（半行、手改坏）直接跳过并计数。 */
function parseJSONL(raw) {
  const rows = [];
  let bad = 0;
  if (!raw) return { rows, bad };
  for (const line of raw.split("\n")) {
    const s = line.trim();
    if (!s) continue;
    try {
      const v = JSON.parse(s);
      if (v && typeof v === "object") rows.push(v);
      else bad++;
    } catch (e) { bad++; }
  }
  return { rows, bad };
}

function appendLine(adapter, file, obj) {
  adapter.append(file, JSON.stringify(obj) + "\n");
}

/** 整表重写。只用于"整体重写"，别在热路径里用。 */
function replaceFile(adapter, file, rows) {
  adapter.replace(file, rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : ""));
}

const SAFE_ID = /^[A-Za-z0-9_.-]{1,64}$/;

/** QQ 号 / 群号 / "console" 都合法；别的一律拒绝，防止 ../ 穿越。 */
export function safeId(v) {
  const s = String(v == null ? "" : v);
  return SAFE_ID.test(s) && !s.endsWith(".") ? s : null;
}

// ---------------------------------------------------------------------------
//  四张表
// ---------------------------------------------------------------------------
export const TABLES = Object.freeze({
  mem: "识海.jsonl",      // 记忆节点（含 S/D/R/E/C/I）
  ev: "证据.jsonl",       // 证据节点：证据 / 观察 / 推断
  belief: "信念.jsonl",   // 六维关系信念（每条一个维度）
  state: "状态.jsonl",    // 心光、心流、计数器等运行时状态（单行覆盖）
});

/**
 * @param {object} opts
 * @param {string} opts.dir     数据根目录，如 process.cwd()
 * @param {string} [opts.sub]   子目录名，默认 "识海"
 * @param {boolean} [opts.persist]  false = 纯内存（测试/演练）
 * @param {number} [opts.compactAt] 单表超过多少行时启动压缩，默认 5000
 * @param {object|string} [opts.fsAdapter] 落盘实现，见文件头契约；默认 node:fs
 * @param {Function} [opts.log]
 */
export function createStore(opts = {}) {
  const root = opts.dir || process.cwd();
  const sub = opts.sub || "识海";
  const persist = opts.persist !== false;
  const compactAt = Math.max(100, Number(opts.compactAt) || 5000);
  const doLog = typeof opts.log === "function" ? opts.log : () => {};
  const fsAdapter = resolveAdapter(opts.fsAdapter, doLog);

  /** @type {Map<string, Map<string, object>>} 表名 -> (id -> 行) */
  const mem = new Map();
  const loaded = new Set();

  function validate(gid, name) {
    if (!safeId(gid) || !Object.hasOwn(TABLES, name)) throw new Error("Invalid session or table");
  }
  function fileOf(gid, name) {
    validate(gid, name);
    return path.join(root, sub, String(gid), TABLES[name]);
  }

  function table(gid, name) {
    const k = gid + "|" + name;
    if (!mem.has(k)) mem.set(k, new Map());
    return mem.get(k);
  }

  /** 首次访问某群某表时从盘上读（懒加载：不想让 100 个群的启动变慢）。 */
  function ensure(gid, name) {
    validate(gid, name);
    const k = gid + "|" + name;
    if (loaded.has(k)) return table(gid, name);
    const t = table(gid, name);
    if (!persist) { loaded.add(k); return t; }
    const file = fileOf(gid, name);
    const raw = fsAdapter.read(file);
    const { rows, bad } = parseJSONL(raw);
    // 避免末尾半行吞掉下一条记录。
    if (raw && !raw.endsWith("\n")) fsAdapter.append(file, "\n");
    loaded.add(k);
    let maxSeq = 0;
    for (const r of rows) {
      if (!r || r.id == null) continue;
      if (!r._del) t.set(String(r.id), r);
      else if (name === "state") { /* 状态表用单行，不删 */ }
      else t.delete(String(r.id));
      maxSeq = Math.max(maxSeq, Number(r.seq) || 0);
    }
    t._seq = maxSeq;
    if (bad) doLog("⚠ 识海[" + gid + "/" + name + "] 跳过 " + bad + " 行坏数据（不影响运行）");
    if (rows.length - t.size >= compactAt) {
      try { replaceFile(fsAdapter, file, [...t.values()]); doLog("🧹 识海[" + gid + "/" + name + "] 已压缩 " + rows.length + " → " + t.size + " 行"); }
      catch (e) { doLog("⚠ 压缩失败（不影响运行）:" + e.message); }
    }
    return t;
  }

  /** 写一行。同 id 后写覆盖先写。 */
  function put(gid, name, row) {
    if (!row || row.id == null) throw new Error("store.put 需要 row.id");
    const t = ensure(gid, name);
    if (name === "state") {
      // ★ 状态表是"单行覆盖"：同一个 id 只允许存在一行。
      //   直接 append 会在盘上堆出无数旧版本（每次观察都写一次），
      //   所以这里改成"内存里换掉 + 整表原子重写"。状态表很小，重写不贵。
      const rec = { ...row, id: String(row.id) };
      t.set(rec.id, rec);
      if (persist) {
        try { replaceFile(fsAdapter, fileOf(gid, name), [...t.values()]); }
        catch (e) { doLog("⚠ 状态写入失败（内存里仍有效）:" + e.message); }
      }
      return rec;
    }
    const seq = Number(t._seq || 0) + 1;
    t._seq = seq;
    const rec = { ...row, id: String(row.id), seq };
    t.set(rec.id, rec);
    if (persist) {
      // 同一 id 的最新记录在加载时覆盖旧版本，批量衰减另走 flush。
      try {
        if (t._retry) flush(gid, name);
        else appendLine(fsAdapter, fileOf(gid, name), rec);
      } catch (e) {
        t._retry = true;
        doLog("⚠ 追加失败，下次写入重试:" + e.message);
      }
    }
    return rec;
  }

  /**
   * 把内存里的改动批量落盘（整表重写一次）。
   * ★ 由上层在"值得的时候"调（定时任务 / 退出 / 一批处理完），不要每行都调。
   */
  function flush(gid, name) {
    if (!persist) return true;
    const t = ensure(gid, name);
    try {
      replaceFile(fsAdapter, fileOf(gid, name), [...t.values()]);
      t._retry = false;
      return true;
    } catch (e) { doLog("⚠ 识海落盘失败:" + e.message); return false; }
  }

  function get(gid, name, id) {
    const t = ensure(gid, name);
    return t.get(String(id)) || null;
  }

  function all(gid, name) { return [...ensure(gid, name).values()]; }

  function size(gid, name) { return ensure(gid, name).size; }

  /** 状态表只有一行（id 固定 STATE_ID），这里给个专门的读。 */
  const STATE_ID = "runtime";
  function getState(gid) { return get(gid, "state", STATE_ID); }
  function putState(gid, obj) {
    return put(gid, "state", { ...obj, id: STATE_ID });
  }

  /** 只在测试/重置里用：把一个群的四张表全清掉。 */
  function wipe(gid) {
    validate(gid, "mem");
    for (const t of Object.keys(TABLES)) {
      const k = gid + "|" + t;
      mem.set(k, new Map());
      loaded.add(k);
      if (persist) { try { fsAdapter.unlink(fileOf(gid, t)); } catch (e) {} }
    }
  }

  /**
   * 全量重写（用于导入 / 迁移 / 手工修复）。
   * 不做隐含 IO 的话就别调 —— 这是个慢操作。
   */
  function rewrite(gid, name) {
    if (!persist) return true;
    try { replaceFile(fsAdapter, fileOf(gid, name), [...ensure(gid, name).values()]); return true; }
    catch (e) { doLog("⚠ 识海重写失败:" + e.message); return false; }
  }

  /** 内存模式下已经出现过的会话（persist=false 时给 listGids 用） */
  function gids() {
    const s = new Set();
    for (const k of mem.keys()) s.add(k.split("|")[0]);
    return [...s];
  }

  return {
    put, get, all, size, getState, putState, wipe, rewrite, ensure, gids, flush,
    STATE_ID, fileOf,
    /** ★ 暴露出去，让 index.mjs 的 listGids 也走同一个 adapter（不然 IO 就有两套实现） */
    fsAdapter,
  };
}
