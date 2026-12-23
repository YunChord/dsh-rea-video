// ---------------------------------------------------------------------------
// Capsule Cinema integration for dsh-rea-video.
//
// This module owns the vendored Capsule Cinema runtime, its managed Python
// environment, channel settings, catalog/package operations, job queue, and
// the bridge from rea-video outputs to reference-remake workflows. Capsule
// scripts are executed from $DSH_HOME/rea-video/capsule-cinema; user data
// (.env, output, packages, local channels, capsules) lives only in that
// managed directory.
// ---------------------------------------------------------------------------
import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, chmod, cp, mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, delimiter, dirname, join, relative, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import {
  capsulePython, capsuleRootDir, capsuleTemplateDir, capsuleVenv, dshHomeDir, pluginDataDir,
  resolveCli,
} from './env.js'
import { JobError } from './jobs.js'
import {
  CHANNEL_CATEGORIES, CONFIG_FIELDS, CONFIG_KEYS, CONFIG_KEY_MAP, defaultSelectorValue,
} from './channel-catalog.js'

export const CAPSULE_SNAPSHOT = Object.freeze({
  repo: 'https://github.com/JuneYaooo/capsule-cinema',
  commit: 'a828355027c4',
  version: '2.0.0',
})

export const MAX_PACKAGE_UPLOAD = 128 * 1024 * 1024
const LOG_TAIL_BYTES = 24000
const MAX_RESULT_TEXT = 180000
const MAX_LISTED_FILES = 500
const RUNTIME_SKIP = new Set([
  '.git', '.env', '.venv', '.pytest_cache', '.worktrees', 'node_modules', '__pycache__',
  'output', 'artifacts', 'reports', 'analysis_outputs', 'local-channels', 'local-capsules',
  'private-capsules', 'packages', 'tests',
])

// Keys editable from the web panel (protocol catalogue in channel-catalog.js).
export { CONFIG_FIELDS }

export function capsuleRuntimeDir() {
  return capsuleRootDir()
}
export function capsuleOutputDir() {
  return join(capsuleRuntimeDir(), 'output')
}
export function capsulePackagesDir() {
  return join(capsuleRuntimeDir(), 'packages')
}
export function capsuleUploadsDir() {
  return join(capsulePackagesDir(), 'uploads')
}
export function capsuleEnvFile() {
  return join(capsuleRuntimeDir(), '.env')
}
function capsuleJobsDir() {
  return join(pluginDataDir(), 'capsule-jobs')
}
function jobDir(id) {
  return join(capsuleJobsDir(), id)
}
function jobMetaPath(id) {
  return join(jobDir(id), 'meta.json')
}
function jobLogPath(id) {
  return join(jobDir(id), 'log.txt')
}
function validJobId(id) {
  return typeof id === 'string' && /^[0-9a-fA-F-]{8,64}$/.test(id)
}
function validCapsuleName(name) {
  return typeof name === 'string' && /^[A-Za-z0-9_.-]{1,100}$/.test(name)
}
function normalizeEngineName(name) {
  return String(name || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '')
}

async function pathExists(path) {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}
async function isExecutable(path) {
  try {
    await access(path, process.platform === 'win32' ? constants.F_OK : constants.X_OK)
    const info = await stat(path)
    return info.isFile()
  } catch {
    return false
  }
}

function expandHomePath(value) {
  const text = String(value ?? '').trim()
  if (text === '~') return homedir()
  if (text.startsWith('~/') || text.startsWith('~\\')) return join(homedir(), text.slice(2))
  return text
}
async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch {
    return undefined
  }
}
async function readText(path) {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return ''
  }
}

