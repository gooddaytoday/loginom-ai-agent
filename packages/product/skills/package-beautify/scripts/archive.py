"""Optional, source-bound relocation of agent-selected closed trees.

Only explicitly named incoming T links may be detached by the opt-in contract.
No node deletion, flattening, boundary routing, access changes or execution.
"""
import argparse
from collections import defaultdict
import copy
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import tempfile
import zipfile

import beautify
import layered_layout
import quality as quality_module
import dependencies
import public_api
from boundary import VENDOR_SUBMODEL, VENDOR_INPUT_NODE, VENDOR_OUTPUT_NODE, VENDOR_VARIABLES_NODE

SAFE_ENGINES={'TBGCalcData','TBGFilterDataEngine','TBGGroupDataEngine','TBGSortingEngine',
              'TBGDuplicatesEngine','TBGCrossTabEngine','TBGJoinDataEngine','TBGModelGenericComponentEngine',
              'TBGModelVariablesComponentEngine'}
BENIGN={'existing hierarchy retained','scope service node','contains pinned dependency'}
UUID_PATTERN=re.compile(r'[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}')
VENDOR_ENGINES={'b391583d-e11b-4ee3-96ce-1438f9d3df5d':'TBGImportExcelFileEngine',
                'dd767700-1321-4c70-ab92-2acfc4db4492':'TBGImportTextFile',
                '45694995-9a46-4b18-a87a-bfbfa5a74eed':'TBGExportExcelFile',
                '5346793b-a4f9-40f2-ae49-b14c731bd0f2':'TBGCustomModelComponentEngine'}
FILE_ENGINES={'TBGImportExcelFileEngine','TBGImportTextFile','TBGExportExcelFile'}


def absolute_file(value):
    return bool(re.match(r'^(?:[A-Za-z]:[\\/]|[\\/])',value))


def literal_file(value):
    return bool(value and not any(char in value for char in '$%{}[]\n\r') and not value.startswith('=')
                and not re.search(r'\bVar\s*\.',value) and not re.match(r'^[A-Za-z][A-Za-z0-9+.-]*://',value))


def archive_id(source_sha, module):
    return beautify.new_guid('archive-postpass',source_sha,module)


def local_link(nodes, edge, tag):
    if not beautify.valid_endpoints(nodes,edge,tag):return False
    if tag=='Links':
        return all(beautify.port_info(nodes[guid],port,direction)['kind'] in ('T','V','Tree')
                   for guid,port,direction in [(edge[0],edge[1],'Output'),(edge[2],edge[3],'Input')])
    return (beautify.find_guid(nodes[edge[0]],'ServiceOutputPorts',edge[1]).get('Name')=='SynchronizationOutputPort'
            and beautify.find_guid(nodes[edge[2]],'ServiceInputPorts',edge[3]).get('Name')=='SynchronizationInputPort')


def unused_private_identity(node, declarations, identity_uses):
    value=node.get('GlobalNodeID')
    if not value or not UUID_PATTERN.fullmatch(value):return False
    if node.get('Visibility') not in (None,'mvPrivate') or node.get('AccessModifier') not in (None,'amPrivate','private') or node.get('PublishedName'):return False
    component=node.find('Component');engine=node.find('Component/Engine')
    if component is None or component.get('ReferencedVendorGuid'):return False
    builtin=(node.get('VendorGuid')==VENDOR_SUBMODEL and engine is not None
             and engine.get(beautify.XSI_TYPE)=='TBGModelGenericComponentEngine'
             and node.find('Component/Engine/ModelUnit/WorkFlow') is not None)
    services={beautify.GUID_INPUT_NODE:(VENDOR_INPUT_NODE,'TBGModelInputComponent'),
              beautify.GUID_OUTPUT_NODE:(VENDOR_OUTPUT_NODE,'TBGModelOutputComponent'),
              beautify.GUID_VARS_NODE:(VENDOR_VARIABLES_NODE,None)}
    spec=services.get(node.get('Guid'))
    canonical_service=bool(spec and node.get('VendorGuid')==spec[0] and component.get(beautify.XSI_TYPE)==spec[1])
    if node.get('Guid')==beautify.GUID_VARS_NODE:
        canonical_service=canonical_service and engine is not None and engine.get(beautify.XSI_TYPE)=='TBGModelVariablesComponentEngine'
    engine_type=engine.get(beautify.XSI_TYPE,'') if engine is not None else ''
    ordinary=(node.getparent().tag=='Nodes' and node.get('Guid') not in beautify.SERVICE_IDS
              and not node.get('__baseGuid') and node.find('.//ModelUnit') is None
              and (engine_type in SAFE_ENGINES or VENDOR_ENGINES.get(node.get('VendorGuid'))==engine_type))
    if not (builtin or canonical_service or ordinary):return False
    if declarations[value.casefold()]!={node}:return False
    # Own Guid may equal GlobalNodeID. Only direct, valid local flow endpoints
    # are then harmless observations; selection closure is checked separately.
    workflow=node.getparent().getparent();nodes=beautify.node_map(workflow)
    for element,key in identity_uses[value.casefold()]:
        if element is node and key in ('Guid','GlobalNodeID') and element.get(key).casefold()==value.casefold():continue
        link=element.getparent();container=link.getparent() if link is not None else None
        if (key=='NodeGuid' and element.tag in ('SourcePort','TargetPort')
            and element.get(key)==node.get('Guid') and container is not None
            and link.tag=='Item' and element is link.find(element.tag)
            and container.tag in beautify.LINK_CONTAINERS and container.getparent() is workflow
            and (edge:=beautify.endpoints(link)) is not None and local_link(nodes,edge,container.tag)):continue
        return False
    return True


def native_reform(node):
    """One local native draft proof; no engine-list or identity exemption."""
    import draft_branches
    if node.get('VendorGuid') != 'dc279f34-55cf-4fee-8bb4-e10de32c88f2':return False
    engine=node.find('Component/Engine')
    if engine is None or dict(engine.attrib)!={beautify.XSI_TYPE:'TBGReformColumnsEngine'}:return False
    if draft_branches.configuration(node)['state']!='draft':return False
    for direction,guid in [('Input','9dc72a3f-56bf-3bfc-84ec-f979daf4da6b'),('Output','4ba0e2c2-69ad-3a32-bbdc-75714efe7a51')]:
        if [item.get('Guid') for item in node.findall(direction+'Ports/Item')]!=[guid]:return False
        socket=beautify.find_guid(node,'Component/'+direction+'Sockets',guid)
        if socket is None or socket.get('Name')!='DataSource' or socket.find('Socket/DataSource').get('SyncThroughColumns')!='true':return False
        if direction=='Output' and socket.find('Socket').get('Virgin')!='true':return False
    control=beautify.find_guid(node,'Component/InputSockets','455b65c3-0587-3a9c-b47e-9b0d285bff3c')
    if control is None or control.get('Name')!='ControlVariables' or len(node.findall('Component/InputSockets/Item'))!=2:return False
    return all(item.get('Guid')=='d3d82f11-b5e6-406f-802b-76a19a2afb6c'
               for item in node.findall('Component/InputSockets/Item/Socket/DataSource/ColumnDefs/Item/Extensions/Item'))


