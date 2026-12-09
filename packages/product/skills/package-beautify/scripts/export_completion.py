"""Closed original-export completion recognition; never native execution authority."""
import copy
import beautify
import boundary
import common_start
import completion

PAIRS={'TBGExportExcelFile':'45694995-9a46-4b18-a87a-bfbfa5a74eed',
       'TBGExportNative':'70fd0efe-6caa-4151-95e0-1868586e32c9'}


def require(condition,message):
    if not condition:raise ValueError('EXPORT_COMPLETION_'+message)


def declarations(plan):
    if 'export_completions' in plan:
        require('common_starts' not in plan,'COMBINED_P6_P7_UNSUPPORTED')
    rows=plan.get('export_completions',[])
    require(isinstance(rows,list) and ('export_completions' not in plan or bool(rows)),'DECLARATIONS')
    result={}
    for row in rows:
        beautify.exact_keys(row,['module','scope','link_ids','basis'],['module','scope','link_ids','basis'])
        require(all(isinstance(row[key],str) and row[key].strip() for key in ('module','scope','basis')),'IDENTITY')
        ids=row['link_ids']
        require(isinstance(ids,list) and ids and all(isinstance(value,str) and value.strip() for value in ids)
                and len(ids)==len({value.casefold() for value in ids}),'LINK_IDS')
        key=row['module'],row['scope']
        require(key not in result,'DUPLICATE_SCOPE')
        result[key]=row
    return result


def recognize(workflow):
    # Reuse the materialized owner check without requiring an input fanout.
    unit=workflow.getparent();engine=unit.getparent() if unit is not None else None
    component=engine.getparent() if engine is not None else None
    owner=component.getparent() if component is not None else None
    require(owner is not None and unit.tag=='ModelUnit' and engine.tag=='Engine'
            and engine.get(beautify.XSI_TYPE)=='TBGModelGenericComponentEngine'
            and owner.get('VendorGuid')==boundary.VENDOR_SUBMODEL
            and owner.get('IsDerivedVendor')!='true' and not owner.get('__baseGuid')
            and not beautify.raw_inherited_context(owner) and not component.get('ReferencedVendorGuid'),'OWNER')
    require(all(len(workflow.findall(tag))==1 for tag in (*beautify.NODE_CONTAINERS,*beautify.LINK_CONTAINERS)),'CONTAINERS')
    nodes=beautify.node_map(workflow)
    items=[item for tag in beautify.NODE_CONTAINERS for item in workflow.findall(tag+'/Item')]
    require(len(nodes)==len(items) and all(item.get('Guid') for item in items),'NODE_IDENTITY')
    output=nodes.get(boundary.GUID_OUTPUT_NODE)
    require(output is not None and output.getparent().tag=='ServiceNodes'
            and output.get('VendorGuid')==boundary.VENDOR_OUTPUT_NODE
            and output.find('Component') is not None
            and output.find('Component').get(beautify.XSI_TYPE)=='TBGModelOutputComponent'
            and completion.standard_port(output,'Input'),'OUTPUT_NODE')
    links={};exports={}
    all_links=[item for tag in beautify.LINK_CONTAINERS for item in workflow.findall(tag+'/Item')]
    identities=[item.get('Guid','').casefold() for item in all_links]
    require(all(identities) and len(identities)==len(set(identities)),'LINK_IDENTITY')
    for item in workflow.findall('Links/Item'):
        edge=beautify.endpoints(item)
        if not completion.geometry_sync(nodes,edge,'Links'):continue
        node=nodes[edge[0]];engine=node.find('Component/Engine')
        require(node.getparent().tag=='Nodes' and engine is not None
                and PAIRS.get(engine.get(beautify.XSI_TYPE))==node.get('VendorGuid')
                and not node.get('__baseGuid') and node.get('IsDerivedVendor')!='true'
                and not beautify.raw_inherited_context(node) and not node.find('Component').get('ReferencedVendorGuid')
                and not node.findall('OutputPorts/Item') and not node.findall('Component/OutputSockets/Item')
                and node.find('Component/Engine/ModelUnit') is None,'EXPORT')
        require(set(node.attrib)<={'Guid','VendorGuid','Name','DisplayName','IsDerivedVendor','GenerateNodeTitle'},'NODE_FLAGS')
        require(set(node.find('Component').attrib)<={beautify.XSI_TYPE},'COMPONENT_FLAGS')
        require(set(engine.attrib)<={beautify.XSI_TYPE,'FileName','SheetName','Compression'} and not len(engine)
                and not (engine.text or '').strip() and not (engine.tail or '').strip(),'ENGINE_FLAGS')
        shell=beautify.etree.Element('Item')
        boundary.build_service_ports(shell,'submodel')
        for tag in ('ServiceInputPorts','ServiceOutputPorts'):
            require(len(node.findall(tag))==1,'SERVICE_ENVELOPE')
            expected=copy.deepcopy(shell.find(tag));actual=node.find(tag)
            for port in expected:
                matches=[value for value in actual if value.get('Guid')==port.get('Guid') and value.get('Name')==port.get('Name')]
                if len(matches)==1:
                    if 'DisplayName' in matches[0].attrib:port.set('DisplayName',matches[0].get('DisplayName'))
                    else:port.attrib.pop('DisplayName',None)
            require(common_start.service_shell(expected)==common_start.service_shell(actual),'SERVICE_ENVELOPE')
        common_start.canonical_link(item)
        require(edge[0] not in exports,'DUPLICATE_EXPORT')
        incident=[link for link in all_links if (beautify.endpoints(link) is None
                  or edge[0] in (beautify.endpoints(link)[0],beautify.endpoints(link)[2]))]
        inputs=[link for link in incident if link is not item]
        require(len(inputs)==1,'INCIDENT_LINKS')
        data=inputs[0];data_edge=common_start.canonical_link(data)
        port=beautify.find_guid(node,'InputPorts',data_edge[3])
        require(data.getparent().tag=='Links' and data_edge[2]==edge[0] and port is not None
                and port.get('Name')=='DataSource' and data_edge[0] in nodes
                and beautify.port_info(nodes[data_edge[0]],data_edge[1],'Output') is not None,'DATA_INPUT')
        links[item.get('Guid')]=item;exports[edge[0]]=node
    require(links,'EMPTY')
    return {'owner':owner,'nodes':nodes,'links':links,'exports':exports}


