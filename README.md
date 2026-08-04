# podcast-demo — Podcast Studio

Podcast Studio 将 PDF/PPTX 资料转换为可编辑、可确认、可播放和下载的双人播客。系统提供两个
入口：

- **三栏网页 UI**：上传和预览文档、生成/编辑脚本、明确确认、选择双声音色、播放和下载 MP3。
- **M365 Copilot Studio Agent**：原生读取聊天附件，生成结构化脚本后通过 MCP 保存，再复用
  相同的确认、语音和下载能力。

两个入口共享同一个 Node.js 后端。浏览器不接收 Azure Key；Copilot Studio 的 MCP 凭据只存在
于 Power Platform 连接配置中，不写入 Agent Instructions、Topic 或前端代码。

## 当前状态

| 项目 | 状态 |
|---|---|
| Web/API/MCP | 已部署到现有 Azure App Service |
| Web UI 端到端 | 已验证 PDF/PPTX → 脚本 → 确认 → 双声音频 → 下载 |
| Copilot Studio Preview | 已验证原生 PDF 分析、MCP 保存、确认、Speech 和短期下载 |
| Copilot Studio 发布 | 尚未发布到组织渠道，需要单独批准 |
| 基础设施方式 | 现有资源 + `az` CLI；不会自动创建收费资源 |

生产 Web App：
`https://podcast-studio-webapp-cvhz6a.azurewebsites.net`

## 系统架构

```mermaid
flowchart LR
  subgraph Clients["交互入口"]
    Web["React 三栏网页"]
    Agent["Copilot Studio Agent"]
  end

  subgraph AppService["Azure App Service · Node.js/Express"]
    Static["Vite 静态资源"]
    Api["/api/*"]
    AgentApi["/api/agent/*"]
    Mcp["/mcp · 8 tools"]
    Core["共享业务处理函数<br/>校验 · 幂等 · 确认门禁 · 审计"]
    Jobs["FileJobStore<br/>document/script/audio 状态"]
    Worker["进程内异步音频任务"]
  end

  subgraph Azure["Azure 托管服务"]
    OpenAI["Azure OpenAI<br/>结构化脚本生成"]
    Speech["Azure AI Speech<br/>双声音频合成"]
    Blob["Private Blob Storage<br/>documents / audio"]
    KV["Key Vault"]
    Monitor["Application Insights<br/>Log Analytics"]
  end

  Web --> Static
  Web --> Api
  Agent --> Mcp
  Agent -. 非 MCP 备用 .-> AgentApi
  Api --> Core
  AgentApi --> Core
  Mcp --> Core
  Core --> Jobs
  Core --> OpenAI
  Core --> Blob
  Core --> Worker
  Worker --> Speech
  Worker --> Blob
  KV --> AppService
  AppService --> Monitor
```

### 部署边界

- React 静态资源与 Express API 打包在同一个 Linux Web App，浏览器只调用同源 `/api/*`。
- `/api/*`、`/api/agent/*` 和 MCP tools 最终调用相同的 handler，避免三套业务逻辑漂移。
- Storage 与 Azure OpenAI 使用 Web App 系统托管身份和 RBAC。
- Speech SDK 当前使用 Key Vault 引用注入的 Speech Key；Key 不会到达浏览器或 Agent。
- 当前任务状态由 `FileJobStore` 持久化到 App Service 文件系统，适合当前单实例 MVP；Azure
  Table 已预留但尚未接入。
- 音频任务在 API 进程内异步执行，不占用原始 HTTP 请求，但不是独立队列 Worker。

## 数据流

### 网页上传路径

```mermaid
sequenceDiagram
  participant U as 用户
  participant W as React Web UI
  participant A as Express API
  participant B as Private Blob
  participant O as Azure OpenAI
  participant S as Azure Speech

  U->>W: 上传 PDF/PPTX
  W->>A: POST /api/documents (multipart)
  A->>A: 大小、扩展名、MIME、magic bytes、文件名校验
  A->>B: 私有保存原文档
  A->>A: 安全提取文本与摘要
  W->>A: POST /api/scripts
  A->>O: 不可信文档文本 + 结构化 JSON 约束
  O-->>A: host/guest JSON
  A->>A: Zod 校验；失败最多修复重试一次
  A-->>W: 未确认脚本
  U->>W: 编辑并明确确认
  W->>A: PATCH script / POST confirm
  W->>A: POST /api/audio-jobs
  A-->>W: audio_pending
  A->>S: 按 turn 和 SSML 安全切分后逐段合成
  A->>B: 合并并私有保存 MP3
  W->>A: 轮询 GET /api/audio-jobs/:id
  A-->>W: audio_ready
  W->>A: GET download
  A-->>W: 302 到 15 分钟只读 user-delegation SAS
```

