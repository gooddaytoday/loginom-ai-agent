"""Source-bound cosmetic labels, documented note operations and scope layout."""
import argparse
import copy
from functools import lru_cache
import hashlib
import json
import math
import os
import re
from pathlib import Path
import sys
import tempfile
import textwrap
import zipfile

import beautify
import layered_layout
import quality
import public_api


def fingerprint(element):
    return hashlib.sha256(json.dumps(beautify.normalized(element),ensure_ascii=False,separators=(',',':')).encode('utf8')).hexdigest()


def provenance(scope, note):
    return {'id':beautify.scoped(scope,note.get('Guid')),'sha256':fingerprint(note),'text':note.get('Text',''),
            'xml':beautify.etree.tostring(note,encoding='unicode',with_tail=False)}


def catalog(source):
    infos,data,modules=beautify.load(source);scopes={module:beautify.workflows(root) for module,root in modules.items()};nodes={};notes={}
    for module,workflow_map in scopes.items():
        nodes[module]={};notes[module]={}
        for scope,wf in workflow_map.items():
            for node in wf.findall('Nodes/Item'):
                nodes[module][beautify.scoped(scope,node.get('Guid') or node.get('__baseGuid'))]=(scope,node)
            seen=set()
            for note in wf.findall('Annotations/Item'):
                guid=note.get('Guid')
                if not guid or '/' in guid or guid in seen:raise ValueError('Missing/duplicate note identity')
                seen.add(guid);notes[module][beautify.scoped(scope,guid)]=(scope,note)
    return infos,data,modules,scopes,nodes,notes


def component_origins(source,modules,data):
    """Classify loaded source declarations, without opening target packages."""
    import external_references,catalog_families
    external={(r['module'],r['node']) for r in external_references.assess(modules,external_references.discover(source,data=data))}
    try:index=catalog_families.Index(modules)
    except ValueError:index=None
    result={}
    for module,root in modules.items():
        for scope,wf in beautify.workflows(root).items():
            for node in wf.findall('Nodes/Item'):
                key=(module,beautify.scoped(scope,node.get('Guid') or node.get('__baseGuid')));component=node.find('Component');engine=node.find('Component/Engine')
                if key in external:origin='external'
                elif component is not None and component.get(beautify.XSI_TYPE)=='TBGReferenceNodeComponent':
                    target=engine.get('GlobalNodeID') if engine is not None else None
                    origin='local' if index is not None and target and len(index.globals.get(target.casefold(),set()))==1 else 'unresolved'
                elif component is not None and (component.get('ReferencedVendorGuid') or node.get('IsDerivedVendor')=='true'):
                    alias=component.get('ReferencedVendorGuid') or node.get('VendorGuid')
                    records=index.aliases.get((alias or '').casefold(),[]) if index is not None else []
                    origin='local' if len(records)==1 and records[0]['node'] is not None else 'unresolved'
                else:origin='local'
                result[key]=origin
    return result


def rename_policy(node, *, origin=None, title_mode=None):
    """Declared XML policy only; admission still requires full plan validation."""
    raw=node.get('GenerateNodeTitle')
    state={None:'absent','false':'explicit_false','true':'explicit_true'}.get(raw,'unrecognized_raw')
    context=beautify.raw_inherited_context(node)
    reserved=[key for key in ('Name','DisplayName') if node.get(key)=='__Archive']
    blockers=[]
    if raw!='false' and not (title_mode=='manual' and state in ('absent','explicit_true')):blockers.append('title_'+state)
    if origin in ('external','unresolved'):blockers.append('component_origin_'+origin)
    if context:blockers.append('read_only_context')
    if reserved:blockers.append('reserved_archive')
    return {'scope':'title_context_reserved_only',
            'declared_title':{'attribute_present':'GenerateNodeTitle' in node.attrib,'raw_value':raw,'state':state},
            'inherited_context':context,'reserved_attributes':reserved,'blockers':blockers,
            'operator_admitted':not blockers,'native_ui_verified':False,
            'component_origin':origin or 'not_assessed','manual_option_admitted':not context and not reserved and origin not in ('external','unresolved') and state!='unrecognized_raw',
            'effective_native_title_mode':'UNVERIFIED','native_visible_ui_lock':'UNVERIFIED'}


def rename_policy_error(policy):
    messages=[]
    if policy['inherited_context']:messages.append('Raw inherited editorial context is read-only')
    title=policy['declared_title']
    if title['state']=='explicit_true':messages.append('Declared GenerateNodeTitle=true blocks visible renaming by operator policy; flag cannot change')
    elif title['state']=='absent':messages.append('GenerateNodeTitle attribute is absent; native title mode is unknown; visible renaming requires explicit false; flag cannot change')
    elif title['state']=='unrecognized_raw':messages.append('GenerateNodeTitle has an unrecognized raw value; visible renaming requires explicit false; flag cannot change')
    if policy['reserved_attributes']:messages.append('__Archive label is fixed')
    if policy.get('component_origin') in ('external','unresolved'):messages.append('External or unresolved component label and title flag must remain unchanged')
    return '; '.join(messages)+': operator policy reasons='+','.join(policy['blockers'])+'. Native title mode/UI lock is UNVERIFIED; broader title support requires native qualification.'


def _own_xml(element, omitted):
    """Copy local XML without copying nested workflow bodies."""
    def clone(current):
        if current in omitted:
            return None
        if not isinstance(current.tag,str):
            return copy.deepcopy(current)
        result=beautify.etree.Element(current.tag,nsmap=current.nsmap)
        result.attrib.update(current.attrib);result.text=current.text;result.tail=current.tail
        for child in current:
            item=clone(child)
            if item is not None:result.append(item)
            elif child.tail:
                if len(result):result[-1].tail=(result[-1].tail or '')+child.tail
                else:result.text=(result.text or '')+child.tail
        return result
    return beautify.etree.tostring(clone(element),encoding='unicode',with_tail=False)


def _own_settings(node, nested_scope, omitted=()):
    """Project own component settings without interpreting effective values."""
    component=node.find('Component')
    if component is None:return []
    records=[]
    def visit(element,path):
        if isinstance(element.tag,str):
            record={'path':path,'tag':element.tag,'attributes':dict(element.attrib),
                    'text':element.text,'tail':element.tail}
            if element in omitted:
                record.update({'kind':'excluded_workflow','excluded_workflow_scope':nested_scope,
                               'raw_xml_ref':path})
                records.append(record);return
        elif element.tag is beautify.etree.Comment:
            record={'path':path,'kind':'comment','text':element.text,'tail':element.tail}
        elif element.tag is beautify.etree.PI:
            record={'path':path,'kind':'processing_instruction','target':element.target,
                    'text':element.text,'tail':element.tail}
        else:
            records.append({'path':path,'kind':'unknown_xml_node','raw_xml_ref':path,
                            'interpretation':'unknown'})
            return
        records.append(record)
        counts={}
        for child in element:
            name=child.tag if isinstance(child.tag,str) else ('comment()' if child.tag is beautify.etree.Comment else 'processing-instruction()')
            counts[name]=counts.get(name,0)+1
            visit(child,path+'/'+name+'['+str(counts[name])+']')
    counts={}
    for child in component:
        if not isinstance(child.tag,str) or child.tag not in ('Engine','InputSockets','OutputSockets'):continue
        counts[child.tag]=counts.get(child.tag,0)+1
        visit(child,'Component/'+child.tag+'['+str(counts[child.tag])+']')
    return records


def _declared_grouping(node):
    """Read physical GroupData declarations; never resolve inherited/runtime state."""
    tree=node.getroottree()
    def evidence(element):
        return {'path':tree.getpath(element),'attributes':dict(element.attrib)}
    engines=node.findall('Component/Engine')
    engine_types=[engine.get(beautify.XSI_TYPE) for engine in engines]
    result={'engine_type':engine_types[0] if len(engines)==1 else None,
            'engine_evidence':[evidence(engine) for engine in engines],
            'source_xml_path':tree.getpath(node),
            'inherited_context':beautify.raw_inherited_context(node),
            'effective_native_configuration':'unknown','selection_status':'unknown',
            'bindings':[],'group_keys':[],'aggregate_values':[],
            'unselected':[],'unselected_count':0,'unknown_roles':[],'unknown_reasons':[],
            'scanned_column_count':None}
    unknown=result['unknown_reasons']
    if len(engines)!=1:
        unknown.append('missing_or_ambiguous_engine');return result
    if result['engine_type']!='TBGGroupDataEngine':
        result['selection_status']='not_applicable';return result
    if len(node.findall('Component'))!=1 or len(node.findall('InputPorts'))!=1 or len(node.findall('Component/InputSockets'))!=1:
        unknown.append('missing_or_ambiguous_binding_containers');return result
    ports=node.findall('InputPorts/Item');sockets=node.findall('Component/InputSockets/Item')
    data_sockets=[]
    for port in ports:
        guid=port.get('Guid')
        matches=[socket for socket in sockets if guid and socket.get('Guid')==guid]
        binding={'port':evidence(port),'socket_candidates':[evidence(socket) for socket in matches],
                 'status':'unknown'}
        result['bindings'].append(binding)
        if not guid or sum(p.get('Guid')==guid for p in ports)!=1 or len(matches)!=1:
            unknown.append('missing_or_ambiguous_port_socket_binding');continue
        item=matches[0];binding['socket']=evidence(item)
        bodies=item.findall('Socket')
        if len(bodies)!=1:
            unknown.append('missing_or_ambiguous_socket_body');continue
        body=bodies[0];socket_type=body.get(beautify.XSI_TYPE)
        if socket_type=='TBGTuneVariablesSocket':
            binding['status']='not_data';continue
        if socket_type!='TBGTuneDataSourceSocket':
            unknown.append('unknown_input_socket_type');continue
        binding['status']='bound_data';data_sockets.append(body)
    if len(data_sockets)!=1:
        unknown.append('missing_or_ambiguous_data_input')
    if unknown:return result
    body=data_sockets[0]
    if len(body.findall('DataSource'))!=1 or len(body.findall('DataSource/ColumnDefs'))!=1:
        unknown.append('missing_or_ambiguous_column_definitions');return result
    columns=body.findall('DataSource/ColumnDefs/Item')
    result['scanned_column_count']=len(columns)
    for column in columns:
        row=evidence(column);usage=column.get('UsageType');row['usage_type']=usage
        extensions=column.findall('Extensions/Item/Extension')
        row['extensions']=[evidence(extension) for extension in extensions]
        row['extension_containers']=[evidence(container) for container in column.findall('Extensions')]
        row['unknown_reasons']=[]
        if usage=='utGroup':
            result['group_keys'].append(row)
        elif usage=='utValue':
            row.update({'functions_status':'unknown','group_functions_raw':None,
                        'group_functions_tokens':None})
            if len(column.findall('Extensions'))!=1 or len(extensions)!=1 or len(column.findall('Extensions/Item'))!=1:
                row['unknown_reasons'].append('missing_or_ambiguous_group_extension')
            elif extensions[0].get(beautify.XSI_TYPE)!='TBGGroupDataColumnDefExtension':
                row['unknown_reasons'].append('unknown_group_extension_type')
            else:
                raw=extensions[0].get('GroupFunctions');row['group_functions_raw']=raw
                if raw is None or not raw.split():
                    row['unknown_reasons'].append('missing_or_empty_group_functions')
                else:
                    row.update({'functions_status':'declared','group_functions_tokens':raw.split()})
            result['aggregate_values'].append(row)
        elif usage=='utNone':
            result['unselected'].append(row)
        else:
            row['unknown_reasons'].append('missing_or_unknown_usage_type')
            result['unknown_roles'].append(row)
        if row['unknown_reasons']:
            unknown.append({'path':row['path'],'reasons':list(row['unknown_reasons'])})
    result['unselected_count']=len(result['unselected'])
    result['selection_status']='unknown' if unknown else 'declared'
    return result


def _grouping_role_projection(grouping):
    """Summarize the same physical enumeration, independently of verbose evidence."""
    scanned=grouping['scanned_column_count']
    reasons={}
    for reason in grouping['unknown_reasons']:
        for name in reason['reasons'] if isinstance(reason,dict) else [reason]:
            reasons[name]=reasons.get(name,0)+1
    def field(row):
        result={'path':row['path'],'attributes':{key:value for key,value in row['attributes'].items()
                if key in ('Name','DisplayName','InputColumnInfoName','UsageType')}}
        if 'functions_status' in row:
            result.update({key:row[key] for key in ('functions_status','group_functions_raw',
                                                   'group_functions_tokens','unknown_reasons')})
            result['function_declarations']=row['extensions']
        return result
    return {'projection_complete':True,'omitted_row_count':0,'omitted_field_count':0,
            'role_knowledge':'declared' if grouping['selection_status']=='declared' else 'unknown',
            'effective_native_configuration':'unknown','scanned_column_count':scanned,
            'explicit_role_counts':{usage:len(grouping[key]) if scanned is not None else None
                                    for usage,key in (('utGroup','group_keys'),('utValue','aggregate_values'),('utNone','unselected'))},
            'unknown_role_count':len(grouping['unknown_roles']) if scanned is not None else None,
            'unknown_reason_counts':reasons,'bindings':copy.deepcopy(grouping['bindings']),
            'group_keys':[field(row) for row in grouping['group_keys']],
            'aggregate_values':[field(row) for row in grouping['aggregate_values']]}


