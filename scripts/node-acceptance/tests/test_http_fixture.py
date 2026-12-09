"""Tests for scripts/node-acceptance/fixtures/http_fixture.py.

python3 -I -m unittest discover -s scripts/node-acceptance/tests -p test_http_fixture.py
"""
import base64
import hashlib
import http.client
import importlib.util
import itertools
import json
import os
import re
import socket
import ssl
import tempfile
import threading
import time
import unittest
import urllib.request
from pathlib import Path
from xml.etree import ElementTree

PATH = Path(__file__).resolve().parents[1] / 'fixtures' / 'http_fixture.py'
SPEC = importlib.util.spec_from_file_location('http_fixture', PATH)
fx = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(fx)
fx.log = lambda *parts: None  # keep unittest output readable

TOKEN = 'unit-test-admin-token-value'
JSON = 'application/json; charset=utf-8'
COUNTER = itertools.count(1)
CERTIFICATE = None


def wait_for(probe, timeout=5.0):
    deadline = time.monotonic() + timeout
    while True:
        value = probe()
        if value or time.monotonic() > deadline:
            return value
        time.sleep(0.02)


class FixtureTest(unittest.TestCase):
    tls_ports = [0, 0]
    extra_env = {}

    @classmethod
    def setUpClass(cls):
        global CERTIFICATE
        CERTIFICATE = CERTIFICATE or fx.generate_certificate(['loginom-http-fixture', 'localhost', '127.0.0.1'])
        config = fx.config_from_env({'FIXTURE_ADMIN_TOKEN': TOKEN, 'FIXTURE_BIND': '127.0.0.1',
                                     'FIXTURE_DATA_PORT': '0', 'FIXTURE_ADMIN_PORT': '0',
                                     'FIXTURE_IO_TIMEOUT': '2', 'FIXTURE_RESET_TIMEOUT': '1',
                                     'FIXTURE_PUBLIC_HOST': 'localhost'} | cls.extra_env)
        config['tls_ports'] = cls.tls_ports
        cls.fixture = fx.Fixture(config, CERTIFICATE).start()

    @classmethod
    def tearDownClass(cls):
        cls.fixture.stop()

    def setUp(self):
        self.run = 'run-%d.%s' % (next(COUNTER), self.id().rsplit('.', 1)[-1][:30])

    def request(self, method, suffix, body=None, headers=None, run=None, port=None):
        conn = http.client.HTTPConnection('127.0.0.1', port or self.fixture.data_port, timeout=10)
        path = suffix if suffix.startswith('/') and port else '/runs/%s%s' % (run or self.run, suffix)
        conn.request(method, path, body=body, headers=headers or {})
        response = conn.getresponse()
        payload = response.read()
        conn.close()
        return response, payload

    def admin(self, method, path, token=TOKEN):
        headers = {'Authorization': 'Bearer ' + token} if token is not None else {}
        conn = http.client.HTTPConnection('127.0.0.1', self.fixture.admin_port, timeout=10)
        conn.request(method, path, headers=headers)
        response = conn.getresponse()
        payload = response.read()
        conn.close()
        return response, payload

    def admin_json(self, method, path, status=200):
        response, payload = self.admin(method, path)
        self.assertEqual(response.status, status, payload)
        return json.loads(payload)

    def ledger(self, run=None):
        return self.admin_json('GET', '/admin/runs/%s/ledger' % (run or self.run))

    def state(self, run=None):
        return self.admin_json('GET', '/admin/runs/%s/state' % (run or self.run))

    def raw(self, data, close_after=0.0):
        sock = socket.create_connection(('127.0.0.1', self.fixture.data_port))
        sock.sendall(data)
        time.sleep(close_after)
        sock.close()


