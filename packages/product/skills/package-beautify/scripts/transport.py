"""Remove only unobserved, native, identity-T transport carriers.

Ordinary operations may be lifted intact; execution/variable context is guarded.
Both schemas and every boundary route are proved before any output is written.
"""
import copy
import os
from pathlib import Path
import re
import tempfile
import zipfile

import archive
import beautify
import boundary
import dependencies
import endpoint_contracts
import result_contracts


def require(value, reason):
    if not value: raise ValueError(reason)


def table_schema(producer, port):
    info = result_contracts.node_endpoint(producer, port)
    require(info['kind'] == 'T', 'TRANSPORT_NON_TABLE_SOURCE')
    return info['items']


def validate(source, plan):
    beautify.exact_keys(plan, ['operation', 'source_sha256', 'modules'], ['operation', 'source_sha256', 'modules'])
    require(plan['operation'] == 'transport_unwrap', 'TRANSPORT_OPERATION_REQUIRED')
    require(plan['source_sha256'] == beautify.file_hash(source), 'STALE_SOURCE')
    require(isinstance(plan['modules'], list) and plan['modules'], 'TRANSPORT_SELECTION_REQUIRED')
    infos, data, roots = beautify.load(source)
    extra = {name:payload for name,payload in data.items() if name.endswith('.xml') and not name.endswith('/Unit.xml')}
    index = dependencies.build(roots, extra)
    seen = set(); proofs = []
    for selection in plan['modules']:
        beautify.exact_keys(selection, ['id', 'roots'], ['id', 'roots'])
        module = selection['id']
        require(isinstance(module, str) and module in roots and module not in seen, 'TRANSPORT_UNKNOWN_MODULE')
        seen.add(module)
        require(isinstance(selection['roots'], list) and selection['roots'] and all(isinstance(identity,str) for identity in selection['roots']) and len(set(selection['roots'])) == len(selection['roots']), 'TRANSPORT_INVALID_ROOTS')
        workflows = beautify.workflows(roots[module])
        for identity in selection['roots']:
            scope, _, guid = identity.rpartition('/')
            require(scope in workflows, 'TRANSPORT_UNKNOWN_SCOPE')
            workflow = workflows[scope]; node = beautify.find_guid(workflow, 'Nodes', guid)
            require(node is not None and node.get('VendorGuid') == boundary.VENDOR_SUBMODEL and node.get('GlobalNodeID') and node.get('Visibility') in (None,'mvPrivate'), 'TRANSPORT_PUBLIC_OR_UNKNOWN_NODE')
            require(not dependencies.archive_exclusions(index, module, identity), 'TRANSPORT_OBSERVED_CONTEXT')
            inner = node.find('Component/Engine/ModelUnit/WorkFlow')
            require(inner is not None and not inner.findall('Annotations/Item') and not inner.findall('ServiceLinks/Item'), 'TRANSPORT_WORK_OR_CONTROL_CONTEXT')
            input_node = beautify.find_guid(inner, 'ServiceNodes', boundary.GUID_INPUT_NODE)
            output_node = beautify.find_guid(inner, 'ServiceNodes', boundary.GUID_OUTPUT_NODE)
            require(input_node is not None and output_node is not None, 'TRANSPORT_BOUNDARIES_MISSING')
            inputs = []; outputs = []
            for direction, values in [('Input',inputs),('Output',outputs)]:
                for port in node.findall(direction+'Ports/Item'):
                    if direction == 'Input': socket_item = beautify.find_guid(node.find('Component'), 'InputSockets', port.get('Guid'))
                    else: socket_item = beautify.find_guid(output_node.find('Component'), 'InputSockets', port.get('Guid'))
                    facts = endpoint_contracts.read(node if direction == 'Input' else output_node, port.get('Guid'), 'Input')
                    require(facts['kind'] == 'T' and socket_item is not None and socket_item.get('SocketDefVendorGuid') == boundary.SOCKET_DEF['T','in'], 'TRANSPORT_NON_TABLE')
                    source_schema=facts['socket'].find('DataSource')
                    require(source_schema is not None and source_schema.get('SyncThroughColumns')=='true', 'TRANSPORT_NOT_FULL_IDENTITY_T')
                    columns = socket_item.findall('Socket/DataSource/ColumnDefs/Item')
                    boundary.validate_table_transport(columns)
                    values.append((port.get('Guid'),port.get('DisplayName'),'T',columns))
            require(outputs and (inputs or inner.findall('Nodes/Item')), 'TRANSPORT_NO_RESULT')
            in_ids = [row[0] for row in inputs]; out_ids = [row[0] for row in outputs]
            require(None not in in_ids+out_ids and len(set(in_ids)) == len(in_ids) and len(set(out_ids)) == len(out_ids), 'TRANSPORT_AMBIGUOUS_PORTS')
            nodes = beautify.node_map(inner); routes = {}; lifted_links = []
            ordinary = inner.findall('Nodes/Item')
            require(set(beautify.node_map(workflow)) & {item.get('Guid') for item in ordinary} == set(), 'TRANSPORT_SCOPED_ID_COLLISION')
            for atom in ordinary:
                engine = atom.find('Component/Engine')
                require(engine is not None and atom.find('Component/Engine/ModelUnit') is None and engine.get(beautify.XSI_TYPE) in {'TBGCalcData','TBGFilterDataEngine','TBGGroupDataEngine','TBGSortingEngine','TBGDuplicatesEngine','TBGCrossTabEngine','TBGJoinDataEngine','TBGImportTextFile','TBGImportExcelFileEngine'}, 'TRANSPORT_OPAQUE_OPERATION')
                require(atom.get('Visibility') in (None,'mvPrivate') and atom.get('AccessModifier') in (None,'amPrivate','private') and not atom.get('PublishedName') and not atom.get('__baseGuid') and not atom.find('Component').get('ReferencedVendorGuid') and not dependencies.archive_exclusions(index,module,beautify.scoped(identity,atom.get('Guid'))), 'TRANSPORT_OBSERVED_OPERATION')
                for element in atom.iter():
                    if not isinstance(element.tag,str): continue
                    require(not any(key.lower() in ('filename','path','file','directory') and (element is not engine or key!='FileName' or engine.get(beautify.XSI_TYPE) not in ('TBGImportTextFile','TBGImportExcelFileEngine')) for key in element.attrib), 'TRANSPORT_RESOURCE_ATTRIBUTE_UNSUPPORTED')
                    require(not any(key.lower() in ('filename','path','file','directory') and not archive.literal_file(value) for key,value in element.attrib.items()), 'TRANSPORT_DYNAMIC_RESOURCE')
                    require(element.tag.lower() not in ('code','script','python','pythoncode','program'), 'TRANSPORT_OPAQUE_CODE')
                    require(not any(re.search(r'(?<!\w)Var(?!\w)',value) for value in [element.text or '',*element.attrib.values()]), 'TRANSPORT_VARIABLE_CONTEXT')
                    require(not any(key.lower() in ('scope','basenodeguid','referencedvendorguid','basemoduleguid','basemoduleid','moduleguid','moduleid') for key in element.attrib), 'TRANSPORT_OPERATION_CONTEXT')
            for link in inner.findall('Links/Item'):
                edge = beautify.endpoints(link)
                require(edge is not None and beautify.valid_endpoints(nodes,edge,'Links') and edge[0] != boundary.GUID_OUTPUT_NODE and edge[2] != boundary.GUID_INPUT_NODE, 'TRANSPORT_UNKNOWN_INNER_ROUTE')
                require(set(link.attrib)=={'Guid'} and set(link.find('SourcePort').attrib)==set(link.find('TargetPort').attrib)=={'NodeGuid','PortGuid'} and len(link)==2, 'TRANSPORT_LINK_CONTEXT')
                a = endpoint_contracts.socket_contract(nodes[edge[0]],edge[1],'Output',allow_marker=edge[0] == boundary.GUID_INPUT_NODE); b = endpoint_contracts.socket_contract(nodes[edge[2]],edge[3],'Input')
                require(a is not None and b is not None and a['kind'] == b['kind'] == 'T', 'TRANSPORT_NON_TABLE_ROUTE')
                if edge[2] == boundary.GUID_OUTPUT_NODE:
                    require(edge[3] in out_ids and edge[3] not in routes, 'TRANSPORT_OUTPUT_CARDINALITY')
                    if edge[0] == boundary.GUID_INPUT_NODE:
                        columns = next(row[3] for row in inputs if row[0]==edge[1])
                    else: columns = table_schema(nodes[edge[0]],edge[1])
                    require([beautify.normalized(column) for column in columns] == [beautify.normalized(column) for column in next(row[3] for row in outputs if row[0]==edge[3])], 'TRANSPORT_SCHEMA_TRANSFORM')
                    routes[edge[3]] = (edge[0],edge[1])
                else: lifted_links.append(link)
            require(not ({link.get('Guid') for link in lifted_links}&{link.get('Guid') for link in workflow.findall('Links/Item')}), 'TRANSPORT_LINK_ID_COLLISION')
            require(set(routes) == set(out_ids) and {beautify.endpoints(link)[1] for link in inner.findall('Links/Item') if beautify.endpoints(link)[0]==boundary.GUID_INPUT_NODE} == set(in_ids), 'TRANSPORT_UNUSED_OR_UNKNOWN_PORT')
            parts = [beautify.etree.Element(tag) for tag in ('Nodes','Links','ServiceNodes','ServiceLinks','Annotations')]
            parts[0].extend(copy.deepcopy(atom) for atom in ordinary)
            parts[1].extend(copy.deepcopy(link) for link in inner.findall('Links/Item'))
            parts[2].extend([boundary.build_input_node(inputs,identity),boundary.build_output_node(outputs,identity),boundary.build_variables_node(identity)])
            expected = boundary.build_submodel_item(guid,node.get('GlobalNodeID'),node.get('DisplayName'),inputs,outputs,*parts)
            if node.get('Visibility') is not None: expected.set('Visibility',node.get('Visibility'))
            expected_inner = expected.find('Component/Engine/ModelUnit/WorkFlow')
            for expected_service in expected_inner.findall('ServiceNodes/Item'):
                actual_service = beautify.find_guid(inner,'ServiceNodes',expected_service.get('Guid'))
                require(actual_service is not None, 'TRANSPORT_SERVICE_CONTEXT')
                expected_service.set('GlobalNodeID',actual_service.get('GlobalNodeID',''))
            skeleton = copy.deepcopy(node)
            for pos in skeleton.findall('.//Position'):
                require(set(pos.attrib) <= {'Left','Top'} and len(pos)==0 and pos.text is None, 'TRANSPORT_POSITION_CONTEXT')
                pos.getparent().remove(pos)
            for pos in expected.findall('.//Position'): pos.getparent().remove(pos)
            require(beautify.normalized(skeleton) == beautify.normalized(expected), 'TRANSPORT_EXECUTION_OR_UNKNOWN_CONTEXT')
            incoming = {}; outgoing = []
            for link in workflow.findall('Links/Item'):
                edge = beautify.endpoints(link)
                require(edge is not None, 'TRANSPORT_UNKNOWN_OUTER_ROUTE')
                if guid not in (edge[0],edge[2]): continue
                require(edge[0] != edge[2] and set(link.attrib)=={'Guid'} and set(link.find('SourcePort').attrib)==set(link.find('TargetPort').attrib)=={'NodeGuid','PortGuid'} and len(link)==2, 'TRANSPORT_LINK_CONTEXT')
                require(beautify.valid_endpoints(beautify.node_map(workflow),edge,'Links'), 'TRANSPORT_UNKNOWN_ENDPOINT')
                if edge[2] == guid:
                    require(edge[3] in in_ids and edge[3] not in incoming, 'TRANSPORT_INPUT_CARDINALITY')
                    info = beautify.port_info(beautify.node_map(workflow)[edge[0]],edge[1],'Output')
                    require(info is not None and info['kind']=='T', 'TRANSPORT_NON_TABLE_SOURCE')
                    # A full input identity must consume the complete exposed
                    # producer schema; subset/reorder/casts are not pass-through.
                    expected_columns = table_schema(beautify.node_map(workflow)[edge[0]],edge[1])
                    require([beautify.normalized(column) for column in expected_columns] == [beautify.normalized(column) for column in next(row[3] for row in inputs if row[0]==edge[3])], 'TRANSPORT_SOURCE_SCHEMA_MISMATCH')
                    incoming[edge[3]] = link
                else:
                    require(edge[1] in routes, 'TRANSPORT_UNKNOWN_OUTPUT')
                    outgoing.append(link)
            require(set(incoming) == set(in_ids) and {beautify.endpoints(link)[1] for link in outgoing} == set(out_ids), 'TRANSPORT_UNUSED_OR_TERMINAL')
            require(not any(beautify.endpoints(link) and guid in (beautify.endpoints(link)[0],beautify.endpoints(link)[2]) for link in workflow.findall('ServiceLinks/Item')), 'TRANSPORT_CONTROL_CONTEXT')
            removed = {value for element in [node,*inner.findall('ServiceNodes/Item')] for key in ('Guid','GlobalNodeID') for value in [element.get(key)] if value and value not in beautify.SERVICE_IDS}
            permitted = {endpoint for link in [*incoming.values(),*outgoing] for endpoint in (link.find('SourcePort'),link.find('TargetPort'))}
            matcher = re.compile(r'(?<![\w-])(?:'+'|'.join(re.escape(value) for value in sorted(removed,key=lambda value:(-len(value),value)))+r')(?![\w-])')
            for name,payload in data.items():
                if not name.endswith('.xml'): continue
                document = roots.get(name[:-9]) if name.endswith('/Unit.xml') else None
                if document is None: document = beautify.parse_xml(payload)
                for element in document.iter():
                    if not isinstance(element.tag,str) or element is node or node in element.iterancestors() or element in permitted: continue
                    if element.tag=='Annotations' or any(parent.tag=='Annotations' for parent in element.iterancestors()): continue
                    require(not any(matcher.search(value) for value in [element.text or '', *element.attrib.values()]), 'TRANSPORT_EXTERNAL_IDENTITY_USE')
            proofs.append({'module':module,'scope':scope,'id':identity,'guid':guid,'node':node,'workflow':workflow,'routes':routes,'incoming':incoming,'outgoing':outgoing,'ordinary':ordinary,'lifted_links':lifted_links,
                           'removed_objects':[beautify.scoped(identity, item.get('Guid')) for item in inner.findall('ServiceNodes/Item')], 'removed_identity':identity,'same_directory_resources':any(not archive.absolute_file(atom.find('Component/Engine').get('FileName','')) and atom.find('Component/Engine').get('FileName') for atom in ordinary)})
    selected = {(row['module'],row['scope'],row['guid']) for row in proofs}
    for row in proofs:
        adjacent = {beautify.endpoints(link)[0] for link in row['incoming'].values()} | {beautify.endpoints(link)[2] for link in row['outgoing']}
        require(not any((row['module'],row['scope'],guid) in selected for guid in adjacent), 'TRANSPORT_CHAIN_UNSUPPORTED')
    return {'infos':infos,'data':data,'roots':roots,'proofs':proofs}


