import { config as loadDotEnv } from 'dotenv';
import path from 'node:path';
import { CHINESE_VOICE_OPTIONS } from './types';

loadDotEnv();

export interface AppConfig {
  port: number;
  dataDir: string;
  workflowTriggerUrl?: string;
  workflowSharedSecret?: string;
  speechKey?: string;
  speechRegion?: string;
  storageAccountUrl?: string;
  appInsightsConnectionString?: string;
  defaultHostVoice: string;
  defaultGuestVoice: string;
}

export function loadConfig(): AppConfig {
  return {
    port: Number(process.env.PORT ?? 3001),
    dataDir: path.resolve(process.cwd(), process.env.DATA_DIR ?? '.data'),
    workflowTriggerUrl: process.env.WORKFLOW_TRIGGER_URL?.trim() || undefined,
    workflowSharedSecret: process.env.WORKFLOW_SHARED_SECRET?.trim() || undefined,
    speechKey: process.env.SPEECH_KEY?.trim() || undefined,
    speechRegion: process.env.SPEECH_REGION?.trim() || undefined,
    storageAccountUrl: process.env.STORAGE_ACCOUNT_URL?.trim() || undefined,
    appInsightsConnectionString: process.env.APPINSIGHTS_CONNECTION_STRING?.trim() || undefined,
    defaultHostVoice:
      process.env.DEFAULT_HOST_VOICE?.trim() || CHINESE_VOICE_OPTIONS[0].name,
    defaultGuestVoice:
      process.env.DEFAULT_GUEST_VOICE?.trim() || CHINESE_VOICE_OPTIONS[1].name,
  };
}