class DataRoutes(FixtureTest):
    def assertResponse(self, response, payload, status, ctype, body):
        self.assertEqual(response.status, status)
        self.assertEqual(response.getheader('Content-Type'), ctype)
        self.assertEqual(response.getheader('Cache-Control'), 'no-store')
        self.assertEqual(response.getheader('Content-Length'), str(len(body)))
        self.assertEqual(payload, body)

    def test_get_routes_return_exact_bytes(self):
        cases = [
            ('/orders', 200, JSON, b'{"orders":[{"id":"A","qty":3,"price":"12.50"},{"id":"B","qty":2,'
                                   b'"price":"4.25"},{"id":"C","qty":0,"price":"9.99"}]}'),
            ('/text', 200, 'text/plain; charset=utf-8', 'Привет, Ёж\n42'.encode()),
            ('/binary', 200, 'application/octet-stream', bytes([0x00, 0x01, 0x7f, 0x80, 0xff])),
            ('/missing', 404, JSON, b'{"error":"missing"}'),
            ('/failure', 500, JSON, b'{"error":"fixture_failure"}'),
            ('/malformed', 200, 'application/json', b'{"orders":'),
        ]
        for suffix, status, ctype, body in cases:
            with self.subTest(suffix):
                self.assertResponse(*self.request('GET', suffix), status, ctype, body)
        self.assertFalse(fx.TEXT.endswith(b'\n'))
        self.assertEqual([(r['method'], r['path'], r['response_status']) for r in self.ledger()],
                         [('GET', '/runs/%s%s' % (self.run, c[0]), c[1]) for c in cases])

    def test_head_has_get_status_and_headers_without_body(self):
        for suffix in ['/text', '/orders', '/missing', '/redirect/301']:
            with self.subTest(suffix):
                got, _ = self.request('GET', suffix)
                head, payload = self.request('HEAD', suffix)
                self.assertEqual(payload, b'')
                self.assertEqual(head.status, got.status)
                for name in ['Content-Type', 'Content-Length', 'Cache-Control', 'Location']:
                    self.assertEqual(head.getheader(name), got.getheader(name))
        self.assertIn(('HEAD', 200), [(r['method'], r['response_status']) for r in self.ledger()])

    def test_get_redirects_point_to_orders_of_same_run(self):
        for code in ['301', '302', '307']:
            with self.subTest(code):
                response, payload = self.request('GET', '/redirect/' + code)
                self.assertEqual(response.status, int(code))
                self.assertEqual(response.getheader('Location'), '/runs/%s/orders' % self.run)
                self.assertEqual(response.getheader('Content-Length'), '0')
                self.assertEqual(payload, b'')

    def test_followed_redirect_records_every_hop(self):
        url = 'http://127.0.0.1:%d/runs/%s/redirect/302' % (self.fixture.data_port, self.run)
        with urllib.request.urlopen(url, timeout=10) as response:
            self.assertEqual(response.read(), fx.ORDERS)
        self.assertEqual([(r['sequence'], r['path'], r['response_status']) for r in self.ledger()],
                         [(1, '/runs/%s/redirect/302' % self.run, 302), (2, '/runs/%s/orders' % self.run, 200)])

    def test_post_redirects_point_to_echo_and_307_keeps_method_and_body(self):
        for code in ['301', '302', '307']:
            with self.subTest(code):
                response, payload = self.request('POST', '/redirect/' + code, b'{}',
                                                 {'Content-Type': 'application/json'})
                self.assertEqual((response.status, payload), (int(code), b''))
                self.assertEqual(response.getheader('Location'), '/runs/%s/echo' % self.run)
        response, payload = self.request('POST', '/echo', b'{}', {'Content-Type': 'application/json'})
        self.assertEqual(json.loads(payload)['method'], 'POST')
        hops = [(r['method'], r['path'][len('/runs/' + self.run):], r['body_bytes']) for r in self.ledger()]
        self.assertEqual(hops, [('POST', '/redirect/301', 2), ('POST', '/redirect/302', 2),
                                ('POST', '/redirect/307', 2), ('POST', '/echo', 2)])

    def test_echo_returns_method_body_hex_and_only_allowlisted_headers(self):
        response, payload = self.request('POST', '/echo', b'{}', {
            'Content-Type': 'application/json', 'X-Case-Id': 'echo-1', 'Authorization': 'Bearer nope',
            'Cookie': 'a=b', 'X-Other': 'x'})
        self.assertEqual(response.status, 200)
        self.assertEqual(payload, b'{"method":"POST","body_hex":"7b7d","headers":'
                                  b'{"content-type":"application/json","x-case-id":"echo-1"}}')
        body = json.loads(payload)
        self.assertEqual((body['method'], body['body_hex']), ('POST', '7b7d'))
        self.assertEqual(body['headers'], {'content-type': 'application/json', 'x-case-id': 'echo-1'})
        response, payload = self.request('GET', '/echo')
        self.assertEqual(json.loads(payload)['method'], 'GET')
        self.assertEqual(self.request('PUT', '/echo', b'{}')[0].status, 405)

    def test_chunked_request_body_is_decoded(self):
        self.raw(b'POST /runs/%s/receipts HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n'
                 b'3\r\n{"i\r\n6\r\nd":"A"\r\n1\r\n}\r\n0\r\n\r\n' % self.run.encode(), 0.3)
        record = wait_for(lambda: self.ledger())[0]
        self.assertEqual((record['body_bytes'], record['response_status']), (10, 201))
        self.assertEqual(record['body_sha256'], hashlib.sha256(b'{"id":"A"}').hexdigest())

    def test_receipts_and_reports_share_the_run_registration_counter(self):
        seen = []
        for suffix, body in [('/receipts', b'{"id":"A","amount":"37.50"}'), ('/reports', b'id,total\nA,37.50\n'),
                             ('/receipts', b'{"id":"A","amount":"37.50"}')]:
            response, payload = self.request('POST', suffix, body)
            self.assertEqual((response.status, response.getheader('Content-Type')), (201, JSON))
            seen.append(payload)
        self.assertEqual(seen, [b'{"accepted":true,"sequence":%d}' % i for i in (1, 2, 3)])
        self.assertEqual(self.request('GET', '/receipts')[0].status, 405)
        self.assertEqual(self.state()['registrations'], 3)

    def test_draft_put_patch_delete_change_only_this_run(self):
        other = self.run + '-other'
        self.request('PUT', '/draft', b'{"value":"other"}', run=other)
        expect = [('PUT', b'{"value":"draft"}', b'{"stored":true}'),
                  ('PATCH', b'{"value":"final"}', b'{"stored":true}'),
                  ('DELETE', None, b'{"deleted":true}')]
        drafts = []
        for method, body, answer in expect:
            response, payload = self.request(method, '/draft', body)
            self.assertEqual((response.status, payload), (200, answer))
            drafts.append(self.state()['draft_hex'])
        self.assertEqual(drafts, [b'{"value":"draft"}'.hex(), b'{"value":"final"}'.hex(), None])
        self.assertEqual(self.state(other)['draft_hex'], b'{"value":"other"}'.hex())
        response, _ = self.request('POST', '/draft', b'{}')
        self.assertEqual((response.status, response.getheader('Allow')), (405, 'PUT, PATCH, DELETE'))

    def test_slow_delays_headers_on_monotonic_clock(self):
        start = time.monotonic()
        response, payload = self.request('GET', '/slow?ms=400')
        self.assertGreaterEqual(time.monotonic() - start, 0.4)
        self.assertEqual((response.status, payload), (200, b'{"ready":true}'))
        record = self.ledger()[0]
        self.assertEqual((record['query'], record['client_closed']), ('ms=400', False))
        self.assertGreaterEqual(record['elapsed_ms'], 400)
        self.assertEqual(self.request('GET', '/slow?ms=x')[0].status, 400)
        self.assertEqual(self.request('GET', '/slow?ms=999999')[0].status, 400)

    def test_slow_records_client_close_before_response(self):
        self.raw(b'GET /runs/%s/slow?ms=3000 HTTP/1.1\r\nHost: x\r\nX-Case-Id: abort\r\n\r\n' % self.run.encode(), 0.2)
        record = wait_for(self.ledger, 2.5)[0]
        self.assertEqual((record['response_status'], record['client_closed']), (None, True))
        self.assertEqual(record['headers'], {'x-case-id': 'abort'})
        self.assertLess(record['elapsed_ms'], 2500)

    def test_unknown_suffix_and_wrong_method_are_logged(self):
        self.assertEqual(self.request('GET', '/nope')[0].status, 404)
        response, _ = self.request('DELETE', '/orders')
        self.assertEqual((response.status, response.getheader('Allow')), (405, 'GET, HEAD'))
        self.assertEqual([r['response_status'] for r in self.ledger()], [404, 405])