function parseEnvText(text) {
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

async function readCapsuleEnvFile() {
  try {
    return parseEnvText(await readFile(capsuleEnvFile(), 'utf8'))
  } catch (error) {
    if (error && error.code === 'ENOENT') return new Map()
    throw error
  }
}

async function updateCapsuleEnvFile(updates) {
  if (updates.size === 0) return
  let existing = ''
  try {
    existing = await readFile(capsuleEnvFile(), 'utf8')
  } catch (error) {
    if (!error || error.code !== 'ENOENT') throw error
  }
  const seen = new Set()
  const output = []
  const encode = (value) => String(value).replace(/[\r\n"]/g, '')
  for (const rawLine of existing.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(rawLine)
    if (match && updates.has(match[1])) {
      const key = match[1]
      if (seen.has(key)) continue
      seen.add(key)
      const value = updates.get(key)
      if (value === null) continue
      output.push(`${key}="${encode(value)}"`)
    } else {
      output.push(rawLine)
    }
  }
  for (const [key, value] of updates) {
    if (seen.has(key) || value === null) continue
    output.push(`${key}="${encode(value)}"`)
  }
  await mkdir(dirname(capsuleEnvFile()), { recursive: true })
  const text = output.join('\n').replace(/\n+$/, '')
  await writeFile(capsuleEnvFile(), text.length > 0 ? `${text}\n` : '', { mode: 0o600 })
  await chmod(capsuleEnvFile(), 0o600).catch(() => {})
}

function envValue(key) {
  const value = process.env[key]
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

/**
 * Read the public channel configuration without secrets.
 */
export async function getCapsuleConfig() {
  const file = await readCapsuleEnvFile()
  const pick = (key) => envValue(key) ?? file.get(key) ?? ''
  const recordFor = (field) => {
    const fromEnv = envValue(field.key)
    const fromFile = file.get(field.key)
    const hasEnv = fromEnv !== undefined
    const hasFile = typeof fromFile === 'string' && fromFile.trim().length > 0
    return {
      key: field.key,
      group: field.group,
      protocol: field.protocol,
      secret: field.secret === true,
      hasValue: hasEnv || hasFile,
      source: hasEnv ? 'env' : (hasFile ? 'file' : 'none'),
      value: field.secret === true ? undefined : (hasEnv ? fromEnv : (hasFile ? fromFile : '')),
    }
  }
  const groups = new Map()
  for (const field of CONFIG_FIELDS) {
    const record = recordFor(field)
    if (!groups.has(field.group)) groups.set(field.group, [])
    groups.get(field.group).push(record)
  }
  const categories = CHANNEL_CATEGORIES.map((category) => {
    let selector = null
    if (category.selector) {
      const key = category.selector.key
      const fromEnv = envValue(key)
      const fromFile = file.get(key)
      const hasEnv = fromEnv !== undefined
      const hasFile = typeof fromFile === 'string' && fromFile.trim().length > 0
      selector = {
        key,
        secret: false,
        hasValue: hasEnv || hasFile,
        source: hasEnv ? 'env' : (hasFile ? 'file' : 'none'),
        value: hasEnv ? fromEnv : (hasFile ? fromFile : defaultSelectorValue(category, pick)),
        options: category.selector.options,
      }
    }
    return {
      id: category.id,
      selector,
      protocols: category.protocols.map((protocol) => ({
        id: protocol.id,
        labelKey: protocol.labelKey,
        presets: protocol.presets || [],
        fields: protocol.fields.map((key) => recordFor(CONFIG_KEY_MAP.get(key) || { key, group: category.id })),
      })),
    }
  })
  const configuredKeys = new Set(
    [...groups.values()].flat().filter((field) => field.hasValue).map((field) => field.key),
  )
  return {
    path: capsuleEnvFile(),
    fileExists: await pathExists(capsuleEnvFile()),
    groups: [...groups.entries()].map(([id, fields]) => ({ id, fields })),
    categories,
    configuredCount: configuredKeys.size,
  }
}

/**
 * Save channel configuration. Non-secret fields with empty values are removed;
 * secret fields with empty values are kept unless listed in `clear`.
 */
export async function setCapsuleConfig(input = {}) {
  const data = input && typeof input === 'object' ? input : {}
  const updates = new Map()
  const clear = Array.isArray(data.clear) ? data.clear : []
  for (const key of clear) {
    if (CONFIG_KEYS.has(String(key))) updates.set(String(key), null)
  }
  const values = data.values && typeof data.values === 'object' ? data.values : {}
  for (const [key, raw] of Object.entries(values)) {
    if (!CONFIG_KEYS.has(key)) continue
    const field = CONFIG_KEY_MAP.get(key)
    const text = String(raw ?? '').trim()
    if (text.length > 0) {
      updates.set(key, text)
    } else if (field && field.secret !== true) {
      updates.set(key, null)
    } else if (updates.has(key) && updates.get(key) !== null) {
      // explicit clear was already applied; an empty secret keeps that clear
    }
  }
  // Materialize a default selector when it was never set, so the runtime sees
  // the same default protocol / engine the panel shows (inferred from newly
  // configured provider credentials when possible).
  const currentFile = await readCapsuleEnvFile()
  const merged = new Map(currentFile)
  for (const [key, value] of updates) {
    if (value === null) merged.delete(key)
    else merged.set(key, value)
  }
  const effectiveEnv = (key) => envValue(key) ?? merged.get(key) ?? ''
  for (const category of CHANNEL_CATEGORIES) {
    if (!category.selector) continue
    const key = category.selector.key
    if (envValue(key) || updates.has(key)) continue
    const current = merged.get(key)
    if (typeof current === 'string' && current.trim().length > 0) continue
    const value = defaultSelectorValue(category, effectiveEnv)
    // Only materialize a non-default inference; the runtime already knows the
    // built-in default, and writing it would pin later credential changes.
    if (value && value !== category.selector.default) updates.set(key, value)
  }
  await ensureRuntime()
  await updateCapsuleEnvFile(updates)
  invalidateStatus()
  return getCapsuleConfig()
}

async function readEnvRegistryKeys() {
  const file = await readFile(join(capsuleRuntimeDir(), 'lib', 'config', 'env_registry.json'), 'utf8').catch(() => '')
  if (!file) return []
  try {
    const data = JSON.parse(file)
    return Array.isArray(data?.env) ? data.env.map((item) => item?.key).filter((key) => typeof key === 'string') : []
  } catch {
    return []
  }
}

/**
 * Build a child environment for Capsule Cinema scripts. Only allow-listed
 * capsule settings from the Host environment and the runtime's own .env are
 * passed; unrelated DSH secrets are not inherited.
 */
async function childEnv(settings = {}, { extra = {} } = {}) {
  const allowed = new Set([...CONFIG_KEYS, ...(await readEnvRegistryKeys())])
  const env = {}
  const baseKeys = ['PATH', 'Path', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE',
    'TMPDIR', 'TEMP', 'TMP', 'SYSTEMROOT', 'SystemRoot', 'COMSPEC', 'PATHEXT', 'APPDATA', 'LOCALAPPDATA',
    'PROGRAMFILES', 'PROGRAMFILES(X86)', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'WINDIR',
    'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'UV_INDEX_URL', 'UV_DEFAULT_INDEX',
    'PIP_INDEX_URL', 'PIP_EXTRA_INDEX_URL', 'UV_HTTP_TIMEOUT']
  for (const key of baseKeys) {
    if (typeof process.env[key] === 'string') env[key] = process.env[key]
  }
  for (const key of allowed) {
    if (typeof process.env[key] === 'string' && process.env[key].trim().length > 0) env[key] = process.env[key]
  }
  const file = await readCapsuleEnvFile()
  for (const [key, value] of file) {
    if (env[key] === undefined) env[key] = value
  }
  const pathParts = []
  if (typeof env.PATH === 'string') pathParts.push(env.PATH)
  const cli = resolveCli(settings)
  if (cli) pathParts.unshift(dirname(cli))
  const jimengBin = typeof env.JIMENG_CANVAS_BIN === 'string' ? env.JIMENG_CANVAS_BIN.trim() : ''
  if (jimengBin) pathParts.unshift(dirname(expandHomePath(jimengBin)))
  // GUI-launched apps often lack ~/.local/bin on PATH; the official
  // dreamina-canvas installer places the binary there.
  pathParts.push(join(homedir(), '.local', 'bin'), join(homedir(), 'bin'))
  pathParts.unshift(dirname(capsulePython()))
  env.PATH = pathParts.filter(Boolean).join(delimiter)
  env.PYTHONPATH = join(capsuleRuntimeDir(), 'lib')
  env.DSH_CAPSULE_CINEMA_ROOT = capsuleRuntimeDir()
  env.DSH_REA_VIDEO_HOME = pluginDataDir()
  if (cli) env.DSH_REA_VIDEO_CLI = cli
  Object.assign(env, extra)
  return env
}

// ---------------------------------------------------------------------------
// Runtime installation and health
// ---------------------------------------------------------------------------
let runtimePromise = null
let statusCache = { at: 0, value: null }

function invalidateStatus() {
  statusCache = { at: 0, value: null }
}

async function runtimeExists() {
  return (await pathExists(join(capsuleRuntimeDir(), '.runtime-ready')))
    && (await pathExists(join(capsuleRuntimeDir(), 'scripts', 'capsule.py')))
    && (await pathExists(join(capsuleRuntimeDir(), 'lib', 'requirements.txt')))
}

async function copyRuntimeTemplate() {
  const template = capsuleTemplateDir()
  if (!(await pathExists(join(template, 'scripts', 'capsule.py')))) {
    throw new JobError('capsule-template-missing', `Capsule Cinema template is missing at ${template}`)
  }
  const target = capsuleRuntimeDir()
  await mkdir(target, { recursive: true })
  await rm(join(target, '.runtime-ready'), { force: true })
  await cp(template, target, {
    recursive: true,
    force: true,
    filter: (source) => {
      const rel = relative(template, source)
      if (!rel) return true
      return !rel.split(sep).some((part) => RUNTIME_SKIP.has(part))
    },
  })
  const bundledSkill = join(template, 'skills', 'capsule-cinema', 'SKILL.md')
  if (await pathExists(bundledSkill)) {
    await cp(bundledSkill, join(target, 'SKILL.md'), { force: true })
  }
  await mkdir(capsuleOutputDir(), { recursive: true })
  await mkdir(capsulePackagesDir(), { recursive: true })
  await mkdir(capsuleUploadsDir(), { recursive: true })
  await mkdir(join(target, 'local-channels'), { recursive: true })
  await writeFile(join(target, '.runtime-ready'), `${new Date().toISOString()}\n`, 'utf8')
  invalidateStatus()
}

async function ensureRuntime({ force = false } = {}) {
  if (!force && (await runtimeExists()) && !runtimePromise) return { created: false, runtime: capsuleRuntimeDir() }
  if (runtimePromise && !force) return runtimePromise
  const run = (async () => {
    const existed = await runtimeExists()
    if (force && existed && await pathExists(join(capsuleRuntimeDir(), 'capsules'))) {
      const backupRoot = join(capsuleRuntimeDir(), 'backups')
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      await mkdir(backupRoot, { recursive: true })
      await cp(join(capsuleRuntimeDir(), 'capsules'), join(backupRoot, `capsules-${stamp}`), { recursive: true, force: true })
    }
    await copyRuntimeTemplate()
    return { created: !existed, updated: force, runtime: capsuleRuntimeDir() }
  })()
  if (force) return run
  runtimePromise = run.finally(() => { runtimePromise = null })
  return runtimePromise
}

async function readSnapshot() {
  const file = await readFile(join(capsuleRuntimeDir(), 'SNAPSHOT.json'), 'utf8').catch(() => '')
  if (file) {
    try {
      return JSON.parse(file)
    } catch {
      // fall through
    }
  }
  return { ...CAPSULE_SNAPSHOT }
}

async function runCapture(command, args, { cwd, env, timeoutMs = 15000, maxBuffer = 4 * 1024 * 1024 } = {}) {
  return new Promise((resolvePromise) => {
    let child
    try {
      child = spawn(command, args, { cwd, env: env ?? process.env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    } catch (error) {
      resolvePromise({ code: -1, signal: null, stdout: '', stderr: String(error?.message ?? error) })
      return
    }
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = timeoutMs > 0 ? setTimeout(() => {
      try { child.kill('SIGTERM') } catch { /* ignore */ }
      setTimeout(() => { try { child.kill('SIGKILL') } catch { /* ignore */ } }, 3000).unref?.()
    }, timeoutMs) : null
    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString('utf8')
      if (stdout.length > maxBuffer) stdout = stdout.slice(-maxBuffer)
    })
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString('utf8')
      if (stderr.length > maxBuffer) stderr = stderr.slice(-maxBuffer)
    })
    const finish = (value) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolvePromise(value)
    }
    child.on('error', (error) => finish({ code: -1, signal: null, stdout, stderr: `${stderr}${String(error?.message ?? error)}` }))
    child.on('close', (code, signal) => finish({ code, signal, stdout, stderr }))
  })
}

function parseVersionParts(version) {
  return String(version || '').split('.').map((part) => Number(part) || 0)
}
function pythonSufficient(version) {
  const [major = 0, minor = 0] = parseVersionParts(version)
  return major > 3 || (major === 3 && minor >= 12)
}

async function findSystemPython(configured) {
  const candidates = []
  if (typeof configured === 'string' && configured.trim().length > 0) candidates.push(configured.trim())
  for (const name of ['python3.12', 'python3.13', 'python3.14', 'python3']) {
    if (!candidates.includes(name)) candidates.push(name)
  }
  const seen = new Set()
  for (const candidate of candidates) {
    if (seen.has(candidate)) continue
    seen.add(candidate)
    const result = await runCapture(candidate, ['-c', 'import json,sys; print(json.dumps({"version": ".".join(map(str, sys.version_info[:3])), "executable": sys.executable}))'], { timeoutMs: 8000 })
    if (result.code !== 0) continue
    const data = extractLastJson(result.stdout)
    if (!data || !data.version || !pythonSufficient(data.version)) continue
    return { command: candidate, path: data.executable || candidate, version: data.version }
  }
  return null
}

function extractLastJson(text) {
  const value = String(text ?? '').trim()
  if (!value) return null
  try {
    const parsed = JSON.parse(value)
    if (parsed && typeof parsed === 'object') return parsed
  } catch {
    // try embedded object below
  }
  const lines = value.split(/\r?\n/).reverse()
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) continue
    try {
      const parsed = JSON.parse(trimmed)
      if (parsed && typeof parsed === 'object') return parsed
    } catch {
      // keep looking
    }
  }
  let index = value.lastIndexOf('\n{')
  let attempts = 0
  while (index !== -1 && attempts < 6) {
    const candidate = value.slice(index + 1).trim()
    try {
      const parsed = JSON.parse(candidate)
      if (parsed && typeof parsed === 'object') return parsed
    } catch {
      // try an earlier object
    }
    index = value.lastIndexOf('\n{', index - 1)
    attempts += 1
  }
  return null
}

