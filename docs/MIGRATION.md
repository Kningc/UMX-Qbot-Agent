# Migration record

The plugin was originally developed under `plugins/ai-agent` in the qq-bot
monorepo. On 2026-08-01 that subtree was split into this standalone repository.
The source history was preserved; commit IDs changed because paths outside the
plugin subtree were removed.

| qq-bot commit | standalone commit | change |
|---|---|---|
| `47993b3` | `3b106ad` | Restricted group AI agent |
| `8a85455` | `8af07b2` | Proxied response normalization |
| `9ed4df7` | `221856e` | Safe utility tools |
| `c78dccb` | `13d099d` | Guarded Tavily web search |
| `9bce58d` | `810c51c` | Multi-step search timeout |
| `612ded0` | `1be24cc` | Private-group limit increase |
| `702f1f7` | `f40358f` | User-facing failure classification |
| `08a10f6` | `6f464a6` | QQ Markdown rich replies |

Relevant production releases before the split:

| release | source change |
|---|---|
| `20260731145300-9ed4df7` | Safe utility tools |
| `20260731150557-c78dccb` | Web search |
| `20260731152140-612ded0` | High-limit private-group mode |
| `20260731154200-702f1f7` | Failure classification and 240s/8192-token limits |
| `20260731154739-08a10f6` | QQ native Markdown replies |

No credentials, environment files, production group identifiers, logs,
databases, SSH material, or runtime state were copied into this repository.

