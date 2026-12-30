import { Product } from "@loginom-ai-agent/product"

export const wslCliHome = "$HOME/.local/share/loginom-ai-agent-wsl"

export const wslCliExecutable = `bin/${Product.cliExecutable}`

export const wslCliPath = `${wslCliHome}/current/${wslCliExecutable}`

// The CLI takes its profile from these variables (product/src/cli-profile.ts). Desktop's server and the setup command
// it copies both clear them, so a value exported in the user's terminal cannot send setup to a profile the server
// never reads.
export const wslCliProfileVariables = ["LOGINOM_AI_AGENT_CLI_PROFILE", "XDG_CONFIG_HOME"]

export const wslSetupCommand = [
  "env",
  ...wslCliProfileVariables.flatMap((name) => ["-u", name]),
  `"${wslCliPath}"`,
  "loginom setup",
].join(" ")