async function readLogTail(id) {
  try {
    const info = await stat(jobLogPath(id))
    const start = Math.max(0, info.size - LOG_TAIL_BYTES)
    const handle = await open(jobLogPath(id), 'r')
    try {
      const buffer = Buffer.alloc(Math.max(0, info.size - start))
      if (buffer.length > 0) await handle.read(buffer, 0, buffer.length, start)
      return buffer.toString('utf8')
    } finally {
      await handle.close()
    }
  } catch {
    return ''
  }
}

async function runQuickstart(python, settings) {
  if (!(await isExecutable(python))) return { ok: false, error: 'Capsule Cinema Python environment is not installed yet.' }
  const result = await runCapture(python, ['scripts/quickstart.py', '--json'], {
    cwd: capsuleRuntimeDir(), env: await childEnv(settings), timeoutMs: 30000,
  })
  const report = extractLastJson(result.stdout)
  if (result.code !== 0 || !report) {
    return { ok: false, error: (result.stderr || result.stdout || `quickstart exited ${result.code}`).trim().slice(-800), report: report || null }
  }
  return { ok: true, report }
}

async function runtimeStatus(settings = {}) {
  if (statusCache.value && Date.now() - statusCache.at < 5000) return statusCache.value
  const templateRoot = capsuleTemplateDir()
  let runtimeError = null
  try {
    await ensureRuntime()
  } catch (error) {
    runtimeError = String(error?.detail ?? error?.message ?? error)
  }
  const initialized = await runtimeExists()
  const pythonPath = capsulePython()
  const venvExists = await isExecutable(pythonPath)
  const quick = initialized && venvExists ? await runQuickstart(pythonPath, settings) : null
  const report = quick?.ok ? quick.report : null
  const pythonVersion = report?.runtime?.python || null
  const missing = report?.runtime?.missing_python_packages || []
  const depsReady = Boolean(initialized && venvExists && report && report.runtime?.python_ok && missing.length === 0 && !report.runtime?.registry_error)
  const systemPython = await findSystemPython(settings.capsulePythonPath)
  const ffmpeg = (await runCapture('ffmpeg', ['-version'], { timeoutMs: 8000 })).code === 0
  const ffprobe = (await runCapture('ffprobe', ['-version'], { timeoutMs: 8000 })).code === 0
  const cli = resolveCli(settings)
  const snapshot = await readSnapshot()
  const result = {
    runtime: {
      root: capsuleRuntimeDir(),
      templateRoot,
      initialized,
      version: snapshot.version || CAPSULE_SNAPSHOT.version,
      commit: snapshot.commit || CAPSULE_SNAPSHOT.commit,
      repo: snapshot.repo || CAPSULE_SNAPSHOT.repo,
      envPath: capsuleEnvFile(),
      outputDir: capsuleOutputDir(),
      packagesDir: capsulePackagesDir(),
      error: runtimeError,
      snapshot,
    },
    python: {
      venv: capsuleVenv(),
      executable: pythonPath,
      venvExists,
      version: pythonVersion || (venvExists ? null : null),
      ok: Boolean(report?.runtime?.python_ok) || false,
      missingPackages: missing,
      depsReady,
      quickstart: quick ? { ok: quick.ok, error: quick.error || null, report: quick.report || null } : null,
      error: quick && !quick.ok ? quick.error : null,
    },
    systemPython,
    ffmpeg: Boolean(ffmpeg && ffprobe),
    ffmpegVersion: null,
    reaVideo: { available: Boolean(cli), path: cli || null },
    ready: Boolean(initialized && depsReady && ffmpeg && ffprobe),
    browser: Boolean(report?.runtime?.browser_detected),
  }
  statusCache = { at: Date.now(), value: result }
  return result
}

function deepFindValue(value, keys) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of keys) {
      const found = value[key]
      if (found !== undefined && found !== null && found !== '') return found
    }
    for (const item of Object.values(value)) {
      const found = deepFindValue(item, keys)
      if (found !== undefined && found !== null && found !== '') return found
    }
  } else if (Array.isArray(value)) {
    for (const item of value) {
      const found = deepFindValue(item, keys)
      if (found !== undefined && found !== null && found !== '') return found
    }
  }
  return undefined
}

function displayValue(value) {
  if (value === undefined || value === null || value === '') return null
  if (typeof value === 'object') return JSON.stringify(value).slice(0, 300)
  return String(value)
}

function deepFindScalar(value, keys) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of keys) {
      const found = value[key]
      if (typeof found === 'string' || typeof found === 'number' || typeof found === 'boolean') return found
    }
    for (const item of Object.values(value)) {
      const found = deepFindScalar(item, keys)
      if (found !== undefined && found !== null && found !== '') return found
    }
  } else if (Array.isArray(value)) {
    for (const item of value) {
      const found = deepFindScalar(item, keys)
      if (found !== undefined && found !== null && found !== '') return found
    }
  }
  return undefined
}

async function findJimengBinary() {
  const file = await readCapsuleEnvFile()
  const configured = String(envValue('JIMENG_CANVAS_BIN') ?? file.get('JIMENG_CANVAS_BIN') ?? '').trim()
  if (configured) {
    const path = expandHomePath(configured)
    if (await isExecutable(path)) return { path, configured: path, error: null }
    return { path: null, configured: path, error: `JIMENG_CANVAS_BIN 指向的文件不存在：${path}` }
  }
  const names = process.platform === 'win32'
    ? ['dreamina-canvas.exe', 'dreamina-canvas.cmd', 'dreamina-canvas']
    : ['dreamina-canvas']
  const dirs = []
  for (const part of String(process.env.PATH || '').split(delimiter)) {
    if (part) dirs.push(part)
  }
  dirs.push(join(homedir(), '.local', 'bin'), join(homedir(), 'bin'))
  const seen = new Set()
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = join(dir, name)
      if (seen.has(candidate)) continue
      seen.add(candidate)
      if (await isExecutable(candidate)) return { path: candidate, configured: null, error: null }
    }
  }
  return { path: null, configured: null, error: null }
}

/**
 * Read-only probe of the 即梦画布 CLI: binary, version, login, account, space
 * and the current CLI canvas. It never switches space/canvas or spends credits.
 */
async function jimengCanvasStatus(settings = {}) {
  const file = await readCapsuleEnvFile()
  const pick = (key) => envValue(key) ?? file.get(key) ?? ''
  const configuredProjectId = String(pick('JIMENG_CANVAS_PROJECT_ID') || '').trim()
  const canvasState = await readJson(join(capsuleRuntimeDir(), 'state', 'jimeng-canvas', 'canvas.json'))
  const dedicatedCanvasId = canvasState && typeof canvasState.projectId === 'string' ? canvasState.projectId : null
  const dedicatedCanvasUrl = canvasState && typeof canvasState.webUrl === 'string' ? canvasState.webUrl : null
  const found = await findJimengBinary()
  const result = {
    available: false,
    path: found.path || null,
    version: null,
    loggedIn: null,
    account: null,
    credits: null,
    space: null,
    cliCanvasId: null,
    cliCanvasUrl: null,
    configuredProjectId: configuredProjectId || null,
    dedicatedCanvasId,
    dedicatedCanvasUrl,
    error: found.error || null,
  }
  if (!found.path) return result
  result.available = true
  const env = await childEnv(settings)
  const run = (args, timeoutMs = 10000) => runCapture(
    found.path,
    ['--format', 'json', '--non-interactive', ...args],
    { env, timeoutMs },
  )
  const versionRun = await run(['version'], 8000)
  const versionPayload = extractLastJson(versionRun.stdout) || extractLastJson(versionRun.stderr) || {}
  const versionData = versionPayload && typeof versionPayload === 'object' && versionPayload.data
    ? versionPayload.data
    : versionPayload
  result.version = displayValue(deepFindValue(versionData, ['version', 'cliVersion', 'release']))

  const authRun = await run(['auth', 'account'], 10000)
  if (authRun.code === 0) {
    result.loggedIn = true
    const authPayload = extractLastJson(authRun.stdout) || extractLastJson(authRun.stderr) || {}
    const authData = authPayload && typeof authPayload === 'object' && authPayload.data
      ? authPayload.data
      : authPayload
    result.account = displayValue(deepFindScalar(authData, [
      'nickname', 'nickName', 'userName', 'accountName', 'email', 'name', 'mobile',
    ]))
    result.credits = displayValue(deepFindScalar(authData, [
      'availableCredits', 'remainingCredits', 'creditBalance', 'credits', 'balance',
    ]))
  } else if (authRun.code === 11) {
    result.loggedIn = false
  } else {
    const payload = extractLastJson(authRun.stderr) || extractLastJson(authRun.stdout)
    const message = payload?.error?.message || authRun.stderr || authRun.stdout || `auth account exited ${authRun.code}`
    result.error = String(message).trim().slice(0, 600)
  }

  const spaceRun = await run(['space', 'current'], 10000)
  if (spaceRun.code === 0) {
    const payload = extractLastJson(spaceRun.stdout) || extractLastJson(spaceRun.stderr) || {}
    const data = payload && typeof payload === 'object' && payload.data ? payload.data : payload
    const currentSpace = data?.currentSpace || data?.space || null
    if (currentSpace && typeof currentSpace === 'object') {
      result.space = displayValue(
        currentSpace.name || currentSpace.spaceName || currentSpace.title || currentSpace.spaceId || currentSpace.id,
      )
    } else if (typeof currentSpace === 'string') {
      result.space = currentSpace
    }
    const currentCanvas = data?.currentCanvas || data?.canvas || null
    const canvas = currentCanvas && typeof currentCanvas === 'object'
      ? (currentCanvas.canvas || currentCanvas)
      : null
    if (canvas && typeof canvas === 'object') {
      if (typeof canvas.projectId === 'string') result.cliCanvasId = canvas.projectId
      else if (typeof canvas.canvasId === 'string') result.cliCanvasId = canvas.canvasId
      if (typeof canvas.webUrl === 'string') result.cliCanvasUrl = canvas.webUrl
    }
  }
  return result
}

