// ---------------------------------------------------------------------------
// VLM configuration stored by the web panel.
//
// The panel writes the same environment variables the CLI reads into
// $DSH_HOME/rea-video/vlm.env with mode 600. The file is passed to the CLI as
// --env-file. Supported protocols:
//   openai            OpenAI-compatible Chat Completions (most providers)
//   openai-responses  OpenAI Responses API (frames only)
//   anthropic         Anthropic Messages API (frames only)
//   gemini            Google Gemini native API (video + frames)
//   azure             Azure OpenAI (api-key + api-version)
//   ollama            local Ollama / OpenAI-compatible without a key
// Keys are never returned to the browser: the API exposes only whether a key
// is set.
// ---------------------------------------------------------------------------
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pluginDataDir } from './env.js'

/** Error raised for invalid VLM configuration input. */
export class VlmConfigError extends Error {
  constructor(code, detail) {
    super(detail)
    this.name = 'VlmConfigError'
    this.code = code
    this.detail = detail
  }
}

export const VLM_PROTOCOLS = ['openai', 'openai-responses', 'anthropic', 'gemini', 'azure', 'ollama']

const VLM_KEYS = [
  'REA_VLM_PROTOCOL', 'REA_VLM_PROVIDER', 'REA_VLM_BASE_URL', 'REA_VLM_API_KEY', 'REA_VLM_MODEL',
  'REA_VLM_MEDIA', 'REA_VLM_REASONING_EFFORT', 'REA_VLM_API_VERSION',
  'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'REA_GEMINI_MODEL', 'REA_GEMINI_BASE_URL',
]
const PROTOCOL_NAMES = new Map([
  ['openai', 'openai'], ['openai-chat', 'openai'], ['chat', 'openai'], ['openai-compatible', 'openai'],
  ['openai-responses', 'openai-responses'], ['responses', 'openai-responses'],
  ['anthropic', 'anthropic'], ['claude', 'anthropic'],
  ['gemini', 'gemini'], ['google', 'gemini'],
  ['azure', 'azure'], ['azure-openai', 'azure'],
  ['ollama', 'ollama'], ['local', 'ollama'],
])
const DEFAULT_BASE = {
  openai: 'https://api.openai.com/v1',
  'openai-responses': 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  gemini: 'https://generativelanguage.googleapis.com',
  azure: '',
  ollama: 'http://localhost:11434/v1',
}
const GEMINI_DEFAULT_MODEL = 'gemini-3.7-flash'
const AZURE_DEFAULT_API_VERSION = '2024-10-21'

/** Path of the plugin-owned VLM env file. */
export function vlmEnvPath() {
  return join(pluginDataDir(), 'vlm.env')
}

