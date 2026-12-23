// ---------------------------------------------------------------------------
// Host job service for the rea-video web page.
//
// A job is one uploaded video. The service stores each job under
// $DSH_HOME/rea-video/jobs/<id>/ with its input file, metadata, log, and the
// decompose output under `out/`. One decompose runs at a time; additional
// starts wait in a small in-memory queue. Uploads are streamed to disk and
// never buffered whole in memory.
// ---------------------------------------------------------------------------
import { spawn, execFile } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { existsSync } from 'node:fs'
import { mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, extname, join, relative, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { PLUGIN_ROOT, dshHomeDir, managedVenv, pluginDataDir, resolveCli } from './env.js'
import { vlmEnvPath } from './vlm-config.js'

/** Largest accepted upload. */
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024 * 1024
const MAX_SWAP_IMAGE_BYTES = 40 * 1024 * 1024
const MAX_LISTED_FILES = 6000
const LOG_TAIL_BYTES = 12000
const VIDEO_EXTENSIONS = new Set([
  '.mp4', '.m4v', '.mov', '.webm', '.mkv', '.avi', '.flv', '.wmv', '.ts', '.mpg', '.mpeg', '.3gp',
])
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])
const LANGS = new Set(['zh', 'en'])
const OCR_LANGS = new Set(['', 'zh', 'en', 'ja', 'ko'])
const ENGINE = /^[A-Za-z0-9_.-]{1,80}$/
const PLAN_MODES = new Set(['', 'match', 'ai', 'shoot'])
const PLAN_GENERATES = new Set(['', 'ai', 'all'])
const PLAN_STRATEGIES = new Set(['', 'auto', 'edit', 'remix', 'keyframes', 'frames', 'text'])

/** Error with a stable code the RPC layer returns to the browser. */
export class JobError extends Error {
  constructor(code, detail) {
    super(detail || code)
    this.code = code
    this.detail = detail || code
  }
}

function jobsRoot() {
  return join(pluginDataDir(), 'jobs')
}

function validId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id)
}

function jobDir(id) {
  if (!validId(id)) throw new JobError('invalid-id', `invalid job id: ${String(id)}`)
  const dir = resolve(jobsRoot(), id)
  const root = resolve(jobsRoot())
  if (dir !== root && !dir.startsWith(root + sep)) throw new JobError('invalid-id', `job id escapes the job directory: ${String(id)}`)
  return dir
}

function sanitizeName(raw) {
  let name = String(raw ?? '').split(/[\\/]/).pop() ?? ''
  name = name.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  if (name.length > 200) name = name.slice(0, 200)
  return name
}

function readTail(path, maxBytes = LOG_TAIL_BYTES) {
  return (async () => {
    try {
      const info = await stat(path)
      const start = Math.max(0, info.size - maxBytes)
      const handle = await open(path, 'r')
      try {
        const buffer = Buffer.alloc(info.size - start)
        await handle.read(buffer, 0, buffer.length, start)
        return buffer.toString('utf8')
      } finally {
        await handle.close()
      }
    } catch {
      return ''
    }
  })()
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if (error && error.code === 'ENOENT') return undefined
    throw error
  }
}

async function writeJson(path, value) {
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temporary, JSON.stringify(value, null, 2))
  await rename(temporary, path)
}

function parseRate(rate) {
  if (typeof rate !== 'string') return null
  const [numerator, denominator] = rate.split('/').map(Number)
  if (!Number.isFinite(numerator)) return null
  if (!denominator) return numerator || null
  return numerator / denominator || null
}

function probeVideo(path) {
  return new Promise((resolvePromise, reject) => {
    execFile('ffprobe', [
      '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path,
    ], { timeout: 20000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error, stdout) => {
      if (error) {
        reject(error)
        return
      }
      try {
        const data = JSON.parse(String(stdout || '{}'))
        const streams = Array.isArray(data.streams) ? data.streams : []
        const video = streams.find((stream) => stream.codec_type === 'video')
        const audio = streams.find((stream) => stream.codec_type === 'audio')
        const duration = Number(data.format?.duration ?? video?.duration ?? 0)
        resolvePromise({
          duration: Number.isFinite(duration) && duration > 0 ? duration : null,
          width: video?.width ?? null,
          height: video?.height ?? null,
          fps: parseRate(video?.avg_frame_rate) ?? parseRate(video?.r_frame_rate),
          hasAudio: Boolean(audio),
        })
      } catch (parseError) {
        reject(parseError)
      }
    })
  })
}

