# 实时双语字幕 · Live Translate Subtitles (v2)

一款轻量、免构建的 Chrome / Edge 浏览器字幕扩展，专为日语和英语视频、直播设计。它能实时识别标签页音频，将原文与译文并排显示在可拖动、可缩放的悬浮字幕窗中，让观看外语内容时不必频繁切换页面或依赖视频自带字幕。

### 项目特点

- **日语 / 英语识别**：可指定源语言，也支持自动检测。
- **实时双语显示**：保留识别原文并同步展示翻译；默认译为简体中文，也可选择繁体中文、英语或日语。
- **轻量易安装**：原生 Chromium Manifest V3 扩展，无需构建工具或 npm；可在 Chrome 和 Edge 中加载解压目录。
- **灵活的字幕窗**：支持拖动、缩放、折叠和停止；记住位置与尺寸，并可跟随视频进入全屏。
- **自选识别与翻译服务**：语音识别支持 Deepgram 流式接口或 OpenAI 兼容的 Whisper 服务；翻译支持 OpenAI 兼容的大模型接口。
- **本地保存配置**：API Key 和扩展设置保存在浏览器本机。音频会发送到所选语音识别服务，识别文本会发送到所选翻译服务。

> **v2 变化**：去掉了免费/零 Key 链路（Web Speech + 免费翻译不稳定）。现在**全部使用你自己填写的 API**：
> 语音识别（STT）+ 大模型翻译。默认目标译文简体中文，双语对照。

---

## 快速开始

1. 打开 `chrome://extensions`（Edge：`edge://extensions`）。
2. 开启右上角 **开发者模式**。
3. 点 **加载已解压的扩展程序**，选择本文件夹 `realtime-subtitle-translator`。
4. 点扩展图标打开弹窗 → 点 **设置 / API Key** 填写 API（见下）→ 回到视频页 → **开始字幕**。

> 无需构建、无需 npm，纯原生 Manifest V3。

---

## 需要你填的 API

进入设置页（扩展弹窗 → 设置 / API Key）填写，**全部保存在本机** `chrome.storage.local`。

### 1) 语音识别（二选一）

**A. Deepgram 流式（默认，延迟最低）**
- 到 [console.deepgram.com](https://console.deepgram.com/signup) 注册获取 API Key。
- 设置页「语音识别 · Deepgram」填入 Key，模型默认 `nova-2`。
- 直接捕获标签页音频、流式识别，**真正实时**，适合连续说话的视频/直播。

**B. Whisper · OpenAI 兼容（只需一套 Key，延迟略高）**
- 设置页把「语音识别引擎」切到 Whisper，填 **Base URL**（到 `/v1` 为止）、**API Key**、**模型名**（如 `whisper-1`）。
- 兼容 OpenAI / Groq / SiliconFlow(Qwen) / 自建等支持 `/audio/transcriptions` 的服务。
- 工作方式：按分片时长（默认 4 秒）录音上传识别，延迟 ≈ 分片时长 + 网络（约 1~2 秒）。

### 2) 翻译 · 大模型（必填，OpenAI 兼容）

- 填 **Base URL + API Key + 模型名**。兼容 OpenAI、DeepSeek、Qwen、Kimi、本地 vLLM / Ollama 的 OpenAI 端点等。
- 例如：`https://api.openai.com/v1` + `gpt-4o-mini`；或 `https://api.deepseek.com/v1` + `deepseek-chat` 等。

> ⚠️ STT 与翻译是**分开**配置的两组 API：识别用 Deepgram 或 Whisper，翻译用任意大模型。两边都要至少填一组可用配置。

---

## 使用

1. 打开有视频/直播的页面（确保在播放声音）。
2. 点扩展图标 → 选源语言 / 目标语言 → **开始字幕**。
3. 页面右下角出现悬浮字幕窗：
   - 拖动标题栏移动；拖右下角调整大小；`–` 折叠；`■` 停止；位置/尺寸会记住。
   - 全屏播放时会**自动跟随进入全屏**。

---

## 架构

```mermaid
flowchart TD
  P[Popup<br/>开始/停止] -->|getMediaStreamId + START| SW[Service Worker<br/>会话编排 · 翻译 · 路由]
  SW -->|注入 + INIT| CS[content.js<br/>悬浮字幕窗 Shadow DOM]
  SW -->|streamId + 配置| OFF[offscreen.js<br/>tabCapture 音频]
  OFF -->|Deepgram 流式 WS| DG[(Deepgram)]
  OFF -->|Whisper 分片 /audio/transcriptions| WH[(OpenAI 兼容 STT)]
  OFF -->|LTS_CLOUD_TRANSCRIPT| SW
  SW -->|LLM /chat/completions| LLM[(OpenAI 兼容大模型)]
  SW -->|译文 LTS_SUBTITLE| CS
```

**数据流**：`标签页音频 → STT(Deepgram/Whisper) → 文本 → 大模型翻译 → 悬浮字幕窗`。

### 文件结构

```
realtime-subtitle-translator/
├─ manifest.json                 # MV3（host_permissions: <all_urls>，因 API 地址自填）
├─ background/service-worker.js  # 会话编排 / 大模型翻译 / 消息路由
├─ lib/config.js                 # 默认配置
├─ offscreen/offscreen.{html,js} # tabCapture 音频 + Deepgram 流式 / Whisper 分片
├─ content/content.{js,css}      # 悬浮字幕窗（纯渲染）
├─ popup/                        # 快捷开始/停止
├─ options/                      # 完整设置 / API Key
└─ icons/
```

---

## 延迟

- **Deepgram 流式**：最低，通常几百毫秒级（边说话边出字，有 interim 原文预览）。
- **Whisper 分片**：延迟 ≈ `分片时长 + 网络往返`。默认 4 秒分片约 1~2 秒；把分片调到 2~3 秒可更低延迟（请求更频繁、更费调用）。

---

## 常见问题

- **开始失败/报错**：多半是 API Key / Base URL 没填对，或余额/权限不足。弹窗会提示缺哪项。
- **Whisper 有延迟**：正常，它非流式。想更低延迟请用 Deepgram，或把分片时长调小。
- **受限页面无法注入**：`chrome://`、扩展商店等页面禁止脚本注入，请在普通网页使用。
- **Base URL 填法**：填到 `/v1` 为止即可（如 `https://api.openai.com/v1`），程序会自动拼 `/chat/completions` 或 `/audio/transcriptions`；若你直接填了完整端点也可识别。
- 需 Chrome / Edge **116+**。

---

## 隐私

- 不收集、不上传任何浏览数据；无埋点。
- 音频只发送到你选择的识别服务（Deepgram 或你填的 Whisper 端点）；文本只发送到你填的翻译服务。
- 所有 Key 与设置仅存本地。
