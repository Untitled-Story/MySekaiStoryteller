import type {
  EffectBehaviorFactory,
  EffectInstance,
  NatsumeAnimationEvent,
  NatsumeNode,
  NatsumeRuntime,
  ScriptIdentity
} from '@untitled-story/natsume'

// Host behaviour that Project SEKAI effect packages expect from their game. Natsume does not run
// the original C# scripts, so the few they rely on are replaced here.

const SCENARIO_EFFECTOR: ScriptIdentity = {
  assembly: 'Assembly-CSharp',
  namespace: 'Sekai',
  className: 'ScenarioEffector'
}

const PARTICLE_SHADER_SETTINGS: ScriptIdentity = {
  assembly: 'Assembly-CSharp',
  namespace: 'Sekai.Core.Live',
  className: 'ParticleShaderSettings'
}

// Sorting layer ID that Project SEKAI renderers use without describing it in the package.
export const SEKAI_SORTING_LAYERS: Readonly<Record<string, number>> = { '-348333445': 1 }

const PLAY_PARTICLE_EVENT: string = 'OnPlayParticle'
const STOP_PARTICLE_EVENT: string = 'OnStopParticle'
// Sound cues. Story playback has its own audio, so the effect's cues are acknowledged and dropped.
const SOUND_EVENTS: ReadonlySet<string> = new Set([
  'OnPlaySE',
  'OnPlayEnvironmentSE',
  'OnStopEnvironmentSE',
  'OnSetEnvironmentSEFadeTime'
])

export function registerSekaiScripts(runtime: NatsumeRuntime): void {
  // Animations drive `mode`; the original script only forwards it to a shader keyword.
  runtime.registerScript(PARTICLE_SHADER_SETTINGS, () => ({}), {
    animatedFields: { mode: 'int' }
  })
  runtime.registerScript(SCENARIO_EFFECTOR, ({ effect, node }) => ({
    onAnimationEvent: (event: NatsumeAnimationEvent): boolean =>
      handleScenarioEvent(effect, node, event)
  }))
}

function handleScenarioEvent(
  effect: EffectInstance,
  owner: NatsumeNode,
  event: NatsumeAnimationEvent
): boolean {
  if (SOUND_EVENTS.has(event.name)) return true
  if (event.name !== PLAY_PARTICLE_EVENT && event.name !== STOP_PARTICLE_EVENT) return false

  const target: NatsumeNode | undefined = findDescendant(effect, owner, event.stringParameter)
  if (!target) return false
  const systems = effect.particleSystems.filter(
    (system): boolean => !system.timelineControlled && isWithin(effect, system.nodeId, target)
  )

  if (event.name === PLAY_PARTICLE_EVENT) {
    for (const system of systems) effect.playParticleSystem(system.id, { withChildren: false })
    return true
  }
  // Natsume can only stop emission for the whole effect, so a partial stop is left unhandled.
  const coversEverything: boolean =
    systems.length ===
    effect.particleSystems.filter((system): boolean => !system.timelineControlled).length
  if (!coversEverything) return false
  effect.stop('drain')
  return true
}

function findDescendant(
  effect: EffectInstance,
  owner: NatsumeNode,
  name: string
): NatsumeNode | undefined {
  return effect.nodes.find(
    (node: NatsumeNode): boolean => node.name === name && isDescendantOf(node, owner)
  )
}

function isWithin(effect: EffectInstance, nodeId: number, ancestor: NatsumeNode): boolean {
  const node: NatsumeNode | undefined = effect.getNode(nodeId)
  return node !== undefined && (node === ancestor || isDescendantOf(node, ancestor))
}

function isDescendantOf(node: NatsumeNode, ancestor: NatsumeNode): boolean {
  for (let current = node.parent; current; current = current.parent) {
    if (current === ancestor) return true
  }
  return false
}

// Effects are authored with groups that Unity moves, and Project SEKAI cancels that movement so the
// effect stays at the stage origin. This overlays each selected node on its parent.
export function createAlignBehavior(patterns: readonly string[]): EffectBehaviorFactory {
  return ({ effect }) => {
    const targets: NatsumeNode[] = effect.nodes.filter((node: NatsumeNode): boolean =>
      patterns.some((pattern: string): boolean => matchesNodePath(node, pattern))
    )
    const align = (): void => {
      for (const node of targets) {
        const parent: NatsumeNode | undefined = node.parent
        if (!parent) continue
        const position = node.containerPosition
        const origin = parent.containerPosition
        node.setRenderOffset({ x: origin.x - position.x, y: origin.y - position.y })
      }
    }
    const clear = (): void => {
      for (const node of targets) node.setRenderOffset(null)
    }
    return { onEnable: align, lateUpdate: align, onDisable: clear, destroy: clear }
  }
}

// Paths start below the entry root, so `root/*` selects the children of the entry's `root` node.
function matchesNodePath(node: NatsumeNode, pattern: string): boolean {
  const names: string[] = []
  for (let current: NatsumeNode | undefined = node; current?.parent; current = current.parent) {
    names.unshift(current.name)
  }
  const segments: string[] = pattern.split('/')
  return (
    names.length === segments.length &&
    segments.every((segment: string, index: number): boolean => {
      return segment === '*' || segment === names[index]
    })
  )
}

// Effects are authored with emitter groups that sit at different offsets (RectLayout positions,
// translated nodes). They are meant to overlap at the effect's origin, so every outermost rendered
// group is drawn at the origin of its entry root. Only the render is shifted: particle state, nested
// offsets inside a group and depth keep the authored values. Natsume's playground uses the same
// grouping as a preview hypothesis; it is not recovered game behaviour.
export const createOverlayBehavior: EffectBehaviorFactory = ({ effect }) => {
  const rendered: ReadonlySet<number> = new Set(
    effect.renderedNodes.map((node: NatsumeNode): number => node.id)
  )
  const groups = new Map<number, NatsumeNode>()
  for (const node of effect.renderedNodes) {
    let group: NatsumeNode = node
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (rendered.has(parent.id)) group = parent
    }
    groups.set(group.id, group)
  }

  const overlay = (): void => {
    for (const group of groups.values()) {
      let root: NatsumeNode = group
      while (root.parent) root = root.parent
      const origin = root.containerPosition
      const position = group.containerPosition
      group.setRenderOffset({ x: origin.x - position.x, y: origin.y - position.y })
    }
  }
  const clear = (): void => {
    for (const group of groups.values()) group.setRenderOffset(null)
  }
  return { onEnable: overlay, lateUpdate: overlay, onDisable: clear, destroy: clear }
}
