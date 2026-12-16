// 子路径入口：mind-sea/store
// 全部类型都从主入口复用，避免两份定义漂移。
export type { FsAdapter, Store, StoreOptions } from "./index.d.ts";

export declare function nodeFsAdapter(): import("./index.d.ts").FsAdapter;
export declare function memoryFsAdapter(): import("./index.d.ts").FsAdapter & {
  _files: Map<string, string>;
};
export declare function resolveAdapter(
  spec?: import("./index.d.ts").FsAdapter | "node" | "fs" | "memory" | null,
  log?: (msg: string) => void,
): import("./index.d.ts").FsAdapter;
export declare function createStore(
  opts?: import("./index.d.ts").StoreOptions,
): import("./index.d.ts").Store;
export declare function safeId(v: unknown): string | null;

export declare const TABLES: Readonly<{
  mem: "识海.jsonl";
  ev: "证据.jsonl";
  belief: "信念.jsonl";
  state: "状态.jsonl";
}>;
