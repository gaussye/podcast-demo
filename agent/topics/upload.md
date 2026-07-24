# Topic: upload

## 触发方式
- **触发短语**（Trigger phrases，用户在 Teams / M365 Copilot 里说的话）：
  - "帮我做一个播客"
  - "生成播客"
  - "podcast"
  - "上传文档做播客"
  - 也可以配置为 Agent 的默认欢迎 Topic 之一（Conversation start）。
- **附件触发**：当用户在对话中直接上传一个 `.pdf` 或 `.pptx` 附件、且当前没有更具体的
  Topic 匹配时，也应命中本 Topic（在 Copilot Studio 里通过"识别附件"触发条件或者在
  Topic 开头用 Condition 节点判断 `System.Activity.Attachments` 是否非空来实现）。

## 前置条件 / 变量
- 无（这是入口 Topic）。
- 会创建以下 Topic 变量供后续步骤/Topic 使用：
  - `Global.DocumentId`
  - `Global.DocumentRequestId`（客户端生成的幂等键，可用 `System.Conversation.Id` +
    时间戳拼接，或 Copilot Studio 内置的 `Guid()` 表达式）

## 步骤序列（施工图纸，贴近 Copilot Studio YAML 编辑器语法）
```yaml
kind: AdaptiveDialog
beginDialog:
  kind: OnRecognizedIntent
  intent: TriggerUploadTopic
  actions:
    - kind: Condition
      condition: =Not(IsBlank(System.Activity.Attachments))
      elseActions:
        - kind: SendActivity
          activity: |
            请上传 1 个 PDF 或 PPTX 文件（单次仅支持 1 个文档），我会帮你提取内容并生成播客脚本。
        - kind: EndDialog
      ifActions:
        - kind: SetVariable
          variable: Global.DocumentRequestId
          value: =Guid()
        # Power Fx 表达式：取第一个附件、下载其内容字节、Base64 编码。
        # 具体表达式依 Teams 附件类型（file / image）而定，实现时需要在 maker 门户
        # 用 "获取文件内容" 内置动作或 Power Automate 子流程转换，再传给下方连接器。
        - kind: SetVariable
          variable: Local.AttachmentBase64
          value: =Base64(First(System.Activity.Attachments).Content)
        - kind: SetVariable
          variable: Local.AttachmentFileName
          value: =First(System.Activity.Attachments).Name
        # 简单的前置校验：扩展名白名单（后端仍会再做一次权威校验，这里只是提前给出
        # 更友好的错误提示，不能替代后端校验）。
        - kind: Condition
          condition: =Not(Or(EndsWith(Lower(Local.AttachmentFileName), ".pdf"), EndsWith(Lower(Local.AttachmentFileName), ".pptx")))
          ifActions:
            - kind: SendActivity
              activity: "仅支持 .pdf 或 .pptx 文件，请重新上传。"
            - kind: EndDialog
        - kind: InvokeConnectorAction
          connector: PodcastStudioAgentConnector
          operationId: UploadDocument
          input:
            requestId: =Global.DocumentRequestId
            fileName: =Local.AttachmentFileName
            contentBase64: =Local.AttachmentBase64
          output: Local.UploadResult
        - kind: Condition
          condition: =Local.UploadResult.responseCode >= 400
          ifActions:
            - kind: BeginDialog
              dialog: error-handling
              input:
                errorCode: =Local.UploadResult.error.code
                errorMessage: =Local.UploadResult.error.message
                retryAction: uploadDocument
            - kind: EndDialog
        - kind: SetVariable
          variable: Global.DocumentId
          value: =Local.UploadResult.document.id
        - kind: SendActivity
          activity:
            attachments:
              - contentType: application/vnd.microsoft.card.adaptive
                content: "@{agent/cards/extraction-summary.json}" # 绑定字段见下
                templateData:
                  documentId: =Local.UploadResult.document.id
                  originalFileName: =Local.UploadResult.document.originalFileName
                  fileType: =Local.UploadResult.document.fileType
                  textLength: =Local.UploadResult.document.textLength
                  previewText: =Local.UploadResult.document.previewText
```

## 使用的卡片
- `agent/cards/extraction-summary.json`

## 后续走向
- 用户在 `extraction-summary` 卡片里填写目标时长 + 风格并点击"生成脚本"后，
  Adaptive Card 的 `Action.Submit` 会带着 `action: "generateScript"` 触发下一个
  Topic（`script-review`），Copilot Studio 里配置"识别到 Adaptive Card Submit 且
  `Activity.Value.action == "generateScript"`"作为 `script-review` Topic 的触发条件。

## 安全/健壮性要点
- 文件类型/大小的**权威**校验永远在后端 `POST /api/agent/documents`（signature-based，
  不只是扩展名）完成；本 Topic 里的前置扩展名检查只是更快的用户反馈，不能被绕过来
  跳过后端校验。
- `Global.DocumentRequestId` 保证同一次上传意外触发两次 Topic 时不会重复存储/重复计费。
- 上传文件内容本身（`contentBase64`/提取出的文本）不应写入 Copilot Studio 的对话
  变量日志之外的任何持久化位置；后端的审计日志同样不会记录原始文本内容（见
  `agent/README.md` 的安全章节）。
