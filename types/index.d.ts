/** A file behind the claudeMd block, as prompt.context handed it. */
export type StartFile = {
  path: string
  kind: string
  parent?: string
  chars: number
}

/** A file the engine attached later (a nested CLAUDE.md under a subdirectory). */
export type NestedFile = { path: string; at: number }

/** A memory file as the /context breakdown counts it. */
export type UsageFile = { path: string; type: string; tokens: number }

/** An instruction file (or a skill's SKILL.md, then `skill` names it) found on disk, loaded or not. */
export type ScanFile = { path: string; size: number; skill?: string }

/** A skill the context lists, as the /context breakdown counts it. */
export type SkillInfo = { name: string; source: string; plugin?: string; tokens: number }

declare module 'claude-code' {
  interface PluginState {
    'loaded-instructions': {
      start: Shaped<StartFile[]>
      nested: Shaped<NestedFile[]>
      usage: Shaped<UsageFile[]>
      usageAt: number
      scan: Shaped<ScanFile[]>
      scanRoot: string
      isOnlyLoaded: boolean
      skills: Shaped<SkillInfo[]>
      home: string
    }
  }
}
