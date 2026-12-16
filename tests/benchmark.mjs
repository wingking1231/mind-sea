import { createMind, memoryFsAdapter } from "mind-sea";
const io = memoryFsAdapter();
let bytes = 0, replacements = 0;
for (const method of ["append","replace"]) {
  const write = io[method];
  io[method] = (file, text) => {
    bytes += Buffer.byteLength(text);
    if (method === "replace") replacements++;
    write(file, text);
  };
}
const mind = createMind({fsAdapter:io});
for (let i=0; i<500; i++) {
  if (!mind.observe("demo",{name:"A", text:"今天的读书笔记 "+i,ts:1700000000000+i*1000})) throw Error("写入失败");
}
console.log({messages:500,bytes,replacements});
