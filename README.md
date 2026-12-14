# UMX-Bot AI Agent 插件

这是 `@umx-bot/plugin-ai-agent` 的独立开发仓库，运行在
[UMX-Bot](https://github.com/Kningc/UMX-Bot) 框架上（插件 API v2）。插件基于 Vercel AI SDK
`ToolLoopAgent` 和 Responses API，面向白名单 QQ 群提供受限 AI 助手，不开放服务器、文件、Shell、
数据库或任意 URL 访问权限。

## 能力与边界

- OpenAI Responses 兼容模型接口，当前生产配置直连 DeepSeek 官方 `https://api.deepseek.com/v1` 的 `deepseek-flash`；请求使用无状态模式，不在模型服务端保存群聊生成记录。
- 当前时间、安全算术、受限 JavaScript、文字统计、Open-Meteo 天气、Tavily 联网搜索和受限公开网页读取。
- 每次 Responses 请求都携带全部已启用工具的 schema（JavaScript 与联网搜索取决于配置），由模型自行选择；工具循环的最后一步禁止再调用工具。
- 受限 JavaScript 在独立 QuickJS/WASM 上下文中执行纯计算和 JSON 数据处理，支持有界 console.log/warn/error 调试输出；模型可根据结果修改代码后再次调用，但每次调用不保留状态。
- QQ 原生 Markdown 输出，并提供纯文本降级。
- 多模态：`@机器人` 或 `/ai` 可附带图片提问，回复带图片的消息时被引用的图片也会一并提供；只发图片不带文字也可以。插件先通过与网页读取相同的受限下载器取回图片（仅公开 HTTPS、校验型 DNS、限制大小与重定向），按文件头确认是 JPEG/PNG/GIF/WebP 后以 base64 交给模型，不把 QQ 图片链接转交给模型服务。每次最多 `maxImagesPerRequest` 张（默认 4），单张不超过 `maxImageBytes`（默认 5 MiB）；读取失败或超出上限的图片会告知模型。图片及其中文字与引用消息一样视为不可信上下文。需要支持图片输入的模型（DeepSeek 官方目前只有 `deepseek-flash`），可用 `enableImageInput: false` 关闭。
- 群内可直接使用 `@机器人 <问题>`，无需添加 `/ai`；单独 `@机器人` 仍显示导航。
- `/ai` 的问题按原文交给模型：带未闭合引号的问题（如 `/ai what's up`）由插件直接接管，不会被宿主当成命令参数格式错误。
- `/acl` 对插件的所有入口生效：停用 `ai-agent`（或其 `ai` 命令）、封禁用户后，`/ai`、`@机器人` 提问和自发回复都不再响应。
- 回复/引用群消息后再询问 AI 时，会自动把被引用文字作为不可信上下文加入问题。
- 每个群可持久化独立 `AGENT.md` 和最多 20 条长期记忆；群规则与记忆会注入该群后续的 @回复。
- 模型可在用户明确表达长期偏好、称呼或群内约定时自主追加短记忆；管理员可随时审计和删除，模型不能修改 `AGENT.md`。
- 本轮只要调用过联网搜索或网页读取，模型提出的记忆写入一律丢弃，防止网页中的注入指令被持久化到后续每次回答。
- 插件为每个白名单群缓存最近 100 条文字消息（图片只记为 `[图片×N]` 标记，不缓存内容）；未 @ 的消息可按配置概率触发快速模型，结合目标消息之前的最近 30 条消息生成简短纯文本调侃。群管理员可用 `/config set ai-agent spontaneousReplyProbability <值>` 为本群调低或关闭（设为 0），但不能超过清单中的值。
- @ 或 `ai` 请求启动时会立即冻结当前 100 条缓存的请求级快照；主模型可按需分页调用 `read_chat_history` 翻阅，模型请求结束后快照即过期。
- 区分超时、模型限流/鉴权、VPN 网络、搜索、QQ 审核与发送错误，并导出插件指标 `qq_bot_plugin_ai_agent_*`：按入口与结果统计的请求数、失败分类、生成耗时、工具调用次数、模型记忆写入和图片读取结果。
- 群聊白名单；私聊和未配置群拒绝使用。
- 每个工具都有固定输入结构，不提供宿主 Shell 或文件访问；QuickJS 不暴露 Node.js、网络、进程、环境变量、模块和定时器，并限制代码、JSON 输入、返回值、内存、栈及执行时间。
- 网页读取仅允许公开 HTTPS 地址，并限制重定向、响应大小、内容类型和超时。DNS 在建立连接时解析并校验，实际连接的正是校验过的 IP，可防 DNS 重绑定；地址黑名单覆盖 IANA 全部特殊用途网段。
- 配置 SOCKS 代理时，网页读取在本机解析域名，代理只收到校验过的 IP（`socks5h` 会被降为 `socks5`）；模型接口仍按原代理方式访问。

## 开发

要求 Node.js 22.13 或更高版本，以及 Corepack/pnpm。Node.js 25 起不再自带 Corepack，可用
`npx pnpm@10.15.1` 代替下文的 `corepack pnpm`。

```bash
corepack pnpm install --frozen-lockfile
corepack pnpm check
```

源码按职责拆分在 `src/` 下：

| 文件 | 职责 |
|---|---|
| `index.ts` | 公开 API 与默认插件导出 |
| `plugin.ts` | 插件声明与装配 |
| `runtime.ts` | 各入口共享的运行时：白名单、会话存储、模型实例、访问控制判断 |
| `ask.ts` | `/ai`、`@机器人` 提问入口与一次提问的完整流程 |
| `spontaneous.ts` | 群消息缓存与自发回复 |
| `admin-commands.ts` / `group-memory.ts` | `/agentmd`、`/memory` 子命令与群规则、记忆存储 |
| `images.ts` | 图片附件识别、受限下载与格式校验、给模型的图片说明 |
| `request-gate.ts` / `settings.ts` / `metrics.ts` | 并发与每日额度、会话设置、插件指标 |
| `responder.ts` | 工具定义、ToolLoopAgent、自发回复模型 |
| `config.ts` / `constants.ts` | 配置 schema、默认提示词与各项上限 |
| `network.ts` / `webpage.ts` | 公网地址校验、校验型 DNS、代理 fetch、网页读取 |
| `sandbox.ts` / `calculator.ts` / `weather.ts` | QuickJS 沙箱、算术解析、天气查询 |
| `group-context.ts` / `chat-history.ts` | 群规则与记忆注入、引用消息、聊天快照 |
| `errors.ts` / `format.ts` | 失败分类、Markdown 输出与降级 |

常用命令：

```bash
corepack pnpm build
corepack pnpm test
corepack pnpm test:watch
corepack pnpm typecheck
corepack pnpm pack:check
corepack pnpm verify:package
```

`pnpm check` 是合并与发布共用的门禁：类型检查、测试、`verify:package`（真实打包后在空白项目里
装上 peer 范围内的 SDK，用 UMX-Bot 测试宿主加载运行）和生产依赖审计。GitHub Actions 在
Node.js 22.13 与 24 上跑同样的步骤，并检查部署脚本（`sh -n`、shellcheck、Node/Python 语法）；
Dependabot 每周提交依赖与 Actions 更新，`@umx-bot/*` 除外，它的版本范围要跟着宿主走。

框架包直接取自 npm：运行时 `@umx-bot/plugin-sdk` 是 peer dependency，由 UMX-Bot
宿主提供；开发时安装同版本的 SDK 和 `@umx-bot/plugin-testkit`。集成测试用
testkit 的真实内核、命令路由、中间件和存储运行插件，只把平台适配器换成内存实现。

## 配置与安装

1. 复制 `.env.example`，把密钥配置到宿主的环境变量中；不要提交 `.env`。
2. 参考 `config.example.json` 设置插件参数。
3. 参考 `examples/plugins.json` 把插件注册到 UMX-Bot 宿主。
4. 运行 `corepack pnpm pack` 生成插件包，再由宿主安装该 tarball。

配置中的 `secrets` 只保存环境变量名，不能写入真实密钥。示例中的群号也是占位符。

群管理员或群主可以在群聊中使用以下命令（中文别名见 `/help agentmd`、`/help memory`）：

```text
/agentmd                 查看本群规则（同 /agentmd show）
/agentmd set 回答时先给结论
/agentmd clear
/memory                  列出本群记忆（同 /memory list）
/memory add 本群项目叫 QBot
/memory delete 1
/memory clear
```

`set` 与 `add` 按原文保存，换行、引号和反斜杠都不改动；含未闭合引号的内容（如
`don't`）由插件直接接管，权限与 `/acl` 规则照常生效。参数错误时回复原因和用法。

## 独立生产部署

插件拥有自己的 release、提交和回滚边界，不需要修改或提交 UMX-Bot 仓库。
生产插件位于 `/home/kningc/apps/qbot-agent`，宿主的共享插件清单只指向稳定入口
`/home/kningc/apps/qbot-agent/current/dist/index.js`。发布时会在服务器上：

1. 确认宿主是 UMX-Bot，且其 `@umx-bot/plugin-sdk` 满足本插件的 peer 版本范围；
2. 独立安装依赖并构建插件；
3. 把插件的 `node_modules/@umx-bot/plugin-sdk` 链接到宿主
   `current/apps/bot/node_modules/@umx-bot/plugin-sdk`，保证插件与宿主共用同一个 SDK 实例
   （宿主按对象身份识别 `CommandArgumentError` 等值）；
4. 用宿主的 `scripts/db-snapshot.mjs` 把数据库快照到 `shared/backups/pre-<id>.sqlite`，
   与 release 一起按保留数清理；
5. 原子切换 `current`，重启宿主并检查健康状态。

失败会恢复插件软链和共享清单，但不会自动恢复数据库：插件不迁移数据库结构，恢复只会丢掉
发布后写入的数据；需要时可手动用快照恢复。宿主之后升级 SDK 时，链接会跟随宿主的 `current`，
若跨越了插件支持的版本范围，需要先发布兼容的插件版本。

首次使用时复制本地部署配置（该文件已被 Git 忽略）：

```bash
cp deploy/deploy.env.example .deploy.env
```

填写 SSH、插件根目录和宿主根目录后执行：

```bash
corepack pnpm deploy:production
```

发布脚本要求当前插件仓库工作区干净（未跟踪文件也会阻止发布），并只用本仓库的 `git archive` 生成 release。

## 当前高额度配置

- `reasoningEffort` 已弃用：旧清单中的该字段仍能通过校验，但会被丢弃，不影响请求。
- @ 主回复模型：deepseek-flash
- 自发回复概率：0.05；模型：deepseek-flash
- 输入/输出字符：8000 / 8000
- 最大模型输出：16384 tokens
- 总超时：300 秒
- 单群并发：3；全局并发：4
- 工具循环：6 步
- 受限 JavaScript：启用；300 毫秒；8 MB 堆内存
- 搜索结果：10 条
- 冷却：0
- 每日群额度：0（无限）；启用时按北京时间零点重置

## 历史迁移

本仓库保留了插件从首次实现到 QQ Markdown 输出修复的 8 段过滤 Git 历史。
独立工程骨架、配置样例和固定框架快照在迁移后作为新的仓库级提交维护。
原始提交与过滤提交的对应关系见 `docs/MIGRATION.md`。
