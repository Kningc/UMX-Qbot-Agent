# DeepSeek 官方切换准备

当前机器人使用 Responses API，官方支持相同接口，无需更换运行时代码。

- 地址：`https://api.deepseek.com/v1`
- 主回复与自发回复：`deepseek-flash`
- 主插件密钥变量：`DEEPSEEK_API_KEY`
- 主插件直连；其他插件、搜索代理、原有 `AI_AGENT_API_KEY` 保留。

服务器上执行（隐藏输入密钥，不要把密钥作为命令参数）：

```sh
ssh -t ali 'python3 /home/kningc/apps/qbot-agent/shared/prepare-deepseek-official.py'
```

脚本先验证模型权限、Responses 工具调用与工具结果续写（会产生两次极小的付费请求），
全部通过后，将完整候选清单与环境文件写入宿主 shared 下的独立私有目录。
不会修改生效配置、启用停用的插件或重启机器人。
生成的 `.env` 包含密钥，勿上传到仓库或粘贴到聊天。

激活前重新核对候选与当前清单，避免覆盖准备期间的新改动；备份当前清单和环境文件，
在部署锁保护下替换两份文件，使用宿主管理脚本 restart / health 验证。
验证失败时恢复两份备份并重启。最后在 QQ 中确认普通回复、搜索和工具循环。
问道插件仍需单独处理其旧平台密钥问题。

官方文档：https://api-docs.deepseek.com/api/create-response/

## 2026-11-05 双插件迁移验证

主助手与问道共用独立的 `DEEPSEEK_API_KEY`，均使用官方
`https://api.deepseek.com/v1` 与 `deepseek-flash`，两个插件均直连。
旧平台的 `AI_AGENT_API_KEY` 未覆盖。

官方价目表将 `deepseek-flash` 映射为 V4.1 Flash 1017；模型枚举和响应仅返回别名，
不能仅凭响应字段独立证明实际权重版本。

实测 Chat Completions 的 `response_format.type=json_schema` 返回 400，
Responses 的 `text.format.type=json_schema` 返回 200。
问道改为 `@ai-sdk/openai` 的 Responses 适配，保留 `Output.object` 与本地 Zod 校验。
为兼容可选字段，使用 `strictJsonSchema: false`；意图联合 schema 改为等价的 `anyOf`。
SDK 忽略的 reasoningEffort 参数已移除，沿用服务端默认推理行为。

问道隔离候选 release：`/home/kningc/apps/qbot-wendao/releases/20261105142443-deepseek-responses`。
修复补丁保存在 `docs/wendao-deepseek-responses.patch`，包含源码、测试、依赖和锁文件，
后续问道仓库发布前须同步该补丁，否则旧代码再次发布会恢复 Chat 接口。

验证：类型检查和构建通过；原 270 项测试中 269 项直接通过，长模拟测试因服务器上
默认 5 秒时限超时，单独增加至 30 秒后通过；最终 AI 适配测试通过。
虚拟角色的 routeInput、planTurn、narrate 三阶段真实 API 调用与解析均通过，未写玩家存档。

已于 2026-11-05 启用双插件配置并重启，Gateway/OpenAPI 健康检查通过。
首次重启失败后自动回滚成功，第二次切换成功。
成功切换前的回滚备份目录：
`/home/kningc/apps/qq-bot/shared/before-deepseek-20261105143418-bjem3lgo`。
该目录含原环境文件（敏感信息）、原插件清单和原问道 release 路径，不要公开。
