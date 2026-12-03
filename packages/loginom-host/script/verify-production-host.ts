export async function verifyProductionHost(bundle: string) {
  const source = await Bun.file(bundle).text()
  if (source.includes("con08-fault")) throw Error("RELEASE_CON08_FIXTURE_PRESENT")
  if (source.includes("con03-help-auth")) throw Error("RELEASE_CON03_FIXTURE_PRESENT")
}