function parseBoundedInt(value, min, max, fallback = 0) {
  if (value === undefined || value === null || value === '') return fallback
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.max(min, Math.min(max, Math.round(number)))
}

function parseBool(value, fallback = false) {
  if (value === true || value === 'true' || value === '1' || value === 1) return true
  if (value === false || value === 'false' || value === '0' || value === 0) return false
  return fallback
}

// ---------------------------------------------------------------------------
// Catalog, packages and configuration helpers
// ---------------------------------------------------------------------------
async function pythonOrThrow() {
  await ensureRuntime()
  const python = capsulePython()
  if (!(await isExecutable(python))) {
    throw new JobError('capsule-python-missing', 'Capsule Cinema Python environment is not installed yet. Install dependencies from the environment panel first.')
  }
  return python
}

async function runCapsuleCapture(settings, args, { timeoutMs = 60000, maxLength = 4 * 1024 * 1024 } = {}) {
  const python = await pythonOrThrow()
  const result = await runCapture(python, args, {
    cwd: capsuleRuntimeDir(),
    env: await childEnv(settings),
    timeoutMs,
    maxBuffer: maxLength,
  })
  return result
}

function textTail(result) {
  return (result.stderr || result.stdout || '').trim().slice(-2000)
}

export async function listCapsules(settings = {}) {
  await ensureRuntime()
  const result = await runCapsuleCapture(settings, ['scripts/capsule.py', 'list'], { timeoutMs: 30000 })
  const envelope = extractLastJson(result.stdout)
  if (!envelope || envelope.ok === false) {
    throw new JobError('capsule-catalog-unavailable', textTail(result) || 'could not list capsules')
  }
  return envelope.data || envelope
}

export async function showCapsule(settings, name) {
  if (!validCapsuleName(name)) throw new JobError('invalid-request', 'invalid capsule name')
  await ensureRuntime()
  const result = await runCapsuleCapture(settings, ['scripts/capsule.py', 'show', name], { timeoutMs: 30000 })
  const envelope = extractLastJson(result.stdout)
  if (!envelope || envelope.ok === false) {
    throw new JobError('capsule-not-found', textTail(result) || `capsule not found: ${name}`)
  }
  const capsule = envelope.data?.capsule || envelope.data || null
  const files = {}
  for (const file of ['CARD.md', 'index.md', 'capsule.yaml']) {
    const text = await readText(join(capsuleRuntimeDir(), 'capsules', `${name}.capsule`, file))
    if (text) files[file] = text.slice(0, 20000)
  }
  const docsDir = join(capsuleRuntimeDir(), 'capsules', `${name}.capsule`)
  const entries = await readdir(docsDir, { withFileTypes: true }).catch(() => [])
  const docs = []
  for (const entry of entries) {
    if (entry.isFile() && /\.(md|yaml|yml)$/i.test(entry.name)) {
      const text = await readText(join(docsDir, entry.name))
      if (text) docs.push({ name: entry.name, text: text.slice(0, 20000) })
    }
  }
  return { capsule, docs }
}

export async function packCapsule(settings, name) {
  if (!validCapsuleName(name)) throw new JobError('invalid-request', 'invalid capsule name')
  await ensureRuntime()
  const capsulePath = join(capsuleRuntimeDir(), 'capsules', `${name}.capsule`)
  if (!(await pathExists(capsulePath))) throw new JobError('capsule-not-found', `capsule not found: ${name}`)
  const outDir = capsulePackagesDir()
  await mkdir(outDir, { recursive: true })
  const result = await runCapsuleCapture(settings, ['scripts/capsule_package_pack.py', capsulePath, '--out', outDir, '--overwrite', '--json'], { timeoutMs: 120000 })
  const envelope = extractLastJson(result.stdout)
  if (result.code !== 0 || !envelope || envelope.ok === false) {
    throw new JobError('capsule-pack-failed', textTail(result) || 'capsule package failed')
  }
  const entries = await readdir(outDir, { withFileTypes: true })
  const files = entries.filter((entry) => entry.isFile() && /\.(zip|video-capsule)$/i.test(entry.name)).map((entry) => entry.name).sort()
  return { envelope, files: files.slice(-20), fileUrlBase: '/api/capsule-cinema/files/packages/' }
}

export async function installCapsulePackage(settings, file) {
  await ensureRuntime()
  const relativeFile = String(file || '').replace(/\\/g, '/')
  if (!relativeFile || relativeFile.includes('..') || !relativeFile.startsWith('uploads/')) {
    throw new JobError('invalid-request', 'package file must be an uploaded capsule package')
  }
  if (!/\.zip$/i.test(relativeFile)) throw new JobError('invalid-request', 'capsule package must be a .zip file')
  const absolute = resolve(capsulePackagesDir(), relativeFile)
  const packagesRoot = resolve(capsulePackagesDir())
  if (absolute !== packagesRoot && !absolute.startsWith(`${packagesRoot}${sep}`)) {
    throw new JobError('invalid-path', 'package path is outside the packages directory')
  }
  if (!(await pathExists(absolute))) throw new JobError('file-not-found', relativeFile)
  const result = await runCapsuleCapture(settings, ['scripts/capsule_package_install.py', absolute, '--out', join(capsuleRuntimeDir(), 'capsules'), '--force', '--json'], { timeoutMs: 60000 })
  const envelope = extractLastJson(result.stdout)
  if (result.code !== 0 || !envelope || envelope.ok === false) {
    throw new JobError('capsule-install-failed', textTail(result) || 'capsule package install failed')
  }
  return envelope.data || envelope
}

// ---------------------------------------------------------------------------
// Job service
// ---------------------------------------------------------------------------
const PAID_OPS = new Set(['video.start', 'scene.regenerate', 'remake.run'])

function needsApproval(kind, params) {
  if (!PAID_OPS.has(kind)) return false
  if (kind === 'remake.run' && params && params.dryRun === true) return false
  return true
}

function jimengCeilingEnv(params) {
  const value = Number(params && params.creditCeiling)
  return Number.isFinite(value) && value > 0
    ? { JIMENG_CANVAS_CREDIT_CEILING: String(Math.round(value)) }
    : {}
}