def _input_connectivity(workflow, node):
    """Describe serialized local edges only; effective inputs remain unknown."""
    def entries(containers, prefix):
        return [(item, prefix+'['+str(ci)+']/Item['+str(ii)+']')
                for ci,container in enumerate(containers,1)
                for ii,item in enumerate(container.findall('Item'),1)]
    def well_formed(container):
        return all(isinstance(child.tag,str) and child.tag=='Item' for child in container)
    def port_state(containers, items):
        if not containers:return 'absent'
        ids=[item.get('Guid') for item,_ in items]
        if len(containers)!=1 or not all(well_formed(c) for c in containers) or any(not x for x in ids) or len(set(ids))!=len(ids):return 'ambiguous'
        return 'declared' if items else 'empty'
    containers=node.findall('InputPorts');outputs=node.findall('OutputPorts')
    inputs=entries(containers,'InputPorts');out=entries(outputs,'OutputPorts')
    state=port_state(containers,inputs)
    nodes=[item for container in beautify.NODE_CONTAINERS for item in workflow.findall(container+'/Item')]
    node_guid=node.get('Guid')
    node_unique=bool(node_guid) and sum(item.get('Guid')==node_guid for item in nodes)==1 and node in nodes
    link_containers=workflow.findall('Links')
    links=entries(link_containers,'Links')
    enumerable=len(link_containers)<=1 and all(well_formed(c) for c in link_containers)
    socket_containers=node.findall('Component/InputSockets')
    sockets=entries(socket_containers,'Component/InputSockets')
    rows=[]
    for port,port_ref in inputs:
        guid=port.get('Guid');reasons=[];matches=[];unknown_links=[]
        if not node_unique:reasons.append('missing_or_duplicate_node_identity')
        if not guid or sum(item.get('Guid')==guid for item,_ in inputs)!=1:reasons.append('missing_or_duplicate_port_identity')
        if state=='ambiguous':reasons.append('ambiguous_input_declarations')
        if not enumerable:reasons.append('ambiguous_link_enumeration')
        for link,link_ref in links:
            sources=link.findall('SourcePort');targets=link.findall('TargetPort')
            source_refs=[{'ref':link_ref+'/SourcePort['+str(i)+']','attributes':dict(item.attrib)} for i,item in enumerate(sources,1)]
            target_refs=[{'ref':link_ref+'/TargetPort['+str(i)+']','attributes':dict(item.attrib)} for i,item in enumerate(targets,1)]
            applicable=[t for t in targets if (not t.get('NodeGuid') or t.get('NodeGuid')==node_guid) and (not t.get('PortGuid') or t.get('PortGuid')==guid)]
            if targets and not applicable:continue
            source=sources[0] if len(sources)==1 else None
            target=next((t for t in applicable if t.get('NodeGuid')==node_guid and t.get('PortGuid')==guid and guid),None)
            malformed=(len(sources)!=1 or len(targets)!=1 or len(link)!=2 or source is None or
                       any(not t.get('NodeGuid') or not t.get('PortGuid') for t in applicable))
            record={'link_ref':link_ref,'link_index':int(link_ref.rsplit('[',1)[1][:-1])-1,
                    'source_endpoints':source_refs,'target_endpoints':target_refs,
                    'source_attributes':dict(source.attrib) if source is not None else None,
                    'target_attributes':dict(target.attrib) if target is not None else None}
            if target is None or malformed:
                reasons.append('malformed_or_ambiguous_link:'+link_ref)
                unknown_links.append(record)
            if target is None:continue
            sn=source.get('NodeGuid') if source is not None else None;sp=source.get('PortGuid') if source is not None else None
            peers=[item for item in nodes if sn and item.get('Guid')==sn]
            peer=peers[0] if len(peers)==1 else None
            peer_containers=peer.findall('OutputPorts') if peer is not None else []
            peer_ports=entries(peer_containers,'OutputPorts')
            peer_matches=[item for item,_ in peer_ports if sp and item.get('Guid')==sp]
            resolved=bool(peer is not None and len(peer_containers)==1 and well_formed(peer_containers[0]) and len(peer_matches)==1)
            if not resolved:reasons.append('unresolved_source:'+link_ref)
            record.update({'source_node_id':sn if resolved else None,'source_node_label':peer.get('DisplayName') if resolved else None,
                           'source_port_attributes':dict(peer_matches[0].attrib) if resolved else None})
            matches.append(record)
        socket_matches=[{'path':ref,'attributes':dict(item.attrib)} for item,ref in sockets if guid and item.get('Guid')==guid]
        socket_unique=len(socket_containers)==1 and well_formed(socket_containers[0]) and len(socket_matches)==1
        rows.append({'path':port_ref,'attributes':dict(port.attrib),
                     'local_link_status':'unknown' if reasons else 'observed' if matches else 'none_observed',
                     'unknown_reasons':list(dict.fromkeys(reasons)),'unknown_links':unknown_links,'incoming_links':matches,
                     'socket_matches':socket_matches,'socket_match_status':'unique' if socket_unique else 'unknown',
                     'socket_unknown_reasons':[] if socket_unique else ['missing_or_ambiguous_socket_match'],
                     'socket_container_refs':['Component/InputSockets['+str(i)+']' for i in range(1,len(socket_containers)+1)]})
    return {'input_ports_state':state,'input_ports':rows,'output_ports':[dict(item.attrib) for item,_ in out],
            'output_port_records':[{'path':ref,'attributes':dict(item.attrib)} for item,ref in out],
            'output_ports_state':port_state(outputs,out),'effective_input':'unknown'}


def _source_evidence_review(state, source_sha256, plan, *, max_targets=256, max_nodes=256,
                            max_fields=16, max_anchors=16, max_inputs=8, max_upstreams=8,
                            excerpt_chars=512, max_bytes=262144):
    """Project authenticated pre-mutation facts; opaque declarations are not evaluation."""
    limits=dict(max_targets=max_targets,max_nodes=max_nodes,max_fields=max_fields,
                max_anchors=max_anchors,max_inputs=max_inputs,max_upstreams=max_upstreams,
                excerpt_chars=excerpt_chars,max_bytes=max_bytes)
    if any(type(value) is not int or value<0 for value in limits.values()) or max_bytes<4096:
        raise ValueError('Evidence limits must be nonnegative integers; max_bytes >= 4096')
    def digest(text):return hashlib.sha256(text.encode('utf8')).hexdigest()
    def excerpt(text):
        return {'excerpt':text[:excerpt_chars],'sha256':digest(text),'total_chars':len(text),
                'excerpt_complete':len(text)<=excerpt_chars}
    def recovery(module,identity):
        return {'view':'own-xml-fragment','module':module,'node':identity,
                'expected_source_sha256':source_sha256}
    targets=[];rename_keys=[];note_keys=[]
    for mi,selection in enumerate(plan['modules']):
        module=selection['id']
        for kind,field in (('renames','new'),('notes','text')):
            for ri,row in enumerate(selection[kind]):
                if kind=='renames':
                    identities=[row['id']];scope=state['nodes'][module][row['id']][0]
                else:
                    scope=row['scope']
                    identities=list(dict.fromkeys(identity for coverage in selection['coverage']
                        if coverage['scope']==scope and coverage['note']==row['id']
                        for identity in coverage['evidence_nodes']))
                keys=[(module,identity) for identity in identities]
                (rename_keys if kind=='renames' else note_keys).extend(keys)
                targets.append({'plan_pointer':'/modules/'+str(mi)+'/'+kind+'/'+str(ri)+'/'+field,
                    'module':module,'scope':scope,'identity':row['id'],'kind':kind,'text':excerpt(row[field]),
                    '_keys':keys,'fact_count':len(keys)})
    connectivity={}
    def inputs(key):
        if key not in connectivity:
            module,identity=key;scope,node=state['nodes'][module][identity]
            connectivity[key]=_input_connectivity(state['scopes'][module][scope],node)
        return connectivity[key]
    def upstream_keys(key):
        module,identity=key;scope=state['nodes'][module][identity][0]
        return list(dict.fromkeys((module,beautify.scoped(scope,link['source_node_id']))
            for row in inputs(key)['input_ports'] for link in row['incoming_links']
            if link.get('source_node_id') and not row['unknown_reasons']
            and (module,beautify.scoped(scope,link['source_node_id'])) in all_keys))
    all_keys={(module,identity) for module,nodes in state['nodes'].items() for identity in nodes}
    ordered=list(dict.fromkeys(rename_keys))
    for key in list(ordered):ordered.extend(k for k in upstream_keys(key) if k not in ordered)
    for key in note_keys:
        if key not in ordered:ordered.append(key)
    # Only directly referenced nodes expand to upstreams; no transitive traversal.
    for key in dict.fromkeys(rename_keys+note_keys):
        ordered.extend(k for k in upstream_keys(key) if k not in ordered)
    def fact(key):
        module,identity=key;scope,node=state['nodes'][module][identity];tree=node.getroottree()
        engines=node.findall('Component/Engine');engine=engines[0] if len(engines)==1 else None
        engine_type=engine.get(beautify.XSI_TYPE) if engine is not None else None
        anchors=[];lexical=[];outputs=[]
        def anchor(element,names,text=False):
            values={name:element.get(name) for name in names if element.get(name) is not None}
            if text and element.text and element.text.strip():values['text']=element.text
            lexical.extend(values.values())
            anchors.append({'path':tree.getpath(element),'executed':False,
                            'values':{name:excerpt(value) for name,value in values.items()}})
        supported=engine_type in ('TBGCalcData','TBGFilterDataEngine','TBGJoinDataEngine','TBGGroupDataEngine')
        if engine_type=='TBGCalcData':
            for element in engine.findall('Expressions/Item'):
                anchor(element,('Name','DisplayName','DataType','Expression'));outputs.append(element)
        elif engine_type=='TBGFilterDataEngine':
            for element in engine.findall('Filter'):
                anchor(element,tuple(element.attrib))
                for item in element.findall('Item'):
                    anchor(item,('Name','ConcatenationType','DataType','RelationType'))
                    for value in item.findall('CompareValue'):anchor(value,tuple(value.attrib),True)
        elif engine_type=='TBGJoinDataEngine':
            anchor(engine,tuple(name for name in engine.attrib if name!=beautify.XSI_TYPE))
            for item in engine.findall('Links/Item'):
                for side in ('Left','Right'):
                    for element in item.findall(side):anchor(element,('Name',))
        fields=[]
        columns=node.findall('Component/InputSockets/Item/Socket/DataSource/ColumnDefs/Item')
        def associated(element):
            name=element.get('Name')
            return bool(name and any(re.search(r'(?<![\w])'+re.escape(name)+r'(?![\w])',text) for text in lexical))
        ranked=outputs+[element for element in columns if associated(element)]+[element for element in columns if not associated(element)]
        seen=set()
        for element in ranked:
            path=tree.getpath(element)
            if path in seen:continue
            seen.add(path)
            attributes={name:element.get(name) for name in ('Name','DisplayName','InputColumnInfoName') if element.get(name) is not None}
            fields.append({'path':path,'attributes':attributes,'lexical_association_only':element in outputs or associated(element)})
        connection=inputs(key)
        input_rows=[{name:row[name] for name in ('path','attributes','local_link_status','unknown_reasons',
                    'socket_match_status','socket_unknown_reasons')} for row in connection['input_ports']]
        ups=[{'module':m,'node':n} for m,n in upstream_keys(key)] if key in rename_keys+note_keys else []
        result={'module':module,'scope':scope,'node':identity,'source_xml_path':tree.getpath(node),
            'source_entry':module+'/Unit.xml','source_entry_sha256':hashlib.sha256(state['data'][module+'/Unit.xml']).hexdigest(),
            'engine_type':engine_type,'operation_status':'supported_declaration' if supported else 'unsupported_or_ambiguous_engine',
            'effective_input':'unknown','input_ports_state':connection['input_ports_state'],
            'fields':fields[:max_fields],'anchors':anchors[:max_anchors],'inputs':input_rows[:max_inputs],
            'upstreams':ups[:max_upstreams],'recovery':recovery(module,identity),
            'totals':{'fields':len(fields),'anchors':len(anchors),'inputs':len(input_rows),'upstreams':len(ups)}}
        required={'TBGCalcData':'Expressions','TBGFilterDataEngine':'Filter','TBGJoinDataEngine':'Links'}.get(engine_type)
        result['operation_unknown_reasons']=[]
        if not supported:result['operation_unknown_reasons'].append('unsupported_or_ambiguous_engine')
        elif required and len(engine.findall(required))!=1:
            result['operation_status']='malformed_or_missing_declaration'
            result['operation_unknown_reasons'].append('missing_or_ambiguous_operation_container')
        if engine_type=='TBGGroupDataEngine':result['grouping']=_grouping_role_projection(_declared_grouping(node))
        return result
    facts={key:fact(key) for key in ordered}
    entries={module:{'path':module+'/Unit.xml','sha256':hashlib.sha256(state['data'][module+'/Unit.xml']).hexdigest()}
             for module in dict.fromkeys(key[0] for key in ordered)}
    def relative(value,base):
        if isinstance(value,dict):
            return {name:(text[len(base):] if name=='path' and isinstance(text,str) and text.startswith(base) else relative(text,base))
                    for name,text in value.items()}
        if isinstance(value,list):return [relative(item,base) for item in value]
        return value
    for row in facts.values():
        base=row['source_xml_path']
        for name in ('source_entry','source_entry_sha256','recovery'):row.pop(name)
        for section in ('fields','anchors','inputs'):
            row[section]=relative(row[section],base)
        if 'grouping' in row:row['grouping']=relative(row['grouping'],base)
        for input_row in row['inputs']:
            input_row.pop('attributes',None)
            input_row.pop('socket_unknown_reasons',None)
            for name in ('unknown_reasons',):
                if not input_row[name]:input_row.pop(name)
        for anchor_row in row['anchors']:
            anchor_row['values']={name:value['excerpt'] if value['excerpt_complete'] else value
                                  for name,value in anchor_row['values'].items()}
    def grouping_counts(row):
        grouping=row.get('grouping',{})
        declarations=[item for section in ('bindings','group_keys','aggregate_values') for item in grouping.get(section,[])]
        return {'grouping_rows':len(declarations),'grouping_fields':sum(len(item) for item in declarations)}
    totals={name:sum(row['totals'][name] for row in facts.values()) for name in ('fields','anchors','inputs','upstreams')}
    totals.update({name:sum(grouping_counts(row)[name] for row in facts.values())
                   for name in ('grouping_rows','grouping_fields')})
    totals.update(targets=len(targets),nodes=len(facts))
    # A bundle contains a target, its own facts, and direct upstream input facts.
    bundles=sorted(enumerate(targets),key=lambda pair:pair[1]['kind']!='renames')
    header={'schema':'source_evidence_review/v1','source_sha256':source_sha256,
        'plan_sha256':digest(json.dumps(plan,ensure_ascii=False,sort_keys=True,separators=(',',':'))),
        'limits':limits,'entries':entries,
        'recovery':{'view':'own-xml-fragment','expected_source_sha256':source_sha256,
                    'selectors':'Use fact module/node; omitted facts use authenticated target pointer and coverage'},
        'interpretation':'All refs are relative to this section. Field/anchor paths append to source_xml_path. Entry registry keys are module IDs. Projection completeness describes enumeration only; lexical association, opaque declarations and local absence do not establish effective behavior.'}
    def build(count,extras=False):
        selected=bundles[:count];keys=[];own=[]
        for _,target in selected:
            for key in target['_keys']:
                if key not in own:own.append(key)
                if key not in keys:keys.append(key)
                for upstream in facts[key]['upstreams']:
                    peer=(upstream['module'],upstream['node'])
                    if peer not in keys:keys.append(peer)
        rows=[]
        for key in keys:
            row=copy.deepcopy(facts[key])
            if not extras:
                row['fields']=[field for field in row['fields'] if field['lexical_association_only']] if key in own else []
                selected_anchors=[anchor for anchor in row['anchors'] if anchor['values'].get('Name') is not None or 'Expression' in anchor['values']]
                row['anchors']=(selected_anchors[:1] or row['anchors'][:1]) if key in own else []
            if key not in own:row['upstreams']=[]
            if not row['operation_unknown_reasons']:row.pop('operation_unknown_reasons')
            if row['operation_status']=='supported_declaration':row.pop('operation_status')
            for section in ('fields','anchors','upstreams'):
                if not row[section]:row.pop(section)
            if 'grouping' in row and not extras:
                grouping=row['grouping']
                grouping['omitted_row_count']+=len(grouping['bindings'])
                grouping['omitted_field_count']+=sum(len(binding) for binding in grouping['bindings'])
                if grouping['bindings']:grouping['projection_complete']=False
                grouping['bindings']=[]
            rows.append(row)
        refs={key:'/node_facts/'+str(index) for index,key in enumerate(keys)}
        projected=[]
        for _,target in sorted(selected):
            row={name:copy.deepcopy(value) for name,value in target.items() if name!='_keys'}
            if row['kind']=='notes' and len(row['text']['excerpt'])>128:
                row['text']['excerpt']=row['text']['excerpt'][:128];row['text']['excerpt_complete']=False
            row['fact_refs']=[refs[key] for key in target['_keys']]
            row['unavailable_fact_count']=0
            projected.append(row)
        for row in rows:
            for upstream in row.get('upstreams',[]):
                upstream['fact_ref']=refs[(upstream['module'],upstream['node'])]
                upstream.pop('module');upstream.pop('node')
        included={name:sum(len(row.get(name,[])) for row in rows) for name in ('fields','anchors','inputs','upstreams')}
        included.update({name:sum(grouping_counts(row)[name] for row in rows)
                         for name in ('grouping_rows','grouping_fields')})
        included.update(targets=len(projected),nodes=len(rows))
        counts={name:{'total':total,'included':included[name],'omitted':total-included[name]} for name,total in totals.items()}
        omitted={name:count['omitted'] for name,count in counts.items()}
        return {**header,'counts':counts,'omitted':omitted,'projection_complete':not any(omitted.values()) and all(row.get('grouping',{}).get('projection_complete',True) for row in rows),
                'targets':projected,'node_facts':rows}
    def size(value):return len(json.dumps(value,ensure_ascii=False,indent=2).encode('utf8'))+1
    # Whole-report measurements are logarithmic in bundle count, never in fields.
    low=0;high=min(len(bundles),max_targets)
    result=build(0)
    if size(result)>max_bytes:raise ValueError('Evidence summary exceeds byte budget')
    while low<high:
        middle=(low+high+1)//2;candidate=build(middle)
        if len(candidate['node_facts'])<=max_nodes and size(candidate)<=max_bytes:
            low=middle;result=candidate
        else:high=middle-1
    expanded=build(low,extras=True)
    if size(expanded)<=max_bytes:result=expanded
    if size(result)>max_bytes:raise ValueError('Evidence summary exceeds byte budget')
    return result


