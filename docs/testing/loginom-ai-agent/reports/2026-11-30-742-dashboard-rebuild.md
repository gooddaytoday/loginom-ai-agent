# Пересборка офлайн-комплекта Loginom 7.4.2 с Dashboard

Собран новый комплект Linux amd64 из прежнего Enterprise tar и Dashboard с ревизии `198d927c4d770e7c246d2fd5e708baccc63c4929`. Исходный Enterprise tar и `offline-host.tar` взяты из предыдущего архива и не менялись. Чистая установка в QEMU на Ubuntu 24.04 прошла без выхода в интернет, повторный запуск установщика сохранил контейнеры. Публикация Dashboard из установленного Desktop и проверка на Ubuntu 26.04 в этот прогон не входят.

## Входы

- Исходники Dashboard: `198d927c4d770e7c246d2fd5e708baccc63c4929`, сообщение `Merge pull request #1556 from gooddaytoday/dashboard-save-hint`.
- Enterprise `loginom-release-7.4.2-6e72ef0f1824.tar`: SHA-256 `c46b25113439a30c719b0e9b52c68d8361922fe6d0980a7c12e6956ade7e04d8`.
- `offline-host.tar`: SHA-256 `44ff38c85d90d74f943de9fb6319384eeafee4dcff2f4eb6735870b9ba6218cd`.
- Сборка: Bun 1.3.14, Node 24.19.0 (SHA-256 `bc17c508ffeed0ec622934f9b7fa72f8e78da65350e63c3eceb56fa688aa5e12`), Chromium revision 1246 (SHA-256 `1e0652a37f41d22ca22066c40896398cb7acce71f2746028061064369b299ab9`). Docker на машине сборки — 28.0.4. В госте комплект сам поставил Docker Engine 29.10.0 и Compose 5.8.0.

## Артефакты

- Оболочка до gzip: 16 994 из 17 000 байт. SHA-256 `b622d60c07e3af4c1daab6f4aebfb47aaece8bf8b633c67edeb147e7dc2306f2`. SRI `sha384-61CVWdbgI2j/RGqr2Cyni7Zt87fQZENeeDou+CYAU3HcbtqrTY5PFjDEQnnnK/7u`.
- `loginom-dashboard-74d224066546bd97.tar.gz`: SHA-256 `939438e738e4a2a6cd28f735fb1b5d566fdf36214b1f211c50f6e0a0271962f2`. Образ linux/amd64 `sha256:a6554491839e94e8384bc9e7a640b6fd0022627311bbfe52e57e6f5077e3dbee`, тег `loginom-dashboard:74d224066546bd97`.
- `loginom-release-7.4.2-6e72ef0f1824-dashboard-m7.tar`: SHA-256 `4129f947f50ff973a713eccf595e3247767b76d56cc8d8f57925f23c5a77a4ec`. Этот хеш записан в `expected` установщика из комплекта. Хеш `offline-host.tar` в установщике не менялся.
- Внешний архив `loginom-7.4.2-with-dashboards-offline.tar.gz`: SHA-256 `037e8bb3dc147fe2d1f6b4dc46c8c546229fedc7d6ba9c9153d9db92a4ed78ad`.
- Тестовый DEB Desktop 0.4.5 из той же ревизии: SHA-256 `743191715ff808eb2da343253bac29b630414159fc73d8b13e6dbbc2498461d9`. В гостевую установку он не ставился.

## Проверки сборки

- `bun typecheck` прошёл. `bun run test` дал 182 теста без отказов: покрытие web 50, workers 36 и остальные 96. Покрытие web: строки 98,50%, функции 95,24%. Покрытие workers: строки 97,90%, функции 91,30%.
- Полный `bun run test:browser` при длинном `TMPDIR` дал 249 из 273. Отказы самопроверки были из-за слишком длинного пути сокета Chromium: домашний каталог проверки лежал в длинном временном каталоге. После повтора с `TMPDIR=/tmp/d742` эти сценарии прошли. Отказы кликов и два сценария `fetch` к своему origin прошли при повторе по одному. Все 273 сценария прошли хотя бы раз. Единого зелёного прогона полного набора нет.
- `bash -n` и ShellCheck без предупреждений прошли для упаковщика, `dashboard-742.sh`, `test-pack.sh` и `normalize-m7-image.sh`. `test-pack.sh` дал два побайтно совпадающих архива и отклонил чужой Dashboard. `test-m7-image.sh` подтвердил чтение образа непривилегированными UID. Установщик комплекта по `bash -n` и ShellCheck уровня warning чист. Замечания info в нём были и раньше, пин их не добавил.

## Установка в QEMU

- Чистая Ubuntu Server 24.04.5 LTS amd64, ядро 6.8.0-147-generic, отдельный qcow2 поверх cloud image с SHA-256 `04e8f2461a16a44e78a370284471f29616cdd9baf1893df25807b71f985b6c94`. До установки не было Docker и каталогов Loginom, свободно около 37 ГиБ.
- Из гостя и из контейнера на Docker bridge публичный TCP 443 недоступен, оба порта Guardant доступны. У Docker нет HTTP/HTTPS proxy. SHA-256 архива в госте совпал со сборкой.
- `install-all.sh` завершился с кодом 0. Получены `Publication PASS`, `Server checks PASS` и `Cleanup PASS`. Обслуживаемая оболочка — те же 16 994 байта и тот же SHA-256.
- Повторный `install-all.sh` завершился с кодом 0 и теми же тремя PASS. Идентификаторы всех шести контейнеров совпали до и после повтора.

Ubuntu 26.04 в этом прогоне не поднималась. Публикация из Desktop и сверка живых строк в отдельной сессии Studio не выполнялись: DEB собран, вход в установленную Studio проверен, но сценарий с несохранённым пакетом и публикацией из Desktop не доведён до результата.
