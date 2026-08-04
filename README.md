# podcast-demo — Podcast Studio

将 PPTX/PDF 文档一键转换为双人中文播客音频。用户可以通过两个前端使用同一套后端能力：

- **自定义网页 UI**：上传文档、查看提取摘要、生成并编辑双人对谈脚本、显式确认后选择主持人/
  嘉宾中文神经声音生成音频，在线播放并下载 MP3。
- **M365 Copilot（Teams / M365 Copilot 对话）中的 Agent**（见 `agent/`）：作为额外入口，
  原生读取聊天附件并生成结构化双人脚本，再通过 MCP `save_generated_script` 保存未确认草稿；
  后续确认、语音和下载仍调用同一个 App Service 后端，复用完全相同的业务逻辑。

浏览器代码和 Copilot Studio Agent 定义中都不出现任何 Azure 密钥或终结点。

## 架构一览

- **Node.js 全栈应用**（`src/frontend-app/`，Express + TypeScript 后端 + React/Vite 前端，
  托管在 Azure App Service Linux/Node，单个 Web App）：
  - 前端静态资源由同一 Express 应用托管，浏览器仅调用同源 `/api/*`。
  - `POST /api/documents`：上传校验（类型/大小/文件名净化）+ PDF/PPTX 安全提取（不可信数据）。
  - `POST /api/scripts`：服务器端**直接调用 Azure OpenAI**（托管身份，无密钥；模型部署名
    配置化，不硬编码具体型号），把提取出的文档文本当不可信参考材料传入，产出结构化双人
    脚本 JSON，并做 zod schema 校验（失败自动重试一次，再失败则返回结构化错误）。
  - `PATCH /api/scripts/:id` / `POST /api/scripts/:id/confirm`：脚本编辑与显式确认门控。
  - `POST /api/audio-jobs`：确认后按 turn/SSML 安全切分，调用 Azure AI Speech 两个中文神经
    声音逐段合成，服务端合并为 MP3。
  - `GET /api/audio-jobs/:id` / `GET /api/audio-jobs/:id/download`：任务状态轮询、短期授权下载
    （user-delegation SAS，不公开容器）。
  - `/api/agent/*`：与上面等价的路由，供 M365 Copilot Studio Agent 的自定义连接器调用，
    独立的 `X-Agent-Api-Key` 鉴权，未配置密钥时 fail-closed（503）。
  - `/mcp`：向 Copilot Studio 暴露 8 个工具；其中 `save_generated_script` 接收 Agent 原生分析
    附件后生成的结构化脚本，无需传输附件二进制或 Base64，并始终保存为未确认草稿。
  - 全部密钥（Speech key）只保存在 App Service 应用设置/Key Vault 引用中；Storage 和
    Azure OpenAI 访问均使用系统托管身份 + RBAC，不下发/不存储 API Key。
- **agent/**（M365 Copilot Studio Agent 设计文档 + Adaptive Card / Topic 规格 + 自定义连接器
  OpenAPI）：作为网页 UI 之外的**第二入口**，不替代网页 UI；Agent 本身只是对话壳层，全部
  业务逻辑仍在 App Service 后端执行。
- **基础设施**（`infra/`，轻量 `az` CLI 脚本，非 Bicep/azure-prepare 全流程）：App Service
  Plan/Web App、Azure Storage（Blob 私有容器 + Table 任务状态）、Azure AI Speech、
  Azure OpenAI（脚本生成模型部署）、Key Vault、Application Insights/Log Analytics。

## 目录结构

```
src/frontend-app/   # Node.js + TypeScript 全栈应用（前端 + /api + /api/agent 后端）+ 测试
agent/              # M365 Copilot Studio Agent 设计文档/Adaptive Card/自定义连接器定义
infra/              # az CLI 资源准备脚本 + README（非 Bicep）
```

## 本地开发

```powershell
cd src/frontend-app
npm install
npm run dev
npm test
```

## 部署

`infra/README.md` 中的 `az` CLI 脚本用于准备 Azure 资源（App Service、Storage、Speech、
Azure OpenAI、Key Vault、App Insights）；创建任何计费资源前需单独获得用户批准，不会自动
执行。资源就绪后将 Web App 部署为 Node.js 应用（`az webapp deploy` 或 CI/CD）。M365 Copilot
Agent 的 Topics/Adaptive Card 仍需在 Copilot Studio maker 门户手工搭建，`agent/` 目录下的
文件是对应的施工图纸。

> 本项目架构历经多轮调整：三栏网页 UI + Container Apps + Agent Framework + Foundry Claude
> → Copilot Studio Agent/Adaptive Card（仅对话，未建成）→ Node.js 全栈应用 + Power Automate
> workflow（脚本生成，已建成、已上线，但受 Copilot Studio Credits 额度限制）→ **当前架构**：
> 彻底移除 Power Automate/Copilot Studio workflow 依赖，脚本生成改为后端直连 Azure OpenAI
> （不再受额度限制），并新增 M365 Copilot Studio Agent 作为与网页 UI 并存的第二入口（直接
> 调用同一个后端，不新建独立服务）。完整决策记录见本次会话的规划文档；历史架构的代码仍
> 保留在 git 历史中。
