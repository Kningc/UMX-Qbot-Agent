# QQ Bot AI Agent 插件

这是 `@qq-bot/plugin-ai-agent` 的独立开发仓库。插件基于 Vercel AI SDK
`ToolLoopAgent`，面向白名单 QQ 群提供受限 AI 助手，不开放服务器、文件、Shell、
数据库或任意 URL 访问权限。

## 能力与边界

- OpenAI 兼容模型接口，当前生产配置使用 GLM-5.2。
- 当前时间、安全算术、文字统计、Open-Meteo 天气和 Tavily 联网搜索。
- QQ 原生 Markdown 输出，并提供纯文本降级。
- 群内可直接使用 `@机器人 <问题>`，无需添加 `/ai`；单独 `@机器人` 仍显示导航。
- 未 @ 的白名单群消息可按配置概率触发快速模型，结合前 20 条消息生成简短纯文本调侃。
- 区分超时、模型限流/鉴权、VPN 网络、搜索、QQ 审核与发送错误。
- 群聊白名单；私聊和未配置群拒绝使用。
- 每个工具都有固定输入结构，不提供代码执行、文件访问或任意 HTTP 请求工具。

## 开发

要求 Node.js 22 或更高版本，以及 Corepack/pnpm。

```bash
corepack pnpm install --frozen-lockfile
corepack pnpm check
```

常用命令：

```bash
corepack pnpm build
corepack pnpm test
corepack pnpm test:watch
corepack pnpm typecheck
corepack pnpm pack:check
```

`vendor/` 固定了尚未发布到 npm 的 qq-bot SDK/Core 0.5.0 开发快照，因此本仓库
不依赖相邻目录中的 qq-bot 源码即可安装、构建和测试。运行时 SDK 仍是 peer
dependency，由 qq-bot 宿主提供。

## 配置与安装

1. 复制 `.env.example`，把密钥配置到宿主的环境变量中；不要提交 `.env`。
2. 参考 `config.example.json` 设置插件参数。
3. 参考 `examples/plugins.json` 把插件注册到 qq-bot 宿主。
4. 运行 `corepack pnpm pack` 生成插件包，再由宿主安装该 tarball。

配置中的 `secrets` 只保存环境变量名，不能写入真实密钥。示例中的群号也是占位符。

## 当前高额度配置

- 模型推理强度：medium（可配置为 low / medium / high）
- 自发回复概率：0.05；模型：deepseek-v4-flash-ascend1
- 输入/输出字符：8000 / 8000
- 最大模型输出：8192 tokens
- 总超时：240 秒
- 工具循环：6 步
- 搜索结果：10 条
- 冷却：0
- 每日群额度：0（无限）

## 历史迁移

本仓库保留了插件从首次实现到 QQ Markdown 输出修复的 8 段过滤 Git 历史。
独立工程骨架、配置样例和固定框架快照在迁移后作为新的仓库级提交维护。
原始提交与过滤提交的对应关系见 `docs/MIGRATION.md`。
