import { config as loadDotEnv } from 'dotenv';
import path from 'node:path';
import { VOICE_OPTIONS } from './types';

loadDotEnv();

export interface AppConfig {
  port: number;
  dataDir: string;
  // Script generation now calls Azure OpenAI directly (no Power Automate/Copilot Studio
  // workflow in the loop). The deployment name is deliberately configurable — never hardcode
  // a specific model — because the actually-available model in a given Azure OpenAI resource
  // depends on region/quota and can change over time.
  azureOpenAiEndpoint?: string;
  azureOpenAiDeployment?: string;
  azureOpenAiApiVersion: string;
  speechKey?: string;
  speechRegion?: string;
  storageAccountUrl?: string;
  appInsightsConnectionString?: string;
  defaultHostVoice: string;
  defaultGuestVoice: string;
  // Gates the /api/agent/* routes used by the M365 Copilot Studio Agent's custom connector
  // (Copilot Studio calling into this backend). Kept independent from any other secret so it
  // can be rotated on its own.
  agentApiKey?: string;
}

export function loadConfig(): AppConfig {
  return {
    port: Number(process.env.PORT ?? 3001),
    dataDir: path.resolve(process.cwd(), process.env.DATA_DIR ?? '.data'),
    azureOpenAiEndpoint: process.env.AZURE_OPENAI_ENDPOINT?.trim() || undefined,
    azureOpenAiDeployment: process.env.AZURE_OPENAI_DEPLOYMENT?.trim() || undefined,
    azureOpenAiApiVersion: process.env.AZURE_OPENAI_API_VERSION?.trim() || '2024-08-01-preview',
    speechKey: process.env.SPEECH_KEY?.trim() || undefined,
    speechRegion: process.env.SPEECH_REGION?.trim() || undefined,
    storageAccountUrl: process.env.STORAGE_ACCOUNT_URL?.trim() || undefined,
    appInsightsConnectionString: process.env.APPINSIGHTS_CONNECTION_STRING?.trim() || undefined,
    agentApiKey: process.env.AGENT_API_KEY?.trim() || undefined,
    defaultHostVoice:
      process.env.DEFAULT_HOST_VOICE?.trim() ||
      VOICE_OPTIONS.find((voice) => voice.locale === 'zh-CN' && voice.role === 'host')!.name,
    defaultGuestVoice:
      process.env.DEFAULT_GUEST_VOICE?.trim() ||
      VOICE_OPTIONS.find((voice) => voice.locale === 'zh-CN' && voice.role === 'guest')!.name,
  };
}
