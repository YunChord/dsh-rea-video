// Shell environment facts for the bundled CLI.
//
// The skill runs `rea-video` through bash. A managed install lives outside the
// user's PATH, so the skill needs to know where the plugin's files and the
// installed executable are. These values are rebuilt on every shell call; an
// install performed by one call is visible to the next one without restarting
// the plugin or the Host.
import { accessSync, constants, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))

/** Absolute directory of the installed plugin. */
export const PLUGIN_ROOT = ROOT
const CONTRIBUTOR = 'dsh-rea-video'

/** Managed shell variable names. */
export const ENV = {
  home: 'DSH_REA_VIDEO_HOME',
  cli: 'DSH_REA_VIDEO_CLI',
  venv: 'DSH_REA_VIDEO_VENV',
  capsuleRoot: 'DSH_CAPSULE_CINEMA_ROOT',
  capsulePython: 'DSH_CAPSULE_CINEMA_PYTHON',
}

/** DSH home directory as seen by the Host process. */
export function dshHomeDir() {
  const configured = process.env.DSH_HOME
  return configured && configured.length > 0 ? configured : join(homedir(), '.dsh')
}

/** Plugin-owned data directory under the DSH home. */
export function pluginDataDir() {
  return join(dshHomeDir(), 'rea-video')
}

/** Directory where the plugin-backed Capsule Cinema runtime is installed. */
export function capsuleRootDir() {
  return join(pluginDataDir(), 'capsule-cinema')
}

/** Private Python environment for the Capsule Cinema runtime. */
export function capsuleVenv() {
  return join(pluginDataDir(), 'capsule-venv')
}

/** Python executable inside the Capsule Cinema virtual environment. */
export function capsulePython() {
  return process.platform === 'win32'
    ? join(capsuleVenv(), 'Scripts', 'python.exe')
    : join(capsuleVenv(), 'bin', 'python')
}

/** Bundled Capsule Cinema source snapshot shipped with the plugin. */
export function capsuleTemplateDir() {
  return join(ROOT, 'capsule-cinema')
}

function expandHome(path) {
  if (path === '~') return homedir()
  if (path.startsWith('~/') || path.startsWith('~\\')) return join(homedir(), path.slice(2))
  return path
}

function isExecutableFile(path) {
  try {
    if (!statSync(path).isFile()) return false
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** Directory of the managed virtual environment. */
export function managedVenv() {
  return join(pluginDataDir(), 'venv')
}

/** Executable installed by scripts/install_cli.sh. */
export function managedCli() {
  return process.platform === 'win32'
    ? join(managedVenv(), 'Scripts', 'rea-video.exe')
    : join(managedVenv(), 'bin', 'rea-video')
}

/** Find an executable on the Host's PATH, as a shell would. */
function findOnPath(command) {
  const path = process.env.PATH ?? ''
  const extensions = process.platform === 'win32'
    ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';')
    : ['']
  for (const directory of path.split(delimiter)) {
    if (directory.length === 0) continue
    for (const extension of extensions) {
      const candidate = join(directory, command + extension)
      if (isExecutableFile(candidate)) return candidate
    }
  }
  return undefined
}

/**
 * Resolve the CLI executable for this call.
 * Order: explicit config, managed venv, then PATH.
 * @param config - plugin row config.
 * @returns absolute executable path, or undefined when none is available.
 */
export function resolveCli(config = {}) {
  const configured = typeof config.cliPath === 'string' ? config.cliPath.trim() : ''
  if (configured.length > 0) {
    const path = expandHome(configured)
    if (isExecutableFile(path)) return path
  }
  const managed = managedCli()
  if (isExecutableFile(managed)) return managed
  return findOnPath('rea-video')
}

/**
 * Register the DSH_* variables when the shell environment registry exists.
 * @param ctx - plugin context.
 * @param config - plugin row config.
 */
export function registerShellEnv(ctx, config = {}) {
  const mount = (envCtx) => {
    const shellEnv = typeof envCtx.get === 'function' ? envCtx.get('shellEnv') : envCtx.shellEnv
    if (!shellEnv || typeof shellEnv.register !== 'function') return
    envCtx.effect(() => shellEnv.register({
      name: CONTRIBUTOR,
      variables: {
        [ENV.home]: {
          description: 'Directory of the installed dsh-rea-video plugin (bundled skill, CLI source and installer).',
        },
        [ENV.venv]: {
          description: 'Managed virtual environment where the bundled rea-video CLI is installed.',
        },
        [ENV.cli]: {
          description: 'Executable path of the installed rea-video CLI, when one is available.',
        },
        [ENV.capsuleRoot]: {
          description: 'Directory of the plugin-installed Capsule Cinema runtime (skill, scripts, capsules and outputs).',
        },
        [ENV.capsulePython]: {
          description: 'Python executable of the managed Capsule Cinema virtual environment.',
        },
      },
      resolve() {
        const values = {
          [ENV.home]: ROOT,
          [ENV.venv]: managedVenv(),
          [ENV.capsuleRoot]: capsuleRootDir(),
          [ENV.capsulePython]: capsulePython(),
        }
        const cli = resolveCli(config)
        if (cli !== undefined) values[ENV.cli] = cli
        return values
      },
    }), 'rea-video: shell environment')
  }
  if (typeof ctx.inject === 'function') {
    ctx.inject(['shellEnv'], mount)
  } else {
    mount(ctx)
  }
}