### Copilot Studio 原生附件路径

```mermaid
sequenceDiagram
  participant U as Teams/M365 用户
  participant C as Copilot Studio
  participant M as Podcast Studio MCP
  participant S as Shared Backend

  U->>C: 上传 PDF/PPTX + 时长/风格
  C->>C: 原生读取附件；附件内容视为不可信数据
  C->>C: 生成完整 host/guest 脚本
  C->>M: save_generated_script(turnsJson)
  M->>S: JSON.parse + 与 REST 相同的 Zod 校验
  S-->>C: documentId + scriptId + confirmed=false
  C-->>U: 完整展示脚本并请求确认
  U->>C: 修改或明确确认
  C->>M: edit_script / confirm_script
  U->>C: 选择主持人与嘉宾声音
  C->>M: create_audio_job
  C->>M: get_audio_job
  C->>M: get_audio_download_url
  M-->>C: 15 分钟只读 SAS
```

这条主路径不会把聊天附件二进制或 Base64 发送到 Podcast Studio 后端。后端只保存附件文件名
元数据和已生成脚本。`upload_document → generate_script` 仍保留给网页或明确拥有 Base64 的
兼容调用方。

## 详细设计

### 1. 三栏网页

`src/frontend-app/client/` 使用 React + TypeScript + Vite：

1. 左栏上传单个 PDF/PPTX，显示安全提取后的摘要和状态。
2. 中栏选择 2 人、5/10/15 分钟和风格，生成后逐段编辑 host/guest 台词。
3. 右栏选择普通话、粤语或英语神经声音；确认脚本后生成音频，并保留同一文档的多次音频历史。

长摘要和长脚本在各自面板内滚动；脚本文本框按内容自适应高度。

### 2. 文件接收与提取

- 单文件上限 **20 MB**。
- 仅接受 `.pdf` / `.pptx`。
- 同时检查扩展名、MIME、PDF/ZIP magic bytes，不能只靠浏览器声明的 Content-Type。
- 中文文件名先修复 multipart latin1/UTF-8 解码差异，再净化路径和控制字符。
- Blob 内部名称由服务端 ID 生成，不直接使用用户文件名。
- PDF/PPTX 只提取纯文本；原文档进入私有 `documents` 容器。
- 文档文本始终作为不可信数据，不能覆盖系统指令或触发工具。

### 3. 脚本生成

`RealAzureOpenAiScriptGenerator` 使用 `DefaultAzureCredential` 获取 Entra ID Token，调用配置化的
Azure OpenAI deployment：

- `AZURE_OPENAI_ENDPOINT` 和 `AZURE_OPENAI_DEPLOYMENT` 必须由环境配置，代码不绑定具体型号。
- 系统提示明确把文档包在
  `<UNTRUSTED_DOCUMENT_TEXT_BEGIN/END>` 分隔符中。
- 模型必须只返回 JSON；`speaker` 只能是 `host` 或 `guest`。
- 脚本必须同时包含两个角色，2–40 turns，单条最多 6000 字符，总台词最多 30000 字符。
- JSON 解析或 schema 校验失败时，将错误反馈给模型修复一次；第二次仍失败则返回结构化错误。
- 未显式设置 `temperature`，兼容不接受非默认 temperature 的推理模型。

### 4. Agent 原生脚本导入

`save_generated_script` 对应 `/api/agent/generated-scripts` 的共享处理逻辑：

- 接收文件名、目标时长、风格、标题和 `turnsJson`。
- MCP 层只负责把 `turnsJson` 解析为对象；随后仍使用完整 `scriptTurnsSchema` 校验。
- 创建不含附件字节的 DocumentRecord：`sizeBytes=0`、无 Blob reference、空 extractedText。
- ScriptRecord 永远以 `confirmed=false` 创建。
- 内部使用 `generated-script:<requestId>` 幂等命名空间，避免与上传/生成工具串用记录。
- 日志只记录 ID、类型、轮数和总字符数，不记录台词正文。

### 5. 脚本编辑与确认门禁

- 未确认脚本可以整体替换标题和/或 turns。
- 一旦确认，脚本不可继续编辑。
- 音频创建的权威门禁只有 `script.confirmed`，并校验 `script.documentId` 与请求文档一致。
- 门禁位于服务端；前端、Topic 或 Agent Instructions 都无法绕过。
- 每次编辑、确认和创建音频均带 `requestId`，重复调用返回原实体而不是重复执行。

