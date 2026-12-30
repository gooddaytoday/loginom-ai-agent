/**
 * Cloud models an administrator can allow by name. `addresses` answer the questions, `signIn` lets a person in. Apart
 * from the gate, for the screens.
 */
export const cloudModels = {
  openai: {
    name: "OpenAI",
    addresses: ["https://api.openai.com", "https://chatgpt.com"],
    signIn: ["https://auth.openai.com"],
  },
  anthropic: { name: "Anthropic", addresses: ["https://api.anthropic.com"], signIn: [] },
  google: { name: "Google", addresses: ["https://generativelanguage.googleapis.com"], signIn: [] },
  xai: { name: "xAI", addresses: ["https://api.x.ai"], signIn: [] },
} as const satisfies Record<string, { name: string; addresses: readonly string[]; signIn: readonly string[] }>
