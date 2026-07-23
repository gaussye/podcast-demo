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

export interface VoiceOption {
  name: string;
  label: string;
  role: 'host' | 'guest' | 'either';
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

export const CHINESE_VOICE_OPTIONS: VoiceOption[] = [
  { name: 'zh-CN-XiaoxiaoNeural', label: '晓晓（主持）', role: 'host' },
  { name: 'zh-CN-YunxiNeural', label: '云希（嘉宾）', role: 'guest' },
  { name: 'zh-CN-XiaochenNeural', label: '晓辰（通用）', role: 'either' },
  { name: 'zh-CN-YunjianNeural', label: '云健（通用）', role: 'either' },
];
