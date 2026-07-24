# Topic: script-review

## 触发方式
- 由 `upload` Topic 中 `extraction-summary` 卡片的 "生成脚本" 按钮触发
  （`Activity.Value.action == "generateScript"`）。
- 由本 Topic 自身 `script-review` 卡片的 "🔁 重新生成" 按钮再次触发（重新生成）。
- 由 `script-review` 卡片的 "💾 保存修改" 按钮触发（走编辑分支，不是重新生成）。

## 前置条件 / 变量
- 依赖 `upload` Topic 设置的 `Global.DocumentId`。
- 会创建/更新：
  - `Global.ScriptId`
  - `Global.ScriptConfirmed`（布尔，默认 false）

## 步骤序列
```yaml
kind: AdaptiveDialog
beginDialog:
  kind: OnRecognizedIntent
  intent: GenerateOrRegenerateScript
  actions:
    - kind: SetVariable
      variable: Local.ScriptRequestId
      value: =Guid()
    - kind: InvokeConnectorAction
      connector: PodcastStudioAgentConnector
      operationId: GenerateScript
      input:
        documentId: =Global.DocumentId
        participantCount: 2
        targetDurationMinutes: =Topic.targetDurationMinutes  # 来自 extraction-summary 卡片的 Input.ChoiceSet
        style: =Topic.style                                   # 来自 extraction-summary 卡片的 Input.Text
        requestId: =Local.ScriptRequestId
      output: Local.ScriptResult
    - kind: Condition
      condition: =Local.ScriptResult.responseCode >= 400
      ifActions:
        # 400 在这里也可能意味着"模型输出未通过 schema 校验，已自动重试一次仍失败"
        # （见 openaiScriptGenerator.ts 的重试逻辑），此时展示统一错误卡片并允许用户
        # 点“重试”重新触发本 Topic，而不是把校验失败误当成用户输入问题。
        - kind: BeginDialog
          dialog: error-handling
          input:
            errorCode: =Local.ScriptResult.error.code
            errorMessage: =Local.ScriptResult.error.message
            retryAction: generateScript
        - kind: EndDialog
    - kind: SetVariable
      variable: Global.ScriptId
      value: =Local.ScriptResult.script.id
    - kind: SetVariable
      variable: Global.ScriptConfirmed
      value: false
    # Adaptive Card 无法直接渲染 turns 数组，Topic 侧先把结构化 turns 拼接为
    # 可编辑的多行纯文本（"主持人：...\n嘉宾：...\n"），这是方案三就已确认接受的
    # "整段替换"编辑体验（不做逐句表单编辑）。
    - kind: SetVariable
      variable: Local.ScriptText
      value: =Concat(Local.ScriptResult.script.turns, If(speaker = "host", "主持人：", "嘉宾：") & text & Char(10))
    - kind: SendActivity
      activity:
        attachments:
          - contentType: application/vnd.microsoft.card.adaptive
            content: "@{agent/cards/script-review.json}"
            templateData:
              scriptId: =Global.ScriptId
              documentId: =Global.DocumentId
              title: =Local.ScriptResult.script.title
              scriptText: =Local.ScriptText

---
# 第二个入口：处理 "💾 保存修改" 提交（用户编辑了 scriptText 后重新提交同一张卡片）
kind: AdaptiveDialog
beginDialog:
  kind: OnRecognizedIntent
  intent: EditScript
  condition: =Activity.Value.action = "editScript"
  actions:
    - kind: SetVariable
      variable: Local.EditRequestId
      value: =Guid()
    # 把用户编辑后的多行纯文本再解析回 turns 数组：按行遍历，"主持人：" 前缀映射为
    # speaker=host，"嘉宾：" 前缀映射为 speaker=guest，其余行忽略/提示格式错误。
    # 这一步的具体表达式建议在 Copilot Studio 里用一个 Power Fx 自定义函数或
    # 前置的 Power Automate 子流程完成（Topic YAML 内联复杂字符串解析可读性较差）。
    - kind: InvokeConnectorAction
      connector: PodcastStudioAgentConnector
      operationId: EditScript
      pathParameters:
        id: =Global.ScriptId
      input:
        requestId: =Local.EditRequestId
        turns: =Local.ParsedTurns
      output: Local.EditResult
    - kind: Condition
      condition: =Local.EditResult.responseCode = 409
      ifActions:
        - kind: SendActivity
          activity: "该脚本已确认，无法再修改。如需调整，请重新生成一个新脚本。"
        - kind: EndDialog
    - kind: Condition
      condition: =Local.EditResult.responseCode >= 400
      ifActions:
        - kind: BeginDialog
          dialog: error-handling
          input:
            errorCode: =Local.EditResult.error.code
            errorMessage: =Local.EditResult.error.message
            retryAction: editScript
        - kind: EndDialog
    - kind: SendActivity
      activity: "已保存修改。"
    # 重新展示更新后的卡片，供用户再次确认或继续编辑。

---
# 第三个入口：处理 "✅ 确认脚本" 提交
kind: AdaptiveDialog
beginDialog:
  kind: OnRecognizedIntent
  intent: ConfirmScript
  condition: =Activity.Value.action = "confirmScript"
  actions:
    - kind: SetVariable
      variable: Local.ConfirmRequestId
      value: =Guid()
    - kind: InvokeConnectorAction
      connector: PodcastStudioAgentConnector
      operationId: ConfirmScript
      pathParameters:
        id: =Global.ScriptId
      input:
        requestId: =Local.ConfirmRequestId
      output: Local.ConfirmResult
    - kind: Condition
      condition: =Local.ConfirmResult.responseCode >= 400
      ifActions:
        - kind: BeginDialog
          dialog: error-handling
          input:
            errorCode: =Local.ConfirmResult.error.code
            errorMessage: =Local.ConfirmResult.error.message
            retryAction: confirmScript
        - kind: EndDialog
    - kind: SetVariable
      variable: Global.ScriptConfirmed
      value: true
    - kind: SendActivity
      activity:
        attachments:
          - contentType: application/vnd.microsoft.card.adaptive
            content: "@{agent/cards/voice-and-duration-select.json}"
            templateData:
              documentId: =Global.DocumentId
              scriptId: =Global.ScriptId
```

