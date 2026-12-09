"""Own-XML common-start recognition and exact routes; never move authority.

All identities are local to the supplied workflow. Recognition is deliberately
separate from partition permission, pin discharge, and managed-run registration.
"""
import copy
import hashlib
import json
import re
from pathlib import PureWindowsPath

import beautify
import boundary

VENDOR_EXCEL_IMPORT = 'b391583d-e11b-4ee3-96ce-1438f9d3df5d'
VENDOR_NATIVE_LGD_IMPORT = '35a6e054-ee0c-42f6-bda6-af10b57a36aa'
NATIVE_LGD_CONNECTION = '78ce58f4-e818-3754-bc2e-6af868677420'
MODE_FLAGS = ('retain_data_inputs', 'allow_native_lgd')


def require(condition, message):
    if not condition:
        raise ValueError('COMMON_START_' + message)


def service_shell(element):
    """Compare a closed native service shell modulo XML formatting only."""
    clone=copy.deepcopy(element)
    for item in clone.iter():
        require(isinstance(item.tag,str)
                and re.fullmatch(r'[ \t\r\n]*',item.text or '') is not None
                and re.fullmatch(r'[ \t\r\n]*',item.tail or '') is not None,'SERVICE_TEXT')
        item.text=None;item.tail=None
    return beautify.normalized(clone)


def canonical_link(item):
    require(item.tag == 'Item' and set(item.attrib) == {'Guid'} and item.get('Guid'), 'LINK_ENVELOPE')
    require([child.tag for child in item] == ['SourcePort', 'TargetPort'], 'LINK_CHILDREN')
    for child in item:
        require(set(child.attrib) == {'NodeGuid', 'PortGuid'} and all(child.attrib.values()) and not len(child), 'LINK_ENDPOINT')
    require(all(re.fullmatch(r'[ \t\r\n]*',element.text or '') is not None
                and re.fullmatch(r'[ \t\r\n]*',element.tail or '') is not None for element in item.iter()), 'LINK_PAYLOAD')
    return beautify.endpoints(item)


def retained_input_ports(owner, actual, expected):
    """Certify the ordinary API before comparing the untouched native shell."""
    import endpoint_contracts
    import interface_api

    try:
        outside = interface_api.complete(owner)['input_ports']
        inside = interface_api.complete(actual)['output_ports']
        require(inside and inside == outside and all(port['kind'] in ('T', 'V') for port in inside), 'DATA_INPUT_API')
        for port in inside:
            guid = port['guid']
            marker = endpoint_contracts.socket_contract(actual, guid, allow_marker=True)
            source = endpoint_contracts.socket_contract(owner, guid, 'Input')
            require(marker['marker'] and marker['name'] == source['name'], 'DATA_INPUT_API')
    except ValueError as error:
        raise ValueError('COMMON_START_DATA_INPUT_API') from error
    for path in ('OutputPorts', 'Component/OutputSockets'):
        expected.find(path)[:] = list(copy.deepcopy(actual.find(path)))
    return {port['guid'] for port in inside}


