#!/usr/bin/env node
// Packs the plugin, installs the tarball into a blank project next to the
// SDK version its peer range asks for, and runs it on the UMX-Bot test host.
//
// This is how a host consumes the plugin: the built `dist/` only, the SDK
// resolved from outside the plugin, every runtime dependency declared. The
// argument-error check matters most: the host recognises CommandArgumentError
// by identity, so it fails if the plugin ended up with a second SDK copy.
//
//   node scripts/verify-package.mjs
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";

const root = resolve(import.meta.dirname, "..");
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const sdkRange = manifest.peerDependencies["@umx-bot/plugin-sdk"];
const work = mkdtempSync(join(tmpdir(), "ai-agent-package-"));

const run = (command, args, cwd) =>
  execFileSync(command, args, { cwd, stdio: ["ignore", "pipe", "inherit"] })
    .toString()
    .trim();

try {
  run("npm", ["pack", "--pack-destination", work, "--cache", join(work, ".npm")], root);
  const [tarball] = readdirSync(work).filter((name) => name.endsWith(".tgz"));
  if (!tarball) throw new Error("npm pack produced no tarball");

  const project = join(work, "host");
  mkdirSync(project);
  writeFileSync(
    join(project, "package.json"),
    `${JSON.stringify({ name: "host", private: true, type: "module" }, null, 2)}\n`
  );
  run(
    "npm",
    [
      "install",
      "--no-audit",
      "--no-fund",
      "--cache",
      join(work, ".npm"),
      join(work, tarball),
      `@umx-bot/plugin-sdk@${sdkRange}`,
      `@umx-bot/plugin-testkit@${sdkRange}`
    ],
    project
  );

  writeFileSync(
    join(project, "smoke.mjs"),
    `import assert from "node:assert/strict";
import { createPluginTestHost } from "@umx-bot/plugin-testkit";
import plugin from "${manifest.name}";

assert.equal(plugin.name, "ai-agent");
assert.equal(plugin.version, ${JSON.stringify(manifest.version)});

const host = createPluginTestHost();
await host.load(plugin, {
  config: {
    allowedGroupIds: ["allowed-group"],
    baseURL: "https://llm.example.test/v1",
    apiKey: "test-key",
    spontaneousReplyProbability: 0
  }
});
await host.start();
const text = async (content, options) =>
  (await host.receive(content, options)).map((message) => message.content);

assert.deepEqual(await text("/ai hello", { conversationId: "other-group" }), [
  "当前群未启用 AI 助手。"
]);
const admin = { conversationId: "allowed-group", role: "admin" };
const [argumentError] = await text("/memory delete x", admin);
assert.match(argumentError, /参数 序号 必须是整数/u);
assert.deepEqual(await text("/memory add it's packaged", admin), [
  "已记住（第 1 条）。"
]);
await host.stop();
console.log("packaged plugin loads and runs on the UMX-Bot test host");
`
  );
  process.stdout.write(`${run("node", ["smoke.mjs"], project)}\n`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