def inherited_views(source, modules, *, _resolution=None, _delivery_context=None):
    """Original local payloads with native binding/context proof; no base merge."""
    effective,_,resolution = _resolution if _resolution is not None else quality_module.resolve(source,modules,delivery_context=_delivery_context)
    proofs = {(row['module'],row['node']):row for row in resolution.get('opaque_external_references',[])
              if row['valid'] and not row['context_reason'] and row['kind'] == 'exec'}
    views = {(module,row['scope'],row['target']):beautify.node_map(beautify.workflows(modules[module])[row['scope']])[row['target']]
             for (module,identity),row in proofs.items()}
    return views,proofs


def inherited_binding(proof):
    if proof.get('binding_kind')=='external-vendor-alias':
        return {key:proof[key] for key in ('module','node','vendor','kind','binding_kind','native_lookup_verified','external_target_inspected','reference_metadata_sha256','local_payload_sha256')}
    return {key:proof[key] for key in ('module','node','vendor','kind','reference_metadata_sha256','local_payload_sha256','link_sha256')}


def identity_observations(roots, data):
    """One package-wide declaration/UUID observation index for exact identity proofs."""
    xml_roots=[*roots.values(),*[beautify.parse_xml(payload) for name,payload in data.items()
                 if name.lower().endswith('.xml') and not name.endswith('/Unit.xml')]]
    declarations=defaultdict(set);identity_uses=defaultdict(list)
    for root in roots.values():
        for node in root.iter():
            parent=node.getparent()
            if parent is not None and parent.tag in ('Nodes','ServiceNodes') and node.get('GlobalNodeID'):
                declarations[node.get('GlobalNodeID').casefold()].add(node)
        for node in root.findall('WorkFlow/Nodes/Item'):
            if not node.get('GlobalNodeID') and node.get('Guid'):
                declarations[node.get('Guid').casefold()].add(node)
        for node in root.findall('Connections/Nodes/Item'):
            if node.get('Guid'):declarations[node.get('Guid').casefold()].add(node)
    for root in xml_roots:
        for element in root.iter():
            for key,value in [*element.attrib.items(),(None,element.text or ''),(None,element.tail or '')]:
                for match in UUID_PATTERN.finditer(value):identity_uses[match.group().casefold()].append((element,key))
    return declarations, identity_uses


def catalog(source, *, _api_bundle=None, _delivery_context=None):
    infos,data,modules=beautify.load(source)
    pins=defaultdict(lambda:defaultdict(set))
    quality_module.restore_dependency_guards(source,modules,pins,[])
    resolution = None
    if _api_bundle is not None:
        import interface_api
        resolution = interface_api.fresh(source,modules,data=data,delivery_context=_delivery_context,reuse=_api_bundle).resolution
    effective,inherited=inherited_views(source,modules,_resolution=resolution,_delivery_context=_delivery_context)
    declarations,identity_uses=identity_observations(modules,data)
    entries={};scopes={}
    for module,root in modules.items():
        scopes[module]=beautify.workflows(root);entries[module]={}
        for scope,wf in scopes[module].items():
            nodes=beautify.node_map(wf)
            port_nodes={guid:effective.get((module,scope,guid),node) for guid,node in nodes.items()}
            unknown_order=any(isinstance(child.tag,str) and child.tag not in {'Nodes','ServiceNodes','Links','ServiceLinks','Annotations'}
                              and any(marker in child.tag.lower() for marker in ('link','order','sync')) for child in wf)
            for guid,node in nodes.items():
                identity=beautify.scoped(scope,guid)
                reasons=set(pins[module][identity])-BENIGN
                if unused_private_identity(node,declarations,identity_uses):reasons.discard('global identity visibility is scope-sensitive')
                if any(key.rsplit('}',1)[-1].lower()=='globalnodeid' and key!='GlobalNodeID' for key in node.attrib):reasons.add('unsupported global identity declaration syntax')
                if 'service or uncertain baseline link' in reasons:
                    incident=[(tag,item) for tag in beautify.LINK_CONTAINERS for item in wf.findall(tag+'/Item')
                              if (edge:=beautify.endpoints(item)) and guid in (edge[0],edge[2])]
                    if incident and all(local_link(port_nodes,beautify.endpoints(item),tag) for tag,item in incident):
                        reasons.remove('service or uncertain baseline link')
                engine=node.find('Component/Engine')
                engine_type=engine.get(beautify.XSI_TYPE,'') if engine is not None else ''
                pair=VENDOR_ENGINES.get(node.get('VendorGuid'))==engine_type
                reform=native_reform(node) if engine_type=='TBGReformColumnsEngine' else False
                if engine_type not in SAFE_ENGINES and not pair and not reform and guid not in beautify.SERVICE_IDS:
                    reasons.add('unsupported or opaque engine dependency semantics')
                if reform and any(tag!='Links' or not local_link(port_nodes,edge,tag) or any(beautify.port_info(port_nodes[end],port,direction)['kind']!='T' for end,port,direction in [(edge[0],edge[1],'Output'),(edge[2],edge[3],'Input')])
                                  for tag in beautify.LINK_CONTAINERS for item in wf.findall(tag+'/Item') if (edge:=beautify.endpoints(item)) and guid in (edge[0],edge[2])):
                    reasons.add('native Reform variable/control/unknown link context')
                proof=inherited.get((module,identity))
                if proof:
                    reasons.add('external semantics not inspected; no Archive proof')
                if pair and engine_type=='TBGCustomModelComponentEngine' and (len(engine) or node.find('Component/Engine/ModelUnit') is not None):
                    reasons.add('builtin replacement requires empty engine without code/ModelUnit')
                filename=engine.get('FileName') if pair and engine_type in FILE_ENGINES else None
                if pair and engine_type in FILE_ENGINES and not literal_file(filename):reasons.add('literal static FileName required')
                if engine_type=='TBGModelGenericComponentEngine' and node.find('Component/Engine/ModelUnit/WorkFlow') is None:
                    reasons.add('opaque or unmaterialized submodel')
                if unknown_order:reasons.add('unknown workflow ordering/link container')
                pending=[node]
                while pending:
                    element=pending.pop()
                    if element.tag=='ModelUnit':continue
                    pending.extend(element)
                    if not isinstance(element.tag,str):continue
                    documentation=element.tag=='Annotations' or any(parent.tag=='Annotations' for parent in element.iterancestors())
                    values=[] if documentation else [element.text or '',*[value for key,value in element.attrib.items() if not (element is engine and key=='FileName' and literal_file(filename))]]
                    if any(re.search(r'(?<!\w)Var(?!\w)|\b(?:open|exec|eval|__import__)\s*\(|\b(?:Path|os|sys)\.',value) for value in values):
                        reasons.add('ambient variable or dynamic code dependency')
                    if not documentation and element.tag.lower() in ('code','script','pythoncode','python','program') and (element.text or '').strip():
                        reasons.add('opaque code may depend on parent/context')
                    if any(value.startswith(('./','../','.\\','..\\')) for value in values):
                        reasons.add('relative context dependency')
                    for key,value in element.attrib.items():
                        if element is engine and key=='FileName' and literal_file(filename):continue
                        if key.lower() in ('path','file','filename','directory','sourcefile','librarypath') and value and not absolute_file(value):
                            reasons.add('relative context dependency')
                    if element.tag.lower() in ('path','file','filename','directory','sourcefile','librarypath') and element.text and not absolute_file(element.text):reasons.add('relative context dependency')
                entries[module][identity]={'scope':scope,'guid':guid,'node':node,'reasons':sorted(reasons),
                                          'ordinary':node.getparent().tag=='Nodes','same_directory_resource':bool(literal_file(filename) and not absolute_file(filename)),
                                          'effective_node':port_nodes[guid],'inherited_proof':proof}
    identities=defaultdict(list)
    for module,rows in entries.items():
        for identity,row in rows.items():
            for value in {identity,row['guid'],row['node'].get('GlobalNodeID')}-{None}:identities[value].append((module,identity))
    for module,workflow_map in scopes.items():
        for scope,wf in workflow_map.items():
            if not scope:continue
            for child in wf.getparent():
                if child.tag=='WorkFlow':continue
                for element in child.iter():
                    for key,value in element.attrib.items():
                        if key.rsplit('}',1)[-1].lower() in ('nodeguid','basenodeguid','viewglobalnodeid','globalnodeid'):
                            for target_module,target in identities.get(value,[]):
                                entries[target_module][target]['reasons'].append('nested catalog/model-view identity target')
    dependency_index = dependencies.build(modules, {name: payload for name, payload in data.items()
        if name.lower().endswith('.xml') and not name.endswith('/Unit.xml')})
    for module, rows in entries.items():
        for identity, row in rows.items():
            uses = dependencies.archive_exclusions(dependency_index, module, identity)
            row['dependency_observations'] = uses
            if uses:
                row['reasons'] = sorted(set(row['reasons']) | {'externally observed or published shared source'})
    return infos,data,modules,scopes,entries