def recognize(workflow, *, retain_data_inputs=False, strict_links=False):
    """Return the complete direct fanout from a canonical own Generic owner."""
    unit = workflow.getparent()
    engine = unit.getparent() if unit is not None else None
    component = engine.getparent() if engine is not None else None
    owner = component.getparent() if component is not None else None
    require(unit is not None and unit.tag == 'ModelUnit' and unit.findall('WorkFlow') == [workflow]
            and engine.tag == 'Engine' and engine.get(beautify.XSI_TYPE) == 'TBGModelGenericComponentEngine'
            and component.tag == 'Component' and owner.tag == 'Item'
            and owner.get('VendorGuid') == boundary.VENDOR_SUBMODEL
            and component.findall('Engine') == [engine] and engine.findall('ModelUnit') == [unit]
            and owner.get('IsDerivedVendor') != 'true' and not owner.get('__baseGuid')
            and not component.get('ReferencedVendorGuid') and not beautify.raw_inherited_context(owner), 'OWNER')
    require(all(len(workflow.findall(tag)) == 1 for tag in (*beautify.NODE_CONTAINERS, *beautify.LINK_CONTAINERS)), 'CONTAINERS')
    items = [node for tag in beautify.NODE_CONTAINERS for node in workflow.findall(tag + '/Item')]
    ids = [node.get('Guid', '').casefold() for node in items]
    require(all(ids) and len(ids) == len(set(ids)), 'NODE_IDENTITY')
    nodes = beautify.node_map(workflow)
    actual = nodes.get(boundary.GUID_INPUT_NODE)
    require(actual is not None and actual.getparent().tag == 'ServiceNodes', 'INPUT_NODE')
    expected = boundary.build_input_node([], 'recognition-only')
    if actual.get('GlobalNodeID'):
        expected.set('GlobalNodeID', actual.get('GlobalNodeID'))
    else:
        expected.attrib.pop('GlobalNodeID', None)
    boundary.adapt_native_service_template(expected, actual)
    if actual.find('Component/OutputSockets') is None:
        expected.find('Component').remove(expected.find('Component/OutputSockets'))
    positions = actual.findall('Position')
    require(len(positions) <= 1, 'INPUT_POSITION')
    for position in positions:
        require(not len(position) and set(position.attrib) <= {'Left', 'Top', 'Width', 'Height'}
                and not (position.text or '').strip(), 'INPUT_POSITION')
        expected.append(copy.deepcopy(position))
    data_ports = retained_input_ports(owner, actual, expected) if retain_data_inputs else None
    require(service_shell(expected) == service_shell(actual), 'INPUT_ENVELOPE')
    links = [item for tag in beautify.LINK_CONTAINERS for item in workflow.findall(tag + '/Item')]
    ids = [item.get('Guid', '').casefold() for item in links]
    require(all(ids) and len(ids) == len(set(ids)), 'LINK_IDENTITY')
    if retain_data_inputs or strict_links:
        require(all(len(link.findall('SourcePort')) == len(link.findall('TargetPort')) == 1
                    for link in links), 'AMBIGUOUS_LINK_ENDPOINTS')
    starts = {}
    data_links = {}
    recipients = set()
    for item in links:
        edge = beautify.endpoints(item)
        if edge is None or edge[0] != boundary.GUID_INPUT_NODE:
            continue

        if data_ports is not None and edge[1] != boundary.GUID_SVC_SYNC_OUT:
            require(edge[1] in data_ports and item.getparent().tag == 'Links'
                    and beautify.valid_endpoints(nodes, edge, 'Links'), 'DATA_INPUT_ROUTE')
            require(canonical_link(item) == edge, 'DATA_INPUT_ROUTE')
            data_links[item.get('Guid')] = item
            continue
        require(item.getparent().tag == 'Links', 'START_CONTAINER')
        edge = canonical_link(item)
        require(edge[1] == boundary.GUID_SVC_SYNC_OUT and edge[3] == boundary.GUID_SVC_SYNC_IN, 'START_PORT')
        target = nodes.get(edge[2])
        require(target is not None and target.getparent().tag == 'Nodes' and edge[2] not in recipients, 'RECIPIENT')
        shell=beautify.etree.Element('Item')
        boundary.build_service_ports(shell,'submodel')
        for tag in ('ServiceInputPorts','ServiceOutputPorts'):
            require(len(target.findall(tag))==1,'RECIPIENT_SERVICE_ENVELOPE')
            expected_ports=shell.find(tag)
            actual_ports=target.find(tag)
            for port in expected_ports:
                matches=[item for item in actual_ports if item.get('Guid')==port.get('Guid') and item.get('Name')==port.get('Name')]
                if len(matches)==1:
                    if 'DisplayName' in matches[0].attrib:port.set('DisplayName',matches[0].get('DisplayName'))
                    else:port.attrib.pop('DisplayName',None)
            require(service_shell(expected_ports)==service_shell(actual_ports),'RECIPIENT_SERVICE_ENVELOPE')
        recipients.add(edge[2])
        starts[item.get('Guid')] = item
    require(starts, 'EMPTY_FANOUT')
    proof = {'owner': owner, 'input': actual, 'nodes': nodes, 'links': starts}
    if retain_data_inputs:
        proof['retained_data_links'] = data_links
    return proof


