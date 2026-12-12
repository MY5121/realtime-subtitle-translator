// Live Translate Subtitles — background service worker (MV3, module)
// v2: own-API only. All translation goes through an OpenAI-compatible chat
// model. STT runs in the offscreen document (Deepgram streaming or Whisper).
//
// NOTE: Service workers are ephemeral. All cross-event state lives in
// chrome.storage.session (cleared on browser close) — never in module vars.

import { getSettings } from '../lib/config.js';

const OFFSCREEN_URL = 'offscreen/offscreen.html';

// ---------------------------------------------------------------------------
// Translation (OpenAI-compatible chat model) + small LRU cache
// ---------------------------------------------------------------------------
const translationCache = new Map();
const CACHE_MAX = 500;
const cacheKey = (from, to, text) => `${from}|${to}|${text}`;
function cacheGet(k) {
  if (!translationCache.has(k)) return undefined;
  const v = translationCache.get(k);
  translationCache.delete(k); translationCache.set(k, v);
  return v;
}
function cacheSet(k, v) {
  translationCache.set(k, v);
  if (translationCache.size > CACHE_MAX) translationCache.delete(translationCache.keys().next().value);
}

function chatEndpoint(baseUrl) {
  let b = (baseUrl || '').trim().replace(/\/+$/, '');
  if (!b) throw new Error('未配置翻译接口 Base URL');
  if (/\/chat\/completions$/.test(b)) return b;
  return b + '/chat/completions';
}

const LANG_NAMES = { 'zh-CN': 'Simplified Chinese', 'zh-TW': 'Traditional Chinese', 'en': 'English', 'ja': 'Japanese' };

