# QQ Bot AI Agent 插件

这是 `@qq-bot/plugin-ai-agent` 的独立开发仓库。插件基于 Vercel AI SDK
`ToolLoopAgent` 和 Responses API，面向白名单 QQ 群提供受限 AI 助手，不开放服务器、文件、Shell、
数据库或任意 URL 访问权限。

## 能力与边界

- OpenAI Responses 兼容模型接口，当前生产配置使用 DeepSeek V4 Flash Ascend；请求使用无状态模式，不在模型服务端保存群聊生成记录。
- 当前时间、安全算术、受限 JavaScript、文字统计、Open-Meteo 天气、Tavily 联网搜索和受限公开网页读取。
- Responses 请求只携带与当前问题相关的业务工具 schema；群聊请求会额外提供当前快照的聊天记录翻阅工具。
- 受限 JavaScript 在独立 QuickJS/WASM 上下文中执行纯计算和 JSON 数据处理，支持有界 console.log/warn/error 调试输出；模型可根据结果修改代码后再次调用，但每次调用不保留状态。
- QQ 原生 Markdown 输出，并提供纯文本降级。
- 群内可直接使用 `@机器人 <问题>`，无需添加 `/ai`；单独 `@机器人` 仍显示导航。
- 回复/引用群消息后再询问 AI 时，会自动把被引用文字作为不可信上下文加入问题。
- 每个群可持久化独立 `AGENT.md` 和最多 20 条长期记忆；群规则与记忆会注入该群后续的 @回复。
- 模型可在用户明确表达长期偏好、称呼或群内约定时自主追加短记忆；管理员可随时审计和删除，模型不能修改 `AGENT.md`。
- 插件为每个白名单群缓存最近 100 条文字消息；未 @ 的消息可按配置概率触发快速模型，结合目标消息之前的最近 30 条消息生成简短纯文本调侃。
- @ 或 `ai` 请求启动时会立即冻结当前 100 条缓存的请求级快照；主模型可按需分页调用 `read_chat_history` 翻阅，模型请求结束后快照即过期。
- 区分超时、模型限流/鉴权、VPN 网络、搜索、QQ 审核与发送错误。
- 群聊白名单；私聊和未配置群拒绝使用。
- 每个工具都有固定输入结构，不提供宿主 Shell 或文件访问；QuickJS 不暴露 Node.js、网络、进程、环境变量、模块和定时器，并限制代码、JSON 输入、返回值、内存、栈及执行时间。
- 网页读取仅允许公开 HTTPS 地址，并限制 DNS、重定向、响应大小、内容类型和超时。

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

群管理员或群主可以使用以下命令：

```text
/agentmd show
/agentmd set 回答时先给结论
/agentmd clear
/memory list
/memory add 本群项目叫 QBot
/memory delete 1
/memory clear
```

## 独立生产部署

插件拥有自己的 release、提交和回滚边界，不需要修改或提交 `qq-bot` 仓库。
生产插件位于 `/home/kningc/apps/qbot-agent`，宿主的共享插件清单只指向稳定入口
`/home/kningc/apps/qbot-agent/current/dist/index.js`。发布时会在服务器独立安装依赖、
构建插件、原子切换 `current`，再重启宿主并检查 Gateway/OpenAPI；失败会恢复插件
软链和共享清单。

首次使用时复制本地部署配置（该文件已被 Git 忽略）：

```bash
cp deploy/deploy.env.example .deploy.env
```

填写 SSH、插件根目录和宿主根目录后执行：

```bash
corepack pnpm deploy:production
```

发布脚本要求当前插件仓库工作区干净，并只用本仓库的 `git archive` 生成 release。

## 当前高额度配置

- 模型推理强度配置保留为 medium 以兼容旧清单；当前 Responses 传输不发送该兼容参数。
- @ 主回复模型：deepseek-v4-flash-ascend
- 自发回复概率：0.05；模型：deepseek-v4-flash-ascend
- 输入/输出字符：8000 / 8000
- 最大模型输出：16384 tokens
- 总超时：300 秒
- 单群并发：3；全局并发：4
- 工具循环：6 步
- 受限 JavaScript：启用；300 毫秒；8 MB 堆内存
- 搜索结果：10 条
- 冷却：0
- 每日群额度：0（无限）

## 历史迁移

本仓库保留了插件从首次实现到 QQ Markdown 输出修复的 8 段过滤 Git 历史。
独立工程骨架、配置样例和固定框架快照在迁移后作为新的仓库级提交维护。
原始提交与过滤提交的对应关系见 `docs/MIGRATION.md`。
