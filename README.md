# podcast-demo — Podcast Studio

将 PPTX/PDF 文档一键转换为双人中文播客音频。用户通过一个自定义网页 UI 上传文档、查看提取
摘要、生成并编辑双人对谈脚本、显式确认后选择主持人/嘉宾中文神经声音生成音频，在线播放并
下载 MP3。浏览器代码中不出现任何 Azure 密钥、终结点或 Power Automate 触发器 URL。

## 架构一览

- **Node.js 全栈应用**（`src/frontend-app/`，Express + TypeScript 后端 + React/Vite 前端，
  托管在 Azure App Service Linux/Node 20，单个 Web App）：
  - 前端静态资源由同一 Express 应用托管，浏览器仅调用同源 `/api/*`。
  - `POST /api/documents`：上传校验（类型/大小/文件名净化）+ PDF/PPTX 安全提取（不可信数据）。
  - `POST /api/scripts`：服务器端调用 workflow（Power Automate 云端流）触发 Copilot Studio
    内置生成式 AI，产出结构化双人脚本 JSON，并做 schema 校验。
  - `PATCH /api/scripts/:id` / `POST /api/scripts/:id/confirm`：脚本编辑与显式确认门控。
  - `POST /api/audio-jobs`：确认后按 turn/SSML 安全切分，调用 Azure AI Speech 两个中文神经
    声音逐段合成，服务端合并为 MP3。
  - `GET /api/audio-jobs/:id` / `GET /api/audio-jobs/:id/download`：任务状态轮询、短期授权下载
    （user-delegation SAS，不公开容器）。
  - 全部密钥（Speech key、workflow 触发器 URL + 共享密钥）只保存在 App Service 应用设置/Key
    Vault 引用中；Storage 访问使用系统托管身份 + RBAC。
- **workflow**（`workflow/`，Power Automate 云端流设计文档 + 导出定义）：仅负责"脚本生成"
  这一步——接收 Node 后端转发的不可信文档文本，调用 Copilot Studio 内置生成式 AI，返回结构化
  JSON。不承担文档解析或音频合成/拼接（Power Automate 无原生二进制处理能力）。
- **基础设施**（`infra/`，轻量 `az` CLI 脚本，非 Bicep/azure-prepare 全流程）：App Service
  Plan/Web App、Azure Storage（Blob 私有容器 + Table 任务状态）、Azure AI Speech、Key Vault、
  Application Insights/Log Analytics。

## 目录结构

```
src/frontend-app/   # Node.js + TypeScript 全栈应用（前端 + /api 后端）+ 测试
workflow/           # Power Automate 云端流设计文档/导出定义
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

`infra/README.md` 中的 `az` CLI 脚本用于准备 Azure 资源（App Service、Storage、Speech、Key
Vault、App Insights）；创建任何计费资源前需单独获得用户批准，不会自动执行。资源就绪后将
Web App 部署为 Node.js 应用（`az webapp deploy` 或 CI/CD），并在 Power Automate/Copilot
Studio maker 门户手工搭建 `workflow/` 中描述的云端流。

> 本项目架构历经多轮调整（最初的三栏网页 UI + Container Apps + Agent Framework + Foundry
> Claude → Copilot Studio Agent/Adaptive Card → 当前的 Node.js 全栈应用 + Power Automate
> workflow）。完整决策记录见本次会话的规划文档；历史架构的代码仍保留在 git 历史中。
