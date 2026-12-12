// Offscreen document: capture tab audio, play it back so the user still hears
// the video, and transcribe it via ONE of two providers:
//   - 'deepgram': streaming WebSocket (low latency, interim results)
//   - 'whisper' : record ~N-second chunks and POST to an OpenAI-compatible
//                 /audio/transcriptions endpoint (no streaming, ~1-2s lag)
// Results are relayed to the service worker via chrome.runtime messaging.
//
// Only chrome.runtime.* APIs are available here besides standard Web APIs.

let state = null;
// state = { stream, ctx, source, playbackGain, processor, mute, ws, sampleRate,
//           provider, config, whisper: { running, recorder, timer } | null }

function langParams(cfg) {
  const src = cfg.sourceLang || 'auto';
  if (src === 'auto') return 'detect_language=true';
  const map = { ja: 'ja', en: 'en', ja_JP: 'ja', en_US: 'en', en_GB: 'en' };
  return `language=${encodeURIComponent(map[src] || src)}`;
}

function floatTo16BitPCM(float32) {
  const out = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

function pickMime() {
  const cands = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];
  for (const m of cands) {
    try { if (MediaRecorder.isTypeSupported(m)) return m; } catch {}
  }
  return '';
}

async function startCapture(msg) {
  if (state) await stopCapture();

  const { streamId, config } = msg;

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
    video: false
  });

  const ctx = new AudioContext();
  await ctx.resume();
  const source = ctx.createMediaStreamSource(stream);

  // tabCapture reroutes the tab's audio out of the normal output, so play it
  // back ourselves or the user hears nothing.
  const playbackGain = ctx.createGain();
  playbackGain.gain.value = 1.0;
  source.connect(playbackGain);
  playbackGain.connect(ctx.destination);

  state = {
    stream, ctx, source, playbackGain,
    processor: null, mute: null, ws: null,
    sampleRate: ctx.sampleRate,
    provider: config.provider,
    config,
    whisper: null
  };

  if (config.provider === 'whisper') {
    startWhisper(state, stream);
  } else {
    startDeepgram(state, source, ctx);
  }
}

// --------------------------- Deepgram streaming ---------------------------
function startDeepgram(st, source, ctx) {
  const c = st.config;
  const model = c.deepgramModel || 'nova-2';
  const qs = [
    `model=${encodeURIComponent(model)}`,
    'interim_results=true',
    'punctuate=true',
    'smart_format=true',
    'encoding=linear16',
    `sample_rate=${st.sampleRate}`,
    'channels=1',
    'endpointing=300',
    'vad_events=true',
    langParams(c)
  ].join('&');
  const url = `wss://api.deepgram.com/v1/listen?${qs}`;
  const ws = new WebSocket(url, ['token', c.deepgramApiKey]);

  const processor = ctx.createScriptProcessor(4096, 1, 1);
  const mute = ctx.createGain();
  mute.gain.value = 0.0;
  source.connect(processor);
  processor.connect(mute);
  mute.connect(ctx.destination);
  st.processor = processor; st.mute = mute; st.ws = ws;

  let opened = false;
  ws.onmessage = (evt) => {
    let data; try { data = JSON.parse(evt.data); } catch { return; }
    if (data.type !== 'Results') return;
    const alt = data.channel?.alternatives?.[0];
    const text = (alt?.transcript || '').trim();
    if (!text) return;
    chrome.runtime.sendMessage({
      type: 'LTS_CLOUD_TRANSCRIPT',
      text,
      isFinal: !!data.is_final,
      detectedLang: data.channel?.detected_language || null
    });
  };
  ws.onerror = () => {
    chrome.runtime.sendMessage({ type: 'LTS_CLOUD_ERROR', error: 'Deepgram 连接失败（请检查 API Key / 网络）。' });
    stopCapture();
  };
  ws.onclose = (e) => {
    if (e.code !== 1000 && e.code !== 1005 && state) {
      chrome.runtime.sendMessage({ type: 'LTS_CLOUD_ERROR', error: `Deepgram 连接关闭 (code ${e.code})` });
    }
  };
  ws.addEventListener('open', () => {
    opened = true;
    ws._keepAlive = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) { try { ws.send(JSON.stringify({ type: 'KeepAlive' })); } catch {} }
    }, 8000);
  });

  processor.onaudioprocess = (e) => {
    if (!opened || ws.readyState !== WebSocket.OPEN) return;
    const int16 = floatTo16BitPCM(e.inputBuffer.getChannelData(0));
    try { ws.send(int16.buffer); } catch {}
  };
}