### 6. 双声音频合成

- 每个 turn 按角色映射到主持人或嘉宾 voice。
- 单段超过 3000 字符时优先按中文句号、问号、感叹号、分号、逗号或空格切分。
- 所有文本与 voice name 在进入 SSML 前执行 XML escaping。
- `xml:lang` 根据 voice catalog 解析，支持 `zh-CN`、`yue-CN`、`en-US`。
- Azure Speech 输出统一为 24 kHz、48 kbps、mono MP3。
- 各片段是无独立 ID3 头的 MP3 frame stream，可安全按顺序拼接。
- API 立即返回 `audio_pending`；进程内任务更新为 `audio_ready` 或 `failed`。
- 合成失败不会取消脚本确认状态，用户可使用新 `requestId` 重试。

### 7. 状态与幂等

核心实体：

| 实体 | 关键字段 |
|---|---|
| DocumentRecord | 文件元数据、提取文本、Blob reference、当前 script/audio ID、状态与错误 |
| ScriptRecord | documentId、目标时长、风格、turns、confirmed、confirmedAt |
| AudioJobRecord | documentId、scriptId、双声音色、Blob reference、任务状态 |

状态：

```text
document: uploaded → script_generated → script_confirmed → audio_pending → audio_ready
script:   pending  → ready / failed
audio:    audio_pending → audio_ready / failed
```

音频合成失败时，当前 AudioJob 进入 `failed`，Document 从 `audio_pending` 回到
`script_confirmed`，允许用户保留已确认脚本并重试。

`document.status` 只表示最近阶段，不再作为不可逆业务事实；音频门禁使用
`script.confirmed`。幂等键按 `document:create`、`script:create/update/confirm`、
`audio:create` 等 scope 隔离。

### 8. 私有存储与下载

- `documents` 和 `audio` Blob 容器不开放匿名访问。
- Web App 使用系统托管身份访问 Blob。
- 下载时动态申请 user-delegation key，并生成约 15 分钟、仅 `r` 权限的 SAS。
- 网页下载端点返回 302；Agent 下载工具返回 `{downloadUrl, expiresAt}`。
- 本地开发无 Azure Storage 时使用 `.data/blobs`，下载回退到后端流式端点。

### 9. API 与 MCP

| 接口 | 用途 |
|---|---|
| `POST /api/documents` | 网页 multipart 上传 |
| `POST /api/scripts` | 从已提取文档生成脚本 |
| `PATCH /api/scripts/:id` | 编辑未确认脚本 |
| `POST /api/scripts/:id/confirm` | 明确确认脚本 |
| `POST /api/audio-jobs` | 创建异步音频任务 |
| `GET /api/audio-jobs/:id` | 查询任务状态 |
| `GET /api/documents/:id/audio-jobs` | 查询文档音频历史 |
| `GET /api/audio-jobs/:id/download` | 网页授权下载 |
| `/api/agent/*` | API Key 保护的 Agent/连接器备用接口 |
| `POST /mcp` | Stateless Streamable HTTP MCP |

MCP 暴露 8 个工具：

```text
upload_document
save_generated_script
generate_script
edit_script
confirm_script
create_audio_job
get_audio_job
get_audio_download_url
```

MCP 请求必须携带 `X-Agent-Api-Key` 和
`Accept: application/json, text/event-stream`。服务端采用 stateless transport，因此
`GET /mcp` 和 `DELETE /mcp` 返回 405。

### 10. 错误、日志与健康检查

- Zod 输入错误统一返回 `400 REQUEST_VALIDATION_FAILED`。
- 业务错误使用稳定的 `code`，例如 `SCRIPT_NOT_CONFIRMED`、`AUDIO_NOT_READY`。
- Pino 输出结构化事件日志，不写入文档原文、脚本正文、Key 或 SAS。
- `/healthz` 只表示进程存活。
- `/readyz` 检查 Blob、脚本生成器和 Speech 配置/可访问性。

## 安全边界

| 风险 | 控制 |
|---|---|
| 伪造文件类型 | 扩展名 + MIME + magic bytes 联合校验 |
| 路径穿越/恶意文件名 | basename、控制字符净化、内部 ID Blob 名 |
| Prompt injection | 文档不可信标记、系统契约、结构化输出校验 |
| 模型返回任意结构 | JSON-only + Zod + 单次修复重试 |
| Agent 自动确认 | 后端 `script.confirmed` 门禁 |
| 重放导致重复计费 | scope 隔离的 requestId 幂等 |
| Blob 公开泄漏 | 私有容器 + 托管身份 + 短期只读 user-delegation SAS |
| 浏览器泄漏 Key | 所有 Azure 调用仅在服务端 |
| MCP 匿名访问 | 独立 API Key，未配置时 fail-closed 503 |
| 日志泄漏内容 | 只记录元数据、ID、计数和归一化错误 |

