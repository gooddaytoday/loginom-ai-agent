import { openAccounts, readEmail } from "./accounts"

// For the one who runs the service: docker exec loginom-web-portal bun admin.js <command>
const places = (process.env.PORTAL_PLACES ?? "").split(",").filter(Boolean).map(Number)
const accounts = openAccounts(process.env.PORTAL_DATABASE ?? "", places)
const [command, value = ""] = process.argv.slice(2)

const commands: Record<string, () => string | undefined> = {
  invite: () => `Приглашение: ${accounts.invite(value)}`,
  people: () =>
    accounts
      .people()
      .map((person) =>
        [
          person.email,
          person.place === null ? "ждёт места" : `место ${person.place}`,
          new Date(person.time_created).toISOString().slice(0, 10),
          person.time_blocked === null ? "" : "заблокирован",
        ].join("\t"),
      )
      .join("\n") || "Пока никого",
  // The place itself is stopped by its number: docker stop agent-place-<n>.
  block: () => report(accounts.block(readEmail(value) ?? "", true), "Заблокирован, сеансы закончены"),
  unblock: () => report(accounts.block(readEmail(value) ?? "", false), "Разблокирован"),
  release: () => (accounts.release(Number(value)) ? `Место ${value} снова свободно` : undefined),
}

const report = (found: { place: number | null } | undefined, text: string) =>
  found && `${text}${found.place === null ? "" : `, место ${found.place}`}`

const answer = Object.hasOwn(commands, command ?? "") ? commands[command]() : undefined
accounts.close()
console.log(answer ?? "Команды: invite <заметка>, people, block <почта>, unblock <почта>, release <номер пустого места>")
process.exit(answer ? 0 : 1)