def subtree_ids(entries, identity):
    return [key for key in entries if key==identity or key.startswith(identity+'/')]


def blocked(entries, identity):
    return [{'node':key,'reasons':entries[key]['reasons'],
             'dependency_observations':entries[key].get('dependency_observations', [])}
            for key in subtree_ids(entries,identity) if entries[key]['reasons']]


def closure(scopes, entries, roots):
    selected=defaultdict(set)
    for identity in roots:selected[entries[identity]['scope']].add(entries[identity]['guid'])
    moved=[]
    for scope,guids in selected.items():
        wf=scopes[scope];nodes={guid:entries[beautify.scoped(scope,guid)]['effective_node'] for guid in beautify.node_map(wf)}
        for tag in beautify.LINK_CONTAINERS:
            for item in wf.findall(tag+'/Item'):
                edge=beautify.endpoints(item)
                if edge is None:raise ValueError('Unreadable link prevents archive closure')
                source,target=edge[0] in guids,edge[2] in guids
                if source!=target:raise ValueError('Crossing data/service/order link prevents archive closure')
                if source:
                    if not local_link(nodes,edge,tag):raise ValueError('Unknown archive link endpoint/kind')
                    moved.append((scope,tag,item))
    return moved


def detached_scope_context(scope, entries):
    """Prove each native ancestor before removing a nested incoming dependency."""
    if not scope:
        return
    import boundary_split
    path = []
    for segment in scope.split('/'):
        path.append(segment)
        identity = '/'.join(path)
        row = entries.get(identity)
        if row is None or row['reasons'] or row.get('dependency_observations'):
            raise ValueError('DETACH_ANCESTOR_OBSERVED_OR_UNKNOWN: ' + identity)
        owner = row['node']; component = owner.find('Component')
        if (beautify.raw_inherited_context(owner) or owner.get('Visibility') not in (None, 'mvPrivate')
                or owner.get('AccessModifier') not in (None, 'amPrivate', 'private') or owner.get('PublishedName')
                or component is None or component.get('ReferencedVendorGuid')):
            raise ValueError('DETACH_ANCESTOR_PUBLIC_OR_INHERITED: ' + identity)
        try:
            boundary_split.native(owner)
        except ValueError as error:
            raise ValueError('DETACH_ANCESTOR_CONTEXT: ' + identity + ': ' + str(error)) from error
        for element in owner.iter():
            if not isinstance(element.tag, str) or any(p.tag == 'Annotations' for p in element.iterancestors()):
                continue
            if any(re.search(r'(?<!\w)Var(?!\w)', value) for value in [element.text or '', *element.attrib.values()]):
                raise ValueError('DETACH_ANCESTOR_VARIABLE_CONTEXT: ' + identity)