def detailed_dossier(scopes):
    modules=[];facts=[]
    for module_index,(module,workflow_map) in enumerate(scopes.items()):
        rows=[]
        scope_indices={name:index for index,name in enumerate(workflow_map)}
        for scope_index,(scope,wf) in enumerate(workflow_map.items()):
            nodes=[];omitted_scopes=[]
            for container in beautify.NODE_CONTAINERS:
                for node in wf.findall(container+'/Item'):
                    identity=beautify.scoped(scope,node.get('Guid') or node.get('__baseGuid'))
                    nested=node.find('Component/Engine/ModelUnit/WorkFlow')
                    omitted={nested} if nested is not None and workflow_map.get(identity) is nested else set()
                    if omitted:omitted_scopes.append(identity)
                    engine=node.find('Component/Engine')
                    settings=_own_settings(node,identity,omitted)
                    for setting in settings:
                        if setting.get('kind')=='excluded_workflow':
                            setting['original_source_path']=setting.pop('raw_xml_ref')
                            if identity in scope_indices:
                                setting['scope_ref']='/dossier/modules/'+str(module_index)+'/scopes/'+str(scope_indices[identity])
                            else:
                                setting['scope_ref']=None;setting['scope_ref_status']='unknown'
                    scope_ref='/dossier/modules/'+str(module_index)+'/scopes/'+str(scope_index)
                    connectivity=_input_connectivity(wf,node)
                    facts.append({'module':module,'scope':scope,'node':identity,'container':container,
                                  'label':node.get('DisplayName'),'node_attributes':dict(node.attrib),
                                  'engine_present':engine is not None,
                                  'engine_type':engine.get(beautify.XSI_TYPE) if engine is not None else None,
                                  'engine_sha256':fingerprint(engine) if engine is not None else None,
                                  'inherited_context':beautify.raw_inherited_context(node),
                                  'raw_node_xml_ref':scope_ref+'/nodes/'+str(len(nodes))+'/xml',
                                  'raw_links_xml_ref':scope_ref+'/links_xml','own_settings':settings,
                                  'input_connectivity':connectivity.pop('input_ports'),**connectivity})
                    nodes.append({'id':identity,'container':container,'xml':_own_xml(node,omitted),
                                  'engine_present':engine is not None,
                                  'engine_type':engine.get(beautify.XSI_TYPE) if engine is not None else None,
                                  'inherited_context':beautify.raw_inherited_context(node)})
            def xml(tag):
                element=wf.find(tag)
                return beautify.etree.tostring(element,encoding='unicode',with_tail=False) if element is not None else None
            rows.append({'scope':scope,'label':(wf.getparent().get('DisplayName') if wf.getparent() is not None else None) if not scope else next((f['label'] for f in facts if f['module']==module and f['node']==scope),None),'nodes':nodes,'links_xml':xml('Links'),'service_links_xml':xml('ServiceLinks'),
                         'annotations_xml':xml('Annotations'),'omitted_nested_scopes':omitted_scopes})
        modules.append({'id':module,'scopes':rows})
    return {'modules':modules,'semantic_facts':facts,'interpretation':'Own source XML only; missing or inherited effective settings and native behavior are unknown. Nested workflow bodies are separately enumerated.'}



def own_xml_view(source, *, view='own-xml', module=None, scope=None, node=None,
                 offset=0, limit=100, page_bytes=32768, expected_source_sha256=None, part='node'):
    """Bounded source projection; full dossier remains the semantic authority."""
    if view not in ('own-xml','own-xml-fragment') or offset<0 or not 1<=limit<=200 or not 4096<=page_bytes<=131072:
        raise ValueError('Invalid editorial view or page bounds')
    if (scope is not None or node is not None) and module is None:raise ValueError('Exact module required')
    sha=beautify.file_hash(source)
    if expected_source_sha256 is not None and sha!=expected_source_sha256:raise ValueError('Stale editorial view source')
    _,data,modules,scopes,_,_=catalog(source)
    if module is not None and module not in scopes:raise ValueError('Unknown module')
    if scope is not None and scope not in scopes[module]:raise ValueError('Unknown scope')
    dossier=detailed_dossier(scopes);records=[]
    def pointer(value, route):
        for key in route.strip('/').split('/')[1:]:value=value[int(key)] if isinstance(value,list) else value[key]
        return value
    for index,fact in enumerate(dossier['semantic_facts']):
        if module is not None and fact['module']!=module:continue
        if scope is not None and fact['scope']!=scope:continue
        if node is not None and fact['node']!=node:continue
        flow=scopes[fact['module']][fact['scope']]
        matches=[element for element in flow.findall(fact['container']+'/Item')
                 if beautify.scoped(fact['scope'],element.get('Guid') or element.get('__baseGuid'))==fact['node']]
        if len(matches)!=1:raise ValueError('Ambiguous physical node')
        element=matches[0]
        records.append({**fact,'semantic_fact_ref':'/dossier/semantic_facts/'+str(index),
                        'pointer_semantics':'after_full_report_created','source_sha256':sha,
                        'source_entry':fact['module']+'/Unit.xml','source_entry_sha256':hashlib.sha256(data[fact['module']+'/Unit.xml']).hexdigest(),'source_xml_path':element.getroottree().getpath(element),
                        'xml':pointer(dossier,fact['raw_node_xml_ref'])})
    if node is not None and len(records)!=1:raise ValueError('Unknown or conflicting physical node selector')
    def argv(target_view, target_offset, target_part=part, target_node=node, target_scope=scope, target_module=module):
        args = [sys.executable, '-B', str(Path(beautify.__file__)), 'inspect', str(source),
                '--operation', 'editorial', '--view', target_view]
        selectors = [('--module', target_module), ('--scope', target_scope), ('--node', target_node)]
        if target_view == 'own-xml-fragment':
            # Keep recovery entries within the page budget even with long paths.
            # Equals syntax also preserves an explicitly empty ROOT scope.
            if target_offset:
                selectors.append(('--offset', target_offset))
            if target_part != 'node':
                selectors.append(('--part', target_part))
            selectors.append(('--page-bytes', page_bytes))
            args.extend(f'{flag}={value}' for flag, value in selectors if value is not None)
        else:
            selectors.extend([('--offset', target_offset), ('--limit', limit), ('--page-bytes', page_bytes)])
            for flag, value in selectors:
                if value is not None:
                    args.extend([flag, str(value)])
        return args + ['--expected-source-sha256', sha, '--report', 'NEW_REPORT']
    def size(value):return len(json.dumps(value,ensure_ascii=False,indent=2).encode('utf8'))+1
    base={'view':view,'source_sha256':sha,'write_authority':False}
    if view=='own-xml-fragment':
        if limit!=100 or part not in ('node','links','service-links'):raise ValueError('Invalid fragment selector or limit')
        if part=='node':
            if node is None:raise ValueError('Node fragment requires exact node')
            row=records[0];text=row['xml'];identity={key:row[key] for key in ('module','scope','node','container','source_entry','source_entry_sha256','source_xml_path')}
        else:
            if module is None or scope is None or node is not None:raise ValueError('Link fragment requires exact module and scope')
            flow=scopes[module][scope];elements=flow.findall('Links' if part=='links' else 'ServiceLinks')
            text=''.join(beautify.etree.tostring(e,encoding='unicode',with_tail=False) for e in elements) if elements else None
            identity={'module':module,'scope':scope,'source_entry':module+'/Unit.xml','source_entry_sha256':hashlib.sha256(data[module+'/Unit.xml']).hexdigest(),'source_xml_paths':[e.getroottree().getpath(e) for e in elements]}
        total=len(text or '')
        if offset>total:raise ValueError('Fragment offset exceeds part')
        result={**base,**identity,'part':part,'absent':text is None,'full_xml_sha256':hashlib.sha256(text.encode()).hexdigest() if text is not None else None,
                'total_unicode_chars':total,'total_utf8_bytes':len(text.encode()) if text is not None else 0,'char_start':offset}
        def fragment(end):return {**result,'text':text[offset:end] if text is not None else None,'char_end':end,
                                 'fragment_complete':end==total,'next_offset':None if end==total else end,
                                 'next_actions':[] if end==total else [{'action':'next_fragment','argv':argv(view,end)}]}
        # Terminal fragments omit continuation, so test that shorter envelope
        # first; only nonterminal payload sizes are monotone.
        lo=total if size(fragment(total))<=page_bytes else offset
        hi=total if lo==total else max(offset,total-1)
        while lo<hi:
            mid=(lo+hi+1)//2
            if size(fragment(mid))<=page_bytes:lo=mid
            else:hi=mid-1
        result=fragment(lo)
        if size(result)>page_bytes or (lo==offset and offset<total):raise ValueError('Fragment identity exceeds page budget')
    else:
        if part!='node':raise ValueError('Part applies only to fragments')
        result={**base,'offset':offset,'total':len(records),'items':[],'scope_evidence':[], 'required_retrievals':[],
                'page_complete':True,'scan_complete':False,'next_offset':offset,'next_actions':[],
                'full_fact_retrieval':{'argv':[sys.executable,'-B',str(Path(beautify.__file__)),'inspect',str(source),'--operation','editorial','--details','--compact','--report','NEW_FULL_REPORT']}}
        def finish(value,end):
            value.update(next_offset=end if end<len(records) else None,scan_complete=end>=len(records),
                         next_actions=[{'action':'next_page','argv':argv(view,end)}] if end<len(records) else [])
        for row in records[offset:offset+limit]:
            candidate=copy.deepcopy(result);candidate['items'].append({**row,'content_complete':True})
            key=row['module'],row['scope']
            if not any((r['module'],r['scope'])==key for r in candidate['scope_evidence']):
                flow=scopes[key[0]][key[1]]
                evidence={'module':key[0],'scope':key[1]}
                for tag,selected_part in (('Links','links'),('ServiceLinks','service-links')):
                    elements=flow.findall(tag);text=''.join(beautify.etree.tostring(e,encoding='unicode',with_tail=False) for e in elements) if elements else None
                    evidence[tag]=text
                candidate['scope_evidence'].append(evidence)
            finish(candidate,offset+len(candidate['items']))
            if size(candidate)>page_bytes:
                if result['items']:break
                # Measure the full page first. With one physical row there
                # are at most three independent omissions (two scope XML
                # parts and the node). Try only real, bounded alternatives;
                # prefer retaining full node facts, then fewer retrievals.
                full=candidate;alternatives=[]
                for evidence_index,evidence in enumerate(full['scope_evidence']):
                    for tag,selected_part in (('Links','links'),('ServiceLinks','service-links')):
                        if isinstance(evidence[tag],str):alternatives.append((evidence_index,tag,selected_part))
                masks=sorted(range(1,1<<(len(alternatives)+1)),key=lambda mask:(bool(mask&(1<<len(alternatives))),bin(mask).count('1')))
                for mask in masks:
                    trial=copy.deepcopy(full)
                    for index,(evidence_index,tag,selected_part) in enumerate(alternatives):
                        if not mask&(1<<index):continue
                        evidence=trial['scope_evidence'][evidence_index];text=evidence[tag]
                        evidence[tag]={'content_complete':False,'total_unicode_chars':len(text),'total_utf8_bytes':len(text.encode())}
                        trial['required_retrievals'].append({'part':selected_part,'argv':argv('own-xml-fragment',0,selected_part,None,evidence['scope'],evidence['module'])})
                    if mask&(1<<len(alternatives)):
                        minimal={key:row[key] for key in ('module','scope','node','container','source_entry','source_entry_sha256','source_xml_path','semantic_fact_ref','raw_node_xml_ref')}
                        trial['items']=[{**minimal,'content_complete':False,'total_unicode_chars':len(row['xml']),'total_utf8_bytes':len(row['xml'].encode())}]
                        trial['required_retrievals'].append({'part':'node','argv':argv('own-xml-fragment',0,'node',row['node'],None,row['module'])})
                        trial['required_retrievals'].append({'part':'semantic_fact','report_pointer':row['semantic_fact_ref'],'requires':'full_fact_retrieval'})
                    trial['page_complete']=False
                    if size(trial)<=page_bytes:
                        candidate=trial;break
                else:raise ValueError('Page identity exceeds byte budget')
            result=candidate
        finish(result,offset+len(result['items']))
        if size(result)>page_bytes:raise ValueError('Page identity exceeds byte budget')
    if beautify.file_hash(source)!=sha:raise ValueError('Source changed during editorial view')
    return result

