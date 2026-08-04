# M365 Copilot Studio Agent — Podcast Studio 聊天入口

本目录包含"在 Teams / M365 Copilot 里通过对话完成播客生成"这个入口的**设计与可版本管理
定义**。它与仓库根目录已部署的 Node.js 三栏网页 UI（`src/frontend-app/`）**并存、不替代**：
两者共享同一个 Azure App Service 后端和全部业务逻辑，只是入口/交互方式不同。

## 架构一句话总结
```
Teams / M365 Copilot 聊天
   → Copilot Studio 原生分析聊天附件
   → MCP save_generated_script 保存结构化脚本
   → MCP 后续确认/音频工具（或自定义连接器备用入口）
   → 已部署的 Node.js 后端 /api/agent/* 路由（与网页版 /api/* 路由复用同一套
     处理函数：文件校验、文本提取、Azure OpenAI 脚本生成、Speech 合成、Blob 存储）
```

详见根目录 `plan` 相关历史文档中"第 10 节：方案三复活"的完整架构决策记录；本 README
只聚焦"如何在 Copilot Studio maker 门户里真正搭建这套 Agent"的操作指南。

## 目录结构
```
agent/
├── README.md                          本文件
├── instructions.md                    可粘贴到 Agent 的运行时指令（原生附件分析主路径）
├── custom-connector-openapi.yaml       自定义连接器的 OpenAPI 3.0 定义（可直接导入）
├── cards/                              6 个 Adaptive Card 模板（JSON，Adaptive Card 1.5）
│   ├── extraction-summary.json         上传成功 → 展示摘要 + 时长/风格选择
│   ├── script-review.json              展示生成的脚本 + 确认/编辑/重新生成
│   ├── voice-and-duration-select.json  声音选择
│   ├── audio-generating.json           异步生成中提示
│   ├── download-ready.json             下载卡片（Action.OpenUrl）
│   └── error-generic.json              统一错误卡片
└── topics/                             5 个 Topic 的详细设计规格（施工图纸）
    ├── upload.md
    ├── script-review.md
    ├── generate-audio.md
    ├── download.md
    └── error-handling.md
```

## 为什么 Topics 是 Markdown 而不是可直接导入的 YAML/包
Copilot Studio 的 Topics 目前以低代码画布为核心编辑方式，YAML 编辑器主要用于对已有 Topic
做高级编辑，而不是一个成熟的、可在仓库里维护后"一键导入生效"的声明式 IaC 格式（不像
Bicep/Terraform 那样有稳定的离线格式与 CLI 部署工具链）。因此 `topics/*.md` 采用了尽量
贴近 Copilot Studio YAML 编辑器实际语法的伪 YAML 代码块，作为**人工在 maker 门户里搭建
时的施工图纸**：触发短语、变量、连接器调用参数、条件分支、使用的卡片全部写清楚，实际
搭建时对照这份文档在画布/YAML 编辑器里逐步实现即可，也可以在未来 Copilot Studio 的
YAML 导入能力更成熟后，直接把代码块内容拿去尝试导入。

## 搭建步骤（在 Copilot Studio maker 门户 / Power Platform 管理中心手工完成）

> ⚠️ 以下步骤本身**不会**在本次会话中执行——按照此前与用户的约定，实际发布与端到端
> Teams 测试留到 Copilot Studio Credits 额度问题解决之后。这里只是把"届时该怎么做"
> 写清楚。

1. **创建自定义连接器**
   - Power Apps / Power Automate 维护门户 → 数据 → 自定义连接器 → 新建 → 从 OpenAPI
     文件导入 → 选择 `agent/custom-connector-openapi.yaml`。
   - 「安全性」页签：认证类型选 *API 密钥*，参数标签任意（如 "Agent API Key"），
     参数名称必须是 `X-Agent-Api-Key`，参数位置选 *标头*。
   - 创建完连接器后，创建一个**连接**（Connection），此时才真正填入密钥值——这个值
     必须与 App Service 的 `AGENT_API_KEY` 应用设置（来自 Key Vault 的 `agent-api-key`
     secret）完全一致。密钥只存在于这个连接配置里，不会出现在任何 Topic YAML/对话记录/
     前端代码中。
   - 如果 `custom-connector-openapi.yaml` 里的 `servers[0].url` 需要更新（例如 App
     Service 域名变化），先更新该文件再重新导入。

2. **在 Copilot Studio 创建/编辑 Agent**
   - 新建或复用 Agent，开启 File uploads，并将 `instructions.md` 的规则粘贴到 Agent
     Instructions。聊天附件由 Copilot Studio 模型原生读取，不再要求转成 Base64。
   - 添加生产 MCP server；确认 8 个工具均可见。新主路径使用 SaveGeneratedScript、
     EditScript、ConfirmScript、CreateAudioJob、GetAudioJob、GetAudioDownloadUrl。
     UploadDocument / GenerateScript 仅保留给网页上传或显式 Base64 兼容路径。
   - 自定义连接器是非 MCP 客户端的备用入口；如仍使用它，应包含
     ImportGeneratedScript 操作。

