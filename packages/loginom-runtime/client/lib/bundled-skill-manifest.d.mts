export function bundledSkillInventory(files: { path: string; sha256: string }[]): {
  name: string
  files: { path: string; sha256: string }[]
  digest: string
}[]

export function verifyBundledSkillDigests(resources: string): Promise<ReturnType<typeof bundledSkillInventory>>

export function verifyBundledSkills(resources: string, options?: { mode?: "installed" | "source" }): Promise<{
  name: string
  files: { path: string; sha256: string }[]
  digest: string
  directory: string
  location: string
  content: string
  references: Record<string, string>
}[]>
