const fs = require("fs");
let s = fs.readFileSync("README.md", "utf8");
const lines = s.split(/\r?\n/);
const out = [];
for (let i = 0; i < lines.length; i++) {
  const line = lines[i];
  if (line.startsWith("<<<<<<< HEAD")) {
    continue;
  }
  if (line.startsWith("=======")) {
    while (i + 1 < lines.length && !lines[i + 1].startsWith(">>>>>>>")) i++;
    continue;
  }
  if (line.startsWith(">>>>>>>")) continue;
  out.push(line);
}
fs.writeFileSync("README.md", out.join("\n"));
console.log("clean conflicts");