def detached_links(module, root, scopes, entries, roots, requested):
    """Prove one exact same-scope incoming T cut, retaining XML and indices."""
    import draft_branches
    if not isinstance(requested,list) or not requested:raise ValueError('DETACH_EXACT_NONEMPTY_LIST_REQUIRED')
    if not roots or any(entries[key]['node'].find('.//ModelUnit') is not None for key in roots):raise ValueError('DETACH_LEAF_SCOPE_REQUIRED')
    selected_scopes = {entries[key]['scope'] for key in roots}
    if len(selected_scopes) != 1:raise ValueError('DETACH_SINGLE_SCOPE_REQUIRED')
    selected_scope = next(iter(selected_scopes))
    detached_scope_context(selected_scope, entries)
    root_containers={'WorkFlow','ModelViews','Connections','Vendors','Catalog'}
    if (root.attrib or (root.text or '').strip() or (root.tail or '').strip() or len(root.findall('WorkFlow'))!=1
        or any(child.tag not in root_containers or len(root.findall(child.tag))!=1 or (child.tail or '').strip() for child in root)):raise ValueError('DETACH_UNKNOWN_ROOT_UNIT_CONTEXT')
    wf=scopes[selected_scope];known={*beautify.NODE_CONTAINERS,*beautify.LINK_CONTAINERS,'Annotations'}
    if dict(wf.attrib) not in ({},{beautify.XSI_TYPE:'TBGPackageModelWorkFlow'}) or (wf.text or '').strip() or (wf.tail or '').strip():raise ValueError('DETACH_UNKNOWN_WORKFLOW_CONTEXT')
    for container in wf:
        if (container.tag not in known or container.attrib or len(wf.findall(container.tag))!=1 or (container.text or '').strip() or (container.tail or '').strip()
            or any(item.tag!='Item' or (item.tail or '').strip() for item in container)):raise ValueError('DETACH_UNKNOWN_CONTAINER_CONTEXT')
    for key in roots:
        if draft_branches.configuration(entries[key]['node'])['state'] not in ('draft','configured'):raise ValueError('DETACH_UNKNOWN_NODE_CONFIGURATION')
    selected={entries[key]['guid'] for key in roots};nodes=beautify.node_map(wf);incoming=[];seen=set()
    node_ids=[item.get('Guid') for tag in beautify.NODE_CONTAINERS for item in wf.findall(tag+'/Item')]
    if None in node_ids or len(set(node_ids))!=len(node_ids):raise ValueError('DETACH_AMBIGUOUS_NODE_ENDPOINT')
    for row in requested:
        beautify.exact_keys(row,['scope','id'],['scope','id'])
        if row['scope']!=selected_scope or not isinstance(row['id'],str) or not row['id'] or row['id'] in seen:raise ValueError('DETACH_UNKNOWN_DUPLICATE_OR_MIXED_SCOPE')
        seen.add(row['id'])
    for tag in beautify.LINK_CONTAINERS:
        for item in wf.findall(tag+'/Item'):
            edge=beautify.endpoints(item)
            if edge is None:raise ValueError('DETACH_UNREADABLE_LINK')
            if not selected & {edge[0],edge[2]}:continue
            if tag!='Links' or len(item.findall('.//SourcePort'))!=1 or len(item.findall('.//TargetPort'))!=1:raise ValueError('DETACH_SERVICE_OR_AMBIGUOUS_ENDPOINT')
            if any(set(end.attrib)!={'NodeGuid','PortGuid'} or len(end) or (end.text or '').strip() or (end.tail or '').strip() for end in [item.find('SourcePort'),item.find('TargetPort')]):raise ValueError('DETACH_UNKNOWN_ENDPOINT_CONTEXT')
            if not local_link(nodes,edge,tag):raise ValueError('DETACH_UNKNOWN_ENDPOINT')
            for guid,port,direction in [(edge[0],edge[1],'Output'),(edge[2],edge[3],'Input')]:
                node=nodes[guid]
                if node.getparent().tag!='Nodes' or node.find('.//ModelUnit') is not None or sum(item.get('Guid')==port for item in node.findall(direction+'Ports/Item'))!=1 or sum(item.get('Guid')==port for item in node.findall('Component/'+direction+'Sockets/Item'))!=1 or beautify.port_info(node,port,direction)['kind']!='T':raise ValueError('DETACH_ORDINARY_ROOT_T_ENDPOINT_REQUIRED')
            if edge[0] in selected and edge[2] not in selected:raise ValueError('DETACH_OUTGOING_CONSUMER_FORBIDDEN')
            if edge[0] in selected:continue
            guid=item.get('Guid')
            if not guid or sum(element.get('Guid')==guid for element in root.iter())!=1:raise ValueError('DETACH_AMBIGUOUS_OR_MISSING_LINK_ID')
            for element in item.iter():
                if (element.tail or '').strip():raise ValueError('DETACH_UNKNOWN_LINK_MIXED_TAIL')
                if element.tag in ('SourcePort','TargetPort'):continue
                if not isinstance(element.tag,str):continue
                markers=[element.tag,*element.attrib]
                if any(re.search(r'control|variable|order|sync|reference|binding|code|script|resource|filename|globalnodeid|nodeguid|portguid',name,re.I) for name in markers):raise ValueError('DETACH_UNKNOWN_LINK_BINDING_CONTEXT')
                if any(re.search(r'(?<!\w)Var(?!\w)|\b(?:open|exec|eval|__import__)\s*\(',value) for value in [element.text or '',*element.attrib.values()]):raise ValueError('DETACH_DYNAMIC_LINK_CONTEXT')
            incoming.append({'module':module,'scope':selected_scope,'container':'Links','id':guid,'source_index':wf.find('Links').index(item),
                             'source':{'node':edge[0],'port':edge[1]},'target':{'node':edge[2],'port':edge[3]},
                             'payload_sha256':hashlib.sha256(beautify.etree.tostring(item,encoding='utf-8',with_tail=True)).hexdigest(),'element':item})
    if seen!={row['id'] for row in incoming}:raise ValueError('DETACH_MISSING_OR_EXTRA_INCOMING_LINKS')
    cloned=copy.deepcopy(wf)
    for row in incoming:cloned.find('Links').remove(beautify.find_guid(cloned,'Links',row['id']))
    links=closure({selected_scope:cloned},entries,roots)
    return incoming,[(scope,tag,beautify.find_guid(wf,tag,item.get('Guid'))) for scope,tag,item in links]


def terminal_cut_candidates(module, root, scopes, entries):
    """Discovery only: support of a cut neither proves obsolescence nor permits it."""
    import draft_branches
    result = []
    for scope, wf in scopes.items():
        nodes = beautify.node_map(wf)
        edges = [(link, beautify.endpoints(link)) for link in wf.findall('Links/Item')]
        complete = (not beautify.raw_inherited_context(wf) and not any(beautify.raw_inherited_context(node) for node in nodes.values())
                    and all(edge is not None and beautify.valid_endpoints(nodes, edge, 'Links') for _, edge in edges))
        for node in wf.findall('Nodes/Item'):
            if node.find('.//ModelUnit') is not None:
                continue
            guid = node.get('Guid') or node.get('__baseGuid')
            if not guid:
                continue
            identity = beautify.scoped(scope, guid)
            incoming = [(link, edge) for link, edge in edges if edge and edge[2] == guid]
            if not incoming or any(edge and edge[0] == guid for _, edge in edges):
                continue
            reasons = [reason for row in blocked(entries, identity) for reason in row['reasons']]
            support = 'unsupported' if reasons else 'supported'
            if not complete:
                reasons.append('Incomplete physical graph; terminality is unproved')
                support = 'context_required'
            try:
                detached_links(module, root, scopes, entries, [identity], [{'scope': scope, 'id': link.get('Guid')} for link, _ in incoming])
            except ValueError as error:
                reasons.append(str(error))
                if support == 'supported':support = 'context_required' if 'CONTEXT' in str(error) or 'UNKNOWN' in str(error) or 'ANCESTOR' in str(error) else 'unsupported'
            configuration = draft_branches.configuration(node)
            result.append({'module': module, 'scope': scope, 'id': identity, 'name': node.get('DisplayName') or node.get('Name'),
                           'configuration': configuration['state'],
                           'configuration_evidence': {'module': module, 'scope': scope, 'id': identity, **configuration},
                           'terminal_shape_proven': complete,
                           'incoming_links': [{'scope': scope, 'id': link.get('Guid'), 'source': {'node': edge[0], 'port': edge[1]},
                                               'target': {'node': edge[2], 'port': edge[3]}} for link, edge in incoming],
                           'cut_support': support, 'reasons': sorted(set(reasons)),
                           'automatic_selection': False, 'movement_permitted': False})
    return result


def inspect(source, module=None, *, _api_bundle=None, _delivery_context=None):
    _,_,modules,scopes,entries=catalog(source,_api_bundle=_api_bundle,_delivery_context=_delivery_context)
    rows=[]
    for module_id,root in modules.items():
        if module is not None and module_id!=module:continue
        if module is not None and module not in modules:raise ValueError('Unknown module')
        components=[]
        for scope,wf in scopes[module_id].items():
            data=layered_layout.graph(wf)
            for component in data['weak']:
                members=sorted(beautify.scoped(scope,guid) for guid in component if guid in data['ordinary'])
                if not members:continue
                reasons=[reason for member in members for reason in blocked(entries[module_id],member)]
                try:closure(scopes[module_id],entries[module_id],members)
                except ValueError as error:reasons.append({'node':None,'reasons':[str(error)]})
                resources=[key for member in members for key in subtree_ids(entries[module_id],member) if entries[module_id][key]['same_directory_resource']]
                inherited=[entries[module_id][key]['inherited_proof'] for member in members for key in subtree_ids(entries[module_id],member) if entries[module_id][key]['inherited_proof']]
                components.append({'scope':scope,'roots':members,'eligible':not reasons,'exclusions':reasons,'same_source_directory_resources':resources,
                                   'inherited_instances':[{'proof':proof,'required_binding':inherited_binding(proof)} for proof in inherited],
                                   'same_source_directory_required':bool(resources or inherited),
                                   'selection_basis':'Dependency-closed local component; isolation does not imply obsolete logic.'})
        root_components=[row for row in components if not row['scope']]
        main=max(root_components,key=lambda row:(len(row['roots']),row['roots']),default=None)
        rows.append({'module':module_id,'archive_guid':archive_id(beautify.file_hash(source),module_id),
                     'protected_main_proposal':main['roots'] if main else [],
                     'main_basis':'Largest root component is an advisory main-flow proposal, not proof of purpose.',
                     'components':components,
                     'terminal_cut_candidates':terminal_cut_candidates(module_id,root,scopes[module_id],entries[module_id]),
                     'shared_sources':[{'id':identity, 'name':row['node'].get('DisplayName'),
                                        'classification':'shared_source_pinned',
                                        'suggested_folder':'Общие компоненты и источники',
                                        'relocation_available':False,
                                        'consumers':row['dependency_observations'],
                                        'reason':'Final target access and vendor binding under a new ancestor are not proved.'}
                                       for identity,row in entries[module_id].items()
                                       if row['ordinary'] and row.get('dependency_observations')],
                     'existing_archive_scopes':[scope for scope,wf in scopes[module_id].items() if any('__Archive' in {node.get('DisplayName'),node.get('Name')} for node in wf.findall('Nodes/Item'))]})
    if module is not None and not rows:raise ValueError('Unknown module')
    return {'source_sha256':beautify.file_hash(source),'operation':'archive','default_enabled':False,
            'requires_exact_candidate_approval':False,'requires_feature_authorization':True,
            'agent_selects_candidates':True,'modules':rows,
            'limitation':'Global/public/reference/catalog/ambient/opaque dependencies remain pinned; no reference relocation proof is added.'}


