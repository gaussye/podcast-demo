# Topic: 生成播客音频 (Generate Audio)

> 承接 `generate-script.md` 中"确认脚本"之后的流程。设计文档，需在 Copilot Studio maker
> 门户中手工搭建对应 Topic。

## 触发条件 (Trigger)
仅由 `generate-script.md` Topic 的"确认脚本"动作续接触发（不对外暴露独立触发短语），携带
`Topic.ScriptTurns`（结构化双人脚本）与 `Topic.EpisodeTitle`。

## 步骤
1. 渲染 `agent/cards/voice-selection-card.json`，让用户选择主持人/嘉宾声音与目标时长
   （默认值见卡片：主持人=云健，嘉宾=晓晓，时长=10 分钟）。
2. 用户提交 (`action = synthesize_audio`) 后：
   a. 计算 `Topic.IdempotencyKey` = `{conversation.Id}-{Topic.ScriptRevision}`
      （`ScriptRevision` 每次"重新生成"或用户整段替换文本时递增，见 `generate-script.md`），
      确保同一份已确认脚本的重复提交（例如用户误触两次"生成音频"）会命中同一个后端任务，
      不会重复触发 Speech 合成。
   b. 调用连接器动作 `SynthesizeEpisode` (`POST /synthesize`)，请求体：
      ```json
      {
        "idempotency_key": "{{Topic.IdempotencyKey}}",
        "turns": {{Topic.ScriptTurns}},
        "host_voice": "{{host_voice}}",
        "guest_voice": "{{guest_voice}}",
        "target_minutes": {{target_minutes}}
      }
      ```
   c. 失败（400，通常是脚本超出时长对应的字符预算，或声音值非法）：渲染
      `agent/cards/error-card.json`（`error_title` = "音频生成参数有误"，`error_detail` =
      连接器返回的 `detail`），回到本 Topic 步骤 1 让用户调整。
   d. 成功：回复一条简短确认消息："🎬 正在生成音频，预计需要几分钟，完成后会在这里通知您。"
      并记录返回的 `job_id` 到 `Topic.JobId`。
3. **异步等待**：使用 Copilot Studio 的"延迟" (Delay) 动作 + 循环，每隔约 15 秒调用一次
   `GetJobStatus` (`GET /jobs/{{Topic.JobId}}`)，直到 `status` 为 `succeeded` 或 `failed`
   （设置一个合理的最大轮询次数上限，例如 40 次 ≈ 10 分钟，超时则提示用户"生成时间较长，
   您可以稍后回复『查询进度』继续查看"，并把 `Topic.JobId` 保留在会话变量里供后续查询）。
4. 轮询结果处理：
   - `succeeded`：渲染 `agent/cards/audio-ready-card.json`，绑定 `episode_title`、
     `estimated_minutes`、`audio_url`（短期 SAS 链接，直接来自后端响应，不做任何缓存/转存）。
   - `failed`：渲染 `agent/cards/error-card.json`（`error_title` = "音频生成失败"，
     `error_detail` = 后端返回的 `error` 字段），提供"重试"（回到步骤 2b，复用同一个
     `IdempotencyKey`——后端会识别为同一任务并可安全重新入队，具体重试语义见
     `src/backend-service/app/jobs.py`）。

## 独立的"查询进度" Topic
关键词："查询进度"、"播客好了吗"。读取会话变量 `Topic.JobId`（如存在）→ 调用
`GetJobStatus` → 按上面第 4 步同样的方式渲染结果；若没有进行中的任务，回复
"目前没有正在生成的播客音频，请先上传文档开始一段新的播客。"

## 幂等性与安全说明
- `idempotency_key` 保证同一次用户确认动作只触发一次 Speech 合成（即使 Topic 因网络重试
  等原因把 `/synthesize` 调用了多次）。
- `audio_url` 是短期 user-delegation SAS 链接（见 `infra/modules/storage.bicep` 与
  `app/storage.py`），从不落盘保存在 Copilot Studio 侧、不做二次分享。
- 全程不在对话中出现任何 Azure 账户密钥/连接字符串/Speech key——用户与 Topic 只看到
  `job_id` 和最终下载链接。
