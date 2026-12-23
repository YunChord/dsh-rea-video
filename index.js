// ---------------------------------------------------------------------------
// dsh-rea-video — Host half.
//
// Registers the bundled `rea-video` skill with the DeepSeek Harness skill
// registry, exposes the plugin's paths and the installed CLI path to shell
// tool calls through managed DSH_* variables, and serves the web page's job
// API under /api/rea-video. The Python CLI itself lives in `python/`;
// `scripts/install_cli.sh` installs it into a private virtual environment
// under $DSH_HOME/rea-video/venv. Nothing is installed at plugin activation.
// ---------------------------------------------------------------------------
import { registerSkill } from './host/skill.js'
import { registerShellEnv } from './host/env.js'
import { createJobService } from './host/jobs.js'
import { registerWeb } from './host/web.js'
import { createCapsuleService } from './host/capsule.js'
import { registerCapsuleWeb } from './host/capsule-web.js'

/** Cordis plugin identity. */
export const name = 'rea-video'

/** The skill registry is the one required service. */
export const inject = ['skills']

/**
 * Mount the skill and the optional shell environment facts.
 * @param ctx - plugin context carrying `skills`.
 * @param config - row config; supports optional `cliPath`.
 */
export function apply(ctx, config = {}) {
  const settings = config !== null && typeof config === 'object' ? config : {}
  if (settings.cliPath !== undefined && typeof settings.cliPath !== 'string') {
    throw new Error('rea-video: config.cliPath must be an absolute executable path (string)')
  }
  const log = (level, message) => {
    const logger = ctx.logger
    if (logger && typeof logger[level] === 'function') logger[level](message)
  }

  registerSkill(ctx, settings)
  registerShellEnv(ctx, settings)

  const jobs = createJobService(settings, log)
  ctx.effect(() => () => jobs.dispose(), 'rea-video: job runner')
  const capsule = createCapsuleService(settings, jobs, log)
  ctx.effect(() => () => capsule.dispose(), 'rea-video: capsule job runner')
  void jobs.recoverInterrupted().catch((error) => {
    log('warn', `rea-video: could not recover interrupted jobs: ${String(error)}`)
  })
  void capsule.recoverInterrupted().catch((error) => {
    log('warn', `rea-video: could not recover interrupted capsule jobs: ${String(error)}`)
  })
  // Copy the bundled Capsule Cinema runtime into the managed data directory on
  // activation. The copy is local and does not install Python dependencies.
  void capsule.ensureRuntime().catch((error) => {
    log('warn', `rea-video: could not prepare Capsule Cinema runtime: ${String(error?.message ?? error)}`)
  })

  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (webCtx) => {
      registerWeb(webCtx, { jobs, log })
      registerCapsuleWeb(webCtx, { capsule, log })
    })
  } else {
    registerWeb(ctx, { jobs, log })
    registerCapsuleWeb(ctx, { capsule, log })
  }
}
