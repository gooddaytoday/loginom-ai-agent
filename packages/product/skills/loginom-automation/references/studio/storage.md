# Копирование файла в той же папке

После `loginom_dock_prepare` вызови `loginom_dock_storage_copy` с точным
абсолютным серверным `path` в назначенной входной папке и `operation_id`.
Имя « — копия» перед расширением должно быть свободно. При `SUCCEEDED`
сообщи подтверждённый `output.destination`.

При `AMBIGUOUS` или другом неопределённом исходе вызови
`loginom_dock_operation_inspect` с тем же `operation_id` и следуй выданному
восстановлению. Не запускай копирование заново.
