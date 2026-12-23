// ---------------------------------------------------------------------------
// Host HTTP surface for the Capsule Cinema panel.
//
// Same-origin prefix `/api/capsule-cinema`:
//   POST /rpc                     JSON RPC for status, config, catalog, jobs
//   POST /upload/package?name=... streamed .zip upload for capsule packages
//   GET/HEAD /files/<scope>/<path> read files under managed `output` or `packages`
// ---------------------------------------------------------------------------
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename, resolve, sep } from 'node:path'
import { JobError } from './jobs.js'
import { saveCapsulePackageUpload } from './capsule.js'

export const CAPSULE_PREFIX = '/api/capsule-cinema'

const MIME = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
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
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.zip': 'application/zip',
  '.video-capsule': 'application/zip',
  '.pdf': 'application/pdf',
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
  if (error instanceof JobError) {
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

async function dispatch(body, capsule) {
  const op = String(body?.op ?? '')
  switch (op) {
    case 'status':
      return { ok: true, status: await capsule.status() }
    case 'jimeng.status':
      return { ok: true, jimeng: await capsule.jimengStatus() }
    case 'config.get':
      return { ok: true, config: await capsule.getConfig() }
    case 'config.set':
      return { ok: true, config: await capsule.setConfig(body) }
    case 'catalog.list':
      return { ok: true, catalog: await capsule.listCapsules() }
    case 'catalog.show':
      return { ok: true, ...(await capsule.showCapsule(body.name)) }
    case 'capsule.pack':
      return { ok: true, ...(await capsule.packCapsule(body.name)) }
    case 'capsule.install':
      return { ok: true, installed: await capsule.installCapsule(body.file) }
    case 'jobs.list':
      return { ok: true, jobs: await capsule.listJobs() }
    case 'jobs.get':
      return { ok: true, ...(await capsule.getJob(body.id)) }
    case 'jobs.start':
      return { ok: true, job: await capsule.startJob(body.kind, body.params) }
    case 'jobs.cancel':
      return { ok: true, ...(await capsule.cancelJob(body.id)) }
    case 'jobs.delete':
      return { ok: true, ...(await capsule.deleteJob(body.id)) }
    default:
      return { ok: false, error: { code: 'unknown-op', detail: `unknown operation: ${op}` } }
  }
}

async function serveFile(req, res, target, download) {
  let info
  try {
    info = await stat(target)
  } catch {
    sendJson(res, 404, { ok: false, error: { code: 'file-not-found', detail: 'file not found' } })
    return
  }
  if (!info.isFile()) {
    sendJson(res, 404, { ok: false, error: { code: 'file-not-found', detail: 'file not found' } })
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
    const stream = createReadStream(target, { start, end })
    stream.on('error', () => res.destroy())
    stream.pipe(res)
    return
  }
  res.writeHead(200, { ...headers, 'content-length': info.size })
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  const stream = createReadStream(target)
  stream.on('error', () => res.destroy())
  stream.pipe(res)
}

function resolveScopedFile(capsule, scope, relativePath) {
  const roots = {
    output: capsule.capsuleOutputDir(),
    packages: capsule.capsulePackagesDir(),
  }
  const root = roots[scope]
  if (!root) throw new JobError('invalid-path', 'unknown file scope')
  const rootResolved = resolve(root)
  const target = resolve(rootResolved, relativePath)
  if (target !== rootResolved && !target.startsWith(`${rootResolved}${sep}`)) {
    throw new JobError('invalid-path', 'path is outside the allowed directory')
  }
  return target
}

async function handle(req, res, capsule) {
  const url = new URL(req.url || '/', 'http://localhost')
  const path = url.pathname
  const suffix = path.startsWith(CAPSULE_PREFIX) ? path.slice(CAPSULE_PREFIX.length) : path

  if (suffix === '/rpc') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'method-not-allowed', detail: 'POST required' } })
      return
    }
    try {
      const body = await readJsonBody(req)
      sendJson(res, 200, await dispatch(body, capsule))
    } catch (error) {
      sendJson(res, 400, errorPayload(error))
    }
    return
  }

  if (suffix === '/upload/package') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: { code: 'method-not-allowed', detail: 'POST required' } })
      return
    }
    try {
      const uploaded = await saveCapsulePackageUpload(req, url.searchParams.get('name') || 'capsule.zip')
      sendJson(res, 200, { ok: true, ...uploaded })
    } catch (error) {
      const status = error instanceof JobError && error.code === 'too-large' ? 413 : 400
      sendJson(res, status, errorPayload(error))
    }
    return
  }

  if (suffix.startsWith('/files/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { ok: false, error: { code: 'method-not-allowed', detail: 'GET or HEAD required' } })
      return
    }
    const rest = suffix.slice('/files/'.length).split('/')
    const scope = rest.shift() || ''
    let relativePath
    try {
      relativePath = rest.map((part) => decodeURIComponent(part)).join('/')
    } catch {
      sendJson(res, 400, { ok: false, error: { code: 'invalid-path', detail: 'invalid file path encoding' } })
      return
    }
    let target
    try {
      target = resolveScopedFile(capsule, scope, relativePath)
    } catch (error) {
      sendJson(res, 400, errorPayload(error))
      return
    }
    await serveFile(req, res, target, url.searchParams.get('download') === '1')
    return
  }

  sendJson(res, 404, { ok: false, error: { code: 'not-found', detail: path } })
}

/**
 * Register the Capsule Cinema HTTP prefix on a context carrying webServer.
 * @param ctx - context with `webServer` and `effect`.
 * @param capsule - Capsule service created by createCapsuleService.
 * @param log - optional logger.
 */
export function registerCapsuleWeb(ctx, { capsule, log = () => {} }) {
  const webServer = ctx.webServer
  if (!webServer || typeof webServer.register !== 'function') {
    log('warn', 'rea-video: webServer unavailable; the Capsule Cinema page cannot reach the Host')
    return
  }
  ctx.effect(() => webServer.register({
    kind: 'prefix',
    path: CAPSULE_PREFIX,
    handler: async (req, res) => {
      try {
        await handle(req, res, capsule)
      } catch (error) {
        if (!res.headersSent) sendJson(res, 500, errorPayload(error))
        else res.destroy()
      }
    },
  }), 'rea-video: capsule web routes')
}
