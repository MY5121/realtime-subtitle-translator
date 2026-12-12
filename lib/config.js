// Shared configuration + defaults. Imported by the service worker (ES module).
// Content scripts / popup / options cannot import modules, so they read
// persisted settings via chrome.storage instead of importing this file.
//
// v2: No free/zero-key path. Everything runs on the user's own API keys:
//   - STT:  Deepgram streaming  OR  OpenAI-compatible Whisper (chunked upload)
//   - Translation: OpenAI-compatible chat model (base URL + key + model)

export const DEFAULT_SETTINGS = {
  // ---- speech recognition (STT) ----
  sttProvider: 'deepgram',   // 'deepgram' | 'whisper'
  sourceLang: 'ja',          // 'ja' | 'en' | 'auto'
  targetLang: 'zh-CN',       // 'zh-CN' | 'zh-TW' | 'en' | 'ja'

  // Deepgram streaming
  deepgramApiKey: '',
  deepgramModel: 'nova-2',

  // OpenAI-compatible Whisper (chunked transcription)
  whisperBaseUrl: 'https://api.openai.com/v1',
  whisperApiKey: '',
  whisperModel: 'whisper-1',
  whisperChunkSeconds: 4,

  // ---- translation (OpenAI-compatible chat model) ----
  llmBaseUrl: 'https://api.openai.com/v1',
  llmApiKey: '',
  llmModel: 'gpt-4o-mini',
  llmTemperature: 0.2,

  // ---- subtitle display ----
  bilingual: true,
  fontSize: 22,
  maxLines: 3,
  opacity: 0.85,
  position: { x: null, y: null }
};

export const TARGET_LANGS = {
  'zh-CN': '简体中文',
  'zh-TW': '繁體中文',
  'en': 'English',
  'ja': '日本語'
};

export const SOURCE_LANGS = {
  'ja': '日本語 (Japanese)',
  'en': 'English',
  'auto': '自动检测'
};

export async function getSettings() {
  const stored = await chrome.storage.local.get(DEFAULT_SETTINGS);
  return { ...DEFAULT_SETTINGS, ...stored };
}
