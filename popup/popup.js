// Popup controller (v2): own-API only. Starts a session that captures the
// active tab's audio; STT + translation are configured in Options.
const DEFAULTS = {
  sttProvider: 'deepgram',
  sourceLang: 'ja',
  targetLang: 'zh-CN',
  deepgramApiKey: '', deepgramModel: 'nova-2',
  whisperBaseUrl: 'https://api.openai.com/v1', whisperApiKey: '', whisperModel: 'whisper-1',
  llmBaseUrl: 'https://api.openai.com/v1', llmApiKey: '', llmModel: 'gpt-4o-mini'
};

const $ = (sel) => document.querySelector(sel);
let settings = { ...DEFAULTS };
let running = false;

function providerLabel(p) { return p === 'whisper' ? 'Whisper（OpenAI 兼容）' : 'Deepgram 流式'; }

function setPill(text, cls) {
  const p = $('#statePill'); p.textContent = text; p.className = 'pill' + (cls ? ' ' + cls : '');
}
function setHint(text, cls) {
  const h = $('#hint'); h.textContent = text || ''; h.className = 'hint' + (cls ? ' ' + cls : '');
}

function missingConfig(s) {
  const miss = [];
  if (s.sttProvider === 'deepgram' && !s.deepgramApiKey) miss.push('Deepgram API Key');
  if (s.sttProvider === 'whisper' && (!s.whisperApiKey || !s.whisperBaseUrl)) miss.push('Whisper Base URL / Key');
  if (!s.llmApiKey || !s.llmBaseUrl) miss.push('翻译模型 Base URL / Key');
  return miss;
}

function refreshEngine() {
  $('#engineName').textContent = '识别引擎：' + providerLabel(settings.sttProvider);
  const miss = missingConfig(settings);
  const warn = $('#engineWarn');
  if (miss.length) {
    warn.style.display = 'block';
    warn.textContent = '还缺少配置：' + miss.join('、') + '。请点“设置 / API Key”填写后再开始。';
  } else {
    warn.style.display = 'none';
  }
}

async function loadSettings() {
  settings = { ...DEFAULTS, ...(await chrome.storage.local.get(DEFAULTS)) };
  $('#srcLang').value = settings.sourceLang;
  $('#tgtLang').value = settings.targetLang;
  refreshEngine();
}

async function loadStatus() {
  try {
    const resp = await chrome.runtime.sendMessage({ type: 'LTS_GET_STATUS' });
    running = !!resp?.active;
  } catch { running = false; }
  updateToggleUI();
}

function updateToggleUI() {
  const btn = $('#toggleBtn');
  if (running) { btn.textContent = '停止字幕'; btn.classList.add('stop'); setPill('识别中', 'live'); }
  else { btn.textContent = '开始字幕'; btn.classList.remove('stop'); setPill('待机', ''); }
}

async function persist() {
  await chrome.storage.local.set({ sourceLang: settings.sourceLang, targetLang: settings.targetLang });
}

function isRestricted(url) {
  return !url || /^(chrome|edge|about|chrome-extension|devtools|view-source):/i.test(url) ||
    /^https:\/\/chrome\.google\.com\/webstore/i.test(url) || /^https:\/\/chromewebstore\.google\.com/i.test(url);
}

async function startSession() {
  const btn = $('#toggleBtn'); btn.disabled = true; setHint('启动中…');
  try {
    await loadSettings();
    const miss = missingConfig(settings);
    if (miss.length) { setHint('请先在设置页填写：' + miss.join('、'), 'error'); return; }

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) { setHint('找不到当前标签页。', 'error'); return; }
    if (isRestricted(tab.url)) { setHint('此页面受保护，无法注入字幕。请在普通视频页使用。', 'error'); return; }

    let streamId;
    try {
      streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
    } catch (e) {
      setHint('无法捕获标签页音频：' + (e?.message || e) + '（请确认页面正在播放声音）', 'error');
      return;
    }

    const resp = await chrome.runtime.sendMessage({ type: 'LTS_START', tabId: tab.id, streamId });
    if (resp?.ok) {
      running = true; updateToggleUI();
      setHint('已启动。字幕显示在页面右下角悬浮窗，可拖动/缩放。', 'ok');
    } else {
      setHint(resp?.error || '启动失败。', 'error');
    }
  } catch (e) {
    setHint('启动异常：' + (e?.message || e), 'error');
  } finally {
    btn.disabled = false;
  }
}

async function stopSession() {
  const btn = $('#toggleBtn'); btn.disabled = true; setHint('正在停止…');
  try {
    await chrome.runtime.sendMessage({ type: 'LTS_STOP' });
    running = false; updateToggleUI(); setHint('已停止。');
  } catch (e) {
    setHint('停止异常：' + (e?.message || e), 'error');
  } finally { btn.disabled = false; }
}

function wire() {
  $('#srcLang').addEventListener('change', (e) => { settings.sourceLang = e.target.value; persist(); });
  $('#tgtLang').addEventListener('change', (e) => { settings.targetLang = e.target.value; persist(); });
  $('#toggleBtn').addEventListener('click', () => running ? stopSession() : startSession());
  $('#openOptions').addEventListener('click', (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); });
  $('#changeEngine').addEventListener('click', (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); });
}

document.addEventListener('DOMContentLoaded', async () => {
  wire();
  await loadSettings();
  await loadStatus();
});
