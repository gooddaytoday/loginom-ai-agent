export function fixtureCredentials() {
  const { GATE_C_FIXTURE_USER: user, GATE_C_FIXTURE_PASSWORD: password } = process.env
  if ((user !== "first-user" && user !== "second-user") || password !== "fixture-password") {
    console.error("Gate C requires the Loginom fixture credentials")
    process.exit(2)
  }
  return { user, password }
}
