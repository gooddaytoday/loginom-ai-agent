Подключи SOAP-сервис по WSDL {{SOAP_WSDL_URL}} и выбери операцию Sum (SOAP 1.1).
Импортируй items.csv и выполни отдельный запрос для каждой строки.
Передай OrderId как RequestId, а Item как Item.
В наборе данных покажи Total и RequestId из ответа. На выходе исключений покажи Code из SumFault.
Дай узлу SOAP-запроса метку «Сумма по строкам» и сохрани пакет в {{PACKAGE_PATH}}.
