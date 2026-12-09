import { cp } from "node:fs/promises"
import { join } from "node:path"
import { productSkillsDirectory } from "@loginom-ai-agent/product/skills"
import { resourceInventory } from "../../../loginom-runtime/src/resource-inventory.mjs"

export async function copyProductSkillsFixture(resources: string) {
  await cp(productSkillsDirectory, join(resources, "skills"), { recursive: true })
  return (await resourceInventory(resources)).filter((file) => file.path.startsWith("skills/"))
}