// ------------------------------- Whisper ---------------------------------
function startWhisper(st, stream) {
  st.whisper = { running: true, recorder: null, timer: null };
  recordLoop(st, stream);
}

function recordLoop(st, stream) {
  const w = st.whisper;
  if (!w || !w.running) return;

  let rec;
  try {
    const mime = pickMime();
    rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
  } catch {
    try { rec = new MediaRecorder(stream); } catch (e) {
      chrome.runtime.sendMessage({ type: 'LTS_CLOUD_ERROR', error: 'Whisper 录音初始化失败：' + (e?.message || e) });
      return;
    }
  }
  const chunks = [];
  w.recorder = rec;

  rec.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };
  rec.onstop = () => {
    if (!w || !w.running) return;
    const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
    if (blob.size > 1200) transcribeChunk(st, blob); // fire-and-forget (overlaps next chunk)
    if (w.running) recordLoop(st, stream);
  };

  try { rec.start(); } catch {}
  w.timer = setTimeout(() => { try { if (rec.state !== 'inactive') rec.stop(); } catch {} },
    Math.max(2, st.config.whisperChunkSeconds || 4) * 1000);
}

async function transcribeChunk(st, blob) {
  const c = st.config;
  try {
    const base = (c.whisperBaseUrl || '').trim().replace(/\/+$/, '');
    if (!base) return;
    const url = /\/audio\/transcriptions$/.test(base) ? base : base + '/audio/transcriptions';
    const fd = new FormData();
    fd.append('file', blob, 'chunk.webm');
    fd.append('model', c.whisperModel || 'whisper-1');
    fd.append('response_format', 'json');
    const lang = c.sourceLang;
    if (lang && lang !== 'auto') fd.append('language', lang === 'ja' ? 'ja' : lang === 'en' ? 'en' : lang);

    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${c.whisperApiKey}` },
      body: fd
    });
    if (!res.ok) {
      let d = ''; try { d = (await res.text()).slice(0, 200); } catch {}
      chrome.runtime.sendMessage({ type: 'LTS_CLOUD_ERROR', error: `Whisper 识别接口 HTTP ${res.status} ${d}` });
      return;
    }
    const data = await res.json();
    const text = (data.text || '').trim();
    if (text) {
      chrome.runtime.sendMessage({ type: 'LTS_CLOUD_TRANSCRIPT', text, isFinal: true, detectedLang: data.language || null });
    }
  } catch (e) {
    console.warn('[LTS whisper] error', e);
  }
}

// ------------------------------- Stop ------------------------------------
async function stopCapture() {
  if (!state) return;
  const st = state;
  try {
    if (st.ws) {
      if (st.ws._keepAlive) clearInterval(st.ws._keepAlive);
      try { if (st.ws.readyState === WebSocket.OPEN) st.ws.send(JSON.stringify({ type: 'CloseStream' })); } catch {}
      try { st.ws.close(1000); } catch {}
    }
    if (st.whisper) {
      st.whisper.running = false;
      if (st.whisper.timer) clearTimeout(st.whisper.timer);
      try { if (st.whisper.recorder && st.whisper.recorder.state !== 'inactive') st.whisper.recorder.stop(); } catch {}
    }
    if (st.processor) { st.processor.onaudioprocess = null; try { st.processor.disconnect(); } catch {} }
    if (st.source) { try { st.source.disconnect(); } catch {} }
    if (st.playbackGain) { try { st.playbackGain.disconnect(); } catch {} }
    if (st.mute) { try { st.mute.disconnect(); } catch {} }
    if (st.stream) st.stream.getTracks().forEach(t => t.stop());
    if (st.ctx) await st.ctx.close().catch(() => {});
  } catch (e) {
    console.warn('[LTS offscreen] stop error', e);
  }
  state = null;
}

// ----------------------------- Messaging ---------------------------------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'LTS_START_CAPTURE') {
    (async () => {
      try { await startCapture(msg); sendResponse({ ok: true }); }
      catch (e) {
        chrome.runtime.sendMessage({ type: 'LTS_CLOUD_ERROR', error: '无法捕获标签页音频：' + (e?.message || e) });
        sendResponse({ ok: false, error: e?.message || String(e) });
      }
    })();
    return true;
  }
  if (msg?.type === 'LTS_STOP_CAPTURE') {
    (async () => { await stopCapture(); sendResponse({ ok: true }); })();
    return true;
  }
  return false; // not ours — do not respond (avoid racing the SW's reply)
});