def declared_grouping_view(source, *, module=None, scope=None, node=None, offset=0,
                           limit=100, page_bytes=32768, expected_source_sha256=None, part='node'):
    """Page serialized grouping roles, keeping effective configuration unknown."""
    if offset<0 or not 1<=limit<=200 or not 4096<=page_bytes<=131072 or part!='node':
        raise ValueError('Invalid declared grouping page bounds or part')
    if (scope is not None or node is not None) and module is None:raise ValueError('Exact module required')
    if offset and expected_source_sha256 is None:raise ValueError('Continuation requires source SHA256')
    sha=beautify.file_hash(source)
    if expected_source_sha256 is not None and sha!=expected_source_sha256:raise ValueError('Stale editorial view source')
    _,data,_,scopes,_,_=catalog(source)
    if module is not None and module not in scopes:raise ValueError('Unknown module')
    if scope is not None and scope not in scopes[module]:raise ValueError('Unknown scope')
    records=[];unsupported=0;selected=0
    for module_id,workflow_map in scopes.items():
        if module is not None and module_id!=module:continue
        for scope_id,workflow in workflow_map.items():
            if scope is not None and scope_id!=scope:continue
            for container in beautify.NODE_CONTAINERS:
                for element in workflow.findall(container+'/Item'):
                    identity=beautify.scoped(scope_id,element.get('Guid') or element.get('__baseGuid'))
                    if node is not None and identity!=node:continue
                    selected+=1
                    supported=any(e.get(beautify.XSI_TYPE)=='TBGGroupDataEngine' for e in element.findall('Component/Engine'))
                    if not supported:unsupported+=1
                    if not supported and node is None:continue
                    grouping=_declared_grouping(element)
                    # Unselected columns remain recoverable in own XML. Repeating
                    # their full schema would obscure the declared selections.
                    grouping['role_projection']=_grouping_role_projection(grouping)
                    del grouping['unselected']
                    records.append({**grouping,'module':module_id,'scope':scope_id,'node':identity,
                                    'container':container,'kind':'declared_grouping','label':element.get('DisplayName'),
                                    'source_sha256':sha,'source_entry':module_id+'/Unit.xml',
                                    'source_entry_sha256':hashlib.sha256(data[module_id+'/Unit.xml']).hexdigest()})
    if node is not None and selected!=1:raise ValueError('Unknown or conflicting physical node selector')
    if offset>len(records):raise ValueError('Offset exceeds selected records')
    def argv(view, next_offset=0, row=None):
        args=[sys.executable,'-B',str(Path(beautify.__file__)),'inspect',str(source),'--operation','editorial','--view',view]
        selectors=(module,scope,node) if row is None else (row['module'],row['scope'],row['node'])
        for flag,value in zip(('--module','--scope','--node'),selectors):
            if value is not None:args.extend([flag,value])
        if view=='declared-grouping':args.extend(['--offset',str(next_offset),'--limit',str(limit)])
        args.extend(['--page-bytes',str(page_bytes),'--expected-source-sha256',sha,'--report','NEW_REPORT'])
        return args
    def size(value):return len(json.dumps(value,ensure_ascii=False,indent=2).encode('utf8'))+1
    result={'view':'declared-grouping','source_sha256':sha,'write_authority':False,
            'interpretation':'Physical declarations only; effective settings, output names, business meaning and chronology are unknown. scan_complete describes enumeration only.',
            'offset':offset,'total':len(records),'unsupported_engine_count':unsupported,
            'items':[],'required_retrievals':[],'page_complete':True,'scan_complete':False,
            'next_offset':None,'next_actions':[]}
    def finish(value):
        end=offset+len(value['items'])
        value.update(scan_complete=end==len(records),next_offset=end if end<len(records) else None,
                     next_actions=[{'action':'next_page','argv':argv('declared-grouping',end)}] if end<len(records) else [])
    for row in records[offset:offset+limit]:
        candidate=copy.deepcopy(result);candidate['items'].append({**row,'content_complete':True});finish(candidate)
        if size(candidate)>page_bytes:
            if result['items']:break
            minimal={key:row[key] for key in ('module','scope','node','container','kind','engine_type','source_sha256',
                                              'source_entry','source_entry_sha256','source_xml_path')}
            candidate['items']=[{**minimal,'content_complete':False,'selection_status':'incomplete',
                                 'effective_native_configuration':'unknown','unknown_reasons':['grouping_evidence_exceeds_page_budget']}]
            candidate['items'][0]['role_projection']=copy.deepcopy(row['role_projection'])
            candidate['page_complete']=False
            candidate['required_retrievals']=[{'part':'node','purpose':'Read complete own XML declarations',
                                                'argv':argv('own-xml-fragment',row=row)}]
            finish(candidate)
            projection=candidate['items'][0]['role_projection']
            # Omit whole declarations, never truncate exact source strings.
            for section in ('group_keys','aggregate_values','bindings'):
                while size(candidate)>page_bytes and projection[section]:
                    removed=projection[section].pop()
                    projection['omitted_row_count']+=1
                    projection['omitted_field_count']+=len(removed)
                    projection['projection_complete']=False
            if size(candidate)>page_bytes:raise ValueError('Page identity exceeds byte budget')
        result=candidate
    finish(result)
    if size(result)>page_bytes:raise ValueError('Page identity exceeds byte budget')
    if beautify.file_hash(source)!=sha:raise ValueError('Source changed during editorial view')
    return result


def inspect(source, details=False):
    _,data,modules,scopes,nodes,notes=catalog(source)
    origins=component_origins(source,modules,data)
    types=json.loads((Path(__file__).resolve().parents[1]/'resources/vendor-types.json').read_text(encoding='utf8'))['types']
    result={'source_sha256':beautify.file_hash(source),'operation':'editorial','note_effects':note_effect_facts(modules,beautify.file_hash(source)),'note_display':note_display_facts(data),'available_note_scopes':[module+':'+scope for module,workflow_map in scopes.items() for scope in workflow_map],'modules':[
        {'id':module,'scopes':list(workflow_map),'nodes':[{'id':identity,'guid':node.get('Guid'),'scope':scope,'old':node.get('DisplayName'),
         'engine_sha256':fingerprint(node.find('Component/Engine')),'builtin_hint':types.get(node.get('VendorGuid')),
         'name_assessment':name_assessment(node,scopes[module][scope],modules[module],types),
         'visible_rename_blocker':node.get('GenerateNodeTitle')!='false' or bool(beautify.raw_inherited_context(node)) or origins[module,identity] in ('external','unresolved'),'reserved_archive':node.get('DisplayName')=='__Archive',
         'rename_policy':rename_policy(node,origin=origins[module,identity])} for identity,(scope,node) in nodes[module].items()],
         'notes':[provenance(scope,note) for scope,note in notes[module].values()]} for module,workflow_map in scopes.items()],
         'meaning':'Builtin hints describe type only; semantic names/documentation require scenario evidence.'}
    if details:result['dossier']=detailed_dossier(scopes)
    return result


def name_assessment(node, workflow, root, types):
    def normalized(label):
        return ' '.join(re.sub(r'\s*\((?:Импорт|Экспорт)\)\s*$','',label or '',flags=re.I).split()).casefold()
    hints=[];builtin=types.get(node.get('VendorGuid'))
    if builtin:hints.append({'source':'builtin_snapshot','label':builtin,'normalization':'whitespace and official Import/Export suffix only'})
    component=node.find('Component');reference=component.get('ReferencedVendorGuid') if component is not None else None
    for item in root.findall('.//Vendors/Item'):
        declaration=item.find('Vendor')
        if declaration is not None and reference and declaration.get('DerivedComponentVendorGuid')==reference:
            label=declaration.get('DisplayName') or item.get('DisplayName') or declaration.get('Name') or item.get('Name')
            if label:hints.append({'source':'local_vendor_declaration','label':label,'normalization':'exact label/whitespace'})
    label=node.get('DisplayName') or ''
    default=bool(label and any(normalized(label)==normalized(hint['label']) for hint in hints))
    duplicates=[other.get('Guid') for other in workflow.findall('Nodes/Item') if other is not node and normalized(other.get('DisplayName'))==normalized(label)] if label else []
    engine=node.find('Component/Engine');is_reference=engine is not None and 'reference' in engine.get(beautify.XSI_TYPE,'').lower()
    presentation=[]
    if label!=' '.join(label.split()):presentation.append('uneven_whitespace_review')
    words=re.findall(r'[A-Za-zА-Яа-яЁё]+',label)
    file_or_field=bool(re.search(r'[\\/]|\.[A-Za-z0-9]{2,5}\b|\w_\w',label))
    if not file_or_field and len(words)>1 and all(word.isupper() for word in words) and any(len(word)>3 for word in words):presentation.append('all_caps_phrase_review')
    if not file_or_field and re.search(r'\b[а-яё][А-Яа-яЁё]*[А-ЯЁ][А-Яа-яЁё]*\b',label):presentation.append('mixed_cyrillic_case_review')
    return {'case':'system_default' if default else 'custom_semantic_review','label_provenance':hints,
            'advisory':'Assess parameters/graph; retain a good custom label. No automatic badness or length score.',
            'same_workflow_duplicates':duplicates,'duplicate_reference_exception':bool(duplicates and is_reference),
            'presentation_readability':{'advisories':presentation,'independent_of_semantic_quality':True,'automatic_case_conversion':False,
                                       'preserve_acronyms_files_fields_brands':True},
            'automatic_rename':False}


_NOTE_LINE_ENDING = re.compile(r'(\r\n|\r|\n)')
_NOTE_FENCE = re.compile(r'^ {0,3}(`{3,}|~{3,})(.*)$')


def _next_note_fence(line, current):
    marker = _NOTE_FENCE.match(line)
    if current:
        if marker and marker[1][0]==current[0] and len(marker[1])>=len(current) and not marker[2].strip():
            return None
        return current
    if marker and (marker[1][0]!='`' or '`' not in marker[2]):
        return marker[1]
    return None


def append_author_quote(markdown, literal):
    """Append the source fragment with one quote prefix per physical line."""
    if not literal:
        return markdown
    fence = None
    for line in _NOTE_LINE_ENDING.split(markdown)[::2]:
        fence = _next_note_fence(line, fence)
    if fence:
        raise ValueError('Author quote requires a closed top-level code fence')
    separator = '' if markdown.endswith('\n\n') else '\n' if markdown.endswith('\n') else '\n\n'
    return markdown + separator + '> ' + _NOTE_LINE_ENDING.sub(r'\1> ', literal)


def _author_quote_blocks(text, literals):
    """Recognize complete quote blocks by exact source text, including line endings."""
    parts = _NOTE_LINE_ENDING.split(text)
    lines = parts[::2]
    endings = parts[1::2] + ['']
    sources = set(literals)
    offsets = [0]
    for line, ending in zip(lines, endings):
        offsets.append(offsets[-1] + len(line) + len(ending))
    start = 0
    fence = None
    while start < len(lines):
        next_fence = _next_note_fence(lines[start], fence)
        if fence or next_fence or not lines[start].startswith('> '):
            fence = next_fence
            start += 1
            continue
        end = start + 1
        while end < len(lines) and lines[end].startswith('> '):
            end += 1
        literal = ''.join(lines[i][2:] + (endings[i] if i < end-1 else '') for i in range(start, end))
        if literal in sources:
            yield literal, range(start, end), (offsets[start]+2, offsets[end]-len(endings[end-1]))
        start = end


def require_note_markdown(text, *, author_quote_lines=()):
    # Enforce the small heading policy, not a complete Markdown grammar.
    fence=None;quoted_fence=None;heading_found=False;previous=None
    for index,line in enumerate(_NOTE_LINE_ENDING.split(text)[::2]):
        trusted_quote=index in author_quote_lines and fence is None
        if not trusted_quote:quoted_fence=None
        current_fence=quoted_fence if trusted_quote else fence
        next_fence=_next_note_fence(line[2:] if trusted_quote else line,current_fence)
        if trusted_quote:quoted_fence=next_fence
        else:fence=next_fence
        if current_fence or next_fence:
            previous=None
            continue
        if re.search(r'<\s*h[1-6](?:\s|>)',line,re.I):raise ValueError('Markdown notes do not support HTML headings')
        if trusted_quote:
            previous=None
            continue
        if re.match(r'^[ \t]+#{1,6}(?:[ \t]+|$)',line):raise ValueError('Markdown note headings must start without indentation')
        if re.match(r'^ {0,3}(?:>[ \t]*|(?:[-+*]|\d+[.)])[ \t]+)+(?:#{1,6})(?:[ \t]+|$)',line):raise ValueError('Markdown note headings must be top-level, outside lists and blockquotes')
        if re.match(r'^ {0,3}(?:>[ \t]*|(?:[-+*]|\d+[.)])[ \t]+)+(?:=+|-+)[ \t]*$',line):raise ValueError('Markdown Setext underline forms are forbidden in lists and blockquotes')
        heading=re.match(r'^(#{1,6})(?:[ \t]+(.*)|[ \t]*)$',line)
        if heading:
            title=re.sub(r'(?:[ \t]+|^)#+[ \t]*$','',heading[2] or '').strip()
            if len(heading[1])<4 or not title:raise ValueError('Markdown notes require nonempty ####–###### headings; large headings are forbidden')
            heading_found=True;previous=None
            continue
        if previous and re.match(r'^ {0,3}(?:=+|-+)[ \t]*$',line):raise ValueError('Markdown Setext headings are forbidden in notes')
        previous=line.strip() or None
    if not heading_found:raise ValueError('Markdown notes require a nonempty ####–###### heading outside fenced code')


def require_editable_context(element):
    if beautify.raw_inherited_context(element):raise ValueError('Raw inherited editorial context is read-only')


def validate(source, plan, *, _authenticated_audit=None, _authenticated_review=None):
    state=catalog(source)
    return _validate_content(source,plan,catalog_state=state,
        expected_coverage={module:set(flows) for module,flows in state[3].items()},
        _authenticated_audit=_authenticated_audit,_authenticated_review=_authenticated_review)


