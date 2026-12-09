#!/usr/bin/env python3
"""Frozen public ListCountries data and native Loginom port layout from discovery."""
import argparse
import json
from pathlib import Path


COUNTRIES = (
    ('US', 'United States'), ('GB', 'United Kingdom'), ('IN', 'India'),
    ('DE', 'Germany'), ('FR', 'France'), ('JP', 'Japan'), ('BR', 'Brazil'),
    ('CA', 'Canada'), ('AU', 'Australia'), ('ZA', 'South Africa'),
)


def columns(*pairs):
    return [dict(name=name, type=kind, label_any=True) for name, kind in pairs]


def expected(package):
    soap = 'integration.soap_request'
    layout = dict(column_order='exact', ordered=True)
    request_id = ('RequestID', 'integer')
    nodes = [dict(type=kind) for kind in (soap, 'bg-vendor-icon-wsdlclientconnection', 'exports.text')]
    return dict(package_path=package, nodes=nodes,
                absent_node_types=['integration.rest_request', 'programming.javascript'], outputs=[
        dict(layout, output_node_type='export_input', export_destination='countries.csv',
             columns=columns(request_id, ('Code', 'string'), ('Name', 'string')),
             rows=[dict(RequestID=0, Code=code, Name=name) for code, name in COUNTRIES]),
        dict(layout, output_node_type=soap, output_port=1,
             columns=columns(request_id, ('FaultName', 'string'), ('faultcode', 'string'), ('faultstring', 'string')), rows=[]),
        dict(layout, output_node_type=soap, output_port=2,
             columns=columns(request_id, ('ErrorCode', 'integer'), ('ErrorDesc', 'string')),
             rows=[dict(RequestID=0, ErrorCode=0, ErrorDesc='Нет ошибок')]),
    ])


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('package', nargs='?', default='{{PACKAGE_PATH}}')
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    document = expected(args.package)
    if args.check:
        if document != json.loads(Path(__file__).with_name('expected.json').read_text(encoding='utf-8')):
            parser.exit(1, 'SOAP_COUNTRIES_ORACLE_MISMATCH\n')
    else:
        print(json.dumps(document, ensure_ascii=False))
