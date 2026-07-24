export type DocumentStatus =
  | 'uploaded'
  | 'script_generated'
  | 'script_confirmed'
  | 'audio_pending'
  | 'audio_ready'
  | 'failed';

export type ScriptStatus = 'pending' | 'ready' | 'failed';
export type AudioJobStatus = 'audio_pending' | 'audio_ready' | 'failed';
export type UploadFileType = 'pdf' | 'pptx';
export type WorkflowMode = 'mock' | 'real';
export type SpeechMode = 'mock' | 'real';
export type StorageMode = 'local' | 'azure';
export type BlobContainer = 'documents' | 'audio';
export type IdempotencyScope =
  | 'document:create'
  | 'script:create'
  | 'script:update'
  | 'script:confirm'
  | 'audio:create';

export interface ScriptTurn {
  speaker: 'host' | 'guest';
  text: string;
}

export interface PodcastScript {
  title: string;
  hostVoiceHint?: string;
  guestVoiceHint?: string;
  turns: ScriptTurn[];
}

// Audio language/accent for Azure Speech neural voices. Kept as a small closed set (rather than
// exposing Azure's entire voice catalog) so the UI stays simple and every option is verified to
// exist in the configured Speech region.
export type VoiceLocale = 'zh-CN' | 'yue-CN' | 'en-US';

export interface VoiceOption {
  name: string;
  label: string;
  role: 'host' | 'guest' | 'either';
  locale: VoiceLocale;
}

export interface VoiceLocaleOption {
  code: VoiceLocale;
  label: string;
}

export interface BlobReference {
  container: BlobContainer;
  blobName: string;
  contentType: string;
  sizeBytes: number;
}

export interface DocumentRecord {
  id: string;
  requestId: string;
  status: DocumentStatus;
  originalFileName: string;
  fileType: UploadFileType;
  sizeBytes: number;
  storage?: BlobReference;
  extractedText: string;
  previewText: string;
  createdAt: string;
  updatedAt: string;
  currentScriptId?: string;
  currentAudioJobId?: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface ScriptRecord extends PodcastScript {
  id: string;
  requestId: string;
  documentId: string;
  participantCount: number;
  targetDurationMinutes: number;
  style: string;
  status: ScriptStatus;
  confirmed: boolean;
  createdAt: string;
  updatedAt: string;
  confirmedAt?: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface AudioJobRecord {
  id: string;
  requestId: string;
  documentId: string;
  scriptId: string;
  status: AudioJobStatus;
  hostVoice: string;
  guestVoice: string;
  audio?: BlobReference;
  downloadFileName: string;
  createdAt: string;
  updatedAt: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface ReadinessCheckResult {
  ok: boolean;
  mode: string;
  details?: string;
}

export interface ScriptGenerationInput {
  documentText: string;
  participantCount: number;
  targetDurationMinutes: number;
  style: string;
  requestId: string;
}

export interface ScriptGenerator {
  readonly mode: WorkflowMode;
  generateScript(input: ScriptGenerationInput): Promise<PodcastScript>;
  checkReadiness(): Promise<ReadinessCheckResult>;
}

export interface SpeechSynthesisInput {
  script: PodcastScript;
  hostVoice: string;
  guestVoice: string;
}

export interface SpeechSynthesizer {
  readonly mode: SpeechMode;
  synthesizeScript(input: SpeechSynthesisInput): Promise<Buffer>;
  checkReadiness(): Promise<ReadinessCheckResult>;
}

export interface BlobStore {
  readonly mode: StorageMode;
  writeBuffer(
    container: BlobContainer,
    blobName: string,
    buffer: Buffer,
    contentType: string,
  ): Promise<BlobReference>;
  readBuffer(reference: BlobReference): Promise<Buffer>;
  getDownloadUrl(reference: BlobReference, downloadFileName: string): Promise<string | null>;
  checkReadiness(): Promise<ReadinessCheckResult>;
}

// Verified present in the configured Speech region (westus2) via the
// `cognitiveservices/voices/list` endpoint before being added here — never add a voice name
// without confirming it actually exists in the deployed region, or synthesis will fail at runtime.
export const VOICE_OPTIONS: VoiceOption[] = [
  // 普通话 Mandarin
  { name: 'zh-CN-XiaoxiaoNeural', label: '晓晓（主持）', role: 'host', locale: 'zh-CN' },
  { name: 'zh-CN-YunxiNeural', label: '云希（嘉宾）', role: 'guest', locale: 'zh-CN' },
  { name: 'zh-CN-XiaochenNeural', label: '晓辰（通用）', role: 'either', locale: 'zh-CN' },
  { name: 'zh-CN-YunjianNeural', label: '云健（通用）', role: 'either', locale: 'zh-CN' },
  // 粤语 Cantonese
  { name: 'yue-CN-XiaoMinNeural', label: '晓敏（主持）', role: 'host', locale: 'yue-CN' },
  { name: 'yue-CN-YunSongNeural', label: '云松（嘉宾）', role: 'guest', locale: 'yue-CN' },
  // English
  { name: 'en-US-JennyNeural', label: 'Jenny (Host)', role: 'host', locale: 'en-US' },
  { name: 'en-US-GuyNeural', label: 'Guy (Guest)', role: 'guest', locale: 'en-US' },
  { name: 'en-US-AriaNeural', label: 'Aria (Either)', role: 'either', locale: 'en-US' },
  { name: 'en-US-DavisNeural', label: 'Davis (Either)', role: 'either', locale: 'en-US' },
];

export const VOICE_LOCALES: VoiceLocaleOption[] = [
  { code: 'zh-CN', label: '普通话' },
  { code: 'yue-CN', label: '粤语' },
  { code: 'en-US', label: 'English' },
];

export const DEFAULT_VOICE_LOCALE: VoiceLocale = 'zh-CN';

/** Back-compat alias — kept in case anything outside this repo still imports the old name. */
export const CHINESE_VOICE_OPTIONS = VOICE_OPTIONS.filter((option) => option.locale === 'zh-CN');