def _validate_content(source, plan, *, catalog_state, expected_coverage, _authenticated_audit=None, _authenticated_review=None, _forecast=False):
    beautify.exact_keys(plan,['version','operation','source_sha256','modules','note_policy','layout','title_mode','note_presentation','regular_layout'],['version','operation','source_sha256','modules'])
    if 'title_mode' in plan and plan['title_mode']!='manual':raise ValueError('Unknown title_mode')
    if 'note_presentation' in plan and (plan['note_presentation'] != 'compact' or 'layout' in plan
                                       or plan.get('note_policy') != 'renew-all'):
        raise ValueError('Compact note_presentation requires a regular full note renewal')
    if 'regular_layout' in plan and (plan['regular_layout'] != 'compact' or 'layout' in plan):
        raise ValueError('Compact regular layout is only available without an adaptive profile')
    if 'layout' in plan:
        import adaptive_layout
        adaptive_layout.require_profile(plan['layout'])
    if 'note_policy' in plan and (type(plan['note_policy']) is not str or plan['note_policy']!='renew-all'):raise ValueError('Invalid private note_policy')
    if type(plan['version']) is not int or plan['version']!=1 or plan['operation']!='editorial':raise ValueError('Separate editorial version1 plan required')
    if plan['source_sha256']!=beautify.file_hash(source):raise ValueError('Stale source_sha256')
    infos,data,modules,scopes,nodes,notes=catalog_state
    origins=component_origins(source,modules,data)
    if not isinstance(plan['modules'],list) or not plan['modules']:raise ValueError('Explicit module selection required')
    seen=set();selections=[];fresh_guids=set()
    source_guids={note.get('Guid') for module_notes in notes.values() for _,note in module_notes.values()}
    for selection in plan['modules']:
        beautify.exact_keys(selection,['id','renames','notes','layouts','coverage'],['id','renames','notes','layouts','coverage'])
        module=selection['id']
        if not isinstance(module,str) or module not in modules or module in seen:raise ValueError('Unknown/duplicate module')
        seen.add(module)
        if not all(isinstance(selection[key],list) for key in ('renames','notes','layouts','coverage')):raise ValueError('Editorial operations must be lists')
        layouts=selection['layouts']
        if not all(isinstance(scope,str) and scope in scopes[module] for scope in layouts) or len(set(layouts))!=len(layouts):raise ValueError('Unknown/duplicate layout scope')
        for scope in layouts:
            workflow=scopes[module][scope];require_editable_context(workflow)
            # Layout changes direct positions, never a separate child's payload.
            for container in ('Nodes','ServiceNodes','Annotations'):
                for item in workflow.findall(container+'/Item'):require_editable_context(item)
        renamed=set();consumed=set();destinations=set();operations=[]
        for row in selection['renames']:
            beautify.exact_keys(row,['id','old','new','engine_sha256','basis'],['id','old','new','engine_sha256','basis'])
            identity=row['id']
            if not isinstance(identity,str) or identity not in nodes[module] or identity in renamed:raise ValueError('Unknown/duplicate rename')
            scope,node=nodes[module][identity]
            policy=rename_policy(node,origin=origins[module,identity],title_mode=plan.get('title_mode'))
            if policy['inherited_context']:raise ValueError(rename_policy_error(policy))
            if node.get('DisplayName')!=row['old'] or fingerprint(node.find('Component/Engine'))!=row['engine_sha256']:raise ValueError('Stale label/engine provenance')
            if policy['blockers']:raise ValueError(rename_policy_error(policy))
            if not isinstance(row['new'],str) or not row['new'].strip() or len(row['new'])>1024 or not isinstance(row['basis'],str) or not row['basis'].strip():raise ValueError('Semantic name and basis required')
            if scope not in layouts:raise ValueError('Renamed caption requires declared layout scope')
            renamed.add(identity)
        for row in selection['notes']:
            beautify.exact_keys(row,['action','scope','id','old_sha256','before_text','text','size','style','provenance','preserve_text','sources'],['action','scope','id','text','size','provenance'])
            action=row['action'];scope=row['scope'];guid=row['id']
            if action not in ('add','update','merge','replace') or not isinstance(scope,str) or scope not in scopes[module]:raise ValueError('Unknown note action/scope')
            require_editable_context(scopes[module][scope])
            if not isinstance(guid,str) or not guid or '/' in guid:raise ValueError('Invalid note GUID')
            identity=beautify.scoped(scope,guid)
            if identity in destinations or scope not in layouts:raise ValueError('Conflicting note/declaration requires layout scope')
            if not isinstance(row['text'],str) or len(row['text'])>65536:raise ValueError('Invalid note text')
            if plan.get('note_policy')=='renew-all':
                if action not in ('add','replace') or not row['text'].strip():raise ValueError('Full note renewal requires nonempty add/replace results')
                if guid in source_guids or guid in fresh_guids:raise ValueError('Full note renewal requires globally fresh unique GUIDs')
                fresh_guids.add(guid)
            beautify.exact_keys(row['size'],['width','height'],['width','height'])
            for value in row['size'].values():
                if type(value) not in (int,float) or not math.isfinite(value) or not 0<value<=beautify.MAX_COORD:raise ValueError('Invalid note dimensions')
            style=row.get('style','4')
            if style not in [str(i) for i in range(7)]:raise ValueError('Unsupported note style')
            source_ids=[];author_quote_lines=()
            if action=='add':
                if identity in notes[module] or row['provenance'] or any(key in row for key in ('sources','old_sha256','before_text','preserve_text')):raise ValueError('New note has conflicting provenance/identity')
            else:
                source_ids=row.get('sources',[identity])
                if not isinstance(source_ids,list) or not source_ids or not all(isinstance(key,str) for key in source_ids) or len(set(source_ids))!=len(source_ids):raise ValueError('Invalid merge source set')
                if action=='update' and source_ids!=[identity]:raise ValueError('Update cannot consume other notes')
                if action=='replace':
                    if 'sources' not in row or identity in notes[module] or any(key in row for key in ('old_sha256','before_text')):raise ValueError('Replacement requires a new GUID and exact source set')
                elif identity not in source_ids:raise ValueError('Merge must keep one original note identity')
                if any(key not in notes[module] or notes[module][key][0]!=scope or key in consumed for key in source_ids):raise ValueError('Unknown/conflicting/cross-scope note provenance')
                for key in source_ids:require_editable_context(notes[module][key][1])
                if action!='replace':
                    original=notes[module][identity][1]
                    if row.get('old_sha256')!=fingerprint(original) or row.get('before_text')!=original.get('Text',''):raise ValueError('Stale note fingerprint/text')
                expected=[provenance(scope,notes[module][key][1]) for key in source_ids]
                if row['provenance']!=expected:raise ValueError('Full source-note provenance does not match')
                if type(row.get('preserve_text')) is not bool:raise ValueError('Explicit preservation policy required')
                if row['preserve_text']:
                    literals=[notes[module][key][1].get('Text','') for key in source_ids]
                    author_quote_lines=set();quoted=set()
                    for literal,lines,_ in _author_quote_blocks(row['text'],literals):
                        quoted.add(literal)
                        author_quote_lines.update(lines)
                    compact=(plan.get('note_presentation')=='compact' or
                             plan.get('layout',{}).get('presentation')=='compact')
                    if any(literal and literal not in quoted and (compact or literal not in row['text']) for literal in literals):
                        raise ValueError('Author text must remain verbatim')
                consumed.update(source_ids)
            if plan.get('note_policy')=='renew-all' or _forecast:
                require_note_markdown(row['text'],author_quote_lines=author_quote_lines)
            destinations.add(identity);operations.append({'row':row,'identity':identity,'sources':source_ids})
        covered=set()
        for row in selection['coverage']:
            beautify.exact_keys(row,['scope','note','basis','evidence_nodes'],['scope','note','basis','evidence_nodes'])
            scope=row['scope'];identity=beautify.scoped(scope,row['note']) if isinstance(scope,str) and isinstance(row['note'],str) else None
            if not isinstance(scope,str) or scope not in scopes[module] or scope in covered or identity not in destinations:raise ValueError('Every actual scope needs one explicit documentation assignment')
            operation=next(op for op in operations if op['identity']==identity)
            if not operation['row']['text'].strip() or not isinstance(row['basis'],str) or not row['basis'].strip():raise ValueError('Decorative/empty notes do not cover a scope')
            if not isinstance(row['evidence_nodes'],list) or not row['evidence_nodes'] or not all(isinstance(key,str) and key in nodes[module] for key in row['evidence_nodes']):raise ValueError('Documentation needs actual scenario evidence')
            covered.add(scope)
        if operations and covered!=expected_coverage[module]:raise ValueError('Documentation coverage must include root and every actual WorkFlow')
        if not operations and selection['coverage']:raise ValueError('Coverage cannot enable notes implicitly')
        if operations and plan.get('note_policy')=='renew-all' and consumed!=set(notes[module]):raise ValueError('Full note renewal must consume every original note, including blank frames')
        selections.append({'module':module,'renames':selection['renames'],'operations':operations,'layouts':layouts,'coverage':selection['coverage']})
    required=any(op['row']['action']=='replace' or (op['sources'] and not op['row']['preserve_text']) for s in selections for op in s['operations'])
    setting=markdown_setting(data) if plan.get('note_policy')=='renew-all' and any(s['operations'] for s in selections) else None
    if 'note_presentation' in plan and setting is None:
        raise ValueError('Compact note_presentation requires written Markdown notes')
    state={'infos':infos,'data':data,'modules':modules,'scopes':scopes,'nodes':nodes,'notes':notes,'selections':selections,'requires_destructive_note_rework':required,
            'title_mode':plan.get('title_mode'),'component_origins':origins,
            'markdown_setting':setting,'package_setting_changes':setting['changes'] if setting else []}
    state['source_identifier_audit']=_authenticated_audit if _authenticated_audit is not None else _source_identifier_audit(state,plan['source_sha256'])
    if _authenticated_review is not None:
        plan_sha=hashlib.sha256(json.dumps(plan,ensure_ascii=False,sort_keys=True,separators=(',',':')).encode('utf8')).hexdigest()
        if (_authenticated_review.get('source_sha256')!=plan['source_sha256'] or
                _authenticated_review.get('plan_sha256')!=plan_sha):
            raise ValueError('Source evidence review identity mismatch')
        state['source_evidence_review']=_authenticated_review
    else:state['source_evidence_review']=_source_evidence_review(state,plan['source_sha256'],plan)
    return state


def _source_identifier_audit(state, source_sha256, *, max_records=200, max_source_refs=8):
    """Advisory lexical audit of an authenticated validate() state, before mutation.

    The caller must authenticate provenance first. Declarations are observations,
    not semantic or native proof. Limits bound returned evidence, not the scan.
    No source or plan element is modified; author fragments remain intact.
    """
    if any(type(n) is not int or n < 0 for n in (max_records, max_source_refs)):
        raise ValueError('Audit limits must be nonnegative integers')
    selected = {s['module'] for s in state['selections']}
    index = {}
    for module in sorted(selected):
        workflows = state['scopes'][module]
        omitted = set(workflows.values())
        for scope, workflow in workflows.items():
            for node in workflow.findall('Nodes/Item') + workflow.findall('ServiceNodes/Item'):
                guid = node.get('Guid') or node.get('__baseGuid')
                identity = beautify.scoped(scope, guid) if guid else None
                component = node.find('Component')
                if component is None:continue
                stack = [(component, 'Component', None)]
                while stack:
                    element, path, parent_tag = stack.pop()
                    if element in omitted or not isinstance(element.tag, str):continue
                    if element.tag in ('Annotations', 'Annotation', 'Provenance', 'Comment', 'Comments'):continue
                    if element is not component:
                        for attribute in ('Name', 'InputColumnInfoName', 'DisplayName'):
                            if attribute == 'DisplayName' and not (element.tag == 'Item' and parent_tag == 'ColumnDefs'):continue
                            value = element.get(attribute)
                            if value is not None:
                                index.setdefault(value, []).append({'module': module, 'scope': scope,
                                    'node': identity, 'xml_path': path, 'attribute': attribute})
                    counts = {}; children = []
                    for child in element:
                        if not isinstance(child.tag, str):continue
                        if element is component and child.tag not in ('Engine', 'InputSockets', 'OutputSockets'):continue
                        counts[child.tag] = counts.get(child.tag, 0) + 1
                        children.append((child, path + '/' + child.tag + '[' + str(counts[child.tag]) + ']', element.tag))
                    stack.extend(reversed(children))
    folded_index = {}
    for value, refs in index.items():
        folded_index.setdefault(value.casefold(), []).append((value, refs))
    counts = dict.fromkeys(('mentions', 'declared_in_context', 'declared_elsewhere',
                            'unobserved_in_scan', 'unchecked', 'source_author_verbatim',
                            'excluded_plain_justification_candidates', 'source_label_nodes_total',
                            'source_label_nodes_overridden', 'source_label_nodes_missing_display_name',
                            'source_label_nodes_unaddressable', 'retained_source_labels_scanned'), 0)
    buckets = {key: [] for key in ('context_casefold', 'inline_unobserved_in_scan',
        'inline_declared_elsewhere', 'plain_unobserved_in_scan', 'plain_declared_elsewhere', 'declared_in_context')}
    omitted_refs = omitted_candidates = omitted_candidate_refs = 0
    tokens = re.compile(r'(?m:^[ \t]{0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]{0,3}\1[^\n]*(?:\n|$)|\Z))|(?P<ticks>`+)(?P<body>[^`\n]+)(?P=ticks)')
    def scan(text, pointer, module, context, author=(), *, plain_source_counterpart_only=False, source_location=None):
        nonlocal omitted_refs, omitted_candidates, omitted_candidate_refs
        author_ranges = [span for _,_,span in _author_quote_blocks(text,author)] if author else []
        for fragment in author:
            start = 0
            while fragment:
                start = text.find(fragment, start)
                if start < 0:break
                author_ranges.append((start, start + len(fragment)));start += len(fragment)

        def record(value, start, end, syntax, preserved=False):
            nonlocal omitted_refs, omitted_candidates, omitted_candidate_refs
            counts['mentions'] += 1
            refs = index.get(value, [])
            local = [r for r in refs if r['module'] == module and r['node'] in context]
            status = 'declared_in_context' if local else ('declared_elsewhere' if refs else 'unobserved_in_scan')
            counts[status] += 1
            if preserved:counts['source_author_verbatim'] += 1
            evidence = local or refs
            lost = max(0, len(evidence) - max_source_refs);omitted_refs += lost
            candidates = folded_index.get(value.casefold(), []) if not refs else []
            priority = any(r['module'] == module and r['node'] in context for _, rs in candidates for r in rs)
            hints = []
            candidate_lost = max(0, len(candidates) - max_source_refs)
            omitted_candidates += candidate_lost
            for i, (spelling, source_refs) in enumerate(candidates):
                lost_refs = max(0, len(source_refs) - max_source_refs) if i < max_source_refs else len(source_refs)
                omitted_candidate_refs += lost_refs
                if i < max_source_refs:
                    hints.append({'identifier': spelling, 'source_refs': source_refs[:max_source_refs],
                                  'source_refs_total': len(source_refs), 'omitted_source_refs': lost_refs})
            tier = ('context_casefold' if priority else 'declared_in_context' if status == 'declared_in_context'
                    else ('inline_' if syntax == 'explicit_inline' else 'plain_') + status)
            bucket = buckets[tier]
            if len(bucket) < max_records:
                bucket.append({'identifier': value, 'status': status, 'requires_model_review': status != 'declared_in_context',
                    'origin': 'authenticated_source_retained_label' if source_location is not None else 'authenticated_source_author_verbatim' if preserved else 'generated',
                    **({'source_location': source_location} if source_location is not None else {'plan_pointer': pointer}),
                    'syntax': syntax, 'start': start, 'end': end,
                    'source_refs': evidence[:max_source_refs], 'source_refs_total': len(evidence), 'omitted_source_refs': lost,
                    'casefold_candidates': hints, 'casefold_candidates_total': len(candidates),
                    'omitted_casefold_candidates': candidate_lost,
                    'casefold_evidence': 'uncertain_lexical_hint_only'})

        masked = list(text)
        for match in tokens.finditer(text):
            masked[match.start():match.end()] = ' ' * (match.end() - match.start())
            value = match.group('body')
            if value is None or not value or not (value[0].isalpha() or value[0] == '_') or not all(c.isalpha() or c.isdigit() or c == '_' for c in value):
                counts['unchecked'] += 1;continue
            preserved = any(a <= match.start() and match.end() <= b for a, b in author_ranges)
            record(value, match.start('body'), match.end('body'), 'explicit_inline', preserved)
        for a, b in author_ranges:
            masked[a:b] = ' ' * (b - a)
        plain = ''.join(masked)
        # Classify each whitespace segment once, then advance monotonically with tokens.
        path_segments = [(m.start(), m.end()) for m in re.finditer(r'\S+', plain)
                         if '/' in m.group() or '\\' in m.group()]
        path_index = 0
        # Consume combining marks with their token, so invalid sequences cannot leak fragments.
        import unicodedata
        def token_char(c):
            return c.isalnum() or c == '_' or unicodedata.category(c).startswith('M')
        start = 0
        while start < len(plain):
            if not token_char(plain[start]):
                start += 1;continue
            end = start + 1
            while end < len(plain) and token_char(plain[end]):end += 1
            value = plain[start:end]
            while path_index < len(path_segments) and path_segments[path_index][1] <= start:
                path_index += 1
            path = path_index < len(path_segments) and path_segments[path_index][0] <= start
            simple = (value[0].isalpha() or value[0] == '_') and all(c.isalpha() or c.isdigit() or c == '_' for c in value)
            structured = ('_' in value or any(c.isdigit() for c in value)
                          or any(a.islower() and b.isupper() for a, b in zip(value, value[1:]))
                          or any(a.isupper() and b.isupper() and c.islower() for a, b, c in zip(value, value[1:], value[2:])))
            if simple and any(c.isalpha() for c in value) and structured and not path:
                if plain_source_counterpart_only and value not in index and value.casefold() not in folded_index:
                    counts['excluded_plain_justification_candidates'] += 1
                else:
                    record(value, start, end, 'plain_structured_candidate')
            start = end
    for si, selection in enumerate(state['selections']):
        module = selection['module']; base = '/modules/' + str(si)
        for ri, row in enumerate(selection['renames']):
            for field in ('new', 'basis'):
                scan(row[field], base + '/renames/' + str(ri) + '/' + field, module, {row['id']},
                     plain_source_counterpart_only=field == 'basis')
        for ni, operation in enumerate(selection['operations']):
            row = operation['row']
            context = {n for c in selection['coverage'] if c['scope'] == row['scope'] and c['note'] == row['id'] for n in c['evidence_nodes']}
            scan(row['text'], base + '/notes/' + str(ni) + '/text', module, context,
                 [p['text'] for p in row.get('provenance', [])])
        for ci, row in enumerate(selection['coverage']):
            scan(row['basis'], base + '/coverage/' + str(ci) + '/basis', module, set(row['evidence_nodes']),
                 plain_source_counterpart_only=True)
    for module in sorted(selected):
        overridden={row['id'] for selection in state['selections'] if selection['module']==module for row in selection['renames']}
        for scope,workflow in state['scopes'][module].items():
            for node in workflow.findall('Nodes/Item')+workflow.findall('ServiceNodes/Item'):
                counts['source_label_nodes_total']+=1
                guid=node.get('Guid') or node.get('__baseGuid')
                identity=beautify.scoped(scope,guid) if guid else None
                if identity is not None and identity in overridden:
                    counts['source_label_nodes_overridden']+=1
                elif 'DisplayName' not in node.attrib:
                    counts['source_label_nodes_missing_display_name']+=1
                elif identity is None:
                    counts['source_label_nodes_unaddressable']+=1
                else:
                    counts['retained_source_labels_scanned']+=1
                    scan(node.get('DisplayName'),None,module,{identity},
                         source_location={'module':module,'scope':scope,'node':identity,'attribute':'DisplayName'})
    records = [record for bucket in buckets.values() for record in bucket][:max_records]
    omitted_records = counts['mentions'] - len(records)
    omitted_review_records = counts['unobserved_in_scan'] + counts['declared_elsewhere'] - sum(r['requires_model_review'] for r in records)
    return {'source_sha256': source_sha256, 'domain': 'selected_source_modules_own_component_declarations',
            'modules': sorted(selected), 'source_scan_complete': True, 'text_scan_complete': True,
            'scan_complete': not (omitted_records or omitted_refs or omitted_candidates or omitted_candidate_refs), 'semantic_correctness': 'unknown',
            'policy': {'inline': 'simple identifiers; complete inline and fenced spans masked from plain scan',
                       'plain': 'whole simple Unicode structured lexical candidates, not asserted fields',
                       'plain_justifications': 'rename and coverage basis require an exact or casefold source counterpart; other eligible occurrences counted as excluded_plain_justification_candidates',
                       'exclusions': ['ordinary prose', 'standalone acronyms', 'pure numbers', 'paths and URLs',
                                      'combining sequences', 'authenticated author text (plain only)'],
                       'source_labels': 'explicit Nodes/ServiceNodes DisplayName in every declared title mode; planned new overrides retained old; Guid or __baseGuid required; empty labels scanned; native/effective titles unknown; label text is not declaration evidence',
                       'casefold': 'bounded uncertain source spelling hints; no normalization or correction'},
            'offset_unit': 'unicode_code_points', 'counts': counts, 'records': records,
            'omitted_records': omitted_records, 'omitted_source_refs': omitted_refs,
            'omitted_review_records': omitted_review_records,
            'omitted_casefold_candidates': omitted_candidates,
            'omitted_casefold_source_refs': omitted_candidate_refs,
            'limits': {'max_records': max_records, 'max_source_refs': max_source_refs}}