def validate(source, plan, *, _delivery_context=None):
    beautify.exact_keys(plan,['version','operation','source_sha256','modules','inherited_bindings','archive_policy'],['version','operation','source_sha256','modules'])
    if type(plan['version']) is not int or plan['version']!=1 or plan['operation']!='archive':raise ValueError('Separate archive version 1 contract required')
    if plan['source_sha256']!=beautify.file_hash(source):raise ValueError('Stale source_sha256')
    if not isinstance(plan['modules'],list) or not plan['modules']:raise ValueError('Explicit module selection required')
    if plan.get('archive_policy','new-only') not in ('new-only','append-existing'):raise ValueError('UNKNOWN_ARCHIVE_POLICY')
    infos,data,modules,scopes,entries=catalog(source,_delivery_context=_delivery_context)
    seen=set();selections=[]
    for selection in plan['modules']:
        beautify.exact_keys(selection,['id','roots','notes','relocation_map','detach_data_links'],['id','roots','notes','relocation_map'])
        if 'detach_data_links' in selection and plan.get('archive_policy','new-only')!='new-only':raise ValueError('DETACH_APPEND_UNSUPPORTED')
        module=selection['id']
        if not isinstance(module,str) or module not in modules or module in seen:raise ValueError('Unknown or duplicate module')
        seen.add(module)
        folders=[node for wf in scopes[module].values() for node in wf.findall('Nodes/Item') if '__Archive' in {node.get('DisplayName'),node.get('Name')}]
        existing=None
        if folders:
            if plan.get('archive_policy')!='append-existing':raise ValueError('Existing __Archive requires a separate supported policy')
            if len(folders)!=1 or folders[0].getparent() is not modules[module].find('WorkFlow/Nodes'):raise ValueError('ARCHIVE_OWNER_UNSUPPORTED: exactly one root archive required')
            existing=folders[0]
            if existing.get('VendorGuid')!=VENDOR_SUBMODEL or existing.find('Component/Engine') is None or existing.find('Component/Engine').get(beautify.XSI_TYPE)!='TBGModelGenericComponentEngine':raise ValueError('ARCHIVE_CONTEXT_UNSUPPORTED')
            if existing.findall('InputPorts/Item') or existing.findall('OutputPorts/Item') or existing.find('Component/Engine/ModelUnit/WorkFlow') is None or any(child.tag!='ModelUnit' for child in existing.find('Component/Engine')) or existing.find('Component/Engine/ModelUnit').attrib:raise ValueError('ARCHIVE_CONTEXT_UNSUPPORTED')
            if blocked(entries[module],existing.get('Guid')):raise ValueError('ARCHIVE_CONTEXT_UNSUPPORTED: observed or unknown archive subtree')
            closure(scopes[module],entries[module],[existing.get('Guid')])
            if any(entries[module][key]['node'].findall('.//Variables/Elements/*') for key in subtree_ids(entries[module],existing.get('Guid'))):raise ValueError('ARCHIVE_CONTEXT_UNSUPPORTED: nonempty variables')
        if not all(isinstance(selection[key],list) for key in ('roots','notes','relocation_map')):raise ValueError('Archive selections/maps must be lists')
        roots=[]
        for row in selection['roots']:
            beautify.exact_keys(row,['id','selection_basis'],['id','selection_basis'])
            identity=row['id']
            if not isinstance(identity,str) or identity not in entries[module] or identity in roots or not entries[module][identity]['ordinary']:raise ValueError('Unknown/duplicate/nonordinary archive root')
            if not isinstance(row['selection_basis'],str) or not row['selection_basis'].strip():raise ValueError('Explicit selection basis required')
            if blocked(entries[module],identity):raise ValueError('Pinned archive subtree: '+identity+' '+str(blocked(entries[module],identity)))
            roots.append(identity)
        if len(roots)>1000:raise ValueError('Archive root count exceeds 1000')
        if any(a!=b and b.startswith(a+'/') for a in roots for b in roots):raise ValueError('Ancestor/descendant archive selections overlap')
        guids=[entries[module][identity]['guid'] for identity in roots]
        if len(set(guids))!=len(guids):raise ValueError('Archive sibling GUID collision')
        guid=existing.get('Guid') if existing is not None else archive_id(plan['source_sha256'],module)
        if existing is None and any(guid in {element.get('Guid'),element.get('GlobalNodeID')} for element in modules[module].iter()):raise ValueError('Archive wrapper identity collision')
        if existing is not None:
            if any(identity==guid or identity.startswith(guid+'/') for identity in roots):raise ValueError('ARCHIVE_SELF_SELECTION')
            inner=existing.find('Component/Engine/ModelUnit/WorkFlow')
            if set(guids)&set(beautify.node_map(inner)):raise ValueError('ARCHIVE_ID_COLLISION')
        expected={identity:guid+'/'+entries[module][identity]['guid'] for identity in roots}
        mapping={}
        for row in selection['relocation_map']:
            beautify.exact_keys(row,['from','to'],['from','to'])
            if not isinstance(row['from'],str) or not isinstance(row['to'],str) or row['from'] in mapping:raise ValueError('Invalid/duplicate relocation mapping')
            mapping[row['from']]=row['to']
        if mapping!=expected:raise ValueError('Relocation map must match every selected original root exactly')
        detached=[]
        if 'detach_data_links' in selection:detached,links=detached_links(module,modules[module],scopes[module],entries[module],roots,selection['detach_data_links'])
        else:links=closure(scopes[module],entries[module],roots)
        link_ids=[item.get('Guid') for _,_,item in links]
        if existing is not None and set(link_ids)&{item.get('Guid') for tag in beautify.LINK_CONTAINERS for item in inner.findall(tag+'/Item')}:raise ValueError('ARCHIVE_LINK_COLLISION')
        if None in link_ids or len(set(link_ids))!=len(link_ids):raise ValueError('Archive link GUID collision')
        notes=[];note_ids=set();note_guids=set()
        for row in selection['notes']:
            beautify.exact_keys(row,['id','roots','selection_basis'],['id','roots','selection_basis'])
            identity=row['id']
            if not isinstance(identity,str) or identity in note_ids:raise ValueError('Unknown/duplicate note selection')
            scope,_,note_guid=identity.rpartition('/')
            if scope not in scopes[module]:raise ValueError('Unknown note scope')
            matches=[n for n in scopes[module][scope].findall('Annotations/Item') if n.get('Guid')==note_guid]
            if len(matches)!=1 or note_guid in note_guids:raise ValueError('Missing/ambiguous note or archive note GUID collision')
            note=matches[0]
            if any(scope==root_id or scope.startswith(root_id+'/') for root_id in roots):raise ValueError('Note already belongs to a preserved selected subtree')
            if not isinstance(row['roots'],list) or not row['roots'] or not all(isinstance(value,str) for value in row['roots']) or len(set(row['roots']))!=len(row['roots']) or any(value not in roots for value in row['roots']):raise ValueError('Explicit note/root context required')
            if not isinstance(row['selection_basis'],str) or not row['selection_basis'].strip():raise ValueError('Note selection basis required')
            note_ids.add(identity);note_guids.add(note_guid);notes.append((scope,note))
        if existing is not None and note_guids&{item.get('Guid') for item in inner.findall('Annotations/Item')}:raise ValueError('ARCHIVE_NOTE_COLLISION')
        if not roots and notes:raise ValueError('Notes cannot create an empty archive')
        resources=[key for identity in roots for key in subtree_ids(entries[module],identity) if entries[module][key]['same_directory_resource']]
        inherited=[entries[module][key]['inherited_proof'] for identity in roots for key in subtree_ids(entries[module],identity) if entries[module][key]['inherited_proof']]
        selections.append({'module':module,'guid':guid,'roots':roots,'links':links,'notes':notes,'mapping':mapping,'resources':resources,'inherited':inherited,'existing':existing,'detached_data_links':detached})
    required=sorted([inherited_binding(proof) for selection in selections for proof in selection['inherited']],key=lambda row:(row['module'],row['node']))
    if plan.get('inherited_bindings',[])!=required:raise ValueError('Missing/stale/extra source-bound inherited library bindings')
    return {'infos':infos,'data':data,'modules':modules,'scopes':scopes,'entries':entries,'selections':selections}


