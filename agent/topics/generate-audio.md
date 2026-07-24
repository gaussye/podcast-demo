# Topic: generate-audio

## 触发方式
- 由 `script-review` Topic 中 `voice-and-duration-select` 卡片的 "生成音频" 按钮触发
  （`Activity.Value.action == "createAudioJob"`）。
- 用户在 `audio-generating` 卡片展示期间说 "进度如何"/"好了吗" 等追问短语（可选增强，
  MVP 可以只依赖固定间隔轮询，不强制支持这个追问）。

## 前置条件 / 变量
- 依赖 `Global.DocumentId`、`Global.ScriptId`、`Global.ScriptConfirmed == true`。
- 会创建/更新：`Global.AudioJobId`。

## 步骤序列
```yaml
kind: AdaptiveDialog
beginDialog:
  kind: OnRecognizedIntent
  intent: CreateAudioJob
  condition: =Activity.Value.action = "createAudioJob"
  actions:
    - kind: SetVariable
      variable: Local.AudioRequestId
      value: =Guid()
    - kind: InvokeConnectorAction
      connector: PodcastStudioAgentConnector
      operationId: CreateAudioJob
      input:
        documentId: =Global.DocumentId
        scriptId: =Global.ScriptId
        hostVoice: =Activity.Value.hostVoice   # Input.ChoiceSet 提交值
        guestVoice: =Activity.Value.guestVoice
        requestId: =Local.AudioRequestId
      output: Local.AudioResult
    - kind: Condition
      # 403 SCRIPT_NOT_CONFIRMED 理论上不应该发生（本 Topic 只能在确认后才可达），
      # 但仍要处理，防止 Global.ScriptConfirmed 缓存状态与后端真实状态不一致时
      # 给用户一个清晰的错误提示而不是静默失败。
      condition: =Local.AudioResult.responseCode >= 400
      ifActions:
        - kind: BeginDialog
          dialog: error-handling
          input:
            errorCode: =Local.AudioResult.error.code
            errorMessage: =Local.AudioResult.error.message
            retryAction: createAudioJob
        - kind: EndDialog
    - kind: SetVariable
      variable: Global.AudioJobId
      value: =Local.AudioResult.audioJob.id
    - kind: SendActivity
      activity:
        attachments:
          - contentType: application/vnd.microsoft.card.adaptive
            content: "@{agent/cards/audio-generating.json}"
            templateData:
              audioJobId: =Global.AudioJobId
    # 轮询循环：每次间隔后调用 GetAudioJob，直到 status 变为 audio_ready 或 failed，
    # 或超过最大尝试次数（例如 20 次 * 3 秒 = 60 秒上限，超时后提示用户稍后用
    # "查询进度" 话术重新触发本循环，而不是无限轮询占用对话资源）。
    - kind: Foreach
      items: =Sequence(20)
      actions:
        - kind: Delay
          duration: PT3S
        - kind: InvokeConnectorAction
          connector: PodcastStudioAgentConnector
          operationId: GetAudioJob
          pathParameters:
            id: =Global.AudioJobId
          output: Local.PollResult
        - kind: Condition
          condition: =Local.PollResult.audioJob.status = "audio_ready"
          ifActions:
            - kind: BeginDialog
              dialog: download
              input:
                audioJobId: =Global.AudioJobId
            - kind: EndDialog # 结束 foreach + 本 Topic，download 子对话接管发送下载卡片
        - kind: Condition
          condition: =Local.PollResult.audioJob.status = "failed"
          ifActions:
            - kind: BeginDialog
              dialog: error-handling
              input:
                errorCode: =Local.PollResult.audioJob.errorCode
                errorMessage: =Local.PollResult.audioJob.errorMessage
                retryAction: createAudioJob
            - kind: EndDialog
    - kind: SendActivity
      activity: >
        音频生成时间比预期更长，暂未完成。请稍后回复"查询进度"，我会重新检查状态。
```

## 使用的卡片
- `agent/cards/audio-generating.json`（提交后立即展示）
- 完成后转交 `download` Topic 展示 `agent/cards/download-ready.json`
- `agent/cards/error-generic.json`（经由 `error-handling` 子对话展示）

## 后续走向
- 成功 → 调用 `download` 子对话（见 `download.md`），由它调用
  `GetAudioDownloadUrl` 并发送下载卡片。
- 失败 → 展示统一错误卡片，"重试"按钮重新触发本 Topic（复用同一个
  `Global.ScriptId`，会用一个新的 `requestId`，因此不会被误判为重复请求）。
- 超时（60 秒内未完成）→ 提示用户稍后手动查询，避免让 Topic 无限期占用对话
  轮询资源；这也是"查询进度"这个追问短语存在的原因（可选增强，见 `download.md`）。

## 安全/健壮性要点
- `hostVoice`/`guestVoice` 的取值必须是 `agent/cards/voice-and-duration-select.json`
  卡片里预置的 Chinese neural voice 名称（`zh-CN-XiaoxiaoNeural` 等），后端
  `createAudioJobRequestSchema` 只做长度/非空校验、不校验具体声音名单是否合法——
  如果传入了 Azure AI Speech 不认识的声音名，会在语音合成阶段失败并落到
  `audio_job.status = 'failed'`，本 Topic 的失败分支会正确捕获并展示错误。
- 音频合成是异步任务，轮询避免了 Topic/连接器的同步 HTTP 超时限制；上限
  60 秒是一个保守估计（当前 mock/真实合成在测试里通常几秒内完成），如果实际
  长脚本（15 分钟目标时长）合成时间显著更长，应调大轮询次数或改为固定间隔更长
  但检查次数不变，而不是无限轮询。
