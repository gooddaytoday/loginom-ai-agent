export const modelServerIDFamily = {
  prefix: "loginom-model-server-",
  suffixCharacters: "0123456789abcdef",
  suffixLength: 64,
}
export const providerPrefix = modelServerIDFamily.prefix
const hashPattern = new RegExp(`^[${modelServerIDFamily.suffixCharacters}]{${modelServerIDFamily.suffixLength}}$`, "u")

export function isModelServerID(id: string) {
  return id.startsWith(providerPrefix) && hashPattern.test(id.slice(providerPrefix.length))
}