function commandVersion(command, args) {
  return new Promise((resolvePromise) => {
    execFile(command, args, { timeout: 8000, windowsHide: true }, (error, stdout, stderr) => {
      resolvePromise(!error ? String(stdout || stderr || '').split('\n')[0].trim() : null)
    })
  })
}

function commandOk(command, args, timeout = 8000) {
  return new Promise((resolvePromise) => {
    execFile(command, args, { timeout, windowsHide: true }, (error) => {
      resolvePromise(!error)
    })
  })
}

async function listFiles(dir, base = dir, out = []) {
  if (out.length >= MAX_LISTED_FILES) return out
  let entries = []
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return out
  }
  entries.sort((left, right) => left.name.localeCompare(right.name))
  for (const entry of entries) {
    if (out.length >= MAX_LISTED_FILES) break
    if (entry.name === '.uploading' || entry.name === 'meta.json.tmp') continue
    const absolute = join(dir, entry.name)
    if (entry.isDirectory()) {
      await listFiles(absolute, base, out)
    } else if (entry.isFile()) {
      try {
        const info = await stat(absolute)
        out.push({ path: relative(base, absolute).split(sep).join('/'), size: info.size })
      } catch {
        // The file disappeared between readdir and stat.
      }
    }
  }
  return out
}

function normalizeOptions(raw = {}) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const engine = typeof input.engine === 'string' ? input.engine.trim() : ''
  if (engine.length > 0 && !ENGINE.test(engine)) {
    throw new JobError('invalid-options', 'engine must be a model id made of letters, digits, dots, dashes or underscores')
  }
  const ocrLang = String(input.ocrLang ?? '')
  if (!OCR_LANGS.has(ocrLang)) throw new JobError('invalid-options', `unsupported OCR language: ${ocrLang}`)
  const asrLang = String(input.asrLang ?? '')
  if (!['', 'auto', 'bn'].includes(asrLang)) throw new JobError('invalid-options', `unsupported ASR language: ${asrLang}`)
  const optionalInt = (value, field, min, max) => {
    if (value === undefined || value === null || value === '') return 0
    const number = Number(value)
    if (!Number.isInteger(number) || number < min || number > max) {
      throw new JobError('invalid-options', `${field} must be an integer between ${min} and ${max}`)
    }
    return number
  }
  return {
    lang: LANGS.has(input.lang) ? input.lang : 'zh',
    ocrLang,
    vlm: input.vlm === true,
    engine,
    maxVlmShots: optionalInt(input.maxVlmShots, 'maxVlmShots', 1, 2000),
    workers: optionalInt(input.workers, 'workers', 1, 32),
    noOcr: input.noOcr === true,
    noWhole: input.noWhole === true,
    asrLang,
    noStems: input.noStems === true,
    noPackaging: input.noPackaging === true,
    noAsr: input.noAsr === true,
    noSpeakers: input.noSpeakers === true,
    noMoments: input.noMoments === true,
    noSurvey: input.noSurvey === true,
  }
}

function buildDecomposeArgs(meta, outDir) {
  const options = meta.options ?? {}
  const args = []
  if (options.lang) args.push('--lang', options.lang)
  if (existsSync(vlmEnvPath())) args.push('--env-file', vlmEnvPath())
  args.push('decompose', join(jobDir(meta.id), meta.file), '-o', outDir)
  args.push(options.vlm ? '--vlm' : '--no-vlm')
  if (options.ocrLang) args.push('--ocr-lang', options.ocrLang)
  if (options.engine) args.push('--engine', options.engine)
  if (options.maxVlmShots > 0) args.push('--max-vlm-shots', String(options.maxVlmShots))
  if (options.workers > 0) args.push('--workers', String(options.workers))
  if (options.noOcr) args.push('--no-ocr')
  if (options.noWhole) args.push('--no-whole')
  if (options.asrLang) args.push('--asr-lang', options.asrLang)
  if (options.noStems) args.push('--no-stems')
  if (options.noPackaging) args.push('--no-packaging')
  if (options.noAsr) args.push('--no-asr')
  if (options.noSpeakers) args.push('--no-speakers')
  if (options.noMoments) args.push('--no-moments')
  if (options.noSurvey) args.push('--no-survey')
  return args
}