def declarations(plan):
    rows = plan.get('common_starts', [])
    require(isinstance(rows, list), 'DECLARATIONS')
    result = {}
    for row in rows:
        fields = ['module', 'scope', 'link_ids', 'basis']
        beautify.exact_keys(row, fields + list(MODE_FLAGS), fields)
        require('retain_data_inputs' not in row or row['retain_data_inputs'] is True, 'DATA_INPUT_MODE')
        require('allow_native_lgd' not in row or row['allow_native_lgd'] is True, 'NATIVE_LGD_MODE')
        require(all(isinstance(row[key], str) and row[key].strip() for key in ('module', 'scope', 'basis')), 'DECLARATION_IDENTITY')
        ids = row['link_ids']
        require(isinstance(ids, list) and ids and all(isinstance(value, str) and value.strip() for value in ids)
                and len(ids) == len({value.casefold() for value in ids}), 'DECLARATION_LINKS')
        key = row['module'], row['scope']
        require(key not in result, 'DUPLICATE_SCOPE')
        result[key] = row
    return result


def require_literal_native_lgd(node, engine, starts):
    """Keep a literal file path and an unused native Connection as own payload."""
    from closed_context import shell_equal, xml_whitespace
    from interface_api import CONTROL_VARIABLES
    from retained_source_context import registration_leaf

    component = node.find('Component')
    require(node.get('VendorGuid') == VENDOR_NATIVE_LGD_IMPORT
            and node.get('Visibility') in (None, 'mvPrivate')
            and set(node.attrib) <= {'Guid', 'Name', 'DisplayName', 'VendorGuid', 'Visibility', 'GenerateNodeTitle'}
            and all(child.tag in ('InputPorts', 'OutputPorts', 'ServiceInputPorts',
                                  'ServiceOutputPorts', 'Component', 'Position') for child in node)
            and len(node.findall('Position')) <= 1
            and len(node.findall('Component')) == 1 and not component.attrib
            and [child.tag for child in component] == ['InputSockets', 'OutputSockets', 'Engine'],
            'NATIVE_LGD_RECIPIENT_ENVELOPE')
    name = engine.get('FileName', '')
    root, *parts = re.split(r'[\\/]', name)
    reserved = re.compile(r'CON|PRN|AUX|NUL|(?:COM|LPT)[1-9¹²³]', re.IGNORECASE)
    require(set(engine.attrib) == {beautify.XSI_TYPE, 'FileName'} and not len(engine)
            and xml_whitespace(engine.text) and xml_whitespace(engine.tail)
            and not root and parts and PureWindowsPath(parts[-1]).suffix.lower() == '.lgd'
            and all(part and part == part.strip() and not part.endswith('.')
                    and not reserved.fullmatch(part.partition('.')[0].rstrip())
                    and not any(ord(char) < 32 or char in '%$*:<>"[]{};|?~@' for char in part)
                    for part in parts), 'NATIVE_LGD_LITERAL_ROOTED_FILE')
    inputs = [port.get('Guid') for port in node.findall('InputPorts/Item')]
    require(inputs in ([NATIVE_LGD_CONNECTION], [NATIVE_LGD_CONNECTION, CONTROL_VARIABLES]),
            'NATIVE_LGD_CONTROL_CONTEXT')
    if CONTROL_VARIABLES in inputs:
        port = beautify.find_guid(node, 'InputPorts', CONTROL_VARIABLES)
        item = beautify.find_guid(component, 'InputSockets', CONTROL_VARIABLES)
        expected = boundary.build_full_socket_item(CONTROL_VARIABLES, 'ControlVariables', 'V', []).find('Socket')
        expected.set('Virgin', 'true')
        socket = item.find('Socket') if item is not None and item.get('Name') == 'ControlVariables' else None
        require(port.get('Name') == 'ControlVariables' and socket is not None
                and shell_equal(expected, socket), 'NATIVE_LGD_CONTROL_CONTEXT')
    outputs = node.findall('OutputPorts/Item')
    output = beautify.port_info(node, outputs[0].get('Guid'), 'Output') if len(outputs) == 1 else None
    require(output is not None and output['kind'] == 'T', 'NATIVE_LGD_TABLE_OUTPUT')
    evidence = registration_leaf(node, _common_start_links=starts)
    require(evidence['opaque_preserved_inputs'] == [NATIVE_LGD_CONNECTION],
            'NATIVE_LGD_UNUSED_CONNECTION')


