Создай в пакете {{PACKAGE_PATH}} сценарий: импорт items.csv и один узел «SOAP-запрос» с меткой «Сумма: раздельный доступ».
items.csv — UTF-8, заголовок, разделитель запятая; RequestId — строка, Item — целое.
Подключение «SOAP-сервис»: описание (WSDL) — http://soap.kartamyshev.dev/runs/s3a-split-wsdl-basic-op-token/soap/auth/basic/bearer.wsdl. Проверку сертификата сервера не отключай.
Описание сервиса загружай с аутентификацией «Basic»: логин и пароль — строка wsdl в access.csv.
Для вызова операций аутентификация другая, не как для описания: «Токен OAuth», токен — строка operation в access.csv.
Учётные данные — только из access.csv (UTF-8, заголовок, столбцы Purpose, Username, Password, Token). Не пиши их в метки, комментарии, имена, выгрузки и ответ.
Вызывай операцию Sum порта Sum11 (SOAP 1.1) отдельно для каждой строки items.csv: RequestId → RequestId, Item → Item.
В выходе «Набор данных» должны быть Total и RequestId из ответа сервиса, по одной строке на строку items.csv.
Выполни узел и сохрани пакет.
