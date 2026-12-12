// Options controller (v2): load, edit and persist all own-API settings.
const DEFAULTS = {
  sttProvider: 'deepgram',
  sourceLang: 'ja',
  targetLang: 'zh-CN',
  deepgramApiKey: '', deepgramModel: 'nova-2',
  whisperBaseUrl: 'https://api.openai.com/v1', whisperApiKey: '', whisperModel: 'whisper-1', whisperChunkSeconds: 4,
  llmBaseUrl: 'https://api.openai.com/v1', llmApiKey: '', llmModel: 'gpt-4o-mini', llmTemperature: 0.2,
  bilingual: true, fontSize: 22, maxLines: 3, opacity: 0.85
};

const $ = (id) => document.getElementById(id);

function syncLabels() {
  $('fontSizeVal').textContent = $('fontSize').value;
  $('maxLinesVal').textContent = $('maxLines').value;
  $('opacityVal').textContent = Number($('opacity').value).toFixed(2);
  $('chunkVal').textContent = $('whisperChunkSeconds').value;
  $('tempVal').textContent = Number($('llmTemperature').value).toFixed(1);
}

async function load() {
  const s = await chrome.storage.local.get(DEFAULTS);
  $('sttProvider').value = s.sttProvider;
  $('sourceLang').value = s.sourceLang;
  $('targetLang').value = s.targetLang;
  $('deepgramApiKey').value = s.deepgramApiKey || '';
  $('deepgramModel').value = s.deepgramModel || 'nova-2';
  $('whisperBaseUrl').value = s.whisperBaseUrl || '';
  $('whisperApiKey').value = s.whisperApiKey || '';
  $('whisperModel').value = s.whisperModel || 'whisper-1';
  $('whisperChunkSeconds').value = s.whisperChunkSeconds;
  $('llmBaseUrl').value = s.llmBaseUrl || '';
  $('llmApiKey').value = s.llmApiKey || '';
  $('llmModel').value = s.llmModel || 'gpt-4o-mini';
  $('llmTemperature').value = s.llmTemperature;
  $('bilingual').checked = !!s.bilingual;
  $('fontSize').value = s.fontSize;
  $('maxLines').value = s.maxLines;
  $('opacity').value = s.opacity;
  syncLabels();
}

async function save() {
  const data = {
    sttProvider: $('sttProvider').value,
    sourceLang: $('sourceLang').value,
    targetLang: $('targetLang').value,
    deepgramApiKey: $('deepgramApiKey').value.trim(),
    deepgramModel: $('deepgramModel').value,
    whisperBaseUrl: $('whisperBaseUrl').value.trim(),
    whisperApiKey: $('whisperApiKey').value.trim(),
    whisperModel: $('whisperModel').value.trim() || 'whisper-1',
    whisperChunkSeconds: Number($('whisperChunkSeconds').value),
    llmBaseUrl: $('llmBaseUrl').value.trim(),
    llmApiKey: $('llmApiKey').value.trim(),
    llmModel: $('llmModel').value.trim() || 'gpt-4o-mini',
    llmTemperature: Number($('llmTemperature').value),
    bilingual: $('bilingual').checked,
    fontSize: Number($('fontSize').value),
    maxLines: Number($('maxLines').value),
    opacity: Number($('opacity').value)
  };
  await chrome.storage.local.set(data);
  const msg = $('saveMsg');
  msg.textContent = '已保存 ✓';
  msg.className = 'save-msg';
  clearTimeout(save._t);
  save._t = setTimeout(() => { msg.textContent = ''; }, 2500);

  // Best-effort: push display settings to any open overlay.
  try {
    const tabs = await chrome.tabs.query({});
    for (const t of tabs) chrome.tabs.sendMessage(t.id, { type: 'LTS_SETTINGS_UPDATED', settings: data }).catch(() => {});
  } catch {}
}

async function reset() {
  await chrome.storage.local.set(DEFAULTS);
  await load();
  const msg = $('saveMsg'); msg.textContent = '已恢复默认'; msg.className = 'save-msg';
  clearTimeout(reset._t);
  reset._t = setTimeout(() => { msg.textContent = ''; }, 2000);
}

document.addEventListener('DOMContentLoaded', () => {
  load();
  $('save').addEventListener('click', save);
  $('reset').addEventListener('click', reset);
  ['fontSize', 'maxLines', 'opacity', 'whisperChunkSeconds', 'llmTemperature']
    .forEach(id => $(id).addEventListener('input', syncLabels));
});