def _partition(plan, module, scope, workflow, destinations):
    row = declarations(plan).get((module, scope))
    if row is None:
        return None
    proof = recognize(workflow, retain_data_inputs=row.get('retain_data_inputs', False),
                      strict_links=row.get('allow_native_lgd', False))
    require(set(row['link_ids']) == set(proof['links']), 'COMPLETE_FANOUT_REQUIRED')
    moved = {}
    native_lgd_links = []
    starts = tuple(proof['links'].values())
    for guid, link in proof['links'].items():
        target = beautify.endpoints(link)[2]
        if not destinations.get(target, ()):
            continue
        node = proof['nodes'][target]
        engine = node.find('Component/Engine')
        engine_type = engine.get(beautify.XSI_TYPE) if engine is not None else None
        excel = engine_type == 'TBGImportExcelFileEngine' and node.get('VendorGuid') == VENDOR_EXCEL_IMPORT
        native_lgd = row.get('allow_native_lgd', False) and engine_type == 'TBGImportNative'
        require((excel or native_lgd) and not node.get('GlobalNodeID') and not node.get('__baseGuid')
                and node.get('IsDerivedVendor') != 'true' and not beautify.raw_inherited_context(node)
                and node.find('Component/Engine/ModelUnit') is None
                and not node.find('Component').get('ReferencedVendorGuid'), 'MOVED_RECIPIENT')
        for tag in beautify.LINK_CONTAINERS:
            for incident in workflow.findall(tag + '/Item'):
                edge = beautify.endpoints(incident)
                if edge and edge[2] == target:
                    require(incident is link, 'ADDITIONAL_PREREQUISITE')
                if edge and target in (edge[0], edge[2]) and (tag != 'Links' or edge[1] == boundary.GUID_SVC_SYNC_OUT or edge[3] == boundary.GUID_SVC_SYNC_IN):
                    require(incident is link, 'ADDITIONAL_CONTROL')
        if native_lgd:
            require_literal_native_lgd(node, engine, starts)
            native_lgd_links.append(guid)
        moved[guid] = link
    require(moved, 'UNUSED_DECLARATION')
    if row.get('allow_native_lgd'):
        require(native_lgd_links, 'NATIVE_LGD_UNUSED_MODE')
        proof['native_lgd_link_ids'] = native_lgd_links
    return {**proof, 'moved': moved}


class PrefixInputProofRequired(ValueError):
    """A candidate needs independent native prerequisite qualification."""
    def __init__(self,witness):
        self.witness=witness
        super().__init__('COMMON_START_PREFIX_INPUT_CUT_UNPROVED: '+json.dumps(witness,sort_keys=True))


def registration_proof(plan,module,scope,workflow,destinations):
    """Original fanout/member admission; registration is not a group partition.

    Every actual Structure candidate must independently pass prove() below.
    No serialized permission or diagnostic can bypass its input-cut check.
    """
    return _partition(plan,module,scope,workflow,destinations)


def prove(plan,module,scope,workflow,destinations):
    proof=_partition(plan,module,scope,workflow,destinations)
    if proof is None:return None
    prefixes={destinations[beautify.endpoints(link)[2]][:depth]
              for link in proof['moved'].values()
              for depth in range(1,len(destinations[beautify.endpoints(link)[2]])+1)}
    ordinary={guid for guid,node in proof['nodes'].items() if node.getparent().tag=='Nodes'}
    original_starts=tuple(proof['links'].values())
    for prefix in sorted(prefixes):
        inside={guid for guid in ordinary if destinations.get(guid,())[:len(prefix)]==prefix}
        for tag in beautify.LINK_CONTAINERS:
            for link in workflow.findall(tag+'/Item'):
                edge=beautify.endpoints(link)
                unknown=(edge is None or not all(isinstance(value,str) and value for value in edge)
                         or edge[2] not in proof['nodes'])
                incoming=not unknown and edge[2] in inside and edge[0] not in inside
                if (unknown or incoming) and link not in original_starts:
                    raise PrefixInputProofRequired({'module':module,'scope':scope,
                        'source_sha256':plan.get('source_sha256'),'prefix':'/'.join(prefix),
                        'container':tag,'link_id':link.get('Guid'),'endpoints':edge,
                        'reason':'unknown_cut' if unknown else 'incoming_cut',
                        'required_proof':'native_prerequisite_equivalence',
                        'native_prerequisite_equivalence':'unverified'})
    require(not any(destinations.get(beautify.endpoints(link)[2]) for link in proof.get('retained_data_links', {}).values()),
            'DATA_INPUT_RECIPIENT_MUST_REMAIN')
    return proof


