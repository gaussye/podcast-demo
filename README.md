# podcast-demo — Podcast Studio

将 PPTX/PDF 文档一键转换为双人中文播客音频。用户通过 **Microsoft 365 Copilot / Teams** 中的
一个 Copilot Studio Agent 上传文档、审阅并确认生成的双人对谈脚本、选择主持人/嘉宾中文神经
声音，最终生成并下载 MP3 音频——全程无需自定义网页界面，也不需要在浏览器中输入任何 Azure
密钥或终结点。

## 架构一览

- **交互层**：Copilot Studio Agent（发布到 Teams / M365 Copilot，仅限组织内部），使用内置生成式
  AI 生成结构化双人脚本，用 Adaptive Card 完成"审阅确认→选声音→查看结果"的交互。详见
  [`agent/README.md`](agent/README.md)。
- **后端服务**（`src/backend-service/`，Python + FastAPI，容器化部署到 Azure Container Apps）：
  - `POST /extract`：安全解析用户上传的 PDF/PPTX，返回纯文本（不可信数据，不执行任何指令）。
  - `POST /synthesize`：接收用户确认后的结构化脚本，按 turn/SSML 安全切分并调用 Azure AI
    Speech 生成两个中文神经声音的对话音频，合并为 MP3。
  - `GET /jobs/{job_id}`：异步任务状态查询（幂等、供 Copilot Studio 轮询）。
  - 全部数据面访问使用托管身份 + RBAC，不暴露账户密钥；下载链接为短期 user-delegation SAS。
- **基础设施**（`infra/`，Bicep + Azure Developer CLI）：Container Apps Environment、Container
  App、Azure Container Registry、Storage（Blob 私有容器 + Table 任务状态 + 生命周期清理）、
  Azure AI Speech、Log Analytics/Application Insights。

## 目录结构

```
.azure/deployment-plan.md   # azure-prepare 计划文件（后端服务这部分的部署计划/状态）
agent/                       # Copilot Studio 侧的设计文档、Adaptive Card、自定义连接器定义
infra/                       # Bicep IaC（azd 用）
src/backend-service/         # FastAPI 后端服务 + 单元测试
azure.yaml                   # azd 项目定义
```

## 本地开发

```powershell
cd src/backend-service
python -m venv .venv
.venv\Scripts\pip install -r requirements-dev.txt
.venv\Scripts\python -m pytest tests -v
```

## 部署

使用 Azure Developer CLI：`azd auth login` → `azd up`（会先执行 `azure-validate` 校验）。部署后
需完成 `agent/README.md` 中列出的一次性人工步骤（Entra 应用注册、自定义连接器、Copilot Studio
Agent 搭建与发布）。

> 关于架构从最初"三栏网页 UI + Microsoft Agent Framework + Foundry Claude"演进为当前方案的
> 完整决策记录，见 `.azure/deployment-plan.md` 与本次会话的规划记录。