export function createCapsuleService(settings = {}, reaJobs, log = () => {}) {
  const queue = []
  const processes = new Map()
  const canceled = new Set()
  const running = new Map()
  let draining = null
  let disposed = false
  const writers = new Map()

  async function readMeta(id) {
    if (!validJobId(id)) return null
    return readJson(jobMetaPath(id))
  }
  async function writeMeta(id, meta) {
    await mkdir(jobDir(id), { recursive: true })
    await writeFile(jobMetaPath(id), `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
  }
  function publicMeta(meta) {
    return meta
  }
  function titleFor(kind, params = {}) {
    if (kind === 'video.start') return params.requirements ? String(params.requirements).slice(0, 80) : 'Capsule Cinema video'
    if (kind.startsWith('remake.')) return `remake: ${kind.slice(7)}`
    return kind
  }

  async function resolveReaPackage(jobId) {
    const id = String(jobId || '')
    if (!/^[0-9a-fA-F-]{8,64}$/.test(id)) throw new JobError('invalid-id', 'invalid rea-video job id')
    const detail = await reaJobs.getJob(id)
    if (!detail || !detail.job) throw new JobError('job-not-found', `job not found: ${id}`)
    if (detail.job.status !== 'done') throw new JobError('job-not-done', 'the rea-video analysis must finish first')
    const outDir = join(pluginDataDir(), 'jobs', id, 'out')
    if (!(await pathExists(join(outDir, 'breakdown.json'))) || !(await pathExists(join(outDir, 'VIDEO.md')))) {
      throw new JobError('package-not-ready', 'this rea-video job has no VIDEO.md package yet')
    }
    return { job: detail.job, outDir, description: detail.job.name }
  }

  async function listFilesRecursive(root, { limit = MAX_LISTED_FILES } = {}) {
    const files = []
    const walk = async (dir, prefix) => {
      if (files.length >= limit) return
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
      entries.sort((a, b) => a.name.localeCompare(b.name))
      for (const entry of entries) {
        if (files.length >= limit) return
        if (entry.name === '__pycache__' || entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.DS_Store') continue
        const full = join(dir, entry.name)
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name
        if (entry.isDirectory()) {
          await walk(full, rel)
        } else if (entry.isFile()) {
          const info = await stat(full).catch(() => null)
          if (info) files.push({ path: rel, size: info.size })
        }
      }
    }
    await walk(root, '')
    return files
  }

  async function findOutputWorkspaceFallback(startedAt) {
    const entries = await readdir(capsuleOutputDir(), { withFileTypes: true }).catch(() => [])
    let best = null
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const full = join(capsuleOutputDir(), entry.name)
      const info = await stat(full).catch(() => null)
      if (!info) continue
      if (info.mtimeMs + 5000 < startedAt) continue
      if (!best || info.mtimeMs > best.mtimeMs) best = { path: full, mtimeMs: info.mtimeMs, name: entry.name }
    }
    return best?.path || null
  }

  async function runProcess(id, command, args, options = {}) {
    const { cwd, env, writeLog, timeoutMs = 0, onOutput } = options
    return new Promise((resolvePromise, reject) => {
      let child
      try {
        child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
      } catch (error) {
        reject(error)
        return
      }
      processes.set(id, child)
      let stdout = ''
      let stderr = ''
      let settled = false
      let timer = null
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          try { child.kill('SIGTERM') } catch { /* ignore */ }
          const killer = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* ignore */ } }, 5000)
          killer.unref?.()
        }, timeoutMs)
      }
      const cleanup = () => {
        if (timer) clearTimeout(timer)
        if (processes.get(id) === child) processes.delete(id)
      }
      const consume = (chunk, stream) => {
        const text = chunk.toString('utf8')
        if (stream === 'stdout') {
          stdout += text
          if (stdout.length > 4 * 1024 * 1024) stdout = stdout.slice(-2 * 1024 * 1024)
        } else {
          stderr += text
          if (stderr.length > 4 * 1024 * 1024) stderr = stderr.slice(-2 * 1024 * 1024)
        }
        if (writeLog) writeLog(text)
        if (onOutput) onOutput(text, stream)
      }
      child.stdout?.on('data', (chunk) => consume(chunk, 'stdout'))
      child.stderr?.on('data', (chunk) => consume(chunk, 'stderr'))
      child.on('error', (error) => {
        if (settled) return
        settled = true
        cleanup()
        reject(error)
      })
      child.on('close', (code, signal) => {
        if (settled) return
        settled = true
        cleanup()
        resolvePromise({ code, signal, stdout, stderr })
      })
    })
  }

  function ensureNotCanceled(id) {
    if (canceled.has(id) || disposed) throw new Error(disposed ? 'host-reloaded' : 'canceled')
  }

  async function executeRuntimeInstall(id, meta, write) {
    await ensureRuntime()
    const venv = capsuleVenv()
    const pythonPath = capsulePython()
    const baseEnv = await childEnv(settings)
    if (!(await isExecutable(pythonPath))) {
      const system = await findSystemPython(settings.capsulePythonPath)
      if (!system) throw new Error('Python 3.12 or newer is required to create the Capsule Cinema environment.')
      write(`[capsule] using ${system.command} (${system.version})\n`)
      write(`[capsule] creating virtual environment at ${venv}\n`)
      const result = await runProcess(id, system.path, ['-m', 'venv', venv], {
        cwd: capsuleRuntimeDir(), env: baseEnv, writeLog: write, timeoutMs: 300000,
      })
      ensureNotCanceled(id)
      if (result.code !== 0) throw new Error(`could not create the Capsule Cinema virtual environment (exit ${result.code})`)
    }
    const requirements = join(capsuleRuntimeDir(), 'lib', 'requirements.txt')
    if (!(await pathExists(requirements))) throw new Error('Capsule Cinema lib/requirements.txt is missing')
    const uvCheck = await runCapture('uv', ['--version'], { timeoutMs: 5000 })
    const useUv = uvCheck.code === 0
    if (useUv) {
      write(`[capsule] installing Python dependencies with uv (${uvCheck.stdout.trim() || 'uv'})\n`)
    } else {
      write('[capsule] installing Python dependencies with pip (this can take a while)\n')
    }
    const result = useUv
      ? await runProcess(id, 'uv', ['pip', 'install', '--python', pythonPath, '-r', requirements], {
        cwd: capsuleRuntimeDir(), env: baseEnv, writeLog: write, timeoutMs: 0,
      })
      : await runProcess(id, pythonPath, ['-m', 'pip', 'install', '--disable-pip-version-check', '-r', requirements], {
        cwd: capsuleRuntimeDir(), env: baseEnv, writeLog: write, timeoutMs: 0,
      })
    ensureNotCanceled(id)
    if (result.code !== 0) throw new Error(`${useUv ? 'uv pip install' : 'pip install'} failed (exit ${result.code}); see the log for the missing package`)
    invalidateStatus()
    const quick = await runQuickstart(pythonPath, settings)
    return {
      python: pythonPath,
      venv,
      dependenciesInstalled: true,
      quickstart: quick.ok ? quick.report : null,
      quickstartError: quick.ok ? null : quick.error,
    }
  }

  async function executeRuntimeUpdate(id, meta, write) {
    write('[capsule] updating the managed Capsule Cinema runtime (user .env, output, packages and capsules are preserved/backed up)\n')
    await ensureRuntime({ force: true })
    invalidateStatus()
    const status = await runtimeStatus(settings)
    return { snapshot: status.runtime.snapshot, runtime: status.runtime.root, updatedAt: Date.now() }
  }

  function buildRemakeContext(params) {
    return resolveReaPackage(params.jobId)
  }

  async function readFilesUnder(root, base) {
    const files = await listFilesRecursive(root)
    return { base, files }
  }

  async function summarizeJobsFile(jobsPath) {
    const spec = await readJson(jobsPath)
    if (!spec || !Array.isArray(spec.jobs)) return null
    const jobs = spec.jobs
    const executors = {}
    for (const job of jobs) {
      const executor = String(job.executor || 'unknown')
      executors[executor] = (executors[executor] || 0) + 1
    }
    return {
      total: jobs.length,
      executors,
      paid: executors.capsule_cinema || 0,
      local: executors.local_ffmpeg || 0,
      keep: executors.keep_original || 0,
      userAssets: Array.isArray(spec.user_assets) ? spec.user_assets : [],
      schema: spec.schema || null,
      engine: typeof spec.engine === 'string' ? spec.engine : null,
      strategy: typeof spec.strategy === 'string' ? spec.strategy : null,
    }
  }

  async function executeVideoStart(id, meta, write) {
    const params = meta.params || {}
    const python = await pythonOrThrow()
    const args = ['scripts/run_video.py', '--user_requirements', String(params.requirements || '')]
    if (params.targetDuration) args.push('--target_duration', String(parseBoundedInt(params.targetDuration, 1, 180, 30)))
    if (params.aspectRatio) args.push('--aspect_ratio', String(params.aspectRatio))
    if (params.platform) args.push('--platform', String(params.platform))
    if (params.imageEngine) args.push('--image_engine', String(params.imageEngine))
    if (params.videoEngine) args.push('--video_engine', String(params.videoEngine))
    if (params.capsule && validCapsuleName(params.capsule)) args.push('--capsule', String(params.capsule))
    if (params.capsuleParamsJson) {
      let parsed
      try { parsed = JSON.parse(String(params.capsuleParamsJson)) } catch { throw new Error('capsuleParamsJson is not valid JSON') }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('capsuleParamsJson must be a JSON object')
      args.push('--capsule_params_json', JSON.stringify(parsed))
    }
    if (params.storyboardOnly) args.push('--storyboard_only')
    if (params.deliveryPromise) args.push('--delivery_promise', String(params.deliveryPromise))
    if (params.addSubtitles !== undefined) args.push('--add_subtitles', parseBool(params.addSubtitles, true) ? 'true' : 'false')
    if (params.addBackgroundMusic !== undefined) args.push('--add_background_music', parseBool(params.addBackgroundMusic, true) ? 'true' : 'false')
    if (params.generateCopywriting !== undefined) args.push('--generate_social_media_copywriting', parseBool(params.generateCopywriting, true) ? 'true' : 'false')
    write(`[capsule] running: ${python} ${args.join(' ')}\n`)
    const result = await runProcess(id, python, args, {
      cwd: capsuleRuntimeDir(),
      env: await childEnv(settings, { extra: jimengCeilingEnv(params) }),
      writeLog: write,
      timeoutMs: 0,
    })
    ensureNotCanceled(id)
    const parsed = extractLastJson(result.stdout)
    if (result.code !== 0) throw new Error(`run_video failed (exit ${result.code})${parsed?.error ? `: ${parsed.error}` : ''}`)
    if (parsed && (parsed.success === false || parsed.ok === false)) throw new Error(String(parsed.error || parsed.message || 'Capsule Cinema run failed'))
    let workspace = parsed && typeof parsed.workspace_dir === 'string' ? resolve(parsed.workspace_dir) : null
    if (!workspace) workspace = await findOutputWorkspaceFallback(meta.startedAt || Date.now() - 60000)
    const outputRoot = resolve(capsuleOutputDir())
    let outputRel = null
    if (workspace && (workspace === outputRoot || workspace.startsWith(`${outputRoot}${sep}`))) {
      outputRel = relative(outputRoot, workspace).split(sep).join('/')
    }
    const files = workspace ? (await readFilesUnder(workspace, null)).files : []
    meta.scope = 'output'
    meta.outputRel = outputRel
    meta.workspace = workspace
    meta.files = files
    return {
      workspaceDir: workspace,
      outputRel,
      files,
      ...(parsed && typeof parsed === 'object' ? { output: parsed } : {}),
      stdoutTail: result.stdout.slice(-12000),
    }
  }

  async function executeSceneRegenerate(id, meta, write) {
    const params = meta.params || {}
    const python = await pythonOrThrow()
    const outputRoot = resolve(capsuleOutputDir())
    const workspaceRel = String(params.workspaceRel || '').replace(/\\/g, '/')
    if (!workspaceRel || workspaceRel.includes('..')) throw new Error('workspaceRel is required')
    const workspace = resolve(outputRoot, workspaceRel)
    if (workspace !== outputRoot && !workspace.startsWith(`${outputRoot}${sep}`)) throw new Error('workspace is outside the capsule output directory')
    const sceneId = parseBoundedInt(params.sceneId, 1, 100000, 0)
    if (!sceneId) throw new Error('sceneId must be a positive integer')
    const args = ['scripts/run_scene.py', '--workspace_dir', workspace, '--scene_id', String(sceneId)]
    if (params.imagePrompt) args.push('--image_prompt', String(params.imagePrompt))
    if (params.videoPrompt) args.push('--video_prompt', String(params.videoPrompt))
    if (params.imageEngine) args.push('--image_engine', String(params.imageEngine))
    if (params.videoEngine) args.push('--video_engine', String(params.videoEngine))
    if (params.aspectRatio) args.push('--aspect_ratio', String(params.aspectRatio))
    if (params.skipImage) args.push('--skip_image')
    write(`[capsule] running scene regeneration for scene ${sceneId}\n`)
    const result = await runProcess(id, python, args, {
      cwd: capsuleRuntimeDir(),
      env: await childEnv(settings, { extra: jimengCeilingEnv(params) }),
      writeLog: write,
      timeoutMs: 0,
    })
    ensureNotCanceled(id)
    if (result.code !== 0) throw new Error(`scene regeneration failed (exit ${result.code})`)
    meta.scope = 'output'
    meta.outputRel = relative(outputRoot, workspace).split(sep).join('/')
    meta.workspace = workspace
    meta.files = await listFilesRecursive(workspace)
    return { workspaceRel: meta.outputRel, files: meta.files, stdoutTail: result.stdout.slice(-12000) }
  }

  async function executeVideoConcat(id, meta, write) {
    const params = meta.params || {}
    const python = await pythonOrThrow()
    const outputRoot = resolve(capsuleOutputDir())
    const workspaceRel = String(params.workspaceRel || '').replace(/\\/g, '/')
    const workspace = resolve(outputRoot, workspaceRel)
    if (!workspaceRel || workspace.includes('..') || (workspace !== outputRoot && !workspace.startsWith(`${outputRoot}${sep}`))) throw new Error('invalid workspace')
    const result = await runProcess(id, python, ['scripts/run_concat.py', '--workspace_dir', workspace], { cwd: capsuleRuntimeDir(), env: await childEnv(settings), writeLog: write, timeoutMs: 0 })
    ensureNotCanceled(id)
    if (result.code !== 0) throw new Error(`reassembly failed (exit ${result.code})`)
    meta.scope = 'output'
    meta.outputRel = relative(outputRoot, workspace).split(sep).join('/')
    meta.workspace = workspace
    meta.files = await listFilesRecursive(workspace)
    return { workspaceRel: meta.outputRel, files: meta.files, stdoutTail: result.stdout.slice(-12000) }
  }

  async function executeVideoQa(id, meta, write) {
    const params = meta.params || {}
    const python = await pythonOrThrow()
    const outputRoot = resolve(capsuleOutputDir())
    const workspaceRel = String(params.workspaceRel || '').replace(/\\/g, '/')
    const workspace = resolve(outputRoot, workspaceRel)
    if (!workspaceRel || workspace.includes('..') || (workspace !== outputRoot && !workspace.startsWith(`${outputRoot}${sep}`))) throw new Error('invalid workspace')
    const env = await childEnv(settings)
    const qaDir = join(workspace, 'qa')
    await mkdir(qaDir, { recursive: true })
    write('[capsule] running local technical QA\n')
    const localArgs = ['scripts/local_video_qa.py', '--run-dir', workspace, '--json', '--output', join(qaDir, 'local_video_qa.json')]
    const local = await runProcess(id, python, localArgs, { cwd: capsuleRuntimeDir(), env, writeLog: write, timeoutMs: 0 })
    ensureNotCanceled(id)
    const storyboard = join(workspace, 'storyboard.json')
    let consistency = null
    if (await pathExists(storyboard)) {
      write('[capsule] running visual consistency QA\n')
      const consistencyArgs = ['scripts/run_consistency_qa.py', '--storyboard', storyboard, '--json', '--output', join(qaDir, 'visual_consistency_qa.json')]
      consistency = await runProcess(id, python, consistencyArgs, { cwd: capsuleRuntimeDir(), env, writeLog: write, timeoutMs: 0 })
    }
    ensureNotCanceled(id)
    if (local.code !== 0) throw new Error(`local technical QA failed (exit ${local.code})`)
    meta.scope = 'output'
    meta.outputRel = relative(outputRoot, workspace).split(sep).join('/')
    meta.workspace = workspace
    meta.files = await listFilesRecursive(workspace)
    return {
      workspaceRel: meta.outputRel,
      localQa: extractLastJson(local.stdout),
      consistencyQa: consistency ? extractLastJson(consistency.stdout) : null,
      consistencyExitCode: consistency ? consistency.code : null,
      files: meta.files,
    }
  }

  async function executeRemakeBrief(id, meta, write) {
    const params = meta.params || {}
    const pkg = await buildRemakeContext(params)
    const python = await pythonOrThrow()
    const remakeDir = join(pkg.outDir, 'remake')
    await mkdir(remakeDir, { recursive: true })
    const args = ['scripts/remake_reference.py', 'start', pkg.outDir, '-o', remakeDir]
    if (params.engine) args.push('--engine', String(params.engine))
    write('[capsule] generating the remake brief (no paid generation)\n')
    const result = await runProcess(id, python, args, { cwd: capsuleRuntimeDir(), env: await childEnv(settings), writeLog: write, timeoutMs: 0 })
    ensureNotCanceled(id)
    if (result.code !== 0) throw new Error(`remake brief failed (exit ${result.code})`)
    meta.scope = 'rea'
    meta.reaJobId = params.jobId
    meta.workspace = pkg.outDir
    meta.files = await listFilesRecursive(remakeDir, { limit: 100 })
    return {
      jobId: params.jobId,
      briefMarkdown: await readText(join(remakeDir, 'remake_brief.md')),
      recipeOptionsMarkdown: await readText(join(remakeDir, 'recipe_options.md')),
      files: meta.files,
      stdoutTail: result.stdout.slice(-12000),
    }
  }

  function sanitizeRemakeSwaps(raw) {
    if (!Array.isArray(raw)) throw new JobError('invalid-request', 'swaps must be an array')
    if (raw.length > 100) throw new JobError('invalid-request', 'too many swaps (maximum 100)')
    return raw.map((entry, index) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new JobError('invalid-request', `swap ${index + 1} must be an object`)
      }
      const from = typeof entry.from === 'string' ? entry.from.trim() : ''
      const to = typeof entry.to === 'string' ? entry.to.trim() : ''
      const image = typeof entry.image === 'string' ? entry.image.trim() : ''
      if (from.length > 1000 || to.length > 4000 || image.length > 4096) {
        throw new JobError('invalid-request', `swap ${index + 1} is too long`)
      }
      if (!to && !image) {
        throw new JobError('invalid-request', `swap ${index + 1} needs a replacement description or a reference image`)
      }
      if (image && !/^(?:[A-Za-z]:[\\/]|[\\/])/.test(image)) {
        throw new JobError('invalid-request', `swap ${index + 1}: reference image must be an absolute path`)
      }
      return { from, to, ...(image ? { image } : {}) }
    })
  }

  function sanitizeRemakeAdapt(raw) {
    if (!Array.isArray(raw)) throw new JobError('invalid-request', 'action adaptations must be an array')
    if (raw.length > 100) throw new JobError('invalid-request', 'too many action adaptations (maximum 100)')
    return raw.map((entry, index) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new JobError('invalid-request', `adaptation ${index + 1} must be an object`)
      }
      const now = typeof entry.now === 'string' ? entry.now.trim() : ''
      if (!now) throw new JobError('invalid-request', `adaptation ${index + 1} needs the rewritten action`)
      if (now.length > 4000) throw new JobError('invalid-request', `adaptation ${index + 1} is too long`)
      const source = typeof entry.source === 'string' ? entry.source.trim() : ''
      const why = typeof entry.why === 'string' ? entry.why.trim() : ''
      let at
      if (entry.at !== undefined && entry.at !== null && entry.at !== '') {
        at = Number(entry.at)
        if (!Number.isFinite(at) || at < 0) {
          throw new JobError('invalid-request', `adaptation ${index + 1}: seconds must be a non-negative number`)
        }
      }
      return { ...(at !== undefined ? { at } : {}), ...(source ? { source } : {}), ...(why ? { why } : {}), now }
    })
  }

  async function writeRemakeIntentPatch(id, pkg, patch) {
    const dir = join(pkg.outDir, 'remake', 'inputs')
    await mkdir(dir, { recursive: true })
    const file = join(dir, `intent_patch_${id}.json`)
    await writeFile(file, `${JSON.stringify(patch, null, 2)}\n`, 'utf8')
    return file
  }

  async function executeRemakePrepare(id, meta, write) {
    const params = meta.params || {}
    const pkg = await buildRemakeContext(params)
    const python = await pythonOrThrow()
    const args = ['scripts/remake_reference.py', 'prepare', pkg.outDir]
    if (params.engine) args.push('--engine', String(params.engine))
    if (params.generate) args.push('--generate', String(params.generate))
    const patch = {}
    if (Object.prototype.hasOwnProperty.call(params, 'swaps')) patch.swaps = sanitizeRemakeSwaps(params.swaps)
    if (Object.prototype.hasOwnProperty.call(params, 'adapt')) patch.adapt = sanitizeRemakeAdapt(params.adapt)
    if (Object.prototype.hasOwnProperty.call(params, 'notes')) {
      if (typeof params.notes !== 'string') throw new JobError('invalid-request', 'notes must be a string')
      if (params.notes.trim().length > 4000) throw new JobError('invalid-request', 'notes are too long')
      patch.notes = params.notes.trim()
    }
    if (Object.keys(patch).length > 0) {
      const runtimeScript = await readText(join(capsuleRuntimeDir(), 'scripts', 'remake_reference.py'))
      if (runtimeScript && !runtimeScript.includes('--intent-patch')) {
        throw new JobError('runtime-outdated', 'the Capsule Cinema runtime is older than this plugin; update it in Channels & runtime, then try again')
      }
      const cli = resolveCli(settings)
      if (cli) {
        const help = await runCapture(cli, ['plan', '--help'], { env: await childEnv(settings), timeoutMs: 20000 })
        if (help.code === 0 && !`${help.stdout}${help.stderr}`.includes('--intent-patch')) {
          throw new JobError('cli-outdated', 'the installed rea-video CLI is older than this plugin; reinstall it in Channels & runtime, then try again')
        }
      }
      for (const swap of patch.swaps || []) {
        if (swap.image && !(await pathExists(swap.image))) {
          throw new JobError('remake-swap-image-missing', `reference image not found: ${swap.image}`)
        }
      }
      const patchPath = await writeRemakeIntentPatch(id, pkg, patch)
      args.push('--intent-patch', patchPath)
    }
    write('[capsule] preparing remake jobs (no paid generation)\n')
    if (Object.keys(patch).length > 0) write('[capsule] applying swap / adaptation intent\n')
    const result = await runProcess(id, python, args, { cwd: capsuleRuntimeDir(), env: await childEnv(settings), writeLog: write, timeoutMs: 0 })
    ensureNotCanceled(id)
    if (result.code !== 0) throw new Error(`remake prepare failed (exit ${result.code})`)
    const jobsPath = join(pkg.outDir, 'remake', 'jobs.json')
    meta.scope = 'rea'
    meta.reaJobId = params.jobId
    meta.workspace = pkg.outDir
    meta.files = await listFilesRecursive(join(pkg.outDir, 'remake'), { limit: 200 })
    return {
      jobId: params.jobId,
      jobsPath: 'remake/jobs.json',
      summary: await summarizeJobsFile(jobsPath),
      files: meta.files,
      stdoutTail: result.stdout.slice(-12000),
    }
  }

  async function executeRemakeRun(id, meta, write) {
    const params = meta.params || {}
    const pkg = await buildRemakeContext(params)
    const python = await pythonOrThrow()
    const jobsPath = join(pkg.outDir, 'remake', 'jobs.json')
    if (!(await pathExists(jobsPath))) throw new Error('remake/jobs.json is missing; prepare the remake jobs first')
    const dryRun = params.dryRun === true
    const args = ['scripts/remake_reference.py', 'run', jobsPath]
    if (dryRun) args.push('--dry-run')
    write(dryRun ? '[capsule] previewing remake jobs (no paid generation)\n' : '[capsule] generating remake shots (paid channels may be called)\n')
    const result = await runProcess(id, python, args, {
      cwd: capsuleRuntimeDir(),
      env: await childEnv(settings, { extra: jimengCeilingEnv(params) }),
      writeLog: write,
      timeoutMs: 0,
    })
    ensureNotCanceled(id)
    if (result.code !== 0) throw new Error(`remake run failed (exit ${result.code})`)
    meta.scope = 'rea'
    meta.reaJobId = params.jobId
    meta.workspace = pkg.outDir
    meta.files = await listFilesRecursive(join(pkg.outDir, 'remake'), { limit: 200 })
    const resultsPath = join(pkg.outDir, 'remake', 'results.json')
    return {
      jobId: params.jobId,
      dryRun,
      summary: await summarizeJobsFile(jobsPath),
      results: await readJson(resultsPath),
      files: meta.files,
      stdoutTail: result.stdout.slice(-12000),
    }
  }

  async function executeRemakeAssemble(id, meta, write) {
    const params = meta.params || {}
    const pkg = await buildRemakeContext(params)
    const python = await pythonOrThrow()
    const remakeDir = join(pkg.outDir, 'remake')
    write('[capsule] assembling clips onto the reference timeline and checking structure\n')
    const result = await runProcess(id, python, ['scripts/remake_reference.py', 'assemble', pkg.outDir], { cwd: capsuleRuntimeDir(), env: await childEnv(settings), writeLog: write, timeoutMs: 0 })
    ensureNotCanceled(id)
    if (result.code !== 0) throw new Error(`remake assembly failed (exit ${result.code})`)
    meta.scope = 'rea'
    meta.reaJobId = params.jobId
    meta.workspace = pkg.outDir
    meta.files = await listFilesRecursive(remakeDir)
    return {
      jobId: params.jobId,
      statusMarkdown: await readText(join(remakeDir, 'status.md')),
      files: meta.files,
      stdoutTail: result.stdout.slice(-16000),
    }
  }

  async function executeRemakeRecipes(id, meta, write) {
    const params = meta.params || {}
    const pkg = await buildRemakeContext(params)
    const python = await pythonOrThrow()
    const args = ['scripts/remake_reference.py', 'recipes', pkg.outDir]
    if (params.choose) args.push('--choose', String(params.choose))
    if (params.have) args.push('--have', String(params.have))
    const result = await runProcess(id, python, args, { cwd: capsuleRuntimeDir(), env: await childEnv(settings), writeLog: write, timeoutMs: 0 })
    ensureNotCanceled(id)
    if (result.code !== 0) throw new Error(`recipe check failed (exit ${result.code})`)
    meta.scope = 'rea'
    meta.reaJobId = params.jobId
    return { jobId: params.jobId, markdown: result.stdout.slice(-60000), stdoutTail: result.stdout.slice(-12000) }
  }

  async function runJob(id, meta) {
    const started = Date.now()
    meta.status = 'running'
    meta.startedAt = started
    meta.updatedAt = started
    await writeMeta(id, meta)
    running.set(id, meta)
    const logStream = await (async () => {
      const { createWriteStream } = await import('node:fs')
      const stream = createWriteStream(jobLogPath(id), { flags: 'a' })
      stream.on('error', () => {})
      return stream
    })()
    writers.set(id, logStream)
    const write = (text) => {
      try {
        logStream.write(String(text))
      } catch {
        // Logging must never fail a job.
      }
    }
    let result
    try {
      if (canceled.has(id)) throw new Error('canceled')
      switch (meta.kind) {
        case 'runtime.installDeps':
          result = await executeRuntimeInstall(id, meta, write)
          break
        case 'runtime.update':
          result = await executeRuntimeUpdate(id, meta, write)
          break
        case 'video.start':
          result = await executeVideoStart(id, meta, write)
          break
        case 'scene.regenerate':
          result = await executeSceneRegenerate(id, meta, write)
          break
        case 'video.concat':
          result = await executeVideoConcat(id, meta, write)
          break
        case 'video.qa':
          result = await executeVideoQa(id, meta, write)
          break
        case 'remake.brief':
          result = await executeRemakeBrief(id, meta, write)
          break
        case 'remake.prepare':
          result = await executeRemakePrepare(id, meta, write)
          break
        case 'remake.run':
          result = await executeRemakeRun(id, meta, write)
          break
        case 'remake.assemble':
          result = await executeRemakeAssemble(id, meta, write)
          break
        case 'remake.recipes':
          result = await executeRemakeRecipes(id, meta, write)
          break
        default:
          throw new Error(`unsupported Capsule Cinema job: ${meta.kind}`)
      }
      if (canceled.has(id) || disposed) throw new Error(disposed ? 'host-reloaded' : 'canceled')
      meta.status = 'done'
      meta.result = normalizeResult(result)
      meta.error = null
      meta.updatedAt = Date.now()
      meta.finishedAt = meta.updatedAt
      meta.exitCode = 0
      if (['runtime.installDeps', 'runtime.update'].includes(meta.kind)) invalidateStatus()
    } catch (error) {
      const message = String(error?.detail ?? error?.message ?? error)
      if (canceled.has(id) || message === 'canceled') {
        meta.status = 'canceled'
        meta.error = null
      } else {
        meta.status = 'failed'
        meta.error = message
      }
      meta.updatedAt = Date.now()
      meta.finishedAt = meta.updatedAt
      write(`\n[capsule] ${meta.status}: ${message}\n`)
    } finally {
      writers.delete(id)
      running.delete(id)
      try { logStream.end() } catch { /* ignore */ }
      await writeMeta(id, meta).catch(() => {})
    }
  }

  function normalizeResult(value) {
    try {
      const json = JSON.stringify(value ?? null)
      if (json.length > MAX_RESULT_TEXT) return { truncated: true, preview: json.slice(0, MAX_RESULT_TEXT) + '…' }
    } catch {
      return null
    }
    return value === undefined ? null : value
  }

  async function drain() {
    if (draining) return draining
    draining = (async () => {
      while (!disposed) {
        const nextId = queue.shift()
        if (!nextId) break
        if (canceled.has(nextId)) continue
        const meta = await readMeta(nextId)
        if (!meta || meta.status !== 'queued') continue
        await runJob(nextId, meta)
      }
    })().finally(() => { draining = null })
    return draining
  }

  async function startJob(kind, rawParams = {}) {
    const allowedKinds = new Set([
      'runtime.installDeps', 'runtime.update', 'video.start', 'scene.regenerate', 'video.concat', 'video.qa',
      'remake.brief', 'remake.prepare', 'remake.run', 'remake.assemble', 'remake.recipes',
    ])
    if (!allowedKinds.has(kind)) throw new JobError('invalid-request', `unsupported job kind: ${String(kind)}`)
    const params = rawParams && typeof rawParams === 'object' ? { ...rawParams } : {}
    if (params.engine !== undefined) {
      if (typeof params.engine !== 'string') throw new JobError('invalid-request', 'engine must be a string')
      params.engine = params.engine.trim()
      if (!params.engine) delete params.engine
      else if (params.engine.length > 100 || /[\r\n]/.test(params.engine)) {
        throw new JobError('invalid-request', 'engine must be a video engine id or model name of at most 100 characters')
      }
    }
    if (params.creditCeiling !== undefined && params.creditCeiling !== null && params.creditCeiling !== '') {
      const ceiling = Number(params.creditCeiling)
      if (!Number.isInteger(ceiling) || ceiling <= 0 || ceiling > 100000000) {
        throw new JobError('invalid-request', 'creditCeiling must be a positive integer')
      }
      params.creditCeiling = ceiling
    } else {
      delete params.creditCeiling
    }
    if (kind === 'video.start') {
      if (!String(params.requirements || '').trim()) throw new JobError('invalid-request', 'requirements are required')
      params.requirements = String(params.requirements).trim()
      params.targetDuration = parseBoundedInt(params.targetDuration, 1, 180, 30)
      params.aspectRatio = ['9:16', '16:9', '1:1', '4:3', '3:4'].includes(params.aspectRatio) ? params.aspectRatio : '9:16'
      params.platform = params.platform ? String(params.platform).slice(0, 60) : '抖音'
      params.storyboardOnly = params.storyboardOnly === true
    }
    if (kind === 'scene.regenerate' || kind === 'video.concat' || kind === 'video.qa') {
      if (!String(params.workspaceRel || '').trim()) throw new JobError('invalid-request', 'a workspace is required')
    }
    if (kind === 'scene.regenerate') {
      params.sceneId = parseBoundedInt(params.sceneId, 1, 100000, 0)
      if (!params.sceneId) throw new JobError('invalid-request', 'a scene number is required')
    }
    if (kind.startsWith('remake.')) {
      const pkg = await resolveReaPackage(params.jobId)
      if (kind === 'remake.run') {
        const jobsPath = join(pkg.outDir, 'remake', 'jobs.json')
        if (!(await pathExists(jobsPath))) {
          throw new JobError('remake-not-prepared', 'prepare the remake jobs before previewing or running them')
        }
        const requestedEngine = typeof params.engine === 'string' ? params.engine.trim() : ''
        if (requestedEngine) {
          const spec = await readJson(jobsPath)
          const preparedEngine = typeof spec?.engine === 'string' ? spec.engine.trim() : ''
          if (preparedEngine && normalizeEngineName(requestedEngine) !== normalizeEngineName(preparedEngine)) {
            throw new JobError('remake-engine-changed', `remake jobs use ${preparedEngine}, not ${requestedEngine}; prepare the remake jobs first`)
          }
        }
      }
      if (kind === 'remake.assemble' && !(await pathExists(join(pkg.outDir, 'remake', 'jobs.json')))) {
        throw new JobError('remake-not-prepared', 'prepare the remake jobs before assembling')
      }
    }
    if (needsApproval(kind, params) && params.approved !== true) {
      throw new JobError('approval-required', 'this operation can call a paid generation or planning API; explicit user approval is required')
    }
    if (kind === 'runtime.installDeps') {
      if (!(await isExecutable(capsulePython()))) {
        const system = await findSystemPython(settings.capsulePythonPath)
        if (!system) throw new JobError('python-missing', 'Python 3.12 or newer is required to create the Capsule Cinema environment')
      }
    }
    if (kind === 'remake.brief' || kind.startsWith('video.') || kind === 'scene.regenerate') ensureRuntime().catch(() => {})
    await mkdir(capsuleJobsDir(), { recursive: true })
    const id = randomUUID()
    const now = Date.now()
    const meta = {
      id, kind, title: titleFor(kind, params), status: 'queued', params,
      createdAt: now, updatedAt: now, startedAt: null, finishedAt: null,
      result: null, error: null, exitCode: null, workspace: null, outputRel: null,
      scope: kind.startsWith('remake.') ? 'rea' : 'output',
      reaJobId: kind.startsWith('remake.') ? params.jobId : null,
      files: null,
    }
    await mkdir(jobDir(id), { recursive: true })
    await writeFile(jobLogPath(id), '', 'utf8')
    await writeMeta(id, meta)
    queue.push(id)
    void drain()
    return publicMeta(meta)
  }

  async function listJobs() {
    const entries = await readdir(capsuleJobsDir(), { withFileTypes: true }).catch(() => [])
    const jobs = []
    for (const entry of entries) {
      if (!entry.isDirectory() || !validJobId(entry.name)) continue
      const meta = await readJson(jobMetaPath(entry.name))
      if (meta) jobs.push(meta)
    }
    jobs.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    return jobs.slice(0, 100)
  }

  async function getJob(id) {
    const meta = await readMeta(id)
    if (!meta) throw new JobError('job-not-found', `job not found: ${String(id)}`)
    return { job: meta, logTail: await readLogTail(id) }
  }

  async function cancelJob(id) {
    const meta = await readMeta(id)
    if (!meta) throw new JobError('job-not-found', `job not found: ${String(id)}`)
    if (!['queued', 'running'].includes(meta.status)) return { job: meta }
    canceled.add(id)
    if (meta.status === 'queued') {
      const index = queue.indexOf(id)
      if (index >= 0) queue.splice(index, 1)
      meta.status = 'canceled'
      meta.updatedAt = Date.now()
      meta.finishedAt = meta.updatedAt
      await writeMeta(id, meta)
      return { job: meta }
    }
    const child = processes.get(id)
    if (child) {
      try { child.kill('SIGTERM') } catch { /* ignore */ }
      const killer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch { /* ignore */ }
      }, 5000)
      killer.unref?.()
    }
    meta.status = 'canceled'
    meta.updatedAt = Date.now()
    meta.finishedAt = meta.updatedAt
    await writeMeta(id, meta)
    return { job: meta }
  }

  async function deleteJob(id) {
    const meta = await readMeta(id)
    if (!meta) throw new JobError('job-not-found', `job not found: ${String(id)}`)
    if (['queued', 'running'].includes(meta.status)) throw new JobError('job-running', 'cancel the job before deleting it')
    await rm(jobDir(id), { recursive: true, force: true })
    return { id, deleted: true }
  }

  async function recoverInterrupted() {
    const entries = await readdir(capsuleJobsDir(), { withFileTypes: true }).catch(() => [])
    const now = Date.now()
    for (const entry of entries) {
      if (!entry.isDirectory() || !validJobId(entry.name)) continue
      const meta = await readJson(jobMetaPath(entry.name))
      if (!meta) continue
      if (['queued', 'running'].includes(meta.status)) {
        await writeMeta(entry.name, { ...meta, status: 'failed', error: 'interrupted: the Host stopped while this job was running; start it again', updatedAt: now, finishedAt: now })
      }
    }
  }

  function dispose() {
    disposed = true
    queue.length = 0
    for (const child of processes.values()) {
      try { child.kill('SIGTERM') } catch { /* ignore */ }
    }
    for (const writer of writers.values()) {
      try { writer.end() } catch { /* ignore */ }
    }
  }

  return {
    startJob,
    listJobs,
    getJob,
    cancelJob,
    deleteJob,
    recoverInterrupted,
    dispose,
    status: (opts = {}) => runtimeStatus(settings),
    jimengStatus: () => jimengCanvasStatus(settings),
    ensureRuntime,
    updateRuntime: () => ensureRuntime({ force: true }),
    getConfig: getCapsuleConfig,
    setConfig: setCapsuleConfig,
    listCapsules: () => listCapsules(settings),
    showCapsule: (name) => showCapsule(settings, name),
    packCapsule: (name) => packCapsule(settings, name),
    installCapsule: (file) => installCapsulePackage(settings, file),
    capsulePython,
    resolveReaPackage,
    // Helpers used by the web route for safe file serving.
    capsuleRuntimeDir,
    capsuleOutputDir,
    capsulePackagesDir,
    capsuleUploadsDir,
  }
}

/** Upload a capsule package stream into the managed packages/uploads folder. */
export async function saveCapsulePackageUpload(req, name) {
  await ensureRuntime()
  const uploads = capsuleUploadsDir()
  await mkdir(uploads, { recursive: true })
  const safeBase = basename(String(name || 'capsule.zip')).replace(/[^A-Za-z0-9_.-]/g, '_').slice(-120)
  const fileName = `${Date.now()}-${randomUUID().slice(0, 8)}-${safeBase.toLowerCase().endsWith('.zip') ? safeBase : `${safeBase}.zip`}`
  const target = join(uploads, fileName)
  const temp = join(uploads, `.upload-${randomUUID()}.tmp`)
  let size = 0
  const limiter = new Transform({
    transform(chunk, _encoding, callback) {
      size += chunk.length
      if (size > MAX_PACKAGE_UPLOAD) {
        callback(new JobError('too-large', `capsule package exceeds ${Math.round(MAX_PACKAGE_UPLOAD / 1024 / 1024)} MB`))
        return
      }
      callback(null, chunk)
    },
  })
  try {
    await pipeline(req, limiter, (await import('node:fs')).createWriteStream(temp))
    await rename(temp, target)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {})
    throw error
  }
  return { file: `uploads/${fileName}`, size, name: safeBase }
}
