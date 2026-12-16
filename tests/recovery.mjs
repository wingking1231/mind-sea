import test from "node:test";
import assert from "node:assert/strict";
import { createMind, createStore, memoryFsAdapter, safeId } from "mind-sea";

test("重启后保留召回次数、证据引用和关系变化", () => {
  const fsAdapter = memoryFsAdapter();
  const mind = createMind({fsAdapter});
  const g = "demo";
  mind.observe(g, {text:"谢谢你陪我去深圳出差"});
  mind.observe(g, {text:"有你陪我很安心"});
  const result = mind.decide(g, [{text:"谢谢你陪我去深圳出差"}]);
  assert.ok(result.memories.length);
  const before = mind.dump(g);
  const after = createMind({fsAdapter}).dump(g);
  assert.deepEqual(after.beliefs, before.beliefs);
  assert.ok(after.beliefs.some(b => b.support.length >= 2));
  assert.ok(after.memories.some(m => m.hits > 0));
  for (const m of after.memories) assert.ok(after.evidence.some(e => e.id === m.meta.factId));
});

test("文件末尾半行不会吞掉下一条记录", () => {
  const fsAdapter = memoryFsAdapter();
  const open = () => createStore({fsAdapter});
  const s = open();
  s.put("demo","mem",{id:"a"});
  fsAdapter.append(s.fileOf("demo","mem"), '{"id":');
  open().put("demo","mem",{id:"b"});
  assert.deepEqual(open().all("demo","mem").map(r => r.id), ["a","b"]);
});

test("拒绝非法会话目录名", () => {
  const s = createStore({fsAdapter:"memory"});
  for (const id of [".","..","a/child","a.",""]) {
    assert.equal(safeId(id), null);
    assert.throws(() => s.get(id,"mem","x"));
  }
});

test("同一说话者短时复读去重，支持乱序导入和不同角色", () => {
  const m = createMind({persist:false});
  const event = {text:"你好",ts:100000};
  assert.ok(m.observe("demo",event));
  assert.equal(m.observe("demo",event), null);
  assert.ok(m.observe("demo",{...event,self:true}));
  assert.ok(m.observe("demo",{...event,ts:1000}));
});

test("瞬时追加失败后重试能恢复先前记录", () => {
  const fsAdapter = memoryFsAdapter();
  const append = fsAdapter.append;
  fsAdapter.append = () => { throw Error("simulated"); };
  const s = createStore({fsAdapter});
  s.put("demo","mem",{id:"a"});
  fsAdapter.append = append;
  s.put("demo","mem",{id:"b"});
  assert.equal(createStore({fsAdapter}).size("demo","mem"), 2);
});

test("模拟时钟推进后，召回时间与分档基准保持一致", () => {
  let now = 1700000000000;
  const m = createMind({persist:false, clock: () => now});
  m.observe("demo",{text:"周末去深圳出差"});
  now += 45 * 86400000;
  m.tick("demo");
  assert.equal(m.tierOf(m.dump("demo").memories[0]), "cold");
  const [item] = m.decide("demo",[{text:"周末去深圳出差"}]).memories;
  assert.equal(item.lastHit, now);
  assert.equal(item.markMs, now);
  assert.equal(m.tierOf(item), "hot");
});