def routes(plan, module, scope, proof, destinations):
    """One seam per used prefix, and the unchanged original final delivery."""
    from quality import group_guid
    deliveries = {}
    seams = {}
    for guid, original in proof['moved'].items():
        target = beautify.endpoints(original)[2]
        path = destinations[target]
        deliveries[guid] = (path, copy.deepcopy(original))
        for depth in range(1, len(path) + 1):
            prefix = path[:depth]
            seam_guid = beautify.new_guid(plan['source_sha256'], module, scope, 'v2-common-start', *prefix)
            require(seam_guid not in proof['links'], 'SEAM_COLLISION')
            seams[prefix] = (prefix[:-1], beautify.link(seam_guid, boundary.GUID_INPUT_NODE,
                boundary.GUID_SVC_SYNC_OUT, group_guid(plan, module, scope, prefix), boundary.GUID_SVC_SYNC_IN))
    return deliveries, seams


def verify_routes(plan, module, scope, proof, destinations, actual):
    """Check actual output occurrences; no passed flags or typed service aliases."""
    from quality import group_guid
    deliveries, seams = routes(plan, module, scope, proof, destinations)
    expected = {}
    for path, item in [*deliveries.values(), *seams.values()]:
        physical = tuple(group_guid(plan, module, scope, path[:depth]) for depth in range(1, len(path) + 1))
        expected[item.get('Guid')] = physical, item
    for guid,item in proof['links'].items():
        if guid not in proof['moved']:expected[guid]=(),item
    for guid, (path, item) in expected.items():
        occurrences = actual.get(('Links', guid), [])
        require(len(occurrences) == 1 and occurrences[0][0] == path
                and beautify.normalized(occurrences[0][1]) == beautify.normalized(item), 'ACTUAL_ROUTE_CHANGED')

    for guid, item in proof.get('retained_data_links', {}).items():
        occurrences = actual.get(('Links', guid), [])
        require(len(occurrences) == 1 and occurrences[0][0] == ()
                and beautify.normalized(occurrences[0][1]) == beautify.normalized(item), 'ACTUAL_DATA_INPUT_ROUTE_CHANGED')
    for (tag,guid),occurrences in actual.items():
        for _,item in occurrences:
            edge=beautify.endpoints(item)
            if edge and edge[:2]==(boundary.GUID_INPUT_NODE,boundary.GUID_SVC_SYNC_OUT):
                require(tag=='Links' and guid in expected,'UNEXPECTED_START_ROUTE')
    return {(path, 'Links', guid) for guid, (path, _) in expected.items()}


def describe(plan, module, scope, proof, destinations, pins, *, implementation_sha256, plan_sha256):
    """Hash-only diagnostic observations. No caller may use this as authority."""
    from quality import group_guid
    def digest(element):
        return hashlib.sha256(repr(beautify.normalized(element,remove_position=True)).encode('utf8')).hexdigest()
    def physical(path):
        return '/'.join((scope,*(group_guid(plan,module,scope,path[:depth]) for depth in range(1,len(path)+1))))
    deliveries=[]
    for guid,link in proof['links'].items():
        recipient=beautify.endpoints(link)[2]
        identity=beautify.scoped(scope,recipient)
        deliveries.append({'link_id':guid,'original_recipient':identity,'link_sha256':digest(link),
            'recipient_sha256':digest(proof['nodes'][recipient]),
            'disposition':'moved' if guid in proof['moved'] else 'retained',
            'expected_scope':physical(destinations.get(recipient,())),
            'remaining_pin_causes':sorted(pins.get(identity,set()))})
    _,seams=routes(plan,module,scope,proof,destinations)
    retained_data = {'retained_data_link_ids': list(proof['retained_data_links'])} if 'retained_data_links' in proof else {}
    native_lgd = {'native_lgd_link_ids': proof['native_lgd_link_ids']} if 'native_lgd_link_ids' in proof else {}
    return {**retained_data, **native_lgd, 'source_sha256':plan['source_sha256'],'implementation_sha256':implementation_sha256,
        'plan_sha256':plan_sha256,'module':module,'scope':scope,'owner_sha256':digest(proof['owner']),
        'input_node_sha256':digest(proof['input']),'original_start_count':len(proof['links']),
        'moved_count':len(proof['moved']),'retained_count':len(proof['links'])-len(proof['moved']),
        'deliveries':deliveries,'seams':[{'scope':physical(path),'id':item.get('Guid'),
            'target':beautify.endpoints(item)[2],'link_sha256':digest(item)} for path,item in seams.values()],
        'authorizes_apply':False,'native_execution':'not_performed','activation_equivalence':'unverified'}
