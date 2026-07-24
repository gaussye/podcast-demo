import { useEffect, useMemo, useState } from 'react';
import {
  confirmScript,
  createAudioJob,
  fetchVoices,
  generateScript,
  getAudioJob,
  listAudioJobs,
  saveScriptEdits,
  uploadDocument,
} from './api';
import { AudioJobDto, DocumentDto, ScriptDto, VoiceLocaleOptionDto, VoiceOptionDto } from './types';

function estimateTextareaRows(text: string): number {
  const lineBreaks = (text.match(/\n/g) ?? []).length + 1;
  const wrappedLines = Math.ceil(text.length / 34);
  return Math.min(8, Math.max(2, Math.max(lineBreaks, wrappedLines)));
}

function App() {
  const [voices, setVoices] = useState<VoiceOptionDto[]>([]);
  const [locales, setLocales] = useState<VoiceLocaleOptionDto[]>([]);
  const [voiceLocale, setVoiceLocale] = useState('zh-CN');
  const [defaultHostVoice, setDefaultHostVoice] = useState('zh-CN-XiaoxiaoNeural');
  const [defaultGuestVoice, setDefaultGuestVoice] = useState('zh-CN-YunxiNeural');

  const [document, setDocument] = useState<DocumentDto | null>(null);
  const [script, setScript] = useState<ScriptDto | null>(null);
  const [audioJobs, setAudioJobs] = useState<AudioJobDto[]>([]);

  const [participantCount, setParticipantCount] = useState(2);
  const [targetDurationMinutes, setTargetDurationMinutes] = useState(5);
  const [style, setStyle] = useState('轻松但专业，适合中文知识播客');
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [hostVoice, setHostVoice] = useState(defaultHostVoice);
  const [guestVoice, setGuestVoice] = useState(defaultGuestVoice);

  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [scriptLoading, setScriptLoading] = useState(false);
  const [savingScript, setSavingScript] = useState(false);
  const [confirmingScript, setConfirmingScript] = useState(false);
  const [audioLoading, setAudioLoading] = useState(false);

  const [uploadError, setUploadError] = useState('');
  const [scriptError, setScriptError] = useState('');
  const [audioError, setAudioError] = useState('');
  const [voicesError, setVoicesError] = useState('');

  useEffect(() => {
    void (async () => {
      try {
        const data = await fetchVoices();
        setVoices(data.voices);
        setLocales(data.locales);
        setVoiceLocale(data.defaultLocale);
        setDefaultHostVoice(data.defaultHostVoice);
        setDefaultGuestVoice(data.defaultGuestVoice);
        setHostVoice(data.defaultHostVoice);
        setGuestVoice(data.defaultGuestVoice);
      } catch (error) {
        setVoicesError(error instanceof Error ? error.message : '加载音色失败。');
      }
    })();
  }, []);

  const voicesForLocale = useMemo(
    () => voices.filter((voice) => voice.locale === voiceLocale),
    [voices, voiceLocale],
  );

  function handleVoiceLocaleChange(nextLocale: string) {
    setVoiceLocale(nextLocale);
    const options = voices.filter((voice) => voice.locale === nextLocale);
    const nextHost = options.find((voice) => voice.role === 'host') ?? options[0];
    const nextGuest = options.find((voice) => voice.role === 'guest') ?? options[1] ?? options[0];
    if (nextHost) {
      setHostVoice(nextHost.name);
    }
    if (nextGuest) {
      setGuestVoice(nextGuest.name);
    }
  }

  useEffect(() => {
    const pendingIds = audioJobs.filter((job) => job.status === 'audio_pending').map((job) => job.id);
    if (pendingIds.length === 0) {
      return;
    }

    const timer = window.setInterval(() => {
      void (async () => {
        try {
          const updates = await Promise.all(pendingIds.map((id) => getAudioJob(id)));
          setAudioJobs((current) =>
            current.map((job) => updates.find((updated) => updated.id === job.id) ?? job),
          );
          const failedUpdate = updates.find((updated) => updated.status === 'failed');
          if (failedUpdate) {
            setAudioError(failedUpdate.errorMessage ?? '音频生成失败，请稍后重试。');
          }
        } catch (error) {
          setAudioError(error instanceof Error ? error.message : '读取音频任务状态失败。');
        }
      })();
    }, 2000);

    return () => window.clearInterval(timer);
  }, [audioJobs]);

  async function handleFileSelected(file: File | null) {
    if (!file) {
      return;
    }

    setUploading(true);
    setUploadError('');
    setScriptError('');
    setAudioError('');
    setScript(null);
    setAudioJobs([]);
    setConfirmChecked(false);
    setUploadProgress(0);

    try {
      const uploaded = await uploadDocument(file, setUploadProgress);
      setDocument(uploaded);
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : '上传失败。');
    } finally {
      setUploading(false);
    }
  }

  async function handleGenerateScript() {
    if (!document) {
      setScriptError('请先上传文档。');
      return;
    }

    setScriptLoading(true);
    setScriptError('');
    setAudioError('');
    setAudioJobs([]);
    setConfirmChecked(false);
    try {
      const generated = await generateScript({
        documentId: document.id,
        participantCount,
        targetDurationMinutes,
        style,
      });
      setScript(generated);
      setDocument((current) =>
        current ? { ...current, currentScriptId: generated.id, status: 'script_generated' } : current,
      );
      setHostVoice(generated.hostVoiceHint ?? hostVoice);
      setGuestVoice(generated.guestVoiceHint ?? guestVoice);
    } catch (error) {
      setScriptError(error instanceof Error ? error.message : '脚本生成失败。');
    } finally {
      setScriptLoading(false);
    }
  }

  async function handleSaveScript() {
    if (!script) {
      return;
    }

    setSavingScript(true);
    setScriptError('');
    try {
      const updated = await saveScriptEdits({
        scriptId: script.id,
        title: script.title,
        turns: script.turns,
      });
      setScript(updated);
    } catch (error) {
      setScriptError(error instanceof Error ? error.message : '保存脚本失败。');
    } finally {
      setSavingScript(false);
    }
  }

  async function handleConfirmScript() {
    if (!script) {
      return;
    }
    if (!confirmChecked) {
      setScriptError('请先勾选“我已确认脚本内容”。');
      return;
    }
    if (!window.confirm('确认后才允许生成音频。确认后脚本将不可再编辑，是否继续？')) {
      return;
    }

    setConfirmingScript(true);
    setScriptError('');
    try {
      const confirmed = await confirmScript(script.id);
      setScript(confirmed);
      setDocument((current) =>
        current ? { ...current, status: 'script_confirmed', currentScriptId: confirmed.id } : current,
      );
    } catch (error) {
      setScriptError(error instanceof Error ? error.message : '确认脚本失败。');
    } finally {
      setConfirmingScript(false);
    }
  }

  async function handleGenerateAudio() {
    if (!document || !script) {
      setAudioError('请先上传文档并生成脚本。');
      return;
    }

    setAudioLoading(true);
    setAudioError('');
    try {
      const created = await createAudioJob({
        documentId: document.id,
        scriptId: script.id,
        hostVoice,
        guestVoice,
      });
      // Re-fetch the full history from the server (rather than only prepending the new job
      // locally) so the list stays authoritative even if this job was reused via idempotency.
      const history = await listAudioJobs(document.id);
      setAudioJobs(history.length > 0 ? history : [created]);
      setDocument((current) =>
        current ? { ...current, status: created.status, currentAudioJobId: created.id } : current,
      );
    } catch (error) {
      setAudioError(error instanceof Error ? error.message : '音频生成失败。');
    } finally {
      setAudioLoading(false);
    }
  }

  return (
    <div className="page">
      <header className="header">
        <div>
          <p className="eyebrow">Podcast Studio</p>
          <h1>文档转双人播客</h1>
          <p className="subtitle">
            上传 PPTX / PDF → 生成双人脚本 → 明确确认 → 选择普通话 / 粤语 / 英语神经音色 → 合成并下载音频
          </p>
        </div>
      </header>

      <main className="layout">
        <div className="layout-left">
        <section className="panel">
          <div className="panel-header">
            <h2>1. 上传文档</h2>
            <span className="tag">PDF / PPTX</span>
          </div>
          <label
            className="dropzone"
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault();
              const file = event.dataTransfer.files?.[0] ?? null;
              void handleFileSelected(file);
            }}
          >
            <input
              type="file"
              accept=".pdf,.pptx,application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation"
              onChange={(event) => void handleFileSelected(event.target.files?.[0] ?? null)}
            />
            <strong>点击选择或拖拽上传</strong>
            <span>最大 20MB，仅支持真实 PDF / PPTX。</span>
          </label>
          {uploading && (
            <div className="status-card">
              <strong>上传中</strong>
              <div className="progress-bar">
                <div style={{ width: `${uploadProgress}%` }} />
              </div>
              <span>{uploadProgress}%</span>
            </div>
          )}
          {uploadError && <p className="error-text">{uploadError}</p>}
          {document && (
            <div className="result-card">
              <h3>{document.originalFileName}</h3>
              <p className="meta">
                状态：{document.status} · 类型：{document.fileType.toUpperCase()} · 文本长度：
                {document.textLength}
              </p>
              <div className="scroll-panel preview-scroll">
                <p className="preview-text">{document.previewText || '暂无摘要预览。'}</p>
              </div>
            </div>
          )}
        </section>

        <section className="panel">
          <div className="panel-header">
            <h2>2. 生成与编辑脚本</h2>
            <span className="tag">双人对谈</span>
          </div>
          <div className="form-grid">
            <label>
              参与人数（MVP 固定为 2）
              <input
                type="number"
                min={2}
                max={2}
                value={participantCount}
                onChange={(event) => setParticipantCount(Number(event.target.value))}
              />
            </label>
            <label>
              目标时长
              <select
                value={targetDurationMinutes}
                onChange={(event) => setTargetDurationMinutes(Number(event.target.value))}
              >
                <option value={5}>5 分钟</option>
                <option value={10}>10 分钟</option>
                <option value={15}>15 分钟</option>
              </select>
            </label>
          </div>
          <label>
            风格 / 语气
            <input value={style} onChange={(event) => setStyle(event.target.value)} />
          </label>
          <div className="button-row">
            <button type="button" onClick={handleGenerateScript} disabled={!document || scriptLoading}>
              {scriptLoading ? '生成中...' : script ? '重新生成' : '生成脚本'}
            </button>
            {script && !script.confirmed && (
              <button type="button" className="secondary" onClick={handleSaveScript} disabled={savingScript}>
                {savingScript ? '保存中...' : '保存修改'}
              </button>
            )}
          </div>
          {scriptError && <p className="error-text">{scriptError}</p>}
          {script && (
            <div className="result-card">
              <label>
                节目标题
                <input
                  value={script.title}
                  disabled={script.confirmed}
                  onChange={(event) =>
                    setScript((current) => (current ? { ...current, title: event.target.value } : current))
                  }
                />
              </label>
              <div className="scroll-panel script-list">
                {script.turns.map((turn, index) => (
                  <div key={`${turn.speaker}-${index}`} className="turn-card">
                    <div className="turn-header">
                      <span>{turn.speaker === 'host' ? '主持人' : '嘉宾'}</span>
                      <small>第 {index + 1} 段</small>
                    </div>
                    <textarea
                      rows={estimateTextareaRows(turn.text)}
                      value={turn.text}
                      disabled={script.confirmed}
                      onChange={(event) =>
                        setScript((current) =>
                          current
                            ? {
                                ...current,
                                turns: current.turns.map((item, itemIndex) =>
                                  itemIndex === index ? { ...item, text: event.target.value } : item,
                                ),
                              }
                            : current,
                        )
                      }
                    />
                  </div>
                ))}
              </div>
              <div className="confirm-box">
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={confirmChecked}
                    disabled={script.confirmed}
                    onChange={(event) => setConfirmChecked(event.target.checked)}
                  />
                  我已确认脚本内容，确认后才允许生成音频。
                </label>
                <button
                  type="button"
                  className="danger"
                  disabled={script.confirmed || confirmingScript}
                  onClick={handleConfirmScript}
                >
                  {script.confirmed ? '脚本已确认' : confirmingScript ? '确认中...' : '确认脚本'}
                </button>
              </div>
            </div>
          )}
        </section>
        </div>

        <section className="panel panel-right">
          <div className="panel-header">
            <h2>3. 选择音色并生成音频</h2>
            <span className="tag">Azure Speech / Mock</span>
          </div>
          {voicesError && <p className="error-text">{voicesError}</p>}
          <label>
            音频语言
            <select value={voiceLocale} onChange={(event) => handleVoiceLocaleChange(event.target.value)}>
              {locales.map((locale) => (
                <option key={locale.code} value={locale.code}>
                  {locale.label}
                </option>
              ))}
            </select>
          </label>
          <div className="form-grid">
            <label>
              主持人音色
              <select value={hostVoice} onChange={(event) => setHostVoice(event.target.value)}>
                {voicesForLocale.map((voice) => (
                  <option key={voice.name} value={voice.name}>
                    {voice.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              嘉宾音色
              <select value={guestVoice} onChange={(event) => setGuestVoice(event.target.value)}>
                {voicesForLocale.map((voice) => (
                  <option key={voice.name} value={voice.name}>
                    {voice.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <button
            type="button"
            onClick={handleGenerateAudio}
            disabled={!script?.confirmed || audioLoading}
          >
            {audioLoading ? '提交中...' : audioJobs.length > 0 ? '再次生成音频' : '生成音频'}
          </button>
          {audioError && <p className="error-text">{audioError}</p>}
          {script && !script.confirmed && (
            <p className="hint">请先点击“确认脚本”，音频生成按钮才会启用。</p>
          )}
          {script?.confirmed && (
            <p className="hint">脚本已确认后可重复生成音频，例如尝试不同音色；每次生成都会保留历史记录。</p>
          )}
          {audioJobs.length > 0 && (
            <div className="scroll-panel audio-job-list">
              {audioJobs.map((job, index) => {
                const jobSource =
                  job.status === 'audio_ready' && job.downloadUrl ? job.downloadUrl : '';
                return (
                  <div key={job.id} className="result-card">
                    <p className="meta">
                      第 {audioJobs.length - index} 次生成 ·{' '}
                      {job.status === 'audio_pending'
                        ? '音频生成中'
                        : job.status === 'audio_ready'
                          ? '音频已就绪'
                          : '音频生成失败'}
                      {' · '}
                      {job.hostVoice} / {job.guestVoice}
                    </p>
                    {job.status === 'audio_pending' && <p className="hint">系统每 2 秒自动刷新状态。</p>}
                    {job.status === 'failed' && job.errorMessage && (
                      <p className="error-text">{job.errorMessage}</p>
                    )}
                    {job.status === 'audio_ready' && jobSource && (
                      <>
                        <audio controls src={jobSource} className="audio-player" />
                        <a className="download-link" href={jobSource} download={job.downloadFileName}>
                          下载 MP3
                        </a>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

export default App;