function parseEnv(text) {
  const values = new Map()
  for (const raw of String(text || '').split(/\r?\n/)) {
    let line = raw.trim()
    if (!line || line.startsWith('#') || !line.includes('=')) continue
    if (line.startsWith('export ')) line = line.slice(7).trim()
    const equals = line.indexOf('=')
    const key = line.slice(0, equals).trim()
    let value = line.slice(equals + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    if (key) values.set(key, value)
  }
  return values
}

async function readFileEnv() {
  try {
    return parseEnv(await readFile(vlmEnvPath(), 'utf8'))
  } catch (error) {
    if (error && error.code === 'ENOENT') return new Map()
    throw error
  }
}

function envValue(key) {
  const value = process.env[key]
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function normalizeProtocol(raw) {
  const name = String(raw ?? '').trim().toLowerCase()
  return PROTOCOL_NAMES.get(name) || ''
}

function isLocalUrl(value) {
  try {
    const host = new URL(value).hostname.toLowerCase()
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]'
  } catch {
    return false
  }
}

/**
 * Report the current VLM configuration without returning any secret.
 * @returns `{ configured, source, file, protocol, provider, baseUrl, model, apiKeySet, keyRequired, media, reasoningEffort, apiVersion }`.
 */
export async function getVlmConfig() {
  const file = await readFileEnv()
  const pick = (key) => envValue(key) ?? file.get(key) ?? ''
  const rawProtocol = pick('REA_VLM_PROTOCOL')
  let protocol = normalizeProtocol(rawProtocol)
  if (!protocol) {
    const hasVlmEndpoint = Boolean(pick('REA_VLM_BASE_URL') && pick('REA_VLM_API_KEY') && pick('REA_VLM_MODEL'))
    protocol = (!hasVlmEndpoint && (pick('GEMINI_API_KEY') || pick('GOOGLE_API_KEY'))) ? 'gemini' : 'openai'
  }
  const provider = pick('REA_VLM_PROVIDER')
  const baseUrl = pick('REA_VLM_BASE_URL') || (protocol === 'gemini'
    ? (pick('REA_GEMINI_BASE_URL') || DEFAULT_BASE.gemini)
    : (DEFAULT_BASE[protocol] || ''))
  const apiKey = pick('REA_VLM_API_KEY') || (protocol === 'gemini' ? (pick('GEMINI_API_KEY') || pick('GOOGLE_API_KEY')) : '')
  const model = pick('REA_VLM_MODEL') || (protocol === 'gemini' ? (pick('REA_GEMINI_MODEL') || GEMINI_DEFAULT_MODEL) : '')
  const apiVersion = protocol === 'azure' ? (pick('REA_VLM_API_VERSION') || AZURE_DEFAULT_API_VERSION) : pick('REA_VLM_API_VERSION')
  let media = pick('REA_VLM_MEDIA') || (protocol === 'ollama' ? 'frames' : 'both')
  if (!['both', 'frames', 'video'].includes(media)) media = protocol === 'ollama' ? 'frames' : 'both'
  if (protocol === 'anthropic' || protocol === 'openai-responses') media = 'frames'
  const effort = pick('REA_VLM_REASONING_EFFORT')
  const reasoningEffort = ['low', 'medium', 'high'].includes(effort) ? effort : ''
  const local = isLocalUrl(baseUrl)
  const keyRequired = protocol !== 'ollama' && !local
  const configured = keyRequired ? Boolean(apiKey && baseUrl && model) : Boolean(baseUrl && model)
  const envHas = VLM_KEYS.some((key) => envValue(key) !== undefined)
  const fileHas = [...file.keys()].some((key) => VLM_KEYS.includes(key))
  return {
    configured,
    source: envHas ? 'env' : (fileHas ? 'file' : 'none'),
    file: vlmEnvPath(),
    protocol: protocol || 'openai',
    provider,
    baseUrl,
    model,
    apiKeySet: Boolean(apiKey),
    keyRequired,
    media,
    reasoningEffort,
    apiVersion,
  }
}

/**
 * Save a VLM configuration. Empty secret fields keep the stored key unless
 * `clearApiKey` is true. A non-empty new key always wins over a clear.
 * @param input - `{ provider?, protocol?, baseUrl, model, apiKey?, clearApiKey?, media?, reasoningEffort?, apiVersion? }`.
 * @returns the updated public configuration.
 */
export async function setVlmConfig(input = {}) {
  const values = await readFileEnv()
  const data = input && typeof input === 'object' ? input : {}
  const put = (key, value) => {
    const text = String(value ?? '').replace(/[\r\n"]/g, '').trim()
    if (text.length > 0) values.set(key, text)
    else values.delete(key)
  }
  const requested = String(data.protocol ?? '').trim()
  const protocol = normalizeProtocol(requested)
  if (!protocol) throw new VlmConfigError('invalid-vlm', `unsupported VLM protocol: ${requested || '(empty)'}`)

  const baseUrl = String(data.baseUrl ?? '').trim()
  if (!/^https?:\/\//i.test(baseUrl)) throw new VlmConfigError('invalid-vlm', 'base URL must start with http:// or https://')
  let model = String(data.model ?? '').trim()
  if (!model && protocol === 'gemini') model = GEMINI_DEFAULT_MODEL
  if (!model) throw new VlmConfigError('invalid-vlm', 'model is required')

  const provider = typeof data.provider === 'string' ? data.provider.trim().replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 60) : ''
  const keyGiven = typeof data.apiKey === 'string' && data.apiKey.trim().length > 0
  if (data.clearApiKey === true) {
    values.delete('REA_VLM_API_KEY')
    values.delete('GEMINI_API_KEY')
    values.delete('GOOGLE_API_KEY')
  }
  if (keyGiven) put('REA_VLM_API_KEY', data.apiKey)

  const effectiveKey = envValue('REA_VLM_API_KEY') || values.get('REA_VLM_API_KEY') || (protocol === 'gemini'
    ? (envValue('GEMINI_API_KEY') || envValue('GOOGLE_API_KEY') || values.get('GEMINI_API_KEY') || values.get('GOOGLE_API_KEY'))
    : '')
  const local = isLocalUrl(baseUrl)
  if (protocol !== 'ollama' && !local && !effectiveKey) {
    throw new VlmConfigError('invalid-vlm', 'this protocol needs an API key')
  }

  put('REA_VLM_PROTOCOL', protocol)
  put('REA_VLM_PROVIDER', provider)
  put('REA_VLM_BASE_URL', baseUrl)
  put('REA_VLM_MODEL', model)
  let media = String(data.media ?? '').trim().toLowerCase()
  if (protocol === 'anthropic' || protocol === 'openai-responses') media = 'frames'
  if (!['both', 'frames', 'video'].includes(media)) media = protocol === 'ollama' ? 'frames' : 'both'
  put('REA_VLM_MEDIA', media)
  const effort = String(data.reasoningEffort ?? '').trim().toLowerCase()
  put('REA_VLM_REASONING_EFFORT', ['low', 'medium', 'high'].includes(effort) ? effort : '')
  const apiVersion = String(data.apiVersion ?? '').trim()
  put('REA_VLM_API_VERSION', protocol === 'azure' ? (apiVersion || AZURE_DEFAULT_API_VERSION) : '')

  const path = vlmEnvPath()
  await mkdir(dirname(path), { recursive: true })
  const lines = [...values.entries()].map(([key, value]) => `${key}="${String(value).replace(/[\r\n"]/g, '')}"`)
  await writeFile(path, lines.length > 0 ? `${lines.join('\n')}\n` : '', { mode: 0o600 })
  await chmod(path, 0o600).catch(() => {})
  return getVlmConfig()
}

/** Remove the plugin-owned VLM env file. */
export async function clearVlmConfig() {
  await rm(vlmEnvPath(), { force: true })
  return getVlmConfig()
}