def note_effect_facts(roots, source_sha256, selected_modules=None, note_scopes=None, intent=None):
    """Project public renewal effects and technical opt-in without granting write authority."""
    modules=sorted(roots if selected_modules is None else selected_modules)
    touched={selector.partition(':')[0] for selector in note_scopes or []}
    active=modules if intent is None else [module for module in modules if intent=='notes' and module in touched]
    inventory=[]
    for module in modules:
        for scope,workflow in beautify.workflows(roots[module]).items():
            notes=workflow.findall('Annotations/Item')
            inventory.append({'selector':module+':'+scope,'source_note_count':len(notes),
                'blank_note_count':sum(not note.get('Text','').strip() for note in notes)})
    required=[row for row in inventory if row['selector'].partition(':')[0] in active]
    count=sum(row['source_note_count'] for row in required)
    return {'source_sha256':source_sha256,'intent':intent or 'not_selected',
        'policy_if_notes_selected':'renew-all','source_note_count':sum(row['source_note_count'] for row in inventory),
        'scope_inventory':inventory,'affected_source_note_count':count,
        'effect_applicability':'conditional_on_notes_intent' if intent is None else 'selected_notes' if intent=='notes' else 'not_applicable',
        'required_coverage_scopes':[row['selector'] for row in required],'required_coverage_scope_count':len(required),
        'all_source_notes_in_affected_modules_consumed':bool(active),
        'fresh_note_guids_required':bool(active),'preserve_old_note_objects_supported':not bool(active),
        'replacement_consent_required':False,
        'consent_flag':'--allow-destructive-note-rework' if count else None,
        'requires_apply_flag':bool(count),'apply_flag':'--allow-destructive-note-rework' if count else None,
        'approval_policy':'single-approved-plan',
        'verbatim_text_preservation':{'supported':True,'requires':'replace with preserve_text:true and exact full source provenance; verifier checks every original text verbatim'},
        'planning_requirement':'For notes, include object renewal (including blank frames), full scope coverage, text policy and Markdown display effects in the one concrete plan before begin. An explicit old-object/GUID preservation demand requires a supported scope choice; do not promise both.',
        'write_authority':False}


def markdown_format(metadata):
    version = metadata.get('ApplicationVersion') if metadata is not None and metadata.tag == 'PackageInfo' else None
    match = re.fullmatch(r'([0-9]{1,5})\.([0-9]{1,5})(?:\.[0-9]{1,5}){0,2}', version or '')
    status = 'format_unknown'
    if match:
        status = 'legacy_conversion' if tuple(map(int, match.groups())) < (7, 3) else 'requires_native_check'
    return {'application_version': version, 'status': status, 'native_verified': False}


def note_display_facts(data):
    """Read-only package metadata and the limits of file-level proof."""
    metadata = beautify.parse_xml(data['PackageInfo.xml']) if 'PackageInfo.xml' in data else None
    compatibility = {'format_compatibility': markdown_format(metadata)}
    if metadata is None:
        return {'state':'unavailable','before':None,'required_after':'true','change_required':'unknown',
                'package_setting_changes':'unknown',**compatibility}
    before=metadata.get('MarkdownEnabled')
    state='absent' if before is None else before if before in ('false','true') else 'unknown'
    try:setting=markdown_setting(data)
    except ValueError:return {'state':state,'before':before,'required_after':'true','change_required':'unknown',
                              'package_setting_changes':'unknown',**compatibility}
    return {'state':state,'before':before,'required_after':'true','change_required':setting['changed'],
            'package_setting_changes':setting['changes'],**compatibility,
            'requires':'Disclose the package-wide Markdown display effect in the single plan; no second approval after the plan.'}


def markdown_setting(data):
    # Markdown rendering is package-wide, even when notes target one module.
    if 'PackageInfo.xml' not in data or 'PackageIndex.xml' not in data:raise ValueError('Markdown notes require PackageInfo.xml and PackageIndex.xml')
    metadata=beautify.parse_xml(data['PackageInfo.xml']);index=beautify.parse_xml(data['PackageIndex.xml'])
    if metadata.tag!='PackageInfo' or index.tag!='PackageIndex':raise ValueError('Invalid Markdown package metadata root')
    before=metadata.get('MarkdownEnabled')
    if before not in (None,'false','true'):raise ValueError('Unknown MarkdownEnabled value')
    declarations=index.findall('PackageInfo')
    if len(declarations)!=1 or declarations[0].get('XMLFile','').replace('\\','/').lstrip('/')!='PackageInfo.xml':raise ValueError('Missing/ambiguous PackageInfo index declaration')
    declaration=declarations[0]
    if 'BinFile' in declaration.attrib:
        if declaration.get('BinFile').replace('\\','/').lstrip('/')!='PackageInfo.bin' or 'PackageInfo.bin' not in data:raise ValueError('Unknown/missing PackageInfo cache')
    for element in index.iter():
        if element is declaration:continue
        if element.get('XMLFile','').replace('\\','/').lstrip('/')=='PackageInfo.xml' or element.get('BinFile','').replace('\\','/').lstrip('/')=='PackageInfo.bin':raise ValueError('Unknown PackageInfo cache/index alias')
    affected=['PackageInfo.xml']+(['PackageInfo.bin'] if 'PackageInfo.bin' in data else [])+(['PackageIndex.xml'] if 'BinFile' in declaration.attrib else [])
    return {'root':metadata,'before':before,'changed':before!='true',
            'changes':[{'setting':'MarkdownEnabled','scope':'package','before':before,'after':'true','affected_files':affected}] if before!='true' else []}


def note_result(row, original=None):
    note=copy.deepcopy(original) if original is not None else beautify.etree.Element('Item',Guid=row['id'],StyleNum=row.get('style','4'))
    note.set('Text',row['text'])
    if 'style' in row:note.set('StyleNum',row['style'])
    pos=note if original is not None and beautify.position_element(original) is original else beautify.position_element(note,create=True)
    pos.set('Width',str(row['size']['width']));pos.set('Height',str(row['size']['height']))
    return note


def layout_scope(wf, context=None, common_note=None, profile=None, *, compact_regular=False):
    layered_layout.arrange(wf, context=context, common_note=common_note, profile=profile, compact_regular=compact_regular)



def size_notes(plan, metrics=None, *, source=None, by_scope=False, _score_sink=None):
    """Read-only explicit sizing before bind; never resize during apply."""
    result = copy.deepcopy(plan); measurements = []
    if by_scope:
        return diagnose_note_scopes(result, metrics, source)
    if 'layout' in result:
        return adaptive_note_sizes(result, metrics, source, _score_sink=_score_sink)
    import text_geometry
    compact = result.get('note_presentation') == 'compact'
    if compact and metrics is not None:
        raise ValueError('Compact note_presentation requires the default Markdown estimate')
    metrics=quality.text_model(metrics)
    advance=lambda text:quality.note_measure(text,metrics)
    wrapped=quality.preview_lines(metrics)
    if not isinstance(result, dict) or not isinstance(result.get('modules'), list): raise ValueError('Note plan modules required')
    for module in result['modules']:
        for row in module.get('notes', []):
            text = row.get('text')
            if not isinstance(text, str) or len(text) > 65536: raise ValueError('Invalid note text for sizing')
            if not math.isfinite(advance(text)) or advance(text)<0:raise ValueError('Note estimate extents must be finite and nonnegative')
            candidates = []
            for width in range(128, 801, 32):
                if compact:
                    ink_width, ink_height = text_geometry.compact_note_extent(text, width)
                else:
                    box = quality.text_box(wrapped(text, width), metrics, 4)
                    ink_width = box[2] - min(0, box[0]); ink_height = box[3] - min(0, box[1])
                if ink_width+quality.NOTE_PADDING+quality.NOTE_SAFETY>width:continue
                height=layered_layout.snap(max(32,ink_height+quality.NOTE_PADDING+quality.NOTE_SAFETY))
                if height > beautify.MAX_COORD: continue
                candidates.append((max(width / 800, height / 320), width * height, width, height, ink_width, ink_height))
            if not candidates: raise ValueError('No bounded note size fits conservative text estimate with safety')
            _, _, width, height, ink_width, ink_height = min(candidates)
            row['size'] = {'width': width, 'height': height}
            measurements.append({'module': module.get('id'), 'scope': row.get('scope'), 'id': row.get('id'), 'size': dict(row['size']),
                                 'text_width': ink_width, 'text_height': ink_height, 'safety': 8, 'candidates': 22})
    estimate = 'compact Markdown wrapping and box estimate' if compact else 'shared conservative Unicode wrapping and box estimates'
    return {'plan': result, 'note_sizes': measurements, 'text_estimate_basis': estimate + '; 8px safety and upward grid rounding',
            'text_model':text_geometry.compact_note_descriptor() if compact else metrics.descriptor(),
            'text_estimate_available':True,'native_typography_exact':False}


class NoSafeNoteLayout(ValueError):
    def __init__(self, evaluated, rejections=()):
        super().__init__('No bounded source-aware note size vector fits safe geometry')
        self.evaluated = evaluated
        self.rejections = list(rejections)


def adaptive_note_sizes(plan, metrics, source, *, _score_sink=None):
    import adaptive_layout
    if source is None:raise ValueError('Adaptive note sizing requires the current source')
    adaptive_layout.require_profile(plan['layout'])
    if metrics is not None:metrics=quality.text_model(metrics)
    state=validate(source,plan if 'version' in plan else public_api.plan(plan,expected_operation='editorial'))
    apply_content(state)
    return _adaptive_note_sizes(plan, metrics, source, state, _score_sink=_score_sink)


