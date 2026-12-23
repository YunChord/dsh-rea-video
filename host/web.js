// ---------------------------------------------------------------------------
// Host HTTP surface for the rea-video web page.
//
// Everything the page needs goes through the same-origin `/api/rea-video`
// prefix: JSON RPC at `/rpc`, a streamed upload at `/upload`, a streamed
// remake-swap reference image at `/swap-image`, and read-only job files at
// `/jobs/<id>/files/<path>` (with Range support for video and audio). The page
// itself is a Client plugin; this module only serves data.
// ---------------------------------------------------------------------------
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { JobError } from './jobs.js'
import { clearVlmConfig, getVlmConfig, setVlmConfig, VlmConfigError } from './vlm-config.js'

/** Route prefix owned by this plugin. */
export const PREFIX = '/api/rea-video'

const MIME = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.markdown': 'text/markdown; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.srt': 'text/plain; charset=utf-8',
  '.ass': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.pdf': 'application/pdf',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
}))

function contentType(path) {
  const dot = path.lastIndexOf('.')
  const extension = dot >= 0 ? path.slice(dot).toLowerCase() : ''
  return MIME.get(extension) ?? 'application/octet-stream'
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function errorPayload(error) {
  if (error instanceof JobError || error instanceof VlmConfigError) {
    return { ok: false, error: { code: error.code, detail: error.detail } }
  }
  return { ok: false, error: { code: 'internal', detail: String(error?.message ?? error) } }
}

async function readJsonBody(req, limit = 1024 * 1024) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new JobError('body-too-large', 'request body is too large')
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.length === 0) return {}
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new JobError('invalid-request', `invalid JSON body: ${String(error?.message ?? error)}`)
  }
}

async function dispatch(body, jobs) {
  const op = String(body?.op ?? '')
  switch (op) {
    case 'status':
      return { ok: true, ...(await jobs.status()) }
    case 'setup.install':
      return { ok: true, install: await jobs.installCli(body) }
    case 'vlm.get':
      return { ok: true, config: await getVlmConfig() }
    case 'vlm.set':
      return { ok: true, config: await setVlmConfig(body) }
    case 'vlm.clear':
      return { ok: true, config: await clearVlmConfig() }
    case 'jobs.list':
      return { ok: true, jobs: await jobs.listJobs() }
    case 'jobs.get':
      return { ok: true, ...(await jobs.getJob(body.id)) }
    case 'jobs.result':
      return { ok: true, ...(await jobs.getResult(body.id)) }
    case 'jobs.start':
      return { ok: true, job: await jobs.startJob(body.id, body.options) }
    case 'jobs.cancel':
      return { ok: true, job: await jobs.cancelJob(body.id) }
    case 'jobs.delete':
      return { ok: true, ...(await jobs.deleteJob(body.id)) }
    case 'jobs.plan':
      return { ok: true, ...(await jobs.planJob(body.id, body.options)) }
    case 'jobs.pdf':
      return { ok: true, ...(await jobs.pdfJob(body.id)) }
    case 'jobs.actionCancel':
      return { ok: true, ...(await jobs.cancelAction(body.id)) }
    default:
      return { ok: false, error: { code: 'unknown-op', detail: `unknown operation: ${op}` } }
  }
}

async function serveFile(req, res, jobs, id, relativePath, download) {
  let target
  try {
    target = jobs.resolveFile(id, relativePath)
  } catch (error) {
    sendJson(res, 400, errorPayload(error))
    return
  }
  let info
  try {
    info = await stat(target)
  } catch {
    sendJson(res, 404, { ok: false, error: { code: 'file-not-found', detail: relativePath } })
    return
  }
  if (!info.isFile()) {
    sendJson(res, 404, { ok: false, error: { code: 'file-not-found', detail: relativePath } })
    return
  }

  const headers = {
    'content-type': contentType(target),
    'accept-ranges': 'bytes',
    'cache-control': 'no-cache',
  }
  if (download) {
    const filename = basename(target).replaceAll('"', '')
    headers['content-disposition'] = `attachment; filename="${filename}"`
  }

  const range = req.headers.range
  if (typeof range === 'string' && range.length > 0) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim())
    if (!match) {
      res.writeHead(416, { 'content-range': `bytes */${info.size}` })
      res.end()
      return
    }
    let start = match[1] === '' ? null : Number(match[1])
    let end = match[2] === '' ? null : Number(match[2])
    if (start === null && end === null) {
      res.writeHead(416, { 'content-range': `bytes */${info.size}` })
      res.end()
      return
    }
    if (start === null) {
      start = Math.max(0, info.size - end)
      end = info.size - 1
    } else if (end === null) {
      end = info.size - 1
    }
    if (Number.isFinite(end) && end >= info.size) end = info.size - 1
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= info.size || start > end) {
      res.writeHead(416, { 'content-range': `bytes */${info.size}` })
      res.end()
      return
    }
    res.writeHead(206, {
      ...headers,
      'content-range': `bytes ${start}-${end}/${info.size}`,
      'content-length': end - start + 1,
    })
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    const rangeStream = createReadStream(target, { start, end })
    rangeStream.on('error', () => res.destroy())
    rangeStream.pipe(res)
    return
  }

  res.writeHead(200, { ...headers, 'content-length': info.size })
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  const fileStream = createReadStream(target)
  fileStream.on('error', () => res.destroy())
  fileStream.pipe(res)
}

