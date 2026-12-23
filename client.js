// ---------------------------------------------------------------------------
// dsh-rea-video — browser half.
//
// A Host-only plugin has no page of its own; this Client module adds one:
// a sidebar entry opens the rea-video panel in the main column. The panel
// uploads a video, starts the bundled CLI through the Host RPC at
// /api/rea-video, and renders the breakdown, packaging, sound, moments,
// remake plan and every output file without leaving the Web UI.
// ---------------------------------------------------------------------------
window.__ModuleLoader__.load({
  id: 'dsh-rea-video',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef, useCallback, useMemo } = React

    const NS = 'rea-video'
    const PANEL_ID = 'rea-video'
    const RPC_URL = '/api/rea-video/rpc'
    const UPLOAD_URL = '/api/rea-video/upload'
    const SWAP_IMAGE_URL = '/api/rea-video/swap-image'
    const FILE_BASE = '/api/rea-video/jobs/'
    const CAPSULE_RPC_URL = '/api/capsule-cinema/rpc'
    const CAPSULE_UPLOAD_URL = '/api/capsule-cinema/upload/package'
    const CAPSULE_FILE_BASE = '/api/capsule-cinema/files/'
    const VIDEO_ENGINE_SUGGESTIONS = [
      'jimeng-seedance2.5', 'jimeng-seedance2.0',
      'seedance2.0', 'seedance2.5', 'minimax-h3', 'bach-1.0-pro',
      'runninghub-minimax-h3-fl2va', 'runninghub-minimax-h3-multi-reference',
      'runninghub-minimax-h3-text-to-video', 'openai-video', 'gemini-veo', 'kling',
      'runway', 'luma', 'vidu', 'dashscope-video', 'fal-video', 'replicate-video',
    ]
    const normalizeEngineName = (name) => String(name || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '')
    const IMAGE_ENGINE_SUGGESTIONS = [
      'jimeng-seedream', 'volcengine-seedream', 'openai-images', 'gemini-image',
      'dashscope-image', 'stability-image', 'fal-image', 'replicate-image',
    ]

    // -----------------------------------------------------------------------
    // Static data and small helpers
    // -----------------------------------------------------------------------
    const LABELS = {
      live_action: ['实拍', 'Live action'],
      film_footage: ['影视片段', 'Film / TV clip'],
      ai_video: ['AI 生成视频', 'AI video'],
      avatar: ['数字人', 'Digital human'],
      cg_3d: ['3D 渲染', '3D render'],
      anim_2d: ['2D 动画', '2D animation'],
      stop_motion: ['定格动画', 'Stop motion'],
      code_render: ['代码 / 模板渲染', 'Code / template render'],
      screen_capture: ['录屏 / 截图', 'Screen capture'],
      still_motion: ['静态图推拉', 'Still image motion'],
      static_hold: ['静帧', 'Static frame'],
    }

    const LABEL_COLORS = {
      live_action: '#3b82f6',
      film_footage: '#8b5cf6',
      ai_video: '#f59e0b',
      avatar: '#ec4899',
      cg_3d: '#14b8a6',
      anim_2d: '#22c55e',
      stop_motion: '#84cc16',
      code_render: '#6366f1',
      screen_capture: '#06b6d4',
      still_motion: '#a855f7',
      static_hold: '#64748b',
    }

    const TEXT_KINDS = {
      subtitle: ['字幕', 'Subtitle'],
      label: ['标签', 'Label'],
      title: ['标题', 'Title'],
      scene: ['场景文字', 'Scene text'],
      other: ['其他', 'Other'],
    }

    const LAYER_SOURCES = {
      code_or_editor: ['代码 / 剪辑', 'code / editor'],
      editor: ['剪辑', 'editor'],
      agent: ['agent', 'agent'],
      vlm: ['VLM', 'VLM'],
    }

    const LAYER_BANDS = {
      top: ['顶部', 'top'],
      middle: ['中部', 'middle'],
      bottom: ['底部', 'bottom'],
    }

    const OVERLAY_KINDS = {
      label: ['文字标注', 'Label'],
      subtitle: ['字幕', 'Subtitle'],
      title: ['标题', 'Title'],
      scene: ['场景文字', 'Scene text'],
      sticker: ['贴纸', 'Sticker'],
      gif: ['动图', 'GIF'],
      pip: ['画中画', 'Picture-in-picture'],
      chapter: ['章节牌', 'Chapter card'],
    }

    const STEP_KEYS = {
      survey: 'step.survey',
      cut_check: 'step.cut_check',
      local: 'step.local',
      look: 'step.look',
      finish: 'step.finish',
    }

    const SOUND_SOURCES = {
      music: {
        existing_library: ['现成曲库配乐', 'Existing library music'],
        ai_generated: ['AI 生成配乐', 'AI-generated music'],
        popular_song: ['现成歌曲', 'Existing song'],
        unknown: ['待确认', 'Unknown'],
      },
      voice: {
        tts: ['TTS', 'TTS'],
        human_recording: ['真人录音', 'Human recording'],
        ai_video_native: ['AI 视频原生对白', 'AI video native audio'],
        unknown: ['待确认', 'Unknown'],
      },
      sfx: {
        library_editor: ['曲库 / 剪辑软件音效', 'Library / editor SFX'],
        ai_native: ['AI 视频原生音效', 'AI native audio'],
        unknown: ['待确认', 'Unknown'],
      },
    }

    const PLAN_MODES = [
      ['', 'plan.modeDefault'],
      ['match', 'plan.modeMatch'],
      ['ai', 'plan.modeAi'],
      ['shoot', 'plan.modeShoot'],
    ]
    const PLAN_GENERATES = [
      ['', 'plan.genDefault'],
      ['ai', 'plan.genAi'],
      ['all', 'plan.genAll'],
    ]
    const PLAN_STRATEGIES = [
      ['', 'plan.strategyDefault'],
      ['auto', 'plan.strategyAuto'],
      ['edit', 'plan.strategyEdit'],
      ['remix', 'plan.strategyRemix'],
      ['keyframes', 'plan.strategyKeyframes'],
      ['frames', 'plan.strategyFrames'],
      ['text', 'plan.strategyText'],
    ]

    const VLM_PROTOCOLS = [
      { id: 'openai', labelKey: 'vlm.protocol.openai', noteKey: 'vlm.protocolNote.openai' },
      { id: 'openai-responses', labelKey: 'vlm.protocol.openaiResponses', noteKey: 'vlm.protocolNote.openaiResponses' },
      { id: 'anthropic', labelKey: 'vlm.protocol.anthropic', noteKey: 'vlm.protocolNote.anthropic' },
      { id: 'gemini', labelKey: 'vlm.protocol.gemini', noteKey: 'vlm.protocolNote.gemini' },
      { id: 'azure', labelKey: 'vlm.protocol.azure', noteKey: 'vlm.protocolNote.azure' },
      { id: 'ollama', labelKey: 'vlm.protocol.ollama', noteKey: 'vlm.protocolNote.ollama' },
    ]
    const VLM_PROTOCOL_PROVIDER = {
      openai: 'openai',
      'openai-responses': 'custom-responses',
      anthropic: 'anthropic',
      gemini: 'gemini',
      azure: 'azure',
      ollama: 'ollama',
    }
    const VLM_CUSTOM_BY_PROTOCOL = {
      openai: 'custom-openai',
      'openai-responses': 'custom-responses',
      anthropic: 'custom-anthropic',
      gemini: 'custom-gemini',
      azure: 'custom-azure',
      ollama: 'custom-ollama',
    }
    const VLM_PROVIDERS = [
      { id: 'openai', label: 'OpenAI', protocol: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o', media: 'both' },
      { id: 'anthropic', label: 'Anthropic Claude', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-5', media: 'frames' },
      { id: 'gemini', label: 'Google Gemini', protocol: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com', model: 'gemini-3.7-flash', media: 'both' },
      { id: 'azure', label: 'Azure OpenAI', protocol: 'azure', baseUrl: '', model: '', media: 'both', modelHintKey: 'vlm.modelPlaceholderAzure' },
      { id: 'deepseek', label: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.deepseek.com/v1', model: '', media: 'frames', modelHintKey: 'vlm.modelPlaceholderDeepseek' },
      { id: 'dashscope', labelKey: 'vlm.providerDashscope', protocol: 'openai', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-vl-max', media: 'both' },
      { id: 'doubao', labelKey: 'vlm.providerDoubao', protocol: 'openai', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: '', media: 'both', modelHintKey: 'vlm.modelPlaceholderDoubao' },
      { id: 'zhipu', labelKey: 'vlm.providerZhipu', protocol: 'openai', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4.5v', media: 'both' },
      { id: 'moonshot', labelKey: 'vlm.providerMoonshot', protocol: 'openai', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k-vision-preview', media: 'both' },
      { id: 'openrouter', label: 'OpenRouter', protocol: 'openai', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o', media: 'both' },
      { id: 'siliconflow', label: 'SiliconFlow', protocol: 'openai', baseUrl: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-VL-72B-Instruct', media: 'both' },
      { id: 'xai', label: 'xAI Grok', protocol: 'openai', baseUrl: 'https://api.x.ai/v1', model: 'grok-4', media: 'frames' },
      { id: 'mistral', label: 'Mistral', protocol: 'openai', baseUrl: 'https://api.mistral.ai/v1', model: 'pixtral-12b-2409', media: 'frames' },
      { id: 'ollama', labelKey: 'vlm.providerOllama', protocol: 'ollama', baseUrl: 'http://localhost:11434/v1', model: 'llama3.2-vision', media: 'frames' },
      { id: 'custom-openai', labelKey: 'vlm.providerCustomOpenai', protocol: 'openai', baseUrl: 'https://api.openai.com/v1', model: '', media: 'both' },
      { id: 'custom-responses', labelKey: 'vlm.providerCustomResponses', protocol: 'openai-responses', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1', media: 'frames' },
      { id: 'custom-anthropic', labelKey: 'vlm.providerCustomAnthropic', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-5', media: 'frames' },
      { id: 'custom-gemini', labelKey: 'vlm.providerCustomGemini', protocol: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com', model: 'gemini-3.7-flash', media: 'both' },
      { id: 'custom-azure', labelKey: 'vlm.providerCustomAzure', protocol: 'azure', baseUrl: '', model: '', media: 'both', modelHintKey: 'vlm.modelPlaceholderAzure' },
      { id: 'custom-ollama', labelKey: 'vlm.providerCustomOllama', protocol: 'ollama', baseUrl: 'http://localhost:11434/v1', model: 'llama3.2-vision', media: 'frames' },
    ]

    function sameBaseUrl(left, right) {
      return String(left || '').trim().replace(/\/+$/, '') === String(right || '').trim().replace(/\/+$/, '')
    }

    function vlmProtocolLabel(t, protocolId) {
      const item = VLM_PROTOCOLS.find((entry) => entry.id === protocolId)
      return item ? t(item.labelKey) : protocolId
    }

    function vlmProviderLabel(t, providerId) {
      const item = VLM_PROVIDERS.find((entry) => entry.id === providerId)
      if (!item) return providerId
      return item.labelKey ? t(item.labelKey) : item.label
    }

    function inferVlmProvider(config) {
      if (!config) return 'custom-openai'
      const protocol = config.protocol || 'openai'
      if (config.provider) {
        const stored = VLM_PROVIDERS.find((item) => item.id === config.provider)
        if (stored) return stored.id
      }
      if (config.baseUrl) {
        const matched = VLM_PROVIDERS.find((item) => item.protocol === protocol
          && item.baseUrl && sameBaseUrl(item.baseUrl, config.baseUrl))
        if (matched) return matched.id
      }
      return VLM_CUSTOM_BY_PROTOCOL[protocol] || 'custom-openai'
    }

    function vlmDraftFromConfig(config) {
      return {
        provider: inferVlmProvider(config),
        protocol: config.protocol || 'openai',
        baseUrl: config.baseUrl || '',
        model: config.model || '',
        apiKey: '',
        apiVersion: config.apiVersion || '',
        media: config.media || 'both',
        reasoningEffort: config.reasoningEffort || '',
        clearApiKey: false,
      }
    }

    function fileUrl(jobId, path) {
      return `${FILE_BASE}${encodeURIComponent(jobId)}/files/${String(path).split('/').map(encodeURIComponent).join('/')}`
    }

    function downloadUrl(jobId, path) {
      return `${fileUrl(jobId, path)}?download=1`
    }

    async function rpc(op, payload = {}) {
      const response = await fetch(RPC_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ op, ...payload }),
      })
      let data
      try {
        data = await response.json()
      } catch {
        data = null
      }
      if (!response.ok || !data || data.ok === false) {
        const detail = data && data.error ? (data.error.detail || data.error.code) : `HTTP ${response.status}`
        const error = new Error(String(detail))
        error.code = data && data.error ? data.error.code : undefined
        throw error
      }
      return data
    }

    async function capsuleRpc(op, payload = {}) {
      const response = await fetch(CAPSULE_RPC_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ op, ...payload }),
      })
      let data
      try {
        data = await response.json()
      } catch {
        data = null
      }
      if (!response.ok || !data || data.ok === false) {
        const detail = data && data.error ? (data.error.detail || data.error.code) : `HTTP ${response.status}`
        const error = new Error(String(detail))
        error.code = data && data.error ? data.error.code : undefined
        throw error
      }
      return data
    }

    function capsuleFileUrl(scope, path, download = false) {
      const encoded = String(path || '').split('/').filter(Boolean).map(encodeURIComponent).join('/')
      return `${CAPSULE_FILE_BASE}${encodeURIComponent(scope)}/${encoded}${download ? '?download=1' : ''}`
    }

    function uploadCapsulePackage(file, onProgress) {
      return new Promise((resolvePromise, reject) => {
        const failure = (message, code) => {
          const error = new Error(String(message))
          error.code = code
          return error
        }
        const xhr = new XMLHttpRequest()
        xhr.open('POST', `${CAPSULE_UPLOAD_URL}?name=${encodeURIComponent(file.name || 'capsule.zip')}`)
        xhr.setRequestHeader('content-type', 'application/zip')
        xhr.upload.onprogress = (event) => {
          if (onProgress && event.lengthComputable) onProgress(event.loaded, event.total)
        }
        xhr.onload = () => {
          let data = null
          try {
            data = JSON.parse(xhr.responseText)
          } catch {
            data = null
          }
          if (xhr.status >= 200 && xhr.status < 300 && data && data.ok) resolvePromise(data)
          else reject(failure(
            data && data.error ? (data.error.detail || data.error.code) : `HTTP ${xhr.status}`,
            data && data.error ? data.error.code : undefined,
          ))
        }
        xhr.onerror = () => reject(failure('upload failed', 'upload-failed'))
        xhr.onabort = () => reject(failure('upload aborted', 'upload-aborted'))
        xhr.send(file)
      })
    }

    function uploadVideo(file, onProgress) {
      return new Promise((resolve, reject) => {
        const failure = (message, code) => {
          const error = new Error(String(message))
          error.code = code
          return error
        }
        const xhr = new XMLHttpRequest()
        xhr.open('POST', `${UPLOAD_URL}?name=${encodeURIComponent(file.name)}`)
        xhr.setRequestHeader('content-type', file.type || 'application/octet-stream')
        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable && typeof onProgress === 'function') onProgress(event.loaded, event.total)
        }
        xhr.onload = () => {
          let data
          try {
            data = JSON.parse(xhr.responseText)
          } catch {
            data = null
          }
          if (xhr.status >= 200 && xhr.status < 300 && data && data.ok) resolve(data.job)
          else reject(failure(data && data.error ? (data.error.detail || data.error.code) : `HTTP ${xhr.status}`, data && data.error ? data.error.code : undefined))
        }
        xhr.onerror = () => reject(failure('upload failed', 'upload-failed'))
        xhr.onabort = () => reject(failure('upload aborted', 'upload-aborted'))
        xhr.send(file)
      })
    }

    function uploadSwapImage(jobId, file) {
      return new Promise((resolve, reject) => {
        const failure = (message, code) => {
          const error = new Error(String(message))
          error.code = code
          return error
        }
        const xhr = new XMLHttpRequest()
        xhr.open('POST', `${SWAP_IMAGE_URL}?jobId=${encodeURIComponent(jobId)}&name=${encodeURIComponent(file.name)}`)
        xhr.setRequestHeader('content-type', file.type || 'application/octet-stream')
        xhr.onload = () => {
          let data
          try {
            data = JSON.parse(xhr.responseText)
          } catch {
            data = null
          }
          if (xhr.status >= 200 && xhr.status < 300 && data && data.ok && data.image) resolve(data.image)
          else reject(failure(data && data.error ? (data.error.detail || data.error.code) : `HTTP ${xhr.status}`, data && data.error ? data.error.code : undefined))
        }
        xhr.onerror = () => reject(failure('upload failed', 'upload-failed'))
        xhr.onabort = () => reject(failure('upload aborted', 'upload-aborted'))
        xhr.send(file)
      })
    }

    const ERROR_KEYS = {
      'cli-not-installed': 'err.cliNotInstalled',
      'job-running': 'err.jobRunning',
      'job-not-found': 'err.jobNotFound',
      'not-running': 'err.notRunning',
      'result-not-ready': 'err.resultNotReady',
      'unsupported-format': 'err.unsupportedFormat',
      'too-large': 'err.tooLarge',
      'upload-failed': 'err.uploadFailed',
      'upload-aborted': 'err.uploadAborted',
      'invalid-options': 'err.invalidOptions',
      'action-running': 'err.actionRunning',
      'action-failed': 'err.actionFailed',
      'action-canceled': 'err.actionCanceled',
      'no-action': 'err.noAction',
      'job-not-done': 'err.jobNotDone',
      'invalid-id': 'err.invalidId',
      'invalid-path': 'err.invalidPath',
      'file-not-found': 'err.fileNotFound',
      'unknown-op': 'err.unknownOp',
      'body-too-large': 'err.bodyTooLarge',
      'invalid-request': 'err.invalidRequest',
      'unsupported-platform': 'err.unsupportedPlatform',
      'installer-missing': 'err.installerMissing',
      'host-reloaded': 'err.hostReloaded',
      'invalid-vlm': 'err.invalidVlm',
      'capsule-template-missing': 'err.capsuleTemplateMissing',
      'capsule-python-missing': 'err.capsulePythonMissing',
      'python-missing': 'err.capsulePythonMissing',
      'capsule-catalog-unavailable': 'err.capsuleCatalogUnavailable',
      'capsule-not-found': 'err.capsuleNotFound',
      'capsule-pack-failed': 'err.capsulePackFailed',
      'capsule-install-failed': 'err.capsuleInstallFailed',
      'approval-required': 'err.approvalRequired',
      'remake-not-prepared': 'err.remakeNotPrepared',
      'remake-engine-changed': 'err.remakeEngineChanged',
      'remake-swap-image-missing': 'err.swapImageMissing',
      'runtime-outdated': 'err.runtimeOutdated',
      'cli-outdated': 'err.cliOutdated',
      'package-not-ready': 'err.packageNotReady',
      'internal': 'err.internal',
    }

    function localizeError(t, error) {
      const code = error && error.code
      const message = error && error.message ? String(error.message) : ''
      const key = code && ERROR_KEYS[code]
      if (!key) return message || (code ? String(code) : t('err.internal'))
      const base = t(key)
      if (code === 'action-failed' && message && message !== code) return `${base}: ${message}`
      if ((code === 'invalid-options' || code === 'invalid-request' || code === 'invalid-vlm' || code === 'upload-failed'
        || code === 'remake-swap-image-missing') && message && message !== code) {
        return `${base}: ${message}`
      }
      return base
    }

    function jobErrorText(t, error) {
      if (!error) return ''
      const text = String(error)
      if (text === 'cli-not-installed') return t('err.cliNotInstalled')
      if (text === 'host-reloaded') return t('err.hostReloaded')
      if (text === 'analysis finished without breakdown.json') return t('app.failedNoResult')
      if (text.startsWith('interrupted:')) return t('err.interrupted')
      return text
    }

    function fmtClock(seconds) {
      const value = Number(seconds)
      if (!Number.isFinite(value) || value < 0) return '—'
      const total = Math.floor(value)
      return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
    }

    function fmtPrecise(seconds) {
      const value = Number(seconds)
      if (!Number.isFinite(value) || value < 0) return '—'
      const minutes = Math.floor(value / 60)
      const rest = value - minutes * 60
      return `${minutes}:${rest.toFixed(1).padStart(4, '0')}`
    }

    function fmtDuration(seconds) {
      const value = Number(seconds)
      if (!Number.isFinite(value)) return '—'
      return value >= 60 ? fmtClock(value) : `${value.toFixed(1)}s`
    }

    function fmtBytes(bytes) {
      const value = Number(bytes)
      if (!Number.isFinite(value) || value < 0) return '—'
      if (value < 1024) return `${value} B`
      if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
      if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`
      return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`
    }

    function fmtPercent(value) {
      const number = Number(value)
      return Number.isFinite(number) ? `${Math.round(number * 100)}%` : '—'
    }

    function fmtDate(timestamp) {
      if (!timestamp) return '—'
      try {
        return new Date(timestamp).toLocaleString()
      } catch {
        return '—'
      }
    }

    function reportLang(breakdown) {
      return breakdown && breakdown.lang === 'en' ? 'en' : 'zh'
    }

    function labelText(label, lang) {
      const entry = LABELS[label]
      if (entry) return entry[lang === 'en' ? 1 : 0]
      return label || '—'
    }

    function labelColor(label) {
      return LABEL_COLORS[label] || '#64748b'
    }

    function textKindText(kind, lang) {
      const entry = TEXT_KINDS[kind]
      return entry ? entry[lang === 'en' ? 1 : 0] : kind || '—'
    }

    function overlayText(kind, lang) {
      const entry = OVERLAY_KINDS[kind]
      return entry ? entry[lang === 'en' ? 1 : 0] : kind || '—'
    }

    function layerText(layer, lang) {
      const value = asObject(layer)
      const source = LAYER_SOURCES[value.source] ? LAYER_SOURCES[value.source][lang === 'en' ? 1 : 0] : value.source
      const band = LAYER_BANDS[value.band] ? LAYER_BANDS[value.band][lang === 'en' ? 1 : 0] : value.band
      return [textKindText(value.kind, lang), source, band].filter(Boolean).join(' · ')
    }

    function soundSourceText(group, source, fallbackZh, lang) {
      if (lang !== 'en') return fallbackZh || (SOUND_SOURCES[group] && SOUND_SOURCES[group][source] && SOUND_SOURCES[group][source][0]) || source || '—'
      const entry = SOUND_SOURCES[group] && SOUND_SOURCES[group][source]
      return entry ? entry[1] : (source || fallbackZh || '—')
    }

    function asArray(value) {
      return Array.isArray(value) ? value : []
    }

    function asObject(value) {
      return value && typeof value === 'object' ? value : {}
    }

    function findConfigField(config, key) {
      for (const category of asArray(asObject(config).categories)) {
        for (const protocol of asArray(category.protocols)) {
          for (const field of asArray(protocol.fields)) {
            if (field && field.key === key) return field
          }
        }
      }
      for (const group of asArray(asObject(config).groups)) {
        for (const field of asArray(group.fields)) {
          if (field && field.key === key) return field
        }
      }
      return null
    }

    function engineDatalist(id, options) {
      return h('datalist', { id }, asArray(options).map((value) => h('option', { key: String(value), value: String(value) })))
    }

    function stringList(value) {
      if (Array.isArray(value)) return value.map((item) => String(item)).filter(Boolean)
      if (typeof value === 'string' && value.trim()) return [value]
      return []
    }

    function toText(value) {
      if (typeof value === 'string') return value
      if (value === null || value === undefined) return ''
      try {
        return JSON.stringify(value, null, 2)
      } catch {
        return String(value)
      }
    }

    function statusTone(status) {
      if (status === 'done') return 'ok'
      if (status === 'running' || status === 'queued') return 'brand'
      if (status === 'failed') return 'error'
      if (status === 'canceled') return 'idle'
      return 'idle'
    }

    function statusText(t, status) {
      const key = `app.status.${status || 'uploaded'}`
      return t(key)
    }

    const DEFAULT_OPTIONS = {
      lang: 'zh',
      ocrLang: '',
      vlm: false,
      engine: '',
      maxVlmShots: '',
      workers: '',
      noOcr: false,
      noWhole: false,
      asrLang: '',
      noStems: false,
      noPackaging: false,
      noAsr: false,
      noSpeakers: false,
      noMoments: false,
      noSurvey: false,
    }

    function normalizeClientOptions(raw) {
      const input = asObject(raw)
      return {
        lang: input.lang === 'en' ? 'en' : 'zh',
        ocrLang: ['zh', 'en', 'ja', 'ko'].includes(input.ocrLang) ? input.ocrLang : '',
        vlm: input.vlm === true,
        engine: typeof input.engine === 'string' ? input.engine : '',
        maxVlmShots: input.maxVlmShots ? String(input.maxVlmShots) : '',
        workers: input.workers ? String(input.workers) : '',
        noOcr: input.noOcr === true,
        noWhole: input.noWhole === true,
        asrLang: input.asrLang === 'bn' || input.asrLang === 'auto' ? input.asrLang : '',
        noStems: input.noStems === true,
        noPackaging: input.noPackaging === true,
        noAsr: input.noAsr === true,
        noSpeakers: input.noSpeakers === true,
        noMoments: input.noMoments === true,
        noSurvey: input.noSurvey === true,
      }
    }

    // -----------------------------------------------------------------------
    // Icons
    // -----------------------------------------------------------------------
    const GLYPHS = {
      upload: ['M12 16V4', 'M7 9l5-5 5 5', 'M4 20h16'],
      refresh: ['M20 12a8 8 0 1 1-2.7-6', 'M20 4v5h-5'],
      play: ['M8 5l11 7-11 7z'],
      stop: ['M6 6h12v12H6z'],
      trash: ['M4 7h16', 'M9 7V4h6v3', 'M6 7l1 13h10l1-13'],
      file: ['M6 3h8l4 4v14H6z', 'M14 3v5h4'],
      external: ['M14 4h6v6', 'M20 4l-9 9', 'M18 14v6H4V6h6'],
      download: ['M12 4v12', 'M7 11l5 5 5-5', 'M4 20h16'],
      check: ['M5 12l5 5L20 7'],
      alert: ['M12 8v6', 'M12 18h.01', 'M12 3l10 18H2z'],
      film: ['M4 5h16v14H4z', 'M8 5v14', 'M16 5v14', 'M4 9h4', 'M4 15h4', 'M16 9h4', 'M16 15h4'],
      sound: ['M4 10h4l4-4v12l-4-4H4z', 'M15 9a4 4 0 0 1 0 6', 'M18 6a8 8 0 0 1 0 12'],
      layers: ['M12 3l9 5-9 5-9-5z', 'M3 12l9 5 9-5', 'M3 16l9 5 9-5'],
      sparkle: ['M12 3l2 5 5 2-5 2-2 5-2-5-5-2 5-2z'],
      clock: ['M12 7v5l3 2', 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z'],
      close: ['M6 6l12 12', 'M18 6L6 18'],
      info: ['M12 11v6', 'M12 7h.01', 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z'],
      chevron: ['M9 6l6 6-6 6'],
      copy: ['M8 8h12v12H8z', 'M16 8V4H4v12h4'],
      plus: ['M12 5v14', 'M5 12h14'],
      minus: ['M5 12h14'],
      settings: ['M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z', 'M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2 3.4-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6v.2h-4v-.2a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1-2-3.4.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.6-1H4v-4h.2a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9l-.1-.1 2-3.4.1.1a1.7 1.7 0 0 0 1.9.3 1.7 1.7 0 0 0 1-1.6V2h4v.2a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1 2 3.4-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1h.2v4h-.2a1.7 1.7 0 0 0-1.6 1z'],
    }

    function Icon({ name, size = 16, className }) {
      const paths = GLYPHS[name] || GLYPHS.info
      const solid = name === 'play' || name === 'stop' || name === 'sparkle'
      return h('svg', {
        viewBox: '0 0 24 24',
        width: size,
        height: size,
        fill: solid ? 'currentColor' : 'none',
        stroke: solid ? 'none' : 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        className,
        'aria-hidden': 'true',
      }, paths.map((d, index) => h('path', { key: index, d })))
    }

    // -----------------------------------------------------------------------
    // Primitives
    // -----------------------------------------------------------------------
    function Button({ children, onClick, variant = 'default', size = 'md', disabled = false, title, href, target, download, type = 'button' }) {
      const className = `rv-btn rv-btn-${variant} rv-btn-${size}`
      if (href) {
        return h('a', {
          className,
          href,
          target: target ?? '_blank',
          rel: 'noreferrer',
          title,
          download: download ? '' : undefined,
        }, children)
      }
      return h('button', { type, className, onClick, disabled, title }, children)
    }

    function Badge({ tone = 'idle', children, title }) {
      return h('span', { className: `rv-badge rv-badge-${tone}`, title }, children)
    }

    function Card({ children, className = '' }) {
      return h('section', { className: `rv-card ${className}`.trim() }, children)
    }

    function Field({ label, hint, children }) {
      return h('label', { className: 'rv-field' },
        h('span', { className: 'rv-field-label' }, label),
        children,
        hint ? h('span', { className: 'rv-hint' }, hint) : null)
    }

    function Select({ value, onChange, options, disabled = false }) {
      return h('select', {
        className: 'rv-select',
        value,
        disabled,
        onChange: (event) => onChange(event.target.value),
      }, options.map((option) => h('option', { key: option.value, value: option.value }, option.label)))
    }

    function Checkbox({ checked, onChange, label, hint, disabled = false }) {
      return h('label', { className: 'rv-check' },
        h('input', {
          type: 'checkbox',
          checked: Boolean(checked),
          disabled,
          onChange: (event) => onChange(event.target.checked),
        }),
        h('span', { className: 'rv-check-body' },
          h('span', { className: 'rv-check-label' }, label),
          hint ? h('span', { className: 'rv-hint' }, hint) : null))
    }

    function ProgressBar({ value, label }) {
      const known = typeof value === 'number' && Number.isFinite(value)
      const ratio = known ? Math.max(0, Math.min(1, value)) : null
      return h('div', {
        className: 'rv-progress',
        role: 'progressbar',
        'aria-label': label,
        'aria-valuemin': 0,
        'aria-valuemax': 100,
        'aria-valuenow': ratio === null ? undefined : Math.round(ratio * 100),
      }, h('div', {
        className: `rv-progress-bar${ratio === null ? ' is-indeterminate' : ''}`,
        style: ratio === null ? undefined : { width: `${ratio * 100}%` },
      }))
    }

    function Spinner({ size = 14 }) {
      return h('span', { className: 'rv-spinner', style: { width: size, height: size }, 'aria-hidden': 'true' })
    }

    function Empty({ title, text, children }) {
      return h('div', { className: 'rv-empty' },
        h('div', { className: 'rv-empty-title' }, title),
        text ? h('p', { className: 'rv-empty-text' }, text) : null,
        children ?? null)
    }

    function Notice({ tone = 'info', children, onClose, t }) {
      return h('div', { className: `rv-notice rv-notice-${tone}`, role: tone === 'error' ? 'alert' : 'status' },
        h('div', { className: 'rv-notice-body' }, children),
        onClose ? h('button', {
          type: 'button',
          className: 'rv-iconbtn',
          onClick: onClose,
          'aria-label': t('common.close'),
        }, h(Icon, { name: 'close', size: 14 })) : null)
    }

    function KV({ label, children }) {
      return [h('span', { key: 'k', className: 'rv-kv-key' }, label), h('span', { key: 'v', className: 'rv-kv-val' }, children)]
    }

    function Evidence({ items }) {
      const list = stringList(items)
      if (list.length === 0) return null
      return h('ul', { className: 'rv-evidence' }, list.map((item, index) => h('li', { key: index }, item)))
    }

    function VideoCard({ t, job, jobId, className = '' }) {
      if (!job) return null
      return h(Card, { className },
        h('div', { className: 'rv-card-title' }, t('ov.video')),
        h('video', {
          className: 'rv-video',
          controls: true,
          preload: 'metadata',
          playsInline: true,
          src: fileUrl(jobId, job.file),
        }),
        h('div', { className: 'rv-note' }, job.name))
    }

    // -----------------------------------------------------------------------
    // Upload and options
    // -----------------------------------------------------------------------
    function UploadPanel({ t, onFile, upload, disabled = false }) {
      const [dragging, setDragging] = useState(false)
      const inputRef = useRef(null)

      const pick = () => {
        if (disabled || upload) return
        if (inputRef.current) inputRef.current.click()
      }

      const accept = (file) => {
        if (!file || disabled || upload) return
        onFile(file)
      }

      return h('div', {
        className: `rv-upload${dragging ? ' is-dragging' : ''}`,
        role: 'button',
        tabIndex: disabled || upload ? -1 : 0,
        onClick: pick,
        onKeyDown: (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            pick()
          }
        },
        onDragOver: (event) => {
          event.preventDefault()
          if (!disabled && !upload) setDragging(true)
        },
        onDragLeave: () => setDragging(false),
        onDrop: (event) => {
          event.preventDefault()
          setDragging(false)
          accept(event.dataTransfer && event.dataTransfer.files ? event.dataTransfer.files[0] : null)
        },
      },
      h('input', {
        ref: inputRef,
        type: 'file',
        accept: 'video/*',
        style: { display: 'none' },
        onChange: (event) => {
          const file = event.target.files ? event.target.files[0] : null
          event.target.value = ''
          accept(file)
        },
      }),
      upload
        ? h('div', { className: 'rv-stack', style: { gap: 6 } },
          h('div', { className: 'rv-row', style: { justifyContent: 'center' } }, h(Spinner, { size: 14 }), h('span', { className: 'rv-upload-title' }, upload.name)),
          h(ProgressBar, { value: upload.total > 0 ? upload.loaded / upload.total : null, label: t('app.upload') }),
          h('div', { className: 'rv-upload-hint' }, upload.total > 0
            ? t('app.uploading', { pct: Math.round((upload.loaded / upload.total) * 100) })
            : t('app.uploadingUnknown')))
        : [
          h('div', { key: 'icon', className: 'rv-upload-icon' }, h(Icon, { name: 'upload', size: 24 })),
          h('div', { key: 'title', className: 'rv-upload-title' }, t('app.upload')),
          h('div', { key: 'hint', className: 'rv-upload-hint' }, t('app.uploadHint')),
        ])
    }

    function OptionsForm({
      t, options, onChange, onSubmit, busy, submitLabel, disabled = false,
      vlmConfig, vlmDraft, setVlmDraft, onSaveVlm, onClearVlm, vlmBusy = false,
      startBlocked = false, startBlockedText = '',
    }) {
      const [advanced, setAdvanced] = useState(false)
      const [vlmOpen, setVlmOpen] = useState(false)
      const patch = (value) => onChange({ ...options, ...value })
      const patchVlm = (value) => setVlmDraft({ ...vlmDraft, ...value })
      const protocol = vlmDraft.protocol || 'openai'
      const protocolInfo = VLM_PROTOCOLS.find((item) => item.id === protocol) || VLM_PROTOCOLS[0]
      const providerInfo = VLM_PROVIDERS.find((item) => item.id === vlmDraft.provider) || null
      const framesOnly = protocol === 'anthropic' || protocol === 'openai-responses'
      const supportsEffort = protocol === 'openai' || protocol === 'openai-responses' || protocol === 'azure'
      const baseUrl = String(vlmDraft.baseUrl || '').trim()
      const localBase = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(baseUrl)
      const keyRequired = protocol !== 'ollama' && !localBase
      const storedKey = Boolean(vlmConfig && vlmConfig.apiKeySet && !vlmDraft.clearApiKey)
      const hasKey = storedKey || String(vlmDraft.apiKey || '').trim().length > 0
      const saveProblem = !baseUrl ? t('vlm.baseUrlRequired')
        : !/^https?:\/\//i.test(baseUrl) ? t('vlm.baseUrlInvalid')
          : !String(vlmDraft.model || '').trim() ? t('vlm.modelRequired')
            : (keyRequired && !hasKey) ? t('vlm.keyRequired')
              : ''
      const apiKeyPlaceholder = vlmDraft.clearApiKey && !String(vlmDraft.apiKey || '').trim()
        ? t('vlm.keyWillClear')
        : (vlmConfig && vlmConfig.apiKeySet ? t('vlm.keySet')
          : (protocol === 'ollama' || localBase ? t('vlm.keyOptional') : ''))
      const basePlaceholder = providerInfo && providerInfo.baseUrl
        ? providerInfo.baseUrl
        : (protocol === 'azure' ? 'https://<resource>.openai.azure.com/openai/deployments/<deployment>' : 'https://...')
      const modelPlaceholder = providerInfo && providerInfo.model
        ? providerInfo.model
        : providerInfo && providerInfo.modelHintKey ? t(providerInfo.modelHintKey) : t('vlm.modelPlaceholder')
      const applyProvider = (providerId) => {
        const preset = VLM_PROVIDERS.find((item) => item.id === providerId)
        if (!preset) return
        const saved = vlmConfig
        const sameSaved = Boolean(saved && (saved.provider === providerId || (
          saved.protocol === preset.protocol && saved.baseUrl && sameBaseUrl(saved.baseUrl, preset.baseUrl)
        )))
        patchVlm({
          provider: providerId,
          protocol: preset.protocol,
          baseUrl: preset.baseUrl,
          model: preset.model,
          media: preset.media,
          reasoningEffort: ['openai', 'openai-responses', 'azure'].includes(preset.protocol) ? vlmDraft.reasoningEffort : '',
          apiVersion: preset.protocol === 'azure' ? (vlmDraft.apiVersion || '') : '',
          apiKey: '',
          clearApiKey: Boolean(saved && saved.apiKeySet && !sameSaved),
        })
      }
      const applyProtocol = (nextProtocol) => {
        if (nextProtocol === protocol) return
        applyProvider(VLM_PROTOCOL_PROVIDER[nextProtocol] || VLM_CUSTOM_BY_PROTOCOL[nextProtocol] || 'custom-openai')
      }
      const languageOptions = [
        { value: 'zh', label: t('app.langZh') },
        { value: 'en', label: t('app.langEn') },
      ]
      const ocrOptions = [
        { value: '', label: t('app.ocrAuto') },
        { value: 'zh', label: t('app.ocrZh') },
        { value: 'en', label: t('app.ocrEn') },
        { value: 'ja', label: t('app.ocrJa') },
        { value: 'ko', label: t('app.ocrKo') },
      ]
      return h(Card, { className: 'rv-options' },
        h('div', { className: 'rv-card-title' }, t('app.options')),
        h('div', { className: 'rv-note' }, t('app.optionsHint')),
        h('div', { className: 'rv-form-grid' },
          h(Field, { label: t('app.language') },
            h(Select, { value: options.lang, onChange: (value) => patch({ lang: value }), options: languageOptions, disabled })),
          h(Field, { label: t('app.ocrLang') },
            h(Select, { value: options.ocrLang, onChange: (value) => patch({ ocrLang: value }), options: ocrOptions, disabled }))),
        h(Checkbox, {
          checked: options.vlm,
          onChange: (value) => patch({ vlm: value }),
          label: t('app.vlm'),
          hint: t('app.vlmHint'),
          disabled,
        }),
        h('div', { className: 'rv-row' },
          h(Button, {
            variant: 'ghost',
            size: 'sm',
            onClick: () => setVlmOpen((value) => !value),
            disabled,
          }, h(Icon, { name: 'settings', size: 13 }), t('vlm.title'),
            h(Badge, { tone: vlmConfig && vlmConfig.configured ? 'ok' : 'warn' },
              vlmConfig && vlmConfig.configured ? t('vlm.configured') : t('vlm.notConfigured'))),
          vlmConfig && vlmConfig.configured
            ? h('span', { className: 'rv-note' }, `${vlmProtocolLabel(t, vlmConfig.protocol)}${vlmConfig.model ? ` · ${vlmConfig.model}` : ''}`)
            : null,
          vlmConfig && vlmConfig.source
            ? h('span', { className: 'rv-note' }, vlmConfig.source === 'env' ? t('vlm.sourceEnv') : vlmConfig.source === 'file' ? t('vlm.sourceFile') : t('vlm.sourceNone'))
            : null),
        vlmOpen
          ? h('div', { className: 'rv-stack' },
            !vlmConfig
              ? h('div', { className: 'rv-note' }, t('vlm.loading'))
              : [
                h('div', { key: 'note', className: 'rv-note' }, t('vlm.note')),
                h('div', { key: 'fields', className: 'rv-stack' },
                  h('div', { className: 'rv-form-grid' },
                    h(Field, { label: t('vlm.provider') },
                      h(Select, {
                        value: vlmDraft.provider,
                        onChange: applyProvider,
                        options: VLM_PROVIDERS.map((item) => ({ value: item.id, label: vlmProviderLabel(t, item.id) })),
                        disabled,
                      })),
                    h(Field, { label: t('vlm.protocol') },
                      h(Select, {
                        value: protocol,
                        onChange: applyProtocol,
                        options: VLM_PROTOCOLS.map((item) => ({ value: item.id, label: t(item.labelKey) })),
                        disabled,
                      }))),
                  h('div', { className: 'rv-note' }, t(protocolInfo.noteKey)),
                  h('div', { className: 'rv-form-grid' },
                    h(Field, { label: t('vlm.baseUrl'), hint: t('vlm.baseUrlHint') },
                      h('input', {
                        className: 'rv-input',
                        type: 'text',
                        value: vlmDraft.baseUrl,
                        placeholder: basePlaceholder,
                        disabled,
                        onChange: (event) => patchVlm({ baseUrl: event.target.value }),
                      })),
                    h(Field, { label: t('vlm.model') },
                      h('input', {
                        className: 'rv-input',
                        type: 'text',
                        value: vlmDraft.model,
                        placeholder: modelPlaceholder,
                        disabled,
                        onChange: (event) => patchVlm({ model: event.target.value }),
                      })),
                    h(Field, { label: t('vlm.apiKey') },
                      h('input', {
                        className: 'rv-input',
                        type: 'password',
                        autoComplete: 'off',
                        placeholder: apiKeyPlaceholder,
                        value: vlmDraft.apiKey,
                        disabled,
                        onChange: (event) => patchVlm({ apiKey: event.target.value }),
                      })),
                    protocol === 'azure'
                      ? h(Field, { label: t('vlm.apiVersion'), hint: '2024-10-21' },
                        h('input', {
                          className: 'rv-input',
                          type: 'text',
                          value: vlmDraft.apiVersion,
                          placeholder: '2024-10-21',
                          disabled,
                          onChange: (event) => patchVlm({ apiVersion: event.target.value }),
                        }))
                      : null,
                    h(Field, { label: t('vlm.media') },
                      h(Select, {
                        value: framesOnly ? 'frames' : (vlmDraft.media || 'both'),
                        onChange: (value) => patchVlm({ media: value }),
                        options: [
                          { value: 'both', label: t('vlm.mediaBoth') },
                          { value: 'frames', label: t('vlm.mediaFrames') },
                          { value: 'video', label: t('vlm.mediaVideo') },
                        ],
                        disabled: disabled || framesOnly,
                      })),
                    supportsEffort
                      ? h(Field, { label: t('vlm.reasoningEffort') },
                        h(Select, {
                          value: vlmDraft.reasoningEffort || '',
                          onChange: (value) => patchVlm({ reasoningEffort: value }),
                          options: [
                            { value: '', label: t('vlm.effortDefault') },
                            { value: 'low', label: t('vlm.effortLow') },
                            { value: 'medium', label: t('vlm.effortMedium') },
                            { value: 'high', label: t('vlm.effortHigh') },
                          ],
                          disabled,
                        }))
                      : null)),
                vlmConfig.apiKeySet
                  ? h(Checkbox, {
                    key: 'clear-api',
                    checked: vlmDraft.clearApiKey,
                    onChange: (value) => patchVlm(value ? { clearApiKey: true, apiKey: '' } : { clearApiKey: false }),
                    label: t('vlm.clearApi'),
                    disabled,
                  })
                  : null,
                h('div', { key: 'cloud-note', className: 'rv-note' }, t('vlm.cloudNote')),
                saveProblem ? h('div', { key: 'save-problem', className: 'rv-note rv-warn' }, saveProblem) : null,
                h('div', { key: 'actions', className: 'rv-row' },
                  h(Button, { variant: 'primary', size: 'sm', onClick: onSaveVlm, disabled: vlmBusy || disabled || Boolean(saveProblem) },
                    vlmBusy ? h(Spinner, { size: 12 }) : h(Icon, { name: 'check', size: 13 }), t('vlm.save')),
                  h(Button, { size: 'sm', onClick: onClearVlm, disabled: vlmBusy || disabled },
                    h(Icon, { name: 'trash', size: 13 }), t('vlm.clear'))),
                h('div', { key: 'env-note', className: 'rv-note' }, t('vlm.envNote')),
              ])
          : null,
        h('div', { className: 'rv-row' },
          h(Button, {
            variant: 'ghost',
            size: 'sm',
            onClick: () => setAdvanced((value) => !value),
            disabled,
          }, h(Icon, { name: advanced ? 'minus' : 'plus', size: 13 }), t('app.advanced'))),
        advanced
          ? h('div', { className: 'rv-stack' },
            h(Field, { label: t('app.engine'), hint: t('app.engineHint') },
              h('input', {
                className: 'rv-input',
                type: 'text',
                value: options.engine,
                list: 'rc-breakdown-video-engines',
                placeholder: 'jimeng-seedance2.5 / jimeng-seedance2.0 / minimax-h3',
                disabled,
                onChange: (event) => patch({ engine: event.target.value }),
              })),
            engineDatalist('rc-breakdown-video-engines', VIDEO_ENGINE_SUGGESTIONS),
            h('div', { className: 'rv-form-grid' },
              h(Checkbox, { checked: options.noOcr, onChange: (value) => patch({ noOcr: value }), label: t('app.noOcr'), disabled }),
              h(Checkbox, { checked: options.noWhole, onChange: (value) => patch({ noWhole: value }), label: t('app.noWhole'), disabled }),
              h(Checkbox, { checked: options.noStems, onChange: (value) => patch({ noStems: value }), label: t('app.noStems'), disabled }),
              h(Checkbox, { checked: options.noPackaging, onChange: (value) => patch({ noPackaging: value }), label: t('app.noPackaging'), disabled }),
              h(Checkbox, { checked: options.noAsr, onChange: (value) => patch({ noAsr: value }), label: t('app.noAsr'), disabled }),
              h(Checkbox, { checked: options.noSpeakers, onChange: (value) => patch({ noSpeakers: value }), label: t('app.noSpeakers'), disabled }),
              h(Checkbox, { checked: options.noMoments, onChange: (value) => patch({ noMoments: value }), label: t('app.noMoments'), disabled }),
              h(Checkbox, { checked: options.noSurvey, onChange: (value) => patch({ noSurvey: value }), label: t('app.noSurvey'), disabled })),
            h('div', { className: 'rv-form-grid' },
              h(Field, { label: t('app.maxVlmShots'), hint: t('app.maxVlmShotsHint') },
                h('input', {
                  className: 'rv-input',
                  type: 'number',
                  min: 1,
                  max: 2000,
                  inputMode: 'numeric',
                  value: options.maxVlmShots,
                  placeholder: '60',
                  disabled,
                  onChange: (event) => patch({ maxVlmShots: event.target.value }),
                })),
              h(Field, { label: t('app.workers'), hint: t('app.workersHint') },
                h('input', {
                  className: 'rv-input',
                  type: 'number',
                  min: 1,
                  max: 32,
                  inputMode: 'numeric',
                  value: options.workers,
                  placeholder: '6',
                  disabled,
                  onChange: (event) => patch({ workers: event.target.value }),
                })),
              h(Field, { label: t('app.asrLang') },
                h(Select, {
                  value: options.asrLang,
                  onChange: (value) => patch({ asrLang: value }),
                  options: [
                    { value: '', label: t('app.asrAuto') },
                    { value: 'bn', label: t('app.asrBn') },
                  ],
                  disabled,
                }))))
          : null,
        startBlocked ? h('div', { className: 'rv-notice rv-notice-warn', style: { margin: 0 } },
          h('div', { className: 'rv-notice-body' }, startBlockedText)) : null,
        h('div', { className: 'rv-row' },
          h(Button, { variant: 'primary', onClick: onSubmit, disabled: busy || disabled || startBlocked },
            busy ? h(Spinner, { size: 13 }) : h(Icon, { name: 'play', size: 13 }),
            submitLabel)))
    }

    // -----------------------------------------------------------------------
    // Job list and setup
    // -----------------------------------------------------------------------
    function JobList({ t, jobs, selectedId, onSelect, loading }) {
      if (loading) {
        return h('div', { className: 'rv-note rv-row' }, h(Spinner, { size: 14 }), t('common.loading'))
      }
      if (!jobs || jobs.length === 0) {
        return h('div', { className: 'rv-note' }, t('app.noJobs'))
      }
      return h('div', { className: 'rv-joblist' },
        jobs.map((job) => h('button', {
          key: job.id,
          type: 'button',
          className: `rv-job${job.id === selectedId ? ' is-active' : ''}`,
          onClick: () => onSelect(job.id),
        },
        h('div', { className: 'rv-job-top' },
          h('span', { className: 'rv-job-name' }, job.name),
          h(Badge, { tone: statusTone(job.status) }, statusText(t, job.status))),
        h('div', { className: 'rv-job-meta' },
          h('span', null, fmtDate(job.createdAt)),
          job.duration ? h('span', null, fmtDuration(job.duration)) : null,
          job.width && job.height ? h('span', null, `${job.width}×${job.height}`) : null),
        job.status === 'running' && job.progress
          ? h('div', { className: 'rv-note' }, t(STEP_KEYS[job.progress.step] || 'app.status.running'))
          : null)))
    }

    function SetupCard({ t, status, onInstall, installAsr, setInstallAsr, busy }) {
      if (!status) {
        return h('div', { className: 'rv-setup' }, h('div', { className: 'rv-side-title' }, t('app.setup')), h('div', { className: 'rv-note rv-row' }, h(Spinner, { size: 12 }), t('common.loading')))
      }
      const cli = status.cli || {}
      const ffmpeg = status.ffmpeg || {}
      const python = status.python || {}
      const asr = status.asr || {}
      const install = status.install || {}
      const installFeedback = [
        install.error ? h('div', { key: 'error', className: 'rv-note rv-danger' }, `${t('app.installFailed')}: ${install.error}`) : null,
        install.logTail ? h('details', { key: 'log', className: 'rv-file-group' },
          h('summary', null, t('app.installLog')),
          h('pre', { className: 'rv-log', style: { maxHeight: 180 } }, install.logTail)) : null,
      ]
      return h('div', { className: 'rv-setup' },
        h('div', { className: 'rv-side-title' }, t('app.setup')),
        h('div', { className: 'rv-setup-row' },
          h(Badge, { tone: cli.available ? 'ok' : 'warn', title: cli.path || t('app.cliMissing') }, `${t('app.cliOk')}${cli.available ? '' : ' ×'}`),
          h(Badge, { tone: ffmpeg.available ? 'ok' : 'warn', title: ffmpeg.version || '' }, `${t('app.ffmpegOk')}${ffmpeg.available ? '' : ' ×'}`),
          h(Badge, { tone: asr.available ? 'ok' : 'idle', title: asr.available ? t('app.asrAvailable') : t('app.asrNotInstalled') }, t('app.asrBadge')),
          h(Badge, { tone: python.available ? 'ok' : 'warn', title: python.version || '' }, `${t('app.pythonOk')}${python.available ? '' : ' ×'}`)),
        cli.available ? h('details', { className: 'rv-file-group' },
          h('summary', null, t('app.maintenance')),
          h('div', { className: 'rv-stack', style: { marginTop: 6, gap: 6 } },
            h(Checkbox, {
              checked: installAsr,
              onChange: setInstallAsr,
              label: t('app.installCliAsr'),
              disabled: install.running || busy,
            }),
            h(Button, {
              size: 'sm',
              onClick: onInstall,
              disabled: install.running || busy || !python.available,
            }, install.running ? h(Spinner, { size: 12 }) : h(Icon, { name: 'download', size: 13 }), install.running ? t('app.installRunning') : t('app.installCliUpdate'))),
          ...installFeedback) : h('div', { className: 'rv-stack', style: { gap: 6 } },
          h('div', { className: 'rv-note' }, t('app.cliMissingHint')),
          h(Checkbox, {
            checked: installAsr,
            onChange: setInstallAsr,
            label: t('app.installCliAsr'),
            disabled: install.running || busy,
          }),
          h(Button, {
            variant: 'primary',
            size: 'sm',
            onClick: onInstall,
            disabled: install.running || busy || !python.available,
          }, install.running ? h(Spinner, { size: 12 }) : h(Icon, { name: 'download', size: 13 }), install.running ? t('app.installRunning') : t('app.installCli')),
          ...installFeedback),
        ffmpeg.available ? null : h('div', { className: 'rv-note rv-warn' }, t('app.ffmpegMissing')),
        python.available ? null : h('div', { className: 'rv-note rv-warn' }, t('app.pythonMissing')))
    }

    // -----------------------------------------------------------------------
    // Job header and progress
    // -----------------------------------------------------------------------
    function JobHeader({ t, job, onRefresh, onStartClick, onCancel, onDelete, onPdf, onCancelAction, actingJobId, busy, showOptions }) {
      const done = job.status === 'done'
      const active = job.status === 'running' || job.status === 'queued'
      const reportReady = Boolean(job.reportReady)
      const pdfReady = job.pdfReady
      const acting = busy === 'plan' || busy === 'pdf' || busy === 'vlm'
      return h('div', { className: 'rv-header' },
        h('div', { className: 'rv-stack', style: { gap: 4, minWidth: 0 } },
          h('h1', { className: 'rv-title' }, job.name),
          h('div', { className: 'rv-sub' },
            h(Badge, { tone: statusTone(job.status) }, statusText(t, job.status)),
            h('span', null, fmtDate(job.createdAt)),
            job.duration ? h('span', null, fmtDuration(job.duration)) : null,
            job.width && job.height ? h('span', null, `${job.width}×${job.height}`) : null,
            job.fps ? h('span', null, `${Number(job.fps).toFixed(2)} fps`) : null)),
        h('div', { className: 'rv-actions' },
          h(Button, { variant: 'ghost', size: 'sm', onClick: onRefresh, title: t('common.refresh') }, h(Icon, { name: 'refresh', size: 14 }), t('common.refresh')),
          reportReady ? h(Button, { href: fileUrl(job.id, 'out/report.html'), size: 'sm' }, h(Icon, { name: 'external', size: 13 }), t('app.openReport')) : null,
          reportReady ? h(Button, { href: downloadUrl(job.id, 'out/report.html'), download: true, size: 'sm' }, h(Icon, { name: 'download', size: 13 }), t('app.downloadReport')) : null,
          (busy === 'plan' || busy === 'pdf') && actingJobId === job.id ? h(Button, { variant: 'ghost', size: 'sm', onClick: onCancelAction }, h(Icon, { name: 'stop', size: 13 }), t('app.cancelAction')) : null,
          done && !pdfReady ? h(Button, { size: 'sm', onClick: onPdf, disabled: busy !== '' }, busy === 'pdf' ? h(Spinner, { size: 12 }) : h(Icon, { name: 'file', size: 13 }), t('app.exportPdf')) : null,
          done && pdfReady ? h(Button, { href: fileUrl(job.id, 'out/report.pdf'), size: 'sm' }, h(Icon, { name: 'file', size: 13 }), t('app.pdfReady')) : null,
          !active && !showOptions ? h(Button, { size: 'sm', onClick: onStartClick, disabled: busy === 'start' || acting }, h(Icon, { name: 'play', size: 13 }), done ? t('app.rerun') : t('app.start')) : null,
          active ? h(Button, { variant: 'danger', size: 'sm', onClick: onCancel, disabled: busy === 'cancel' || acting }, busy === 'cancel' ? h(Spinner, { size: 12 }) : h(Icon, { name: 'stop', size: 13 }), t('app.cancelJob')) : null,
          h(Button, { variant: 'danger', size: 'sm', onClick: onDelete, disabled: active || busy === 'delete' || acting }, h(Icon, { name: 'trash', size: 13 }), t('app.delete'))))
    }

    function ProgressCard({ t, job, progress, logTail, logOpen, setLogOpen }) {
      const queued = job.status === 'queued'
      const stepKey = progress && STEP_KEYS[progress.step] ? STEP_KEYS[progress.step] : null
      const stepText = queued ? t('app.status.queued') : (stepKey ? t(stepKey) : t('app.status.running'))
      const total = progress && Number(progress.total)
      const done = progress && Number(progress.done)
      const ratio = !queued && total > 0 && Number.isFinite(done) ? done / total : null
      const elapsed = job.startedAt ? Math.max(0, Math.round((Date.now() - job.startedAt) / 1000)) : null
      return h(Card, { className: 'rv-progress-card' },
        h('div', { className: 'rv-row', style: { justifyContent: 'space-between' } },
          h('div', { className: 'rv-card-title' }, t('app.progress')),
          elapsed !== null ? h('span', { className: 'rv-note' }, t('app.elapsed', { n: elapsed })) : null),
        h('div', { className: 'rv-row' },
          h(Spinner, { size: 14 }),
          h('strong', null, stepText)),
        h(ProgressBar, { value: ratio, label: stepText }),
        h('div', { className: 'rv-note' }, queued ? t('app.queuedHint') : t('app.runningHint')),
        h('div', { className: 'rv-row' },
          h(Button, { variant: 'ghost', size: 'sm', onClick: () => setLogOpen((value) => !value) },
            h(Icon, { name: 'file', size: 13 }),
            logOpen ? t('app.hideLog') : t('app.showLog'))),
        logOpen ? h('pre', { className: 'rv-log' }, logTail || t('common.loading')) : null)
    }

    // -----------------------------------------------------------------------
    // Overview
    // -----------------------------------------------------------------------
    function OverviewTab({ t, job, breakdown }) {
      const summary = asObject(breakdown.summary)
      const source = asObject(breakdown.source)
      const mix = asArray(summary.production_mix)
      const real = asObject(summary.real_material)
      const lang = reportLang(breakdown)
      const audio = asObject(breakdown.audio)
      const audioAsset = asObject(breakdown.assets).audio_timeline
      const audioPresent = audio.has_audio !== false
      const waveAvailable = audioPresent && Boolean(audioAsset)
      const vlmInfo = asObject(asObject(breakdown.analysis).vlm)
      const vlmStatus = vlmInfo.status || (vlmInfo.used ? 'ok' : 'off')
      const vlmActive = vlmStatus === 'ok' || vlmStatus === 'partial'
      const vlmStatusKey = vlmStatus === 'ok' ? 'ov.vlmActive'
        : vlmStatus === 'partial' ? 'ov.vlmPartial'
          : vlmStatus === 'failed' ? 'ov.vlmFailed'
            : vlmStatus === 'not_configured' ? 'ov.vlmNotConfigured'
              : 'ov.vlmOff'
      const vlmTone = vlmStatus === 'ok' ? 'ok'
        : vlmStatus === 'partial' ? 'warn'
          : vlmStatus === 'failed' ? 'error'
            : vlmStatus === 'not_configured' ? 'warn'
              : 'idle'
      const overlays = asArray(summary.overlay_kinds)
      const realKinds = Object.entries(asObject(real.kinds))
      const narrative = asArray(breakdown.narrative)
      const transitions = asObject(summary.transitions)
      const rhythm = asObject(breakdown.rhythm)
      const survey = asObject(breakdown.survey)
      const scenes = asArray(survey.scenes)
      const rhythmItems = []
      if (transitions.cut !== undefined) rhythmItems.push([t('ov.cutCount'), transitions.cut])
      if (transitions.start !== undefined) rhythmItems.push([t('ov.startCount'), transitions.start])
      if (summary.avg_shot_s !== undefined) rhythmItems.push([t('ov.avgShot'), fmtDuration(summary.avg_shot_s)])
      if (rhythm.cuts_per_min !== undefined) rhythmItems.push([t('ov.cutsPerMin'), rhythm.cuts_per_min])
      if (audio.beat_synced_edit !== undefined) rhythmItems.push([t('ov.beatSync'), audio.beat_synced_edit ? t('common.yes') : t('common.no')])
      if (survey.shots_estimate !== undefined) rhythmItems.push([t('ov.shotsEstimate'), survey.shots_estimate])
      if (survey.rounds !== undefined) rhythmItems.push([t('ov.surveyRounds'), survey.rounds])
      if (asArray(survey.cuts).length > 0) rhythmItems.push([t('ov.surveyCuts'), asArray(survey.cuts).length])
      const lowConfidence = asArray(breakdown.shots).filter((shot) => {
        const base = asObject(shot.base)
        return typeof base.confidence === 'number' && base.confidence < 0.6
      }).length
      return h('div', { className: 'rv-stack' },
        h(Card, { className: 'rv-verdict' },
          h('div', { className: 'rv-card-title' }, t('ov.verdict')),
          h('p', { className: 'rv-verdict-text' }, summary.verdict || '—'),
          h('div', { className: 'rv-stats' },
            h('div', { className: 'rv-stat' }, h('span', { className: 'rv-stat-label' }, t('ov.confidence')), h('span', { className: 'rv-stat-value' }, fmtPercent(summary.confidence))),
            h('div', { className: 'rv-stat' }, h('span', { className: 'rv-stat-label' }, t('ov.shots')), h('span', { className: 'rv-stat-value' }, summary.shots ?? '—')),
            h('div', { className: 'rv-stat' }, h('span', { className: 'rv-stat-label' }, t('ov.duration')), h('span', { className: 'rv-stat-value' }, fmtDuration(summary.duration))),
            h('div', { className: 'rv-stat' }, h('span', { className: 'rv-stat-label' }, t('ov.avgShot')), h('span', { className: 'rv-stat-value' }, fmtDuration(summary.avg_shot_s))),
            h('div', { className: 'rv-stat' }, h('span', { className: 'rv-stat-label' }, t('ov.vlm')), h('span', { className: 'rv-stat-value' }, h(Badge, { tone: vlmTone }, t(vlmStatusKey)))))),
        vlmStatus === 'off' ? h('div', { className: 'rv-notice rv-notice-warn', style: { margin: 0 } },
          h('div', { className: 'rv-notice-body' }, t('ov.vlmHint'))) : null,
        mix.length > 0 ? h(Card, null,
          h('div', { className: 'rv-card-title' }, t('ov.mix')),
          mix.map((item) => h('div', { key: item.label, className: 'rv-mix-row' },
            h('div', { className: 'rv-mix-head' },
              h('span', null, labelText(item.label, lang)),
              h('span', { className: 'rv-note' }, `${fmtDuration(item.seconds)} · ${fmtPercent(item.ratio)}`)),
            h('div', { className: 'rv-mix-bar' },
              h('div', { className: 'rv-mix-fill', style: { width: `${Math.max(2, Math.round((Number(item.ratio) || 0) * 100))}%`, background: labelColor(item.label) } }))))) : null,
        h('div', { className: 'rv-grid' },
          h(Card, null,
            h('div', { className: 'rv-card-title' }, t('ov.realMaterial')),
            real.seconds ? h('div', { className: 'rv-stack', style: { gap: 4 } },
              h('div', null, `${fmtDuration(real.seconds)} · ${fmtPercent(real.ratio)}`),
              h('div', { className: 'rv-note' }, `${t('ov.shots')}: ${asArray(real.shots).map((n) => `#${n}`).join(', ') || '—'}`),
              realKinds.length > 0 ? h('div', { className: 'rv-chips' }, realKinds.map(([name, seconds]) => h('span', { key: name, className: 'rv-chip' }, `${name} ${fmtDuration(seconds)}`))) : null)
              : h('div', { className: 'rv-note' }, t('ov.noRealMaterial'))),
          h(Card, null,
            h('div', { className: 'rv-card-title' }, t('ov.overlays')),
            overlays.length > 0 ? h('div', { className: 'rv-chips' }, overlays.map((kind) => h('span', { key: kind, className: 'rv-chip' }, overlayText(kind, lang)))) : h('div', { className: 'rv-note' }, '—'),
            lowConfidence > 0 ? h('div', { className: 'rv-note rv-warn' }, t('ov.lowConfidence', { n: lowConfidence })) : h('div', { className: 'rv-note rv-ok' }, t('ov.noLowConfidence')))),
        h(Card, null,
          h('div', { className: 'rv-card-title' }, t('ov.source')),
          h('div', { className: 'rv-kv' },
            h(KV, { label: t('ov.resolution') }, `${source.width || '—'}×${source.height || '—'}`),
            h(KV, { label: t('ov.fps') }, source.fps ? Number(source.fps).toFixed(2) : '—'),
            h(KV, { label: t('ov.aspect') }, source.aspect_ratio || '—'),
            h(KV, { label: t('ov.duration') }, fmtDuration(source.duration)))),
        h(VideoCard, { t, job, jobId: job.id }),
        h('div', { className: 'rv-grid' },
          h(Card, null,
            h('div', { className: 'rv-card-title' }, t('ov.storyboard')),
            h('img', { className: 'rv-image', src: fileUrl(job.id, 'out/storyboard.jpg'), alt: t('ov.storyboard'), loading: 'lazy' })),
          h(Card, null,
            h('div', { className: 'rv-card-title' }, t('ov.audioWave')),
            waveAvailable
              ? h('img', {
                className: 'rv-image',
                src: fileUrl(job.id, `out/${audioAsset}`),
                alt: t('ov.audioWave'),
                loading: 'lazy',
                onError: (event) => { event.currentTarget.style.display = 'none' },
              })
              : h('div', { className: 'rv-note' }, audioPresent ? t('sound.noWave') : t('sound.noAudio')))),
        narrative.length > 0
          ? h(Card, null,
            h('div', { className: 'rv-card-title' }, t('ov.narrative')),
            h('div', { className: 'rv-table-wrap' },
              h('table', { className: 'rv-table' },
                h('thead', null, h('tr', null,
                  h('th', null, t('ov.time')),
                  h('th', null, t('ov.shots')),
                  h('th', null, t('ov.role')),
                  h('th', null, t('ov.point')))),
                h('tbody', null, narrative.map((beat, index) => h('tr', { key: index },
                  h('td', null, `${fmtPrecise(beat.start)} – ${fmtPrecise(beat.end)}`),
                  h('td', null, asArray(beat.shots).map((n) => `#${n}`).join(', ') || '—'),
                  h('td', null, beat.role_zh || beat.role || '—'),
                  h('td', null, asArray(beat.points).join(' / ') || '—')))))))
          : h(Card, null,
            h('div', { className: 'rv-card-title' }, t('ov.narrative')),
            h('div', { className: 'rv-note' }, t('ov.narrativeEmpty'))),
        (rhythmItems.length > 0 || scenes.length > 0) ? h(Card, null,
          h('div', { className: 'rv-card-title' }, t('ov.rhythm')),
          rhythmItems.length > 0
            ? h('div', { className: 'rv-kv' }, rhythmItems.flatMap(([label, value], index) => [
              h('span', { key: `k${index}`, className: 'rv-kv-key' }, label),
              h('span', { key: `v${index}`, className: 'rv-kv-val' }, String(value)),
            ]))
            : null,
          scenes.length > 0
            ? h('div', { className: 'rv-chips' }, scenes.map((scene, index) => h('span', { key: index, className: 'rv-chip' },
              typeof scene === 'string' ? scene : (scene && (scene.name || scene.title)) || toText(scene))))
            : null) : null,
        summary.production ? h(Card, null,
          h('div', { className: 'rv-card-title' }, t('ov.production')),
          h('div', null, summary.production)) : null,
        (summary.vlm || !vlmActive) ? h(Card, null,
          h('div', { className: 'rv-card-title' }, t('ov.vlmNote')),
          h('div', { className: 'rv-row' }, h(Badge, { tone: vlmTone }, t(vlmStatusKey))),
          summary.vlm ? h('div', { className: 'rv-note' }, summary.vlm) : null,
          !vlmActive ? h('div', { className: 'rv-note' }, t('ov.agentReviewHint')) : null) : null,
        h('div', { className: 'rv-row' },
          h(Button, { href: fileUrl(job.id, 'out/report.html') }, h(Icon, { name: 'external', size: 13 }), t('ov.reportLink')),
          h(Button, { href: downloadUrl(job.id, 'out/report.md'), download: true }, h(Icon, { name: 'download', size: 13 }), t('app.downloadReport'))),
        h('div', { className: 'rv-note' }, t('ov.fullReportHint')))
    }

    // -----------------------------------------------------------------------
    // Shots
    // -----------------------------------------------------------------------
    function ShotCard({ t, job, shot, lang }) {
      const base = asObject(shot.base)
      const label = base.label || 'unknown'
      const confidence = typeof base.confidence === 'number' ? base.confidence : null
      const evidence = stringList(base.evidence)
      const tracks = asArray(asObject(shot.text).tracks)
      const material = asObject(shot.material)
      const vlm = asObject(shot.vlm)
      const review = asObject(shot.review)
      const vlmDescription = vlm.description || ''
      const vlmEvidence = stringList(vlm.evidence)
      const reviewDescription = review.description || ''
      const reviewEvidence = stringList(review.evidence)
      const reviewed = Boolean(vlmDescription || vlmEvidence.length || reviewDescription || reviewEvidence.length || shot.survey_look)
      const sheet = asObject(shot.assets).sheet || `shots/${shot.id}.jpg`
      const aspects = asObject(shot.aspects)
      const aspectRows = []
      const addAspect = (key, titleKey, fields) => {
        const result = asObject(asObject(aspects[key]).result)
        const values = []
        for (const [field, labelKey] of fields) {
          const value = result[field]
          if (value === undefined || value === null || value === '') continue
          values.push([t(labelKey), toText(value)])
        }
        if (values.length > 0) aspectRows.push([t(titleKey), values])
      }
      addAspect('framing', 'shot.framing', [
        ['shot_size', 'shot.shotSize'], ['camera_angle', 'shot.angle'], ['position', 'shot.position'], ['subject', 'shot.subject'],
      ])
      addAspect('camera', 'shot.camera', [['support_zh', 'shot.support'], ['move', 'shot.move']])
      addAspect('lighting', 'shot.lighting', [
        ['setup_name', 'shot.setup'], ['key_direction', 'shot.key'], ['quality', 'shot.quality'],
        ['color_temp', 'shot.colorTemp'], ['separation', 'shot.separation'],
      ])
      addAspect('grade', 'shot.grade', [['look', 'shot.look'], ['saturation', 'shot.saturation'], ['contrast', 'shot.contrast']])
      const performance = Object.keys(asObject(vlm.performance)).length > 0
        ? asObject(vlm.performance)
        : asObject(review.performance)
      const performanceValues = []
      for (const [field, labelKey] of [
        ['who', 'shot.who'], ['emotion', 'shot.emotion'], ['intensity', 'shot.intensity'],
        ['face', 'shot.face'], ['body', 'shot.body'], ['arc', 'shot.arc'],
        ['voice', 'shot.voice'], ['move', 'shot.move'],
      ]) {
        const value = performance[field]
        if (value !== undefined && value !== null && value !== '') performanceValues.push([t(labelKey), toText(value)])
      }
      if (performanceValues.length > 0) aspectRows.push([t('shot.performance'), performanceValues])
      const layers = asArray(shot.layers)
      const element = `${job.id}-${shot.index}`
      return h('article', { className: 'rv-shot', id: `rv-shot-${element}` },
        h('div', { className: 'rv-shot-head' },
          h('div', { className: 'rv-shot-title' },
            h('span', { className: 'rv-shot-index' }, `#${shot.index}`),
            h('span', { className: 'rv-shot-time' }, `${fmtPrecise(shot.start)} – ${fmtPrecise(shot.end)} · ${fmtDuration(shot.duration)}`)),
          h('div', { className: 'rv-row' },
            h(Badge, { tone: 'brand' }, labelText(label, lang)),
            confidence !== null ? h(Badge, { tone: confidence < 0.6 ? 'warn' : 'ok' }, fmtPercent(confidence)) : null)),
        h('div', { className: 'rv-shot-body' },
          h('div', null,
            h('img', { className: 'rv-shot-image', src: fileUrl(job.id, `out/${sheet}`), alt: `${t('shots.shot', { n: shot.index })} ${t('shots.sheet')}`, loading: 'lazy' })),
          h('div', { className: 'rv-shot-info' },
            shot.verdict ? h('div', null, h('strong', null, `${t('shots.verdict')}: `), shot.verdict) : null,
            vlmDescription ? h('div', null, h('strong', null, `${t('shots.description')}: `), vlmDescription) : null,
            reviewDescription ? h('div', null, h('strong', null, `${t('shots.description')}: `), reviewDescription) : null,
            material.origin_zh || material.origin ? h('div', { className: 'rv-row' },
              h('span', { className: 'rv-note' }, `${t('shots.material')}:`),
              h(Badge, { tone: material.has_real_material ? 'warn' : 'idle' }, material.origin_zh || material.origin || '—'),
              material.uncertain ? h(Badge, { tone: 'warn' }, t('shots.unconfirmed')) : null) : null,
            evidence.length > 0 ? h('div', null,
              h('div', { className: 'rv-note' }, t('shots.evidence')),
              h(Evidence, { items: evidence })) : null,
            vlmEvidence.length > 0 ? h('div', null,
              h('div', { className: 'rv-note' }, 'VLM'),
              h(Evidence, { items: vlmEvidence })) : null,
            reviewEvidence.length > 0 ? h('div', null,
              h('div', { className: 'rv-note' }, 'review'),
              h(Evidence, { items: reviewEvidence })) : null,
            aspectRows.length > 0 ? h('div', { className: 'rv-aspects' },
              h('div', { className: 'rv-note' }, t('shot.aspects')),
              aspectRows.map(([title, values], index) => h('div', { key: index, className: 'rv-aspect-block' },
                h('div', { className: 'rv-aspect-title' }, title),
                h('div', { className: 'rv-aspect-values' }, values.map(([label, value], valueIndex) => h('span', { key: valueIndex, className: 'rv-chip' }, `${label}: ${value}`)))))) : null,
            layers.length > 0 ? h('div', { className: 'rv-stack', style: { gap: 4 } },
              h('div', { className: 'rv-note' }, t('shot.layers')),
              h('div', { className: 'rv-chips' }, layers.slice(0, 8).map((layer, index) => h('span', { key: index, className: 'rv-chip' }, layerText(layer, lang))))) : null,
            tracks.length > 0 ? h('div', { className: 'rv-stack', style: { gap: 4 } },
              h('div', { className: 'rv-note' }, t('shots.text')),
              tracks.slice(0, 6).map((track, index) => h('div', { key: index, className: 'rv-text-track' },
                h('span', { className: 'rv-text-kind' }, textKindText(track.kind, lang)),
                h('span', { className: 'rv-text-body' }, stringList(track.texts).slice(0, 4).join(' / '))))) : null,
            !reviewed ? h('div', { className: 'rv-note' }, t('shots.noVlm')) : null)))
    }

    function ShotsTab({ t, job, breakdown }) {
      const shots = asArray(breakdown.shots)
      const lang = reportLang(breakdown)
      const source = asObject(breakdown.source)
      const total = Number(source.duration) || shots.reduce((sum, shot) => sum + (Number(shot.duration) || 0), 0) || 1
      const labels = []
      const seen = new Set()
      for (const shot of shots) {
        const label = asObject(shot.base).label
        if (label && !seen.has(label)) {
          seen.add(label)
          labels.push(label)
        }
      }
      const scrollToShot = (index) => {
        const element = document.getElementById(`rv-shot-${job.id}-${index}`)
        if (element) element.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }
      return h('div', { className: 'rv-stack' },
        h('div', { className: 'rv-row', style: { justifyContent: 'space-between' } },
          h('div', { className: 'rv-card-title' }, t('shots.timeline')),
          h('span', { className: 'rv-note' }, t('shots.count', { n: shots.length }))),
        shots.length > 0 ? h('div', { className: 'rv-timeline', role: 'group', 'aria-label': t('shots.timeline') },
          shots.map((shot) => h('button', {
            key: shot.id,
            type: 'button',
            className: 'rv-timeline-seg',
            title: `#${shot.index} ${labelText(asObject(shot.base).label, lang)} ${fmtPrecise(shot.start)}–${fmtPrecise(shot.end)}`,
            style: { width: `${Math.max(0.5, ((Number(shot.duration) || 0) / total) * 100)}%`, background: labelColor(asObject(shot.base).label) },
            onClick: () => scrollToShot(shot.index),
          }))) : null,
        labels.length > 0 ? h('div', { className: 'rv-legend' },
          labels.map((label) => h('span', { key: label }, h('span', { className: 'rv-legend-dot', style: { background: labelColor(label) } }), labelText(label, lang)))) : null,
        shots.length === 0
          ? h('div', { className: 'rv-note' }, t('shots.noData'))
          : shots.map((shot) => h(ShotCard, { key: shot.id, t, job, shot, lang })))
    }

    // -----------------------------------------------------------------------
    // Sound
    // -----------------------------------------------------------------------
    function SoundTab({ t, job, breakdown }) {
      const audio = asObject(breakdown.audio)
      const sources = asObject(breakdown.sound_sources)
      const stems = asObject(breakdown.stems)
      const speech = asObject(breakdown.speech)
      const speakers = asObject(breakdown.speakers)
      const lang = reportLang(breakdown)
      const hasAudio = audio.has_audio !== false
      const audioAsset = asObject(breakdown.assets).audio_timeline
      const key = asObject(audio.music).key
      const keyText = key ? `${key.tonic || ''} ${key.mode || ''}`.trim() : '—'
      const lines = asArray(speech.lines)
      const speakerTracks = Object.entries(asObject(speakers.tracks))
      const stemNames = ['original', 'vocals', 'music'].filter((name) => stems[name])
      const sourceCard = (group, title) => {
        const value = asObject(sources[group])
        const evidence = stringList(value.evidence)
        const confirm = stringList(value.how_to_confirm)
        if (!value.source && !value.source_zh && evidence.length === 0) return null
        return h(Card, { key: group },
          h('div', { className: 'rv-card-title' }, title),
          h('div', { className: 'rv-row' },
            h(Badge, { tone: value.source && value.source !== 'unknown' ? 'brand' : 'idle' }, soundSourceText(group, value.source, value.source_zh, lang))),
          evidence.length > 0 ? h('div', { className: 'rv-stack', style: { gap: 4 } },
            h('div', { className: 'rv-note' }, t('sound.evidence')),
            h(Evidence, { items: evidence })) : null,
          confirm.length > 0 ? h('div', { className: 'rv-stack', style: { gap: 4 } },
            h('div', { className: 'rv-note' }, t('sound.howConfirm')),
            h(Evidence, { items: confirm })) : null)
      }
      return h('div', { className: 'rv-stack' },
        !hasAudio ? h('div', { className: 'rv-notice rv-notice-warn', style: { margin: 0 } }, h('div', { className: 'rv-notice-body' }, t('sound.noAudio'))) : null,
        hasAudio && audioAsset ? h(Card, null,
          h('div', { className: 'rv-card-title' }, t('sound.wave')),
          h('img', { className: 'rv-image', src: fileUrl(job.id, `out/${audioAsset}`), alt: t('sound.wave'), loading: 'lazy' })) : null,
        h(Card, null,
          h('div', { className: 'rv-card-title' }, t('sound.title')),
          h('div', { className: 'rv-kv' },
            h(KV, { label: t('sound.videoType') }, asObject(sources.format_context).video_type_zh || '—'),
            h(KV, { label: t('sound.voice') }, asObject(audio.voice).present ? t('sound.yes') : t('sound.no')),
            h(KV, { label: t('sound.musicSource') }, asObject(audio.music).present ? t('sound.yes') : t('sound.no')),
            h(KV, { label: t('sound.sfx') }, `${t('sound.sfxCount', { n: Number(asObject(audio.sfx).count) || 0 })}${asObject(audio.sfx).count ? '' : ` · ${t('sound.sfxNone')}`}`),
            h(KV, { label: t('sound.bpm') }, audio.tempo_bpm ? Number(audio.tempo_bpm).toFixed(1) : '—'),
            h(KV, { label: t('sound.key') }, keyText),
            h(KV, { label: t('sound.beatSync') }, audio.beat_synced_edit ? t('sound.yes') : t('sound.no')))),
        h('div', { className: 'rv-grid' },
          sourceCard('voice', t('sound.voice')),
          sourceCard('music', t('sound.musicSource')),
          sourceCard('sfx', t('sound.sfxSource'))),
        h(Card, null,
          h('div', { className: 'rv-card-title' }, t('sound.stems')),
          stemNames.length === 0 && speakerTracks.length === 0
            ? h('div', { className: 'rv-note' }, t('sound.noStems'))
            : h('div', { className: 'rv-stack' },
              stemNames.map((name) => h('div', { key: name, className: 'rv-audio-row' },
                h('div', { className: 'rv-audio-label' }, t(`sound.${name}`)),
                h('audio', { controls: true, preload: 'none', src: fileUrl(job.id, `out/stems/${stems[name]}`) }))),
              speakerTracks.map(([name, file]) => h('div', { key: name, className: 'rv-audio-row' },
                h('div', { className: 'rv-audio-label' }, `${t('sound.speakers')} ${name}`),
                h('audio', { controls: true, preload: 'none', src: fileUrl(job.id, `out/stems/${file}`) }))))),
        h(Card, null,
          h('div', { className: 'rv-card-title' }, t('sound.speech')),
          lines.length === 0
            ? h('div', { className: 'rv-note' }, speech.ok === false ? `${t('sound.noSpeech')}${speech.reason ? ` (${speech.reason})` : ''}` : t('sound.noSpeech'))
            : h('div', { className: 'rv-stack' },
              h('div', { className: 'rv-table-wrap' },
                h('table', { className: 'rv-table' },
                  h('thead', null, h('tr', null,
                    h('th', null, t('pack.time')),
                    h('th', null, t('sound.speakers')),
                    h('th', null, t('sound.speech')))),
                  h('tbody', null, lines.slice(0, 500).map((line, index) => h('tr', { key: index },
                    h('td', null, `${fmtPrecise(line.t0)} – ${fmtPrecise(line.t1)}`),
                    h('td', null, line.speaker || '—'),
                    h('td', null, line.text || '—')))))),
              lines.length > 500 ? h('div', { className: 'rv-row' },
                h('span', { className: 'rv-note' }, t('sound.showingLines', { shown: 500, total: lines.length })),
                h(Button, { size: 'sm', variant: 'ghost', href: fileUrl(job.id, 'out/breakdown.json') }, 'breakdown.json')) : null,
              h('div', { className: 'rv-note' }, t('sound.speechNote')))))
    }

    // -----------------------------------------------------------------------
    // Packaging
    // -----------------------------------------------------------------------
    function PackagingTab({ t, job, breakdown }) {
      const pack = breakdown.packaging
      const lang = reportLang(breakdown)
      if (!pack) {
        return h('div', { className: 'rv-note' }, t('pack.none'))
      }
      const cues = asArray(pack.text_cues)
      const stickers = asArray(pack.stickers)
      const sfx = asArray(pack.sfx_anchored)
      const files = asObject(pack.files)
      const counts = asObject(asObject(pack.counts).text)
      const summary = stringList(pack.summary_zh)
      const styleBits = (style) => {
        const value = asObject(style)
        const bits = []
        if (value.fill) bits.push(h('span', { key: 'f' }, h('span', { className: 'rv-swatch', style: { background: value.fill } }), value.fill))
        if (value.stroke) bits.push(h('span', { key: 's' }, h('span', { className: 'rv-swatch', style: { background: value.stroke } }), value.stroke))
        if (value.weight) bits.push(h('span', { key: 'w' }, `w ${value.weight}`))
        return bits.length > 0 ? h('span', { className: 'rv-row', style: { gap: 6 } }, bits) : '—'
      }
      return h('div', { className: 'rv-stack' },
        summary.length > 0 ? h(Card, null,
          h('div', { className: 'rv-card-title' }, t('pack.summary')),
          h('ul', { className: 'rv-evidence' }, summary.map((item, index) => h('li', { key: index }, item)))) : null,
        h(Card, null,
          h('div', { className: 'rv-card-title' }, t('pack.subtitles')),
          h('div', { className: 'rv-chips' }, Object.entries(counts).map(([kind, count]) => h('span', { key: kind, className: 'rv-chip' }, `${textKindText(kind, lang)} ${count}`))),
          h('div', { className: 'rv-note' }, t('pack.subtitleCount', { n: cues.length })),
          cues.length > 0 ? h('div', { className: 'rv-table-wrap' },
            h('table', { className: 'rv-table' },
              h('thead', null, h('tr', null,
                h('th', null, t('pack.time')),
                h('th', null, t('pack.kind')),
                h('th', null, t('pack.text')),
                h('th', null, t('pack.style')))),
              h('tbody', null, cues.slice(0, 400).map((cue, index) => h('tr', { key: cue.id || index },
                h('td', null, `${fmtPrecise(cue.t0)} – ${fmtPrecise(cue.t1)}`),
                h('td', null, textKindText(cue.kind, lang)),
                h('td', null, cue.text || '—'),
                h('td', null, styleBits(cue.style))))))) : null,
          cues.length > 400 ? h('div', { className: 'rv-row' },
            h('span', { className: 'rv-note' }, t('pack.showingCues', { shown: 400, total: cues.length })),
            h(Button, { size: 'sm', variant: 'ghost', href: fileUrl(job.id, 'out/breakdown.json') }, 'breakdown.json')) : null,
          files.srt || files.ass || files.timeline ? h('div', { className: 'rv-row' },
            files.srt ? h(Button, { size: 'sm', href: downloadUrl(job.id, `out/${files.srt}`), download: true }, t('pack.srt')) : null,
            files.ass ? h(Button, { size: 'sm', href: downloadUrl(job.id, `out/${files.ass}`), download: true }, t('pack.ass')) : null,
            files.timeline ? h(Button, { size: 'sm', href: fileUrl(job.id, `out/${files.timeline}`) }, t('pack.timeline')) : null) : null),
        h(Card, null,
          h('div', { className: 'rv-card-title' }, t('pack.stickers')),
          h('div', { className: 'rv-note' }, t('pack.stickerCount', { n: stickers.length })),
          stickers.length === 0
            ? h('div', { className: 'rv-note' }, t('pack.noStickers'))
            : h('div', { className: 'rv-grid' }, stickers.map((sticker, index) => h('div', { key: sticker.id || index, className: 'rv-unit' },
              sticker.image ? h('img', { className: 'rv-image', src: fileUrl(job.id, `out/${sticker.image}`), alt: sticker.kind_zh || sticker.kind || 'sticker', loading: 'lazy' }) : null,
              h('div', { className: 'rv-row' },
                h(Badge, { tone: 'brand' }, sticker.kind_zh || sticker.kind || '—'),
                h('span', { className: 'rv-note' }, `${fmtPrecise(sticker.t0)} – ${fmtPrecise(sticker.t1)}`)),
              sticker.anchor && sticker.anchor.text ? h('div', { className: 'rv-note' }, `${t('pack.anchor')}: ${sticker.anchor.text}`) : null,
              h('div', { className: 'rv-note' }, `${t('pack.confidence')}: ${sticker.confidence || '—'}`))))),
        h(Card, null,
          h('div', { className: 'rv-card-title' }, t('pack.sfx')),
          sfx.length === 0
            ? h('div', { className: 'rv-note' }, t('pack.noSfx'))
            : h('div', { className: 'rv-table-wrap' },
              h('table', { className: 'rv-table' },
                h('thead', null, h('tr', null,
                  h('th', null, t('pack.time')),
                  h('th', null, t('pack.kind')),
                  h('th', null, t('pack.anchor')),
                  h('th', null, t('pack.confidence')))),
                h('tbody', null, sfx.slice(0, 300).map((item, index) => h('tr', { key: index },
                  h('td', null, fmtPrecise(item.t)),
                  h('td', null, item.type || '—'),
                  h('td', null, item.anchor || '—'),
                  h('td', null, item.confidence || '—')))))),
          sfx.length > 300 ? h('div', { className: 'rv-row' },
            h('span', { className: 'rv-note' }, t('pack.showingSfx', { shown: 300, total: sfx.length })),
            h(Button, { size: 'sm', variant: 'ghost', href: fileUrl(job.id, 'out/packaging/timeline.json') }, 'timeline.json')) : null))
    }

    // -----------------------------------------------------------------------
    // Moments
    // -----------------------------------------------------------------------
    function MomentsTab({ t, job, breakdown }) {
      const moments = breakdown.moments
      if (!moments) {
        return h('div', { className: 'rv-note' }, t('mom.none'))
      }
      const items = asArray(moments.items)
      const hints = asArray(moments.hints)
      const measured = asArray(moments.measured)
      return h('div', { className: 'rv-stack' },
        h(Card, null,
          h('div', { className: 'rv-card-title' }, t('mom.title')),
          h('div', { className: 'rv-row' },
            h(Badge, { tone: 'brand' }, moments.genre || '—'),
            h(Badge, { tone: items.length > 0 ? 'ok' : 'idle' }, moments.status || '—')),
          items.length === 0 && moments.status !== 'done' ? h('div', { className: 'rv-note' }, t('mom.pending')) : null,
          items.length === 0 && (hints.length > 0 || measured.length > 0) ? h('div', { className: 'rv-stack' },
            hints.length > 0 ? h('div', null, h('div', { className: 'rv-note' }, t('mom.hints')), h(Evidence, { items: hints.map((hint) => `${fmtPrecise(hint.t)} ${Array.isArray(hint.why) ? hint.why.join(' / ') : (hint.why || '')}`) })) : null,
            measured.length > 0 ? h('div', null, h('div', { className: 'rv-note' }, t('mom.items')), h(Evidence, { items: measured.map((item) => String(item)) })) : null) : null),
        items.length === 0 && moments.status === 'done' ? h('div', { className: 'rv-note' }, t('mom.noneFound')) : null,
        items.map((item, index) => {
          const files = asObject(item.files)
          const steps = asArray(item.steps)
          const span = asArray(item.span)
          const explain = asObject(item.explain)
          const explainRows = [
            [t('mom.seen'), explain.seen],
            [t('mom.guess'), explain.guess],
            [t('mom.why'), explain.why],
            [t('mom.doubts'), explain.doubts],
            [t('mom.before'), explain.before],
          ].filter(([, value]) => value !== undefined && value !== null && value !== '')
          const frameFiles = Object.entries(asObject(files.frames))
          return h(Card, { key: item.id || index },
            h('div', { className: 'rv-row', style: { justifyContent: 'space-between' } },
              h('div', { className: 'rv-row' },
                h(Badge, { tone: 'brand' }, item.id || `#${index + 1}`),
                item.kind ? h(Badge, { tone: 'idle' }, item.kind) : null),
              span.length >= 2 ? h('span', { className: 'rv-note' }, `${fmtPrecise(span[0])} – ${fmtPrecise(span[1])}`) : null),
            item.what ? h('div', null, h('strong', null, `${t('mom.what')}: `), item.what) : null,
            item.how ? h('div', null, h('strong', null, `${t('mom.how')}: `), item.how) : null,
            steps.length > 0 ? h('div', null,
              h('div', { className: 'rv-note' }, t('mom.steps')),
              h('ol', { className: 'rv-evidence' }, steps.map((step, stepIndex) => h('li', { key: stepIndex }, `${fmtPrecise(step.t)} ${step.text || ''}`)))) : null,
            explainRows.length > 0 ? h('div', null,
              h('div', { className: 'rv-note' }, t('mom.explain')),
              h('ul', { className: 'rv-evidence' }, explainRows.map(([label, value], rowIndex) => h('li', { key: rowIndex },
                h('strong', null, `${label}: `), toText(value))))) : null,
            files.strip ? h('img', { className: 'rv-image', src: fileUrl(job.id, `out/${files.strip}`), alt: item.what || t('mom.images'), loading: 'lazy' }) : null,
            frameFiles.length > 0 ? h('div', null,
              h('div', { className: 'rv-note' }, t('mom.framesTitle')),
              h('div', { className: 'rv-moment-frames' }, frameFiles.slice(0, 12).map(([role, file]) => h('a', {
                key: role,
                href: fileUrl(job.id, `out/moments/${file}`),
                target: '_blank',
                rel: 'noreferrer',
                title: role,
                className: 'rv-frame-thumb',
              }, h('img', { src: fileUrl(job.id, `out/moments/${file}`), alt: role, loading: 'lazy' }))))) : null,
            files.clip || files.reveal || files.slow ? h('div', { className: 'rv-row' },
              files.clip ? h(Button, { size: 'sm', href: fileUrl(job.id, `out/${files.clip}`) }, h(Icon, { name: 'play', size: 12 }), t('mom.clip')) : null,
              files.reveal ? h(Button, { size: 'sm', href: fileUrl(job.id, `out/${files.reveal}`) }, h(Icon, { name: 'play', size: 12 }), t('mom.images')) : null,
              files.slow ? h(Button, { size: 'sm', href: fileUrl(job.id, `out/${files.slow}`) }, h(Icon, { name: 'play', size: 12 }), 'Slow') : null) : null)
        }))
    }

    // -----------------------------------------------------------------------
    // Remake plan
    // -----------------------------------------------------------------------
    function PlanTab({ t, job, breakdown, form, setForm, onRun, busy }) {
      const plan = asObject(breakdown.production_plan)
      const lang = reportLang(breakdown)
      const units = asArray(plan.units)
      const checks = asArray(plan.checks)
      const prompts = asObject(plan.prompts)
      const planSwaps = asArray(asObject(plan.intent).swaps).map(asObject).filter((swap) => swap.from || swap.to || swap.image)
      const swapSummary = planSwaps.length === 0
        ? t('plan.noSwaps')
        : planSwaps.map((swap) => `${swap.from || '—'} → ${swap.to || (swap.image ? t('plan.referenceImage') : '—')}`).join('; ')
      const unitLabel = (unit) => unit.label_zh || unit.label || unit.kind || '—'
      return h('div', { className: 'rv-stack' },
        engineDatalist('rc-plan-video-engines', VIDEO_ENGINE_SUGGESTIONS),
        h(Card, null,
          h('div', { className: 'rv-card-title' }, t('plan.title')),
          h('div', { className: 'rv-form-grid' },
            h(Field, { label: t('plan.model') },
              h('input', {
                className: 'rv-input', type: 'text', value: form.model, list: 'rc-plan-video-engines',
                placeholder: plan.model || breakdown.engine || 'jimeng-seedance2.5 / jimeng-seedance2.0 / minimax-h3',
                onChange: (event) => setForm({ ...form, model: event.target.value }),
              })),
            h(Field, { label: t('plan.mode') },
              h(Select, { value: form.mode, onChange: (value) => setForm({ ...form, mode: value }), options: PLAN_MODES.map(([value, key]) => ({ value, label: t(key) })) })),
            h(Field, { label: t('plan.generate') },
              h(Select, { value: form.generate, onChange: (value) => setForm({ ...form, generate: value }), options: PLAN_GENERATES.map(([value, key]) => ({ value, label: t(key) })) })),
            h(Field, { label: t('plan.strategy') },
              h(Select, { value: form.strategy, onChange: (value) => setForm({ ...form, strategy: value }), options: PLAN_STRATEGIES.map(([value, key]) => ({ value, label: t(key) })) }))),
          h('div', { className: 'rv-row' },
            h(Button, { variant: 'primary', onClick: onRun, disabled: busy === 'plan' },
              busy === 'plan' ? h(Spinner, { size: 13 }) : h(Icon, { name: 'sparkle', size: 13 }),
              busy === 'plan' ? t('plan.running') : t('plan.run'))),
          h('div', { className: 'rv-note' }, t('plan.modeNote')),
          h('div', { className: 'rv-note' }, t('plan.note'))),
        !plan.model && units.length === 0 ? h('div', { className: 'rv-note' }, t('plan.noPlan')) : null,
        plan.model || plan.model_name || plan.summary ? h(Card, null,
          h('div', { className: 'rv-card-title' }, t('plan.summary')),
          h('div', { className: 'rv-kv' },
            h(KV, { label: t('plan.model') }, plan.model_name || plan.model || '—'),
            h(KV, { label: t('plan.intent') }, `${asObject(plan.intent).mode || '—'} · ${asObject(plan.intent).generate || '—'}`),
            h(KV, { label: t('plan.swaps') }, swapSummary),
            h(KV, { label: t('plan.shots') }, `${asArray(plan.gen_shots).length || plan.gen_shots || 0}`),
            h(KV, { label: t('plan.calls') }, plan.calls ?? '—')),
          plan.summary ? h('div', null, plan.summary) : null) : null,
        checks.length > 0 ? h(Card, null,
          h('div', { className: 'rv-card-title' }, t('plan.checks')),
          h('ul', { className: 'rv-evidence' }, checks.map((check, index) => h('li', { key: index, className: check.level === 'error' ? 'rv-danger' : check.level === 'warn' ? 'rv-warn' : '' },
            `${check.unit ? `${check.unit}: ` : ''}${check.msg || ''}`)))) : null,
        units.length > 0 ? h(Card, null,
          h('div', { className: 'rv-card-title' }, t('plan.units')),
          h('div', { className: 'rv-stack' }, units.map((unit) => {
            const prompt = toText(prompts[unit.id] || unit.draft || '')
            return h('div', { key: unit.id, className: 'rv-unit' },
              h('div', { className: 'rv-row', style: { justifyContent: 'space-between' } },
                h('div', { className: 'rv-row' },
                  h(Badge, { tone: 'brand' }, unit.id),
                  h(Badge, { tone: 'idle' }, unitLabel(unit)),
                  h('span', { className: 'rv-note' }, `${t('plan.shots')}: ${asArray(unit.shots).map((n) => `#${n}`).join(', ')}`)),
                h('span', { className: 'rv-note' }, `${fmtDuration(unit.duration)} · ${t('plan.calls', { n: unit.calls ?? 1 })}`)),
              unit.model_name ? h('div', { className: 'rv-note' }, unit.model_name) : null,
              prompt ? h('div', null,
                h('div', { className: 'rv-note' }, prompts[unit.id] ? t('plan.prompt') : t('plan.draft')),
                h('pre', { className: 'rv-prompt' }, prompt)) : null,
              unit.prompt_missing && unit.prompt_missing.length > 0 ? h('div', { className: 'rv-note rv-warn' }, `${t('plan.prompt')}: ${asArray(unit.prompt_missing).map((n) => `#${n}`).join(', ')}`) : null,
              asArray(unit.refs).length > 0 ? h('div', { className: 'rv-note' }, `${t('plan.refs')}: ${unit.refs.map((ref) => `${ref.tag || ''} ${ref.what || ''}`).join(' · ')}`) : null,
              unit.note ? h('div', { className: 'rv-note' }, unit.note) : null)
          }))) : null,
        Object.keys(prompts).length === 0 && units.length > 0 ? h('div', { className: 'rv-note' }, t('plan.noPrompts')) : null)
    }

    // -----------------------------------------------------------------------
    // Files
    // -----------------------------------------------------------------------
    function FilesTab({ t, job, result, onPdf, busy }) {
      const [showAll, setShowAll] = useState(false)
      const files = asArray(result && result.files)
      const visibleFiles = showAll ? files : files.slice(0, 400)
      const byPath = new Map(files.map((file) => [file.path, file]))
      const keyPaths = ['out/report.html', 'out/report.md', 'out/VIDEO.md', 'out/breakdown.json', 'out/storyboard.jpg', 'out/audio.png', 'out/report.pdf']
      const keyFiles = keyPaths.map((path) => byPath.get(path)).filter(Boolean)
      const groups = new Map()
      for (const file of visibleFiles) {
        const slash = file.path.lastIndexOf('/')
        const directory = slash >= 0 ? file.path.slice(0, slash) : ''
        if (!groups.has(directory)) groups.set(directory, [])
        groups.get(directory).push(file)
      }
      const sortedGroups = [...groups.entries()].sort((left, right) => left[0].localeCompare(right[0]))
      const fileRow = (file) => h('div', { key: file.path, className: 'rv-file-row' },
        h('span', { className: 'rv-file-name' }, file.path),
        h('span', { className: 'rv-file-size' }, fmtBytes(file.size)),
        h('span', { className: 'rv-row', style: { gap: 4 } },
          h(Button, { size: 'sm', variant: 'ghost', href: fileUrl(job.id, file.path) }, t('files.open')),
          h(Button, { size: 'sm', variant: 'ghost', href: downloadUrl(job.id, file.path), download: true }, t('files.download'))))
      return h('div', { className: 'rv-stack' },
        h(Card, null,
          h('div', { className: 'rv-card-title' }, t('files.key')),
          keyFiles.length === 0 ? h('div', { className: 'rv-note' }, t('files.empty')) : keyFiles.map(fileRow),
          !byPath.has('out/report.pdf') ? h('div', { className: 'rv-stack', style: { gap: 6 } },
            h('div', { className: 'rv-note' }, t('files.noPdf')),
            h(Button, { size: 'sm', onClick: onPdf, disabled: busy === 'pdf' }, busy === 'pdf' ? h(Spinner, { size: 12 }) : h(Icon, { name: 'file', size: 13 }), t('app.exportPdf'))) : null,
          h('div', { className: 'rv-note' }, t('files.reportHint'))),
        h(Card, null,
          h('div', { className: 'rv-card-title' }, t('files.all')),
          sortedGroups.length === 0 ? h('div', { className: 'rv-note' }, t('files.empty')) : sortedGroups.map(([directory, list]) => h('details', { key: directory || 'root', className: 'rv-file-group' },
            h('summary', null, `${directory || t('files.other')} · ${t('files.group', { n: list.length })}`),
            h('div', null, list.map(fileRow)))),
          files.length > 400 ? h('div', { className: 'rv-row' },
            h('span', { className: 'rv-note' }, t('files.showing', { shown: visibleFiles.length, total: files.length })),
            h(Button, { size: 'sm', onClick: () => setShowAll((value) => !value) }, showAll ? t('files.showLess') : t('files.showAll'))) : null))
    }

    // -----------------------------------------------------------------------
    // Job detail
    // -----------------------------------------------------------------------
    function JobDetail({
      t, job, detail, result, tab, setTab, showOptions, setShowOptions, options, setOptions,
      busy, logOpen, setLogOpen, planForm, setPlanForm, onRefresh, onStart, onCancel, onDelete,
      onPlan, onPdf, vlmConfig, vlmDraft, setVlmDraft, onSaveVlm, onClearVlm,
      setupStatus, onCancelAction, actingJobId, onOpenRemake,
    }) {
      const status = job.status
      const active = status === 'running' || status === 'queued'
      const done = status === 'done'
      const breakdown = result ? result.breakdown : null
      const tabs = ['overview', 'shots', 'sound', 'packaging', 'moments', 'plan', 'remake', 'files']
      const canShowOptions = !active
      const envBlocked = !setupStatus || !(
        setupStatus.cli && setupStatus.cli.available
        && setupStatus.ffmpeg && setupStatus.ffmpeg.available
        && setupStatus.ffprobe && setupStatus.ffprobe.available
      )
      const vlmBlocked = options.vlm === true && vlmConfig !== null && !(vlmConfig && vlmConfig.configured)
      const startBlocked = envBlocked || vlmBlocked
      const startBlockedText = !setupStatus ? t('common.loading')
        : envBlocked ? t('app.startBlockedEnv')
          : vlmBlocked ? t('app.startBlockedVlm')
            : ''
      const onTabKeyDown = (event, index) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        const next = tabs[(index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length]
        setTab(next)
        const nextButton = document.getElementById(`rv-tab-${next}`)
        if (nextButton && typeof nextButton.focus === 'function') nextButton.focus()
      }
      const activePanel = !breakdown ? null
        : tab === 'overview' ? h(OverviewTab, { t, job, breakdown })
          : tab === 'shots' ? h(ShotsTab, { t, job, breakdown })
            : tab === 'sound' ? h(SoundTab, { t, job, breakdown })
              : tab === 'packaging' ? h(PackagingTab, { t, job, breakdown })
                : tab === 'moments' ? h(MomentsTab, { t, job, breakdown })
              : tab === 'plan' ? h(PlanTab, { t, job, breakdown, form: planForm, setForm: setPlanForm, onRun: onPlan, busy })
                    : tab === 'remake' ? h(RemakeTab, { t, job, breakdown, onOpenWorkspace: onOpenRemake })
                      : tab === 'files' ? h(FilesTab, { key: `${job.id}-files`, t, job, result, onPdf, busy })
                        : null
      return h('div', { className: 'rv-main-scroll' },
        h(JobHeader, {
          t, job,
          onRefresh,
          onStartClick: () => { setShowOptions((value) => !value); if (tab !== 'overview' && done) setTab('overview') },
          onCancel, onDelete, onPdf, onCancelAction, actingJobId, busy, showOptions,
        }),
        active ? h(ProgressCard, { t, job, progress: detail.progress, logTail: detail.logTail, logOpen, setLogOpen }) : null,
        status === 'failed' ? h('div', { className: 'rv-notice rv-notice-error', style: { margin: 0 } },
          h('div', { className: 'rv-notice-body' },
            h('div', null, h('strong', null, t('app.status.failed')), job.error ? `: ${jobErrorText(t, job.error)}` : ''),
            h('div', { className: 'rv-note' }, t('app.failedHint')),
            detail.logTail ? h('details', { className: 'rv-file-group' },
              h('summary', null, t('app.showLog')),
              h('pre', { className: 'rv-log' }, detail.logTail)) : null)) : null,
        status === 'uploaded' ? h(VideoCard, { t, job, jobId: job.id }) : null,
        done && showOptions ? h('div', { className: 'rv-note' }, t('app.rerunHint')) : null,
        showOptions && canShowOptions ? h(OptionsForm, {
          t,
          options,
          onChange: setOptions,
          onSubmit: onStart,
          busy: busy === 'start',
          submitLabel: done ? t('app.rerun') : t('app.start'),
          vlmConfig,
          vlmDraft,
          setVlmDraft,
          onSaveVlm,
          onClearVlm,
          vlmBusy: busy === 'vlm',
          disabled: busy === 'vlm' || busy === 'start' || busy === 'plan' || busy === 'pdf',
          startBlocked,
          startBlockedText,
        }) : null,
        done ? h('div', { className: 'rv-tabs', role: 'tablist' },
          tabs.map((key, index) => h('button', {
            key,
            id: `rv-tab-${key}`,
            type: 'button',
            role: 'tab',
            'aria-selected': tab === key ? 'true' : 'false',
            'aria-controls': `rv-panel-${key}`,
            tabIndex: tab === key ? 0 : -1,
            className: `rv-tab${tab === key ? ' is-active' : ''}`,
            onClick: () => setTab(key),
            onKeyDown: (event) => onTabKeyDown(event, index),
          }, t(`app.tab.${key}`)))) : null,
        done && !breakdown ? h('div', { className: 'rv-row' }, h(Spinner, { size: 16 }), t('app.loadingResult')) : null,
        done && breakdown ? h('div', {
          className: 'rv-tabpanel',
          role: 'tabpanel',
          id: `rv-panel-${tab}`,
          'aria-labelledby': `rv-tab-${tab}`,
          tabIndex: 0,
        }, activePanel) : null)
    }

    // -----------------------------------------------------------------------
    // App
    // -----------------------------------------------------------------------
    function App({ t, header, focusJobId = '', onFocusConsumed, onOpenRemake }) {
      const [jobs, setJobs] = useState([])
      const [jobsLoading, setJobsLoading] = useState(true)
      const [selectedId, setSelectedId] = useState(null)
      const [detail, setDetail] = useState(null)
      const [result, setResult] = useState(null)
      const [status, setStatus] = useState(null)
      const [tab, setTab] = useState('overview')
      const [showOptions, setShowOptions] = useState(false)
      const [options, setOptions] = useState(DEFAULT_OPTIONS)
      const [planForm, setPlanForm] = useState({ model: '', mode: '', generate: '', strategy: '' })
      const [upload, setUpload] = useState(null)
      const [busy, setBusy] = useState('')
      const [busyJobId, setBusyJobId] = useState(null)
      const [notice, setNotice] = useState(null)
      const [logOpen, setLogOpen] = useState(false)
      const [installAsr, setInstallAsr] = useState(false)
      const [vlmConfig, setVlmConfig] = useState(null)
      const [vlmDraft, setVlmDraft] = useState({
        provider: 'custom-openai',
        protocol: 'openai',
        baseUrl: '',
        model: '',
        apiKey: '',
        apiVersion: '',
        media: 'both',
        reasoningEffort: '',
        clearApiKey: false,
      })

      const selectedRef = useRef(null)
      const resultKeyRef = useRef('')
      const installWasRunning = useRef(false)

      const showError = useCallback((prefix, error) => {
        const message = localizeError(t, error)
        setNotice({ tone: 'error', text: prefix ? `${prefix}: ${message}` : message })
      }, [t])

      const refreshStatus = useCallback(async () => {
        try {
          const data = await rpc('status')
          setStatus(data)
        } catch (error) {
          // The setup card is informative; do not interrupt the page with this error.
          setStatus({ cli: { available: false }, ffmpeg: { available: false }, python: { available: false }, install: { running: false, error: null } })
        }
      }, [])

      const loadVlmConfig = useCallback(async () => {
        try {
          const data = await rpc('vlm.get')
          setVlmConfig(data.config)
          setVlmDraft(vlmDraftFromConfig(data.config))
        } catch {
          // The VLM section is optional; the page still works without it.
        }
      }, [])

      const refreshDetail = useCallback(async (id) => {
        if (!id) return
        try {
          const data = await rpc('jobs.get', { id })
          if (selectedRef.current !== id) return
          setDetail(data)
          if (data.hasResult) {
            const key = `${id}:${data.job.updatedAt}:${data.job.status}`
            if (resultKeyRef.current !== key) {
              resultKeyRef.current = key
              try {
                const loaded = await rpc('jobs.result', { id })
                if (selectedRef.current === id) setResult(loaded)
              } catch {
                // The result may still be written; the next poll will retry.
              }
            }
          }
        } catch (error) {
          if (selectedRef.current === id) showError(t('app.error'), error)
        }
      }, [showError, t])

      const selectJob = useCallback(async (id) => {
        selectedRef.current = id
        setSelectedId(id)
        setDetail(null)
        setResult(null)
        resultKeyRef.current = ''
        setTab('overview')
        setLogOpen(false)
        setNotice(null)
        try {
          const data = await rpc('jobs.get', { id })
          if (selectedRef.current !== id) return
          setDetail(data)
          setOptions(normalizeClientOptions(data.job.options))
          setShowOptions(['uploaded', 'failed', 'canceled'].includes(data.job.status))
          if (data.hasResult) {
            const key = `${id}:${data.job.updatedAt}:${data.job.status}`
            resultKeyRef.current = key
            try {
              const loaded = await rpc('jobs.result', { id })
              if (selectedRef.current === id) setResult(loaded)
            } catch {
              // Ignore a result that is still being written.
            }
          }
        } catch (error) {
          showError(t('app.error'), error)
        }
      }, [showError, t])

      const refreshJobs = useCallback(async () => {
        try {
          const data = await rpc('jobs.list')
          setJobs(data.jobs)
          if (!selectedRef.current && data.jobs.length > 0) {
            await selectJob(data.jobs[0].id)
          }
        } catch (error) {
          showError(t('app.error'), error)
        } finally {
          setJobsLoading(false)
        }
      }, [selectJob, showError, t])

      useEffect(() => {
        void refreshJobs()
        void refreshStatus()
        void loadVlmConfig()
      }, [refreshJobs, refreshStatus, loadVlmConfig])

      // A "remake" job can jump back here to inspect the breakdown it was built from.
      useEffect(() => {
        if (!focusJobId || jobsLoading) return
        if (selectedRef.current !== focusJobId && jobs.some((item) => item.id === focusJobId)) {
          void selectJob(focusJobId)
        }
        if (onFocusConsumed) onFocusConsumed()
      }, [focusJobId, jobsLoading, jobs, selectJob, onFocusConsumed])

      const selectedStatus = detail && detail.job ? detail.job.status : null

      useEffect(() => {
        if (!selectedId || (selectedStatus !== 'running' && selectedStatus !== 'queued')) return
        const timer = setInterval(() => {
          void refreshDetail(selectedId)
        }, 1500)
        return () => clearInterval(timer)
      }, [selectedId, selectedStatus, refreshDetail])

      const anyActiveJob = selectedStatus === 'running' || selectedStatus === 'queued'
        || jobs.some((job) => job.status === 'running' || job.status === 'queued')

      useEffect(() => {
        if (!anyActiveJob) return
        const timer = setInterval(() => {
          void rpc('jobs.list').then((data) => setJobs(data.jobs)).catch(() => {})
        }, 2500)
        return () => clearInterval(timer)
      }, [anyActiveJob])

      useEffect(() => {
        if (!selectedId || selectedStatus !== 'done' || result) return
        const timer = setInterval(() => { void refreshDetail(selectedId) }, 1000)
        return () => clearInterval(timer)
      }, [selectedId, selectedStatus, result, refreshDetail])

      useEffect(() => {
        if (!status || !status.install) return
        const running = status.install.running
        if (running) {
          installWasRunning.current = true
          const timer = setInterval(() => { void refreshStatus() }, 2000)
          return () => clearInterval(timer)
        }
        if (installWasRunning.current) {
          installWasRunning.current = false
          if (status.install.error) setNotice({ tone: 'error', text: `${t('msg.installFailed')}: ${status.install.error}` })
          else if (status.cli && status.cli.available) setNotice({ tone: 'success', text: t('msg.installDone') })
          void refreshStatus()
        }
      }, [status, refreshStatus, t])

      useEffect(() => {
        if (!notice || notice.tone === 'error') return
        const timer = setTimeout(() => setNotice(null), 6000)
        return () => clearTimeout(timer)
      }, [notice])

      useEffect(() => {
        if (!result || !result.breakdown) return
        const plan = asObject(result.breakdown.production_plan)
        const intent = asObject(result.breakdown.intent)
        const generate = intent.generate === 'ai' || intent.generate === 'all' ? intent.generate : ''
        setPlanForm({
          model: plan.model || result.breakdown.engine || '',
          mode: intent.mode || '',
          generate,
          strategy: plan.strategy || '',
        })
      }, [result])

      const onFile = useCallback(async (file) => {
        setNotice(null)
        setUpload({ name: file.name, loaded: 0, total: file.size || 0 })
        try {
          const job = await uploadVideo(file, (loaded, total) => {
            setUpload({ name: file.name, loaded, total })
          })
          setUpload(null)
          await refreshJobs()
          await selectJob(job.id)
          setShowOptions(true)
        } catch (error) {
          setUpload(null)
          showError(t('msg.uploadFailed'), error)
        }
      }, [refreshJobs, selectJob, showError, t])

      const onStart = useCallback(async () => {
        const id = selectedRef.current
        if (!id) return
        setBusy('start')
        setBusyJobId(id)
        setNotice(null)
        try {
          const data = await rpc('jobs.start', { id, options })
          void rpc('jobs.list').then((list) => setJobs(list.jobs)).catch(() => {})
          if (selectedRef.current !== id) return
          setDetail((previous) => previous ? { ...previous, job: { ...previous.job, ...data.job, reportReady: false, pdfReady: false }, progress: null, logTail: '', hasResult: false } : previous)
          setResult(null)
          resultKeyRef.current = ''
          setShowOptions(false)
          setLogOpen(false)
          setTab('overview')
        } catch (error) {
          showError(t('msg.startFailed'), error)
        } finally {
          setBusy('')
          setBusyJobId(null)
        }
      }, [options, showError, t])

      const onCancel = useCallback(async () => {
        const id = selectedRef.current
        if (!id) return
        setBusy('cancel')
        setBusyJobId(id)
        try {
          const data = await rpc('jobs.cancel', { id })
          void rpc('jobs.list').then((list) => setJobs(list.jobs)).catch(() => {})
          if (selectedRef.current !== id) return
          setDetail((previous) => previous ? { ...previous, job: { ...previous.job, ...data.job } } : previous)
        } catch (error) {
          showError(t('msg.cancelFailed'), error)
        } finally {
          setBusy('')
          setBusyJobId(null)
        }
      }, [showError, t])

      const onDelete = useCallback(async () => {
        const id = selectedRef.current
        if (!id) return
        if (!window.confirm(t('app.deleteConfirm'))) return
        setBusy('delete')
        setBusyJobId(id)
        try {
          await rpc('jobs.delete', { id })
          if (selectedRef.current === id) {
            selectedRef.current = null
            setSelectedId(null)
            setDetail(null)
            setResult(null)
          }
          setNotice(null)
          const data = await rpc('jobs.list')
          setJobs(data.jobs)
          if (!selectedRef.current && data.jobs.length > 0) await selectJob(data.jobs[0].id)
        } catch (error) {
          showError(t('msg.deleteFailed'), error)
        } finally {
          setBusy('')
          setBusyJobId(null)
        }
      }, [selectJob, showError, t])

      const onPlan = useCallback(async () => {
        const id = selectedRef.current
        if (!id) return
        setBusy('plan')
        setBusyJobId(id)
        try {
          const loaded = await rpc('jobs.plan', { id, options: planForm })
          if (selectedRef.current !== id) return
          setResult(loaded)
          setDetail((previous) => previous ? { ...previous, job: loaded.job } : previous)
          resultKeyRef.current = `${id}:${loaded.job.updatedAt}:${loaded.job.status}`
          setNotice({ tone: 'success', text: t('msg.planDone') })
        } catch (error) {
          if (error && error.code === 'action-canceled') setNotice({ tone: 'info', text: t('msg.actionCanceled') })
          else showError(t('msg.planFailed'), error)
        } finally {
          setBusy('')
          setBusyJobId(null)
        }
      }, [planForm, showError, t])

      const onPdf = useCallback(async () => {
        const id = selectedRef.current
        if (!id) return
        setBusy('pdf')
        setBusyJobId(id)
        try {
          const loaded = await rpc('jobs.pdf', { id })
          if (selectedRef.current !== id) return
          setResult(loaded)
          setDetail((previous) => previous ? { ...previous, job: loaded.job } : previous)
          resultKeyRef.current = `${id}:${loaded.job.updatedAt}:${loaded.job.status}`
          setNotice({ tone: 'success', text: t('msg.pdfDone') })
        } catch (error) {
          if (error && error.code === 'action-canceled') setNotice({ tone: 'info', text: t('msg.actionCanceled') })
          else showError(t('msg.pdfFailed'), error)
        } finally {
          setBusy('')
          setBusyJobId(null)
        }
      }, [showError, t])

      const onCancelAction = useCallback(async () => {
        const id = busyJobId || selectedRef.current
        if (!id) return
        try {
          await rpc('jobs.actionCancel', { id })
        } catch (error) {
          showError(t('msg.actionCancelFailed'), error)
        }
      }, [busyJobId, showError, t])

      const onInstall = useCallback(async () => {
        setNotice(null)
        try {
          await rpc('setup.install', { asr: installAsr })
          setNotice({ tone: 'info', text: t('msg.installStarted') })
          void refreshStatus()
        } catch (error) {
          showError(t('msg.installFailed'), error)
        }
      }, [installAsr, refreshStatus, showError, t])

      const onSaveVlm = useCallback(async () => {
        setBusy('vlm')
        setBusyJobId(null)
        try {
          const data = await rpc('vlm.set', vlmDraft)
          setVlmConfig(data.config)
          setVlmDraft(vlmDraftFromConfig(data.config))
          setNotice({ tone: 'success', text: t('msg.vlmSaved') })
        } catch (error) {
          showError(t('msg.vlmFailed'), error)
        } finally {
          setBusy('')
          setBusyJobId(null)
        }
      }, [vlmDraft, showError, t])

      const onClearVlm = useCallback(async () => {
        if (!window.confirm(t('vlm.clearConfirm'))) return
        setBusy('vlm')
        setBusyJobId(null)
        try {
          const data = await rpc('vlm.clear')
          setVlmConfig(data.config)
          setVlmDraft(vlmDraftFromConfig(data.config))
          setNotice({ tone: 'success', text: t('msg.vlmCleared') })
        } catch (error) {
          showError(t('msg.vlmFailed'), error)
        } finally {
          setBusy('')
          setBusyJobId(null)
        }
      }, [showError, t])

      const selectedJob = detail && detail.job ? detail.job : null

      return h('div', { className: 'rv-app' },
        h('style', null, STYLES + CAPSULE_STYLES),
        h('aside', { className: 'rv-side' },
          h('div', { className: 'rv-brand' },
            h('div', { className: 'rv-brand-mark' }, h(Icon, { name: 'film', size: 20 })),
            h('div', { className: 'rv-stack', style: { gap: 2 } },
              h('div', { className: 'rv-brand-title' }, t('app.title')),
              h('div', { className: 'rv-brand-sub' }, t('app.subtitle')))),
          header ?? null,
          h('div', { className: 'rv-side-scroll' },
            h(UploadPanel, { t, onFile, upload, disabled: busy === 'start' }),
            h('div', { className: 'rv-side-head' },
              h('span', { className: 'rv-side-title' }, t('app.jobs')),
              h(Button, { variant: 'ghost', size: 'sm', onClick: () => { void refreshJobs(); void refreshStatus() } }, h(Icon, { name: 'refresh', size: 13 }), t('common.refresh'))),
            h(JobList, { t, jobs, selectedId, onSelect: selectJob, loading: jobsLoading })),
          h(SetupCard, { t, status, onInstall, installAsr, setInstallAsr, busy })),
        h('main', { className: 'rv-main' },
          notice ? h(Notice, { tone: notice.tone, onClose: () => setNotice(null), t }, notice.text) : null,
          selectedJob
            ? h(JobDetail, {
              t,
              job: selectedJob,
              detail,
              result,
              tab,
              setTab,
              showOptions,
              setShowOptions,
              options,
              setOptions,
              busy,
              logOpen,
              setLogOpen,
              planForm,
              setPlanForm,
              onRefresh: () => { if (selectedRef.current) { void refreshDetail(selectedRef.current); void refreshStatus() } },
              onStart,
              onCancel,
              onDelete,
              onPlan,
              onPdf,
              vlmConfig,
              vlmDraft,
              setVlmDraft,
              onSaveVlm,
              onClearVlm,
              setupStatus: status,
              onCancelAction,
              actingJobId: busyJobId,
              onOpenRemake,
            })
            : h(Empty, { title: t('app.emptyTitle'), text: t('app.emptyText') })))
    }

    // -----------------------------------------------------------------------
    // Capsule Cinema shared helpers and components
    // -----------------------------------------------------------------------
    const CAPSULE_KIND_KEYS = {
      'video.start': 'rc.kind.videoStart',
      'scene.regenerate': 'rc.kind.sceneRegenerate',
      'video.concat': 'rc.kind.concat',
      'video.qa': 'rc.kind.qa',
      'remake.brief': 'rc.kind.remakeBrief',
      'remake.prepare': 'rc.kind.remakePrepare',
      'remake.run': 'rc.kind.remakeRun',
      'remake.assemble': 'rc.kind.remakeAssemble',
      'remake.recipes': 'rc.kind.remakeRecipes',
      'runtime.installDeps': 'rc.kind.installDeps',
      'runtime.update': 'rc.kind.updateRuntime',
    }

    function capsuleKindText(t, kind) {
      const key = CAPSULE_KIND_KEYS[kind]
      return key ? t(key) : String(kind || '—')
    }

    function capsuleNameOf(item) {
      const value = asObject(item)
      return value.name || value.id || value.slug || ''
    }

    function capsuleTitleOf(item) {
      const value = asObject(item)
      return value.display_name || value.title || value.name || value.id || '—'
    }

    function capsuleSummaryOf(item) {
      const value = asObject(item)
      return value.summary || value.description || value.card_summary || ''
    }

    function capsuleLifecycleOf(item) {
      const value = asObject(item)
      const lifecycle = value.lifecycle
      if (lifecycle && typeof lifecycle === 'object') return lifecycle.state || lifecycle.status || lifecycle.mode || ''
      return lifecycle || value.status || ''
    }

    function capsuleCatalogList(catalog) {
      if (Array.isArray(catalog)) return catalog
      return asArray(asObject(catalog).capsules)
    }

    function isImagePath(path) {
      return /\.(png|jpe?g|webp|gif|svg)$/i.test(String(path || ''))
    }
    function isVideoPath(path) {
      return /\.(mp4|m4v|mov|webm|mkv|avi)$/i.test(String(path || ''))
    }

    function CapsuleFileLinks({ t, files, hrefFor }) {
      const [showAll, setShowAll] = useState(false)
      const list = asArray(files)
      if (list.length === 0) return null
      const visible = showAll ? list : list.slice(0, 80)
      return h('div', { className: 'rv-stack', style: { gap: 4 } },
        visible.map((file) => {
          const path = typeof file === 'string' ? file : file.path
          const size = typeof file === 'string' ? 0 : file.size
          return h('div', { key: path, className: 'rv-file-row' },
            h('span', { className: 'rv-file-name' }, path),
            size ? h('span', { className: 'rv-file-size' }, fmtBytes(size)) : null,
            h(Button, { size: 'sm', variant: 'ghost', href: hrefFor(path, false) }, t('rc.open')),
            h(Button, { size: 'sm', variant: 'ghost', href: hrefFor(path, true), download: true }, t('rc.download')))
        }),
        list.length > 80 ? h('div', { className: 'rv-row' },
          h('span', { className: 'rv-note' }, t('rc.filesShowing', { shown: visible.length, total: list.length })),
          h(Button, { size: 'sm', onClick: () => setShowAll((value) => !value) }, showAll ? t('rc.showLess') : t('rc.showAll'))) : null)
    }

    function CapsuleMediaPreview({ t, files, hrefFor, video, images }) {
      return h('div', { className: 'rv-stack', style: { gap: 8 } },
        video ? h('div', null,
          h('div', { className: 'rv-note' }, t('rc.videoPreview')),
          h('video', { className: 'rv-video', controls: true, preload: 'metadata', playsInline: true, src: hrefFor(video, false) })) : null,
        images.length > 0 ? h('div', { className: 'rc-preview-grid' }, images.map((path) => h('a', {
          key: path, href: hrefFor(path, false), target: '_blank', rel: 'noreferrer', className: 'rc-preview-thumb',
        }, h('img', { src: hrefFor(path, false), alt: path, loading: 'lazy' })))) : null)
    }

    function CapsuleOutputResult({ t, job }) {
      const files = asArray(job.files)
      const result = asObject(job.result)
      const baseRel = job.outputRel ? `${job.outputRel}/` : ''
      const hrefFor = (path, download) => capsuleFileUrl('output', `${baseRel}${path}`, download)
      const videoFile = files.find((file) => isVideoPath(file.path) && /(^|\/)release\//.test(file.path))
        || files.find((file) => isVideoPath(file.path))
      const imageFiles = files.filter((file) => isImagePath(file.path)).map((file) => file.path).slice(0, 8)
      const qa = asObject(result.localQa)
      const consistency = asObject(result.consistencyQa)
      return h('div', { className: 'rv-stack' },
        job.outputRel ? h('div', { className: 'rv-note' }, `${t('rc.workspace')}: ${job.outputRel}`) : null,
        h(CapsuleMediaPreview, {
          t, files, hrefFor,
          video: videoFile ? videoFile.path : null,
          images: imageFiles,
        }),
        (result.localQa || result.consistencyQa) ? h('details', { className: 'rv-file-group' },
          h('summary', null, t('rc.qa.result')),
          result.localQa ? h('pre', { className: 'rv-prompt' }, toText(result.localQa)) : null,
          result.consistencyQa ? h('pre', { className: 'rv-prompt' }, toText(result.consistencyQa)) : null) : null,
        files.length > 0 ? h('details', { className: 'rv-file-group', open: true },
          h('summary', null, `${t('rc.files')} · ${files.length}`),
          h(CapsuleFileLinks, { t, files, hrefFor })) : null,
        qa && Object.keys(qa).length === 0 && consistency && Object.keys(consistency).length === 0 ? null : null)
    }

    function CapsuleRemakeResult({ t, job }) {
      const result = asObject(job.result)
      const files = asArray(job.files)
      const reaJobId = asObject(job.params).jobId || job.reaJobId
      const hrefFor = (path, download) => download
        ? downloadUrl(reaJobId, `out/remake/${path}`)
        : fileUrl(reaJobId, `out/remake/${path}`)
      const videoFile = files.find((file) => isVideoPath(file.path) && /compare/i.test(file.path)) || files.find((file) => isVideoPath(file.path))
      const summary = asObject(result.summary)
      const userAssets = asArray(summary.userAssets)
      const perShot = asObject(asObject(result.results).results)
      const canvasLinks = Array.from(new Set(Object.values(perShot)
        .map((entry) => asObject(entry).canvas_url)
        .filter((value) => typeof value === 'string' && value.length > 0)))
      const renderDoc = (key, titleKey, text) => text ? h('details', { key, className: 'rv-file-group', open: true },
        h('summary', null, t(titleKey)),
        h('pre', { className: 'rv-prompt rc-doc' }, String(text))) : null
      return h('div', { className: 'rv-stack' },
        result.truncated ? h('div', { className: 'rv-note rv-warn' }, t('rc.resultTruncated')) : null,
        result.jobId ? h('div', { className: 'rv-note' }, `${t('rc.remake.forJob')}: ${result.jobId}`) : null,
        result.dryRun === true ? h('div', { className: 'rv-note' }, t('rc.remake.dryRunDone'))
          : result.dryRun === false ? h('div', { className: 'rv-note rv-warn' }, t('rc.remake.paidRunDone')) : null,
        summary.total !== undefined ? h('div', { className: 'rv-kv' },
          h('span', { className: 'rv-kv-key' }, t('rc.remake.totalJobs')),
          h('span', { className: 'rv-kv-val' }, String(summary.total)),
          h('span', { className: 'rv-kv-key' }, t('rc.remake.paidJobs')),
          h('span', { className: 'rv-kv-val' }, String(summary.paid ?? 0)),
          h('span', { className: 'rv-kv-key' }, t('rc.remake.localJobs')),
          h('span', { className: 'rv-kv-val' }, String(summary.local ?? 0)),
          h('span', { className: 'rv-kv-key' }, t('rc.remake.keepJobs')),
          h('span', { className: 'rv-kv-val' }, String(summary.keep ?? 0))) : null,
        userAssets.length > 0 ? h('div', { className: 'rv-note rv-warn' }, `${t('rc.remake.userAssets')}: ${userAssets.length}`) : null,
        renderDoc('brief', 'rc.remake.briefDoc', result.briefMarkdown),
        renderDoc('options', 'rc.remake.recipeOptions', result.recipeOptionsMarkdown),
        renderDoc('status', 'rc.remake.assembleStatus', result.statusMarkdown),
        renderDoc('markdown', 'rc.remake.recipes', result.markdown),
        canvasLinks.length > 0 ? h('div', { className: 'rv-note' },
          `${t('rc.remake.canvasLinks')}: `,
          canvasLinks.map((url, index) => h('span', { key: url },
            index > 0 ? ' · ' : '',
            h('a', { href: url, target: '_blank', rel: 'noreferrer' }, url)))) : null,
        result.results ? h('details', { className: 'rv-file-group' },
          h('summary', null, t('rc.remake.results')),
          h('pre', { className: 'rv-prompt' }, toText(result.results))) : null,
        (videoFile || files.some((file) => isImagePath(file.path))) ? h(CapsuleMediaPreview, {
          t, files, hrefFor,
          video: videoFile ? videoFile.path : null,
          images: files.filter((file) => isImagePath(file.path)).map((file) => file.path).slice(0, 6),
        }) : null,
        files.length > 0 ? h('details', { className: 'rv-file-group', open: true },
          h('summary', null, `${t('rc.files')} · ${files.length}`),
          h(CapsuleFileLinks, { t, files, hrefFor })) : null)
    }

    function CapsuleJobPanel({ t, detail, onCancel, onDelete, onRefresh, canceling = false, deleting = false }) {
      if (!detail) return h('div', { className: 'rv-note' }, t('rc.job.select'))
      const job = asObject(detail.job)
      if (!job.id) return h('div', { className: 'rv-note' }, t('rc.job.select'))
      const active = job.status === 'queued' || job.status === 'running'
      const logTail = String(detail.logTail || '')
      const isRemake = String(job.kind || '').startsWith('remake.')
      const isOutput = ['video.start', 'scene.regenerate', 'video.concat', 'video.qa'].includes(job.kind)
      return h('div', { className: 'rv-stack' },
        h('div', { className: 'rv-row', style: { justifyContent: 'space-between', flexWrap: 'wrap' } },
          h('div', { className: 'rv-stack', style: { gap: 4, minWidth: 0 } },
            h('div', { className: 'rv-row' },
              h('strong', { className: 'rc-job-title' }, capsuleKindText(t, job.kind)),
              h(Badge, { tone: statusTone(job.status) }, t(`app.status.${job.status || 'queued'}`))),
            h('div', { className: 'rv-note' }, `${fmtDate(job.createdAt)} · ${String(job.id).slice(0, 8)}`),
            job.params && job.params.requirements ? h('div', { className: 'rv-note' }, job.params.requirements) : null),
          h('div', { className: 'rv-row' },
            onRefresh ? h(Button, { variant: 'ghost', size: 'sm', onClick: onRefresh }, h(Icon, { name: 'refresh', size: 13 }), t('rc.refresh')) : null,
            active && onCancel ? h(Button, { variant: 'danger', size: 'sm', onClick: onCancel, disabled: canceling },
              canceling ? h(Spinner, { size: 12 }) : h(Icon, { name: 'stop', size: 13 }), t('rc.cancelJob')) : null,
            !active && onDelete ? h(Button, { variant: 'danger', size: 'sm', onClick: onDelete, disabled: deleting },
              h(Icon, { name: 'trash', size: 13 }), t('rc.deleteJob')) : null)),
        active ? h(ProgressBar, { value: null, label: capsuleKindText(t, job.kind) }) : null,
        h('details', { className: 'rv-file-group', open: active || job.status === 'failed' || job.status === 'done' },
          h('summary', null, t('rc.log')),
          h(CapsuleJobLog, { t, logTail })),
        isRemake ? h(CapsuleRemakeResult, { t, job }) : null,
        isOutput ? h(CapsuleOutputResult, { t, job }) : null,
        job.kind && job.kind.startsWith('runtime.') && job.result ? h('details', { className: 'rv-file-group' },
          h('summary', null, t('rc.runtime.result')),
          h('pre', { className: 'rv-prompt' }, toText(job.result))) : null)
    }

    // Log lines are plain text coming from the CLI. Mark a line as an error
    // when it carries a recognisable failure signal so that the panel can
    // keep successful / informational output dark and failure output red.
    const CAPSULE_LOG_ERROR = /(?:\berrors?\b|[A-Za-z_]\w*(?:Error|Exception)\b|\bfailed\b|\bfailure\b|\bfatal\b|\bpanic\b|\btraceback\b|\bdenied\b|\brefused\b|\btimed?\s*out\b|\btimeout\b|\binvalid\b|\bunavailable\b|\bmissing(?:\s+required)?\b|\bnot\s+found\b|\bproduced no\b|\bexit(?:\s+code)?\s+[1-9]\d*\b|\bERR!|\bERR_)|失败|错误|异常|无法|无效|缺少|超时|未找到|报错/i

    function capsuleLogLineIsError(line) {
      return CAPSULE_LOG_ERROR.test(String(line || ''))
    }

    async function copyTextToClipboard(text) {
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(text)
          return true
        }
      } catch {
        // Fall through to the selection-based copy path below.
      }
      let area = null
      try {
        area = document.createElement('textarea')
        area.value = text
        area.setAttribute('readonly', '')
        area.style.position = 'fixed'
        area.style.top = '-9999px'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        return document.execCommand('copy')
      } catch {
        return false
      } finally {
        if (area && area.parentNode) area.parentNode.removeChild(area)
      }
    }

    function CapsuleJobLog({ t, logTail }) {
      const text = String(logTail || '').replace(/\r\n?/g, '\n')
      const [copied, setCopied] = useState(false)
      const copiedTimer = useRef(null)
      useEffect(() => () => {
        if (copiedTimer.current) clearTimeout(copiedTimer.current)
      }, [])
      const copyLog = useCallback(async () => {
        if (!text) return
        const ok = await copyTextToClipboard(text)
        if (!ok) return
        setCopied(true)
        if (copiedTimer.current) clearTimeout(copiedTimer.current)
        copiedTimer.current = setTimeout(() => {
          copiedTimer.current = null
          setCopied(false)
        }, 1600)
      }, [text])
      const copyLabel = copied ? t('rc.logCopied') : t('rc.logCopy')
      const lines = text ? text.split('\n') : []
      const content = lines.length > 0
        ? lines.map((line, index) => h('span', {
          key: index,
          className: `rc-job-log-line${capsuleLogLineIsError(line) ? ' is-error' : ''}`,
        }, index < lines.length - 1 ? `${line}\n` : line))
        : h('span', { className: 'rc-job-log-empty' }, t('rc.logEmpty'))
      return h('div', { className: 'rc-job-log-wrap' },
        h('button', {
          type: 'button',
          className: `rc-job-copy${copied ? ' is-copied' : ''}`,
          onClick: copyLog,
          disabled: !text,
          title: copyLabel,
          'aria-label': copyLabel,
        }, h(Icon, { name: copied ? 'check' : 'copy', size: 13 })),
        h('pre', { className: 'rv-log rc-job-log' }, content))
    }

    function CapsuleJobInlineBody({ t, detail, onCancel, onDelete, onRefresh, canceling = false, deleting = false }) {
      const job = asObject(detail && detail.job)
      if (!job.id) {
        return h('div', { className: 'rv-note rv-row' }, h(Spinner, { size: 12 }), t('common.loading'))
      }
      const active = job.status === 'queued' || job.status === 'running'
      const isRemake = String(job.kind || '').startsWith('remake.')
      const isOutput = ['video.start', 'scene.regenerate', 'video.concat', 'video.qa'].includes(job.kind)
      return h('div', { className: 'rc-job-inline' },
        job.params && job.params.requirements
          ? h('div', { className: 'rv-note rc-job-inline-requirements' }, String(job.params.requirements))
          : null,
        onRefresh || (active && onCancel) || (!active && onDelete)
          ? h('div', { className: 'rv-row rc-job-inline-actions' },
            h('span', { className: 'rv-note rc-job-inline-id' }, String(job.id).slice(0, 8)),
            onRefresh ? h(Button, { variant: 'ghost', size: 'sm', onClick: onRefresh },
              h(Icon, { name: 'refresh', size: 13 }), t('rc.refresh')) : null,
            active && onCancel ? h(Button, { variant: 'danger', size: 'sm', onClick: onCancel, disabled: canceling },
              canceling ? h(Spinner, { size: 12 }) : h(Icon, { name: 'stop', size: 13 }), t('rc.cancelJob')) : null,
            !active && onDelete ? h(Button, { variant: 'danger', size: 'sm', onClick: onDelete, disabled: deleting },
              h(Icon, { name: 'trash', size: 13 }), t('rc.deleteJob')) : null)
          : null,
        active ? h(ProgressBar, { value: null, label: capsuleKindText(t, job.kind) }) : null,
        h(CapsuleJobLog, { t, logTail: detail.logTail || '' }),
        isRemake ? h(CapsuleRemakeResult, { t, job }) : null,
        isOutput ? h(CapsuleOutputResult, { t, job }) : null,
        job.kind && job.kind.startsWith('runtime.') && job.result ? h('details', { className: 'rv-file-group' },
          h('summary', null, t('rc.runtime.result')),
          h('pre', { className: 'rv-prompt' }, toText(job.result))) : null)
    }

    function CapsuleJobAccordion({
      t, jobs, expandedId, detail, loading = false, emptyText, renderTitle,
      onToggle, onCancel, onDelete, onRefresh, canceling = false, deleting = false,
    }) {
      if (loading) {
        return h('div', { className: 'rv-note rv-row' }, h(Spinner, { size: 12 }), t('common.loading'))
      }
      if (jobs.length === 0) return h('div', { className: 'rv-note' }, emptyText)
      const detailJobId = detail && detail.job ? detail.job.id : null
      return h('div', { className: 'rc-job-list rc-job-accordion' },
        jobs.map((item) => {
          const expanded = item.id === expandedId
          const bodyId = `rc-job-body-${item.id}`
          return h('div', { key: item.id, className: `rc-job-item${expanded ? ' is-expanded' : ''}` },
            h('button', {
              type: 'button',
              className: `rc-job-row${expanded ? ' is-active' : ''}`,
              'aria-expanded': expanded ? 'true' : 'false',
              'aria-controls': bodyId,
              onClick: () => onToggle(item.id),
            },
            h(Icon, { name: 'chevron', size: 12, className: 'rc-job-chevron' }),
            h('span', { className: 'rc-job-row-title' }, renderTitle(item)),
            h(Badge, { tone: statusTone(item.status) }, t(`app.status.${item.status || 'queued'}`)),
            h('span', { className: 'rv-note' }, fmtDate(item.createdAt))),
            expanded ? h('div', { id: bodyId, className: 'rc-job-body' },
              detailJobId === item.id
                ? h(CapsuleJobInlineBody, {
                  t, detail, onCancel, onDelete, onRefresh, canceling, deleting,
                })
                : h('div', { className: 'rv-note rv-row' }, h(Spinner, { size: 12 }), t('common.loading'))) : null)
        }))
    }

    // -----------------------------------------------------------------------
    // Remake: optional swap step (people / objects / scenes)
    // -----------------------------------------------------------------------
    const SWAP_KIND_KEYS = {
      person: 'rc.remake.kind.person',
      animal: 'rc.remake.kind.animal',
      cartoon: 'rc.remake.kind.cartoon',
      avatar: 'rc.remake.kind.avatar',
      product: 'rc.remake.kind.product',
      other: 'rc.remake.kind.other',
    }

    function swapImageRel(jobId, image) {
      const path = String(image || '').replace(/\\/g, '/')
      const prefix = `/jobs/${jobId}/`
      const at = path.indexOf(prefix)
      if (at < 0) return ''
      const rest = path.slice(at + prefix.length)
      return rest.startsWith('out/') ? rest : ''
    }

    function remakeSwapContext(breakdown, jobId) {
      const text = (value) => (typeof value === 'string' ? value.trim() : (typeof value === 'number' ? String(value) : ''))
      const data = breakdown && typeof breakdown === 'object' ? breakdown : {}
      const plan = asObject(data.production_plan)
      const planIntent = asObject(plan.intent)
      const intent = Object.keys(planIntent).length > 0 ? planIntent : asObject(data.intent)
      const review = asObject(data.review_cast)
      const whole = asObject(data.whole_video_vlm)
      const fromCast = (key) => {
        const reviewed = asArray(review[key])
        return reviewed.length > 0 ? reviewed : asArray(whole[key])
      }
      const shots = asArray(data.shots)
      const byIndex = new Map()
      for (const shot of shots) {
        const index = Number(asObject(shot).index)
        if (Number.isFinite(index) && !byIndex.has(index)) byIndex.set(index, asObject(shot))
      }
      const shotNumbers = (value) => {
        const out = []
        for (const item of asArray(value)) {
          const index = Number(item)
          if (Number.isFinite(index) && index > 0 && !out.includes(index)) out.push(index)
        }
        return out
      }
      const thumbFor = (list) => {
        for (const index of list) {
          const shot = byIndex.get(index)
          const assets = asObject(shot && shot.assets)
          const frame = text(assets.first_frame) || text(assets.sheet)
          if (frame) return `out/${frame.replace(/^\/+/, '')}`
        }
        return ''
      }
      const views = []
      const seenFrom = new Set()
      const addView = (group, row) => {
        const from = text(row.from)
        if (!from || seenFrom.has(from.toLowerCase())) return
        seenFrom.add(from.toLowerCase())
        const shotsFor = shotNumbers(row.shots)
        views.push({
          id: `${group}-${views.length}`,
          group,
          from,
          name: text(row.name) || from,
          kind: text(row.kind),
          look: text(row.look),
          role: text(row.role),
          note: text(row.note),
          when: text(row.when),
          shots: shotsFor,
          thumb: thumbFor(shotsFor),
          to: '',
          image: '',
          imageRel: '',
        })
      }
      for (const item of fromCast('characters')) {
        const entry = asObject(item)
        const name = text(entry.name) || text(entry.id)
        addView('characters', {
          from: name || text(entry.look),
          name,
          kind: entry.kind,
          look: entry.look,
          role: entry.role,
          shots: entry.shots,
        })
      }
      for (const item of fromCast('props')) {
        const entry = asObject(item)
        addView('props', {
          from: entry.name,
          name: entry.name,
          note: entry.note,
          shots: entry.shots,
        })
      }
      for (const item of fromCast('scenes')) {
        const entry = asObject(item)
        addView('scenes', {
          from: text(entry.where) || text(entry.look),
          name: text(entry.where),
          when: entry.when,
          look: entry.look,
          shots: entry.shots,
        })
      }
      // Anything the shot analysis flagged as a reference or real material is still content the user may
      // want to replace, even when it is not in the whole-video cast.
      for (const shot of shots) {
        const record = asObject(shot)
        const material = asObject(record.material)
        const index = Number(record.index)
        for (const item of asArray(material.references).concat(asArray(material.items))) {
          const entry = asObject(item)
          const kind = text(entry.kind_zh) || text(entry.kind)
          const note = text(entry.description)
          addView('references', {
            from: note || kind,
            name: kind,
            kind,
            note,
            shots: shotNumbers(entry.shots).length > 0 ? shotNumbers(entry.shots) : (Number.isFinite(index) ? [index] : []),
          })
        }
      }
      const groups = { characters: [], props: [], scenes: [], references: [] }
      for (const view of views) groups[view.group].push(view)

      const loadedSwaps = asArray(intent.swaps).map((item) => asObject(item)).filter((item) => text(item.from) || text(item.to) || text(item.image))
      const used = new Set()
      for (const group of ['characters', 'props', 'scenes', 'references']) {
        for (const row of groups[group]) {
          const index = loadedSwaps.findIndex((item, at) => !used.has(at) && text(item.from).toLowerCase() === row.from.toLowerCase())
          if (index < 0) continue
          used.add(index)
          row.to = text(loadedSwaps[index].to)
          row.image = text(loadedSwaps[index].image)
          row.imageRel = swapImageRel(jobId, row.image)
        }
      }
      const custom = []
      loadedSwaps.forEach((item, index) => {
        if (used.has(index)) return
        const image = text(item.image)
        custom.push({
          id: `custom-${index}`,
          from: text(item.from),
          to: text(item.to),
          image,
          imageRel: swapImageRel(jobId, image),
        })
      })
      const adapt = asArray(intent.adapt).map((item, index) => {
        const entry = asObject(item)
        return {
          id: `adapt-${index}`,
          at: entry.at === null || entry.at === undefined || entry.at === '' ? '' : String(entry.at),
          source: text(entry.source),
          why: text(entry.why),
          now: text(entry.now),
        }
      })
      return { groups, custom, adapt }
    }

    function SwapImagePicker({ t, jobId, image, rel, disabled = false, onChange }) {
      const inputRef = useRef(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const filename = image ? String(image).split(/[\\/]/).pop() : ''
      const choose = async (file) => {
        if (!file || busy || disabled) return
        setBusy(true)
        setError('')
        try {
          const info = await uploadSwapImage(jobId, file)
          onChange(info)
        } catch (failure) {
          setError(localizeError(t, failure))
        } finally {
          setBusy(false)
        }
      }
      return h('div', { className: 'rv-swap-image' },
        h('input', {
          ref: inputRef,
          type: 'file',
          accept: 'image/png,image/jpeg,image/webp,image/gif',
          style: { display: 'none' },
          onChange: (event) => {
            const file = event.target.files ? event.target.files[0] : null
            event.target.value = ''
            void choose(file)
          },
        }),
        (rel || image)
          ? h('div', { className: 'rv-swap-image-current' },
            rel
              ? h('img', { src: fileUrl(jobId, rel), alt: filename || t('rc.remake.swaps.reference'), loading: 'lazy' })
              : h('span', { className: 'rv-note', title: image }, filename),
            h(Button, {
              size: 'sm', variant: 'ghost', disabled: busy || disabled, title: t('rc.remake.swaps.removeImage'),
              onClick: () => { setError(''); onChange(null) },
            }, h(Icon, { name: 'trash', size: 12 })))
          : null,
        h(Button, {
          size: 'sm', disabled: busy || disabled,
          onClick: () => { if (inputRef.current) inputRef.current.click() },
        }, busy ? h(Spinner, { size: 12 }) : h(Icon, { name: 'upload', size: 12 }),
        busy ? t('rc.remake.swaps.uploading') : (image ? t('rc.remake.swaps.replaceImage') : t('rc.remake.swaps.uploadImage'))),
        error ? h('div', { className: 'rv-note rv-warn' }, error) : null)
    }

    function RemakeTab({ t, job, breakdown, onOpenWorkspace }) {
      const [jobs, setJobs] = useState([])
      const [loading, setLoading] = useState(true)
      const [selectedId, setSelectedId] = useState(null)
      const [detail, setDetail] = useState(null)
      const plannedPlan = asObject(breakdown && breakdown.production_plan)
      const plannedIntent = asObject(plannedPlan.intent)
      const plannedEngine = String(plannedPlan.model || plannedIntent.model || (breakdown && breakdown.engine) || '').trim()
      const [engine, setEngine] = useState(plannedEngine)
      const [creditCeiling, setCreditCeiling] = useState('')
      const [videoEngineOptions, setVideoEngineOptions] = useState(VIDEO_ENGINE_SUGGESTIONS)
      const [generate, setGenerate] = useState('')
      const syncedEngine = useRef(plannedEngine)
      const [swapData, setSwapData] = useState({
        loaded: false, failed: false,
        groups: { characters: [], props: [], scenes: [], references: [] },
        custom: [], adapt: [],
      })
      const [swapsDirty, setSwapsDirty] = useState(false)
      const [adaptDirty, setAdaptDirty] = useState(false)
      const [notice, setNotice] = useState(null)
      const [starting, setStarting] = useState('')
      const [canceling, setCanceling] = useState(false)
      const selectedRef = useRef(null)
      const customSeq = useRef(0)
      const adaptSeq = useRef(0)
      const showError = useCallback((prefix, error) => {
        const message = localizeError(t, error)
        setNotice({ tone: 'error', text: prefix ? `${prefix}: ${message}` : message })
      }, [t])
      useEffect(() => {
        let alive = true
        capsuleRpc('config.get').then((data) => {
          if (!alive) return
          const config = asObject(data.config)
          const category = asArray(config.categories).find((item) => item.id === 'video')
          const options = asArray(asObject(category && category.selector).options)
            .map((item) => item.value)
            .filter(Boolean)
          if (options.length > 0) {
            setVideoEngineOptions(Array.from(new Set([...options, ...VIDEO_ENGINE_SUGGESTIONS])))
          }
          const ceilingField = findConfigField(config, 'JIMENG_CANVAS_CREDIT_CEILING')
          if (ceilingField && ceilingField.value) {
            setCreditCeiling((previous) => previous || String(ceilingField.value))
          }
        }).catch(() => {})
        return () => { alive = false }
      }, [])
      const refreshJobs = useCallback(async () => {
        try {
          const data = await capsuleRpc('jobs.list')
          const list = asArray(data.jobs).filter((item) => asObject(item.params).jobId === job.id && String(item.kind || '').startsWith('remake.'))
          setJobs(list)
        } catch (error) {
          showError(t('rc.error'), error)
        } finally {
          setLoading(false)
        }
      }, [job.id, showError, t])
      const refreshDetail = useCallback(async (id) => {
        if (!id) return
        try {
          const data = await capsuleRpc('jobs.get', { id })
          if (selectedRef.current === id) setDetail(data)
        } catch (error) {
          if (selectedRef.current === id) showError(t('rc.error'), error)
        }
      }, [showError, t])
      useEffect(() => { void refreshJobs() }, [refreshJobs])
      useEffect(() => { if (selectedId) void refreshDetail(selectedId) }, [selectedId, refreshDetail])
      useEffect(() => {
        if (!plannedEngine || plannedEngine === syncedEngine.current) return
        const previous = syncedEngine.current
        syncedEngine.current = plannedEngine
        if (!engine.trim() || normalizeEngineName(engine) === normalizeEngineName(previous)) setEngine(plannedEngine)
      }, [plannedEngine, engine])
      useEffect(() => {
        let alive = true
        setSwapData({
          loaded: false, failed: false,
          groups: { characters: [], props: [], scenes: [], references: [] },
          custom: [], adapt: [],
        })
        setSwapsDirty(false)
        setAdaptDirty(false)
        rpc('jobs.result', { id: job.id })
          .then((data) => {
            if (!alive) return
            const context = remakeSwapContext(asObject(data && data.breakdown), job.id)
            setSwapData({ loaded: true, failed: false, ...context })
          })
          .catch(() => {
            if (alive) setSwapData((previous) => ({ ...previous, loaded: true, failed: true }))
          })
        return () => { alive = false }
      }, [job.id])
      const anyActive = jobs.some((item) => item.status === 'queued' || item.status === 'running')
      useEffect(() => {
        if (!anyActive) return
        const timer = setInterval(() => { void refreshJobs() }, 2500)
        return () => clearInterval(timer)
      }, [anyActive, refreshJobs])
      const selectedStatus = detail && detail.job ? detail.job.status : null
      useEffect(() => {
        if (!selectedId || (selectedStatus !== 'queued' && selectedStatus !== 'running')) return
        const timer = setInterval(() => { void refreshDetail(selectedId) }, 1500)
        return () => clearInterval(timer)
      }, [selectedId, selectedStatus, refreshDetail])
      const preparedEngine = useMemo(() => {
        for (const item of jobs) {
          if (item.kind !== 'remake.prepare' || item.status !== 'done') continue
          const summary = asObject(asObject(item.result).summary)
          const value = String(summary.engine || '').trim()
          if (value) return value
        }
        return plannedEngine
      }, [jobs, plannedEngine])
      const start = useCallback(async (kind, extra, { paid = false } = {}) => {
        if (kind === 'remake.run') {
          const requested = extra && extra.engine ? String(extra.engine).trim() : ''
          if (requested && preparedEngine && normalizeEngineName(requested) !== normalizeEngineName(preparedEngine)) {
            setNotice({ tone: 'error', text: t('err.remakeEngineChanged') })
            return
          }
        }
        if (paid) {
          const ceiling = extra && extra.creditCeiling ? String(extra.creditCeiling) : ''
          const message = ceiling
            ? t('rc.remake.confirmPaidCeiling', { ceiling })
            : t('rc.remake.confirmPaid')
          if (!window.confirm(message)) return
        }
        setStarting(kind)
        setNotice(null)
        try {
          const params = { jobId: job.id, ...extra }
          if (paid) params.approved = true
          if (extra.engine !== undefined && !extra.engine) delete params.engine
          if (extra.generate !== undefined && !extra.generate) delete params.generate
          const data = await capsuleRpc('jobs.start', { kind, params })
          selectedRef.current = data.job.id
          setSelectedId(data.job.id)
          setDetail({ job: data.job, logTail: '' })
          setJobs((previous) => [data.job, ...previous.filter((item) => item.id !== data.job.id)])
          setNotice({ tone: 'info', text: t('rc.job.started') })
          void refreshJobs()
        } catch (error) {
          showError(t('rc.error'), error)
        } finally {
          setStarting('')
        }
      }, [job.id, refreshJobs, showError, t, preparedEngine])
      const updateSwapGroup = useCallback((group, id, patch) => {
        setSwapData((previous) => ({
          ...previous,
          groups: {
            ...previous.groups,
            [group]: asArray(previous.groups[group]).map((row) => (row.id === id ? { ...row, ...patch } : row)),
          },
        }))
        setSwapsDirty(true)
      }, [])
      const updateSwapCustom = useCallback((id, patch) => {
        setSwapData((previous) => ({
          ...previous,
          custom: previous.custom.map((row) => (row.id === id ? { ...row, ...patch } : row)),
        }))
        setSwapsDirty(true)
      }, [])
      const addSwapCustom = useCallback(() => {
        const id = `swap-custom-${customSeq.current++}`
        setSwapData((previous) => ({
          ...previous,
          custom: [...previous.custom, { id, from: '', to: '', image: '', imageRel: '' }],
        }))
        setSwapsDirty(true)
      }, [])
      const removeSwapCustom = useCallback((id) => {
        setSwapData((previous) => ({ ...previous, custom: previous.custom.filter((row) => row.id !== id) }))
        setSwapsDirty(true)
      }, [])
      const updateAdapt = useCallback((id, patch) => {
        setSwapData((previous) => ({
          ...previous,
          adapt: previous.adapt.map((row) => (row.id === id ? { ...row, ...patch } : row)),
        }))
        setAdaptDirty(true)
      }, [])
      const addAdapt = useCallback(() => {
        const id = `swap-adapt-${adaptSeq.current++}`
        setSwapData((previous) => ({
          ...previous,
          adapt: [...previous.adapt, { id, at: '', source: '', why: '', now: '' }],
        }))
        setAdaptDirty(true)
      }, [])
      const removeAdapt = useCallback((id) => {
        setSwapData((previous) => ({ ...previous, adapt: previous.adapt.filter((row) => row.id !== id) }))
        setAdaptDirty(true)
      }, [])
      const compileSwaps = useCallback(() => {
        const out = []
        const add = (row) => {
          const from = String(row.from || '').trim()
          const to = String(row.to || '').trim()
          const image = String(row.image || '').trim()
          if (!to && !image) return
          const swap = {}
          if (from) swap.from = from
          if (to) swap.to = to
          if (image) swap.image = image
          out.push(swap)
        }
        for (const group of ['characters', 'props', 'scenes', 'references']) {
          for (const row of asArray(swapData.groups[group])) add(row)
        }
        for (const row of swapData.custom) add(row)
        return out
      }, [swapData])
      const compileAdapt = useCallback(() => {
        const out = []
        for (const row of swapData.adapt) {
          const now = String(row.now || '').trim()
          const source = String(row.source || '').trim()
          const why = String(row.why || '').trim()
          const atText = String(row.at || '').trim()
          if (!now) {
            if (source || why || atText) throw new Error(t('rc.remake.swaps.adaptNowRequired'))
            continue
          }
          const entry = { now }
          if (source) entry.source = source
          if (why) entry.why = why
          if (atText) {
            const at = Number(atText)
            if (!Number.isFinite(at) || at < 0) throw new Error(t('rc.remake.swaps.secondsInvalid'))
            entry.at = at
          }
          out.push(entry)
        }
        return out
      }, [swapData, t])
      const onPrepare = useCallback(() => {
        const extra = { engine, generate }
        try {
          if (swapsDirty) extra.swaps = compileSwaps()
          if (adaptDirty) extra.adapt = compileAdapt()
        } catch (error) {
          setNotice({ tone: 'error', text: String((error && error.message) || error) })
          return
        }
        void start('remake.prepare', extra)
      }, [adaptDirty, compileAdapt, compileSwaps, engine, generate, start, swapsDirty])
      const onCancel = useCallback(async () => {
        const id = selectedRef.current
        if (!id) return
        setCanceling(true)
        try {
          await capsuleRpc('jobs.cancel', { id })
          void refreshDetail(id)
          void refreshJobs()
        } catch (error) {
          showError(t('rc.error'), error)
        } finally {
          setCanceling(false)
        }
      }, [refreshDetail, refreshJobs, showError, t])
      const toggleJob = useCallback((id) => {
        if (selectedRef.current === id) {
          selectedRef.current = null
          setSelectedId(null)
          setDetail(null)
          return
        }
        selectedRef.current = id
        setSelectedId(id)
        setDetail(null)
      }, [])
      const swapGroups = [
        ['characters', 'rc.remake.swaps.chars'],
        ['props', 'rc.remake.swaps.props'],
        ['scenes', 'rc.remake.swaps.scenes'],
        ['references', 'rc.remake.swaps.refs'],
      ]
      const candidateGroups = swapGroups
        .map(([group, labelKey]) => ({ group, labelKey, rows: asArray(swapData.groups[group]) }))
        .filter((entry) => entry.rows.length > 0)
      const swapDetail = (row) => {
        if (row.group === 'characters') {
          const kind = SWAP_KIND_KEYS[row.kind] ? t(SWAP_KIND_KEYS[row.kind]) : row.kind
          return [kind, row.look, row.role].filter(Boolean).join(' · ')
        }
        if (row.group === 'props') return row.note
        if (row.group === 'scenes') return [row.when, row.look].filter(Boolean).join(' · ')
        return [row.kind, row.note].filter(Boolean).join(' · ')
      }
      const renderSwapImage = (image, rel, onChange) => h(SwapImagePicker, {
        t, jobId: job.id, image, rel, disabled: Boolean(starting), onChange,
      })
      const renderSwapCandidate = (row) => {
        const detail = swapDetail(row)
        return h('div', { key: row.id, className: 'rv-swap-row' },
          h('div', { className: 'rv-swap-src' },
            row.thumb ? h('img', {
              className: 'rv-swap-thumb', src: fileUrl(job.id, row.thumb), alt: '', loading: 'lazy',
              onError: (event) => { event.currentTarget.style.display = 'none' },
            }) : null,
            h('div', { className: 'rv-swap-src-body' },
              h('div', { className: 'rv-swap-from' }, row.name || row.from),
              detail ? h('div', { className: 'rv-note rv-swap-look', title: detail }, detail) : null)),
          h('input', {
            className: 'rv-input', type: 'text', value: row.to,
            placeholder: t('rc.remake.swaps.toPlaceholder'),
            onChange: (event) => updateSwapGroup(row.group, row.id, { to: event.target.value }),
          }),
          renderSwapImage(row.image, row.imageRel, (info) => updateSwapGroup(row.group, row.id, {
            image: info ? info.path : '', imageRel: info ? info.rel : '',
          })))
      }
      const renderCustomSwap = (row) => h('div', { key: row.id, className: 'rv-swap-row rv-swap-row-custom' },
        h('input', {
          className: 'rv-input', type: 'text', value: row.from,
          placeholder: t('rc.remake.swaps.fromPlaceholder'),
          onChange: (event) => updateSwapCustom(row.id, { from: event.target.value }),
        }),
        h('input', {
          className: 'rv-input', type: 'text', value: row.to,
          placeholder: t('rc.remake.swaps.toPlaceholder'),
          onChange: (event) => updateSwapCustom(row.id, { to: event.target.value }),
        }),
        renderSwapImage(row.image, row.imageRel, (info) => updateSwapCustom(row.id, {
          image: info ? info.path : '', imageRel: info ? info.rel : '',
        })),
        h(Button, {
          size: 'sm', variant: 'ghost', disabled: Boolean(starting), title: t('rc.remake.swaps.remove'),
          onClick: () => removeSwapCustom(row.id),
        }, h(Icon, { name: 'trash', size: 12 })))
      const renderAdapt = (row) => h('div', { key: row.id, className: 'rv-adapt-row' },
        h('input', {
          className: 'rv-input', type: 'text', value: row.at,
          placeholder: t('rc.remake.swaps.adaptAt'),
          onChange: (event) => updateAdapt(row.id, { at: event.target.value }),
        }),
        h('input', {
          className: 'rv-input', type: 'text', value: row.source,
          placeholder: t('rc.remake.swaps.adaptSource'),
          onChange: (event) => updateAdapt(row.id, { source: event.target.value }),
        }),
        h('input', {
          className: 'rv-input', type: 'text', value: row.why,
          placeholder: t('rc.remake.swaps.adaptWhy'),
          onChange: (event) => updateAdapt(row.id, { why: event.target.value }),
        }),
        h('input', {
          className: 'rv-input', type: 'text', value: row.now,
          placeholder: t('rc.remake.swaps.adaptNow'),
          onChange: (event) => updateAdapt(row.id, { now: event.target.value }),
        }),
        h(Button, {
          size: 'sm', variant: 'ghost', disabled: Boolean(starting), title: t('rc.remake.swaps.remove'),
          onClick: () => removeAdapt(row.id),
        }, h(Icon, { name: 'trash', size: 12 })))
      return h('div', { className: 'rv-stack' },
        engineDatalist('rc-remake-video-engines', videoEngineOptions),
        notice ? h(Notice, { tone: notice.tone, onClose: () => setNotice(null), t }, notice.text) : null,
        h(Card, null,
          h('div', { className: 'rv-row', style: { justifyContent: 'space-between', flexWrap: 'wrap', alignItems: 'flex-start' } },
            h('div', { className: 'rv-stack', style: { gap: 4, minWidth: 0 } },
              h('div', { className: 'rv-card-title' }, t('rc.remake.title')),
              h('div', { className: 'rv-note' }, t('rc.remake.note'))),
            onOpenWorkspace ? h(Button, { size: 'sm', onClick: () => onOpenWorkspace(job.id) },
              h(Icon, { name: 'film', size: 13 }), t('rc.remake.openWorkspace')) : null),
          h('div', { className: 'rv-form-grid' },
            h(Field, { label: t('rc.remake.engine'), hint: t('rc.remake.engineHint') },
              h('input', {
                className: 'rv-input', type: 'text', value: engine, list: 'rc-remake-video-engines',
                placeholder: 'jimeng-seedance2.5 / jimeng-seedance2.0 / seedance2.0 / minimax-h3',
                onChange: (event) => setEngine(event.target.value),
              })),
            h(Field, { label: t('rc.video.creditCeiling'), hint: t('rc.video.creditCeilingHint') },
              h('input', {
                className: 'rv-input', type: 'number', min: 1, step: 1, value: creditCeiling,
                placeholder: t('rc.video.creditCeilingPlaceholder'),
                onChange: (event) => setCreditCeiling(event.target.value),
              })),
            h(Field, { label: t('rc.remake.generate'), hint: t('rc.remake.generateHint') },
              h(Select, {
                value: generate,
                onChange: setGenerate,
                options: [
                  { value: '', label: t('rc.remake.generateDefault') },
                  { value: 'ai', label: t('rc.remake.generateAi') },
                  { value: 'all', label: t('rc.remake.generateAll') },
                ],
              })))),
        h(Card, null,
          h('div', { className: 'rv-stack', style: { gap: 4, minWidth: 0 } },
            h('div', { className: 'rv-card-title' }, t('rc.remake.swaps.title')),
            h('div', { className: 'rv-note' }, t('rc.remake.swaps.hint')),
            h('div', { className: 'rv-note' }, t('rc.remake.swaps.scopeHint')),
            h('div', { className: 'rv-note' }, t('rc.remake.swaps.applyHint'))),
          h('div', { className: 'rv-stack', style: { gap: 10, marginTop: 10 } },
            !swapData.loaded
              ? h('div', { className: 'rv-note rv-row' }, h(Spinner, { size: 12 }), t('rc.remake.swaps.loading'))
              : swapData.failed
                ? h('div', { className: 'rv-note rv-warn' }, t('rc.remake.swaps.loadFailed'))
                : candidateGroups.length === 0
                  ? h('div', { className: 'rv-note' }, t('rc.remake.swaps.empty'))
                  : candidateGroups.map((entry) => h('div', { key: entry.group, className: 'rv-swap-group' },
                    h('div', { className: 'rv-swap-group-title' }, t(entry.labelKey)),
                    h('div', { className: 'rv-stack', style: { gap: 6 } }, entry.rows.map(renderSwapCandidate)))),
            h('div', { className: 'rv-swap-group' },
              h('div', { className: 'rv-swap-group-title' }, t('rc.remake.swaps.custom')),
              h('div', { className: 'rv-note' }, t('rc.remake.swaps.customHint')),
              swapData.custom.length > 0 ? h('div', { className: 'rv-stack', style: { gap: 6 } }, swapData.custom.map(renderCustomSwap)) : null,
              h('div', null, h(Button, {
                size: 'sm', disabled: Boolean(starting), onClick: addSwapCustom,
              }, h(Icon, { name: 'plus', size: 12 }), t('rc.remake.swaps.addCustom')))),
            h('div', { className: 'rv-swap-group' },
              h('div', { className: 'rv-swap-group-title' }, t('rc.remake.swaps.adaptTitle')),
              h('div', { className: 'rv-note' }, t('rc.remake.swaps.adaptHint')),
              swapData.adapt.length > 0 ? h('div', { className: 'rv-stack', style: { gap: 6 } }, swapData.adapt.map(renderAdapt)) : null,
              h('div', null, h(Button, {
                size: 'sm', disabled: Boolean(starting), onClick: addAdapt,
              }, h(Icon, { name: 'plus', size: 12 }), t('rc.remake.swaps.addAdapt')))))),
        h(Card, null,
          h('div', { className: 'rc-action-grid' },
            h(Button, { size: 'sm', onClick: () => start('remake.brief', { engine }), disabled: Boolean(starting) },
              starting === 'remake.brief' ? h(Spinner, { size: 12 }) : h(Icon, { name: 'sparkle', size: 13 }), t('rc.remake.brief')),
            h(Button, { size: 'sm', onClick: onPrepare, disabled: Boolean(starting) },
              starting === 'remake.prepare' ? h(Spinner, { size: 12 }) : h(Icon, { name: 'layers', size: 13 }), t('rc.remake.prepare')),
            h(Button, { size: 'sm', onClick: () => start('remake.run', { dryRun: true, ...(engine.trim() ? { engine: engine.trim() } : {}) }), disabled: Boolean(starting) },
              starting === 'remake.run' ? h(Spinner, { size: 12 }) : h(Icon, { name: 'play', size: 13 }), t('rc.remake.preview')),
            h(Button, {
              size: 'sm',
              onClick: () => {
                const value = Number(creditCeiling)
                const extra = {
                  dryRun: false,
                  ...(engine.trim() ? { engine: engine.trim() } : {}),
                  ...(Number.isFinite(value) && value > 0 ? { creditCeiling: Math.round(value) } : {}),
                }
                void start('remake.run', extra, { paid: true })
              },
              disabled: Boolean(starting),
            },
              starting === 'remake.run' ? h(Spinner, { size: 12 }) : h(Icon, { name: 'alert', size: 13 }), t('rc.remake.generatePaid')),
            h(Button, { size: 'sm', onClick: () => start('remake.assemble', {}), disabled: Boolean(starting) },
              starting === 'remake.assemble' ? h(Spinner, { size: 12 }) : h(Icon, { name: 'film', size: 13 }), t('rc.remake.assemble')))),
        h(Card, null,
          h('div', { className: 'rv-row', style: { justifyContent: 'space-between' } },
            h('div', { className: 'rv-card-title' }, t('rc.remake.history')),
            h(Button, { size: 'sm', variant: 'ghost', onClick: () => { void refreshJobs(); if (selectedId) void refreshDetail(selectedId) } }, h(Icon, { name: 'refresh', size: 13 }), t('rc.refresh'))),
          h(CapsuleJobAccordion, {
            t,
            jobs: jobs.slice(0, 20),
            expandedId: selectedId,
            detail,
            loading,
            emptyText: t('rc.remake.noJobs'),
            renderTitle: (item) => capsuleKindText(t, item.kind),
            onToggle: toggleJob,
            onCancel,
            canceling,
            onRefresh: () => { void refreshJobs(); if (selectedRef.current) void refreshDetail(selectedRef.current) },
          })))
    }

    // -----------------------------------------------------------------------
    // Capsule Cinema project studio
    // -----------------------------------------------------------------------
    // Remake a finished rea-video breakdown. This is the bridge between the
    // breakdown workspace and the reveal/remake flow: pick a done breakdown
    // job, then run brief -> optional swaps -> prepare -> preview -> generate -> assemble.
    function RemakePage({ t, initialJobId = '', onInitialConsumed, onOpenBreakdown }) {
      const [breakdowns, setBreakdowns] = useState([])
      const [loading, setLoading] = useState(true)
      const [refreshing, setRefreshing] = useState(false)
      const [selectedId, setSelectedId] = useState(initialJobId || '')
      const [selectedSummary, setSelectedSummary] = useState(null)
      const [notice, setNotice] = useState(null)

      const refresh = useCallback(async () => {
        setRefreshing(true)
        try {
          const data = await rpc('jobs.list')
          const list = asArray(data.jobs).filter((item) => item && item.status === 'done')
          setBreakdowns(list)
          setSelectedId((previous) => {
            const wanted = previous || initialJobId
            if (wanted && list.some((item) => item.id === wanted)) return wanted
            return list.length > 0 ? list[0].id : ''
          })
        } catch (error) {
          setNotice({ tone: 'error', text: localizeError(t, error) })
        } finally {
          setLoading(false)
          setRefreshing(false)
        }
      }, [initialJobId, t])

      useEffect(() => { void refresh() }, [refresh])
      useEffect(() => {
        if (initialJobId && onInitialConsumed) onInitialConsumed()
      }, [])

      useEffect(() => {
        if (!selectedId) {
          setSelectedSummary(null)
          return undefined
        }
        let alive = true
        rpc('jobs.result', { id: selectedId })
          .then((data) => {
            if (alive) setSelectedSummary(asObject(asObject(data.breakdown).summary))
          })
          .catch(() => {
            if (alive) setSelectedSummary(null)
          })
        return () => { alive = false }
      }, [selectedId])

      const selectedItem = breakdowns.find((item) => item.id === selectedId) || null
      const summaryText = selectedSummary
        ? t('rc.remakePage.breakdownMeta', {
          shots: selectedSummary.shots ?? '—',
          duration: selectedSummary.duration != null ? fmtDuration(selectedSummary.duration) : '—',
        })
        : ''

      return h('div', { className: 'rv-stack' },
        notice ? h(Notice, { tone: notice.tone, onClose: () => setNotice(null), t }, notice.text) : null,
        h(Card, null,
          h('div', { className: 'rv-row', style: { justifyContent: 'space-between', flexWrap: 'wrap', alignItems: 'flex-start' } },
            h('div', { className: 'rv-stack', style: { gap: 4, minWidth: 0 } },
              h('div', { className: 'rv-card-title' }, t('rc.remakePage.title')),
              h('div', { className: 'rv-note' }, t('rc.remakePage.hint'))),
            h(Button, { size: 'sm', variant: 'ghost', onClick: () => { void refresh() }, disabled: refreshing },
              refreshing ? h(Spinner, { size: 12 }) : h(Icon, { name: 'refresh', size: 13 }), t('rc.refresh'))),
          loading
            ? h('div', { className: 'rv-note rv-row' }, h(Spinner, { size: 12 }), t('rc.remakePage.loading'))
            : breakdowns.length === 0
              ? h('div', { className: 'rv-stack', style: { gap: 8 } },
                h('div', { className: 'rv-note' }, t('rc.remakePage.empty')),
                h('div', null, h(Button, { size: 'sm', variant: 'primary', onClick: () => { if (onOpenBreakdown) onOpenBreakdown('') } },
                  h(Icon, { name: 'film', size: 13 }), t('rc.remakePage.goBreakdown'))))
              : h('div', { className: 'rc-job-list' }, breakdowns.slice(0, 50).map((item) => h('button', {
                key: item.id,
                type: 'button',
                className: `rc-job-row${item.id === selectedId ? ' is-active' : ''}`,
                onClick: () => setSelectedId(item.id),
              },
              h('span', { className: 'rc-job-row-title' }, item.name || item.id),
              item.duration != null ? h('span', { className: 'rv-note' }, fmtDuration(item.duration)) : null,
              h(Badge, { tone: 'ok' }, t(`app.status.${item.status || 'done'}`)),
              h('span', { className: 'rv-note' }, fmtDate(item.createdAt)))))),
        selectedId ? h('div', { className: 'rv-stack' },
          h('div', { className: 'rv-row', style: { justifyContent: 'space-between', flexWrap: 'wrap' } },
            h('div', { className: 'rv-note' },
              `${t('rc.remakePage.selected')}: ${(selectedItem && selectedItem.name) || selectedId}${summaryText ? ` · ${summaryText}` : ''}`),
            onOpenBreakdown ? h(Button, { size: 'sm', variant: 'ghost', onClick: () => onOpenBreakdown(selectedId) },
              h(Icon, { name: 'film', size: 13 }), t('rc.remakePage.openBreakdown')) : null),
          h(RemakeTab, { key: selectedId, t, job: { id: selectedId } })) : null)
    }

    const DEFAULT_VIDEO_FORM = {
      requirements: '',
      targetDuration: 30,
      aspectRatio: '9:16',
      platform: '抖音',
      capsule: '',
      storyboardOnly: false,
      imageEngine: '',
      videoEngine: '',
      creditCeiling: '',
      addSubtitles: true,
      addBackgroundMusic: true,
      generateCopywriting: true,
    }

    function ProjectsPage({ t, initialCapsule = '', onInitialConsumed, onOpenChannels, onOpenRemakePage }) {
      const [form, setForm] = useState({ ...DEFAULT_VIDEO_FORM, capsule: initialCapsule || '' })
      const [jobs, setJobs] = useState([])
      const [jobsLoading, setJobsLoading] = useState(true)
      const [selectedId, setSelectedId] = useState(null)
      const [detail, setDetail] = useState(null)
      const [catalog, setCatalog] = useState([])
      const [catalogError, setCatalogError] = useState('')
      const [notice, setNotice] = useState(null)
      const [starting, setStarting] = useState(false)
      const [canceling, setCanceling] = useState(false)
      const [deleting, setDeleting] = useState(false)
      const [followBusy, setFollowBusy] = useState('')
      const [sceneForm, setSceneForm] = useState({ sceneId: '1', imagePrompt: '', videoPrompt: '', skipImage: false })
      const [imageEngineOptions, setImageEngineOptions] = useState(IMAGE_ENGINE_SUGGESTIONS)
      const [videoEngineOptions, setVideoEngineOptions] = useState(VIDEO_ENGINE_SUGGESTIONS)
      const selectedRef = useRef(null)

      const setField = (key, value) => setForm((previous) => ({ ...previous, [key]: value }))
      const showError = useCallback((prefix, error) => {
        const message = localizeError(t, error)
        setNotice({ tone: 'error', text: prefix ? `${prefix}: ${message}` : message })
      }, [t])

      useEffect(() => {
        if (initialCapsule) setForm((previous) => ({ ...previous, capsule: initialCapsule }))
        if (onInitialConsumed) onInitialConsumed()
      }, [])

      useEffect(() => {
        let alive = true
        capsuleRpc('config.get').then((data) => {
          if (!alive) return
          const config = asObject(data.config)
          const categories = asArray(config.categories)
          const imageCategory = categories.find((item) => item.id === 'image')
          const videoCategory = categories.find((item) => item.id === 'video')
          const imageOptions = asArray(asObject(imageCategory && imageCategory.selector).options)
            .map((item) => item.value)
            .filter(Boolean)
          const videoOptions = asArray(asObject(videoCategory && videoCategory.selector).options)
            .map((item) => item.value)
            .filter(Boolean)
          if (imageOptions.length > 0) {
            setImageEngineOptions(Array.from(new Set([...imageOptions, ...IMAGE_ENGINE_SUGGESTIONS])))
          }
          if (videoOptions.length > 0) {
            setVideoEngineOptions(Array.from(new Set([...videoOptions, ...VIDEO_ENGINE_SUGGESTIONS])))
          }
          const ceilingField = findConfigField(config, 'JIMENG_CANVAS_CREDIT_CEILING')
          if (ceilingField && ceilingField.value) {
            setForm((previous) => (previous.creditCeiling ? previous : { ...previous, creditCeiling: String(ceilingField.value) }))
          }
        }).catch(() => {})
        return () => { alive = false }
      }, [])

      const refreshJobs = useCallback(async () => {
        try {
          const data = await capsuleRpc('jobs.list')
          const list = asArray(data.jobs).filter((item) => !String(item.kind || '').startsWith('runtime.'))
          setJobs(list)
        } catch (error) {
          showError(t('rc.error'), error)
        } finally {
          setJobsLoading(false)
        }
      }, [showError, t])

      const refreshDetail = useCallback(async (id) => {
        if (!id) return
        try {
          const data = await capsuleRpc('jobs.get', { id })
          if (selectedRef.current === id) setDetail(data)
        } catch (error) {
          if (selectedRef.current === id) showError(t('rc.error'), error)
        }
      }, [showError, t])

      const refreshCatalog = useCallback(async () => {
        try {
          const data = await capsuleRpc('catalog.list')
          setCatalog(capsuleCatalogList(data.catalog))
          setCatalogError('')
        } catch (error) {
          setCatalog([])
          setCatalogError(localizeError(t, error))
        }
      }, [t])

      useEffect(() => {
        void refreshJobs()
        void refreshCatalog()
      }, [refreshJobs, refreshCatalog])

      useEffect(() => {
        if (selectedId) void refreshDetail(selectedId)
      }, [selectedId, refreshDetail])

      const projectJobs = jobs.filter((item) => !String(item.kind || '').startsWith('runtime.'))
      const anyActive = projectJobs.some((item) => item.status === 'queued' || item.status === 'running')
      useEffect(() => {
        if (!anyActive) return
        const timer = setInterval(() => {
          void refreshJobs()
          if (selectedRef.current) void refreshDetail(selectedRef.current)
        }, 2500)
        return () => clearInterval(timer)
      }, [anyActive, refreshJobs, refreshDetail])

      const selectedStatus = detail && detail.job ? detail.job.status : null
      useEffect(() => {
        if (!selectedId || (selectedStatus !== 'queued' && selectedStatus !== 'running')) return
        const timer = setInterval(() => { void refreshDetail(selectedId) }, 1500)
        return () => clearInterval(timer)
      }, [selectedId, selectedStatus, refreshDetail])

      const startVideo = async () => {
        const requirements = String(form.requirements || '').trim()
        if (!requirements) {
          setNotice({ tone: 'error', text: t('rc.video.requirementsRequired') })
          return
        }
        const ceilingValue = Number(form.creditCeiling)
        const creditCeiling = Number.isFinite(ceilingValue) && ceilingValue > 0 ? Math.round(ceilingValue) : null
        const confirmText = creditCeiling
          ? t('rc.video.confirmFullCeiling', { ceiling: creditCeiling })
          : t('rc.video.confirmFull')
        if (!form.storyboardOnly && !window.confirm(confirmText)) return
        setStarting(true)
        setNotice(null)
        try {
          const data = await capsuleRpc('jobs.start', {
            kind: 'video.start',
            params: {
              requirements,
              targetDuration: Number(form.targetDuration) || 30,
              aspectRatio: form.aspectRatio,
              platform: form.platform || '抖音',
              capsule: form.capsule || undefined,
              storyboardOnly: form.storyboardOnly === true,
              imageEngine: form.imageEngine,
              videoEngine: form.videoEngine,
              ...(creditCeiling ? { creditCeiling } : {}),
              addSubtitles: form.addSubtitles,
              addBackgroundMusic: form.addBackgroundMusic,
              generateCopywriting: form.generateCopywriting,
              approved: true,
            },
          })
          selectedRef.current = data.job.id
          setSelectedId(data.job.id)
          setDetail({ job: data.job, logTail: '' })
          setJobs((previous) => [data.job, ...previous.filter((item) => item.id !== data.job.id)])
          setNotice({ tone: 'info', text: form.storyboardOnly ? t('rc.video.startedStoryboard') : t('rc.video.startedFull') })
          void refreshJobs()
        } catch (error) {
          showError(t('rc.video.startFailed'), error)
        } finally {
          setStarting(false)
        }
      }

      const launchFollowUp = async (kind, params) => {
        setFollowBusy(kind)
        setNotice(null)
        try {
          const data = await capsuleRpc('jobs.start', { kind, params })
          selectedRef.current = data.job.id
          setSelectedId(data.job.id)
          setDetail({ job: data.job, logTail: '' })
          setJobs((previous) => [data.job, ...previous.filter((item) => item.id !== data.job.id)])
          setNotice({ tone: 'info', text: t('rc.job.started') })
          void refreshJobs()
        } catch (error) {
          showError(t('rc.error'), error)
        } finally {
          setFollowBusy('')
        }
      }

      const runScene = () => {
        const outputJob = detail && detail.job ? detail.job : null
        if (!outputJob || !outputJob.outputRel) return
        const sceneId = Number(sceneForm.sceneId)
        if (!Number.isInteger(sceneId) || sceneId < 1) {
          setNotice({ tone: 'error', text: t('rc.follow.sceneIdInvalid') })
          return
        }
        const ceilingValue = Number(form.creditCeiling)
        const creditCeiling = Number.isFinite(ceilingValue) && ceilingValue > 0 ? Math.round(ceilingValue) : null
        if (!window.confirm(creditCeiling ? t('rc.follow.sceneConfirmCeiling', { ceiling: creditCeiling }) : t('rc.follow.sceneConfirm'))) return
        const params = {
          workspaceRel: outputJob.outputRel,
          sceneId,
          skipImage: sceneForm.skipImage === true,
          aspectRatio: form.aspectRatio,
          ...(creditCeiling ? { creditCeiling } : {}),
          approved: true,
        }
        if (String(sceneForm.imagePrompt || '').trim()) params.imagePrompt = String(sceneForm.imagePrompt).trim()
        if (String(sceneForm.videoPrompt || '').trim()) params.videoPrompt = String(sceneForm.videoPrompt).trim()
        if (String(form.imageEngine || '').trim()) params.imageEngine = String(form.imageEngine).trim()
        if (String(form.videoEngine || '').trim()) params.videoEngine = String(form.videoEngine).trim()
        void launchFollowUp('scene.regenerate', params)
      }

      const cancelSelected = async () => {
        const id = selectedRef.current
        if (!id) return
        setCanceling(true)
        try {
          await capsuleRpc('jobs.cancel', { id })
          void refreshJobs()
          void refreshDetail(id)
        } catch (error) {
          showError(t('rc.error'), error)
        } finally {
          setCanceling(false)
        }
      }

      const deleteSelected = async () => {
        const id = selectedRef.current
        if (!id || !window.confirm(t('rc.job.deleteConfirm'))) return
        setDeleting(true)
        try {
          await capsuleRpc('jobs.delete', { id })
          selectedRef.current = null
          setSelectedId(null)
          setDetail(null)
          setJobs((previous) => previous.filter((item) => item.id !== id))
          void refreshJobs()
        } catch (error) {
          showError(t('rc.error'), error)
        } finally {
          setDeleting(false)
        }
      }
      const toggleJob = useCallback((id) => {
        if (selectedRef.current === id) {
          selectedRef.current = null
          setSelectedId(null)
          setDetail(null)
          return
        }
        selectedRef.current = id
        setSelectedId(id)
        setDetail(null)
      }, [])

      const capsuleOptions = [{ value: '', label: t('rc.video.noCapsule') }]
      for (const item of catalog) {
        const name = capsuleNameOf(item)
        if (!name) continue
        capsuleOptions.push({ value: name, label: `${capsuleTitleOf(item)} (${name})` })
      }
      if (form.capsule && !catalog.some((item) => capsuleNameOf(item) === form.capsule)) {
        capsuleOptions.push({ value: form.capsule, label: form.capsule })
      }
      const selectedOutputJob = detail && detail.job && detail.job.status === 'done'
        && detail.job.outputRel && ['video.start', 'scene.regenerate', 'video.concat', 'video.qa'].includes(detail.job.kind)
        ? detail.job : null

      return h('div', { className: 'rv-stack' },
        engineDatalist('rc-projects-image-engines', imageEngineOptions),
        engineDatalist('rc-projects-video-engines', videoEngineOptions),
        notice ? h(Notice, { tone: notice.tone, onClose: () => setNotice(null), t }, notice.text) : null,
        h(Card, null,
          h('div', { className: 'rv-card-title' }, t('rc.projects.newTitle')),
          h('div', { className: 'rv-note' }, t('rc.projects.newHint')),
          h(Field, { label: t('rc.video.requirements'), hint: t('rc.video.requirementsHint') },
            h('textarea', {
              className: 'rv-input rc-textarea',
              rows: 3,
              value: form.requirements,
              placeholder: t('rc.video.requirementsPlaceholder'),
              onChange: (event) => setField('requirements', event.target.value),
            })),
          h('div', { className: 'rv-form-grid' },
            h(Field, { label: t('rc.video.duration') },
              h('input', {
                className: 'rv-input', type: 'number', min: 1, max: 180, value: form.targetDuration,
                onChange: (event) => setField('targetDuration', event.target.value),
              })),
            h(Field, { label: t('rc.video.aspect') },
              h(Select, {
                value: form.aspectRatio,
                onChange: (value) => setField('aspectRatio', value),
                options: ['9:16', '16:9', '1:1', '4:3', '3:4'].map((value) => ({ value, label: value })),
              })),
            h(Field, { label: t('rc.video.platform') },
              h('input', {
                className: 'rv-input', type: 'text', value: form.platform,
                onChange: (event) => setField('platform', event.target.value),
              })),
            h(Field, { label: t('rc.video.capsule'), hint: catalogError ? t('rc.video.catalogUnavailable') : t('rc.video.capsuleHint') },
              h(Select, {
                value: form.capsule || '',
                onChange: (value) => setField('capsule', value),
                options: capsuleOptions,
              }))),
          h('div', { className: 'rv-form-grid' },
            h(Field, { label: t('rc.video.imageEngine'), hint: t('rc.video.engineHint') },
              h('input', {
                className: 'rv-input', type: 'text', value: form.imageEngine, list: 'rc-projects-image-engines',
                placeholder: 'jimeng-seedream / volcengine-seedream / openai-images / gemini-image',
                onChange: (event) => setField('imageEngine', event.target.value),
              })),
            h(Field, { label: t('rc.video.videoEngine'), hint: t('rc.video.engineHint') },
              h('input', {
                className: 'rv-input', type: 'text', value: form.videoEngine, list: 'rc-projects-video-engines',
                placeholder: 'jimeng-seedance2.5 / jimeng-seedance2.0 / seedance2.0 / minimax-h3',
                onChange: (event) => setField('videoEngine', event.target.value),
              })),
            h(Field, { label: t('rc.video.creditCeiling'), hint: t('rc.video.creditCeilingHint') },
              h('input', {
                className: 'rv-input', type: 'number', min: 1, step: 1, value: form.creditCeiling,
                placeholder: t('rc.video.creditCeilingPlaceholder'),
                onChange: (event) => setField('creditCeiling', event.target.value),
              }))),
          catalogError ? h('div', { className: 'rv-note rv-warn' }, `${t('rc.video.catalogUnavailable')}: ${catalogError}`) : null,
          h('div', { className: 'rc-check-grid' },
            h(Checkbox, {
              checked: form.storyboardOnly,
              onChange: (value) => setField('storyboardOnly', value),
              label: t('rc.video.storyboardOnly'),
              hint: t('rc.video.storyboardOnlyHint'),
            }),
            h(Checkbox, { checked: form.addSubtitles, onChange: (value) => setField('addSubtitles', value), label: t('rc.video.subtitles') }),
            h(Checkbox, { checked: form.addBackgroundMusic, onChange: (value) => setField('addBackgroundMusic', value), label: t('rc.video.bgm') }),
            h(Checkbox, { checked: form.generateCopywriting, onChange: (value) => setField('generateCopywriting', value), label: t('rc.video.copywriting') })),
          h('div', { className: 'rv-row' },
            h(Button, {
              variant: 'primary',
              onClick: startVideo,
              disabled: starting,
            }, starting ? h(Spinner, { size: 13 }) : h(Icon, { name: 'sparkle', size: 13 }),
            form.storyboardOnly ? t('rc.video.startStoryboard') : t('rc.video.startFull')),
            catalog.length === 0 && onOpenChannels ? h(Button, { variant: 'ghost', size: 'sm', onClick: onOpenChannels }, h(Icon, { name: 'settings', size: 13 }), t('rc.goChannels')) : null),
          h('div', { className: 'rv-note' }, t('rc.video.costNote'))),
        h(Card, null,
          h('div', { className: 'rv-row', style: { justifyContent: 'space-between' } },
            h('div', { className: 'rv-card-title' }, t('rc.jobs.title')),
            h(Button, { variant: 'ghost', size: 'sm', onClick: () => { void refreshJobs(); if (selectedRef.current) void refreshDetail(selectedRef.current) } },
              h(Icon, { name: 'refresh', size: 13 }), t('rc.refresh'))),
          h('div', { className: 'rv-row', style: { justifyContent: 'space-between', flexWrap: 'wrap' } },
            h('div', { className: 'rv-note', style: { flex: 1, minWidth: 0 } }, t('rc.projects.remakeHint')),
            onOpenRemakePage ? h(Button, { size: 'sm', onClick: onOpenRemakePage },
              h(Icon, { name: 'film', size: 13 }), t('rc.projects.openRemake')) : null),
          h(CapsuleJobAccordion, {
            t,
            jobs: projectJobs.slice(0, 60),
            expandedId: selectedId,
            detail,
            loading: jobsLoading,
            emptyText: t('rc.jobs.empty'),
            renderTitle: (item) => [
              capsuleKindText(t, item.kind),
              asObject(item.params).capsule ? ` · ${asObject(item.params).capsule}` : '',
              asObject(item.params).requirements ? ` · ${String(asObject(item.params).requirements).slice(0, 46)}` : '',
            ],
            onToggle: toggleJob,
            onCancel: cancelSelected,
            onDelete: deleteSelected,
            onRefresh: () => { void refreshJobs(); if (selectedRef.current) void refreshDetail(selectedRef.current) },
            canceling,
            deleting,
          })),
        selectedOutputJob ? h(Card, null,
          h('div', { className: 'rv-card-title' }, t('rc.follow.title')),
          h('div', { className: 'rv-note' }, t('rc.follow.hint')),
          h('div', { className: 'rv-row' },
            h(Button, {
              size: 'sm', onClick: () => { void launchFollowUp('video.concat', { workspaceRel: selectedOutputJob.outputRel }) },
              disabled: Boolean(followBusy),
            }, followBusy === 'video.concat' ? h(Spinner, { size: 12 }) : h(Icon, { name: 'layers', size: 13 }), t('rc.follow.concat')),
            h(Button, {
              size: 'sm', onClick: () => { void launchFollowUp('video.qa', { workspaceRel: selectedOutputJob.outputRel }) },
              disabled: Boolean(followBusy),
            }, followBusy === 'video.qa' ? h(Spinner, { size: 12 }) : h(Icon, { name: 'check', size: 13 }), t('rc.follow.qa'))),
          h('div', { className: 'rv-form-grid', style: { marginTop: 10 } },
            h(Field, { label: t('rc.follow.sceneId') },
              h('input', {
                className: 'rv-input', type: 'number', min: 1, value: sceneForm.sceneId,
                onChange: (event) => setSceneForm((previous) => ({ ...previous, sceneId: event.target.value })),
              })),
            h(Field, { label: t('rc.follow.imagePrompt') },
              h('input', {
                className: 'rv-input', type: 'text', value: sceneForm.imagePrompt, placeholder: t('rc.follow.promptPlaceholder'),
                onChange: (event) => setSceneForm((previous) => ({ ...previous, imagePrompt: event.target.value })),
              })),
            h(Field, { label: t('rc.follow.videoPrompt') },
              h('input', {
                className: 'rv-input', type: 'text', value: sceneForm.videoPrompt, placeholder: t('rc.follow.promptPlaceholder'),
                onChange: (event) => setSceneForm((previous) => ({ ...previous, videoPrompt: event.target.value })),
              }))),
          h(Checkbox, {
            checked: sceneForm.skipImage,
            onChange: (value) => setSceneForm((previous) => ({ ...previous, skipImage: value })),
            label: t('rc.follow.skipImage'),
          }),
          h('div', { className: 'rv-row', style: { marginTop: 8 } },
            h(Button, { variant: 'primary', size: 'sm', onClick: runScene, disabled: Boolean(followBusy) },
              followBusy === 'scene.regenerate' ? h(Spinner, { size: 12 }) : h(Icon, { name: 'refresh', size: 13 }), t('rc.follow.scene')))) : null)
    }

    // -----------------------------------------------------------------------
    // Capsule Cinema recipes
    // -----------------------------------------------------------------------
    function RecipesPage({ t, onUseCapsule }) {
      const [catalog, setCatalog] = useState([])
      const [loading, setLoading] = useState(true)
      const [catalogError, setCatalogError] = useState('')
      const [selectedName, setSelectedName] = useState(null)
      const [detail, setDetail] = useState(null)
      const [detailLoading, setDetailLoading] = useState(false)
      const [notice, setNotice] = useState(null)
      const [packed, setPacked] = useState(null)
      const [packBusy, setPackBusy] = useState('')
      const [uploading, setUploading] = useState(false)
      const [uploadText, setUploadText] = useState('')
      const uploadRef = useRef(null)
      const openedRef = useRef(null)
      const showError = useCallback((prefix, error) => {
        const message = localizeError(t, error)
        setNotice({ tone: 'error', text: prefix ? `${prefix}: ${message}` : message })
      }, [t])

      const loadCatalog = useCallback(async () => {
        setLoading(true)
        try {
          const data = await capsuleRpc('catalog.list')
          const list = capsuleCatalogList(data.catalog)
          setCatalog(list)
          setCatalogError('')
          if (selectedName && !list.some((item) => capsuleNameOf(item) === selectedName)) {
            openedRef.current = null
            setSelectedName(null)
            setDetail(null)
          }
        } catch (error) {
          setCatalog([])
          setCatalogError(localizeError(t, error))
        } finally {
          setLoading(false)
        }
      }, [selectedName, t])

      useEffect(() => { void loadCatalog() }, [])

      const openCapsule = async (name) => {
        openedRef.current = name
        setSelectedName(name)
        setDetail(null)
        setDetailLoading(true)
        setPacked(null)
        try {
          const data = await capsuleRpc('catalog.show', { name })
          if (openedRef.current === name) setDetail({ name, capsule: data.capsule, docs: asArray(data.docs) })
        } catch (error) {
          if (openedRef.current === name) showError(t('rc.error'), error)
        } finally {
          if (openedRef.current === name) setDetailLoading(false)
        }
      }

      const pack = async (name) => {
        setPackBusy(name)
        setNotice(null)
        try {
          const data = await capsuleRpc('capsule.pack', { name })
          const raw = data.envelope && typeof data.envelope.package === 'string' ? data.envelope.package : ''
          let file = raw.split(/[\\/]/).pop() || ''
          if (!file) {
            const zips = asArray(data.files).filter((entry) => /\.zip$/i.test(entry)).sort()
            file = zips[zips.length - 1] || ''
          }
          setPacked({ name, file })
          setNotice({ tone: 'success', text: t('rc.recipes.packed') })
        } catch (error) {
          showError(t('rc.recipes.packFailed'), error)
        } finally {
          setPackBusy('')
        }
      }

      const uploadPackage = async (event) => {
        const file = event.target.files && event.target.files[0] ? event.target.files[0] : null
        event.target.value = ''
        if (!file) return
        setUploading(true)
        setUploadText('')
        setNotice(null)
        try {
          const uploaded = await uploadCapsulePackage(file, (loaded, total) => {
            setUploadText(total > 0 ? `${Math.round((loaded / total) * 100)}%` : fmtBytes(loaded))
          })
          setNotice({ tone: 'info', text: t('rc.recipes.installing') })
          await capsuleRpc('capsule.install', { file: uploaded.file })
          setNotice({ tone: 'success', text: t('rc.recipes.installed') })
          await loadCatalog()
        } catch (error) {
          showError(t('rc.recipes.uploadFailed'), error)
        } finally {
          setUploading(false)
          setUploadText('')
        }
      }

      const current = detail && detail.name === selectedName ? detail : null
      return h('div', { className: 'rv-stack' },
        notice ? h(Notice, { tone: notice.tone, onClose: () => setNotice(null), t }, notice.text) : null,
        h(Card, null,
          h('div', { className: 'rv-row', style: { justifyContent: 'space-between', flexWrap: 'wrap' } },
            h('div', { className: 'rv-stack', style: { gap: 4, minWidth: 0 } },
              h('div', { className: 'rv-card-title' }, t('rc.recipes.title')),
              h('div', { className: 'rv-note' }, t('rc.recipes.hint'))),
            h('div', { className: 'rv-row' },
              h(Button, { size: 'sm', onClick: () => { void loadCatalog() } }, h(Icon, { name: 'refresh', size: 13 }), t('rc.refresh')),
              h(Button, { size: 'sm', onClick: () => uploadRef.current && uploadRef.current.click(), disabled: uploading },
                uploading ? h(Spinner, { size: 12 }) : h(Icon, { name: 'upload', size: 13 }),
                uploading ? `${t('rc.recipes.uploading')} ${uploadText}` : t('rc.recipes.upload')),
              h('input', { ref: uploadRef, type: 'file', accept: '.zip,application/zip', style: { display: 'none' }, onChange: uploadPackage }))),
          h('div', { className: 'rv-note' }, t('rc.recipes.uploadHint'))),
        h('div', { className: 'rc-recipe-layout' },
          h(Card, null,
            loading ? h('div', { className: 'rv-note rv-row' }, h(Spinner, { size: 12 }), t('common.loading'))
              : catalogError ? h('div', { className: 'rv-note rv-danger' }, catalogError)
                : catalog.length === 0 ? h('div', { className: 'rv-note' }, t('rc.recipes.empty'))
                  : h('div', { className: 'rv-stack', style: { gap: 6 } }, catalog.map((item) => {
                    const name = capsuleNameOf(item)
                    if (!name) return null
                    const lifecycle = capsuleLifecycleOf(item)
                    return h('button', {
                      key: name, type: 'button',
                      className: `rc-recipe-item${name === selectedName ? ' is-active' : ''}`,
                      onClick: () => { void openCapsule(name) },
                    },
                    h('div', { className: 'rv-row', style: { justifyContent: 'space-between' } },
                      h('strong', null, capsuleTitleOf(item)),
                      lifecycle ? h(Badge, { tone: lifecycle === 'blocked' || lifecycle === 'review_required' ? 'warn' : 'ok' }, lifecycle) : null),
                    h('div', { className: 'rv-note rc-recipe-name' }, name),
                    capsuleSummaryOf(item) ? h('div', { className: 'rv-note rc-recipe-summary' }, capsuleSummaryOf(item)) : null)
                  }))),
          h(Card, null,
            !selectedName ? h('div', { className: 'rv-note' }, t('rc.recipes.selectHint'))
              : detailLoading ? h('div', { className: 'rv-note rv-row' }, h(Spinner, { size: 12 }), t('common.loading'))
                : current ? h('div', { className: 'rv-stack' },
                  h('div', { className: 'rv-row', style: { justifyContent: 'space-between', flexWrap: 'wrap' } },
                    h('strong', { className: 'rc-recipe-title' }, capsuleTitleOf(current.capsule || { name: current.name })),
                    h('span', { className: 'rv-note' }, current.name)),
                  h('div', { className: 'rv-row' },
                    h(Button, { variant: 'primary', size: 'sm', onClick: () => onUseCapsule(current.name) }, h(Icon, { name: 'sparkle', size: 13 }), t('rc.recipes.use')),
                    h(Button, { size: 'sm', onClick: () => { void pack(current.name) }, disabled: packBusy === current.name },
                      packBusy === current.name ? h(Spinner, { size: 12 }) : h(Icon, { name: 'download', size: 13 }), t('rc.recipes.pack')),
                    packed && packed.name === current.name && packed.file
                      ? h(Button, { size: 'sm', href: capsuleFileUrl('packages', packed.file, true), download: true }, h(Icon, { name: 'download', size: 13 }), packed.file)
                      : null),
                  asArray(current.docs).length === 0 ? h('div', { className: 'rv-note' }, t('rc.recipes.noDocs'))
                    : asArray(current.docs).map((doc, index) => h('details', {
                      key: doc.name, className: 'rv-file-group', open: index === 0,
                    }, h('summary', null, doc.name), h('pre', { className: 'rv-prompt rc-doc' }, doc.text))))
                  : h('div', { className: 'rv-note' }, t('rc.recipes.selectHint')))))
    }

    // -----------------------------------------------------------------------
    // Capsule Cinema channels and runtime
    // -----------------------------------------------------------------------
    function ChannelsPage({ t }) {
      const [status, setStatus] = useState(null)
      const [statusLoading, setStatusLoading] = useState(true)
      const [config, setConfig] = useState(null)
      const [draft, setDraft] = useState({})
      const [activeProtocols, setActiveProtocols] = useState({})
      const [clearKeys, setClearKeys] = useState({})
      const [notice, setNotice] = useState(null)
      const [busy, setBusy] = useState('')
      const [starting, setStarting] = useState('')
      const [runtimeJobId, setRuntimeJobId] = useState(null)
      const [runtimeDetail, setRuntimeDetail] = useState(null)
      const [runtimeJobs, setRuntimeJobs] = useState([])
      const [canceling, setCanceling] = useState(false)
      const [jimeng, setJimeng] = useState(null)
      const [jimengLoading, setJimengLoading] = useState(false)
      const runtimeRef = useRef(null)

      const showError = useCallback((prefix, error) => {
        const message = localizeError(t, error)
        setNotice({ tone: 'error', text: prefix ? `${prefix}: ${message}` : message })
      }, [t])

      const resetDraft = useCallback((data) => {
        const next = {}
        const active = {}
        for (const category of asArray(data && data.categories)) {
          const selector = category.selector
          if (selector && selector.key) {
            next[selector.key] = selector.value || ''
            const option = asArray(selector.options).find((item) => item.value === (selector.value || ''))
            const firstProtocol = asArray(category.protocols)[0] && asArray(category.protocols)[0].id
            active[category.id] = (option && option.protocol) || firstProtocol || ''
          } else {
            const firstProtocol = asArray(category.protocols)[0]
            active[category.id] = firstProtocol ? firstProtocol.id : ''
          }
          for (const protocol of asArray(category.protocols)) {
            for (const field of asArray(protocol.fields)) {
              if (!field.secret) next[field.key] = field.value || ''
            }
          }
        }
        // Legacy groups are still returned for older Host builds.
        for (const group of asArray(data && data.groups)) {
          for (const field of asArray(group.fields)) {
            if (!field.secret) next[field.key] = field.value || ''
          }
        }
        setDraft(next)
        setActiveProtocols(active)
        setClearKeys({})
      }, [])

      const refreshStatus = useCallback(async (withBusy = false) => {
        if (withBusy) setBusy('status')
        try {
          const data = await capsuleRpc('status')
          setStatus(data.status)
        } catch (error) {
          showError(t('rc.error'), error)
        } finally {
          if (withBusy) setBusy('')
          setStatusLoading(false)
        }
      }, [showError, t])

      const refreshConfig = useCallback(async (withBusy = false) => {
        if (withBusy) setBusy('config')
        try {
          const data = await capsuleRpc('config.get')
          setConfig(data.config)
          resetDraft(data.config)
        } catch (error) {
          showError(t('rc.error'), error)
        } finally {
          if (withBusy) setBusy('')
        }
      }, [resetDraft, showError, t])

      const refreshJimeng = useCallback(async () => {
        setJimengLoading(true)
        try {
          const data = await capsuleRpc('jimeng.status')
          setJimeng(asObject(data.jimeng))
        } catch {
          setJimeng({ available: false, error: t('rc.jimeng.statusFailed') })
        } finally {
          setJimengLoading(false)
        }
      }, [t])

      const refreshRuntimeDetail = useCallback(async (id) => {
        if (!id) return
        try {
          const data = await capsuleRpc('jobs.get', { id })
          if (runtimeRef.current === id) setRuntimeDetail(data)
        } catch (error) {
          if (runtimeRef.current === id) showError(t('rc.error'), error)
        }
      }, [showError, t])

      useEffect(() => {
        void refreshStatus()
        void refreshConfig()
        void refreshJimeng()
        let cancelled = false
        ;(async () => {
          try {
            const data = await capsuleRpc('jobs.list')
            const list = asArray(data.jobs).filter((job) => String(job.kind || '').startsWith('runtime.'))
            if (cancelled) return
            setRuntimeJobs(list)
            if (list.length > 0) {
              runtimeRef.current = list[0].id
              setRuntimeJobId(list[0].id)
            }
          } catch {
            // The runtime panel still works without the history list.
          }
        })()
        return () => { cancelled = true }
      }, [refreshStatus, refreshConfig, refreshJimeng])

      useEffect(() => {
        if (!runtimeJobId) return
        void refreshRuntimeDetail(runtimeJobId)
      }, [runtimeJobId, refreshRuntimeDetail])

      const runtimeStatus = runtimeDetail && runtimeDetail.job ? runtimeDetail.job.status : null
      useEffect(() => {
        if (!runtimeJobId || (runtimeStatus !== 'queued' && runtimeStatus !== 'running')) return
        const timer = setInterval(() => { void refreshRuntimeDetail(runtimeJobId) }, 1500)
        return () => clearInterval(timer)
      }, [runtimeJobId, runtimeStatus, refreshRuntimeDetail])

      useEffect(() => {
        if (runtimeStatus === 'done' || runtimeStatus === 'failed' || runtimeStatus === 'canceled') {
          void refreshStatus()
          if (runtimeStatus === 'done') void refreshConfig()
        }
      }, [runtimeStatus, refreshStatus, refreshConfig])

      const startRuntimeJob = async (kind) => {
        setStarting(kind)
        setNotice(null)
        try {
          const data = await capsuleRpc('jobs.start', { kind, params: {} })
          runtimeRef.current = data.job.id
          setRuntimeJobId(data.job.id)
          setRuntimeDetail({ job: data.job, logTail: '' })
          setRuntimeJobs((previous) => [data.job, ...previous.filter((item) => item.id !== data.job.id)])
          setNotice({ tone: 'info', text: t('rc.runtime.started') })
        } catch (error) {
          showError(t('rc.runtime.startFailed'), error)
        } finally {
          setStarting('')
        }
      }

      const cancelRuntimeJob = async () => {
        const id = runtimeRef.current
        if (!id) return
        setCanceling(true)
        try {
          await capsuleRpc('jobs.cancel', { id })
          void refreshRuntimeDetail(id)
        } catch (error) {
          showError(t('rc.error'), error)
        } finally {
          setCanceling(false)
        }
      }

      const saveConfig = async () => {
        if (!config) return
        const values = {}
        const clear = []
        const seen = new Set()
        const collect = (field) => {
          if (!field || !field.key || seen.has(field.key)) return
          seen.add(field.key)
          if (field.secret) {
            const entered = String(draft[field.key] || '').trim()
            if (entered) values[field.key] = draft[field.key]
            if (clearKeys[field.key]) clear.push(field.key)
          } else {
            const original = field.value || ''
            const current = draft[field.key] !== undefined ? draft[field.key] : original
            if (current !== original) values[field.key] = current
          }
        }
        const categories = asArray(config.categories)
        for (const category of categories) {
          if (category.selector) {
            const selector = category.selector
            const original = selector.value || ''
            const current = draft[selector.key] !== undefined ? draft[selector.key] : original
            if (String(current || '').trim() && current !== original) values[selector.key] = current
          }
          for (const protocol of asArray(category.protocols)) {
            for (const field of asArray(protocol.fields)) collect(field)
          }
        }
        if (categories.length === 0) {
          for (const group of asArray(config.groups)) {
            for (const field of asArray(group.fields)) collect(field)
          }
        }
        if (Object.keys(values).length === 0 && clear.length === 0) {
          setNotice({ tone: 'info', text: t('rc.config.noChanges') })
          return
        }
        setBusy('config-save')
        setNotice(null)
        try {
          const data = await capsuleRpc('config.set', { values, clear })
          setConfig(data.config)
          resetDraft(data.config)
          setNotice({ tone: 'success', text: t('rc.config.saved') })
          void refreshStatus()
          void refreshJimeng()
        } catch (error) {
          showError(t('rc.config.saveFailed'), error)
        } finally {
          setBusy('')
        }
      }

      const renderConfigField = (field) => {
        const labelKey = `rc.field.${field.key}`
        const label = t(labelKey)
        const sourceKey = field.source === 'env' ? 'rc.config.env' : (field.hasValue ? 'rc.config.valueSaved' : 'rc.config.valueNone')
        const tone = field.source === 'env' ? 'brand' : (field.hasValue ? 'ok' : 'idle')
        const value = field.secret
          ? (draft[field.key] || '')
          : (draft[field.key] !== undefined ? draft[field.key] : (field.value || ''))
        const placeholder = field.secret
          ? (field.hasValue ? (field.source === 'env' ? t('rc.config.secretEnv') : t('rc.config.secretSaved')) : t('rc.config.secretEmpty'))
          : ''
        return h(Field, { key: field.key, label: label === labelKey ? field.key : label, hint: field.key },
          h('div', { className: 'rc-config-field' },
            h('input', {
              className: 'rv-input',
              type: field.secret ? 'password' : 'text',
              autoComplete: 'off',
              value,
              placeholder,
              onChange: (event) => setDraft((previous) => ({ ...previous, [field.key]: event.target.value })),
            }),
            h('div', { className: 'rv-row', style: { gap: 6 } },
              h(Badge, { tone }, t(sourceKey)),
              field.secret && field.hasValue ? h(Checkbox, {
                checked: Boolean(clearKeys[field.key]),
                onChange: (checked) => setClearKeys((previous) => ({ ...previous, [field.key]: checked })),
                label: t('rc.config.clear'),
              }) : null)))
      }

      const applyPreset = (protocol, presetId) => {
        const preset = asArray(protocol.presets).find((item) => item.id === presetId)
        if (!preset) return
        const allowed = new Set(asArray(protocol.fields).map((field) => field.key))
        const updates = {}
        for (const [key, value] of Object.entries(preset.values || {})) {
          if (allowed.has(key)) updates[key] = value
        }
        setDraft((previous) => ({ ...previous, ...updates }))
      }

      const runtimeActive = runtimeStatus === 'queued' || runtimeStatus === 'running'
      const statusToneFor = (value) => value ? 'ok' : 'warn'
      const quick = status && status.python ? asObject(status.python.quickstart) : {}
      const quickReport = quick && quick.ok ? asObject(quick.report) : {}
      const channels = asObject(quickReport.channels)
      const channelRows = Object.entries(channels)
      const configCategories = config && asArray(config.categories).length > 0
        ? asArray(config.categories)
        : (config ? asArray(config.groups).map((group) => ({
          id: group.id,
          selector: null,
          protocols: [{ id: 'legacy', labelKey: `rc.group.${group.id}`, presets: [], fields: asArray(group.fields) }],
        })) : [])

      return h('div', { className: 'rv-stack' },
        notice ? h(Notice, { tone: notice.tone, onClose: () => setNotice(null), t }, notice.text) : null,
        h(Card, null,
          h('div', { className: 'rv-row', style: { justifyContent: 'space-between', flexWrap: 'wrap' } },
            h('div', { className: 'rv-stack', style: { gap: 4 } },
              h('div', { className: 'rv-card-title' }, t('rc.channels.runtime')),
              h('div', { className: 'rv-note' }, t('rc.channels.runtimeHint'))),
            h('div', { className: 'rv-row' },
              h(Button, { variant: 'ghost', size: 'sm', onClick: () => { void refreshStatus(true) }, disabled: busy === 'status' },
                busy === 'status' ? h(Spinner, { size: 12 }) : h(Icon, { name: 'refresh', size: 13 }), t('rc.refresh')),
              h(Button, { size: 'sm', onClick: () => { void startRuntimeJob('runtime.installDeps') }, disabled: Boolean(starting) || runtimeActive || !status || (!status.systemPython && !asObject(status.python).venvExists) },
                starting === 'runtime.installDeps' ? h(Spinner, { size: 12 }) : h(Icon, { name: 'download', size: 13 }), t('rc.runtime.installDeps')),
              h(Button, { size: 'sm', onClick: () => { void startRuntimeJob('runtime.update') }, disabled: Boolean(starting) || runtimeActive },
                starting === 'runtime.update' ? h(Spinner, { size: 12 }) : h(Icon, { name: 'refresh', size: 13 }), t('rc.runtime.update')))),
          statusLoading || !status ? h('div', { className: 'rv-note rv-row', style: { marginTop: 10 } }, h(Spinner, { size: 12 }), t('common.loading'))
            : h('div', { className: 'rv-stack', style: { marginTop: 10 } },
              h('div', { className: 'rv-chips' },
                h(Badge, { tone: status.runtime.initialized ? 'ok' : 'warn' }, `${t('rc.runtime.initialized')}: ${status.runtime.initialized ? t('rc.yes') : t('rc.no')}`),
                h(Badge, { tone: status.runtime.initialized ? 'ok' : 'warn' }, `Capsule Cinema ${status.runtime.version || ''}`),
                h(Badge, { tone: status.ffmpeg ? 'ok' : 'warn' }, `FFmpeg: ${status.ffmpeg ? t('rc.yes') : t('rc.no')}`),
                h(Badge, { tone: status.reaVideo.available ? 'ok' : 'warn' }, `rea-video: ${status.reaVideo.available ? t('rc.yes') : t('rc.no')}`),
                h(Badge, { tone: status.python.depsReady ? 'ok' : 'warn' }, `${t('rc.runtime.deps')}: ${status.python.depsReady ? t('rc.yes') : t('rc.no')}`),
                h(Badge, { tone: status.browser ? 'ok' : 'idle' }, `${t('rc.runtime.browser')}: ${status.browser ? t('rc.yes') : t('rc.no')}`)),
              h('div', { className: 'rv-kv' },
                h('span', { className: 'rv-kv-key' }, t('rc.runtime.root')),
                h('span', { className: 'rv-kv-val' }, status.runtime.root),
                h('span', { className: 'rv-kv-key' }, t('rc.runtime.python')),
                h('span', { className: 'rv-kv-val' }, `${status.python.venvExists ? (status.python.version || '—') : t('rc.runtime.noVenv')}${status.systemPython ? ` · ${t('rc.runtime.systemPython')}: ${status.systemPython.path} (${status.systemPython.version})` : ''}`),
                h('span', { className: 'rv-kv-key' }, t('rc.runtime.output')),
                h('span', { className: 'rv-kv-val' }, status.runtime.outputDir)),
              status.runtime.error ? h('div', { className: 'rv-note rv-danger' }, status.runtime.error) : null,
              asArray(status.python.missingPackages).length > 0 ? h('div', { className: 'rv-note rv-warn' }, `${t('rc.runtime.missingPackages')}: ${asArray(status.python.missingPackages).join(', ')}`) : null,
              status.python.error ? h('div', { className: 'rv-note rv-warn' }, status.python.error) : null,
              !status.systemPython && !status.python.venvExists ? h('div', { className: 'rv-note rv-warn' }, t('rc.runtime.needPython')) : null,
              channelRows.length > 0 ? h('div', { className: 'rv-note' }, `${t('rc.runtime.channels')}: ${channelRows.map(([name, value]) => {
                const entry = asObject(value)
                const ready = asArray(entry.ready)
                return `${name}: ${ready.length > 0 ? ready.join(', ') : t('rc.runtime.channelMissing')}`
              }).join(' · ')}`) : null,
              h('div', { className: 'rv-note' }, t('rc.runtime.installNote'))),
          runtimeDetail ? h('div', { className: 'rv-stack', style: { marginTop: 12 } },
            h(CapsuleJobPanel, {
              t, detail: runtimeDetail, canceling, onCancel: cancelRuntimeJob,
              onRefresh: () => { if (runtimeJobId) void refreshRuntimeDetail(runtimeJobId) },
            })) : null),
        h(Card, null,
          h('div', { className: 'rv-row', style: { justifyContent: 'space-between', flexWrap: 'wrap' } },
            h('div', { className: 'rv-stack', style: { gap: 4 } },
              h('div', { className: 'rv-card-title' }, t('rc.jimeng.title')),
              h('div', { className: 'rv-note' }, t('rc.jimeng.hint'))),
            h(Button, { variant: 'ghost', size: 'sm', onClick: () => { void refreshJimeng() }, disabled: jimengLoading },
              jimengLoading ? h(Spinner, { size: 12 }) : h(Icon, { name: 'refresh', size: 13 }), t('rc.refresh'))),
          !jimeng
            ? h('div', { className: 'rv-note rv-row', style: { marginTop: 10 } }, h(Spinner, { size: 12 }), t('common.loading'))
            : h('div', { className: 'rv-stack', style: { marginTop: 10 } },
              h('div', { className: 'rv-chips' },
                h(Badge, { tone: jimeng.available ? 'ok' : 'warn' }, `${t('rc.jimeng.cli')}: ${jimeng.available ? t('rc.yes') : t('rc.no')}`),
                jimeng.version ? h(Badge, { tone: 'idle' }, `v${jimeng.version}`) : null,
                h(Badge, { tone: jimeng.loggedIn === true ? 'ok' : (jimeng.loggedIn === false ? 'warn' : 'idle') },
                  `${t('rc.jimeng.login')}: ${jimeng.loggedIn === true ? t('rc.yes') : (jimeng.loggedIn === false ? t('rc.no') : '—')}`)),
              jimeng.path ? h('div', { className: 'rv-kv' },
                h('span', { className: 'rv-kv-key' }, t('rc.jimeng.path')),
                h('span', { className: 'rv-kv-val' }, jimeng.path)) : null,
              jimeng.account ? h('div', { className: 'rv-kv' },
                h('span', { className: 'rv-kv-key' }, t('rc.jimeng.account')),
                h('span', { className: 'rv-kv-val' }, jimeng.account)) : null,
              jimeng.space ? h('div', { className: 'rv-kv' },
                h('span', { className: 'rv-kv-key' }, t('rc.jimeng.space')),
                h('span', { className: 'rv-kv-val' }, jimeng.space)) : null,
              jimeng.credits ? h('div', { className: 'rv-kv' },
                h('span', { className: 'rv-kv-key' }, t('rc.jimeng.credits')),
                h('span', { className: 'rv-kv-val' }, jimeng.credits)) : null,
              (jimeng.configuredProjectId || jimeng.dedicatedCanvasId) ? h('div', { className: 'rv-kv' },
                h('span', { className: 'rv-kv-key' }, t('rc.jimeng.canvas')),
                h('span', { className: 'rv-kv-val' }, jimeng.configuredProjectId
                  ? `${t('rc.jimeng.configuredCanvas')}: ${jimeng.configuredProjectId}`
                  : `${t('rc.jimeng.dedicatedCanvas')}: ${jimeng.dedicatedCanvasId}`)) : null,
              jimeng.dedicatedCanvasUrl ? h('div', { className: 'rv-note' }, jimeng.dedicatedCanvasUrl) : null,
              jimeng.error ? h('div', { className: 'rv-note rv-warn' }, jimeng.error) : null,
              !jimeng.available ? h('div', { className: 'rv-note' }, t('rc.jimeng.installHint')) : null,
              jimeng.available && jimeng.loggedIn === false ? h('div', { className: 'rv-note' }, t('rc.jimeng.loginHint')) : null,
              h('div', { className: 'rv-note' }, t('rc.jimeng.spaceHint')))),
        h(Card, null,
          h('div', { className: 'rv-row', style: { justifyContent: 'space-between', flexWrap: 'wrap' } },
            h('div', { className: 'rv-stack', style: { gap: 4 } },
              h('div', { className: 'rv-card-title' }, t('rc.channels.title')),
              h('div', { className: 'rv-note' }, t('rc.channels.hint'))),
            h('div', { className: 'rv-row' },
              h(Button, { variant: 'ghost', size: 'sm', onClick: () => { void refreshConfig(true) }, disabled: busy === 'config' },
                busy === 'config' ? h(Spinner, { size: 12 }) : h(Icon, { name: 'refresh', size: 13 }), t('rc.refresh')),
              h(Button, { variant: 'primary', size: 'sm', onClick: saveConfig, disabled: busy === 'config-save' || !config },
                busy === 'config-save' ? h(Spinner, { size: 12 }) : h(Icon, { name: 'check', size: 13 }), t('rc.config.save')))),
          !config ? h('div', { className: 'rv-note rv-row', style: { marginTop: 10 } }, h(Spinner, { size: 12 }), t('common.loading'))
            : h('div', { className: 'rv-stack', style: { marginTop: 10 } },
              h('div', { className: 'rv-note' }, `${t('rc.config.file')}: ${config.path}`),
              h('div', { className: 'rv-note' }, t('rc.config.note')),
              configCategories.map((category) => {
                const selector = category.selector
                const selectorValue = selector
                  ? (draft[selector.key] !== undefined ? draft[selector.key] : (selector.value || ''))
                  : ''
                const selectedOption = selector
                  ? asArray(selector.options).find((item) => item.value === selectorValue)
                  : null
                const protocols = asArray(category.protocols)
                const firstProtocol = protocols[0]
                const defaultProtocolId = (selectedOption && selectedOption.protocol) || (firstProtocol && firstProtocol.id) || ''
                const activeId = activeProtocols[category.id] || defaultProtocolId
                const protocol = protocols.find((item) => item.id === activeId) || firstProtocol
                const selectorSourceKey = selector && (selector.source === 'env'
                  ? 'rc.config.env'
                  : (selector.hasValue ? 'rc.config.valueSaved' : 'rc.config.default'))
                const selectorTone = selector && (selector.source === 'env' ? 'brand' : (selector.hasValue ? 'ok' : 'idle'))
                return h('details', { key: category.id, className: 'rv-file-group', open: category.id !== 'runtime' && category.id !== 'upload' },
                  h('summary', null, `${t(`rc.group.${category.id}`)}`),
                  h('div', { className: 'rv-stack', style: { marginTop: 8 } },
                    selector ? h('div', { className: 'rv-form-grid' },
                      h(Field, { label: t('rc.selectorLabel'), hint: selector.key },
                        h('div', { className: 'rc-config-field' },
                          h('select', {
                            className: 'rv-input',
                            value: selectorValue,
                            onChange: (event) => {
                              const value = event.target.value
                              const option = asArray(selector.options).find((item) => item.value === value)
                              setDraft((previous) => ({ ...previous, [selector.key]: value }))
                              if (option && option.protocol) {
                                setActiveProtocols((previous) => ({ ...previous, [category.id]: option.protocol }))
                              }
                            },
                          }, asArray(selector.options).map((option) => h('option', { key: option.value, value: option.value }, t(option.labelKey)))),
                          h('div', { className: 'rv-row', style: { gap: 6 } },
                            h(Badge, { tone: selectorTone }, t(selectorSourceKey)))))) : null,
                    h('div', { className: 'rv-note' }, t('rc.config.protocolsNote')),
                    protocol ? h('div', { className: 'rv-stack', style: { gap: 8 } },
                      protocols.length > 1 ? h('div', { className: 'rv-row', style: { gap: 6, flexWrap: 'wrap' } },
                        protocols.map((item) => h(Button, {
                          key: item.id,
                          size: 'sm',
                          variant: item.id === protocol.id ? 'primary' : 'ghost',
                          onClick: () => setActiveProtocols((previous) => ({ ...previous, [category.id]: item.id })),
                        }, t(item.labelKey)))) : null,
                      asArray(protocol.presets).length > 0 ? h('div', { className: 'rv-form-grid' },
                        h(Field, { label: t('rc.protoPreset') },
                          h('select', {
                            className: 'rv-input',
                            key: `${protocol.id}:preset`,
                            defaultValue: '',
                            onChange: (event) => {
                              applyPreset(protocol, event.target.value)
                              event.target.value = ''
                            },
                          }, h('option', { value: '' }, t('rc.protoPresetChoose')),
                          asArray(protocol.presets).map((item) => h('option', { key: item.id, value: item.id }, item.label))))) : null,
                      asArray(protocol.fields).length > 0
                        ? h('div', { className: 'rv-form-grid' }, asArray(protocol.fields).map(renderConfigField))
                        : h('div', { className: 'rv-note' }, t('rc.protoNoFields'))) : null)
                )
              }))),
        h('div', { className: 'rv-note' }, t('rc.channels.pricingNote')))
    }

    // -----------------------------------------------------------------------
    // Capsule Cinema shell
    // -----------------------------------------------------------------------
    function CapsuleApp({ t, header, initialRemakeJobId = '', onRemakeConsumed, onOpenBreakdown }) {
      const [page, setPage] = useState('remake')
      const [pendingCapsule, setPendingCapsule] = useState('')
      const useCapsule = useCallback((name) => {
        setPendingCapsule(name)
        setPage('projects')
      }, [])
      useEffect(() => {
        if (initialRemakeJobId) setPage('remake')
      }, [initialRemakeJobId])
      const navItems = [
        ['remake', 'rc.nav.remake', 'film'],
        ['projects', 'rc.nav.projects', 'sparkle'],
        ['recipes', 'rc.nav.recipes', 'layers'],
        ['channels', 'rc.nav.channels', 'settings'],
      ]
      return h('div', { className: 'rv-app rc-app' },
        h('style', null, STYLES + CAPSULE_STYLES),
        h('aside', { className: 'rv-side' },
          h('div', { className: 'rv-brand' },
            h('div', { className: 'rv-brand-mark' }, h(Icon, { name: 'film', size: 20 })),
            h('div', { className: 'rv-stack', style: { gap: 2 } },
              h('div', { className: 'rv-brand-title' }, t('app.title')),
              h('div', { className: 'rv-brand-sub' }, t('app.subtitle')))),
          header ?? null,
          h('div', { className: 'rv-side-scroll' },
            h('div', { className: 'rc-nav' }, navItems.map(([id, labelKey, icon]) => h('button', {
              key: id, type: 'button',
              className: `rc-navbtn${page === id ? ' is-active' : ''}`,
              onClick: () => setPage(id),
            }, h(Icon, { name: icon, size: 15 }), t(labelKey)))),
            h('div', { className: 'rv-note rc-side-note' }, t('rc.sideNote')),
            h('div', { className: 'rv-note rc-side-note' }, t('rc.sideSkillNote')))),
        h('main', { className: 'rv-main-scroll rc-main' },
          page === 'remake' ? h(RemakePage, {
            t,
            initialJobId: initialRemakeJobId,
            onInitialConsumed: onRemakeConsumed,
            onOpenBreakdown,
          }) : page === 'projects' ? h(ProjectsPage, {
            t,
            initialCapsule: pendingCapsule,
            onInitialConsumed: () => setPendingCapsule(''),
            onOpenChannels: () => setPage('channels'),
            onOpenRemakePage: () => setPage('remake'),
          }) : page === 'recipes' ? h(RecipesPage, { t, onUseCapsule: useCapsule })
            : h(ChannelsPage, { t })))
    }

    function CapsuleCinemaIcon({ size = 18 }) {
      return h('svg', {
        viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
      },
      h('rect', { x: 3, y: 7, width: 18, height: 10, rx: 5 }),
      h('path', { d: 'M9 7.5v9' }),
      h('circle', { cx: 15.5, cy: 12, r: 1.4, fill: 'currentColor', stroke: 'none' }))
    }

    // One panel for both workspaces: a mode switch at the top of the shared
    // sidebar swaps between the breakdown workspace and the Capsule Cinema
    // studio. Each workspace uses the same brand and sidebar slot.
    function CombinedApp({ t }) {
      const [mode, setMode] = useState('rea-video')
      const [remakeJobId, setRemakeJobId] = useState('')
      const [breakdownJobId, setBreakdownJobId] = useState('')
      const openRemake = useCallback((jobId) => {
        setRemakeJobId(typeof jobId === 'string' ? jobId : '')
        setMode('capsule-cinema')
      }, [])
      const openBreakdown = useCallback((jobId) => {
        setBreakdownJobId(typeof jobId === 'string' ? jobId : '')
        setMode('rea-video')
      }, [])
      const remakeConsumed = useCallback(() => setRemakeJobId(''), [])
      const breakdownConsumed = useCallback(() => setBreakdownJobId(''), [])
      const modeSwitch = h('div', {
        className: 'rc-mode-switch',
        role: 'group',
        'aria-label': t('rc.mode.label'),
      },
      h('button', {
        type: 'button',
        className: `rc-mode-btn${mode === 'rea-video' ? ' is-active' : ''}`,
        'aria-pressed': mode === 'rea-video' ? 'true' : 'false',
        onClick: () => setMode('rea-video'),
      }, h(Icon, { name: 'film', size: 13 }), t('rc.mode.breakdown')),
      h('button', {
        type: 'button',
        className: `rc-mode-btn${mode === 'capsule-cinema' ? ' is-active' : ''}`,
        'aria-pressed': mode === 'capsule-cinema' ? 'true' : 'false',
        onClick: () => setMode('capsule-cinema'),
      }, h(CapsuleCinemaIcon, { size: 13 }), t('rc.mode.capsule')))
      return mode === 'capsule-cinema'
        ? h(CapsuleApp, {
          t,
          header: modeSwitch,
          initialRemakeJobId: remakeJobId,
          onRemakeConsumed: remakeConsumed,
          onOpenBreakdown: openBreakdown,
        })
        : h(App, {
          t,
          header: modeSwitch,
          focusJobId: breakdownJobId,
          onFocusConsumed: breakdownConsumed,
          onOpenRemake: openRemake,
        })
    }

    // -----------------------------------------------------------------------
    // Sidebar icon and registration
    // -----------------------------------------------------------------------
    function ReaVideoIcon({ size = 18 }) {
      return h('svg', {
        viewBox: '0 0 24 24',
        width: size,
        height: size,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
      h('rect', { x: 3, y: 5, width: 13, height: 9, rx: 2 }),
      h('path', { d: 'M8 8.2l3.2 2.2L8 12.6z', fill: 'currentColor', stroke: 'none' }),
      h('circle', { cx: 18, cy: 17, r: 3 }),
      h('path', { d: 'M20.2 19.2L22 21' }))
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }), 'rea-video: dictionaries')
      const t = ctx.locale.bind(NS)

      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: PANEL_ID,
        locale: NS,
      }, () => h(CombinedApp, { t })))

      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: 40,
        label: () => t('panel.label'),
        locale: NS,
      }, ReaVideoIcon))
    }

    // -----------------------------------------------------------------------
    // Strings: [Chinese, English]
    // -----------------------------------------------------------------------
    const STR = {
      'panel.label': ['rea-video 视频工坊', 'rea-video studio'],
      'app.title': ['rea-video', 'rea-video'],
      'app.subtitle': ['拆解参考视频 · 复刻成同款 AI 短视频', 'Break down a reference video · Remake it as an AI short video'],
      'app.jobs': ['任务', 'Jobs'],
      'app.upload': ['上传视频', 'Upload video'],
      'app.uploadHint': ['把视频拖到这里，或点击选择文件', 'Drop a video here, or click to choose a file'],
      'app.uploading': ['上传中 {pct}%', 'Uploading {pct}%'],
      'app.uploadingUnknown': ['上传中…', 'Uploading…'],
      'app.noJobs': ['还没有任务。上传一条视频开始。', 'No jobs yet. Upload a video to start.'],
      'app.emptyTitle': ['上传一条视频，开始拆解', 'Upload a video to start the breakdown'],
      'app.emptyText': ['逐镜头判断实拍 / AI / 3D / 代码渲染等制作方式，并整理字幕、包装、声音、真实素材和复刻方案。', 'Classifies every shot (live action, AI, 3D, code render, and more) and collects captions, packaging, sound, real footage and a remake plan.'],
      'app.options': ['分析选项', 'Analysis options'],
      'app.optionsHint': ['首次分析或重新分析时使用这些选项。', 'Used for the first analysis or a rerun.'],
      'app.advanced': ['高级选项', 'Advanced options'],
      'app.language': ['报告语言', 'Report language'],
      'app.langZh': ['中文', 'Chinese'],
      'app.langEn': ['English', 'English'],
      'app.ocrLang': ['字幕 / 花字语言', 'Caption language'],
      'app.ocrAuto': ['默认（中英）', 'Default (Chinese + English)'],
      'app.ocrZh': ['中英', 'Chinese + English'],
      'app.ocrEn': ['英文', 'English'],
      'app.ocrJa': ['日文', 'Japanese'],
      'app.ocrKo': ['韩文', 'Korean'],
      'app.vlm': ['启用 VLM 看画面', 'Use a VLM for the visual pass'],
      'app.vlmHint': ['可选。需要先配置 GEMINI_API_KEY 或 REA_VLM_*；不配也能跑，但实拍 / AI 的区分会弱一些。', 'Optional. Configure GEMINI_API_KEY or REA_VLM_* first; without it the analysis still runs but separates live action from AI less reliably.'],
      'vlm.title': ['VLM 配置', 'VLM configuration'],
      'vlm.configured': ['已配置', 'Configured'],
      'vlm.notConfigured': ['未配置', 'Not configured'],
      'vlm.sourceEnv': ['来自环境变量', 'From environment'],
      'vlm.sourceFile': ['来自插件文件', 'From plugin file'],
      'vlm.sourceNone': ['还没有配置', 'Not configured yet'],
      'vlm.provider': ['服务商', 'Provider'],
      'vlm.protocol': ['协议', 'Protocol'],
      'vlm.protocol.openai': ['OpenAI 兼容（Chat Completions）', 'OpenAI-compatible (Chat Completions)'],
      'vlm.protocol.openaiResponses': ['OpenAI Responses API', 'OpenAI Responses API'],
      'vlm.protocol.anthropic': ['Anthropic Messages API', 'Anthropic Messages API'],
      'vlm.protocol.gemini': ['Google Gemini API', 'Google Gemini API'],
      'vlm.protocol.azure': ['Azure OpenAI', 'Azure OpenAI'],
      'vlm.protocol.ollama': ['Ollama（本地）', 'Ollama (local)'],
      'vlm.protocolNote.openai': ['适用于 OpenAI 和所有 OpenAI 兼容服务（DeepSeek、通义千问、豆包、智谱、Kimi、OpenRouter、SiliconFlow、xAI、Mistral、vLLM、LM Studio 等）。', 'Works with OpenAI and any OpenAI-compatible service (DeepSeek, Qwen, Doubao, Zhipu, Kimi, OpenRouter, SiliconFlow, xAI, Mistral, vLLM, LM Studio...).'],
      'vlm.protocolNote.openaiResponses': ['OpenAI Responses API；只发送关键帧；思考模型支持 low / medium / high 强度。', 'OpenAI Responses API; keyframes only; thinking models support low / medium / high reasoning effort.'],
      'vlm.protocolNote.anthropic': ['Anthropic Messages API；Claude 只接收图片，会自动改用关键帧。需要视频时请换协议或网关。', 'Anthropic Messages API; Claude accepts images only, so keyframes are used automatically. Use another protocol or gateway for video.'],
      'vlm.protocolNote.gemini': ['Google Gemini 原生 API；支持视频 + 关键帧，也可以只用关键帧。', 'Native Google Gemini API; supports video + keyframes, or keyframes only.'],
      'vlm.protocolNote.azure': ['Azure OpenAI；Base URL 填部署地址，请求使用 api-key 头和 api-version（默认 2024-10-21）。', 'Azure OpenAI; the Base URL is the deployment URL, and requests use the api-key header and api-version (default 2024-10-21).'],
      'vlm.protocolNote.ollama': ['本地 Ollama 或无需 API Key 的 OpenAI 兼容服务；本地可以不填 Key。', 'Local Ollama or an OpenAI-compatible service without an API key; the key can be left empty locally.'],
      'vlm.providerDashscope': ['通义千问（DashScope 兼容模式）', 'Qwen (DashScope compatible mode)'],
      'vlm.providerDoubao': ['豆包（火山 Ark）', 'Doubao (Volcengine Ark)'],
      'vlm.providerZhipu': ['智谱 GLM', 'Zhipu GLM'],
      'vlm.providerMoonshot': ['Kimi（Moonshot）', 'Kimi (Moonshot)'],
      'vlm.providerOllama': ['Ollama（本地）', 'Ollama (local)'],
      'vlm.providerCustomOpenai': ['自定义（OpenAI 兼容）', 'Custom (OpenAI-compatible)'],
      'vlm.providerCustomResponses': ['自定义（OpenAI Responses）', 'Custom (OpenAI Responses)'],
      'vlm.providerCustomAnthropic': ['自定义（Anthropic Messages）', 'Custom (Anthropic Messages)'],
      'vlm.providerCustomGemini': ['自定义（Gemini）', 'Custom (Gemini)'],
      'vlm.providerCustomAzure': ['自定义（Azure OpenAI）', 'Custom (Azure OpenAI)'],
      'vlm.providerCustomOllama': ['自定义（Ollama / 本地）', 'Custom (Ollama / local)'],
      'vlm.baseUrl': ['Base URL', 'Base URL'],
      'vlm.baseUrlHint': ['填服务根路径（如 .../v1）或完整接口路径；Azure 填部署地址。', 'Use the service root (e.g. .../v1) or a full endpoint path; for Azure use the deployment URL.'],
      'vlm.model': ['模型', 'Model'],
      'vlm.modelPlaceholder': ['模型 ID；OpenAI 兼容可逗号分隔多个回退', 'Model id; OpenAI-compatible accepts comma-separated fallbacks'],
      'vlm.modelPlaceholderAzure': ['部署名（deployment）', 'Deployment name'],
      'vlm.modelPlaceholderDeepseek': ['支持视觉的模型 ID', 'A vision-capable model id'],
      'vlm.modelPlaceholderDoubao': ['推理接入点 ID（ep-...）或模型 ID', 'Endpoint ID (ep-...) or model ID'],
      'vlm.media': ['媒体形式', 'Media'],
      'vlm.mediaBoth': ['视频 + 关键帧', 'Video + keyframes'],
      'vlm.mediaFrames': ['仅关键帧', 'Keyframes only'],
      'vlm.mediaVideo': ['仅视频', 'Video only'],
      'vlm.reasoningEffort': ['思考强度', 'Reasoning effort'],
      'vlm.effortDefault': ['默认', 'Default'],
      'vlm.effortLow': ['低', 'Low'],
      'vlm.effortMedium': ['中', 'Medium'],
      'vlm.effortHigh': ['高', 'High'],
      'vlm.apiVersion': ['API Version（Azure）', 'API version (Azure)'],
      'vlm.apiKey': ['API Key', 'API key'],
      'vlm.keySet': ['已保存，留空保持不变', 'Saved; leave empty to keep'],
      'vlm.clearApi': ['清除已保存的 API Key', 'Clear saved API key'],
      'vlm.keyOptional': ['本地服务可不填', 'Optional for local servers'],
      'vlm.keyWillClear': ['留空保存将清除已保存的 Key', 'Leave empty to clear the saved key on save'],
      'vlm.baseUrlRequired': ['请填写 Base URL', 'Enter a base URL'],
      'vlm.baseUrlInvalid': ['Base URL 需要以 http:// 或 https:// 开头', 'Base URL must start with http:// or https://'],
      'vlm.modelRequired': ['请填写模型 ID', 'Enter a model id'],
      'vlm.keyRequired': ['这个协议需要 API Key', 'This protocol needs an API key'],
      'vlm.save': ['保存 VLM 配置', 'Save VLM configuration'],
      'vlm.clear': ['清除 VLM 配置', 'Clear VLM configuration'],
      'vlm.note': ['选择服务商和协议；值保存在插件自己的 vlm.env（权限 600），API Key 不回显。环境变量优先于文件。', 'Choose a provider and protocol; values are stored in the plugin vlm.env (mode 600) and API keys are never echoed. Environment variables take precedence over the file.'],
      'vlm.envNote': ['也支持 REA_VLM_PROTOCOL / REA_VLM_BASE_URL / REA_VLM_API_KEY / REA_VLM_MODEL / REA_VLM_MEDIA / REA_VLM_REASONING_EFFORT / REA_VLM_API_VERSION；旧版 GEMINI_API_KEY 仍可直接用 Gemini。', 'Also supports REA_VLM_PROTOCOL / REA_VLM_BASE_URL / REA_VLM_API_KEY / REA_VLM_MODEL / REA_VLM_MEDIA / REA_VLM_REASONING_EFFORT / REA_VLM_API_VERSION; the legacy GEMINI_API_KEY still selects Gemini.'],
      'vlm.cloudNote': ['AWS Bedrock、Google Vertex AI 等云托管接口没有原生适配；可以通过它们的 OpenAI 兼容网关（如 LiteLLM）接入，或用自定义 Base URL。', 'Cloud-hosted APIs such as AWS Bedrock and Google Vertex AI have no native adapter here; connect through their OpenAI-compatible gateway (e.g. LiteLLM), or use a custom base URL.'],
      'err.invalidVlm': ['VLM 配置无效', 'Invalid VLM configuration'],
      'vlm.open': ['配置', 'Configure'],
      'vlm.close': ['收起', 'Hide'],
      'vlm.loading': ['正在读取 VLM 配置…', 'Loading VLM configuration…'],
      'app.engine': ['复刻模型', 'Remake model'],
      'app.engineHint': ['留空使用 prefs、渠道默认视频引擎或内置默认（MiniMax H3）。', 'Leave empty to use prefs, the channel default video engine, or the built-in default (MiniMax H3).'],
      'app.noStems': ['跳过人声 / 配乐分离', 'Skip voice / music separation'],
      'app.noPackaging': ['跳过剪辑包装层', 'Skip the packaging layer'],
      'app.noAsr': ['跳过本地语音识别', 'Skip local speech recognition'],
      'app.noSpeakers': ['不区分说话人', 'Skip speaker separation'],
      'app.noMoments': ['不找特殊时刻', 'Skip special moments'],
      'app.noSurvey': ['跳过总览细看（仅 VLM 时有效）', 'Skip the survey pass (VLM only)'],
      'app.status.uploaded': ['待分析', 'Ready'],
      'app.status.queued': ['排队中', 'Queued'],
      'app.status.running': ['分析中', 'Running'],
      'app.status.done': ['已完成', 'Done'],
      'app.status.failed': ['失败', 'Failed'],
      'app.status.canceled': ['已取消', 'Canceled'],
      'app.tab.overview': ['概览', 'Overview'],
      'app.tab.shots': ['分镜', 'Shots'],
      'app.tab.sound': ['声音', 'Sound'],
      'app.tab.packaging': ['包装', 'Packaging'],
      'app.tab.moments': ['特殊时刻', 'Moments'],
      'app.tab.plan': ['复刻方案', 'Remake plan'],
      'app.tab.remake': ['复刻成片', 'Remake video'],
      'app.tab.files': ['文件', 'Files'],
      'app.progress': ['进度', 'Progress'],
      'app.queuedHint': ['排队中，等待前一个任务完成。', 'Queued behind the running job.'],
      'app.runningHint': ['正在分析，完成后自动刷新结果。', 'Analyzing; results refresh automatically when it finishes.'],
      'app.showLog': ['显示日志', 'Show log'],
      'app.hideLog': ['隐藏日志', 'Hide log'],
      'app.elapsed': ['已用时 {n}s', '{n}s elapsed'],
      'app.failedHint': ['分析失败。查看日志后可以重新分析。', 'The analysis failed. Check the log and try again.'],
      'app.failedNoResult': ['分析结束但没有生成 breakdown.json。', 'The analysis finished without producing breakdown.json.'],
      'app.loadingResult': ['正在读取结果…', 'Loading results…'],
      'app.error': ['出错', 'Error'],
      'app.cliMissing': ['rea-video CLI 未安装', 'The rea-video CLI is not installed'],
      'app.cliMissingHint': ['点击“安装 CLI”会在后台创建托管虚拟环境并安装依赖；也可以在终端运行安装脚本。', 'Click “Install CLI” to create the managed virtual environment and install dependencies in the background; you can also run the installer in a terminal.'],
      'app.installCli': ['安装 CLI', 'Install CLI'],
      'app.installCliAsr': ['同时安装本地语音识别（ASR）', 'Also install local speech recognition (ASR)'],
      'app.installRunning': ['正在安装 CLI…', 'Installing the CLI…'],
      'app.installFailed': ['CLI 安装失败', 'CLI installation failed'],
      'app.installLog': ['安装日志', 'Install log'],
      'app.ffmpegMissing': ['未找到 ffmpeg / ffprobe，分析视频前需要安装。', 'ffmpeg / ffprobe were not found; install them before analyzing a video.'],
      'app.pythonMissing': ['未找到 Python 3，安装 CLI 前需要 Python 3.10–3.14。', 'Python 3 was not found; the CLI installer needs Python 3.10–3.14.'],
      'app.setup': ['环境', 'Environment'],
      'app.cliOk': ['CLI', 'CLI'],
      'app.ffmpegOk': ['ffmpeg', 'ffmpeg'],
      'app.pythonOk': ['Python', 'Python'],
      'app.delete': ['删除', 'Delete'],
      'app.deleteConfirm': ['确定删除这个任务和它的所有输出？', 'Delete this job and all of its outputs?'],
      'app.cancelJob': ['取消分析', 'Cancel analysis'],
      'app.cancelAction': ['取消操作', 'Cancel action'],
      'app.start': ['开始分析', 'Start analysis'],
      'app.rerun': ['重新分析', 'Analyze again'],
      'app.rerunHint': ['重新分析会替换当前结果。', 'Analyzing again replaces the current results.'],
      'app.openReport': ['打开完整报告', 'Open full report'],
      'app.downloadReport': ['下载报告', 'Download report'],
      'app.exportPdf': ['导出 PDF', 'Export PDF'],
      'app.pdfReady': ['PDF', 'PDF'],
      'app.status.queuedHint': ['排队中', 'Queued'],
      'step.survey': ['总览', 'Survey'],
      'step.cut_check': ['切点复核', 'Cut check'],
      'step.local': ['逐镜取证', 'Per-shot evidence'],
      'step.look': ['看图', 'Visual pass'],
      'step.finish': ['完成', 'Finishing'],
      'ov.verdict': ['结论', 'Verdict'],
      'ov.confidence': ['置信度', 'Confidence'],
      'ov.shots': ['镜头', 'Shots'],
      'ov.duration': ['时长', 'Duration'],
      'ov.avgShot': ['平均镜头', 'Avg shot'],
      'ov.vlm': ['VLM', 'VLM'],
      'ov.vlmOff': ['未启用', 'Off'],
      'ov.vlmOn': ['已启用', 'On'],
      'ov.vlmHint': ['VLM 未启用；实拍 / AI / 3D 的区分主要靠像素统计。', 'VLM is off; live action / AI / 3D separation relies mostly on pixel statistics.'],
      'ov.mix': ['制作方式', 'Production mix'],
      'ov.realMaterial': ['真实素材', 'Real material'],
      'ov.overlays': ['叠加层', 'Overlays'],
      'ov.source': ['源视频', 'Source'],
      'ov.resolution': ['分辨率', 'Resolution'],
      'ov.fps': ['帧率', 'FPS'],
      'ov.aspect': ['画幅', 'Aspect'],
      'ov.production': ['复刻计划', 'Remake plan'],
      'ov.next': ['下一步', 'Next'],
      'ov.video': ['原始视频', 'Source video'],
      'ov.storyboard': ['故事板', 'Storyboard'],
      'ov.audioWave': ['音频波形', 'Audio waveform'],
      'ov.noRealMaterial': ['没有用到真实素材', 'No real footage used'],
      'ov.lowConfidence': ['{n} 个低置信镜头', '{n} low-confidence shots'],
      'ov.noLowConfidence': ['没有低置信镜头', 'No low-confidence shots'],
      'ov.fullReportHint': ['完整报告包含更多细节、表格和复刻步骤。', 'The full report has more detail, tables and remake steps.'],
      'ov.reportLink': ['打开完整报告', 'Open full report'],
      'shots.title': ['分镜', 'Shots'],
      'shots.count': ['{n} 个镜头', '{n} shots'],
      'shots.timeline': ['时间线', 'Timeline'],
      'shots.shot': ['镜头 {n}', 'Shot {n}'],
      'shots.verdict': ['判断', 'Verdict'],
      'shots.description': ['描述', 'Description'],
      'shots.evidence': ['证据', 'Evidence'],
      'shots.text': ['文字', 'Text'],
      'shots.material': ['素材', 'Material'],
      'shots.sheet': ['联系表', 'Contact sheet'],
      'shots.noData': ['没有镜头数据', 'No shot data'],
      'shots.unconfirmed': ['待确认', 'Unconfirmed'],
      'shots.noVlm': ['还没有经过看图模型或人工复核', 'No visual model or review has looked at this shot yet'],
      'sound.title': ['声音', 'Sound'],
      'sound.wave': ['音频波形', 'Audio waveform'],
      'sound.stems': ['分轨', 'Stems'],
      'sound.original': ['原声', 'Original'],
      'sound.vocals': ['人声', 'Vocals'],
      'sound.music': ['配乐', 'Music'],
      'sound.speakers': ['说话人', 'Speaker'],
      'sound.voice': ['人声', 'Voice'],
      'sound.musicSource': ['配乐', 'Music'],
      'sound.sfxSource': ['音效来源', 'SFX source'],
      'sound.sfx': ['音效', 'Sound effects'],
      'sound.bpm': ['BPM', 'BPM'],
      'sound.key': ['调性', 'Key'],
      'sound.beatSync': ['卡点剪辑', 'Beat-synced cuts'],
      'sound.speech': ['台词', 'Speech'],
      'sound.noSpeech': ['没有台词数据', 'No speech data'],
      'sound.noStems': ['没有分轨文件（分析时跳过了人声 / 配乐分离）', 'No stems (voice / music separation was skipped)'],
      'sound.noAudio': ['视频没有音频轨', 'The video has no audio track'],
      'sound.noWave': ['没有音频波形图（可以看完整报告里的音频数据）。', 'No audio waveform image (see the audio data in the full report).'],
      'sound.evidence': ['依据', 'Evidence'],
      'sound.howConfirm': ['怎么确认', 'How to confirm'],
      'sound.yes': ['是', 'Yes'],
      'sound.no': ['否', 'No'],
      'sound.videoType': ['视频类型', 'Video type'],
      'sound.sfxCount': ['{n} 个', '{n}'],
      'sound.sfxNone': ['没有检出音效', 'No sound effects detected'],
      'sound.speechNote': ['语音识别结果可能有同音错字；有字幕时以字幕为准。', 'Speech recognition can mishear words; captions take precedence when present.'],
      'pack.title': ['剪辑包装', 'Packaging'],
      'pack.summary': ['摘要', 'Summary'],
      'pack.subtitles': ['字幕 / 花字', 'Captions / text'],
      'pack.stickers': ['贴纸 / 动图', 'Stickers / GIFs'],
      'pack.sfx': ['音效卡点', 'Sound-effect anchors'],
      'pack.none': ['没有包装数据（分析时可能跳过了剪辑包装层）', 'No packaging data (the packaging layer may have been skipped)'],
      'pack.time': ['时间', 'Time'],
      'pack.kind': ['类型', 'Kind'],
      'pack.text': ['文字', 'Text'],
      'pack.style': ['样式', 'Style'],
      'pack.confidence': ['置信度', 'Confidence'],
      'pack.anchor': ['锚点', 'Anchor'],
      'pack.srt': ['下载 SRT', 'Download SRT'],
      'pack.ass': ['下载 ASS', 'Download ASS'],
      'pack.timeline': ['时间线 JSON', 'Timeline JSON'],
      'pack.noStickers': ['没有检出贴纸 / 动图', 'No stickers / GIFs detected'],
      'pack.noSfx': ['没有检出卡点音效', 'No anchored sound effects detected'],
      'pack.subtitleCount': ['{n} 条字幕 / 文字', '{n} captions / text cues'],
      'pack.stickerCount': ['{n} 个贴纸 / 动图', '{n} stickers / GIFs'],
      'mom.title': ['特殊时刻', 'Special moments'],
      'mom.none': ['没有特殊时刻数据（分析时可能跳过了特殊时刻）', 'No special-moment data (moments may have been skipped)'],
      'mom.pending': ['还没有经过 VLM / agent 确认；启用 VLM 后重新分析可得到特殊时刻。', 'Not confirmed by a VLM or agent yet; enable the VLM and analyze again to find moments.'],
      'mom.items': ['条目', 'Items'],
      'mom.hints': ['候选提示', 'Candidates'],
      'mom.steps': ['步骤', 'Steps'],
      'mom.images': ['图解', 'Frames'],
      'mom.clip': ['片段', 'Clip'],
      'mom.noneFound': ['没有找到特殊时刻', 'No special moments found'],
      'mom.what': ['发生了什么', 'What happens'],
      'mom.how': ['怎么做', 'How it is done'],
      'plan.title': ['复刻方案', 'Remake plan'],
      'plan.model': ['模型', 'Model'],
      'plan.mode': ['复刻方式', 'Mode'],
      'plan.modeDefault': ['默认（match）', 'Default (match)'],
      'plan.modeMatch': ['按原片方式（match）', 'Match the source (match)'],
      'plan.modeAi': ['整条改用 AI（ai）', 'Use AI for the whole video (ai)'],
      'plan.modeShoot': ['整条真机实拍（shoot）', 'Shoot the whole video (shoot)'],
      'plan.generate': ['生成范围', 'Generate'],
      'plan.genDefault': ['默认（ai）', 'Default (ai)'],
      'plan.genAi': ['只生成 AI 镜头（ai）', 'AI shots only (ai)'],
      'plan.genAll': ['整条生成（all）', 'Whole video (all)'],
      'plan.strategy': ['生成策略', 'Strategy'],
      'plan.strategyDefault': ['自动', 'Auto'],
      'plan.strategyAuto': ['自动', 'Auto'],
      'plan.strategyEdit': ['视频编辑（edit）', 'Edit (edit)'],
      'plan.strategyRemix': ['参考视频（remix）', 'Reference video (remix)'],
      'plan.strategyKeyframes': ['多图关键帧（keyframes）', 'Keyframes (keyframes)'],
      'plan.strategyFrames': ['首尾帧（frames）', 'First/last frames (frames)'],
      'plan.strategyText': ['纯文字（text）', 'Text only (text)'],
      'plan.run': ['生成 / 更新复刻方案', 'Generate / update plan'],
      'plan.running': ['生成中…', 'Generating…'],
      'plan.units': ['生成单元', 'Generation units'],
      'plan.shots': ['镜头', 'Shots'],
      'plan.calls': ['调用 {n} 次', '{n} call(s)'],
      'plan.prompt': ['提示词', 'Prompt'],
      'plan.draft': ['工具草稿', 'Tool draft'],
      'plan.refs': ['参考', 'References'],
      'plan.checks': ['方案检查', 'Checks'],
      'plan.noPlan': ['还没有复刻方案', 'No remake plan yet'],
      'plan.intent': ['复刻意图', 'Intent'],
      'plan.swaps': ['换主体', 'Swaps'],
      'plan.noSwaps': ['沿用原片内容', 'Keep source content'],
      'plan.referenceImage': ['参考图', 'reference image'],
      'plan.summary': ['摘要', 'Summary'],
      'plan.note': ['这里的“生成”只更新复刻方案和提示词，不会调用付费视频生成。', '“Generate” here only updates the plan and prompts; it does not call a paid video generator.'],
      'plan.noPrompts': ['还没有最终提示词；当前显示的是工具草稿。', 'No final prompts yet; showing the tool drafts.'],
      'files.title': ['输出文件', 'Output files'],
      'files.key': ['主要文件', 'Key files'],
      'files.all': ['全部文件', 'All files'],
      'files.report': ['完整报告', 'Full report'],
      'files.pdf': ['PDF 报告', 'PDF report'],
      'files.video': ['原始视频', 'Source video'],
      'files.size': ['大小', 'Size'],
      'files.open': ['打开', 'Open'],
      'files.download': ['下载', 'Download'],
      'files.empty': ['还没有输出文件', 'No output files yet'],
      'files.reportHint': ['完整报告在新标签页打开；报告里的图片和样式由插件直接提供。', 'The full report opens in a new tab; its images and styles are served by the plugin.'],
      'files.noPdf': ['还没有 PDF；点“导出 PDF”生成。', 'No PDF yet; click “Export PDF” to create one.'],
      'files.group': ['{n} 个文件', '{n} files'],
      'files.other': ['其他', 'Other'],
      'files.showing': ['已显示 {shown} / {total} 个文件', 'Showing {shown} of {total} files'],
      'files.showAll': ['显示全部', 'Show all'],
      'files.showLess': ['收起', 'Show less'],
      'app.maintenance': ['安装 / 修复', 'Install / repair'],
      'app.installCliUpdate': ['安装 / 更新 CLI', 'Install / update CLI'],
      'app.asrBadge': ['ASR', 'ASR'],
      'app.asrAvailable': ['本地语音识别已安装', 'Local speech recognition is installed'],
      'app.asrNotInstalled': ['本地语音识别未安装', 'Local speech recognition is not installed'],
      'app.startBlockedEnv': ['CLI 未安装或 ffmpeg / ffprobe 不可用：先在左侧环境区安装 CLI，并确认已安装 ffmpeg。', 'The CLI is not installed or ffmpeg / ffprobe is unavailable: install the CLI from the environment card and make sure ffmpeg is installed.'],
      'app.startBlockedVlm': ['已勾选 VLM，但还没有配置 VLM。请先配置 VLM，或取消勾选。', 'VLM is checked but not configured. Configure it first, or uncheck it.'],
      'app.maxVlmShots': ['最多发给 VLM 的镜头数', 'Max shots sent to the VLM'],
      'app.maxVlmShotsHint': ['留空默认 60；长视频可以调大。', 'Empty uses the default 60; raise it for long videos.'],
      'app.workers': ['并发数', 'Workers'],
      'app.workersHint': ['同时看画面的并发调用数；留空用 CLI 默认。', 'Parallel visual calls; empty uses the CLI default.'],
      'app.noOcr': ['跳过 OCR（字幕 / 花字时间轴）', 'Skip OCR (caption / text timeline)'],
      'app.noWhole': ['跳过整片结构 / 文案分析（VLM）', 'Skip whole-video structure / copy analysis (VLM)'],
      'app.asrLang': ['语音识别语言', 'Speech recognition language'],
      'app.asrAuto': ['自动', 'Auto'],
      'app.asrBn': ['孟加拉语', 'Bengali'],
      'ov.narrative': ['叙事线', 'Narrative line'],
      'ov.narrativeEmpty': ['这次没有整理出叙事线（每个镜头在讲什么需要 AI 看图）。', 'No narrative line this time (what each shot is doing in the story needs AI image reading).'],
      'ov.time': ['时间', 'Time'],
      'ov.role': ['作用', 'Role'],
      'ov.point': ['在讲什么', 'What it says'],
      'ov.rhythm': ['节奏与转场', 'Rhythm & transitions'],
      'ov.transitions': ['转场', 'Transitions'],
      'ov.surveyCuts': ['总览切点', 'Survey cuts'],
      'ov.cutCount': ['切镜', 'Cuts'],
      'ov.startCount': ['开场', 'Start'],
      'ov.cutsPerMin': ['每分钟切镜', 'Cuts / min'],
      'ov.beatSync': ['卡点剪辑', 'Beat-synced cuts'],
      'ov.shotsEstimate': ['预估镜头', 'Estimated shots'],
      'ov.surveyRounds': ['总览轮次', 'Survey rounds'],
      'ov.scenes': ['场景', 'Scenes'],
      'ov.vlmNote': ['VLM 说明', 'VLM note'],
      'ov.vlmActive': ['已生效', 'Active'],
      'ov.vlmPartial': ['部分生效', 'Partial'],
      'ov.vlmFailed': ['调用失败', 'Failed'],
      'ov.vlmNotConfigured': ['未配置', 'Not configured'],
      'ov.agentReviewHint': ['需要 agent 看图复核时：在会话里输入 /rea-video，附上本任务的原视频路径，让 agent 运行 rea-video review 和 apply-review；网页面板只运行 CLI 和可选的 VLM。', 'For an agent visual review, type /rea-video in a session with this job\'s original video path and ask the agent to run rea-video review and apply-review; the web panel only runs the CLI and the optional VLM.'],
      'shot.aspects': ['画面与打光', 'Framing & lighting'],
      'shot.layers': ['叠加层', 'Layers'],
      'shot.framing': ['取景', 'Framing'],
      'shot.camera': ['机位', 'Camera'],
      'shot.lighting': ['打光', 'Lighting'],
      'shot.grade': ['调色', 'Grade'],
      'shot.performance': ['表演', 'Acting'],
      'shot.who': ['表演者', 'Who'],
      'shot.arc': ['变化', 'Arc'],
      'shot.shotSize': ['景别', 'Shot size'],
      'shot.angle': ['机位角度', 'Camera angle'],
      'shot.position': ['主体位置', 'Position'],
      'shot.subject': ['主体', 'Subject'],
      'shot.support': ['机位', 'Support'],
      'shot.move': ['运动', 'Move'],
      'shot.setup': ['布光', 'Setup'],
      'shot.key': ['主光', 'Key light'],
      'shot.quality': ['光质', 'Quality'],
      'shot.colorTemp': ['色温', 'Color temperature'],
      'shot.separation': ['层次', 'Separation'],
      'shot.look': ['风格', 'Look'],
      'shot.saturation': ['饱和度', 'Saturation'],
      'shot.contrast': ['对比', 'Contrast'],
      'shot.emotion': ['情绪', 'Emotion'],
      'shot.intensity': ['强度', 'Intensity'],
      'shot.body': ['动作', 'Body'],
      'shot.face': ['表情', 'Face'],
      'shot.voice': ['语气', 'Voice'],
      'mom.explain': ['解说', 'Explanation'],
      'mom.seen': ['看得到的', 'Seen'],
      'mom.guess': ['看不到的', 'Not on screen'],
      'mom.why': ['为什么没发现', 'Why it is missed'],
      'mom.doubts': ['存疑', 'Doubts'],
      'mom.before': ['变化前', 'Before'],
      'mom.framesTitle': ['关键帧', 'Key frames'],
      'sound.showingLines': ['仅显示前 {shown} / {total} 条；完整数据在', 'Showing {shown} of {total} lines; full data in'],
      'pack.showingCues': ['仅显示前 {shown} / {total} 条字幕 / 文字；完整数据在', 'Showing {shown} of {total} captions / text cues; full data in'],
      'pack.showingSfx': ['仅显示前 {shown} / {total} 条音效卡点；完整数据在', 'Showing {shown} of {total} anchored sound effects; full data in'],
      'plan.modeNote': ['“复刻方式”会决定是否生成；shoot 不生成视频。', 'The mode decides whether generation happens; shoot does not generate video.'],
      'vlm.clearConfirm': ['确定清除插件文件里的 VLM 配置和已保存的密钥？环境变量不受影响。', 'Clear the VLM configuration and saved keys in the plugin file? Environment variables are not affected.'],
      'msg.actionCanceled': ['已取消当前操作', 'Canceled the running action'],
      'msg.actionCancelFailed': ['取消操作失败', 'Could not cancel the action'],
      'err.cliNotInstalled': ['rea-video CLI 未安装', 'The rea-video CLI is not installed'],
      'err.jobRunning': ['任务正在运行或排队中', 'This job is already running or queued'],
      'err.jobNotFound': ['找不到这个任务', 'Job not found'],
      'err.notRunning': ['任务当前没有在运行', 'This job is not running or queued'],
      'err.resultNotReady': ['分析结果还没生成好', 'The result is not ready yet'],
      'err.unsupportedFormat': ['只接受视频文件（mp4 / mov / webm / mkv 等）', 'Only video files are accepted (mp4, mov, webm, mkv, and more)'],
      'err.tooLarge': ['文件太大，超过了上传上限', 'The file is too large'],
      'err.uploadFailed': ['上传失败', 'Upload failed'],
      'err.uploadAborted': ['上传已中断', 'Upload aborted'],
      'err.invalidOptions': ['分析选项无效', 'Invalid analysis options'],
      'err.actionRunning': ['这个任务正在执行另一个操作，请稍等', 'Another action is already running for this job'],
      'err.actionFailed': ['操作失败', 'The action failed'],
      'err.actionCanceled': ['操作已取消', 'The action was canceled'],
      'err.noAction': ['当前没有正在执行的操作', 'No action is running for this job'],
      'err.jobNotDone': ['分析完成后才能执行这个操作', 'The analysis must finish before this action'],
      'err.invalidId': ['任务编号无效', 'Invalid job id'],
      'err.invalidPath': ['文件路径无效', 'Invalid file path'],
      'err.fileNotFound': ['找不到这个文件', 'File not found'],
      'err.unknownOp': ['不支持的操作', 'Unsupported operation'],
      'err.bodyTooLarge': ['请求太大', 'Request is too large'],
      'err.invalidRequest': ['请求无效', 'Invalid request'],
      'err.unsupportedPlatform': ['Windows 上请在 Git Bash 里运行安装脚本，或按 references/setup.md 操作', 'On Windows run the installer in Git Bash, or follow references/setup.md'],
      'err.installerMissing': ['找不到安装脚本', 'Installer not found'],
      'err.hostReloaded': ['Host 正在重载，请稍后再试', 'The Host is reloading, try again shortly'],
      'err.interrupted': ['Host 在分析过程中停止；请重新分析。', 'The Host stopped while the analysis was running; start it again.'],
      'err.internal': ['服务端出错', 'Server error'],
      'err.capsuleTemplateMissing': ['找不到插件自带的 Capsule Cinema 运行时源码', 'The bundled Capsule Cinema runtime is missing'],
      'err.capsulePythonMissing': ['Capsule Cinema 的 Python 环境还没安装，请先在“渠道与环境”里点“安装 / 修复依赖”', 'The Capsule Cinema Python environment is not installed; click Install / repair dependencies in Channels & runtime'],
      'err.capsuleCatalogUnavailable': ['读取配方目录失败；请确认依赖已经安装', 'Could not read the recipe catalog; make sure dependencies are installed'],
      'err.capsuleNotFound': ['找不到这个配方', 'Recipe not found'],
      'err.capsulePackFailed': ['打包配方失败', 'Could not pack the recipe'],
      'err.capsuleInstallFailed': ['安装配方包失败', 'Could not install the recipe package'],
      'err.approvalRequired': ['这个操作可能调用付费生成，需要你明确确认', 'This operation may call a paid generation API and needs your explicit approval'],
      'err.remakeNotPrepared': ['还没有准备复刻任务，请先点“准备复刻任务”', 'Remake jobs are not prepared yet; run Prepare remake jobs first'],
      'err.remakeEngineChanged': ['视频引擎已改动，但已准备的复刻任务还是旧模型；请先点“准备复刻任务”，再预览或生成。', 'The video engine changed, but the prepared remake jobs still use the old model; run Prepare remake jobs first, then preview or generate.'],
      'err.swapImageMissing': ['参考图找不到', 'Reference image not found'],
      'err.runtimeOutdated': ['Capsule Cinema 运行时版本太旧，请到「渠道与环境」点「更新运行时」后重试。', 'The Capsule Cinema runtime is older than this plugin; update it in Channels & runtime, then try again.'],
      'err.cliOutdated': ['rea-video CLI 版本太旧，请到「渠道与环境」重新安装 / 修复 CLI 后重试。', 'The installed rea-video CLI is older than this plugin; reinstall it in Channels & runtime, then try again.'],
      'err.packageNotReady': ['这个 rea-video 任务还没有生成 VIDEO.md 拆解包', 'This rea-video job has no VIDEO.md package yet'],
      'rc.panel.label': ['rea-video 视频工坊', 'rea-video studio'],
      'rc.title': ['复刻', 'Remake'],
      'rc.subtitle': ['按配方生产 AI 短视频：分镜、生成、返工和验收', 'Recipe-driven AI short videos: plan, generate, rework and QA'],
      'rc.sideNote': ['运行时与依赖由插件托管；.env 只保存在数据目录，权限 600。', 'Runtime and dependencies are plugin-managed; .env lives only in the data directory with mode 600.'],
      'rc.sideSkillNote': ['会话里有 capsule-cinema skill，可用同样的运行时做开放式制作和修复。', 'The capsule-cinema skill is also available in sessions for open-ended production and repairs.'],
      'rc.mode.label': ['工作区', 'Workspace'],
      'rc.mode.breakdown': ['拆解', 'Breakdown'],
      'rc.mode.capsule': ['复刻', 'Remake'],
      'rc.nav.remake': ['参考复刻', 'Remake reference'],
      'rc.nav.projects': ['项目', 'Projects'],
      'rc.nav.recipes': ['配方', 'Recipes'],
      'rc.nav.channels': ['渠道与环境', 'Channels & runtime'],
      'rc.projects.newTitle': ['新建 AI 短视频', 'New AI short video'],
      'rc.projects.newHint': ['写清主题、时长和风格；先生成分镜确认路线，或直接生成完整视频。', 'Describe the topic, duration and style; generate a storyboard first to review the route, or render the full video.'],
      'rc.projects.remakeHint': ['参考视频复刻：在「参考复刻」页选择已完成的拆解任务，按步骤生成并拼回。', 'To remake a reference video, pick a finished breakdown job on the Remake reference page and follow the steps.'],
      'rc.projects.openRemake': ['打开参考复刻', 'Open Remake reference'],
      'rc.jobs.title': ['任务', 'Jobs'],
      'rc.jobs.empty': ['还没有复刻任务。', 'No remake jobs yet.'],
      'rc.job.select': ['选择一个任务查看日志和产物。', 'Select a job to view logs and outputs.'],
      'rc.job.started': ['任务已开始。', 'Job started.'],
      'rc.job.deleteConfirm': ['删除这个任务记录？输出文件不会被删除。', 'Delete this job record? Output files are not deleted.'],
      'rc.refresh': ['刷新', 'Refresh'],
      'rc.cancelJob': ['取消任务', 'Cancel job'],
      'rc.deleteJob': ['删除记录', 'Delete record'],
      'rc.open': ['打开', 'Open'],
      'rc.download': ['下载', 'Download'],
      'rc.files': ['文件', 'Files'],
      'rc.filesShowing': ['已显示 {shown} / {total} 个文件。', 'Showing {shown} of {total} files.'],
      'rc.showAll': ['显示全部', 'Show all'],
      'rc.showLess': ['收起', 'Show less'],
      'rc.workspace': ['工作目录', 'Workspace'],
      'rc.videoPreview': ['成片 / 视频', 'Video / final output'],
      'rc.qa.result': ['QA 结果（JSON）', 'QA results (JSON)'],
      'rc.resultTruncated': ['结果较大，已截断；请在输出目录中查看完整文件。', 'The result was large and has been truncated; inspect the full files in the output directory.'],
      'rc.log': ['日志', 'Log'],
      'rc.logEmpty': ['暂无日志。', 'No log output yet.'],
      'rc.logCopy': ['复制全部日志', 'Copy all logs'],
      'rc.logCopied': ['已复制全部日志', 'All logs copied'],
      'rc.error': ['操作失败', 'Operation failed'],
      'rc.yes': ['是', 'Yes'],
      'rc.no': ['否', 'No'],
      'rc.goChannels': ['去渠道与环境', 'Go to channels & runtime'],
      'rc.video.requirements': ['主题 / 需求', 'Topic / requirements'],
      'rc.video.requirementsHint': ['写清目标观众、内容要点、必须出现的元素和禁止项；越具体越好。', 'Include the audience, key points, must-have elements and constraints; be specific.'],
      'rc.video.requirementsPlaceholder': ['例如：一只橘猫深夜经营路边摊，温暖治愈，25 秒竖屏视频……', 'e.g. An orange cat runs a late-night street stall, warm and healing, 25 seconds vertical video...'],
      'rc.video.duration': ['目标时长（秒，1–180）', 'Target duration (seconds, 1–180)'],
      'rc.video.aspect': ['画幅', 'Aspect ratio'],
      'rc.video.platform': ['目标平台', 'Platform'],
      'rc.video.capsule': ['视频配方', 'Video recipe'],
      'rc.video.capsuleHint': ['选择配方会带上它的结构、风格和质量门；留空使用通用流程。', 'A recipe brings its structure, style and quality gates; leave empty for the general flow.'],
      'rc.video.noCapsule': ['通用流程（不使用配方）', 'General flow (no recipe)'],
      'rc.video.catalogUnavailable': ['配方目录暂不可用；先在「渠道与环境」安装 Python 依赖。', 'The catalog is unavailable; install Python dependencies in Channels & runtime first.'],
      'rc.video.imageEngine': ['图片引擎（可选）', 'Image engine (optional)'],
      'rc.video.videoEngine': ['视频引擎（可选）', 'Video engine (optional)'],
      'rc.video.engineHint': ['留空由配方或上游默认值决定；可选引擎取决于「渠道与环境」中已配置的协议。', 'Leave empty to use the recipe/runtime default; available engines depend on the protocols configured in Channels & runtime.'],
      'rc.video.creditCeiling': ['本次最多消耗积分（即梦画布）', 'Max credits for this run (Jimeng canvas)'],
      'rc.video.creditCeilingHint': ['只有即梦画布引擎使用；留空则沿用渠道页配置的默认上限，都未设置时不会提交付费生成。', 'Used only by Jimeng canvas engines; empty falls back to the default ceiling in Channels & runtime, and a paid run is not submitted when neither is set.'],
      'rc.video.creditCeilingPlaceholder': ['例如 20', 'e.g. 20'],
      'rc.video.storyboardOnly': ['只生成分镜', 'Storyboard only'],
      'rc.video.storyboardOnlyHint': ['不生成图片或视频，先确认分镜、文案和路线。规划模型仍可能产生少量费用。', 'Do not generate images or videos; review the storyboard, copy and route first. The planning model may still incur a small cost.'],
      'rc.video.subtitles': ['生成字幕', 'Generate subtitles'],
      'rc.video.bgm': ['加入背景音乐', 'Add background music'],
      'rc.video.copywriting': ['生成发布文案', 'Generate social copy'],
      'rc.video.startStoryboard': ['生成分镜（确认路线）', 'Generate storyboard (review route)'],
      'rc.video.startFull': ['开始生成完整视频', 'Generate full video'],
      'rc.video.costNote': ['点击后任务在后台运行；完整视频可能调用付费图片、视频、配音渠道，生成前会再次确认。', 'The job runs in the background; a full video may call paid image, video and voice channels and asks for confirmation first.'],
      'rc.video.confirmFull': ['完整视频会调用图片、视频、配音等渠道，可能产生费用。确认开始生成？', 'A full video can call paid image, video and voice channels. Start generation?'],
      'rc.video.confirmFullCeiling': ['完整视频会调用图片、视频、配音等渠道，可能产生费用。本次即梦画布积分上限：{ceiling}。确认开始生成？', 'A full video can call paid image, video and voice channels. Jimeng canvas credit ceiling for this run: {ceiling}. Start generation?'],
      'rc.video.requirementsRequired': ['请先填写主题 / 需求。', 'Enter the topic / requirements first.'],
      'rc.video.startFailed': ['启动视频任务失败', 'Could not start the video job'],
      'rc.video.startedStoryboard': ['分镜任务已开始，完成后查看分镜和路线。', 'Storyboard job started; review the storyboard and route when it finishes.'],
      'rc.video.startedFull': ['视频生成任务已开始，可在任务列表查看进度。', 'Video job started; follow its progress in the job list.'],
      'rc.follow.title': ['项目后续操作', 'Project follow-up'],
      'rc.follow.hint': ['在这个项目的 workspace 上重新拼接、重新跑 QA，或只重做一个镜头。单镜重做可能调用图片 / 视频渠道，会先确认。', 'Reassemble this workspace, rerun QA, or regenerate one scene. Scene regeneration can call image/video channels and asks first.'],
      'rc.follow.concat': ['重新拼接', 'Reassemble'],
      'rc.follow.qa': ['重新 QA', 'Rerun QA'],
      'rc.follow.sceneId': ['镜头编号', 'Scene number'],
      'rc.follow.imagePrompt': ['图片提示词（可选）', 'Image prompt (optional)'],
      'rc.follow.videoPrompt': ['视频提示词（可选）', 'Video prompt (optional)'],
      'rc.follow.promptPlaceholder': ['留空使用原提示词', 'Empty keeps the existing prompt'],
      'rc.follow.skipImage': ['只重生成视频，跳过图片', 'Regenerate video only; skip image'],
      'rc.follow.scene': ['重做这个镜头', 'Regenerate scene'],
      'rc.follow.sceneConfirm': ['这会为该镜头调用图片 / 视频生成渠道，可能产生费用。确认继续？', 'This will call image/video generation channels for the scene and may incur charges. Continue?'],
      'rc.follow.sceneConfirmCeiling': ['这会为该镜头调用图片 / 视频生成渠道，可能产生费用。本次即梦画布积分上限：{ceiling}。确认继续？', 'This will call image/video generation channels for the scene and may incur charges. Jimeng canvas credit ceiling for this run: {ceiling}. Continue?'],
      'rc.follow.sceneIdInvalid': ['镜头编号必须是正整数。', 'Scene number must be a positive integer.'],
      'rc.kind.videoStart': ['生成视频 / 分镜', 'Video / storyboard generation'],
      'rc.kind.sceneRegenerate': ['单镜重做', 'Regenerate scene'],
      'rc.kind.concat': ['重新拼接', 'Reassemble'],
      'rc.kind.qa': ['技术 QA', 'Technical QA'],
      'rc.kind.remakeBrief': ['复刻简报', 'Remake brief'],
      'rc.kind.remakePrepare': ['准备复刻任务', 'Prepare remake jobs'],
      'rc.kind.remakeRun': ['生成复刻镜头', 'Run remake jobs'],
      'rc.kind.remakeAssemble': ['拼回并验收', 'Assemble & check'],
      'rc.kind.remakeRecipes': ['配方检查', 'Recipe check'],
      'rc.kind.installDeps': ['安装 Capsule 依赖', 'Install Capsule dependencies'],
      'rc.kind.updateRuntime': ['更新 Capsule 运行时', 'Update Capsule runtime'],
      'rc.remake.title': ['复刻这条视频', 'Remake this video'],
      'rc.remake.note': ['先生成复刻简报（不计费），再按需填写换人 / 换物 / 换场景（也可以不填），然后准备任务、预览 dry-run、确认后生成，最后拼回原时间线并验收。', 'Generate the brief from this breakdown (no paid calls), optionally fill in people / objects / scenes to swap, prepare jobs, preview with dry-run, confirm generation, then assemble and check against the reference timeline.'],
      'rc.remake.openWorkspace': ['在「复刻」中打开', 'Open in Remake'],
      'rc.remake.engine': ['视频引擎（可选）', 'Video engine (optional)'],
      'rc.remake.engineHint': ['已带入当前任务保存的模型；修改后先点“准备复刻任务”才会写入任务。常用 seedance2.0 / minimax-h3 / bach-1.0-pro；即梦画布用 jimeng-seedance2.5 / jimeng-seedance2.0。', 'Prefilled with the model saved on this job; after changing it, run Prepare remake jobs to apply it. Common keys are seedance2.0 / minimax-h3 / bach-1.0-pro; Jimeng canvas uses jimeng-seedance2.5 / jimeng-seedance2.0.'],
      'rc.remake.generate': ['重做范围', 'Generation scope'],
      'rc.remake.generateHint': ['只用 AI 镜头或全部镜头；留空沿用已有复刻方案。', 'Only AI-made shots or all shots; empty keeps the existing plan.'],
      'rc.remake.generateDefault': ['沿用方案', 'Keep plan'],
      'rc.remake.generateAi': ['只做 AI 镜头（ai）', 'AI shots only (ai)'],
      'rc.remake.generateAll': ['全部镜头（all）', 'All shots (all)'],
      'rc.remake.kind.person': ['人物', 'Person'],
      'rc.remake.kind.animal': ['动物', 'Animal'],
      'rc.remake.kind.cartoon': ['卡通形象', 'Cartoon character'],
      'rc.remake.kind.avatar': ['数字人', 'Digital avatar'],
      'rc.remake.kind.product': ['商品', 'Product'],
      'rc.remake.kind.other': ['其他', 'Other'],
      'rc.remake.swaps.title': ['换人 / 换物 / 换场景（可选）', 'Swap people / objects / scenes (optional)'],
      'rc.remake.swaps.hint': ['留空就沿用原片。这里列出拆解里认出的角色、物品、场景；填「换成」或加参考图就会替换它。', 'Leave a row empty to keep the source. These are the people, objects and scenes found in the breakdown; add a replacement or a reference image to swap one.'],
      'rc.remake.swaps.scopeHint': ['换主体要连同实拍镜头一起换时，请把上面的「重做范围」设为「全部镜头（all）」；只做 AI 镜头时实拍镜头会保留原片。', 'To swap across filmed shots too, set “Generation scope” above to all shots; AI-only keeps filmed shots from the source.'],
      'rc.remake.swaps.applyHint': ['改完后点下面的「准备复刻任务」才会重出方案和任务；直接点「确认并生成」用的还是上一版任务。', 'Changes are applied when you click “Prepare remake jobs” below; “Confirm & generate” still uses the previous jobs until then.'],
      'rc.remake.swaps.loading': ['正在读取角色、物品和场景…', 'Loading people, objects and scenes…'],
      'rc.remake.swaps.loadFailed': ['读取拆解里的角色 / 物品 / 场景失败；仍可在下面自定义替换。', 'Could not read the people / objects / scenes from the breakdown; you can still add custom swaps below.'],
      'rc.remake.swaps.empty': ['这条拆解没有整理出可替换的角色、物品或场景；可以在下面自定义。', 'No people, objects or scenes were found in this breakdown; add a custom swap below.'],
      'rc.remake.swaps.chars': ['角色 / 主体', 'Characters / subjects'],
      'rc.remake.swaps.props': ['物品 / 道具', 'Objects / props'],
      'rc.remake.swaps.scenes': ['场景', 'Scenes'],
      'rc.remake.swaps.refs': ['其他识别到的内容', 'Other detected content'],
      'rc.remake.swaps.toPlaceholder': ['换成（可选）：新人物、物品或场景', 'Replace with (optional): new person, object or scene'],
      'rc.remake.swaps.custom': ['其他自定义替换', 'Other custom swaps'],
      'rc.remake.swaps.customHint': ['没列出来的内容也可以在这里换；「原片里的内容」可以不填，只用参考图替换。', 'Anything not listed can be swapped here; “In the source” can be empty when you only provide a reference image.'],
      'rc.remake.swaps.fromPlaceholder': ['原片里的内容（例如：女主播 / 手里的口红）', 'In the source (e.g. the host / the lipstick in hand)'],
      'rc.remake.swaps.addCustom': ['添加自定义替换', 'Add custom swap'],
      'rc.remake.swaps.remove': ['移除', 'Remove'],
      'rc.remake.swaps.reference': ['参考图', 'Reference image'],
      'rc.remake.swaps.uploadImage': ['添加参考图', 'Add reference image'],
      'rc.remake.swaps.replaceImage': ['更换参考图', 'Replace image'],
      'rc.remake.swaps.removeImage': ['移除参考图', 'Remove reference image'],
      'rc.remake.swaps.uploading': ['上传中…', 'Uploading…'],
      'rc.remake.swaps.adaptTitle': ['动作适配（可选）', 'Action adaptations (optional)'],
      'rc.remake.swaps.adaptHint': ['原片里针对原人物 / 物品的动作，换主体后不一定成立（拉链、口袋、重量、材质等）。写清楚哪些秒数要改成什么动作；不写会照搬原动作。', 'Actions that touch the old person or object may not make sense after a swap (zip, pockets, weight, material...). Say which seconds should become what; anything not listed is copied as-is.'],
      'rc.remake.swaps.adaptAt': ['原片秒数（可选）', 'Source seconds (optional)'],
      'rc.remake.swaps.adaptSource': ['原片动作', 'Source action'],
      'rc.remake.swaps.adaptWhy': ['为什么对新内容不成立', 'Why it does not fit'],
      'rc.remake.swaps.adaptNow': ['改成什么动作', 'What it should become'],
      'rc.remake.swaps.addAdapt': ['添加动作适配', 'Add adaptation'],
      'rc.remake.swaps.adaptNowRequired': ['动作适配的「改成什么动作」不能为空。', 'An action adaptation needs “What it should become”.'],
      'rc.remake.swaps.secondsInvalid': ['原片秒数必须是非负数字。', 'Source seconds must be a non-negative number.'],
      'rc.remake.brief': ['生成复刻简报', 'Generate remake brief'],
      'rc.remake.briefDoc': ['复刻简报', 'Remake brief'],
      'rc.remake.prepare': ['准备复刻任务', 'Prepare remake jobs'],
      'rc.remake.preview': ['预览任务（dry-run）', 'Preview jobs (dry-run)'],
      'rc.remake.generatePaid': ['确认并生成（可能计费）', 'Confirm & generate (may be billed)'],
      'rc.remake.assemble': ['拼回原时间线并验收', 'Assemble & check'],
      'rc.remake.history': ['复刻任务历史', 'Remake job history'],
      'rc.remake.noJobs': ['还没有复刻任务。', 'No remake jobs yet.'],
      'rc.remake.confirmPaid': ['接下来会调用付费生成渠道（视频、图片等），可能产生费用。确认继续？', 'This will call paid generation channels (video, image, etc.) and may incur charges. Continue?'],
      'rc.remake.canvasLinks': ['画布链接', 'Canvas links'],
      'rc.remake.confirmPaidCeiling': ['接下来会调用付费生成渠道（视频、图片等），可能产生费用。本次即梦画布积分上限：{ceiling}。确认继续？', 'This will call paid generation channels (video, image, etc.) and may incur charges. Jimeng canvas credit ceiling for this run: {ceiling}. Continue?'],
      'rc.remake.dryRunDone': ['预览完成，没有调用付费生成。', 'Preview finished without paid generation.'],
      'rc.remake.paidRunDone': ['生成任务已完成；请查看结果和失败镜头。', 'Generation finished; review results and failed shots.'],
      'rc.remake.forJob': ['对应的 rea-video 任务', 'rea-video job'],
      'rc.remake.totalJobs': ['任务总数', 'Total jobs'],
      'rc.remake.paidJobs': ['付费生成镜头', 'Paid generation jobs'],
      'rc.remake.localJobs': ['本地渲染', 'Local renders'],
      'rc.remake.keepJobs': ['保留原片', 'Kept originals'],
      'rc.remake.userAssets': ['需要你提供的真实素材', 'Real assets you need to supply'],
      'rc.remake.recipeOptions': ['配方选项', 'Recipe options'],
      'rc.remake.assembleStatus': ['拼回与验收状态', 'Assembly & QA status'],
      'rc.remake.recipes': ['配方检查', 'Recipe check'],
      'rc.remake.results': ['生成结果（JSON）', 'Run results (JSON)'],
      'rc.remakePage.title': ['从拆解结果复刻', 'Remake from a breakdown'],
      'rc.remakePage.hint': ['选择一个已完成的拆解任务，再按「简报 → 换主体（可选）→ 准备任务 → 预览 → 确认生成 → 拼回验收」完成复刻。', 'Pick a finished breakdown job, then follow brief → optional swaps → prepare → preview → confirm generation → assemble & check.'],
      'rc.remakePage.loading': ['正在读取拆解任务…', 'Loading breakdown jobs…'],
      'rc.remakePage.empty': ['还没有已完成的拆解任务。先在「拆解」页上传并跑完一条参考视频。', 'No finished breakdown jobs yet. Upload and analyze a reference video in Breakdown first.'],
      'rc.remakePage.goBreakdown': ['去「拆解」页上传', 'Go to Breakdown'],
      'rc.remakePage.selected': ['当前拆解', 'Selected breakdown'],
      'rc.remakePage.openBreakdown': ['查看拆解结果', 'View breakdown'],
      'rc.remakePage.breakdownMeta': ['{shots} 个镜头 · 时长 {duration}', '{shots} shots · {duration}'],
      'rc.recipes.title': ['配方库', 'Recipes'],
      'rc.recipes.hint': ['内置与用户胶囊；可查看说明、用于新视频、打包下载或安装分享包。', 'Built-in and user capsules; inspect, use for a new video, pack for sharing or install a shared package.'],
      'rc.recipes.upload': ['上传并安装分享包', 'Upload & install package'],
      'rc.recipes.uploadHint': ['分享包是 .video-capsule.zip；密钥和运行产物不会放进配方包。', 'Shared packages are .video-capsule.zip; keys and run outputs are not included.'],
      'rc.recipes.uploading': ['上传中', 'Uploading'],
      'rc.recipes.installing': ['正在校验并安装分享包…', 'Validating and installing the package…'],
      'rc.recipes.installed': ['配方包已安装。', 'Capsule package installed.'],
      'rc.recipes.uploadFailed': ['安装配方包失败', 'Could not install the capsule package'],
      'rc.recipes.empty': ['没有找到胶囊配方。', 'No capsule recipes found.'],
      'rc.recipes.selectHint': ['选择一个配方查看说明。', 'Select a recipe to read its details.'],
      'rc.recipes.use': ['用此配方新建视频', 'Use for a new video'],
      'rc.recipes.pack': ['打包下载', 'Pack & download'],
      'rc.recipes.packed': ['配方已打包，可下载分享。', 'Recipe packed; ready to download.'],
      'rc.recipes.packFailed': ['打包配方失败', 'Could not pack the capsule'],
      'rc.recipes.noDocs': ['没有可显示的文档。', 'No documentation to show.'],
      'rc.channels.title': ['渠道与密钥', 'Channels & keys'],
      'rc.channels.hint': ['配置 Capsule Cinema 自己的规划、图片、视频、配音和上传渠道；每个分类支持多种主流协议，可选默认协议 / 引擎。密钥保存在运行时目录的 .env（600），不会回显。', 'Configure Capsule Cinema’s planning, image, video, voice and upload channels. Every category supports multiple mainstream protocols and lets you pick the default protocol / engine. Keys are stored in the runtime .env (mode 600) and never echoed.'],
      'rc.jimeng.title': ['即梦画布 CLI', 'Jimeng Canvas CLI'],
      'rc.jimeng.hint': ['状态只读检测：CLI 是否安装、登录账号、当前空间和画布。生成和扣费使用 CLI 当前登录空间；插件不会自动切换空间或画布。', 'Read-only probe: CLI installation, signed-in account, current space and canvas. Generation and billing use the CLI’s current space; the plugin never switches space or canvas.'],
      'rc.jimeng.cli': ['CLI', 'CLI'],
      'rc.jimeng.login': ['已登录', 'Signed in'],
      'rc.jimeng.path': ['CLI 路径', 'CLI path'],
      'rc.jimeng.account': ['账号', 'Account'],
      'rc.jimeng.space': ['当前空间', 'Current space'],
      'rc.jimeng.credits': ['可用积分', 'Credits'],
      'rc.jimeng.canvas': ['画布', 'Canvas'],
      'rc.jimeng.configuredCanvas': ['指定画布', 'Configured canvas'],
      'rc.jimeng.dedicatedCanvas': ['专用画布', 'Dedicated canvas'],
      'rc.jimeng.installHint': ['未找到 dreamina-canvas。安装后运行 dreamina-canvas auth login 授权；macOS/Linux：curl -fsSL https://jimeng.jianying.com/canvas-cli/install.sh | bash；Windows PowerShell：irm https://jimeng.jianying.com/canvas-cli/install.ps1 | iex', 'dreamina-canvas was not found. Install it, then run dreamina-canvas auth login; macOS/Linux: curl -fsSL https://jimeng.jianying.com/canvas-cli/install.sh | bash; Windows PowerShell: irm https://jimeng.jianying.com/canvas-cli/install.ps1 | iex'],
      'rc.jimeng.loginHint': ['需要登录：在终端运行 dreamina-canvas auth login，完成后回到这里点刷新。', 'Sign in required: run dreamina-canvas auth login in a terminal, then refresh here.'],
      'rc.jimeng.spaceHint': ['切换空间请在终端运行 dreamina-canvas space use team <teamId> 或 space use personal，再点刷新；每次生成都要在确认时填写积分上限。', 'Switch space with dreamina-canvas space use team <teamId> or space use personal in a terminal, then refresh; every generation needs a credit ceiling at confirmation time.'],
      'rc.jimeng.statusFailed': ['当前 Host 版本不支持即梦画布状态检测。', 'This Host version does not support the Jimeng canvas status probe.'],
      'rc.channels.pricingNote': ['生成渠道按各服务商计费；配置或查看状态不会调用付费 API。', 'Generation channels bill through each provider; checking status or saving settings calls no paid API.'],
      'rc.channels.runtime': ['运行时与环境', 'Runtime & environment'],
      'rc.channels.runtimeHint': ['运行时由插件托管。Python 依赖只在点击安装时联网下载；不自动安装系统包。', 'The runtime is plugin-managed. Python packages download only when you click Install; no system packages are installed automatically.'],
      'rc.runtime.installDeps': ['安装 / 修复依赖', 'Install / repair dependencies'],
      'rc.runtime.update': ['更新运行时', 'Update runtime'],
      'rc.runtime.started': ['环境任务已开始，可在下方查看日志。', 'Environment job started; follow its log below.'],
      'rc.runtime.startFailed': ['启动环境任务失败', 'Could not start the environment job'],
      'rc.runtime.result': ['环境任务结果', 'Environment job result'],
      'rc.runtime.initialized': ['已初始化', 'Initialized'],
      'rc.runtime.deps': ['依赖就绪', 'Dependencies'],
      'rc.runtime.browser': ['浏览器', 'Browser'],
      'rc.runtime.root': ['运行时目录', 'Runtime directory'],
      'rc.runtime.python': ['Python', 'Python'],
      'rc.runtime.output': ['输出目录', 'Output directory'],
      'rc.runtime.systemPython': ['系统 Python', 'System Python'],
      'rc.runtime.noVenv': ['尚未创建虚拟环境', 'Virtual environment not created yet'],
      'rc.runtime.missingPackages': ['缺少 Python 包', 'Missing Python packages'],
      'rc.runtime.needPython': ['需要 Python 3.12 或更新版本才能创建运行时环境（当前没找到）。', 'Python 3.12 or newer is required to create the runtime environment (none found).'],
      'rc.runtime.channels': ['已配置渠道', 'Configured channels'],
      'rc.runtime.channelMissing': ['未配置', 'not configured'],
      'rc.runtime.installNote': ['安装依赖可能需要几分钟；只会在点击按钮或使用 skill 时进行。', 'Installing dependencies can take a few minutes; it only happens when you click the button or use the skill.'],
      'rc.config.file': ['配置文件', 'Config file'],
      'rc.config.note': ['这里只写入 Capsule Cinema 的 .env；环境变量优先于文件。输入框使用面向人的名称，下方小字保留对应的环境变量名。每个分类按协议展示字段，切换协议只改变显示和默认项，已填的其他协议仍会保存。密钥不会显示已有值；留空表示保留，勾选“清除”才会删除。', 'Only Capsule Cinema’s .env is written here; environment variables override the file. Inputs use human-friendly names, with the matching environment variable shown underneath. Each category shows fields per protocol; switching protocols only changes what is shown and the default, while values for other protocols are still saved. Secret values are never shown; leave empty to keep them, tick Clear to remove.'],
      'rc.config.save': ['保存渠道配置', 'Save channel settings'],
      'rc.config.saved': ['渠道配置已保存。', 'Channel settings saved.'],
      'rc.config.saveFailed': ['保存渠道配置失败', 'Could not save channel settings'],
      'rc.config.noChanges': ['没有需要保存的改动。', 'No changes to save.'],
      'rc.config.env': ['来自环境变量', 'From environment'],
      'rc.config.valueSaved': ['已保存到文件', 'Saved to file'],
      'rc.config.valueNone': ['未配置', 'Not configured'],
      'rc.config.secretEnv': ['环境变量中已设置；留空保留或填写新值', 'Set in the environment; leave empty to keep or enter a new value'],
      'rc.config.secretSaved': ['文件中已保存；留空保留或填写新值', 'Saved in the file; leave empty to keep or enter a new value'],
      'rc.config.secretEmpty': ['未设置', 'Not set'],
      'rc.config.clear': ['清除', 'Clear'],
      'rc.config.default': ['默认值', 'Default'],
      'rc.config.protocolsNote': ['下面可以切换协议标签来编辑对应字段；每个分类顶部的下拉框决定默认使用的协议 / 引擎。', 'Use the protocol tabs below to edit a protocol’s fields; the dropdown at the top of each category chooses the default protocol / engine.'],
      'rc.selectorLabel': ['默认协议 / 引擎（自动流程优先使用）', 'Default protocol / engine (preferred by automatic flows)'],
      'rc.protoPreset': ['服务商预设', 'Provider preset'],
      'rc.protoPresetChoose': ['选择预设以填入 Base URL / 模型（可选）', 'Choose a preset to fill base URL / model (optional)'],
      'rc.protoNoFields': ['该协议无需额外配置。', 'This protocol needs no extra settings.'],
      'rc.group.planning': ['规划模型', 'Planning model'],
      'rc.group.image': ['图片生成', 'Image generation'],
      'rc.group.video': ['视频生成', 'Video generation'],
      'rc.group.upload': ['参考视频上传', 'Reference video upload'],
      'rc.group.voice': ['配音 / TTS', 'Voice / TTS'],
      'rc.group.runtime': ['运行时与本地选项', 'Runtime & local options'],
      'rc.proto.planning.openai': ['OpenAI 兼容（Chat Completions）', 'OpenAI-compatible (Chat Completions)'],
      'rc.proto.planning.openaiResponses': ['OpenAI Responses API', 'OpenAI Responses API'],
      'rc.proto.planning.anthropic': ['Anthropic Messages API', 'Anthropic Messages API'],
      'rc.proto.planning.gemini': ['Google Gemini API', 'Google Gemini API'],
      'rc.proto.planning.azure': ['Azure OpenAI', 'Azure OpenAI'],
      'rc.proto.planning.ollama': ['Ollama / 本地兼容', 'Ollama / local compatible'],
      'rc.proto.image.ark': ['火山方舟 Seedream', 'Volcengine Ark Seedream'],
      'rc.proto.image.openaiImages': ['OpenAI Images 兼容', 'OpenAI Images compatible'],
      'rc.proto.image.geminiImage': ['Google Gemini 图片', 'Google Gemini image'],
      'rc.proto.image.dashscopeImage': ['阿里云百炼 Qwen-Image / 万相', 'Alibaba DashScope Qwen-Image / Wan'],
      'rc.proto.image.stabilityImage': ['Stability AI', 'Stability AI'],
      'rc.proto.image.falImage': ['fal.ai', 'fal.ai'],
      'rc.proto.image.replicateImage': ['Replicate', 'Replicate'],
      'rc.proto.image.jimengCanvas': ['即梦画布 CLI', 'Jimeng Canvas CLI'],
      'rc.proto.video.ark': ['火山方舟 Seedance', 'Volcengine Ark Seedance'],
      'rc.proto.video.minimax': ['MiniMax / 海螺', 'MiniMax / Hailuo'],
      'rc.proto.video.bach': ['Bach', 'Bach'],
      'rc.proto.video.runninghub': ['RunningHub 工作流', 'RunningHub workflows'],
      'rc.proto.video.openaiVideo': ['OpenAI Videos 兼容（Sora，需网关）', 'OpenAI Videos compatible (Sora; gateway required)'],
      'rc.proto.video.geminiVeo': ['Google Veo（兼容网关）', 'Google Veo (compatible gateway)'],
      'rc.proto.video.kling': ['可灵 Kling', 'Kling'],
      'rc.proto.video.runway': ['Runway', 'Runway'],
      'rc.proto.video.luma': ['Luma Dream Machine', 'Luma Dream Machine'],
      'rc.proto.video.vidu': ['Vidu', 'Vidu'],
      'rc.proto.video.dashscopeVideo': ['阿里云百炼 万相', 'Alibaba DashScope Wan'],
      'rc.proto.video.falVideo': ['fal.ai', 'fal.ai'],
      'rc.proto.video.replicateVideo': ['Replicate', 'Replicate'],
      'rc.proto.video.jimengCanvas': ['即梦画布 CLI', 'Jimeng Canvas CLI'],
      'rc.proto.upload.tos': ['火山引擎 TOS', 'Volcengine TOS'],
      'rc.proto.upload.s3': ['S3 兼容存储', 'S3-compatible storage'],
      'rc.proto.upload.oss': ['阿里云 OSS', 'Alibaba Cloud OSS'],
      'rc.proto.upload.gcs': ['Google Cloud Storage', 'Google Cloud Storage'],
      'rc.proto.voice.doubao': ['豆包语音', 'Doubao TTS'],
      'rc.proto.voice.minimax': ['MiniMax 语音', 'MiniMax TTS'],
      'rc.proto.voice.openai': ['OpenAI 兼容 TTS', 'OpenAI-compatible TTS'],
      'rc.proto.voice.elevenlabs': ['ElevenLabs', 'ElevenLabs'],
      'rc.proto.voice.azure': ['Azure Speech', 'Azure Speech'],
      'rc.proto.voice.google': ['Google Cloud TTS', 'Google Cloud TTS'],
      'rc.proto.voice.edge': ['Edge TTS', 'Edge TTS'],
      'rc.proto.voice.local': ['本机系统语音', 'Local system voice'],
      'rc.proto.runtime.local': ['本地路径与安装源', 'Local paths and package mirrors'],
      'rc.field.CREW_API_KEY': ['API Key', 'API Key'],
      'rc.field.CREW_BASE_URL': ['接口地址（Base URL）', 'Base URL'],
      'rc.field.CREW_MODEL_NAME': ['规划模型', 'Planning model'],
      'rc.field.CREW_API_VERSION': ['API 版本', 'API version'],
      'rc.field.ARK_API_KEY': ['API Key', 'API Key'],
      'rc.field.ARK_BASE_URL': ['接口地址（Base URL）', 'Base URL'],
      'rc.field.ARK_SEEDREAM_MODEL': ['Seedream 模型', 'Seedream model'],
      'rc.field.OPENAI_IMAGE_API_KEY': ['API Key', 'API Key'],
      'rc.field.OPENAI_IMAGE_BASE_URL': ['接口地址（Base URL）', 'Base URL'],
      'rc.field.OPENAI_IMAGE_MODEL': ['图片模型', 'Image model'],
      'rc.field.GEMINI_IMAGE_API_KEY': ['API Key', 'API Key'],
      'rc.field.GEMINI_IMAGE_BASE_URL': ['接口地址（Base URL）', 'Base URL'],
      'rc.field.GEMINI_IMAGE_MODEL': ['图片模型', 'Image model'],
      'rc.field.DASHSCOPE_API_KEY': ['API Key', 'API Key'],
      'rc.field.DASHSCOPE_IMAGE_BASE_URL': ['接口地址（Base URL）', 'Base URL'],
      'rc.field.DASHSCOPE_IMAGE_MODEL': ['图片模型', 'Image model'],
      'rc.field.STABILITY_API_KEY': ['API Key', 'API Key'],
      'rc.field.STABILITY_BASE_URL': ['接口地址（Base URL）', 'Base URL'],
      'rc.field.STABILITY_IMAGE_MODEL': ['图片模型', 'Image model'],
      'rc.field.FAL_API_KEY': ['API Key', 'API Key'],
      'rc.field.FAL_IMAGE_MODEL': ['图片模型 / Endpoint', 'Image model / endpoint'],
      'rc.field.REPLICATE_API_TOKEN': ['API Token', 'API token'],
      'rc.field.REPLICATE_IMAGE_MODEL': ['图片模型', 'Image model'],
      'rc.field.REPLICATE_IMAGE_VERSION': ['模型版本（可选）', 'Model version (optional)'],
      'rc.field.JIMENG_CANVAS_BIN': ['CLI 路径（可选）', 'CLI path (optional)'],
      'rc.field.JIMENG_CANVAS_PROJECT_ID': ['画布 ID（可选，留空用专用画布）', 'Canvas ID (optional; empty uses the dedicated canvas)'],
      'rc.field.JIMENG_CANVAS_IMAGE_MODEL': ['图片模型', 'Image model'],
      'rc.field.JIMENG_CANVAS_IMAGE_RESOLUTION': ['图片分辨率', 'Image resolution'],
      'rc.field.JIMENG_CANVAS_VIDEO_RESOLUTION': ['视频分辨率', 'Video resolution'],
      'rc.field.JIMENG_CANVAS_CREDIT_CEILING': ['默认积分上限（仅作预填）', 'Default credit ceiling (prefill only)'],
      'rc.field.JIMENG_CANVAS_TIMEOUT_SECONDS': ['等待上限（秒）', 'Wait limit (seconds)'],
      'rc.field.JIMENG_CANVAS_POLL_INTERVAL_SECONDS': ['轮询间隔（秒）', 'Poll interval (seconds)'],
      'rc.field.ARK_SEEDANCE_MODEL': ['Seedance 模型', 'Seedance model'],
      'rc.field.ARK_SEEDANCE20_MODEL': ['Seedance 2.0 模型', 'Seedance 2.0 model'],
      'rc.field.ARK_SEEDANCE25_MODEL': ['Seedance 2.5 模型', 'Seedance 2.5 model'],
      'rc.field.MINIMAX_API_KEY': ['API Key', 'API Key'],
      'rc.field.MINIMAX_GROUP_ID': ['Group ID', 'Group ID'],
      'rc.field.MINIMAX_VIDEO_BASE_URL': ['接口地址（Base URL）', 'Base URL'],
      'rc.field.MINIMAX_VIDEO_MODEL': ['视频模型', 'Video model'],
      'rc.field.MINIMAX_VIDEO_TIMEOUT_SECONDS': ['超时（秒）', 'Timeout (seconds)'],
      'rc.field.BACH_API_KEY': ['API Key', 'API Key'],
      'rc.field.BACH_BASE_URL': ['接口地址（Base URL）', 'Base URL'],
      'rc.field.BACH_VIDEO_MODEL': ['视频模型', 'Video model'],
      'rc.field.BACH_TIMEOUT_SECONDS': ['超时（秒）', 'Timeout (seconds)'],
      'rc.field.RUNNINGHUB_API_KEY': ['API Key', 'API Key'],
      'rc.field.RUNNINGHUB_BASE_URL': ['接口地址（Base URL）', 'Base URL'],
      'rc.field.RUNNINGHUB_TIMEOUT_SECONDS': ['超时（秒）', 'Timeout (seconds)'],
      'rc.field.WANANIMATE2_API_KEY': ['动作迁移 API Key', 'Action-transfer API key'],
      'rc.field.WANANIMATE2_WEBAPP_ID': ['动作迁移 WebApp ID', 'Action-transfer WebApp ID'],
      'rc.field.WAN22_API_KEY': ['对口型 API Key', 'Lip-sync API key'],
      'rc.field.WAN22_WEBAPP_ID': ['对口型 WebApp ID', 'Lip-sync WebApp ID'],
      'rc.field.OPENAI_VIDEO_API_KEY': ['API Key', 'API Key'],
      'rc.field.OPENAI_VIDEO_BASE_URL': ['接口地址（Base URL）', 'Base URL'],
      'rc.field.OPENAI_VIDEO_MODEL': ['视频模型', 'Video model'],
      'rc.field.GEMINI_VIDEO_API_KEY': ['API Key', 'API Key'],
      'rc.field.GEMINI_VIDEO_BASE_URL': ['接口地址（Base URL）', 'Base URL'],
      'rc.field.GEMINI_VIDEO_MODEL': ['视频模型', 'Video model'],
      'rc.field.KLING_API_KEY': ['API Key（推荐）', 'API key (recommended)'],
      'rc.field.KLING_ACCESS_KEY': ['Access Key（旧版）', 'Access key (legacy)'],
      'rc.field.KLING_SECRET_KEY': ['Secret Key（旧版）', 'Secret key (legacy)'],
      'rc.field.KLING_BASE_URL': ['接口地址（Base URL）', 'Base URL'],
      'rc.field.KLING_VIDEO_MODEL': ['视频模型', 'Video model'],
      'rc.field.RUNWAY_API_KEY': ['API Key', 'API Key'],
      'rc.field.RUNWAY_BASE_URL': ['接口地址（Base URL）', 'Base URL'],
      'rc.field.RUNWAY_VIDEO_MODEL': ['视频模型', 'Video model'],
      'rc.field.RUNWAY_API_VERSION': ['API 版本', 'API version'],
      'rc.field.LUMA_API_KEY': ['API Key', 'API Key'],
      'rc.field.LUMA_BASE_URL': ['接口地址（Base URL）', 'Base URL'],
      'rc.field.LUMA_VIDEO_MODEL': ['视频模型', 'Video model'],
      'rc.field.VIDU_API_KEY': ['API Key', 'API Key'],
      'rc.field.VIDU_BASE_URL': ['接口地址（Base URL）', 'Base URL'],
      'rc.field.VIDU_VIDEO_MODEL': ['视频模型', 'Video model'],
      'rc.field.DASHSCOPE_VIDEO_BASE_URL': ['接口地址（Base URL）', 'Base URL'],
      'rc.field.DASHSCOPE_VIDEO_MODEL': ['视频模型', 'Video model'],
      'rc.field.FAL_VIDEO_MODEL': ['视频模型 / Endpoint', 'Video model / endpoint'],
      'rc.field.REPLICATE_VIDEO_MODEL': ['视频模型', 'Video model'],
      'rc.field.REPLICATE_VIDEO_VERSION': ['模型版本（可选）', 'Model version (optional)'],
      'rc.field.TOS_ACCESS_KEY': ['Access Key', 'Access key'],
      'rc.field.TOS_SECRET_KEY': ['Secret Key', 'Secret key'],
      'rc.field.TOS_BUCKET': ['Bucket', 'Bucket'],
      'rc.field.TOS_REGION': ['区域（Region）', 'Region'],
      'rc.field.TOS_ENDPOINT': ['Endpoint（可选）', 'Endpoint (optional)'],
      'rc.field.TOS_KEY_PREFIX': ['对象前缀', 'Object prefix'],
      'rc.field.TOS_URL_EXPIRES': ['签名有效期（秒）', 'Presigned URL lifetime (s)'],
      'rc.field.S3_ACCESS_KEY_ID': ['Access Key ID', 'Access key ID'],
      'rc.field.S3_SECRET_ACCESS_KEY': ['Secret Access Key', 'Secret access key'],
      'rc.field.S3_BUCKET': ['Bucket', 'Bucket'],
      'rc.field.S3_REGION': ['区域（Region）', 'Region'],
      'rc.field.S3_ENDPOINT': ['Endpoint（S3 兼容服务）', 'Endpoint (S3-compatible)'],
      'rc.field.S3_KEY_PREFIX': ['对象前缀', 'Object prefix'],
      'rc.field.S3_URL_EXPIRES': ['签名有效期（秒）', 'Presigned URL lifetime (s)'],
      'rc.field.OSS_ACCESS_KEY_ID': ['Access Key ID', 'Access key ID'],
      'rc.field.OSS_ACCESS_KEY_SECRET': ['Access Key Secret', 'Access key secret'],
      'rc.field.OSS_BUCKET': ['Bucket', 'Bucket'],
      'rc.field.OSS_ENDPOINT': ['Endpoint', 'Endpoint'],
      'rc.field.OSS_KEY_PREFIX': ['对象前缀', 'Object prefix'],
      'rc.field.OSS_URL_EXPIRES': ['签名有效期（秒）', 'Signed URL lifetime (s)'],
      'rc.field.GCS_CREDENTIALS_PATH': ['服务账号 JSON 路径', 'Service-account JSON path'],
      'rc.field.GCS_BUCKET': ['Bucket', 'Bucket'],
      'rc.field.GCS_PROJECT_ID': ['Project ID（可选）', 'Project ID (optional)'],
      'rc.field.GCS_KEY_PREFIX': ['对象前缀', 'Object prefix'],
      'rc.field.GCS_URL_EXPIRES': ['签名有效期（秒）', 'Signed URL lifetime (s)'],
      'rc.field.DOUBAO_TTS_API_KEY': ['API Key', 'API Key'],
      'rc.field.DOUBAO_TTS_RESOURCE_ID': ['Resource ID', 'Resource ID'],
      'rc.field.DOUBAO_TTS_MODEL': ['TTS 模型', 'TTS model'],
      'rc.field.DOUBAO_TTS_SPEAKER': ['音色 ID', 'Speaker / voice ID'],
      'rc.field.DOUBAO_TTS_WS_URL': ['WebSocket 地址', 'WebSocket URL'],
      'rc.field.MINIMAX_BASE_URL': ['接口地址（Base URL）', 'Base URL'],
      'rc.field.OPENAI_TTS_API_KEY': ['API Key', 'API Key'],
      'rc.field.OPENAI_TTS_BASE_URL': ['接口地址（Base URL）', 'Base URL'],
      'rc.field.OPENAI_TTS_MODEL': ['TTS 模型', 'TTS model'],
      'rc.field.OPENAI_TTS_VOICE': ['音色', 'Voice'],
      'rc.field.ELEVENLABS_API_KEY': ['API Key', 'API Key'],
      'rc.field.ELEVENLABS_BASE_URL': ['接口地址（Base URL）', 'Base URL'],
      'rc.field.ELEVENLABS_MODEL': ['模型', 'Model'],
      'rc.field.ELEVENLABS_VOICE_ID': ['音色 ID', 'Voice ID'],
      'rc.field.AZURE_TTS_API_KEY': ['API Key', 'API Key'],
      'rc.field.AZURE_TTS_REGION': ['区域（Region）', 'Region'],
      'rc.field.AZURE_TTS_VOICE': ['音色', 'Voice'],
      'rc.field.AZURE_TTS_BASE_URL': ['接口地址（Base URL，可选）', 'Base URL (optional)'],
      'rc.field.GOOGLE_TTS_API_KEY': ['API Key', 'API Key'],
      'rc.field.GOOGLE_TTS_BASE_URL': ['接口地址（Base URL）', 'Base URL'],
      'rc.field.GOOGLE_TTS_VOICE': ['音色', 'Voice'],
      'rc.field.GOOGLE_TTS_LANGUAGE_CODE': ['语言代码', 'Language code'],
      'rc.field.EDGE_TTS_VOICE': ['音色', 'Voice'],
      'rc.field.VIDEO_RESOURCES_PATH': ['视频资源目录', 'Video resource directory'],
      'rc.field.VIDEO_DEFAULT_FONT_PATH': ['默认字体文件', 'Default font file'],
      'rc.field.VIDEO_FONT_REGULAR_PATH': ['常规字体文件', 'Regular font file'],
      'rc.field.VIDEO_FONT_BOLD_PATH': ['粗体字体文件', 'Bold font file'],
      'rc.field.CAPSULE_CINEMA_LOCAL_CHANNELS_DIR': ['本地渠道目录（可选）', 'Local channels directory (optional)'],
      'rc.field.UV_INDEX_URL': ['uv 包索引 URL', 'uv package index URL'],
      'rc.field.PIP_INDEX_URL': ['pip 包索引 URL', 'pip package index URL'],
      'rc.engine.seedance20': ['Seedance 2.0（方舟）', 'Seedance 2.0 (Ark)'],
      'rc.engine.seedance25': ['Seedance 2.5（方舟）', 'Seedance 2.5 (Ark)'],
      'rc.engine.jimengSeedream': ['Seedream 5.5（即梦画布）', 'Seedream 5.5 (Jimeng canvas)'],
      'rc.engine.jimengSeedance25': ['Seedance 2.5（即梦画布）', 'Seedance 2.5 (Jimeng canvas)'],
      'rc.engine.jimengSeedance20': ['Seedance 2.0（即梦画布）', 'Seedance 2.0 (Jimeng canvas)'],
      'rc.engine.minimaxH3': ['MiniMax H3 / Hailuo-03', 'MiniMax H3 / Hailuo-03'],
      'rc.engine.bach': ['Bach 1.0 Pro', 'Bach 1.0 Pro'],
      'rc.engine.runninghubFl2va': ['RunningHub 首尾帧', 'RunningHub first/last frame'],
      'rc.engine.runninghubMulti': ['RunningHub 多图参考', 'RunningHub multi-reference'],
      'rc.engine.runninghubText': ['RunningHub 文生视频', 'RunningHub text-to-video'],
      'common.yes': ['是', 'Yes'],
      'common.no': ['否', 'No'],
      'common.loading': ['加载中…', 'Loading…'],
      'common.close': ['关闭', 'Close'],
      'common.refresh': ['刷新', 'Refresh'],
      'msg.uploadFailed': ['上传失败', 'Upload failed'],
      'msg.startFailed': ['启动分析失败', 'Could not start the analysis'],
      'msg.cancelFailed': ['取消失败', 'Could not cancel'],
      'msg.deleteFailed': ['删除失败', 'Could not delete'],
      'msg.planFailed': ['生成复刻方案失败', 'Could not update the remake plan'],
      'msg.pdfFailed': ['导出 PDF 失败', 'Could not export PDF'],
      'msg.planDone': ['复刻方案已更新', 'Remake plan updated'],
      'msg.pdfDone': ['PDF 已生成', 'PDF created'],
      'msg.installStarted': ['已开始安装 CLI，完成后会自动刷新。', 'CLI installation started; this will refresh when it finishes.'],
      'msg.installFailed': ['CLI 安装失败', 'CLI installation failed'],
      'msg.installDone': ['CLI 安装完成', 'CLI installed'],
      'msg.vlmSaved': ['VLM 配置已保存', 'VLM configuration saved'],
      'msg.vlmFailed': ['保存 VLM 配置失败', 'Could not save the VLM configuration'],
      'msg.vlmCleared': ['插件文件里的 VLM 配置已清除（环境变量仍会生效）', 'Plugin VLM configuration file cleared (environment variables still apply)'],
    }

    const ZH = {}
    const EN = {}
    for (const [key, value] of Object.entries(STR)) {
      ZH[key] = value[0]
      EN[key] = value[1]
    }

    const STYLES = `
.rv-app {
  --rv-bg: var(--dsw-alias-bg-base, #ffffff);
  --rv-surface: var(--dsw-alias-bg-layer-1, #ffffff);
  --rv-surface-2: var(--dsw-alias-bg-layer-2, #f5f5f5);
  --rv-border: var(--dsw-alias-border-l1, #e5e5e5);
  --rv-border-strong: var(--dsw-alias-border-l2, #cccccc);
  --rv-text: var(--dsw-alias-label-primary, #111111);
  --rv-muted: var(--dsw-alias-label-secondary, #666666);
  --rv-brand: var(--dsw-alias-brand-primary, #2563eb);
  --rv-success: var(--dsw-alias-state-success-primary, #15803d);
  --rv-warn: var(--dsw-alias-state-warn-primary, #b45309);
  --rv-error: var(--dsw-alias-state-error-primary, #b91c1c);
  --rv-idle: var(--dsw-alias-state-idle-primary, #6b7280);
  position: relative;
  display: flex;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: var(--rv-bg);
  color: var(--rv-text);
  font-size: 14px;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}
.rv-app * { box-sizing: border-box; }
.rv-app button, .rv-app input, .rv-app select, .rv-app textarea { font: inherit; }
.rv-app h1, .rv-app h2, .rv-app h3, .rv-app p { margin: 0; }
.rv-app a:not(.rv-btn) { color: var(--rv-brand); text-decoration: none; }
.rv-app a:not(.rv-btn):hover { text-decoration: underline; }
.rv-app :focus-visible { outline: 2px solid var(--rv-brand); outline-offset: 2px; border-radius: 8px; }
.rv-side {
  width: 320px;
  flex: 0 0 320px;
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--rv-surface);
  border-right: 1px solid var(--rv-border);
  padding-top: var(--dsh-frame-top-clearance, 0px);
}
.rv-brand { display: flex; align-items: center; gap: 10px; padding: 16px 16px 12px; }
.rv-brand-mark {
  width: 36px; height: 36px; flex: 0 0 36px;
  display: flex; align-items: center; justify-content: center;
  border-radius: 10px;
  color: var(--rv-brand);
  background: color-mix(in srgb, var(--rv-brand) 12%, transparent);
}
.rv-brand-title { font-size: 16px; font-weight: 650; }
.rv-brand-sub { font-size: 11px; color: var(--rv-muted); line-height: 1.35; }
.rv-side-scroll { flex: 1; min-height: 0; overflow: auto; padding: 0 12px 12px; display: flex; flex-direction: column; gap: 12px; }
.rv-upload {
  border: 1px dashed var(--rv-border-strong);
  border-radius: 12px;
  padding: 14px 12px;
  text-align: center;
  cursor: pointer;
  background: var(--rv-surface);
  transition: border-color .15s ease, background .15s ease;
}
.rv-upload:hover, .rv-upload.is-dragging { border-color: var(--rv-brand); background: color-mix(in srgb, var(--rv-brand) 7%, transparent); }
.rv-upload-icon { color: var(--rv-brand); display: flex; justify-content: center; margin-bottom: 4px; }
.rv-upload-title { font-size: 13px; font-weight: 600; word-break: break-all; }
.rv-upload-hint { font-size: 11px; color: var(--rv-muted); margin-top: 2px; }
.rv-side-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 0 2px; }
.rv-side-title { font-size: 11px; font-weight: 650; color: var(--rv-muted); text-transform: uppercase; letter-spacing: .05em; }
.rv-joblist { display: flex; flex-direction: column; gap: 6px; }
.rv-job {
  display: flex; flex-direction: column; gap: 4px;
  width: 100%; padding: 9px 10px;
  text-align: left; color: inherit; cursor: pointer;
  border: 1px solid transparent; border-radius: 10px;
  background: transparent;
}
.rv-job:hover { background: var(--rv-surface-2); }
.rv-job.is-active { background: color-mix(in srgb, var(--rv-brand) 9%, transparent); border-color: color-mix(in srgb, var(--rv-brand) 30%, var(--rv-border)); }
.rv-job-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.rv-job-name { font-size: 13px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rv-job-meta { display: flex; flex-wrap: wrap; gap: 6px; font-size: 11px; color: var(--rv-muted); }
.rv-setup { display: flex; flex-direction: column; gap: 6px; padding: 10px 14px 14px; border-top: 1px solid var(--rv-border); background: var(--rv-surface); }
.rv-setup-row { display: flex; flex-wrap: wrap; gap: 4px; }
.rv-main { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; background: var(--rv-bg); padding-top: var(--dsh-frame-top-clearance, 0px); }
.rv-main-scroll { flex: 1; min-height: 0; overflow: auto; padding: 18px 22px 36px; display: flex; flex-direction: column; gap: 14px; }
.rv-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.rv-title { font-size: 18px; font-weight: 650; line-height: 1.3; word-break: break-word; }
.rv-sub { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 12px; color: var(--rv-muted); }
.rv-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.rv-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  padding: 6px 10px; border-radius: 8px;
  border: 1px solid var(--rv-border-strong);
  background: var(--rv-surface); color: var(--rv-text);
  font-size: 13px; line-height: 1.4; white-space: nowrap;
  cursor: pointer; text-decoration: none;
}
.rv-btn:hover { background: var(--rv-surface-2); text-decoration: none; }
.rv-btn:disabled { opacity: .5; cursor: not-allowed; }
.rv-btn-sm { padding: 4px 8px; font-size: 12px; }
.rv-btn-primary { background: var(--rv-brand); border-color: var(--rv-brand); color: var(--dsw-alias-bg-base, #ffffff); }
.rv-btn-primary:hover { background: color-mix(in srgb, var(--rv-brand) 88%, #000); }
.rv-btn-ghost { border-color: transparent; background: transparent; color: var(--rv-muted); }
.rv-btn-ghost:hover { background: var(--rv-surface-2); color: var(--rv-text); }
.rv-btn-danger { border-color: color-mix(in srgb, var(--rv-error) 35%, transparent); background: transparent; color: var(--rv-error); }
.rv-btn-danger:hover { background: color-mix(in srgb, var(--rv-error) 9%, transparent); }
.rv-card {
  display: flex; flex-direction: column; gap: 10px;
  padding: 14px; border: 1px solid var(--rv-border); border-radius: 12px;
  background: var(--rv-surface); min-width: 0;
}
.rv-card-title { font-size: 11px; font-weight: 650; color: var(--rv-muted); text-transform: uppercase; letter-spacing: .05em; }
.rv-verdict-text { font-size: 15px; font-weight: 600; line-height: 1.6; word-break: break-word; }
.rv-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(105px, 1fr)); gap: 10px; }
.rv-stat { display: flex; flex-direction: column; gap: 2px; }
.rv-stat-label { font-size: 11px; color: var(--rv-muted); }
.rv-stat-value { font-size: 15px; font-weight: 600; }
.rv-mix-row { display: flex; flex-direction: column; gap: 4px; }
.rv-mix-head { display: flex; justify-content: space-between; gap: 8px; font-size: 12px; }
.rv-mix-bar { height: 8px; overflow: hidden; border-radius: 999px; background: var(--rv-surface-2); }
.rv-mix-fill { height: 100%; border-radius: 999px; }
.rv-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; align-items: start; }
.rv-image { display: block; max-width: 100%; border-radius: 8px; border: 1px solid var(--rv-border); background: var(--rv-surface-2); }
.rv-video { display: block; width: 100%; max-height: 420px; border-radius: 8px; background: #000; }
.rv-note { font-size: 12px; color: var(--rv-muted); line-height: 1.5; }
.rv-warn { color: var(--rv-warn); }
.rv-danger { color: var(--rv-error); }
.rv-ok { color: var(--rv-success); }
.rv-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.rv-stack { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.rv-badge { display: inline-flex; align-items: center; padding: 1px 7px; border-radius: 999px; font-size: 11px; font-weight: 600; line-height: 1.6; white-space: nowrap; background: var(--rv-surface-2); color: var(--rv-muted); }
.rv-badge-brand { background: color-mix(in srgb, var(--rv-brand) 14%, transparent); color: var(--rv-brand); }
.rv-badge-ok { background: color-mix(in srgb, var(--rv-success) 14%, transparent); color: var(--rv-success); }
.rv-badge-warn { background: color-mix(in srgb, var(--rv-warn) 16%, transparent); color: var(--rv-warn); }
.rv-badge-error { background: color-mix(in srgb, var(--rv-error) 14%, transparent); color: var(--rv-error); }
.rv-notice { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; margin: 12px 22px 0; padding: 10px 12px; border: 1px solid var(--rv-border-strong); border-radius: 10px; background: var(--rv-surface); font-size: 13px; }
.rv-notice-body { flex: 1; min-width: 0; word-break: break-word; }
.rv-notice-success { border-color: color-mix(in srgb, var(--rv-success) 35%, transparent); background: color-mix(in srgb, var(--rv-success) 9%, transparent); }
.rv-notice-warn { border-color: color-mix(in srgb, var(--rv-warn) 35%, transparent); background: color-mix(in srgb, var(--rv-warn) 9%, transparent); }
.rv-notice-error { border-color: color-mix(in srgb, var(--rv-error) 35%, transparent); background: color-mix(in srgb, var(--rv-error) 9%, transparent); color: var(--rv-error); }
.rv-iconbtn { display: inline-flex; align-items: center; justify-content: center; padding: 2px; border: none; border-radius: 6px; background: transparent; color: inherit; cursor: pointer; }
.rv-iconbtn:hover { background: var(--rv-surface-2); }
.rv-tabs { display: flex; flex-wrap: wrap; gap: 4px; padding-bottom: 6px; border-bottom: 1px solid var(--rv-border); }
.rv-tab { padding: 6px 10px; border: none; border-radius: 8px; background: transparent; color: var(--rv-muted); font-size: 13px; cursor: pointer; }
.rv-tab:hover { background: var(--rv-surface-2); color: var(--rv-text); }
.rv-tab.is-active { background: var(--rv-surface-2); color: var(--rv-text); font-weight: 650; }
.rv-tabpanel { display: flex; flex-direction: column; gap: 14px; }
.rv-aspects { display: flex; flex-direction: column; gap: 6px; }
.rv-aspect-block { display: flex; flex-direction: column; gap: 2px; }
.rv-aspect-title { font-size: 11px; font-weight: 600; color: var(--rv-muted); }
.rv-aspect-values { display: flex; flex-wrap: wrap; gap: 4px; }
.rv-moment-frames { display: grid; grid-template-columns: repeat(auto-fill, minmax(76px, 1fr)); gap: 6px; }
.rv-frame-thumb { display: block; overflow: hidden; border: 1px solid var(--rv-border); border-radius: 6px; background: #000; }
.rv-frame-thumb img { display: block; width: 100%; aspect-ratio: 16 / 10; object-fit: cover; }
.rv-progress { height: 8px; overflow: hidden; border-radius: 999px; background: var(--rv-surface-2); position: relative; }
.rv-progress-bar { height: 100%; border-radius: 999px; background: var(--rv-brand); transition: width .3s ease; }
.rv-progress-bar.is-indeterminate { width: 35%; animation: rv-indeterminate 1.2s ease-in-out infinite; }
@keyframes rv-indeterminate { 0% { transform: translateX(-100%); } 100% { transform: translateX(300%); } }
.rv-spinner { display: inline-block; border: 2px solid color-mix(in srgb, var(--rv-brand) 25%, transparent); border-top-color: var(--rv-brand); border-radius: 50%; animation: rv-spin .8s linear infinite; flex: 0 0 auto; }
@keyframes rv-spin { to { transform: rotate(360deg); } }
.rv-log { margin: 0; padding: 10px; max-height: 220px; overflow: auto; border-radius: 8px; background: var(--rv-surface-2); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; }
.rv-field { display: flex; flex-direction: column; gap: 4px; font-size: 13px; min-width: 0; }
.rv-field-label { font-size: 11px; font-weight: 600; color: var(--rv-muted); }
.rv-select, .rv-input { width: 100%; padding: 6px 8px; border: 1px solid var(--rv-border-strong); border-radius: 8px; background: var(--rv-surface); color: var(--rv-text); font-size: 13px; }
.rv-check { display: flex; align-items: flex-start; gap: 8px; cursor: pointer; font-size: 13px; }
.rv-check input { margin-top: 3px; accent-color: var(--rv-brand); }
.rv-check-body { display: flex; flex-direction: column; gap: 2px; }
.rv-check-label { font-weight: 500; }
.rv-hint { font-size: 11px; color: var(--rv-muted); line-height: 1.45; }
.rv-form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; }
.rv-swap-group { display: flex; flex-direction: column; gap: 6px; }
.rv-swap-group-title { font-size: 12px; font-weight: 600; color: var(--rv-muted); }
.rv-swap-row { display: grid; grid-template-columns: minmax(160px, 1.1fr) minmax(180px, 1.2fr) minmax(130px, auto); gap: 8px; align-items: start; padding: 8px; border: 1px solid var(--rv-border); border-radius: 10px; }
.rv-swap-row-custom { grid-template-columns: minmax(150px, 1fr) minmax(180px, 1.2fr) minmax(130px, auto) auto; }
.rv-swap-src { display: flex; gap: 8px; min-width: 0; }
.rv-swap-thumb { width: 44px; height: 44px; flex: 0 0 auto; object-fit: cover; border: 1px solid var(--rv-border); border-radius: 7px; }
.rv-swap-src-body { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.rv-swap-from { font-size: 12px; font-weight: 600; overflow-wrap: anywhere; }
.rv-swap-look { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.rv-swap-image { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; min-width: 0; }
.rv-swap-image-current { display: flex; align-items: center; gap: 4px; max-width: 100%; }
.rv-swap-image-current img { width: 72px; height: 48px; object-fit: cover; border: 1px solid var(--rv-border); border-radius: 6px; }
.rv-adapt-row { display: grid; grid-template-columns: 80px minmax(130px, 1fr) minmax(130px, 1fr) minmax(130px, 1fr) auto; gap: 8px; align-items: start; }
.rv-empty { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; padding: 48px 20px; text-align: center; color: var(--rv-muted); }
.rv-empty-title { font-size: 16px; font-weight: 650; color: var(--rv-text); }
.rv-empty-text { max-width: 540px; font-size: 13px; }
.rv-timeline { display: flex; height: 18px; overflow: hidden; border: 1px solid var(--rv-border); border-radius: 6px; background: var(--rv-surface-2); }
.rv-timeline-seg { min-width: 1px; height: 100%; padding: 0; border: none; cursor: pointer; opacity: .9; }
.rv-timeline-seg:hover { opacity: 1; }
.rv-legend { display: flex; flex-wrap: wrap; gap: 10px; font-size: 11px; color: var(--rv-muted); }
.rv-legend-dot { display: inline-block; width: 8px; height: 8px; margin-right: 4px; border-radius: 50%; }
.rv-shot { display: flex; flex-direction: column; gap: 10px; padding: 12px; border: 1px solid var(--rv-border); border-radius: 12px; background: var(--rv-surface); }
.rv-shot-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
.rv-shot-title { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.rv-shot-index { font-size: 13px; font-weight: 700; }
.rv-shot-time { font-size: 12px; color: var(--rv-muted); font-variant-numeric: tabular-nums; }
.rv-shot-body { display: grid; grid-template-columns: minmax(180px, 280px) minmax(0, 1fr); gap: 12px; align-items: start; }
.rv-shot-image { display: block; width: 100%; border: 1px solid var(--rv-border); border-radius: 8px; background: #000; }
.rv-shot-info { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.rv-evidence { margin: 0; padding-left: 18px; font-size: 12px; line-height: 1.5; }
.rv-evidence li { margin-bottom: 3px; word-break: break-word; }
.rv-chips { display: flex; flex-wrap: wrap; gap: 4px; }
.rv-chip { display: inline-flex; align-items: center; max-width: 100%; padding: 1px 6px; border-radius: 6px; background: var(--rv-surface-2); color: var(--rv-muted); font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rv-text-track { display: flex; gap: 6px; font-size: 12px; }
.rv-text-kind { flex: 0 0 auto; color: var(--rv-muted); }
.rv-text-body { word-break: break-word; }
.rv-table-wrap { overflow: auto; max-height: 420px; border: 1px solid var(--rv-border); border-radius: 8px; }
.rv-table { width: 100%; border-collapse: collapse; font-size: 12px; }
.rv-table th { position: sticky; top: 0; z-index: 1; padding: 6px 8px; text-align: left; font-weight: 600; color: var(--rv-muted); background: var(--rv-surface-2); white-space: nowrap; }
.rv-table td { padding: 6px 8px; border-top: 1px solid var(--rv-border); vertical-align: top; word-break: break-word; }
.rv-swatch { display: inline-block; width: 10px; height: 10px; margin-right: 4px; border: 1px solid var(--rv-border-strong); border-radius: 2px; vertical-align: middle; }
.rv-audio-row { display: flex; flex-direction: column; gap: 4px; }
.rv-audio-label { font-size: 12px; color: var(--rv-muted); }
.rv-audio-row audio { width: 100%; }
.rv-file-group { padding: 8px 10px; border: 1px solid var(--rv-border); border-radius: 8px; }
.rv-file-group > summary { cursor: pointer; font-size: 12px; font-weight: 600; color: var(--rv-muted); }
.rv-file-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 4px 0; border-top: 1px solid var(--rv-border); font-size: 12px; }
.rv-file-row:first-child { border-top: none; }
.rv-file-name { flex: 1; min-width: 0; word-break: break-all; }
.rv-file-size { flex: 0 0 auto; color: var(--rv-muted); font-variant-numeric: tabular-nums; }
.rv-kv { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 4px 10px; font-size: 12px; }
.rv-kv-key { color: var(--rv-muted); white-space: nowrap; }
.rv-kv-val { word-break: break-word; }
.rv-unit { display: flex; flex-direction: column; gap: 6px; padding: 10px; border: 1px solid var(--rv-border); border-radius: 10px; }
.rv-prompt { margin: 0; padding: 10px; max-height: 260px; overflow: auto; border-radius: 8px; background: var(--rv-surface-2); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; }
@media (max-width: 900px) {
  .rv-app { flex-direction: column; }
  .rv-side { width: 100%; flex: 0 0 auto; max-height: 42vh; border-right: none; border-bottom: 1px solid var(--rv-border); }
  .rv-main-scroll { padding: 14px; }
  .rv-notice { margin: 10px 14px 0; }
  .rv-shot-body { grid-template-columns: 1fr; }
  .rv-swap-row, .rv-swap-row-custom, .rv-adapt-row { grid-template-columns: 1fr; }
}
`

    const CAPSULE_STYLES = `
.rc-app .rc-main { gap: 14px; }
.rc-mode-switch { display: flex; gap: 4px; margin: 0 12px 10px; padding: 3px; border: 1px solid var(--rv-border); border-radius: 10px; background: var(--rv-surface-2); }
.rc-mode-btn { flex: 1; display: flex; align-items: center; justify-content: center; gap: 5px; min-width: 0; padding: 5px 8px; border: 1px solid transparent; border-radius: 7px; background: transparent; color: var(--rv-muted); font-size: 12px; cursor: pointer; white-space: nowrap; }
.rc-mode-btn:hover { color: var(--rv-text); }
.rc-mode-btn.is-active { background: var(--rv-surface); color: var(--rv-text); border-color: var(--rv-border); font-weight: 650; }
.rc-mode-btn svg { flex: 0 0 auto; }
.rc-nav { display: flex; flex-direction: column; gap: 4px; margin-bottom: 12px; }
.rc-navbtn { display: flex; align-items: center; gap: 8px; width: 100%; padding: 8px 10px; border: 1px solid transparent; border-radius: 8px; background: transparent; color: var(--rv-muted); font-size: 13px; text-align: left; cursor: pointer; }
.rc-navbtn:hover { background: var(--rv-surface-2); color: var(--rv-text); }
.rc-navbtn.is-active { background: color-mix(in srgb, var(--rv-brand) 10%, transparent); color: var(--rv-text); border-color: color-mix(in srgb, var(--rv-brand) 28%, var(--rv-border)); font-weight: 650; }
.rc-brand-mark { background: color-mix(in srgb, var(--rv-brand) 14%, var(--rv-surface-2)); color: var(--rv-brand); }
.rc-side-note { margin: 8px 2px 0; }
.rc-textarea { resize: vertical; min-height: 80px; font-family: inherit; line-height: 1.5; }
.rc-check-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 8px 12px; }
.rc-action-grid { display: flex; flex-wrap: wrap; gap: 8px; }
.rc-job-list { display: flex; flex-direction: column; gap: 6px; max-height: 380px; overflow: auto; }
.rc-job-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; padding: 8px 10px; border: 1px solid var(--rv-border); border-radius: 8px; background: var(--rv-surface); color: var(--rv-text); font-size: 12px; text-align: left; cursor: pointer; }
.rc-job-row:hover { background: var(--rv-surface-2); }
.rc-job-row.is-active { background: color-mix(in srgb, var(--rv-brand) 9%, transparent); border-color: color-mix(in srgb, var(--rv-brand) 30%, var(--rv-border)); }
.rc-job-row-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.rc-job-chevron { flex: 0 0 auto; color: var(--rv-muted); transition: transform .15s ease; }
.rc-job-item.is-expanded > .rc-job-row { border-bottom-left-radius: 0; border-bottom-right-radius: 0; }
.rc-job-item.is-expanded > .rc-job-row .rc-job-chevron { transform: rotate(90deg); }
.rc-job-body { margin-top: -1px; padding: 10px; border: 1px solid var(--rv-border); border-top-color: color-mix(in srgb, var(--rv-brand) 30%, var(--rv-border)); border-radius: 0 0 8px 8px; background: var(--rv-surface); }
.rc-job-inline { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.rc-job-inline-actions { justify-content: flex-end; }
.rc-job-inline-id { margin-right: auto; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.rc-job-inline-requirements { white-space: pre-wrap; word-break: break-word; }
.rc-job-log-wrap { position: relative; min-width: 0; }
.rc-job-log-wrap > .rv-log { padding-right: 38px; }
.rc-job-copy { position: absolute; top: 6px; right: 6px; z-index: 1; display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; padding: 0; border: 1px solid var(--rv-border-strong); border-radius: 7px; background: var(--rv-surface); color: var(--rv-muted); cursor: pointer; }
.rc-job-copy:hover:not(:disabled) { color: var(--rv-text); background: var(--rv-surface-2); }
.rc-job-copy:disabled { opacity: .35; cursor: not-allowed; }
.rc-job-copy.is-copied { color: var(--rv-success); border-color: color-mix(in srgb, var(--rv-success) 35%, var(--rv-border)); }
.rc-job-log-line { color: var(--rv-text); }
.rc-job-log-line.is-error { color: var(--rv-error); }
.rc-job-log-empty { color: var(--rv-muted); }
.rc-job-title { word-break: break-word; }
.rc-job-log { max-height: 340px; }
.rc-doc { max-height: 440px; }
.rc-preview-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 8px; }
.rc-preview-thumb { display: block; overflow: hidden; border: 1px solid var(--rv-border); border-radius: 8px; background: #000; }
.rc-preview-thumb img { display: block; width: 100%; height: 100px; object-fit: cover; }
.rc-recipe-layout { display: grid; grid-template-columns: minmax(220px, 300px) minmax(0, 1fr); gap: 12px; align-items: start; }
.rc-recipe-item { display: flex; flex-direction: column; gap: 4px; width: 100%; padding: 10px; border: 1px solid var(--rv-border); border-radius: 8px; background: var(--rv-surface); color: var(--rv-text); text-align: left; cursor: pointer; font-size: 12px; }
.rc-recipe-item:hover { background: var(--rv-surface-2); }
.rc-recipe-item.is-active { background: color-mix(in srgb, var(--rv-brand) 9%, transparent); border-color: color-mix(in srgb, var(--rv-brand) 30%, var(--rv-border)); }
.rc-recipe-name { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; }
.rc-recipe-summary { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.rc-recipe-title { font-size: 14px; }
.rc-config-field { display: flex; flex-direction: column; gap: 4px; }
.rc-config-field .rv-check { font-size: 11px; }
@media (max-width: 900px) {
  .rc-recipe-layout { grid-template-columns: 1fr; }
  .rc-action-grid { flex-direction: column; align-items: stretch; }
}
`

    return { inject: ['slots', 'locale'], apply }
  },
})
