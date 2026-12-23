// Load and register the bundled skills.
//
// Each skill body is read from `skills/<name>/SKILL.md` at activation and its
// resource base is that skill directory, so references and relative links
// resolve exactly as they do for filesystem-installed skills.
//
// Every skill is registered in two places:
//   - the Host's global layer, so it is visible to any scope without a
//     same-name skill; and
//   - each live agent's own scope, because the standard preset mounts a
//     filesystem skill provider in that scope, and a nearer layer shadows a
//     global skill outright. The agent-scope runtime registration (rank 250)
//     wins over the user's ~/.agents/skills copy (rank 500) while a project
//     skill in the same layer can still override it.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const SKILLS = [
  { name: 'rea-video', dir: join(ROOT, 'skills', 'rea-video') },
  { name: 'capsule-cinema', dir: join(ROOT, 'skills', 'capsule-cinema') },
]

/** Parse the small YAML frontmatter used by SKILL.md. */
function parseSkill(raw, file) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw)
  if (!match) throw new Error(`${file} has no YAML frontmatter`)
  const metadata = match[1]
  const read = (key) => {
    const line = new RegExp(`^${key}:[ \\t]*(.+)$`, 'm').exec(metadata)
    return line ? line[1].trim().replace(/^["']|["']$/g, '') : undefined
  }
  const name = read('name')
  const description = read('description')
  if (!name || !description) throw new Error(`${file} needs frontmatter name and description`)
  return { name, description, content: raw.slice(match[0].length).trim() }
}

function loadDefinitions() {
  const definitions = []
  for (const skill of SKILLS) {
    const file = join(skill.dir, 'SKILL.md')
    if (!existsSync(file)) throw new Error(`${skill.name}: SKILL.md is missing at ${file}`)
    const parsed = parseSkill(readFileSync(file, 'utf8'), file)
    if (parsed.name !== skill.name) {
      throw new Error(`${skill.name}: ${file} declares "${parsed.name}", expected "${skill.name}"`)
    }
    definitions.push({
      name: parsed.name,
      description: parsed.description,
      content: parsed.content,
      source: 'bundled',
      provider: 'dsh-rea-video',
      path: file,
      resourceBase: { kind: 'directory', path: skill.dir },
      invocation: { modelInvocable: true, userInvocable: true },
    })
  }
  return definitions
}

function skillsOf(context) {
  if (!context) return undefined
  if (typeof context.get === 'function') return context.get('skills')
  return context.skills
}

/**
 * Register the bundled skills globally and in every live agent's scope.
 * @param ctx - plugin context with `skills`.
 * @param config - unused; accepted for symmetry with the plugin entry.
 */
export function registerSkill(ctx, config = {}) {
  const definitions = loadDefinitions()

  for (const definition of definitions) {
    ctx.effect(() => ctx.skills.register(definition), `${definition.name}: register bundled skill (global)`)
  }

  const agentDisposers = new Map()

  const registerForAgent = (agent) => {
    if (!agent || agentDisposers.has(agent)) return
    const agentSkills = skillsOf(agent.ctx)
    if (!agentSkills || typeof agentSkills.register !== 'function') return
    const disposers = []
    try {
      for (const definition of definitions) {
        disposers.push(agent.ctx.effect(
          () => agentSkills.register(definition),
          `${definition.name}: register bundled skill (agent)`,
        ))
      }
      agentDisposers.set(agent, disposers)
    } catch (error) {
      for (const dispose of disposers) {
        try {
          dispose()
        } catch {
          // Ignore partial cleanup.
        }
      }
      if (ctx.logger && typeof ctx.logger.warn === 'function') {
        ctx.logger.warn(`could not register bundled skills in agent ${String(agent.id)}: ${String(error)}`)
      }
    }
  }

  const registerExistingAgents = (agents) => {
    if (!agents || typeof agents.list !== 'function') return
    for (const agent of agents.list()) registerForAgent(agent)
  }

  ctx.effect(() => {
    const offCreated = typeof ctx.on === 'function'
      ? ctx.on('agent/created', ({ agent }) => { registerForAgent(agent) })
      : undefined
    const offDisposed = typeof ctx.on === 'function'
      ? ctx.on('agent/disposed', ({ agent }) => { agentDisposers.delete(agent) })
      : undefined

    // The plugin can be installed while sessions are already open, so cover
    // existing agents as well as agents created later. `ctx.inject` waits for
    // the optional `agents` service and runs immediately when it is mounted.
    if (typeof ctx.inject === 'function') {
      ctx.inject(['agents'], (agentsCtx) => { registerExistingAgents(agentsCtx.agents) })
    } else if (typeof ctx.get === 'function') {
      registerExistingAgents(ctx.get('agents'))
    }

    return () => {
      if (typeof offCreated === 'function') offCreated()
      if (typeof offDisposed === 'function') offDisposed()
      for (const disposers of agentDisposers.values()) {
        for (const dispose of disposers) {
          try {
            dispose()
          } catch {
            // The agent may already have disposed its own context.
          }
        }
      }
      agentDisposers.clear()
    }
  }, 'rea-video: per-agent skill registration')
}
