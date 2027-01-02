# Портал веб-сервиса

Регистрация, вход и выдача мест для `agent.loginom.ai`. Установка — [deploy/web-service](../../deploy/web-service/README.md),
замысел — [план](../../docs/superpowers/plans/2027-01-02-web-service-accounts.md).

- `src/accounts.ts` — люди, сеансы, ссылки из писем, приглашения, кому какое место. SQLite, секреты только хешами.
- `src/places.ts` — какие места работают сейчас, очередь, остановка простаивающих.
- `src/server.ts`, `src/pages.ts` — страницы `/account/` и ответ `/check` для nginx.
- `src/helper.ts` — отдельный процесс с доступом к Docker. Портал этого доступа не имеет.
- `src/admin.ts` — приглашения и список людей.

```sh
bun run test
bun typecheck
```