def wrapper(guid, module, source_sha):
    key='archive:'+module+':'+source_sha
    containers=[beautify.etree.Element(tag) for tag in ['Nodes','Links','ServiceNodes','ServiceLinks','Annotations']]
    containers[2].extend([beautify.build_input_node([],key),beautify.build_variables_node(key),beautify.build_output_node([],key)])
    return beautify.build_submodel_item(guid,beautify.new_guid('archive-global',source_sha,module),'__Archive',[],[],*containers)


def rebuild(source, plan, *, _delivery_context=None):
    state=validate(source,plan,_delivery_context=_delivery_context);changed=set();provenance=dependencies.object_locations(state['modules'])
    geometry_context=layered_layout.geometry_context(state['modules'],state['data'])
    for selection in state['selections']:
        if not selection['roots']:continue
        for cut in selection['detached_data_links']:cut['element'].getparent().remove(cut['element'])
        module=selection['module'];node=selection['existing'] if selection['existing'] is not None else wrapper(selection['guid'],module,plan['source_sha256']);wf=node.find('Component/Engine/ModelUnit/WorkFlow')
        if selection['existing'] is not None:
            addition=beautify.etree.Element('WorkFlow')
            for tag in ('Nodes','Links','ServiceNodes','ServiceLinks','Annotations'):beautify.etree.SubElement(addition,tag)
            for identity in selection['roots']:addition.find('Nodes').append(state['entries'][module][identity]['node'])
            for _,tag,item in selection['links']:addition.find(tag).append(item)
            for _,note in selection['notes']:addition.find('Annotations').append(note)
            layered_layout.arrange(addition,context=geometry_context,nested=True)
            bottom=max((box[3]+box[5] for box in layered_layout.occupied_boxes(wf,context=geometry_context)),default=80)
            for item in [*addition.findall('Nodes/Item'),*addition.findall('Annotations/Item')]:
                position=item.find('Position');position.set('Top',str(layered_layout.snap(float(position.get('Top'))+bottom+64)))
            for tag in ('Nodes','Links','ServiceLinks','Annotations'):wf.find(tag).extend(list(addition.find(tag)))
            changed.add(module)
            continue
        for identity in selection['roots']:wf.find('Nodes').append(state['entries'][module][identity]['node'])
        for _,tag,item in selection['links']:wf.find(tag).append(item)
        for _,note in selection['notes']:wf.find('Annotations').append(note)
        layered_layout.arrange(wf,context=geometry_context)
        outer=state['modules'][module].find('WorkFlow')
        outer_boxes=layered_layout.occupied_boxes(outer,context=geometry_context)
        bottom=max((box[3]+box[5] for box in outer_boxes),default=80)
        right=max((box[2]+box[4] for box in outer_boxes),default=128)
        geometry=layered_layout.node_geometry(node,context=geometry_context)
        pos=node.find('Position');pos.set('Left',str(layered_layout.snap(right+2*layered_layout.NODE_GAP+geometry['body'][0]-geometry['occupied'][0])))
        pos.set('Top',str(layered_layout.snap(bottom+2*layered_layout.NODE_GAP+geometry['body'][1]-geometry['occupied'][1])))
        outer.find('Nodes').append(node);changed.add(module)
    result=dict(state['data']);removed=set()
    for module in changed:
        result[module+'/Unit.xml']=beautify.serialize(state['modules'][module])
        if module+'/Unit.bin' in result:removed.add(module+'/Unit.bin');del result[module+'/Unit.bin']
    if changed:
        if 'PackageIndex.xml' not in result:raise ValueError('Changed archive needs PackageIndex.xml')
        index=beautify.parse_xml(result['PackageIndex.xml'])
        for unit in index.findall('.//Unit'):
            xml=unit.get('XMLFile','').replace('\\','/').lstrip('/')
            cache=unit.get('BinFile','').replace('\\','/').lstrip('/')
            if xml in {module+'/Unit.xml' for module in changed}:
                if cache and cache not in removed:raise ValueError('Unknown affected BinFile')
                unit.attrib.pop('BinFile',None)
        result['PackageIndex.xml']=beautify.serialize(index)
        if 'PackageIndex.bin' in result:removed.add('PackageIndex.bin');del result['PackageIndex.bin']
    state['source_locations']=dependencies.location_changes(provenance,state['modules'])
    return state,result,changed,removed