def _adaptive_note_sizes(plan, metrics, source, state, selected_scope=None, geometry=None, *, _score_sink=None):
    import adaptive_layout
    import text_geometry
    compact = plan['layout'].get('presentation') == 'compact'
    compact_text = compact and metrics is None
    if metrics is None:metrics=quality.text_model()
    if geometry is None:geometry=layered_layout.geometry_context(state['modules'],state['data'])
    for selection in state['selections']:
        for row in selection['coverage']:geometry['common_notes'][state['scopes'][selection['module']][row['scope']]]=row['note'].rpartition('/')[2]
    rows=[(selection['id'],row) for selection in plan['modules'] for row in selection['notes']]
    if selected_scope is not None:rows=[(module,row) for module,row in rows if (module,row['scope'])==selected_scope]
    wrapped=quality.preview_lines(metrics,word_breaks=True);cache={};best=None;tested=0;prepared={}
    scopes=[(selection['module'],scope) for selection in state['selections'] for scope in selection['layouts']]
    if selected_scope is not None:scopes=[key for key in scopes if key==selected_scope]
    footprints={}
    for key in scopes:
        wf=state['scopes'][key[0]][key[1]];reserve=layered_layout.reservations(wf,geometry)
        lattice=layered_layout.lattice(wf,geometry,reserve)
        boxes={guid:layered_layout.node_geometry(node,context=geometry) for guid,node in lattice['nodes'].items()}
        footprints[key]=max((centre[0]+boxes[guid]['occupied'][0]+boxes[guid]['occupied'][2]-boxes[guid]['body'][0]-boxes[guid]['body'][2]/2-reserve['working_left']
                             for guid,centre in lattice['centres'].items()),default=224)
    options=[];targets=[]
    for module,row in rows:
        key=module,row['scope'];reserve=layered_layout.reservations(state['scopes'][module][row['scope']],geometry)
        available=max(128,layered_layout.nearest(plan['layout']['viewport']['width']-reserve['working_left']-16))
        if compact_text:
            available=min(available,768)
            target=layered_layout.snap(max(280,min(768,footprints[key])))
        else:
            extent=quality.note_measure(row['text'].replace('\n',' '),metrics)
            target=layered_layout.snap(min(max(160,extent+24),max(224,min(768,max(footprints[key],math.sqrt(extent*36))))))
        target=min(available,target);targets.append(target)
        options.append(list(dict.fromkeys((target,min(available,layered_layout.snap(target*1.5)),
                                           min(available,layered_layout.snap(max(160,target*.75))),available))))
    layouts={};seen=set();rejections=[]
    # Geometry uses each workflow's own bodies, captions, ports and notes;
    # descendant note extents do not contribute to its parent's footprint.
    # Only disjoint workflows with complete, unambiguous row ownership may be
    # recombined. A candidate always contains every changing note in that WF.
    scope_rows={key:[index for index,(module,row) in enumerate(rows) if (module,row['scope'])==key] for key in scopes}
    local_choices={key:{} for key in scopes}
    localizable=(len(set(scopes))==len(scopes) and
                 len({state['scopes'][module][scope] for module,scope in scopes})==len(scopes) and
                 sum(map(len,scope_rows.values()))==len(rows) and
                 all(len({rows[index][1]['id'] for index in indices})==len(indices) and
                     all(len(state['scopes'][key[0]][key[1]].xpath('./Annotations/Item[@Guid=$guid]',guid=rows[index][1]['id']))==1 for index in indices)
                     for key,indices in scope_rows.items()))
    def local_score(key, vector, measurement):
        indices=scope_rows[key]
        readability=sum(max(vector[index]['height']/320,vector[index]['width']/max(640,footprints[key]))+
                        abs(vector[index]['width']-targets[index])/max(128,targets[index])/4 for index in indices)
        prefix=(int(not measurement['fits_viewport']),int(measurement['strategy']!='top'),
                sum(measurement['overflow'].values()))
        area=sum(vector[index]['width']*vector[index]['height'] for index in indices)
        if compact:
            return (prefix[0],measurement['endpoint_order_inversions'],prefix[2],prefix[1],
                    measurement['right']*measurement['bottom'],readability,area)
        return (*prefix,readability,area)
    def evaluate(widths):
        nonlocal tested,best
        if tested>=32 or tuple(widths) in seen:return
        seen.add(tuple(widths));vector=[]
        for (module,row),width in zip(rows,widths):
            key=row['text'],width
            if key not in cache and compact_text:
                cache[key]=text_geometry.compact_note_extent(row['text'],width)
            elif key not in cache:
                box=quality.text_box(wrapped(row['text'],width),metrics,4)
                if not all(math.isfinite(value) for value in box):raise ValueError('Note ink metrics must be finite')
                cache[key]=box[2]-min(0,box[0]),box[3]-min(0,box[1])
            ink_width,ink_height=cache[key]
            height=layered_layout.snap(max(32,ink_height+quality.NOTE_PADDING+quality.NOTE_SAFETY))
            if ink_width+quality.NOTE_PADDING+quality.NOTE_SAFETY>width or height>beautify.MAX_COORD:return
            vector.append({'width':width,'height':height})
            position=beautify.position_element(beautify.find_guid(state['scopes'][module][row['scope']],'Annotations',row['id']))
            position.set('Width',str(width));position.set('Height',str(height))
        tested+=1;layout_metrics=[]
        for key in scopes:
            wf=state['scopes'][key[0]][key[1]]
            signature=key,tuple((note.get('Guid'),*beautify.geometry(beautify.position_element(note))[2:]) for note in wf.findall('Annotations/Item'))
            if signature not in layouts:
                try:
                    choice=adaptive_layout.plan(wf,plan['layout'],geometry,prepared=prepared.get(key))
                    prepared[key]=choice['_prepared'];layouts[signature]=choice['metrics']
                except adaptive_layout.NoSafeLayout as error:
                    prepared[key]=error.prepared;layouts[signature]=None
                    rejections.append({'module':key[0],'scope':key[1],'reason':str(error),'graph_blocked':error.graph_blocked})
            if layouts[signature] is None:return
            layout_metrics.append(layouts[signature])
            if localizable:
                local_choices[key][signature]=(local_score(key,vector,layouts[signature]),
                                               {index:dict(vector[index]) for index in scope_rows[key]},layouts[signature])
        if compact:
            scores=[local_score(key,vector,measurement) for key,measurement in zip(scopes,layout_metrics)]
            score=tuple(sum(parts) for parts in zip(*scores))
        else:
            readability=sum(max(size['height']/320,size['width']/max(640,footprints[module,row['scope']]))+
                            abs(size['width']-target)/max(128,target)/4 for (module,row),size,target in zip(rows,vector,targets))
            score=(sum(not row['fits_viewport'] for row in layout_metrics),sum(row['strategy']!='top' for row in layout_metrics),
                   sum(sum(row['overflow'].values()) for row in layout_metrics),readability,sum(size['width']*size['height'] for size in vector))
        if best is None or score<best[0]:best=score,vector,layout_metrics
    # Complete vectors first; then change one note at a time, retaining the
    # chosen sizes of unrelated scopes. Cached scope signatures avoid reruns.
    for number in range(4):evaluate([widths[min(number,len(widths)-1)] for widths in options])
    for number,widths in enumerate(options):
        for width in widths:
            if best is None:break
            vector=[size['width'] for size in best[1]];vector[number]=width;evaluate(vector)
    if best is None:raise NoSafeNoteLayout(tested,rejections)
    if localizable and all(local_choices.values()):
        vector=[dict(size) for size in best[1]];combined=[];scores=[]
        for key in scopes:
            # Signatures include fixed notes as well as changing notes. Stable
            # size ties do not depend on the order of rows or scope traversal.
            signature,choice=min(local_choices[key].items(),key=lambda item:(item[1][0],sorted(item[0][1])))
            score,sizes,measurement=choice
            for index,size in sizes.items():vector[index]=size
            scores.append(score);combined.append(measurement)
        score=tuple(sum(parts) for parts in zip(*scores))
        if score<best[0]:best=score,vector,combined
    measurements=[]
    for (module,row),size in zip(rows,best[1]):
        row['size']=size;ink=cache[row['text'],size['width']]
        measurements.append({'module':module,'scope':row['scope'],'id':row['id'],'size':dict(size),
                             'text_width':ink[0],'text_height':ink[1],'safety':8,'candidates':tested})
    if _score_sink is not None:_score_sink.append(best[0])
    return {'plan':plan,'note_sizes':measurements,'layout_evaluations':best[2],'width_bundle_count':tested,
            'width_bundle_limit':32,'estimate_evaluation_count':len(cache),
            'text_estimate_basis':('compact Markdown wrapping and box estimate' if compact_text else 'cached conservative Unicode wrapping/box')+'; complete source-aware width vectors',
            'source_sha256':beautify.file_hash(source),'text_model':text_geometry.compact_note_descriptor() if compact_text else metrics.descriptor(),
            'text_estimate_available':True,'native_typography_exact':False}


def diagnose_note_scopes(plan, metrics, source):
    """Size a full renewal once, retaining successes after a local bounded failure.

    The returned content plan is complete and source-bound. Adaptive geometry
    is a separate, newly bound stage after its note dimensions are installed.
    """
    import adaptive_layout
    if source is None or 'layout' not in plan:raise ValueError('Per-scope sizing requires source and adaptive layout')
    adaptive_layout.require_profile(plan['layout'])
    source_sha = beautify.file_hash(source)
    compiled = plan if 'version' in plan else public_api.plan(plan, expected_operation='editorial')
    state = validate(source, compiled)
    apply_content(state)
    # Scope trials only change note dimensions; keep post-content identity proofs
    # local to this invocation, while width/layout candidate caches stay local.
    geometry = layered_layout.geometry_context(state['modules'],state['data'])
    regular = copy.deepcopy(plan); regular.pop('layout')
    if (metrics is None and plan['layout'].get('presentation') == 'compact'
            and compiled.get('note_policy') == 'renew-all'
            and any(selection['operations'] for selection in state['selections'])):
        regular['note_presentation'] = 'compact'
        regular['regular_layout'] = 'compact'
    else:
        metrics = quality.text_model(metrics)
    # The compact Markdown estimate also applies when the geometry is regular.
    regular_sizing = size_notes(regular, metrics=metrics, source=source)
    content = regular_sizing['plan']
    destinations = {(selection['id'], row['scope'], row['id']): row for selection in content['modules'] for row in selection['notes']}
    rows = []; ready = []; rejected = []
    for selection in state['selections']:
        for scope in selection['layouts']:
            key = (selection['module'], scope)
            try:
                sized = _adaptive_note_sizes(copy.deepcopy(plan), metrics, source, state, selected_scope=key, geometry=geometry)
            except NoSafeNoteLayout as error:
                rejected.append(list(key))
                rows.append({'module':key[0], 'scope':key[1], 'status':'rejected', 'reason':str(error),
                             'width_bundle_count':error.evaluated, 'width_bundle_limit':32,'layout_rejections':error.rejections})
            else:
                ready.append(list(key))
                for note in sized['note_sizes']:destinations[note['module'], note['scope'], note['id']]['size'] = note['size']
                rows.append({'module':key[0], 'scope':key[1], 'status':'adaptive_ready',
                             'note_sizes':sized['note_sizes'], 'layout_evaluations':sized['layout_evaluations'],
                             'width_bundle_count':sized['width_bundle_count'], 'width_bundle_limit':32})
    if beautify.file_hash(source) != source_sha:raise ValueError('Stale source during per-scope sizing')
    validate(source, content if 'version' in content else public_api.plan(content, expected_operation='editorial'))
    return {'plan':content, 'requested_profile':copy.deepcopy(plan['layout']), 'scope_diagnostics':rows,
            'adaptive_ready':ready, 'rejected':rejected, 'source_sha256':source_sha,
            'followup_geometry_required':bool(ready), 'automatic_fallback_permitted':False,
            'text_model':regular_sizing['text_model'],
            'text_estimate_basis':(regular_sizing['text_estimate_basis'] if 'note_presentation' in content
                                   else 'conservative estimate for the profile-free content stage'),
            'text_estimate_available':True,'native_typography_exact':False}


def apply_content(state):
    for selection in state['selections']:
        module=selection['module']
        for row in selection['renames']:
            node=state['nodes'][module][row['id']][1];node.set('DisplayName',row['new'])
            if state.get('title_mode')=='manual':node.set('GenerateNodeTitle','false')
        for operation in selection['operations']:
            row=operation['row'];container=state['scopes'][module][row['scope']].find('Annotations')
            original=state['notes'][module][operation['identity']][1] if row['action'] in ('update','merge') else None
            result=note_result(row,original)
            if original is None:
                for identity in operation['sources']:container.remove(state['notes'][module][identity][1])
                container.append(result)
            else:
                index=container.index(original)
                for identity in operation['sources']:container.remove(state['notes'][module][identity][1])
                container.insert(index,result)


def rebuild(source, plan):
    state=validate(source,plan);changed=set()
    geometry=layered_layout.geometry_context(state['modules'],state['data'])
    apply_content(state)
    for selection in state['selections']:
        module=selection['module']
        common={row['scope']:row['note'].rpartition('/')[2] for row in selection['coverage']}
        for scope in selection['layouts']:
            try:
                layout_scope(state['scopes'][module][scope],context=geometry,common_note=common.get(scope),
                             profile=plan.get('layout'),compact_regular=plan.get('regular_layout')=='compact')
            except ValueError as error:
                if isinstance(getattr(error,'diagnostic',None),dict):
                    error.diagnostic={**error.diagnostic,'module':module,'scope':scope,'phase':'layout'}
                raise
        changed.add(module)
    result=dict(state['data']);removed=set()
    for module in changed:
        result[module+'/Unit.xml']=beautify.serialize(state['modules'][module])
        if module+'/Unit.bin' in result:removed.add(module+'/Unit.bin');del result[module+'/Unit.bin']
    if 'PackageIndex.xml' not in result:raise ValueError('Edited package needs PackageIndex.xml')
    index=beautify.parse_xml(result['PackageIndex.xml'])
    setting=state['markdown_setting']
    if setting and setting['changed']:
        setting['root'].set('MarkdownEnabled','true');result['PackageInfo.xml']=beautify.serialize(setting['root'])
        if 'PackageInfo.bin' in result:removed.add('PackageInfo.bin');del result['PackageInfo.bin']
        index.find('PackageInfo').attrib.pop('BinFile',None)
    for unit in index.findall('.//Unit'):
        if unit.get('XMLFile','').replace('\\','/').lstrip('/') in {module+'/Unit.xml' for module in changed}:
            cache=unit.get('BinFile','').replace('\\','/').lstrip('/')
            if cache and cache not in removed:raise ValueError('Unknown affected BinFile')
            unit.attrib.pop('BinFile',None)
    result['PackageIndex.xml']=beautify.serialize(index)
    if 'PackageIndex.bin' in result:removed.add('PackageIndex.bin');del result['PackageIndex.bin']
    import dependencies
    state['source_locations']=dependencies.location_changes(dependencies.object_locations(state['modules']),state['modules'])
    return state,result,changed,removed