def rebuild(source, plan):
    state = validate(source, plan); result = dict(state['data'])
    state['original_objects']=dependencies.object_locations(state['roots'])
    changed = {row['module'] for row in state['proofs']}
    for row in state['proofs']:
        parent = row['workflow']; inner = row['node'].find('Component/Engine/ModelUnit/WorkFlow')
        for link in row['outgoing']:
            edge = beautify.endpoints(link); origin, port = row['routes'][edge[1]]
            if origin == boundary.GUID_INPUT_NODE:
                source_edge = beautify.endpoints(row['incoming'][port]); origin, port = source_edge[0],source_edge[1]
            link.find('SourcePort').set('NodeGuid',origin); link.find('SourcePort').set('PortGuid',port)
        for link in row['lifted_links']:
            edge = beautify.endpoints(link)
            if edge[0] == boundary.GUID_INPUT_NODE:
                incoming = beautify.endpoints(row['incoming'][edge[1]])
                link.find('SourcePort').set('NodeGuid',incoming[0]); link.find('SourcePort').set('PortGuid',incoming[1])
            parent.find('Links').append(link)
        for atom in row['ordinary']: parent.find('Nodes').append(atom)
        for link in row['incoming'].values(): link.getparent().remove(link)
        row['node'].getparent().remove(row['node'])
    for module in changed:
        result[module+'/Unit.xml'] = beautify.serialize(state['roots'][module]); result.pop(module+'/Unit.bin',None)
    require('PackageIndex.xml' in result, 'TRANSPORT_INDEX_REQUIRED')
    index = beautify.parse_xml(result['PackageIndex.xml'])
    for item in index.findall('.//Unit'):
        if item.get('XMLFile','').replace('\\','/').lstrip('/') in {module+'/Unit.xml' for module in changed}:
            if item.get('BinFile'): require(item.get('BinFile').replace('\\','/').lstrip('/') == item.get('XMLFile').replace('\\','/').lstrip('/').removesuffix('.xml')+'.bin', 'TRANSPORT_UNKNOWN_CACHE')
            item.attrib.pop('BinFile',None)
    result['PackageIndex.xml'] = beautify.serialize(index); result.pop('PackageIndex.bin',None)
    return state,result,changed


