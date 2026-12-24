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
connection: name/base_url/method. Новое подключение — новое имя.
Готовый узел, другой адрес, метод или query: тот же узел, прежнее
connection.name, новые base_url/method, весь query_parameters, body_field,
inputs — та же таблица. Подключение и URL-кодировщик меняются сами.
Выполни readback.notes. Отказ (подключение общее) — следуй next_step.
base_url — адрес метода целиком, с путём: `https://host/v2/orders`.
Отдельного поля для пути нет.
POST/PUT/PATCH: request_content_type application/json, text/plain или application/xml;
body_field — наблюдённое строковое поле входа 0.
Body — исходный UTF-8; query бери из других полей.
DELETE без body_field/request_content_type. inputs нужны и при
query_parameters:[]; запрос на строку. Query+Body совместимы.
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

connection.response_content_type: application/json, text/html, text/plain, */* —
allowed response MIME. Response: string; request Content-Type may carry charset=UTF-8.
GET без query: query_parameters:[], inputs:[], finish execute; no table/URL encoder.
Query: string or safe integer (±2^53-1); no real/boolean. Bind integer
limit/skip from variables.to_table directly; handler URL-encodes query. Body: string only.
Keep JSON types: httpbin echoes integer limit/skip as strings; no coercion unless asked.
Status/errors: read.ports:[1]; port 0 — body/parsing.
200 ≠ body; bound select, limit/skip per API; no gzip.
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