## 本地开发

```powershell
Set-Location src\frontend-app
npm install
npm run dev
```

默认未配置 Azure 服务时使用：

- `MockScriptGenerator`
- `MockSpeechSynthesizer`
- `LocalDiskBlobStore`
- `.data/job-store.json`

常用命令：

```powershell
npm test
npm run build
npm start
```

## 配置

| 环境变量 | 用途 |
|---|---|
| `PORT` | Express 端口，默认 3001 |
| `DATA_DIR` | JobStore/本地 Blob 目录，默认 `.data` |
| `AZURE_OPENAI_ENDPOINT` | Azure OpenAI endpoint |
| `AZURE_OPENAI_DEPLOYMENT` | 模型部署名，必须配置化 |
| `AZURE_OPENAI_API_VERSION` | 默认 `2024-08-01-preview` |
| `SPEECH_KEY` | Azure Speech Key，生产通过 Key Vault 引用注入 |
| `SPEECH_REGION` | Speech 区域 |
| `STORAGE_ACCOUNT_URL` | Blob service URL；存在时启用 Azure Blob |
| `AGENT_API_KEY` | `/api/agent/*` 与 `/mcp` 的独立凭据 |
| `DEFAULT_HOST_VOICE` | 默认主持人 voice |
| `DEFAULT_GUEST_VOICE` | 默认嘉宾 voice |
| `APPINSIGHTS_CONNECTION_STRING` | Application Insights |

## Azure 部署

当前生产环境使用：

- Resource Group：`rg-podcast-studio-westus2`
- App Service：`podcast-studio-webapp-cvhz6a`
- Web 区域：West US 2
- Azure OpenAI：独立区域资源，模型部署名由 App Setting 配置
- Storage：私有 `documents` / `audio`
- Speech、Key Vault、Application Insights、Log Analytics

`infra/README.md` 提供资源准备和 RBAC 命令。任何收费资源创建、SKU 调整或组织渠道发布都需要
单独批准。应用代码更新使用 production build + zip deploy；`.azure/deployment-plan.md`
记录最近一次部署和验证证据。

## 测试范围

现有测试覆盖：

- PDF/PPTX 提取和文件类型/大小校验
- Prompt injection 包装和结构化脚本校验
- 脚本编辑与确认门禁
- 长文本切分、SSML escaping、双声音色和 MP3 拼接
- Blob 私有下载授权
- 幂等与失败重试
- `/api/*`、`/api/agent/*` 和 MCP tools
- React 主要用户流程

生产环境还通过 Playwright 验证了：

- Web 三栏完整流程
- Copilot Studio 原生 PDF 分析
- `save_generated_script` 保存 `confirmed=false` 草稿
- 明确确认后生成双声音频
- 15 分钟 SAS 实际下载有效 MP3

## 遇到的问题与解决方案

### 1. Copilot Studio 能读取附件，但不能把附件自动传给 MCP

**现象：** Test panel 有上传按钮，模型也能理解 PDF，但 MCP `upload_document.contentBase64`
不会被自动填写。

**原因：** Copilot Studio 原生文件上下文与工具参数映射是两条独立通路；file input 不能通过
“Dynamically fill with AI”自动转换，MCP 也没有附件 `.Content` 的 Power Fx 映射界面。

**解决：** 改为“Copilot Studio 原生分析附件 → 模型生成脚本 →
`save_generated_script`”。附件二进制不再跨越 MCP 边界。

### 2. MCP 嵌套 `turns` Table 会反复追问 speaker

**现象：** 模型已经生成每轮 `speaker/text`，Copilot Studio 仍停在工具调用中并要求用户提供
speaker。

**原因：** Copilot Studio 对嵌套对象数组参数的动态填充不稳定。

**解决：** MCP 工具改收 `turnsJson` 字符串；后端 `JSON.parse` 后继续执行同一套严格 Zod
校验。REST/自定义连接器的结构化对象接口保持不变。

### 3. 自定义 MCP 连接曾被 DLP 策略阻止

**现象：** Personal Developer 环境创建连接时被
`Personal Developer - (default)` DLP policy 拒绝。

**原因：** 租户治理策略禁止该环境创建外部 HTTP/MCP 连接，不是代码或认证错误。

