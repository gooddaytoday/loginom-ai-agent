В новом пакете `{{PACKAGE_PATH}}` настрой один узел «SOAP-запрос» с меткой «Сумма через резервный WSDL».
Вместо `{run_id}` в адресах используй имя этого пакета без пути и расширения `.lgp`.
Основной адрес — `https://soap.kartamyshev.dev/runs/{run_id}/soap/broken.wsdl`.
Включи резервный источник и укажи `https://soap.kartamyshev.dev/runs/{run_id}/soap/sum.wsdl`.
Вызови `Sum` из `SumService → Sum11` (SOAP 1.1).
Возьми `RequestId` и `Item` из приложенного `requests.csv`. Отправь отдельный запрос на каждую строку.
Выведи `Total` и `RequestId` из ответа на первом выходе узла.
Выполни узел и сохрани пакет.