SOAP_NS = 'urn:loginom:fixture:soap'
SOAP_ENVELOPES = {'1.1': 'http://schemas.xmlsoap.org/soap/envelope/',
                  '1.2': 'http://www.w3.org/2003/05/soap-envelope'}
SOAP_BINDINGS = {'1.1': 'http://schemas.xmlsoap.org/wsdl/soap/',
                 '1.2': 'http://schemas.xmlsoap.org/wsdl/soap12/'}


class Soap(FixtureTest):
    extra_env = {
        'FIXTURE_SOAP_WSDL_USERNAME': 'test-wsdl-user',
        'FIXTURE_SOAP_WSDL_PASSWORD': 'test-wsdl-password',
        'FIXTURE_SOAP_WSDL_TOKEN': 'test-wsdl-bearer',
        'FIXTURE_SOAP_OPERATION_USERNAME': 'test-operation-user',
        'FIXTURE_SOAP_OPERATION_PASSWORD': 'test-operation-password',
        'FIXTURE_SOAP_OPERATION_TOKEN': 'test-operation-bearer',
    }

    def call(self, version, request_id, items, path=None, run=None, headers=None):
        envelope = (f'<s:Envelope xmlns:s="{SOAP_ENVELOPES[version]}" xmlns:t="{SOAP_NS}">'
                    f'<s:Body><t:Sum><t:RequestId>{request_id}</t:RequestId>'
                    + ''.join(f'<t:Item>{item}</t:Item>' for item in items)
                    + '</t:Sum></s:Body></s:Envelope>').encode()
        action = f'"{SOAP_NS}/Sum"'
        if version == '1.1':
            request_headers = {'Content-Type': 'text/xml; charset=utf-8', 'SOAPAction': action}
        else:
            request_headers = {'Content-Type': f'application/soap+xml; charset=utf-8; action={action}'}
        response, payload = self.request('POST', path or '/soap/sum' + version.replace('.', ''),
                                         envelope, request_headers | (headers or {}), run=run)
        return response, payload, envelope

    def test_wsdl_advertises_two_ports_and_typed_sum_and_fault(self):
        response, payload = self.request('GET', '/soap/sum.wsdl')
        self.assertEqual(response.status, 200, payload)
        wsdl = ElementTree.fromstring(payload)
        ns = {'w': 'http://schemas.xmlsoap.org/wsdl/', 'x': 'http://www.w3.org/2001/XMLSchema'}
        self.assertEqual(wsdl.tag, '{' + ns['w'] + '}definitions')
        self.assertEqual(wsdl.get('targetNamespace'), SOAP_NS)
        ports = wsdl.findall('w:service/w:port', ns)
        self.assertEqual(len(ports), 2)
        for version, port in zip(SOAP_BINDINGS, ports):
            binding_ns = SOAP_BINDINGS[version]
            address = port.find(f'{{{binding_ns}}}address').get('location')
            self.assertEqual(address, f'http://127.0.0.1:{self.fixture.data_port}/runs/{self.run}'
                                      f'/soap/sum{version.replace(".", "")}')
            binding_name = port.get('binding').split(':')[-1]
            binding = wsdl.find(f"w:binding[@name='{binding_name}']", ns)
            operation = binding.find(f'w:operation/{{{binding_ns}}}operation', ns)
            self.assertEqual(operation.get('soapAction'), SOAP_NS + '/Sum')
        sum_schema = wsdl.find(".//x:element[@name='Sum']/x:complexType/x:sequence", ns)
        self.assertEqual(sum_schema.find("x:element[@name='RequestId']", ns).get('type'), 'xsd:string')
        item = sum_schema.find("x:element[@name='Item']", ns)
        self.assertEqual((item.get('type'), item.get('maxOccurs')), ('xsd:int', 'unbounded'))
        self.assertIsNotNone(wsdl.find(".//w:portType/w:operation/w:fault", ns))

    def test_sum_faults_and_ledger_are_versioned_and_isolated(self):
        cases = [('1.1', 'A', [10, 20], 30), ('1.2', 'B', [5], 5),
                 ('1.1', 'C', [-1], None), ('1.2', 'D', [-2], None)]
        for version, request_id, items, total in cases:
            with self.subTest(version=version, request_id=request_id):
                response, payload, envelope = self.call(version, request_id, items,
                                                        headers={'Authorization': 'Bearer test-only'})
                ns = {'s': SOAP_ENVELOPES[version], 't': SOAP_NS}
                root = ElementTree.fromstring(payload)
                self.assertEqual(root.tag, '{' + ns['s'] + '}Envelope')
                self.assertEqual(response.getheader('Content-Type').split(';')[0],
                                 'text/xml' if version == '1.1' else 'application/soap+xml')
                if total is not None:
                    self.assertEqual(response.status, 200)
                    result = root.find('s:Body/t:SumResponse', ns)
                    self.assertEqual(result.findtext('t:Total', namespaces=ns), str(total))
                else:
                    self.assertEqual(response.status, 500 if version == '1.1' else 400)
                    fault = root.find('s:Body/s:Fault', ns)
                    fault_code = 'faultcode' if version == '1.1' else 's:Code/s:Value'
                    detail = 'detail' if version == '1.1' else 's:Detail'
                    self.assertTrue(fault.findtext(fault_code, namespaces=ns).endswith(
                        ':Client' if version == '1.1' else ':Sender'))
                    result = fault.find(f'{detail}/t:SumFault', ns)
                    self.assertEqual(result.findtext('t:Code', namespaces=ns), 'NEGATIVE_ITEM')
                self.assertEqual(result.findtext('t:RequestId', namespaces=ns), request_id)
                record = self.ledger()[-1]
                self.assertEqual(record['sequence'], len(self.ledger()))
                self.assertEqual(record['path'], f'/runs/{self.run}/soap/sum{version.replace(".", "")}')
                self.assertEqual(record['soap_version'], version)
                self.assertEqual(record['soap_action'], f'"{SOAP_NS}/Sum"' if version == '1.1' else None)
                self.assertEqual(record['action'], SOAP_NS + '/Sum' if version == '1.2' else None)
                self.assertEqual(record['envelope'], envelope.decode())
                self.assertEqual(record['request_id'], request_id)
                self.assertEqual(record['response_status'], response.status)
                self.assertNotIn('test-only', json.dumps(record))
        other = self.run + '-other'
        self.assertEqual(len(self.ledger()), len(cases))
        self.assertEqual(self.call('1.2', 'other', [7], run=other)[0].status, 200)
        self.assertEqual([entry['request_id'] for entry in self.ledger(other)], ['other'])
        self.assertEqual([entry['request_id'] for entry in self.ledger()], ['A', 'B', 'C', 'D'])

    def test_variant_wsdls_advertise_distinct_ports_and_fallback_is_broken(self):
        ns = {'w': 'http://schemas.xmlsoap.org/wsdl/', 'x': 'http://www.w3.org/2001/XMLSchema'}
        for variant in ('malformed', 'invalid', 'slow', 'dates'):
            with self.subTest(variant=variant):
                query = '?ms=120' if variant == 'slow' else ''
                response, payload = self.request('GET', f'/soap/{variant}.wsdl{query}')
                self.assertEqual(response.status, 200, payload)
                wsdl = ElementTree.fromstring(payload)
                self.assertEqual(wsdl.find('w:portType/w:operation', ns).get('name'),
                                 'Dates' if variant == 'dates' else 'Sum')
                ports = wsdl.findall('w:service/w:port', ns)
                self.assertEqual(len(ports), 2)
                for version, port in zip(SOAP_BINDINGS, ports):
                    address = port.find(f'{{{SOAP_BINDINGS[version]}}}address').get('location')
                    self.assertTrue(address.endswith(f'/runs/{self.run}/soap/{variant}/soap'
                                                     f'{version.replace(".", "")}{query}'), address)
                if variant == 'dates':
                    self.assertIsNotNone(wsdl.find(".//x:element[@name='Date'][@type='xsd:date']", ns))
                    self.assertIsNotNone(wsdl.find(".//x:element[@name='DateTime'][@type='xsd:dateTime']", ns))
        self.assertEqual(self.request('GET', '/soap/broken.wsdl')[0].status, 500)
        self.assertEqual(self.request('GET', '/soap/sum.wsdl')[0].status, 200)

    def test_variants_return_malformed_typed_invalid_and_slow_responses(self):
        response, payload, _ = self.call('1.1', 'A', [10], path='/soap/malformed/soap11')
        self.assertEqual(response.status, 200)
        self.assertEqual(response.getheader('Content-Type'), 'text/xml; charset=utf-8')
        with self.assertRaises(ElementTree.ParseError):
            ElementTree.fromstring(payload)
        response, payload, _ = self.call('1.2', 'B', [5], path='/soap/invalid/soap12')
        self.assertEqual(response.status, 200)
        result = ElementTree.fromstring(payload).find(f'.//{{{SOAP_NS}}}SumResponse')
        self.assertEqual(result.findtext(f'{{{SOAP_NS}}}Total'), 'not-an-int')
        self.assertEqual(result.findtext(f'{{{SOAP_NS}}}RequestId'), 'B')
        before = time.monotonic()
        self.assertEqual(self.call('1.2', 'C', [5], path='/soap/slow/soap12?ms=120')[0].status, 200)
        self.assertGreaterEqual(time.monotonic() - before, 0.110)
        self.assertGreaterEqual(self.ledger()[-1]['elapsed_ms'], 110)
        self.assertEqual(self.call('1.2', 'D', [5], path='/soap/slow/soap12?ms=-1')[0].status, 400)
        self.assertEqual([entry['request_id'] for entry in self.ledger()], ['A', 'B', 'C', 'D'])

    def test_dates_returns_nested_typed_values_and_preserves_input_spelling(self):
        ns = {'s': SOAP_ENVELOPES['1.2'], 't': SOAP_NS}
        groups = ('<t:Group><t:Name>input</t:Name><t:Entry><t:Date>2026-02-01+03:00</t:Date>'
                  '<t:DateTime>2026-02-01T04:05:06.000+03:00</t:DateTime></t:Entry></t:Group>')
        for supplied_groups, expected in (
            ('', [('2026-01-02Z', '2026-01-02T03:04:05Z'), ('2026-01-03+03:00', '2026-01-03T03:04:05+03:00'),
                  ('2026-01-04', '2026-01-04T03:04:05')]),
            (groups, [('2026-02-01+03:00', '2026-02-01T04:05:06.000+03:00')]),
        ):
            body = (f'<s:Envelope xmlns:s="{ns["s"]}" xmlns:t="{SOAP_NS}"><s:Body>'
                    f'<t:Dates><t:RequestId>dates</t:RequestId>{supplied_groups}</t:Dates></s:Body></s:Envelope>')
            headers = {'Content-Type': f'application/soap+xml; action="{SOAP_NS}/Dates"'}
            response, payload = self.request('POST', '/soap/dates/soap12', body, headers)
            self.assertEqual(response.status, 200, payload)
            result = ElementTree.fromstring(payload).find('s:Body/t:DatesResponse', ns)
            self.assertEqual(result.findtext('t:RequestId', namespaces=ns), 'dates')
            self.assertEqual(len(result.findall('t:Group', ns)), 1 if supplied_groups else 2)
            entries = result.findall('t:Group/t:Entry', ns)
            self.assertEqual([(entry.findtext('t:Date', namespaces=ns),
                               entry.findtext('t:DateTime', namespaces=ns)) for entry in entries], expected)
        self.assertEqual(self.ledger()[-1]['action'], SOAP_NS + '/Dates')

    def test_wsdl_and_operation_auth_are_independent_and_not_in_ledger(self):
        wsdl, operation = '/soap/auth/bearer/basic.wsdl', '/soap/auth/bearer/basic/sum11'
        bearer = {'Authorization': 'Bearer ' + self.extra_env['FIXTURE_SOAP_WSDL_TOKEN']}
        pair = ':'.join(self.extra_env['FIXTURE_SOAP_OPERATION_' + field] for field in ('USERNAME', 'PASSWORD'))
        basic = {'Authorization': 'Basic ' + base64.b64encode(pair.encode()).decode()}
        challenge, _ = self.request('GET', wsdl, headers=basic)
        self.assertEqual(challenge.status, 401)
        self.assertTrue(challenge.getheader('WWW-Authenticate').startswith('Bearer '))
        response, payload = self.request('GET', wsdl, headers=bearer)
        self.assertEqual(response.status, 200, payload)
        self.assertIn(f'/runs/{self.run}{operation}'.encode(), payload)
        denied, _, _ = self.call('1.1', 'A', [5], operation, headers=bearer)
        self.assertEqual(denied.status, 401)
        self.assertTrue(denied.getheader('WWW-Authenticate').startswith('Basic '))
        self.assertEqual(self.call('1.1', 'B', [5], operation, headers=basic)[0].status, 200)
        reverse = '/soap/auth/basic/bearer'
        wsdl_pair = ':'.join(self.extra_env['FIXTURE_SOAP_WSDL_' + field] for field in ('USERNAME', 'PASSWORD'))
        wsdl_basic = {'Authorization': 'Basic ' + base64.b64encode(wsdl_pair.encode()).decode()}
        operation_bearer = {'Authorization': 'Bearer ' + self.extra_env['FIXTURE_SOAP_OPERATION_TOKEN']}
        self.assertEqual(self.request('GET', reverse + '.wsdl', headers=wsdl_basic)[0].status, 200)
        self.assertEqual(self.call('1.2', 'C', [5], reverse + '/sum12', headers=bearer)[0].status, 401)
        self.assertEqual(self.call('1.2', 'D', [5], reverse + '/sum12', headers=operation_bearer)[0].status, 200)
        self.assertEqual(self.request('GET', '/soap/auth/none/basic.wsdl')[0].status, 200)
        self.assertEqual(self.call('1.1', 'E', [5], '/soap/auth/basic/none/sum11')[0].status, 200)
        ledger = self.ledger()
        self.assertEqual([entry['response_status'] for entry in ledger], [401, 200, 401, 200, 200, 401, 200, 200, 200])
        self.assertEqual([entry['request_id'] for entry in ledger if entry['method'] == 'POST'],
                         ['A', 'B', 'C', 'D', 'E'])
        for secret in (*self.extra_env.values(), basic['Authorization'], wsdl_basic['Authorization']):
            self.assertNotIn(secret, json.dumps(ledger))

    def test_wsdl_and_operation_support_digest_challenge_and_retry(self):
        base = f'http://127.0.0.1:{self.fixture.data_port}/runs/{self.run}/soap/auth/digest/digest'
        manager = urllib.request.HTTPPasswordMgrWithDefaultRealm()
        for phase, uri in [('WSDL', base + '.wsdl'), ('OPERATION', base + '/sum11')]:
            manager.add_password(None, uri, self.extra_env[f'FIXTURE_SOAP_{phase}_USERNAME'],
                                 self.extra_env[f'FIXTURE_SOAP_{phase}_PASSWORD'])
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}),
                                              urllib.request.HTTPDigestAuthHandler(manager))
        with opener.open(base + '.wsdl', timeout=5) as response:
            self.assertEqual(response.status, 200)
            self.assertIn((base + '/sum11').encode(), response.read())
        body = (f'<s:Envelope xmlns:s="{SOAP_ENVELOPES["1.1"]}" xmlns:t="{SOAP_NS}">'
                '<s:Body><t:Sum><t:RequestId>digest</t:RequestId><t:Item>7</t:Item></t:Sum></s:Body>'
                '</s:Envelope>').encode()
        request = urllib.request.Request(base + '/sum11', data=body, headers={
            'Content-Type': 'text/xml', 'SOAPAction': f'"{SOAP_NS}/Sum"'})
        with opener.open(request, timeout=5) as response:
            self.assertEqual(response.status, 200)
            result = ElementTree.fromstring(response.read()).find(f'.//{{{SOAP_NS}}}Total')
            self.assertEqual(result.text, '7')
        ledger = self.ledger()
        self.assertEqual([entry['response_status'] for entry in ledger], [401, 200, 401, 200])
        self.assertEqual(ledger[-1]['request_id'], 'digest')
        self.assertNotIn('authorization', json.dumps(ledger).lower())

    def digest_headers(self, handler, challenge, method, path):
        scheme, params = challenge.split(' ', 1)
        self.assertEqual(scheme, 'Digest')
        params = urllib.request.parse_keqv_list(urllib.request.parse_http_list(params))
        url = f'http://127.0.0.1:{self.fixture.data_port}/runs/{self.run}{path}'
        authorization = handler.get_authorization(urllib.request.Request(url, method=method), params)
        self.assertIsNotNone(authorization)
        return {'Authorization': f'Digest {authorization}'}

    def test_digest_nonce_is_reused_between_operation_paths(self):
        base = '/soap/auth/none/digest'
        response, _, _ = self.call('1.1', 'challenge', [5], base + '/sum11')
        self.assertEqual(response.status, 401)
        challenge = response.getheader('WWW-Authenticate')
        # Count only the two requests sent with the cached challenge.
        self.assertEqual(self.admin_json('DELETE', '/admin/runs/' + self.run), {'reset': True})

        handler = urllib.request.HTTPDigestAuthHandler(urllib.request.HTTPPasswordMgrWithDefaultRealm())
        handler.add_password(None, f'http://127.0.0.1:{self.fixture.data_port}/runs/{self.run}{base}/',
                             self.extra_env['FIXTURE_SOAP_OPERATION_USERNAME'],
                             self.extra_env['FIXTURE_SOAP_OPERATION_PASSWORD'])
        for version, port in [('1.1', 'sum11'), ('1.2', 'sum12')]:
            path = f'{base}/{port}'
            headers = self.digest_headers(handler, challenge, 'POST', path)
            response, payload, _ = self.call(version, port, [5], path, headers=headers)
            self.assertEqual(response.status, 200, (path, payload))
        self.assertEqual([(entry['request_id'], entry['response_status']) for entry in self.ledger()],
                         [('sum11', 200), ('sum12', 200)])

    def test_basic_and_digest_reject_bad_passwords_and_other_stage_credentials(self):
        pairs = {
            phase: (self.extra_env[f'FIXTURE_SOAP_{phase}_USERNAME'],
                    self.extra_env[f'FIXTURE_SOAP_{phase}_PASSWORD'])
            for phase in ('WSDL', 'OPERATION')
        }
        for mode in ('basic', 'digest'):
            base = f'/soap/auth/{mode}/{mode}'
            for phase, other_phase, method, path in [
                ('WSDL', 'OPERATION', 'GET', base + '.wsdl'),
                ('OPERATION', 'WSDL', 'POST', base + '/sum11'),
            ]:
                def send(headers=None):
                    if method == 'GET':
                        return self.request(method, path, headers=headers)[0]
                    return self.call('1.1', 'auth', [5], path, headers=headers)[0]

                challenge = send().getheader('WWW-Authenticate') if mode == 'digest' else None
                for case, (username, password) in [
                    ('wrong password', (pairs[phase][0], 'test-wrong-password')),
                    ('other stage', pairs[other_phase]),
                ]:
                    with self.subTest(mode=mode, phase=phase, case=case):
                        if mode == 'basic':
                            encoded = base64.b64encode(f'{username}:{password}'.encode()).decode()
                            headers = {'Authorization': f'Basic {encoded}'}
                        else:
                            handler = urllib.request.HTTPDigestAuthHandler(urllib.request.HTTPPasswordMgrWithDefaultRealm())
                            url = f'http://127.0.0.1:{self.fixture.data_port}/runs/{self.run}{path}'
                            handler.add_password(None, url, username, password)
                            headers = self.digest_headers(handler, challenge, method, path)
                        response = send(headers)
                        self.assertEqual(response.status, 401)
                        self.assertTrue(response.getheader('WWW-Authenticate').startswith(mode.title() + ' '))


