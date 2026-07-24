export interface DocumentDto {
  id: string;
  requestId: string;
  status: string;
  originalFileName: string;
  fileType: 'pdf' | 'pptx';
  sizeBytes: number;
  previewText: string;
  textLength: number;
  currentScriptId?: string;
  currentAudioJobId?: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface ScriptTurnDto {
  speaker: 'host' | 'guest';
  text: string;
}

export interface ScriptDto {
  id: string;
  requestId: string;
  documentId: string;
  participantCount: number;
  targetDurationMinutes: number;
  style: string;
  status: string;
  confirmed: boolean;
  confirmedAt?: string;
  title: string;
  hostVoiceHint?: string;
  guestVoiceHint?: string;
  turns: ScriptTurnDto[];
  errorCode?: string;
  errorMessage?: string;
}

export interface AudioJobDto {
  id: string;
  requestId: string;
  documentId: string;
  scriptId: string;
  status: 'audio_pending' | 'audio_ready' | 'failed';
  hostVoice: string;
  guestVoice: string;
  downloadUrl: string | null;
  downloadFileName: string;
  errorCode?: string;
  errorMessage?: string;
}

export interface VoiceLocaleOptionDto {
  code: string;
  label: string;
}

export interface VoiceOptionDto {
  name: string;
  label: string;
  role: 'host' | 'guest' | 'either';
  locale: string;
}
