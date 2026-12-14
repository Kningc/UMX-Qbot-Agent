import { chmod, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const [manifestPath, nextSpecifier] = process.argv.slice(2);
if (!manifestPath || !nextSpecifier) {
  throw new Error(
    "usage: node update-plugin-manifest.mjs <manifest> <plugin-entry>"
  );
}

const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
if (!manifest || manifest.schemaVersion !== 1 || !Array.isArray(manifest.plugins)) {
  throw new Error("plugin manifest must use schemaVersion 1");
}

const candidates = manifest.plugins.filter(
  (entry) =>
    entry &&
    typeof entry.specifier === "string" &&
    (entry.specifier === "@umx-bot/plugin-ai-agent" ||
      entry.specifier === "@qq-bot/plugin-ai-agent" ||
      entry.specifier.endsWith("/qbot-agent/current/dist/index.js"))
);
if (candidates.length !== 1) {
  throw new Error(
    `expected exactly one AI agent plugin entry, found ${candidates.length}`
  );
}
candidates[0].specifier = nextSpecifier;
candidates[0].enabled = true;
candidates[0].config = {
  ...candidates[0].config,
  model: "deepseek-flash",
  spontaneousModel: "deepseek-flash",
  maxOutputTokens: 16_384,
  timeoutMs: 300_000
};

const mode = (await stat(manifestPath)).mode;
const temporaryPath = join(
  dirname(manifestPath),
  `.plugins.json.${process.pid}.tmp`
);
await writeFile(temporaryPath, `${JSON.stringify(manifest, null, 2)}\n`, {
  mode
});
await chmod(temporaryPath, mode);
await rename(temporaryPath, manifestPath);
console.log(`AI agent manifest entry -> ${nextSpecifier}`);