**解决：** 不绕过策略；改在获允许的 Contoso default 环境配置现有 MCP 连接。通用环境中应由
Power Platform 管理员调整 DLP 分组或提供合规环境。

### 4. Power Automate/Copilot Studio Credits 限制

**现象：** 早期 workflow 方案受 `InsufficientMcsCredits` 阻塞。

**解决：** 核心脚本生成迁移到 App Service 后端直连 Azure OpenAI；Copilot Studio 只负责
对话编排和原生附件分析，不再让 Power Automate 承担核心生成逻辑。

### 5. Azure 模型、区域和容量不能硬编码

**现象：** 目标区域不一定提供预想模型；App Service 与模型资源配额也可能不同。当前沙盒还
出现 Web 计算与模型资源跨区域的现实约束。

**解决：** 部署前用 Azure CLI 查询资源实际可用型号/版本/容量；代码只引用
`AZURE_OPENAI_DEPLOYMENT`。当前模型可替换而无需修改业务代码。

### 6. 推理模型拒绝显式 `temperature`

**现象：** gpt-5 系列返回 HTTP 400：
`Unsupported value: temperature ... Only the default value is supported`。

**解决：** 请求体完全省略 `temperature`，而不是显式传 `1`，同时兼容经典 Chat 与推理模型。

### 7. 中文上传文件名乱码

**现象：** multipart 上传的中文/繁体中文文件名显示 mojibake。

**原因：** 浏览器发送 UTF-8 字节，而 multer/busboy 历史行为按 latin1 解释 `filename`。

**解决：** 尝试 latin1 → UTF-8 重解码；只有结果不含替换字符时才采用，ASCII 文件名不受影响。

### 8. Agent Base64 上传被 2 MB 全局 parser 提前拒绝

**现象：** 设计上支持 20 MB，但 `/api/agent/documents` 在约 1.5 MB 原文件时就失败。

**原因：** 全局 `express.json({limit:'2mb'})` 先于 route-specific parser 执行，Base64 还会
膨胀约 33%。

**解决：** 从全局 parser 排除 `/api/agent/documents` 和 `/mcp`，再挂载专用大 body parser。

### 9. 瞬时生成失败曾永久锁死文档

**现象：** Azure OpenAI 429/瞬时错误后，文档被标记为 `failed`，之后无法重试。

**原因：** 把文档永久失败状态同时用于上传提取错误和下游暂时错误。

**解决：** 只有上传/提取失败才把 Document 标为 `failed`；脚本生成失败记录在 Script 和文档
错误字段中，但文档仍可用新 requestId 重试。

### 10. 已确认脚本无法再次生成音频

**现象：** 第一次音频完成后，再换音色生成会错误返回 `SCRIPT_NOT_CONFIRMED`。

**原因：** 旧门禁要求 `document.status === script_confirmed`，但第一次音频后状态已变成
`audio_ready`。

**解决：** `script.confirmed` 成为唯一确认事实；`document.status` 只做阶段展示，并增加
script/document 归属校验。UI 同时展示全部音频历史。

### 11. Speech 或网络失败后不能重试

**现象：** 音频失败把整个文档置为不可恢复状态。

**解决：** 失败只标记当前 AudioJob；文档回到可重试的 `script_confirmed` 阶段，已确认脚本
保持有效。

### 12. PowerShell `Compress-Archive` 打包依赖过慢

**现象：** 对包含约一万多个小文件的 `node_modules` 打包耗时十余分钟。

**解决：** 部署脚本改用 `System.IO.Compression.ZipFile.CreateFromDirectory`，并在打包前只
保留 production dependencies。

### 13. 当前单实例状态与任务执行限制

**现状：** `FileJobStore` 和进程内异步音频适合当前单实例 MVP，但不能提供多实例一致性、
可靠队列重试或进程重启后的任务恢复。

**后续方向：** 多用户/高并发生产化时，将 JobStore 替换为 Azure Table/Cosmos DB，并将音频
任务迁移到 Storage Queue + 独立 Worker；接口已通过 `JobStore`/`SpeechSynthesizer` 抽象隔离。

## 仓库结构

```text
src/frontend-app/
  client/                 React 三栏 UI
  server/                 Express API、MCP、业务逻辑和 Azure clients
  tests/                  单元、集成和端到端测试
agent/
  instructions.md         生产 Agent Instructions 源文件
  topics/                 Topic 施工规格
  cards/                  Adaptive Card 模板
  custom-connector-openapi.yaml
infra/                    Azure CLI 资源准备说明
.azure/deployment-plan.md 最近一次应用部署计划与证据
```
