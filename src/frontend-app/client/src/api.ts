import {
  AudioJobDto,
  DocumentDto,
  ScriptDto,
  ScriptTurnDto,
  VoiceLocaleOptionDto,
  VoiceOptionDto,
} from './types';

interface ErrorResponse {
  error: {
    code: string;
    message: string;
  };
}

function parseErrorPayload(payload: unknown): string {
  if (
    payload &&
    typeof payload === 'object' &&
    'error' in payload &&
    payload.error &&
    typeof payload.error === 'object' &&
    'message' in payload.error &&
    typeof payload.error.message === 'string'
  ) {
    return payload.error.message;
  }

  return '请求失败，请稍后重试。';
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const payload = (await response.json().catch(() => null)) as T | ErrorResponse | null;
  if (!response.ok) {
    throw new Error(parseErrorPayload(payload));
  }

  return payload as T;
}

export function uploadDocument(
  file: File,
  onProgress: (progress: number) => void,
): Promise<DocumentDto> {
  const formData = new FormData();
  formData.append('requestId', crypto.randomUUID());
  formData.append('file', file);

  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', '/api/documents');
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };
    request.onerror = () => reject(new Error('上传失败，请检查网络后重试。'));
    request.onload = () => {
      const payload = JSON.parse(request.responseText ?? '{}');
      if (request.status >= 200 && request.status < 300) {
        resolve(payload.document as DocumentDto);
        return;
      }

      reject(new Error(parseErrorPayload(payload)));
    };
    request.send(formData);
  });
}

export async function fetchVoices(): Promise<{
  voices: VoiceOptionDto[];
  defaultHostVoice: string;
  defaultGuestVoice: string;
  defaultLocale: string;
  locales: VoiceLocaleOptionDto[];
}> {
  return requestJson('/api/voices');
}

export async function generateScript(payload: {
  documentId: string;
  participantCount: number;
  targetDurationMinutes: number;
  style: string;
}): Promise<ScriptDto> {
  const response = await requestJson<{ script: ScriptDto }>('/api/scripts', {
    method: 'POST',
    body: JSON.stringify({ ...payload, requestId: crypto.randomUUID() }),
  });
  return response.script;
}

export async function saveScriptEdits(payload: {
  scriptId: string;
  title: string;
  turns: ScriptTurnDto[];
}): Promise<ScriptDto> {
  const response = await requestJson<{ script: ScriptDto }>(`/api/scripts/${payload.scriptId}`, {
    method: 'PATCH',
    body: JSON.stringify({
      requestId: crypto.randomUUID(),
      title: payload.title,
      turns: payload.turns,
    }),
  });
  return response.script;
}

export async function confirmScript(scriptId: string): Promise<ScriptDto> {
  const response = await requestJson<{ script: ScriptDto }>(`/api/scripts/${scriptId}/confirm`, {
    method: 'POST',
    body: JSON.stringify({ requestId: crypto.randomUUID() }),
  });
  return response.script;
}

export async function createAudioJob(payload: {
  documentId: string;
  scriptId: string;
  hostVoice: string;
  guestVoice: string;
}): Promise<AudioJobDto> {
  const response = await requestJson<{ audioJob: AudioJobDto }>('/api/audio-jobs', {
    method: 'POST',
    body: JSON.stringify({ ...payload, requestId: crypto.randomUUID() }),
  });
  return response.audioJob;
}

export async function getAudioJob(audioJobId: string): Promise<AudioJobDto> {
  const response = await requestJson<{ audioJob: AudioJobDto }>(`/api/audio-jobs/${audioJobId}`);
  return response.audioJob;
}

export async function listAudioJobs(documentId: string): Promise<AudioJobDto[]> {
  const response = await requestJson<{ audioJobs: AudioJobDto[] }>(
    `/api/documents/${documentId}/audio-jobs`,
  );
  return response.audioJobs;
}