def verify(source, output, plan, *, _delivery_context=None):
    state=validate(source,plan,_delivery_context=_delivery_context);_,after_data,after_modules=beautify.load(output)
    geometry_context=layered_layout.geometry_context(after_modules,after_data)
    source_directory,output_directory=resource_context(state,source,output,_delivery_context=_delivery_context)
    moved_proofs=[proof for selection in state['selections'] for proof in selection['inherited']]
    if moved_proofs:
        _,output_proofs=inherited_views(output,after_modules,_delivery_context=_delivery_context)
        for selection in state['selections']:
            for proof in selection['inherited']:
                root_id=next(identity for identity in selection['roots'] if proof['node']==identity or proof['node'].startswith(identity+'/'))
                new_id=selection['mapping'][root_id]+proof['node'][len(root_id):]
                actual=output_proofs.get((selection['module'],new_id))
                if actual is None or {key:value for key,value in actual.items() if key!='node'}!={key:value for key,value in proof.items() if key!='node'}:raise ValueError('Inherited instance output declaration/library/effective ports changed')
    before_data=state['data'];changed={s['module'] for s in state['selections'] if s['roots']}
    removed=({module+'/Unit.bin' for module in changed}|{'PackageIndex.bin'}) & before_data.keys() if changed else set()
    allowed={module+'/Unit.xml' for module in changed}|({'PackageIndex.xml'} if changed else set())
    if set(after_data)!=set(before_data)-removed:raise ValueError('Unexpected archive member changes')
    if any(after_data[name]!=value for name,value in before_data.items() if name not in allowed|removed):raise ValueError('Unaffected archive bytes changed')
    report=[]
    for selection in state['selections']:
        if not selection['roots']:continue
        module=selection['module'];before=state['modules'][module];after=after_modules[module]
        removed_ids={cut['id'] for cut in selection['detached_data_links']}
        if any(element.get('Guid') in removed_ids for element in after.iter()):raise ValueError('Detached data link still present in output module')
        if beautify.document_envelope(before)!=beautify.document_envelope(after):raise ValueError('Unit document envelope changed')
        restored=copy.deepcopy(after);outer=restored.find('WorkFlow');archive_node=beautify.find_guid(outer,'Nodes',selection['guid'])
        if archive_node is None:raise ValueError('Archive wrapper missing')
        wf=archive_node.find('Component/Engine/ModelUnit/WorkFlow')
        if wf is None:raise ValueError('Archive workflow missing')
        expected=selection['existing'] if selection['existing'] is not None else wrapper(selection['guid'],module,plan['source_sha256']);skeleton=copy.deepcopy(archive_node)
        skeleton_wf=skeleton.find('Component/Engine/ModelUnit/WorkFlow')
        for tag in ('Nodes','Links','ServiceLinks','Annotations'):
            container=skeleton_wf.find(tag)
            if container is None:raise ValueError('Missing archive container')
            if selection['existing'] is None:container[:]=[]
            else:
                added={state['entries'][module][identity]['guid'] for identity in selection['roots']} if tag=='Nodes' else {item.get('Guid') for _,kind,item in selection['links'] if kind==tag} if tag in beautify.LINK_CONTAINERS else {item.get('Guid') for _,item in selection['notes']}
                for item in list(container):
                    if item.get('Guid') in added:container.remove(item)
        for node in ([] if selection['existing'] is not None else skeleton_wf.findall('ServiceNodes/Item')):
            for pos in node.findall('Position'):
                if set(pos.attrib)!= {'Left','Top'} or len(pos) or pos.text is not None:raise ValueError('Archive service position schema changed')
                node.remove(pos)
        if beautify.normalized(skeleton,selection['existing'] is None)!=beautify.normalized(expected,selection['existing'] is None):raise ValueError('Archive boilerplate changed')
        actual_archive=beautify.find_guid(after.find('WorkFlow'),'Nodes',selection['guid'])
        actual_workflow=actual_archive.find('Component/Engine/ModelUnit/WorkFlow')
        layered_layout.validate(actual_workflow,context=geometry_context)
        archive_layout=layered_layout.measure(actual_workflow,context=geometry_context)
        geometry=layered_layout.node_geometry(actual_archive,context=geometry_context);x,y,_,_=geometry['occupied'];bx,by,_,_=geometry['body']
        if x<128 or y<80 or bx%8 or by%8 or bx<0 or by<0 or x+geometry['occupied'][2]>beautify.MAX_COORD or y+geometry['occupied'][3]>beautify.MAX_COORD:raise ValueError('Archive wrapper position invalid')
        if any(layered_layout.intersects(geometry['occupied'],box[2:]) for box in layered_layout.occupied_boxes(after.find('WorkFlow'),context=geometry_context) if box[1] is not actual_archive):raise ValueError('Archive wrapper overlaps existing content')
        previous_wf=selection['existing'].find('Component/Engine/ModelUnit/WorkFlow') if selection['existing'] is not None else None
        previous_nodes=previous_wf.findall('Nodes/Item') if previous_wf is not None else []
        if set(n.get('Guid') for n in wf.findall('Nodes/Item'))!=({state['entries'][module][key]['guid'] for key in selection['roots']}|{n.get('Guid') for n in previous_nodes}) or len(wf.findall('Nodes/Item'))!=len(selection['roots'])+len(previous_nodes):raise ValueError('Archive root set changed')
        source_scopes=state['scopes'][module]
        restore_scopes=beautify.workflows(restored)
        items=[(cut['scope'],cut['container'],cut['source_index'],copy.deepcopy(cut['element'])) for cut in selection['detached_data_links']]
        for identity in selection['roots']:
            original=state['entries'][module][identity];moved=beautify.find_guid(wf,'Nodes',original['guid'])
            if beautify.normalized(original['node'],True)!=beautify.normalized(moved,True):raise ValueError('Archived tree payload/hierarchy changed')
            original_pos=original['node'].find('Position');moved_pos=moved.find('Position')
            if original_pos is None:
                if moved_pos is not None:moved.remove(moved_pos)
            else:
                moved_pos.attrib.clear();moved_pos.attrib.update(original_pos.attrib)
            items.append((original['scope'],'Nodes',source_scopes[original['scope']].find('Nodes').index(original['node']),moved))
        expected_links={(tag,item.get('Guid')):(scope,item) for scope,tag,item in selection['links']}
        if {(tag,item.get('Guid')) for tag in beautify.LINK_CONTAINERS for item in wf.findall(tag+'/Item')}!=(set(expected_links)|{(tag,item.get('Guid')) for tag in beautify.LINK_CONTAINERS for item in previous_wf.findall(tag+'/Item')} if previous_wf is not None else set(expected_links)) or sum(len(wf.findall(tag+'/Item')) for tag in beautify.LINK_CONTAINERS)!=len(expected_links)+(sum(len(previous_wf.findall(tag+'/Item')) for tag in beautify.LINK_CONTAINERS) if previous_wf is not None else 0):raise ValueError('Archived links changed')
        for (tag,guid),(scope,original) in expected_links.items():
            moved=beautify.find_guid(wf,tag,guid)
            if beautify.normalized(original)!=beautify.normalized(moved):raise ValueError('Archived link payload changed')
            items.append((scope,tag,source_scopes[scope].find(tag).index(original),moved))
        if {note.get('Guid') for note in wf.findall('Annotations/Item')}!=({note.get('Guid') for _,note in selection['notes']}|{note.get('Guid') for note in previous_wf.findall('Annotations/Item')} if previous_wf is not None else {note.get('Guid') for _,note in selection['notes']}) or len(wf.findall('Annotations/Item'))!=len(selection['notes'])+(len(previous_wf.findall('Annotations/Item')) if previous_wf is not None else 0):raise ValueError('Archive note selection changed')
        for scope,original in selection['notes']:
            moved=beautify.find_guid(wf,'Annotations',original.get('Guid'))
            if beautify.normalized(original,True)!=beautify.normalized(moved,True):raise ValueError('Archived note payload changed')
            original_pos=original.find('Position');moved_pos=moved.find('Position')
            if original_pos is None:moved.remove(moved_pos)
            else:moved_pos.attrib.clear();moved_pos.attrib.update(original_pos.attrib)
            items.append((scope,'Annotations',source_scopes[scope].find('Annotations').index(original),moved))
        for scope,tag,index,moved in sorted(items,key=lambda row:(row[0],row[1],row[2])):
            restore_scopes[scope].find(tag).insert(index,moved)
        if selection['existing'] is None:outer.find('Nodes').remove(archive_node)
        if beautify.normalized(before)!=beautify.normalized(restored):raise ValueError('Relocation restoration differs from original Unit')
        report.append({'module':module,'archive':selection['guid'],'relocation_map':selection['mapping'],'layout':archive_layout})
    if changed:
        original=beautify.parse_xml(before_data['PackageIndex.xml']);actual=beautify.parse_xml(after_data['PackageIndex.xml'])
        if beautify.document_envelope(original)!=beautify.document_envelope(actual):raise ValueError('PackageIndex envelope changed')
        for unit in original.findall('.//Unit'):
            if unit.get('XMLFile','').replace('\\','/').lstrip('/') in allowed:unit.attrib.pop('BinFile',None)
        if beautify.normalized(original)!=beautify.normalized(actual):raise ValueError('PackageIndex changed beyond cache references')
        if any(element.get('BinFile') and element.get('BinFile').replace('\\','/').lstrip('/') not in after_data for element in actual.iter()):raise ValueError('Dangling BinFile')
    return {'valid':True,'source_sha256':beautify.file_hash(source),'output_sha256':beautify.file_hash(output),
            'moved_roots':sum(len(s['roots']) for s in state['selections']),'moved_links':sum(len(s['links']) for s in state['selections']),
            'moved_notes':sum(len(s['notes']) for s in state['selections']),'archives':report,
            'detached_data_link_count':sum(len(s['detached_data_links']) for s in state['selections']),
            'detached_data_links':[{key:value for key,value in cut.items() if key!='element'} for s in state['selections'] for cut in s['detached_data_links']],
            'preservation_scope':'All source content except explicitly detached data links, approved positions and existing cache cleanup',
            'inherited_instances':moved_proofs,
            'resource_context':{'same_source_directory_required':any(s['resources'] or s['inherited'] for s in state['selections']),
                                'source_directory':str(source_directory),'actual_output_directory':str(output_directory),
                                'relative_resources':[{'module':s['module'],'node':node} for s in state['selections'] for node in s['resources']],
                                'resource_existence':'not_checked'},
            'original_activation_declarations_preserved':True,'activation_equivalence':'unverified',
            'native_open':'not_performed','native_execution':'not_performed'}


