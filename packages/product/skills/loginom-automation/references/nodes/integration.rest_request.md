# REST-запрос

<!-- mode: request -->
## Описания кодов

`produce_error_descriptions:false` убирает ErrorDesc, true возвращает.
Пропуск сохраняет. Порт 1: RequestID, ErrorCode, HttpStatusCode (integer).
По просьбе выгружай сам порт 1.

## Имитация

Доставь файл, укажи серверный путь
`simulation:{enabled:true,file_path:"/своя-папка/response.json"}`.
Передай connection, query_parameters:[], inputs:[], finish:"execute".
GET без таблицы — один ответ. Путь меняй на том же узле.
enabled:false выключает. Пропуск сохраняет. Readback из UI.

## Метод и тело

`dock_node_apply`, mode request, finish execute.
Новая карточка: name/base_url/method. `connection:{name}` берёт метод,
auth (включая mTLS), skip_cert_verify, timeout_ms и MIME из
[dock_connection_rest](../studio/connections-rest.md).
POST/PUT/PATCH: body_field — исходное строковое поле входа 0 (UTF-8).
GET/DELETE без тела. Для тела inputs нужны и при query_parameters:[], запрос на строку.
Не используй body_field для параметров URL.
Сырые ответы: импорт → REST → экспорт 0 (RequestID, Response) без разбора и
колонки метода. Чтение и экспорт по просьбе. RequestID на обоих портах —
индекс с нуля. parameters:{} сохраняет настройки на существующем узле.

## Заголовки

headers:[{name:"X-Lab-Cycle",value:"first"}] заменяет весь список;
отсутствие сохраняет, [] очищает. Имена уникальны (case-insensitive);
CR/LF/секреты запрещены.
value:{variable:"Cycle"}: строковая не NULL переменная через
variable_inputs:[{kind:"variables",input:0,source,output}].
Источник выполни, имя — после mapping; Var-вход ≠ inputs[0] Body.
Cycle из variables.user/variables.calculator. Меняй лишь Cycle, перезапусти тот же REST:
parameters:{}, inputs:[], variable_inputs:[], mappings:[], finish execute.
Привязка прочтёт Cycle без правки запроса. Не подставляй литерал.
Литерал: тот же REST, прежние connection/query_parameters/body_field/inputs,
новые headers, finish execute. httpbin: Response.headers["X-Lab-Cycle"], тело Response.data.
Сведи Response, RequestID и порт 1.HttpStatusCode (см. ниже).
Второй результат выгрузи по просьбе.

## GET и ответы

MIME: конкретный request_content_type для POST/PUT/PATCH,
конкретный response_content_type или */*. timeout_ms: целое 0..2147483647.
GET без параметров: query_parameters:[], inputs:[], finish execute.
query_parameters связывает поля в режимах query, segments и replace.
Для string/variant передавай сырые строки или safe integer (±2^53-1).
Они кодируются один раз. Для integer/real/boolean/datetime используй
совместимые поля. Их значения идут без кодирования.
Статус (порт 1): 0 OK, −1 MIME, 6 HTTP ≥400 или отказ проверки TLS
(HttpStatusCode=500 при TLS, порт 0 пуст). Для статуса отдельно read.ports:[1].
HTTP 200 не гарантирует тело. Ограничивай запрос select, limit/skip по API, без gzip.
При сверке JSON учитывай, что httpbin возвращает limit/skip строками.
Empty Response: port 1; ErrorCode ≠ 0 → REST_RESPONSE_BODY_MISSING:
«тело ответа не получено: повтори запрос или уменьши ответ (select, limit/skip)».
Empty result ≠ success; retry on request only.
Один `Response` с массивами записей, включая вложенные: [JSON в дерево](trees.from_json.md) → [Дерево в таблицу](trees.to_table.md).
Объект без массива: Калькулятор → Свёртка → Кросс-таблица.
Для разбора нескольких документов в строках REST используй один `programming.javascript`
(JSON.parse(Response), Append per record with its RequestID); no RequestID splits. Не объединяй ответы.
JS: JSON.parse/reviver round >2^53; quote 16+ digits first (String):
`text.replace(/("(?:\\.|[^"\\])*")|([:,[]\s*)(-?\d{16,})(?=\s*[,}\]])/g,(m,s,p,n)=>s||p+'"'+n+'"')`
Если пользователь просил дерево, не подменяй дерево JavaScript.

## Сведение и завершение

При 1:1, исходном порядке и RequestID[i]=i на обоих портах:
transform.col_union_data, входы 0=ответ, 1=статус, 2=исходная строка.
parameters:{col_union:{row_count:"maximum",padding:"null"}}. Имена — из контекста, суффиксы не угадывай.
В разборе сверь RequestID; поля/порядок/типы — по заданию.
Нет доказанного 1:1/того же результата — Слияние по RequestID.
All required Export+Save confirmed → final answer at once.
file_artifacts подтверждает CSV; без glob/обхода папок.
<!-- /mode -->
