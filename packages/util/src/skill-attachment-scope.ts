export function isTurnScopedSkill(metadata: Readonly<Record<string, unknown>> | undefined, id: string): boolean {
  const skills = metadata?.turnScopedSkills
  return Array.isArray(skills) && skills.includes(id)
}