class SoapWithoutCredentials(FixtureTest):
    def test_protected_wsdl_and_operation_return_503(self):
        for mode in ('basic', 'digest', 'bearer'):
            base = f'/soap/auth/{mode}/{mode}'
            for method, path in [('GET', base + '.wsdl'), ('POST', base + '/sum11')]:
                with self.subTest(mode=mode, method=method):
                    response, payload = self.request(method, path)
                    self.assertEqual(response.status, 503)
                    self.assertEqual(json.loads(payload), {'error': 'soap_auth_not_configured'})


class Ledger(FixtureTest):
    def test_record_shape_digest_and_header_allowlist(self):
        body = b'{"id":"A","amount":"37.50"}'
        self.request('POST', '/receipts?case=1', body, {
            'Content-Type': 'application/json', 'Accept': 'application/json', 'X-Case-Id': 'submit-A',
            'User-Agent': 'unit', 'Authorization': 'Bearer secret', 'Cookie': 'sid=1',
            'Proxy-Authorization': 'Basic x', 'X-Other': 'y'})
        record, = self.ledger()
        self.assertEqual(list(record), ['run_id', 'sequence', 'method', 'path', 'query', 'headers', 'body_sha256',
                                        'body_bytes', 'received_at', 'elapsed_ms', 'response_status', 'client_closed'])
        self.assertEqual(record['headers'], {'content-type': 'application/json', 'accept': 'application/json',
                                             'x-case-id': 'submit-A', 'user-agent': 'unit'})
        self.assertEqual((record['run_id'], record['sequence'], record['path'], record['query']),
                         (self.run, 1, '/runs/%s/receipts' % self.run, 'case=1'))
        self.assertEqual((record['body_sha256'], record['body_bytes']), (hashlib.sha256(body).hexdigest(), 27))
        self.assertRegex(record['received_at'], r'\A\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\Z')
        self.assertIsInstance(record['elapsed_ms'], int)
        self.assertEqual((record['response_status'], record['client_closed']), (201, False))
        self.assertNotIn('secret', json.dumps(self.ledger()))

    def test_truncated_body_is_recorded_with_received_bytes_without_effect(self):
        self.raw(b'POST /runs/%s/receipts HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\n0123456789'
                 % self.run.encode(), 0.2)
        record, = wait_for(self.ledger)
        self.assertEqual((record['body_bytes'], record['body_sha256']), (10, hashlib.sha256(b'0123456789').hexdigest()))
        self.assertEqual((record['response_status'], record['client_closed']), (None, True))
        self.assertEqual(self.state()['registrations'], 0)

    def test_sequence_is_atomic_under_concurrency(self):
        threads = [threading.Thread(target=self.request, args=('POST', '/receipts', b'{}')) for _ in range(20)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(sorted(r['sequence'] for r in self.ledger()), list(range(1, 21)))
        self.assertEqual(self.state()['registrations'], 20)

    def test_two_runs_are_isolated(self):
        other = self.run + '-b'
        self.request('POST', '/receipts', b'{}')
        self.request('PUT', '/draft', b'{"value":"a"}')
        response, payload = self.request('POST', '/receipts', b'{}', run=other)
        self.assertEqual(payload, b'{"accepted":true,"sequence":1}')
        self.assertEqual([r['path'] for r in self.ledger()], ['/runs/%s/receipts' % self.run, '/runs/%s/draft' % self.run])
        self.assertEqual([(r['sequence'], r['path']) for r in self.ledger(other)], [(1, '/runs/%s/receipts' % other)])
        self.assertIsNone(self.state(other)['draft_hex'])

    def test_requests_outside_runs_are_not_logged(self):
        for path in ['/healthz', '/admin/runs/%s/ledger' % self.run, '/runs/bad%2Fid/orders', '/orders']:
            self.request('GET', path, port=self.fixture.data_port)
        self.assertEqual(self.request('GET', '/healthz', port=self.fixture.data_port)[1], b'{"ok":true}')
        self.assertEqual(self.request('GET', '/admin/runs/%s/ledger' % self.run, port=self.fixture.data_port)[0].status, 404)
        self.assertEqual(self.ledger(), [])


class Admin(FixtureTest):
    def test_every_admin_route_requires_bearer_token(self):
        routes = [('GET', '/admin/health'), ('GET', '/admin/tls-certificate'), ('GET', '/admin/runs/r/ledger'),
                  ('GET', '/admin/runs/r/tls-handshakes'), ('GET', '/admin/runs/r/state'),
                  ('POST', '/admin/runs/r/tls-listener'), ('DELETE', '/admin/runs/r'), ('GET', '/runs/r/orders')]
        for method, path in routes:
            for token in [None, 'wrong', TOKEN + 'x']:
                with self.subTest(path=path, token=token):
                    response, payload = self.admin(method, path, token)
                    self.assertEqual((response.status, payload), (401, b'{"error":"unauthorized"}'))
        self.assertEqual(self.admin('GET', '/runs/r/orders')[0].status, 404)
        self.assertTrue(self.admin_json('GET', '/admin/health')['ok'])
        self.assertEqual(self.free_tls(), 2)

    def free_tls(self):
        return self.admin_json('GET', '/admin/health')['tls_slots_free']

    def test_reset_clears_only_this_run_and_restarts_counters(self):
        other = self.run + '-keep'
        self.request('POST', '/receipts', b'{}')
        self.request('PUT', '/draft', b'{}')
        self.request('POST', '/receipts', b'{}', run=other)
        self.assertEqual(self.admin_json('DELETE', '/admin/runs/' + self.run), {'reset': True})
        self.assertEqual(self.ledger(), [])
        self.assertEqual((self.state()['registrations'], self.state()['draft_hex']), (0, None))
        self.assertEqual(len(self.ledger(other)), 1)
        self.assertEqual(self.request('POST', '/receipts', b'{}')[1], b'{"accepted":true,"sequence":1}')

    def test_reset_waits_for_inflight_handlers(self):
        worker = threading.Thread(target=self.request, args=('GET', '/slow?ms=2000'))
        worker.start()
        wait_for(lambda: self.state()['inflight'])
        response, payload = self.admin('DELETE', '/admin/runs/' + self.run)
        self.assertEqual((response.status, payload), (409, b'{"error":"run_busy"}'))
        worker.join()
        self.assertEqual(len(self.ledger()), 1)
        self.assertEqual(self.admin_json('DELETE', '/admin/runs/' + self.run), {'reset': True})
        self.assertEqual(self.ledger(), [])

    def test_config_requires_admin_token(self):
        for env in [{}, {'FIXTURE_ADMIN_TOKEN': 'short'}]:
            with self.assertRaises(SystemExit):
                fx.config_from_env(env)
        self.assertEqual(fx.parse_ports('18443-18445,18500'), [18443, 18444, 18445, 18500])


class Tls(FixtureTest):
    def setUp(self):
        super().setUp()
        self.addCleanup(self.admin, 'DELETE', '/admin/runs/' + self.run)
    def open_listener(self, run=None, status=201):
        return self.admin_json('POST', '/admin/runs/%s/tls-listener' % (run or self.run), status)

    def handshakes(self, run=None):
        return self.admin_json('GET', '/admin/runs/%s/tls-handshakes' % (run or self.run))

    def connect(self, port, context):
        with socket.create_connection(('127.0.0.1', port), timeout=5) as sock:
            with context.wrap_socket(sock, server_hostname='localhost') as tls:
                return tls.version()

    def test_listener_per_run_logs_failed_and_trusted_handshakes(self):
        info = self.open_listener()
        port = info['port']
        self.assertEqual(info, {'run_id': self.run, 'listener_id': 'tls-' + self.run, 'port': port,
                                'tls_base_url': 'https://localhost:%d/runs/%s' % (port, self.run)})
        self.assertEqual(self.open_listener(status=200), info)
        socket.create_connection(('127.0.0.1', port)).close()  # TCP probe: not a handshake
        with self.assertRaises(ssl.SSLCertVerificationError):
            self.connect(port, ssl.create_default_context())
        failed, = wait_for(self.handshakes)
        self.assertEqual({k: failed[k] for k in ['run_id', 'listener_id', 'failed']},
                         {'run_id': self.run, 'listener_id': 'tls-' + self.run, 'failed': True})
        self.assertRegex(failed['at'], r'\A\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\Z')
        self.assertTrue(failed['error'])
        _, pem = self.admin('GET', '/admin/tls-certificate')
        with tempfile.TemporaryDirectory() as directory:
            cafile = os.path.join(directory, 'ca.pem')
            Path(cafile).write_bytes(pem)
            self.connect(port, ssl.create_default_context(cafile=cafile))
        records = wait_for(lambda: len(self.handshakes()) == 2 and self.handshakes())
        self.assertEqual([r['failed'] for r in records], [True, False])
        self.assertEqual(self.ledger(), [])

    def test_two_runs_get_separate_listeners_and_pool_is_bounded(self):
        a, b = self.run + '-a', self.run + '-b'
        port_a, port_b = self.open_listener(a)['port'], self.open_listener(b)['port']
        self.assertNotEqual(port_a, port_b)
        self.assertEqual(self.open_listener(self.run + '-c', 503), {'error': 'no_tls_port'})
        with self.assertRaises(ssl.SSLError):
            self.connect(port_a, ssl.create_default_context())
        self.assertEqual(len(wait_for(lambda: self.handshakes(a))), 1)
        self.assertEqual(self.handshakes(b), [])
        for run in (a, b):
            self.admin_json('DELETE', '/admin/runs/' + run)

    def test_reset_closes_listener_and_clears_handshakes(self):
        port = self.open_listener()['port']
        with self.assertRaises(ssl.SSLError):
            self.connect(port, ssl.create_default_context())
        wait_for(self.handshakes)
        self.assertEqual(self.admin_json('DELETE', '/admin/runs/' + self.run), {'reset': True})
        self.assertEqual(self.handshakes(), [])
        self.assertIsNone(self.state()['tls_listener'])
        with self.assertRaises(OSError):
            socket.create_connection(('127.0.0.1', port), timeout=2).close()
        self.assertEqual(self.open_listener()['run_id'], self.run)
        self.admin_json('DELETE', '/admin/runs/' + self.run)


if __name__ == '__main__':
    unittest.main()
