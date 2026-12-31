// Match MCPB 2.1.2's Unix packer with the reviewed ZIP's timestamp and modes.
// The CLI normally embeds the time of packing, which changes the SHA-256.
import { getAllFilesWithCount, readMcpbIgnorePatterns } from "@anthropic-ai/mcpb";
import { zipSync } from "fflate";
import { writeFileSync } from "node:fs";

const [, , stage, output] = process.argv;
const { files } = getAllFilesWithCount(stage, stage, {}, readMcpbIgnorePatterns(stage));
const entries = {};
for (const [path, file] of Object.entries(files)) {
  const mode = path === "node_modules/which/bin/node-which" ? 0o755 : 0o644;
  entries[path] = [file.data, { os: 3, attrs: mode << 16 }];
}
const mtime = new Date(2026, 11, 31, 20, 8, 2);
writeFileSync(output, zipSync(entries, { level: 9, mtime }), { flag: "wx" });