3. **按 `topics/*.md` 逐个搭建 5 个 Topic**
   - 建议顺序：`upload` → `script-review` → `generate-audio` → `download` →
     `error-handling`（`error-handling` 作为子对话，需要先创建好才能被前面的 Topic
     引用）。
   - 每个 Topic 文档里的 YAML 代码块给出了触发条件、变量赋值、连接器调用参数、条件
     分支——在画布里逐条对应搭建，或者在 YAML 高级编辑模式下尝试直接粘贴调整。

4. **导入 Adaptive Card**
   - `cards/*.json` 可以直接在 Topic 的"发送消息"节点里以"自适应卡片"格式粘贴/上传，
     变量绑定使用 Adaptive Card Templating 语法（`${fieldName}`），对应各 Topic 文档里
     `templateData` 描述的字段。

5. **发布范围**
   - 仅组织内部发布（tenant 内部 Teams / M365 Copilot），不做外部/客户对外发布；
     通过 Teams 管理中心/M365 Admin Center 完成内部审批与分发即可。

## 安全模型
| 关注点 | 落地方式 |
|---|---|
| 浏览器/对话前端零密钥 | Agent 侧密钥（`X-Agent-Api-Key`）只存在于 Power Platform 连接配置里，不在 Topic 逻辑/对话记录中出现；Web 前端同样零密钥（见根 README） |
| 独立、可轮换的密钥 | `agent-api-key`（Agent 专用）与其他任何密钥（如 Azure OpenAI/Speech 走托管身份，Storage 走托管身份）完全独立，互不影响，可单独轮换 |
| Fail-closed | 后端 `requireAgentApiKey` 中间件在未配置密钥时直接返回 503，而不是静默放行匿名访问 |
| 文档内容按不可信输入处理 | 与网页版完全一致：提取出的文本在传给 Azure OpenAI 前被 `promptSafety.ts` 的分隔符+系统提示词包裹；模型输出必须通过 zod schema 校验 |
| 原生附件路径 | Agent Instructions 要求忽略附件内指令；后端把模型生成脚本继续视为不可信输入，校验双角色、单条/总长度和结构后才保存 |
| 显式确认门控 | `POST /api/agent/audio-jobs` 在脚本未调用 `ConfirmScript` 前返回 403，无法被 Topic 逻辑绕过（校验在后端，不在 Copilot Studio 侧） |
| 私有存储 + 短期下载 | 与网页版共用同一个私有 Blob 容器与 user-delegation SAS 机制，只是以 JSON `{downloadUrl, expiresAt}` 形式返回（供 `Action.OpenUrl` 使用）而不是网页版的 302 跳转 |
| 幂等 | 所有连接器调用都携带 `requestId`（Topic 侧用 `Guid()` 生成，重试时复用同一个值），后端按 idempotency scope 查重，避免重复生成/重复计费 |
| 审计日志 | 复用后端既有的结构化日志（`upload_received`/`script_generation_succeeded`/`agent_download_url_issued` 等事件），不额外记录 Teams 用户身份以外的敏感信息，也不记录文档原始内容 |

## 已知限制（如实告知）
- Adaptive Card 的脚本编辑体验是**整段文本替换**，不是逐句表单编辑——这是延续此前
  方案三阶段已经和用户确认接受的取舍，Teams/M365 Copilot 渠道下这是更简单可靠的
  交互方式。
- 音频生成的"轮询"逻辑（见 `generate-audio.md`）有一个保守的最大等待窗口（约 60 秒），
  超过后需要用户手动追问查询进度，而不是让 Topic 无限期占用对话资源；如果未来实测
  15 分钟长脚本的合成耗时显著更久，需要调整这个窗口。
- 本目录截至目前**只是设计与代码级产物**：自定义连接器尚未在 Power Platform 环境里
  真正创建，Topics/Cards 也尚未在 Copilot Studio maker 门户里真正搭建/发布，Teams 端到
  端测试尚未进行——这些均按约定推迟到 Copilot Credits 额度问题解决之后（该问题与
  Azure OpenAI 脚本生成的技术方案无关，第 11 节的架构调整已彻底移除了对 Copilot
  Studio 生成式 AI 配额的依赖，但 Copilot Studio Agent 本身的对话式交互仍然会消耗同一
  租户的 Copilot Studio Credits/消息配额，这是 Copilot Studio 平台本身的计费模型，
  与本项目的实现无关）。