## 使用的卡片
- `agent/cards/script-review.json`（生成/编辑/重新生成的展示卡）
- `agent/cards/voice-and-duration-select.json`（确认成功后立即展示，供下一个 Topic
  `generate-audio` 使用）
- `agent/cards/error-generic.json`（经由 `error-handling` 子对话展示）

## 后续走向
- 确认成功 → 直接展示声音选择卡片（数据流转到 `generate-audio` Topic，由该卡片的
  "生成音频" 按钮触发）。
- 编辑保存 → 停留在本 Topic，重新展示编辑后的 `script-review` 卡片。
- 重新生成 → 回到本 Topic 顶部的生成分支，产生一个全新的 `Global.ScriptId`。

## 安全/健壮性要点
- **确认门控是硬性的**：`Global.ScriptConfirmed` 只是 Topic 侧的显示状态缓存，真正的
  强制门控在后端——`POST /api/agent/audio-jobs` 会对未调用过 `ConfirmScript` 的脚本
  返回 `403 SCRIPT_NOT_CONFIRMED`，即使 Topic 逻辑有 bug 也不会绕过。
- 脚本生成的 `GenerateScript` 连接器调用内部，文档文本已经在后端被包裹进
  "不可信数据" 分隔符 + 系统提示词（复用 `promptSafety.ts` 的
  `wrapUntrustedDocumentText`），Topic 侧不需要（也不应该）自己再做一层 prompt
  包装，避免两处逻辑不一致。
- `requestId`（`Local.ScriptRequestId`/`Local.EditRequestId`/`Local.ConfirmRequestId`）
  每次生成新的 `Guid()`，防止用户重复点击按钮时重复触发同一操作两次；如果 Copilot
  Studio 因为网络重试导致同一个 Activity 被处理两次，后端会用同一个 requestId 返回
  同一个结果，而不是产生重复的模型调用/计费。
