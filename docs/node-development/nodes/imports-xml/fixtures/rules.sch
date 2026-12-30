<?xml version="1.0" encoding="UTF-8"?>
<schema xmlns="http://purl.oclc.org/dsdl/schematron">
  <title>Суммы позиций заказа</title>
  <ns prefix="o" uri="urn:example:imports-xml:order"/>
  <pattern id="amounts">
    <rule context="o:Item">
      <assert test="o:Amount &gt;= 0">Сумма позиции должна быть неотрицательной.</assert>
    </rule>
  </pattern>
</schema>