def apply(source, plan, output, *, allow_archive_relocation=False):
    if allow_archive_relocation is not True:raise ValueError('Archive feature authorization and --allow-archive-relocation are required')
    source=Path(source);output=Path(output)
    if source.resolve()==output.resolve() or output.exists():raise ValueError('Refuse overwrite of source/existing output')
    state,result,changed,_=rebuild(source,plan)
    resource_context(state,source,output)
    descriptor,name=tempfile.mkstemp(prefix=output.name+'.',suffix='.pending',dir=output.parent);temporary=Path(name)
    try:
        with os.fdopen(descriptor,'wb') as stream:
            if not changed:stream.write(source.read_bytes())
            else:
                with zipfile.ZipFile(stream,'w') as package:
                    for info in state['infos']:
                        if info.filename in result:package.writestr(info,result[info.filename])
        report=verify(source,temporary,plan);os.link(temporary,output);return report
    finally:
        if temporary.exists():temporary.unlink()


def resource_context(state, source, output, *, _delivery_context=None):
    # Managed replay supplies a lineage-validated delivery directory; snapshot
    # storage paths must not change either resource resolution or audit receipts.
    source_directory=Path(_delivery_context).resolve() if _delivery_context is not None else Path(source).resolve().parent
    output_directory=Path(_delivery_context).resolve() if _delivery_context is not None else Path(output).resolve().parent
    if any(selection['resources'] or selection['inherited'] for selection in state['selections']) and source_directory!=output_directory:
        raise ValueError('Relative FileName or inherited-instance libraries require the same actual source package directory')
    return source_directory,output_directory


def outer_scopes(modules):
    result=set()
    for module,root in modules.items():
        result.add((module,''))
        for node in root.findall('WorkFlow/Nodes/Item'):
            if node.get('DisplayName')=='__Archive':result.add((module,node.get('Guid')))
    return result


def quality(source):
    modules=beautify.load(source)[2];selection=outer_scopes(modules)
    assessment=quality_module.assess(modules)
    return {'snapshot_version':2,'report_scope':'Module roots and __Archive exterior; preserved tree interiors omitted.',
            'views':[row for row in assessment['views'] if (row['module'],row['scope']) in selection]}


def render(source, directory):
    return quality_module.render(source,directory,scope_filter=outer_scopes(beautify.load(source)[2]))


def main():
    parser=argparse.ArgumentParser(description=__doc__);commands=parser.add_subparsers(dest='command',required=True)
    sub=commands.add_parser('inspect');sub.add_argument('source');sub.add_argument('--module');sub.add_argument('--report')
    for command in ('validate','apply','verify'):
        sub=commands.add_parser(command);sub.add_argument('source');sub.add_argument('plan');sub.add_argument('--report')
        if command in ('apply','verify'):sub.add_argument('output')
        if command=='apply':sub.add_argument('--allow-archive-relocation',action='store_true')
    for command in ('quality','render'):
        sub=commands.add_parser(command);sub.add_argument('source');sub.add_argument('--report')
        if command=='render':sub.add_argument('directory')
    args=parser.parse_args();stream=None;target=None
    try:
        if args.report:
            target=Path(args.report)
            if target.resolve() in {Path(args.source).resolve(),Path(getattr(args,'plan',args.source)).resolve(),Path(getattr(args,'output',args.source)).resolve()}:raise ValueError('Report path aliases an input/output')
            stream=target.open('x',encoding='utf8')
        if args.command=='inspect':report=inspect(args.source,args.module)
        elif args.command=='quality':report=quality(args.source)
        elif args.command=='render':report=render(args.source,args.directory)
        else:
            plan=public_api.plan(json.loads(Path(args.plan).read_text(encoding='utf-8-sig'),object_pairs_hook=beautify.unique_keys),'archive')
            if args.command=='apply':report=apply(args.source,plan,args.output,allow_archive_relocation=args.allow_archive_relocation)
            elif args.command=='verify':report=verify(args.source,args.output,plan)
            else:
                state=validate(args.source,plan);report={'valid':True,'source_sha256':beautify.file_hash(args.source),'requires_apply_opt_in':True,'selected_roots':[s['roots'] for s in state['selections']],
                                                       'same_source_directory_required':any(s['resources'] or s['inherited'] for s in state['selections'])}
        text=json.dumps(public_api.report(report),ensure_ascii=False,indent=2)
        if stream:stream.write(text);stream.close();stream=None
        else:sys.stdout.reconfigure(encoding='utf8');print(text)
        return 0
    except (ValueError,OSError,json.JSONDecodeError) as error:
        if stream:stream.close();target.unlink()
        print('package-beautify archive: '+str(error),file=sys.stderr);return 2


if __name__=='__main__':raise SystemExit(main())