def verify(source, output, plan, *, _delivery_context=None, _authenticated_audit=None, _authenticated_review=None):
    """Verify actual payload; managed replay retains its original delivery directory."""
    state=validate(source,plan,_authenticated_audit=_authenticated_audit,_authenticated_review=_authenticated_review);_,data,modules=beautify.load(output)
    geometry=layered_layout.geometry_context(modules,data)
    actual_workflows={}
    def actual_scopes(module):
        if module not in actual_workflows:actual_workflows[module]=beautify.workflows(modules[module])
        return actual_workflows[module]
    for selection in state['selections']:
        for row in selection['coverage']:geometry['common_notes'][actual_scopes(selection['module'])[row['scope']]]=row['note'].rpartition('/')[2]
    changed={s['module'] for s in state['selections']};allowed={module+'/Unit.xml' for module in changed}|{'PackageIndex.xml'}
    removed=({module+'/Unit.bin' for module in changed}|{'PackageIndex.bin'}) & state['data'].keys()
    setting=state['markdown_setting']
    if setting and setting['changed']:
        allowed.add('PackageInfo.xml')
        if 'PackageInfo.bin' in state['data']:removed.add('PackageInfo.bin')
    if set(data)!=set(state['data'])-removed:raise ValueError('Unexpected ZIP members')
    if any(data[name]!=value for name,value in state['data'].items() if name not in allowed|removed):raise ValueError('Unaffected ZIP bytes changed')
    if setting:
        actual_metadata=beautify.parse_xml(data['PackageInfo.xml'])
        if actual_metadata.get('MarkdownEnabled')!='true':raise ValueError('MarkdownEnabled must be explicit true')
        if setting['changed']:
            original_metadata=beautify.parse_xml(state['data']['PackageInfo.xml'])
            if beautify.document_envelope(original_metadata)!=beautify.document_envelope(actual_metadata):raise ValueError('PackageInfo document envelope changed')
            restored_metadata=copy.deepcopy(actual_metadata)
            if setting['before'] is None:restored_metadata.attrib.pop('MarkdownEnabled',None)
            else:restored_metadata.set('MarkdownEnabled',setting['before'])
            if beautify.normalized(original_metadata)!=beautify.normalized(restored_metadata):raise ValueError('PackageInfo changed beyond MarkdownEnabled')
    before_texts=[];layouts=[]
    for selection in state['selections']:
        module=selection['module'];before=state['modules'][module];after=modules[module]
        if beautify.document_envelope(before)!=beautify.document_envelope(after):raise ValueError('Unit document envelope changed')
        restored=copy.deepcopy(after);workflows=beautify.workflows(restored)
        if set(workflows)!=set(state['scopes'][module]):raise ValueError('Hierarchy changed')
        if selection['operations'] and plan.get('note_policy')=='renew-all':
            actual_notes=[(scope,note) for scope,wf in workflows.items() for note in wf.findall('Annotations/Item')]
            expected={(op['row']['scope'],op['row']['id']) for op in selection['operations']}
            old_guids={note.get('Guid') for module_notes in state['notes'].values() for _,note in module_notes.values()}
            if len(actual_notes)!=len(expected) or {(scope,note.get('Guid')) for scope,note in actual_notes}!=expected:raise ValueError('Full note renewal result set mismatch')
            if any(note.get('Guid') in old_guids or not note.get('Text','').strip() for _,note in actual_notes):raise ValueError('Full note renewal retained an old GUID or blank note')
            if {scope for scope,_ in actual_notes}!=set(workflows):raise ValueError('Full note renewal result coverage mismatch')
        for row in selection['renames']:
            scope,node=state['nodes'][module][row['id']];actual=beautify.find_guid(workflows[scope],'Nodes',node.get('Guid'))
            if actual is None or actual.get('DisplayName')!=row['new']:raise ValueError('Rename assignment mismatch')
            if plan.get('title_mode')=='manual':
                if actual.get('GenerateNodeTitle')!='false':raise ValueError('Manual title assignment mismatch')
                if 'GenerateNodeTitle' in node.attrib:actual.set('GenerateNodeTitle',node.get('GenerateNodeTitle'))
                else:actual.attrib.pop('GenerateNodeTitle',None)
            if row['old'] is None:actual.attrib.pop('DisplayName',None)
            else:actual.set('DisplayName',row['old'])
        restoration={}
        for operation in selection['operations']:
            row=operation['row'];wf=workflows[row['scope']];container=wf.find('Annotations');actual=beautify.find_guid(wf,'Annotations',row['id'])
            original=state['notes'][module][operation['identity']][1] if row['action'] in ('update','merge') else None
            expected=note_result(row,original)
            # Keep annotation context when normalizing a detached expected note;
            # flat native geometry belongs to Item rather than a Position child.
            expected_container=beautify.etree.Element('Annotations');expected_container.append(expected)
            if actual is None or beautify.normalized(actual,True)!=beautify.normalized(expected,True):raise ValueError('Note payload/operation mismatch')
            container.remove(actual)
            for identity in operation['sources']:
                original_note=state['notes'][module][identity][1];index=state['scopes'][module][row['scope']].find('Annotations').index(original_note)
                restoration.setdefault(row['scope'],[]).append((index,original_note))
            before_texts.append({'module':module,'scope':row['scope'],'action':row['action'],'guid':row['id'],'before':row['provenance'],'after_text':row['text']})
        for scope,originals in restoration.items():
            for index,note in sorted(originals,key=lambda row:row[0]):workflows[scope].find('Annotations').insert(index,copy.deepcopy(note))
        for scope in selection['layouts']:
            actual=workflows[scope];original=state['scopes'][module][scope]
            # Validate generated geometry before restoring the declared XY fields.
            output_scope = actual_scopes(module)[scope]
            if plan.get('regular_layout') == 'compact':
                common_note = next((row['note'].rpartition('/')[2] for row in selection['coverage'] if row['scope']==scope),None)
                metrics = layered_layout.validate_compact_regular(output_scope,context=geometry,common_note=common_note)
            else:
                metrics = layered_layout.validate_and_measure(output_scope,context=geometry,regular=True,profile=plan.get('layout'))
            layouts.append({'module':module,'scope':scope,**({'profile':plan['layout']} if 'layout' in plan else {}),
                            **({'regular_layout':'compact'} if plan.get('regular_layout')=='compact' else {}),'layout':metrics})
            for tag in (*beautify.NODE_CONTAINERS,'Annotations'):
                source_items={item.get('Guid') or item.get('__baseGuid'):item for item in original.findall(tag+'/Item')}
                for item in actual.findall(tag+'/Item'):
                    old=source_items.get(item.get('Guid') or item.get('__baseGuid'))
                    if old is None:raise ValueError('Unplanned object after note restoration')
                    pos=beautify.position_element(item);old_pos=beautify.position_element(old)
                    if pos is None:raise ValueError('Missing declared position')
                    if old_pos is None:
                        if set(pos.attrib)!= {'Left','Top'} or len(pos) or pos.text is not None:raise ValueError('Unplanned new position metadata')
                        item.remove(pos)
                    else:
                        for key in ('Left','Top'):
                            if key in old_pos.attrib:pos.set(key,old_pos.get(key))
                            else:pos.attrib.pop(key,None)
        if beautify.normalized(before)!=beautify.normalized(restored):raise ValueError('Unexpected metadata/identifier/engine/port/link/note/inner change')
    original=beautify.parse_xml(state['data']['PackageIndex.xml']);actual=beautify.parse_xml(data['PackageIndex.xml'])
    if beautify.document_envelope(original)!=beautify.document_envelope(actual):raise ValueError('Index document envelope changed')
    if setting and setting['changed']:original.find('PackageInfo').attrib.pop('BinFile',None)
    for unit in original.findall('.//Unit'):
        if unit.get('XMLFile','').replace('\\','/').lstrip('/') in allowed:unit.attrib.pop('BinFile',None)
    if beautify.normalized(original)!=beautify.normalized(actual):raise ValueError('PackageIndex changed beyond caches')
    if any(element.get('BinFile') and element.get('BinFile').replace('\\','/').lstrip('/') not in data for element in actual.iter()):raise ValueError('Dangling BinFile')
    return {'valid':True,'source_sha256':beautify.file_hash(source),'output_sha256':beautify.file_hash(output),
            'title_mode':plan.get('title_mode','preserve'),
            'manual_title_changes':[{'module':s['module'],'id':r['id'],'before_present':'GenerateNodeTitle' in state['nodes'][s['module']][r['id']][1].attrib,
                'before':state['nodes'][s['module']][r['id']][1].get('GenerateNodeTitle'),'after':'false'} for s in state['selections'] for r in s['renames']] if plan.get('title_mode')=='manual' else [],
            'renamed_nodes':sum(len(s['renames']) for s in state['selections']),'documentation_scopes':sum(len(s['coverage']) for s in state['selections']),
            'note_changes':before_texts,'layouts':layouts,'native_open':'not_performed','native_execution':'not_performed',
            'package_setting_changes':state['package_setting_changes'],'source_identifier_audit':state['source_identifier_audit'],'source_evidence_review':state['source_evidence_review'],
            'requires_destructive_note_rework':state['requires_destructive_note_rework'],
            'delivery_context':{'actual_directory':str(Path(_delivery_context).resolve() if _delivery_context is not None else Path(output).resolve().parent),'intended_source_directory':str(Path(_delivery_context).resolve() if _delivery_context is not None else Path(source).resolve().parent),
                                'actual_source_context_preserved':_delivery_context is not None or Path(output).resolve().parent==Path(source).resolve().parent,'relative_libraries_in_actual_directory':'not_verified'}}


def apply(source, plan, output, *, allow_destructive_note_rework=False):
    source=Path(source);output=Path(output)
    if source.resolve()==output.resolve() or output.exists():raise ValueError('Refuse source/existing output overwrite')
    state,result,_,_=rebuild(source,plan)
    if state['requires_destructive_note_rework'] and allow_destructive_note_rework is not True:raise ValueError('Note replacement or non-verbatim update/merge requires --allow-destructive-note-rework')
    descriptor,name=tempfile.mkstemp(prefix=output.name+'.',suffix='.pending',dir=output.parent);temporary=Path(name)
    try:
        with os.fdopen(descriptor,'wb') as stream:
            with zipfile.ZipFile(stream,'w') as package:
                for info in state['infos']:
                    if info.filename in result:package.writestr(info,result[info.filename])
        report=verify(source,temporary,plan,_authenticated_audit=state['source_identifier_audit'],_authenticated_review=state['source_evidence_review']);os.link(temporary,output);return report
    finally:
        if temporary.exists():temporary.unlink()


def main():
    parser=argparse.ArgumentParser(description=__doc__);commands=parser.add_subparsers(dest='command',required=True)
    for command in ('inspect','quality','render','validate','apply','verify'):
        sub=commands.add_parser(command);sub.add_argument('source');sub.add_argument('--report')
        if command in ('validate','apply','verify'):sub.add_argument('plan')
        if command in ('apply','verify'):sub.add_argument('output')
        if command=='render':sub.add_argument('directory')
        if command=='inspect':sub.add_argument('--details',action='store_true')
        if command=='apply':sub.add_argument('--allow-destructive-note-rework',action='store_true')
    args=parser.parse_args();stream=None;target=None
    try:
        if args.report:
            target=Path(args.report)
            if target.resolve() in {Path(args.source).resolve(),Path(getattr(args,'plan',args.source)).resolve(),Path(getattr(args,'output',args.source)).resolve()}:raise ValueError('Report aliases input/output')
            stream=target.open('x',encoding='utf8')
        if args.command=='inspect':result=inspect(args.source,details=args.details)
        elif args.command=='quality':result=quality.quality(args.source)
        elif args.command=='render':result=quality.render(args.source,args.directory)
        else:
            plan=public_api.plan(json.loads(Path(args.plan).read_text(encoding='utf-8-sig'),object_pairs_hook=beautify.unique_keys),'editorial')
            if args.command=='apply':result=apply(args.source,plan,args.output,allow_destructive_note_rework=args.allow_destructive_note_rework)
            elif args.command=='verify':result=verify(args.source,args.output,plan)
            else:
                state=validate(args.source,plan);result={'valid':True,'source_sha256':beautify.file_hash(args.source),'scopes':sum(len(s['coverage']) for s in state['selections']),'requires_destructive_note_rework':state['requires_destructive_note_rework'],'package_setting_changes':state['package_setting_changes'],'source_identifier_audit':state['source_identifier_audit'],'source_evidence_review':state['source_evidence_review']}
        text=json.dumps(public_api.report(result),ensure_ascii=False,indent=2)
        if stream:stream.write(text);stream.close();stream=None
        else:sys.stdout.reconfigure(encoding='utf8');print(text)
        return 0
    except (ValueError,OSError,json.JSONDecodeError) as error:
        if stream:stream.close();target.unlink()
        print('package-beautify editorial: '+str(error),file=sys.stderr);return 2


if __name__=='__main__':raise SystemExit(main())


def _forecast_scope_state(source, plan):
    """Private diagnostic scope only; public validation always requires all actual workflows."""
    import planning_authoring
    if plan.get('note_policy') is not None or plan.get('title_mode') is not None or len(plan.get('modules',[]))!=1:raise ValueError('FORECAST_SCOPE_PLAN')
    selection=plan['modules'][0];module=selection['id'];layouts=selection.get('layouts')
    if selection.get('renames') or not isinstance(layouts,list) or len(layouts)!=1:raise ValueError('FORECAST_SCOPE_PLAN')
    target=layouts[0];state=catalog(source)
    if module not in state[3] or target not in state[3][module]:raise ValueError('FORECAST_SCOPE_UNKNOWN')
    notes=selection.get('notes',[]);coverage=selection.get('coverage',[])
    if not notes or len(coverage)!=1 or coverage[0].get('scope')!=target:raise ValueError('FORECAST_SCOPE_COVERAGE')
    covered=next((row for row in notes if row.get('id')==coverage[0].get('note')),None)
    if covered is None or not planning_authoring.has_note_body(covered.get('text','')):raise ValueError('FORECAST_OVERVIEW_BODY')
    source_guids={node.get('Guid') for root in state[2].values() for node in root.iter() if node.get('Guid')}
    destinations=set();consumed=[]
    for row in notes:
        if row.get('scope')!=target or row.get('action') not in ('add','replace') or row.get('id') in source_guids or row.get('id') in destinations:raise ValueError('FORECAST_SCOPE_NOTE')
        destinations.add(row.get('id'))
        if row.get('action')=='replace' and row.get('preserve_text') is not True:raise ValueError('FORECAST_LITERAL_REQUIRED')
        consumed.extend(row.get('sources',[]))
    expected={key for key,(scope,node) in state[5][module].items() if scope==target}
    if len(consumed)!=len(set(consumed)) or set(consumed)!=expected:raise ValueError('FORECAST_SOURCE_CONSUMPTION')
    return _validate_content(source,plan,catalog_state=state,expected_coverage={module:{target}},_forecast=True)


def _forecast_scope_sizes(source, plan, *, _score_sink=None):
    plan=copy.deepcopy(plan)
    state=_forecast_scope_state(source,plan)
    apply_content(state)
    target=(plan['modules'][0]['id'],plan['modules'][0]['layouts'][0])
    return _adaptive_note_sizes(plan,None,source,state,selected_scope=target,_score_sink=_score_sink)