async function llmTranslate(text, from, to, settings) {
  const tgt = LANG_NAMES[to] || to;
  const srcName = (!from || from === 'auto') ? 'the source language' : ({ en: 'English', ja: 'Japanese' }[from] || from);
  const url = chatEndpoint(settings.llmBaseUrl);
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${settings.llmApiKey}`
    },
    body: JSON.stringify({
      model: settings.llmModel || 'gpt-4o-mini',
      temperature: settings.llmTemperature ?? 0.2,
      messages: [
        { role: 'system', content: `You are a professional real-time subtitle translator. Translate from ${srcName} to ${tgt}. Output ONLY the translation — no quotes, no explanations, no romanization, no notes. Keep it natural and concise, suitable for on-screen subtitles. Preserve names and speaker intent.` },
        { role: 'user', content: text }
      ]
    })
  });
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.text()).slice(0, 300); } catch {}
    throw new Error(`翻译接口 HTTP ${res.status} ${detail}`);
  }
  const data = await res.json();
  const out = data?.choices?.[0]?.message?.content;
  if (typeof out !== 'string') throw new Error('翻译接口返回格式异常');
  return out.trim();
}

async function translateText(text, from, to, settings) {
  if (!text || !text.trim()) return '';
  if (from && from !== 'auto' && from === to) return text;
  const key = cacheKey(from || '', to, text);
  const cached = cacheGet(key);
  if (cached !== undefined) return cached;
  let out = '';
  try {
    out = await llmTranslate(text, from, to, settings);
  } catch (err) {
    console.warn('[LTS] translate failed:', err?.message || err);
    out = '';
  }
  if (out && out.trim()) cacheSet(key, out);
  return out;
}

// ---------------------------------------------------------------------------
// Session state (chrome.storage.session)
// ---------------------------------------------------------------------------
async function setSession(state) { await chrome.storage.session.set({ lts_session: state }); }
async function getSession() {
  const { lts_session } = await chrome.storage.session.get('lts_session');
  return lts_session || { active: false };
}

// ---------------------------------------------------------------------------
// Content injection + tab messaging
// ---------------------------------------------------------------------------
async function injectContent(tabId) {
  try { await chrome.scripting.insertCSS({ target: { tabId }, files: ['content/content.css'] }); } catch {}
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content/content.js'] });
  } catch (e) {
    throw new Error('无法注入到当前页面（可能是受限页面如 chrome:// 或商店页）。' + (e?.message || ''));
  }
}
async function sendToTab(tabId, message) {
  try { return await chrome.tabs.sendMessage(tabId, message); }
  catch (e) { console.warn('[LTS] tab message failed:', e?.message || e); return null; }
}

// ---------------------------------------------------------------------------
// Offscreen document
// ---------------------------------------------------------------------------
async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  await chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ['USER_MEDIA'],
    justification: 'Capture tab audio and stream it to a speech-recognition service.'
  });
}
async function closeOffscreen() {
  try { if (await chrome.offscreen.hasDocument()) await chrome.offscreen.closeDocument(); } catch {}
}
async function sendToOffscreen(message, attempts = 20) {
  for (let i = 0; i < attempts; i++) {
    try { return await chrome.runtime.sendMessage(message); }
    catch { await new Promise(r => setTimeout(r, 100)); }
  }
  throw new Error('offscreen document 未就绪');
}

// ---------------------------------------------------------------------------
// Start / Stop
// ---------------------------------------------------------------------------
function validateConfig(s) {
  if (s.sttProvider === 'deepgram' && !s.deepgramApiKey) {
    return '未配置 Deepgram API Key。请在设置页填写，或改用 Whisper。';
  }
  if (s.sttProvider === 'whisper' && (!s.whisperApiKey || !s.whisperBaseUrl)) {
    return '未配置 Whisper（OpenAI 兼容）的 Base URL / API Key，请在设置页填写。';
  }
  if (!s.llmApiKey || !s.llmBaseUrl) {
    return '未配置翻译模型的 Base URL / API Key，请在设置页填写。';
  }
  return null;
}

async function startSession(tabId, streamId) {
  await stopInternal({ silent: true });
  const settings = await getSettings();
  const err = validateConfig(settings);
  if (err) return { ok: false, error: err };
  if (!streamId) return { ok: false, error: '未获取到标签页音频流（请确认页面正在播放声音）。' };

  await injectContent(tabId);
  await sendToTab(tabId, { type: 'LTS_INIT', settings });
  await setSession({ active: true, provider: settings.sttProvider, tabId, startedAt: Date.now() });

  await ensureOffscreen();
  const off = await sendToOffscreen({
    type: 'LTS_START_CAPTURE',
    streamId,
    config: {
      provider: settings.sttProvider,
      sourceLang: settings.sourceLang,
      // Deepgram
      deepgramApiKey: settings.deepgramApiKey,
      deepgramModel: settings.deepgramModel,
      // Whisper
      whisperBaseUrl: settings.whisperBaseUrl,
      whisperApiKey: settings.whisperApiKey,
      whisperModel: settings.whisperModel,
      whisperChunkSeconds: settings.whisperChunkSeconds
    }
  });
  if (!off || off.ok === false) {
    await stopInternal({ silent: true });
    return { ok: false, error: off?.error || '音频捕获初始化失败（请确认页面正在播放音频）。' };
  }

  await setBadge(true, 'LIVE');
  return { ok: true };
}

async function stopInternal() {
  const session = await getSession();
  try { await chrome.runtime.sendMessage({ type: 'LTS_STOP_CAPTURE' }); } catch {}
  await closeOffscreen();
  if (session?.tabId != null) await sendToTab(session.tabId, { type: 'LTS_STOP' });
  await setSession({ active: false });
  await setBadge(false);
  return { ok: true };
}

async function setBadge(on, text) {
  try {
    await chrome.action.setBadgeText({ text: on ? (text || 'ON') : '' });
    if (on) await chrome.action.setBadgeBackgroundColor({ color: '#ef4444' });
  } catch {}
}

// ---------------------------------------------------------------------------
// Message router
// ---------------------------------------------------------------------------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    switch (msg?.type) {
      case 'LTS_GET_STATUS': {
        const s = await getSession();
        sendResponse({ active: !!s.active, provider: s.provider || null, tabId: s.tabId ?? null });
        return;
      }
      case 'LTS_START': {
        try { sendResponse(await startSession(msg.tabId, msg.streamId)); }
        catch (e) { sendResponse({ ok: false, error: e?.message || String(e) }); }
        return;
      }
      case 'LTS_STOP': { sendResponse(await stopInternal()); return; }
      case 'LTS_GET_SETTINGS': { sendResponse(await getSettings()); return; }
      case 'LTS_REQUEST_STOP': { sendResponse(await stopInternal()); return; }

      // ---- from offscreen (STT results) ----
      case 'LTS_CLOUD_TRANSCRIPT': {
        const session = await getSession();
        if (!session.active || session.tabId == null) { sendResponse({ ok: false }); return; }
        if (msg.isFinal) {
          const settings = await getSettings();
          const translation = await translateText(msg.text, msg.detectedLang || settings.sourceLang, settings.targetLang, settings);
          await sendToTab(session.tabId, { type: 'LTS_SUBTITLE', original: msg.text, translation, isFinal: true });
        } else {
          await sendToTab(session.tabId, { type: 'LTS_SUBTITLE', original: msg.text, translation: '', isFinal: false });
        }
        sendResponse({ ok: true });
        return;
      }
      case 'LTS_CLOUD_ERROR': {
        const session = await getSession();
        if (session?.tabId != null) await sendToTab(session.tabId, { type: 'LTS_NOTICE', level: 'error', text: msg.error || '识别服务出错' });
        await stopInternal();
        sendResponse({ ok: true });
        return;
      }

      default:
        sendResponse({ ok: false, error: 'unknown message' });
    }
  })().catch((e) => {
    console.error('[LTS] handler error', e);
    try { sendResponse({ ok: false, error: e?.message || String(e) }); } catch {}
  });
  return true;
});

// Clean up if the active tab navigates away / closes.
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const s = await getSession();
  if (s?.active && s.tabId === tabId) await stopInternal();
});
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
  if (changeInfo.status !== 'loading') return;
  const s = await getSession();
  if (s?.active && s.tabId === tabId) await stopInternal();
});

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', () => self.clients.claim());
