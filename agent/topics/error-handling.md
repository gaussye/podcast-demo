# Topic: error-handling

## 触发方式
- **纯子对话（sub-dialog）**，从不作为顶层用户触发短语暴露。其他 4 个 Topic
  （`upload`、`script-review`、`generate-audio`、`download`）在任意连接器调用返回
  `>= 400` 状态码时，用 `BeginDialog dialog: error-handling` 调用它，传入
  `errorCode`、`errorMessage`、`retryAction`（一个标识符，告诉本 Topic 应该把
  "重试"按钮的提交数据指向哪个 action）。

## 前置条件 / 变量
- 输入参数：`errorCode`（string）、`errorMessage`（string）、`retryAction`（string）、
  可选 `retryData`（附加的重试上下文，例如需要重新携带的 `documentId`/`scriptId`）。

## 步骤序列
```yaml
kind: AdaptiveDialog
beginDialog:
  kind: OnRecognizedIntent
  intent: HandleAgentError
  actions:
    # 把技术性 errorCode 映射为对用户更友好的中文提示；未在映射表里的 code
    # 直接透传后端返回的 errorMessage（后端的 AppError.message 本身已经是
    # 面向用户的中文文案，见 errors.ts），保证即使映射表没跟上新错误码，
    # 用户依然能看到有意义的提示而不是空白。
    - kind: SetVariable
      variable: Local.FriendlyMessage
      value: |
        =Switch(
          errorCode,
          "UPLOAD_EXTENSION_INVALID", "仅支持 PDF 或 PPTX 文件，请重新上传。",
          "UPLOAD_TOO_LARGE", "文件超过 20MB 限制，请压缩或拆分后重试。",
          "AGENT_API_KEY_INVALID", "Agent 尚未正确配置访问密钥，请联系管理员检查连接配置。",
          "AGENT_API_NOT_CONFIGURED", "Agent 功能尚未在后端启用，请联系管理员。",
          "SCRIPT_NOT_CONFIRMED", "脚本尚未确认，请先确认脚本再生成音频。",
          "SCRIPT_ALREADY_CONFIRMED", "脚本已确认，无法再编辑；如需修改，请重新生成一份新脚本。",
          "REQUEST_VALIDATION_FAILED", "提交的内容格式不正确，请检查后重试。",
          errorMessage
        )
    - kind: SendActivity
      activity:
        attachments:
          - contentType: application/vnd.microsoft.card.adaptive
            content: "@{agent/cards/error-generic.json}"
            templateData:
              errorCode: =errorCode
              errorMessage: =Local.FriendlyMessage
              retryAction: =retryAction
              retryData: =retryData
    - kind: EndDialog
```

## 使用的卡片
- `agent/cards/error-generic.json`

## 后续走向
- 用户点击卡片上的"🔁 重试"按钮后，`Activity.Value.action` 会等于原始的
  `retryAction` 值（例如 `"generateScript"`），从而重新命中对应 Topic 的相应分支——
  各 Topic 的 `OnRecognizedIntent condition` 需要同时匹配"新触发"和"重试回退"这两种
  来源，因此建议 condition 只判断 `Activity.Value.action` 字段，不额外判断触发来源。

## 安全/健壮性要点
- 本 Topic **只做展示**，不做任何有副作用的操作（不重新调用连接器、不修改任何
  Global 变量），因此可以被安全地反复调用，不存在"重复触发副作用"的风险。
- 错误提示文案不回显任何请求体原文/文档原始内容，只回显后端结构化的
  `errorCode`/`errorMessage`，避免不可信文档内容通过错误路径被再次展示或"注入"到
  对话上下文里。
- 幂等键（`requestId`）在各上游 Topic 里已经生成好并保留在对应的 `Local.*RequestId`
  变量中，重试时复用同一个 requestId（而不是重新生成一个新的），这样"重试"在语义上
  真正等价于"请求同一个操作，允许后端识别为重复调用并返回同一结果"，而不是变成了一次
  全新的、可能产生额外计费的操作。
