# Topic: download

## 触发方式
- 作为**子对话**被 `generate-audio` Topic 在轮询到 `status = "audio_ready"` 时以
  `BeginDialog` 方式调用（传入 `audioJobId`），不是一个独立的用户可见触发短语。
- 也可以被顶层触发短语直接调用，用于"重新获取下载链接"场景：
  - "重新获取下载链接"
  - "链接过期了"
  - "重新下载"
  这种情况下从 `Global.AudioJobId`（若仍在会话记忆中）取值，而不需要
  `generate-audio` 再跑一遍合成。

## 前置条件 / 变量
- 输入参数：`audioJobId`（子对话调用时传入；顶层触发短语调用时取 `Global.AudioJobId`）。

## 步骤序列
```yaml
kind: AdaptiveDialog
beginDialog:
  kind: OnRecognizedIntent
  intent: GetDownloadLink
  actions:
    - kind: SetVariable
      variable: Local.TargetAudioJobId
      # 子对话调用时使用传入参数；顶层触发短语调用时回退到 Global 变量。
      value: =Coalesce(Dialog.audioJobId, Global.AudioJobId)
    - kind: Condition
      condition: =IsBlank(Local.TargetAudioJobId)
      ifActions:
        - kind: SendActivity
          activity: "还没有找到对应的音频任务，请先完成一次完整的生成流程。"
        - kind: EndDialog
    - kind: InvokeConnectorAction
      connector: PodcastStudioAgentConnector
      operationId: GetAudioDownloadUrl
      pathParameters:
        id: =Local.TargetAudioJobId
      output: Local.DownloadResult
    - kind: Condition
      condition: =Local.DownloadResult.responseCode = 409
      ifActions:
        - kind: SendActivity
          activity: "音频尚未生成完成，请稍候再试。"
        - kind: EndDialog
    - kind: Condition
      condition: =Local.DownloadResult.responseCode >= 400
      ifActions:
        - kind: BeginDialog
          dialog: error-handling
          input:
            errorCode: =Local.DownloadResult.error.code
            errorMessage: =Local.DownloadResult.error.message
            retryAction: getDownloadUrl
        - kind: EndDialog
    - kind: SetVariable
      variable: Local.ExpiresAtDisplay
      # expiresAt 可能为 null（本地/开发回退模式）；这里用条件表达式给出友好文案。
      value: =If(IsBlank(Local.DownloadResult.expiresAt), "（本次链接无固定有效期，仍建议尽快下载）", FormatDateTime(Local.DownloadResult.expiresAt, "HH:mm"))
    - kind: SendActivity
      activity:
        attachments:
          - contentType: application/vnd.microsoft.card.adaptive
            content: "@{agent/cards/download-ready.json}"
            templateData:
              downloadUrl: =Local.DownloadResult.downloadUrl
              expiresAtDisplay: =Local.ExpiresAtDisplay
```

## 使用的卡片
- `agent/cards/download-ready.json`
- `agent/cards/error-generic.json`（经由 `error-handling` 子对话展示）

## 后续走向
- 这是流程的终点 Topic；用户下载完成后对话可以自然结束，或者用户再次说
  "帮我做一个播客" 重新触发 `upload` Topic 开始新一轮。

## 安全/健壮性要点
- 每次调用本 Topic 都会重新调用 `GetAudioDownloadUrl`，生成一个**全新**的短期
  SAS URL（而不是缓存/复用上一次的 URL 文本），这样即使用户等了很久才点下载，
  也总能拿到一个仍然有效的链接，同时旧链接会随着新的 SAS 签发自然失效（同一个
  blob 可以同时存在多个未过期的 SAS，互不影响，安全性不受影响）。
- 下载链接展示给用户的有效期文案（`expiresAtDisplay`）只是提示性文案，真正的
  强制过期由 Azure Storage 的 SAS 签名本身保证——即使 Topic 里的文案计算有误差，
  过期后的 URL 在 Azure 侧依然会被拒绝访问，不构成安全风险。
- 本 Topic 从不直接读取或展示 Storage 账号密钥/连接字符串；`downloadUrl` 就是
  用户唯一能看到的凭据，且是只读、限定单个 blob、限定 15 分钟的最小权限凭据。