def prove(plan,module,scope,workflow,destinations,groups=None):
    row=declarations(plan).get((module,scope))
    if row is None:return None
    proof=recognize(workflow)
    require(set(row['link_ids'])==set(proof['links']),'COMPLETE_MANIFEST_REQUIRED')
    moved={guid:link for guid,link in proof['links'].items() if destinations.get(beautify.endpoints(link)[0],())}
    require(moved,'UNUSED_DECLARATION')
    contributors={}
    for link in moved.values():
        export=beautify.endpoints(link)[0];path=destinations[export]
        ancestors={export}
        edges=[];controls=[]
        for tag in beautify.LINK_CONTAINERS:
            for item in workflow.findall(tag+'/Item'):
                edge=beautify.endpoints(item)
                require(edge is not None,'UNKNOWN_EDGE')
                if item in proof['links'].values():continue
                ordinary=(tag=='Links' and edge[0] in proof['nodes'] and edge[2] in proof['nodes']
                          and beautify.port_info(proof['nodes'][edge[0]],edge[1],'Output') is not None
                          and beautify.port_info(proof['nodes'][edge[2]],edge[3],'Input') is not None)
                (edges if ordinary else controls).append(edge)
        while True:
            previous=set(ancestors)
            ancestors.update(edge[0] for edge in edges if edge[2] in ancestors)
            if previous==ancestors:break
        for depth in range(1,len(path)+1):
            prefix=path[:depth]
            require(prefix not in contributors or contributors[prefix]==export,'PREFIX_AGGREGATION')
            contributors[prefix]=export
            inside={guid for guid,value in destinations.items() if value[:depth]==prefix}
            require(not any(edge[0] in inside or edge[2] in inside for edge in controls),'CONTROL_BARRIER')
            require(inside<=ancestors,'UNRELATED_DESCENDANT')
            require(not any(edge[0] in inside and edge[2] not in inside for edge in edges),'ORDINARY_OUTPUT_CUT')
            require(not groups or not groups[prefix].get('completion'),'EXPLICIT_COMPLETION_CONFLICT')
    return {**proof,'moved':moved,'contributors':contributors}


def routes(plan,module,scope,proof,destinations):
    from quality import group_guid
    deliveries={};seams={}
    for guid,original in proof['moved'].items():
        export=beautify.endpoints(original)[0];path=destinations[export]
        item=copy.deepcopy(original)
        item.find('SourcePort').set('NodeGuid',group_guid(plan,module,scope,path[:1]))
        deliveries[guid]=((),item)
        for depth in range(1,len(path)+1):
            prefix=path[:depth]
            source=export if depth==len(path) else group_guid(plan,module,scope,path[:depth+1])
            identity=beautify.new_guid(plan['source_sha256'],module,scope,'v2-export-completion',*prefix)
            require(identity not in proof['links'],'SEAM_COLLISION')
            seams[prefix]=(prefix,beautify.link(identity,source,boundary.GUID_SVC_SYNC_OUT,
                                              boundary.GUID_OUTPUT_NODE,boundary.GUID_SVC_SYNC_IN))
    return deliveries,seams


def verify_routes(plan,module,scope,proof,destinations,actual):
    from quality import group_guid
    deliveries,seams=routes(plan,module,scope,proof,destinations)
    expected={}
    for path,item in [*deliveries.values(),*seams.values()]:
        physical=tuple(group_guid(plan,module,scope,path[:depth]) for depth in range(1,len(path)+1))
        expected[item.get('Guid')]=physical,item
    for guid,item in proof['links'].items():
        if guid not in proof['moved']:expected[guid]=(),item
    for guid,(path,item) in expected.items():
        occurrences=actual.get(('Links',guid),[])
        require(len(occurrences)==1 and occurrences[0][0]==path
                and beautify.normalized(occurrences[0][1])==beautify.normalized(item),'ACTUAL_ROUTE_CHANGED')
    return {(path,'Links',guid) for guid,(path,_) in expected.items()}