function quoteArg(value) {
  const text = String(value)
  return /^[A-Za-z0-9_./:@%+=,-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`
}

/**
 * Create the job service for one plugin activation.
 * @param config - plugin row config (`cliPath`).
 * @param log - optional `(level, message)` logger.
 */
export function createJobService(config = {}, log = () => {}) {
  const jobsDirectory = jobsRoot()
  const installLog = join(pluginDataDir(), 'install.log')
  const queue = []
  const processes = new Map()
  const actionLocks = new Set()
  const actionChildren = new Set()
  const actionChildByJob = new Map()
  const canceledActions = new Set()
  let runningId = null
  let disposed = false
  let commandCache = null
  let installChild = null
  let installState = { running: false, startedAt: null, finishedAt: null, error: null }

  const metaPath = (id) => join(jobDir(id), 'meta.json')
  const outDirOf = (id) => join(jobDir(id), 'out')
  const logPathOf = (id) => join(jobDir(id), 'log.txt')

  async function readMeta(id) {
    return readJson(metaPath(id))
  }

  async function writeMeta(id, meta) {
    await mkdir(jobDir(id), { recursive: true })
    await writeJson(metaPath(id), meta)
  }

  async function readProgress(id) {
    return readJson(join(outDirOf(id), 'progress.json'))
  }

  function reportReady(id) {
    return existsSync(join(outDirOf(id), 'report.html'))
  }

  function pdfReady(id) {
    return existsSync(join(outDirOf(id), 'report.pdf'))
  }

  async function summaryOf(meta) {
    const id = meta.id
    const progress = meta.status === 'running' || meta.status === 'queued' ? await readProgress(id) : undefined
    return {
      id,
      name: meta.name,
      status: meta.status,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
      duration: meta.duration ?? null,
      width: meta.width ?? null,
      height: meta.height ?? null,
      fps: meta.fps ?? null,
      hasAudio: meta.hasAudio ?? null,
      size: meta.size ?? null,
      error: meta.error ?? null,
      startedAt: meta.startedAt ?? null,
      finishedAt: meta.finishedAt ?? null,
      progress: progress ?? null,
      reportReady: reportReady(id),
      pdfReady: pdfReady(id),
    }
  }

  async function listJobs() {
    await mkdir(jobsDirectory, { recursive: true })
    let entries = []
    try {
      entries = await readdir(jobsDirectory, { withFileTypes: true })
    } catch {
      return []
    }
    const jobs = []
    for (const entry of entries) {
      if (!entry.isDirectory() || !validId(entry.name)) continue
      try {
        const meta = await readMeta(entry.name)
        if (meta) jobs.push(await summaryOf(meta))
      } catch (error) {
        log('warn', `rea-video: cannot read job ${entry.name}: ${String(error)}`)
      }
    }
    jobs.sort((left, right) => (right.createdAt ?? 0) - (left.createdAt ?? 0))
    return jobs
  }

  async function getJob(id) {
    const meta = await readMeta(id)
    if (!meta) throw new JobError('job-not-found', `job not found: ${String(id)}`)
    const progress = meta.status === 'running' || meta.status === 'queued' ? await readProgress(id) : undefined
    return {
      job: { ...meta, reportReady: reportReady(id), pdfReady: pdfReady(id) },
      progress: progress ?? null,
      logTail: await readTail(logPathOf(id)),
      hasResult: existsSync(join(outDirOf(id), 'breakdown.json')),
    }
  }

  async function getResult(id) {
    const meta = await readMeta(id)
    if (!meta) throw new JobError('job-not-found', `job not found: ${String(id)}`)
    const breakdown = await readJson(join(outDirOf(id), 'breakdown.json'))
    if (breakdown === undefined) {
      throw new JobError('result-not-ready', 'analysis has not produced breakdown.json yet')
    }
    const files = await listFiles(jobDir(id))
    return {
      job: { ...meta, reportReady: reportReady(id), pdfReady: pdfReady(id) },
      breakdown,
      files,
      baseUrl: `/api/rea-video/jobs/${encodeURIComponent(id)}/files/`,
    }
  }

  async function uploadFromRequest(req, rawName) {
    const name = sanitizeName(rawName)
    const extension = extname(name).toLowerCase()
    if (!name || !VIDEO_EXTENSIONS.has(extension)) {
      throw new JobError('unsupported-format', 'only video files are accepted (mp4, mov, m4v, webm, mkv, avi, flv, wmv, ts, mpg, mpeg, 3gp)')
    }
    const declared = Number(req.headers?.['content-length'] ?? 0)
    if (Number.isFinite(declared) && declared > MAX_UPLOAD_BYTES) {
      throw new JobError('too-large', `file exceeds ${MAX_UPLOAD_BYTES} bytes`)
    }

    const id = randomUUID()
    const directory = jobDir(id)
    await mkdir(directory, { recursive: true })
    const inputName = `input${extension}`
    const inputPath = join(directory, inputName)
    const temporary = join(directory, '.uploading')

    let size = 0
    const limiter = new Transform({
      transform(chunk, _encoding, callback) {
        size += chunk.length
        if (size > MAX_UPLOAD_BYTES) callback(new JobError('too-large', `file exceeds ${MAX_UPLOAD_BYTES} bytes`))
        else callback(null, chunk)
      },
    })
    try {
      await pipeline(req, limiter, createWriteStream(temporary, { flags: 'wx' }))
      await rename(temporary, inputPath)
    } catch (error) {
      await rm(directory, { recursive: true, force: true }).catch(() => {})
      if (error instanceof JobError) throw error
      throw new JobError('upload-failed', String(error?.message ?? error))
    }

    let info = {}
    try {
      info = await probeVideo(inputPath)
    } catch (error) {
      log('warn', `rea-video: ffprobe could not read the upload: ${String(error)}`)
    }
    const now = Date.now()
    const meta = {
      id,
      name,
      file: inputName,
      mime: req.headers?.['content-type'] ?? 'application/octet-stream',
      size,
      createdAt: now,
      updatedAt: now,
      status: 'uploaded',
      options: {},
      duration: info.duration ?? null,
      width: info.width ?? null,
      height: info.height ?? null,
      fps: info.fps ?? null,
      hasAudio: info.hasAudio ?? null,
      error: null,
      exitCode: null,
      startedAt: null,
      finishedAt: null,
    }
    await writeMeta(id, meta)
    return meta
  }

  /**
   * Store a reference image for a remake swap under the breakdown job's output. The path is what
   * remake/intent.yaml names in `swaps[].image`; the page gets the relative path to preview it.
   */
  async function uploadSwapImage(id, req, rawName) {
    if (!validId(id)) throw new JobError('invalid-id', `invalid job id: ${String(id)}`)
    const meta = await readMeta(id)
    if (!meta) throw new JobError('job-not-found', `job not found: ${String(id)}`)
    if (meta.status !== 'done') throw new JobError('job-not-done', 'the breakdown must finish before adding reference images')
    if (!existsSync(join(outDirOf(id), 'breakdown.json'))) {
      throw new JobError('result-not-ready', 'the breakdown has no breakdown.json yet')
    }
    const name = sanitizeName(rawName)
    const extension = extname(name).toLowerCase()
    if (!name || !IMAGE_EXTENSIONS.has(extension)) {
      throw new JobError('unsupported-format', 'only PNG, JPEG, WebP or GIF images are accepted')
    }
    const declared = Number(req.headers?.['content-length'] ?? 0)
    if (Number.isFinite(declared) && declared > MAX_SWAP_IMAGE_BYTES) {
      throw new JobError('too-large', `file exceeds ${MAX_SWAP_IMAGE_BYTES} bytes`)
    }
    const directory = join(outDirOf(id), 'remake', 'inputs', 'swaps')
    await mkdir(directory, { recursive: true })
    const file = `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}${extension}`
    const target = join(directory, file)
    const temporary = join(directory, `.uploading-${randomUUID()}`)
    let size = 0
    const limiter = new Transform({
      transform(chunk, _encoding, callback) {
        size += chunk.length
        if (size > MAX_SWAP_IMAGE_BYTES) callback(new JobError('too-large', `file exceeds ${MAX_SWAP_IMAGE_BYTES} bytes`))
        else callback(null, chunk)
      },
    })
    try {
      await pipeline(req, limiter, createWriteStream(temporary, { flags: 'wx' }))
      await rename(temporary, target)
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {})
      if (error instanceof JobError) throw error
      throw new JobError('upload-failed', String(error?.message ?? error))
    }
    return { name, size, path: resolve(target), rel: `out/remake/inputs/swaps/${file}` }
  }

  async function runDecompose(id) {
    let meta = await readMeta(id)
    if (!meta) return
    const directory = jobDir(id)
    const outDir = outDirOf(id)
    await rm(outDir, { recursive: true, force: true })
    await mkdir(outDir, { recursive: true })
    const logPath = logPathOf(id)
    const logStream = createWriteStream(logPath, { flags: 'w' })
    logStream.on('error', () => {})
    const writeLog = (chunk) => {
      try {
        logStream.write(chunk)
      } catch {
        // Logging must not fail the analysis.
      }
    }

    const cli = resolveCli(config)
    if (!cli) {
      writeLog('rea-video: CLI is not installed. Run scripts/install_cli.sh first.\n')
      await new Promise((resolvePromise) => logStream.end(resolvePromise))
      meta = { ...meta, status: 'failed', error: 'cli-not-installed', finishedAt: Date.now(), updatedAt: Date.now() }
      await writeMeta(id, meta)
      return
    }

    const args = buildDecomposeArgs(meta, outDir)
    writeLog(`$ ${quoteArg(cli)} ${args.map(quoteArg).join(' ')}\n\n`)
    meta = { ...meta, status: 'running', error: null, exitCode: null, startedAt: Date.now(), updatedAt: Date.now() }
    await writeMeta(id, meta)

    let child
    try {
      child = spawn(cli, args, {
        cwd: directory,
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch (error) {
      writeLog(`spawn failed: ${String(error?.message ?? error)}\n`)
      await new Promise((resolvePromise) => logStream.end(resolvePromise))
      meta = { ...meta, status: 'failed', error: `spawn-failed: ${String(error?.message ?? error)}`, finishedAt: Date.now(), updatedAt: Date.now() }
      await writeMeta(id, meta)
      return
    }
    processes.set(id, child)
    child.stdout?.on('data', (chunk) => writeLog(chunk))
    child.stderr?.on('data', (chunk) => writeLog(chunk))

    let spawnError
    child.on('error', (error) => {
      spawnError = error
    })
    const result = await new Promise((resolvePromise) => {
      child.on('close', (code, signal) => resolvePromise({ code, signal }))
    })
    processes.delete(id)
    await new Promise((resolvePromise) => logStream.end(resolvePromise))

    const latest = (await readMeta(id)) ?? meta
    const now = Date.now()
    if (latest.status === 'canceled') {
      await writeMeta(id, { ...latest, finishedAt: now, updatedAt: now, exitCode: result.code ?? null })
      return
    }
    if (disposed) {
      await writeMeta(id, { ...latest, status: 'failed', error: 'host-reloaded', finishedAt: now, updatedAt: now, exitCode: result.code ?? null })
      return
    }
    if (spawnError) {
      await writeMeta(id, { ...latest, status: 'failed', error: `spawn-failed: ${String(spawnError.message ?? spawnError)}`, finishedAt: now, updatedAt: now, exitCode: result.code ?? null })
      return
    }
    if (result.code === 0) {
      if (!existsSync(join(outDir, 'breakdown.json'))) {
        await writeMeta(id, { ...latest, status: 'failed', error: 'analysis finished without breakdown.json', exitCode: 0, finishedAt: now, updatedAt: now })
        return
      }
      await writeMeta(id, { ...latest, status: 'done', error: null, exitCode: 0, finishedAt: now, updatedAt: now })
      return
    }
    const detail = result.signal ? `killed by ${result.signal}` : `exit code ${result.code}`
    await writeMeta(id, { ...latest, status: 'failed', error: detail, exitCode: result.code ?? null, finishedAt: now, updatedAt: now })
  }

  function pump() {
    if (disposed || runningId || queue.length === 0) return
    const id = queue.shift()
    runningId = id
    void runDecompose(id)
      .catch((error) => {
        log('error', `rea-video: job ${id} failed to run: ${String(error)}`)
      })
      .finally(() => {
        runningId = null
        pump()
      })
  }

  async function startJob(id, rawOptions) {
    const meta = await readMeta(id)
    if (!meta) throw new JobError('job-not-found', `job not found: ${String(id)}`)
    if (meta.status === 'running' || meta.status === 'queued') {
      throw new JobError('job-running', 'this job is already running or queued')
    }
    if (actionLocks.has(id)) throw new JobError('action-running', 'another action is already running for this job')
    const options = normalizeOptions(rawOptions)
    // A rerun starts from a clean slate even while it waits behind another job:
    // remove the previous result and log so the page never offers stale outputs.
    await rm(outDirOf(id), { recursive: true, force: true })
    await writeFile(logPathOf(id), '')
    const next = {
      ...meta,
      options,
      status: 'queued',
      error: null,
      exitCode: null,
      startedAt: null,
      finishedAt: null,
      updatedAt: Date.now(),
    }
    await writeMeta(id, next)
    if (!queue.includes(id)) queue.push(id)
    pump()
    return next
  }

  async function cancelJob(id) {
    const meta = await readMeta(id)
    if (!meta) throw new JobError('job-not-found', `job not found: ${String(id)}`)
    if (meta.status === 'queued') {
      const index = queue.indexOf(id)
      if (index >= 0) queue.splice(index, 1)
      const next = { ...meta, status: 'canceled', finishedAt: Date.now(), updatedAt: Date.now() }
      await writeMeta(id, next)
      return next
    }
    if (meta.status === 'running') {
      const next = { ...meta, status: 'canceled', updatedAt: Date.now() }
      await writeMeta(id, next)
      const child = processes.get(id)
      if (child) {
        try {
          child.kill('SIGTERM')
        } catch {
          // The process may already have exited.
        }
        const timer = setTimeout(() => {
          try {
            child.kill('SIGKILL')
          } catch {
            // The process may already have exited.
          }
        }, 5000)
        if (typeof timer.unref === 'function') timer.unref()
      }
      return next
    }
    throw new JobError('not-running', 'this job is not running or queued')
  }

  async function deleteJob(id) {
    const meta = await readMeta(id)
    if (!meta) throw new JobError('job-not-found', `job not found: ${String(id)}`)
    if (meta.status === 'running' || meta.status === 'queued') {
      throw new JobError('job-running', 'cancel the job before deleting it')
    }
    if (actionLocks.has(id)) throw new JobError('action-running', 'another action is already running for this job')
    await rm(jobDir(id), { recursive: true, force: true })
    return { id }
  }

  /** Resolve one file inside a job, rejecting paths that leave the job directory. */
  function resolveFile(id, relativePath) {
    const directory = jobDir(id)
    const target = resolve(directory, relativePath)
    if (target !== directory && !target.startsWith(directory + sep)) {
      throw new JobError('invalid-path', 'the requested file is outside this job directory')
    }
    return target
  }

  async function runAction(id, args, { timeoutMs = 180000 } = {}) {
    if (disposed) throw new JobError('host-reloaded', 'the host is reloading')
    const meta = await readMeta(id)
    if (!meta) throw new JobError('job-not-found', `job not found: ${String(id)}`)
    if (meta.status !== 'done') throw new JobError('job-not-done', 'the analysis must finish before this action')
    if (actionLocks.has(id)) throw new JobError('action-running', 'another action is already running for this job')
    const cli = resolveCli(config)
    if (!cli) throw new JobError('cli-not-installed', 'the rea-video CLI is not installed')
    actionLocks.add(id)
    const logPath = logPathOf(id)
    const logStream = createWriteStream(logPath, { flags: 'a' })
    logStream.on('error', () => {})
    const writeLog = (chunk) => {
      try {
        logStream.write(chunk)
      } catch {
        // Logging must not fail the action.
      }
    }
    writeLog(`\n$ ${quoteArg(cli)} ${args.map(quoteArg).join(' ')}\n\n`)
    try {
      const outcome = await new Promise((resolvePromise, reject) => {
        const child = spawn(cli, args, {
          cwd: jobDir(id),
          env: process.env,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        })
        actionChildren.add(child)
        actionChildByJob.set(id, child)
        let stdout = ''
        let stderr = ''
        let settled = false
        const cleanup = () => {
          actionChildren.delete(child)
          if (actionChildByJob.get(id) === child) actionChildByJob.delete(id)
        }
        const finish = (value) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          cleanup()
          resolvePromise(value)
        }
        const timer = setTimeout(() => {
          try {
            child.kill('SIGTERM')
          } catch {
            // The process may already have exited.
          }
          const killTimer = setTimeout(() => {
            try {
              child.kill('SIGKILL')
            } catch {
              // The process may already have exited.
            }
          }, 5000)
          if (typeof killTimer.unref === 'function') killTimer.unref()
        }, timeoutMs)
        child.stdout?.on('data', (chunk) => {
          stdout += chunk
          writeLog(chunk)
        })
        child.stderr?.on('data', (chunk) => {
          stderr += chunk
          writeLog(chunk)
        })
        child.on('error', (error) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          cleanup()
          reject(error)
        })
        child.on('close', (code, signal) => finish({ code, signal, stdout, stderr }))
      })
      if (canceledActions.delete(id)) throw new JobError('action-canceled', 'action canceled')
      if (outcome.code !== 0) {
        const detail = (outcome.stderr || outcome.stdout || '').trim().split('\n').slice(-6).join('\n')
        throw new JobError('action-failed', detail || (outcome.signal ? `killed by ${outcome.signal}` : `exit code ${outcome.code}`))
      }
      return await getResult(id)
    } finally {
      actionLocks.delete(id)
      await new Promise((resolvePromise) => logStream.end(resolvePromise))
    }
  }

  async function planJob(id, raw = {}) {
    const input = raw && typeof raw === 'object' ? raw : {}
    const model = typeof input.model === 'string' ? input.model.trim() : ''
    if (model && !ENGINE.test(model)) throw new JobError('invalid-options', 'invalid model id')
    const mode = String(input.mode ?? '')
    const generate = String(input.generate ?? '')
    const strategy = String(input.strategy ?? '')
    if (!PLAN_MODES.has(mode)) throw new JobError('invalid-options', `unsupported plan mode: ${mode}`)
    if (!PLAN_GENERATES.has(generate)) throw new JobError('invalid-options', `unsupported generate option: ${generate}`)
    if (!PLAN_STRATEGIES.has(strategy)) throw new JobError('invalid-options', `unsupported strategy: ${strategy}`)
    const args = ['plan', outDirOf(id)]
    if (model) args.push('--model', model)
    if (mode) args.push('--mode', mode)
    if (generate) args.push('--generate', generate)
    if (strategy) args.push('--strategy', strategy)
    return runAction(id, args)
  }

  async function pdfJob(id) {
    return runAction(id, ['pdf', outDirOf(id)], { timeoutMs: 240000 })
  }

  /** Ask a running plan / PDF action to stop. */
  function cancelAction(id) {
    const child = actionChildByJob.get(id)
    if (!child) throw new JobError('no-action', 'no action is running for this job')
    canceledActions.add(id)
    try {
      child.kill('SIGTERM')
    } catch {
      // The process may already have exited.
    }
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        // The process may already have exited.
      }
    }, 5000)
    if (typeof timer.unref === 'function') timer.unref()
    return { id, status: 'canceling' }
  }

  async function status() {
    if (!commandCache || Date.now() - commandCache.at > 30000) {
      const pythonCandidates = ['python3.12', 'python3.11', 'python3.13', 'python3.10', 'python3.14', 'python3', 'python']
      const venvPython = process.platform === 'win32'
        ? join(managedVenv(), 'Scripts', 'python.exe')
        : join(managedVenv(), 'bin', 'python')
      const [cli, ffmpeg, ffprobe, pythonResults, asrAvailable] = await Promise.all([
        Promise.resolve(resolveCli(config)),
        commandVersion('ffmpeg', ['-version']),
        commandVersion('ffprobe', ['-version']),
        Promise.all(pythonCandidates.map(async (candidate) => ({
          candidate,
          version: await commandVersion(candidate, ['--version']),
        }))),
        commandOk(venvPython, ['-c', 'import importlib.util,sys; sys.exit(0 if importlib.util.find_spec("sherpa_onnx") else 1)']),
      ])
      const python = pythonResults.find((entry) => entry.version !== null) ?? null
      commandCache = {
        at: Date.now(),
        result: {
          cli: cli ? { available: true, path: cli } : { available: false, path: null },
          ffmpeg: ffmpeg ? { available: true, version: ffmpeg } : { available: false, version: null },
          ffprobe: ffprobe ? { available: true, version: ffprobe } : { available: false, version: null },
          python: python ? { available: true, version: python.version, command: python.candidate } : { available: false, version: null, command: null },
          asr: { available: asrAvailable },
        },
      }
    }
    return {
      ...commandCache.result,
      install: {
        ...installState,
        logTail: await readTail(installLog, 8000),
      },
      dshHome: dshHomeDir(),
      jobsDir: jobsDirectory,
      pluginDir: PLUGIN_ROOT,
    }
  }

  async function installCli(raw = {}) {
    if (installState.running) return installState
    if (process.platform === 'win32') {
      throw new JobError('unsupported-platform', 'run scripts/install_cli.sh in Git Bash, or follow references/setup.md on Windows')
    }
    const script = join(PLUGIN_ROOT, 'scripts', 'install_cli.sh')
    if (!existsSync(script)) throw new JobError('installer-missing', `installer not found: ${script}`)
    await mkdir(pluginDataDir(), { recursive: true })
    const logStream = createWriteStream(installLog, { flags: 'w' })
    logStream.on('error', () => {})
    const args = [script]
    if (raw && raw.asr === true) args.push('--asr')
    const child = spawn('bash', args, {
      cwd: PLUGIN_ROOT,
      env: { ...process.env, DSH_HOME: dshHomeDir(), REA_VIDEO_VENV: managedVenv() },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    installChild = child
    installState = { running: true, startedAt: Date.now(), finishedAt: null, error: null }
    child.stdout?.on('data', (chunk) => {
      try {
        logStream.write(chunk)
      } catch {
        // The install log must not fail the install.
      }
    })
    child.stderr?.on('data', (chunk) => {
      try {
        logStream.write(chunk)
      } catch {
        // The install log must not fail the install.
      }
    })
    const finish = (error) => {
      if (!installState.running) return
      installState = {
        running: false,
        startedAt: installState.startedAt,
        finishedAt: Date.now(),
        error: error ?? null,
      }
      installChild = null
      commandCache = null
      logStream.end()
    }
    child.on('error', (error) => finish(`spawn failed: ${String(error?.message ?? error)}`))
    child.on('close', (code, signal) => {
      if (code === 0) finish(null)
      else finish(signal ? `killed by ${signal}` : `exit code ${code}`)
    })
    return installState
  }

  async function recoverInterrupted() {
    await mkdir(jobsDirectory, { recursive: true })
    let entries = []
    try {
      entries = await readdir(jobsDirectory, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || !validId(entry.name)) continue
      try {
        const meta = await readMeta(entry.name)
        if (!meta) continue
        if (meta.status === 'running' || meta.status === 'queued') {
          const now = Date.now()
          await writeMeta(entry.name, {
            ...meta,
            status: 'failed',
            error: 'interrupted: the Host stopped while this job was running; start it again',
            finishedAt: now,
            updatedAt: now,
          })
        }
      } catch (error) {
        log('warn', `rea-video: cannot recover job ${entry.name}: ${String(error)}`)
      }
    }
  }

  function dispose() {
    disposed = true
    queue.length = 0
    for (const child of processes.values()) {
      try {
        child.kill('SIGTERM')
      } catch {
        // The process may already have exited.
      }
    }
    for (const child of actionChildren) {
      try {
        child.kill('SIGTERM')
      } catch {
        // The process may already have exited.
      }
    }
    if (installChild) {
      try {
        installChild.kill('SIGTERM')
      } catch {
        // The process may already have exited.
      }
    }
  }

  return {
    listJobs,
    getJob,
    getResult,
    uploadFromRequest,
    uploadSwapImage,
    startJob,
    cancelJob,
    deleteJob,
    planJob,
    pdfJob,
    cancelAction,
    resolveFile,
    status,
    installCli,
    recoverInterrupted,
    dispose,
  }
}