async function handle(req, res, jobs) {
  const url = new URL(req.url || '/', 'http://localhost')
  const path = url.pathname
  const suffix = path.startsWith(PREFIX) ? path.slice(PREFIX.length) : path

  if (suffix === '/rpc') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'method-not-allowed', detail: 'POST required' } })
      return
    }
    try {
      const body = await readJsonBody(req)
      sendJson(res, 200, await dispatch(body, jobs))
    } catch (error) {
      sendJson(res, 400, errorPayload(error))
    }
    return
  }

  if (suffix === '/upload') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'method-not-allowed', detail: 'POST required' } })
      return
    }
    try {
      const name = url.searchParams.get('name') ?? 'video.mp4'
      const job = await jobs.uploadFromRequest(req, name)
      sendJson(res, 200, { ok: true, job })
    } catch (error) {
      const status = error instanceof JobError && error.code === 'too-large' ? 413 : 400
      sendJson(res, status, errorPayload(error))
    }
    return
  }

  if (suffix === '/swap-image') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'method-not-allowed', detail: 'POST required' } })
      return
    }
    try {
      const id = url.searchParams.get('jobId') ?? ''
      const name = url.searchParams.get('name') ?? 'image.png'
      const image = await jobs.uploadSwapImage(id, req, name)
      sendJson(res, 200, { ok: true, image })
    } catch (error) {
      const status = error instanceof JobError && error.code === 'too-large' ? 413 : 400
      sendJson(res, status, errorPayload(error))
    }
    return
  }

  if (suffix.startsWith('/jobs/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { ok: false, error: { code: 'method-not-allowed', detail: 'GET or HEAD required' } })
      return
    }
    const rest = suffix.slice('/jobs/'.length).split('/')
    let id
    try {
      id = decodeURIComponent(rest[0] ?? '')
    } catch {
      sendJson(res, 400, { ok: false, error: { code: 'invalid-path', detail: 'invalid job id encoding' } })
      return
    }
    if (rest[1] !== 'files' || rest.length < 3) {
      sendJson(res, 404, { ok: false, error: { code: 'not-found', detail: path } })
      return
    }
    let relativePath
    try {
      relativePath = rest.slice(2).map((part) => decodeURIComponent(part)).join('/')
    } catch {
      sendJson(res, 400, { ok: false, error: { code: 'invalid-path', detail: 'invalid file path encoding' } })
      return
    }
    await serveFile(req, res, jobs, id, relativePath, url.searchParams.get('download') === '1')
    return
  }

  sendJson(res, 404, { ok: false, error: { code: 'not-found', detail: path } })
}

/**
 * Register the `/api/rea-video` prefix route on a context that carries webServer.
 * @param ctx - a context with `webServer` and `effect`.
 * @param jobs - the job service.
 * @param log - optional logger.
 */
export function registerWeb(ctx, { jobs, log = () => {} }) {
  const webServer = ctx.webServer
  if (!webServer || typeof webServer.register !== 'function') {
    log('warn', 'rea-video: webServer unavailable; the web page cannot reach the Host')
    return
  }
  ctx.effect(() => webServer.register({
    kind: 'prefix',
    path: PREFIX,
    handler: async (req, res) => {
      try {
        await handle(req, res, jobs)
      } catch (error) {
        if (!res.headersSent) sendJson(res, 500, errorPayload(error))
        else res.destroy()
      }
    },
  }), 'rea-video: web routes')
}