def verify(source, output, plan):
    state, expected, changed = rebuild(source,plan); _, actual, roots = beautify.load(output)
    require(set(actual)==set(expected) and all(actual[name]==payload for name,payload in expected.items()), 'TRANSPORT_FORWARD_CONTRACT')
    source_state = validate(source,plan)
    resource_context(source_state,source,output)
    verify_inverse(source_state,roots)
    return {'valid':True,'source_sha256':beautify.file_hash(source),'output_sha256':beautify.file_hash(output),'forward_contract':True,'inverse_contract':True,'logical_graph_contract':True,
            'removed_transport_objects':[{'module':row['module'],'id':identity} for row in source_state['proofs'] for identity in [row['id'],*row['removed_objects']]],
            'native_execution_verified':False}



def verify_inverse(state, actual):
    for module in {row['module'] for row in state['proofs']}:
        restored = copy.deepcopy(actual[module]); original = state['roots'][module]
        for row in [row for row in state['proofs'] if row['module']==module]:
            wf = beautify.workflows(restored)[row['scope']]
            skeleton = copy.deepcopy(row['node']); inner = skeleton.find('Component/Engine/ModelUnit/WorkFlow')
            inner.find('Nodes')[:]=[]
            keep={link.get('Guid') for link in row['lifted_links']}
            for link in list(inner.find('Links')):
                if link.get('Guid') in keep: inner.find('Links').remove(link)
            for old in row['outgoing']:
                current = beautify.find_guid(wf,'Links',old.get('Guid')); edge = beautify.endpoints(old)
                origin, port = row['routes'][edge[1]]
                if origin == boundary.GUID_INPUT_NODE:
                    incoming = beautify.endpoints(row['incoming'][port]); origin, port = incoming[0],incoming[1]
                require(current is not None and beautify.endpoints(current)==(origin,port,edge[2],edge[3]), 'TRANSPORT_LOGICAL_GRAPH_CONTRACT')
                current.find('SourcePort').attrib.clear();current.find('SourcePort').attrib.update(old.find('SourcePort').attrib)
            for old in row['ordinary']:
                current = beautify.find_guid(wf,'Nodes',old.get('Guid'))
                require(current is not None, 'TRANSPORT_LIFTED_OPERATION_MISSING')
                inner.find('Nodes').append(current)
            for old in row['lifted_links']:
                current = beautify.find_guid(wf,'Links',old.get('Guid'))
                require(current is not None, 'TRANSPORT_LIFTED_LINK_MISSING')
                current.find('SourcePort').attrib.clear();current.find('SourcePort').attrib.update(old.find('SourcePort').attrib)
                inner.find('Links').insert(row['node'].find('Component/Engine/ModelUnit/WorkFlow/Links').index(old),current)
            wf.find('Nodes').insert(row['workflow'].find('Nodes').index(row['node']),skeleton)
            for link in sorted(row['incoming'].values(),key=lambda link:row['workflow'].find('Links').index(link)):
                wf.find('Links').insert(row['workflow'].find('Links').index(link),copy.deepcopy(link))
        require(beautify.normalized(original)==beautify.normalized(restored) and beautify.document_envelope(original)==beautify.document_envelope(restored), 'TRANSPORT_INVERSE_CONTRACT')


def resource_context(state,source,output):
    require(not any(row['same_directory_resources'] for row in state['proofs']) or Path(source).resolve().parent==Path(output).resolve().parent, 'TRANSPORT_RELATIVE_RESOURCE_REQUIRES_SAME_DIRECTORY')

def apply(source, plan, output):
    source=Path(source);output=Path(output)
    require(source.resolve()!=output.resolve() and not output.exists(), 'Refuse overwrite of source/existing output')
    state,result,_=rebuild(source,plan)
    resource_context(state,source,output)
    descriptor,name=tempfile.mkstemp(prefix=output.name+'.',suffix='.pending',dir=output.parent);temporary=Path(name)
    try:
        with os.fdopen(descriptor,'wb') as stream:
            with zipfile.ZipFile(stream,'w') as package:
                for info in state['infos']:
                    if info.filename in result:package.writestr(info,result[info.filename])
        report=verify(source,temporary,plan);os.link(temporary,output);return report
    finally:
        if temporary.exists():temporary.unlink()
