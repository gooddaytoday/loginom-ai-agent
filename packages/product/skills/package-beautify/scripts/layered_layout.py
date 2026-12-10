"""Small deterministic layered layout and common native-like geometry.

Position is the BODY origin. Caption/ordered ports enlarge occupied bounds.
This is an offline approximation, not Loginom's exact font/edge router.
"""
from collections import defaultdict
import copy
import math
import re
import statistics
import textwrap

import beautify
from boundary import GUID_INPUT_NODE, GUID_OUTPUT_NODE, GUID_VARS_NODE

RANK_GAP = 130
NODE_GAP = 44
HORIZONTAL_GAP = 64
CAPTION_WIDTH = 116
FONT_SIZE = 13.5
LINE_HEIGHT = 18
CONTENT_LEFT = 128
CONTENT_TOP = 80


def snap(value):
    return math.ceil(value/8)*8


def identity(node):
    return node.get('Guid') or node.get('__baseGuid')


def label_lines(node):
    label = node.get('DisplayName') or node.get('Name') or identity(node) or ''
    lines = textwrap.wrap(label,16,replace_whitespace=False) or ['']
    if len(lines)>3:
        lines=lines[:3];lines[-1]=lines[-1][:15]+'…'
    return lines


def node_geometry(node, context=None):
    pos=beautify.position_element(node)
    x,y,explicit_w,explicit_h=beautify.geometry(pos) if pos is not None else (0.,0.,56.,56.)
    inputs=node.findall('InputPorts/Item');outputs=node.findall('OutputPorts/Item')
    count=max(len(inputs),len(outputs))
    generic=node.find('Component/Engine/ModelUnit/WorkFlow') is not None or identity(node) in beautify.SERVICE_IDS or node in (context or {}).get('model_references', set())
    width=max(56,explicit_w if pos is not None and pos.get('Width') else 56)
    height=max(76 if generic else 56,28*count+20 if count else 0,
               explicit_h if pos is not None and pos.get('Height') else 0)
    lines=label_lines(node)
    caption_w=min(CAPTION_WIDTH,max(24,max(len(line) for line in lines)*7.2))
    caption_h=len(lines)*LINE_HEIGHT
    caption=(x+width/2-caption_w/2,y-caption_h-8,caption_w,caption_h)
    ports=[]
    for direction,values in [('Input',inputs),('Output',outputs)]:
        stack=28*len(values)-4 if values else 0
        top=y+(height-stack)/2
        for index,port in enumerate(values):
            px=x-15 if direction=='Input' else x+width
            ports.append({'guid':port.get('Guid'),'direction':direction,'rect':(px,top+28*index,15,24),
                          'anchor':(px if direction=='Input' else px+15,top+28*index+12)})
    rectangles=[(x,y,width,height),caption,*[port['rect'] for port in ports]]
    left=min(rect[0] for rect in rectangles);top=min(rect[1] for rect in rectangles)
    right=max(rect[0]+rect[2] for rect in rectangles);bottom=max(rect[1]+rect[3] for rect in rectangles)
    return {'body':(x,y,width,height),'caption':caption,'occupied':(left,top,right-left,bottom-top),
            'ports':ports,'label_lines':lines,'font_size':FONT_SIZE}


def port_anchor(node, guid, direction, service=False, context=None):
    geometry=node_geometry(node, context=context)
    if not service:
        return next((port['anchor'] for port in geometry['ports'] if port['guid']==guid and port['direction']==direction),None)
    values=node.findall('Service'+direction+'Ports/Item')
    index=next((index for index,port in enumerate(values) if port.get('Guid')==guid),None)
    if index is None:return None
    x,y,w,h=geometry['body']
    return (x if direction=='Input' else x+w,y+min(h-4,4+index*8))


def intersects(first, second):
    return first[0]<second[0]+second[2] and first[0]+first[2]>second[0] and first[1]<second[1]+second[3] and first[1]+first[3]>second[1]


def channel_hits(rect, start, end):
    # A narrow reserved strip around an existing straight port-anchor segment.
    left,top,width,height=rect;left-=8;top-=8;width+=16;height+=16
    low,high=0.,1.
    x=start[0];dx=end[0]-start[0];right=left+width
    y=start[1];dy=end[1]-start[1];bottom=top+height
    if not dx:
        if x<left or x>right:return False
    else:
        first=(left-x)/dx;second=(right-x)/dx
        if second<first:first,second=second,first
        if first>low:low=first
        if second<high:high=second
        if low>high:return False
    if not dy:
        if y<top or y>bottom:return False
    else:
        first=(top-y)/dy;second=(bottom-y)/dy
        if second<first:first,second=second,first
        if first>low:low=first
        if second<high:high=second
        if low>high:return False
    return True


def fragment_geometry(workflow, members, context=None):
    nodes={identity(node):node for tag in beautify.NODE_CONTAINERS for node in workflow.findall(tag+'/Item')}
    edges={(tag,guid):edge for tag,guid,edge in graph(workflow)['edges']}
    internal=[];foreign=[]
    for tag,guid,start,end in segments(workflow, context=context):
        edge=edges.get((tag,guid))
        (internal if edge and edge[0] in members and edge[2] in members else foreign).append((start,end))
    return {'rectangles':[node_geometry(nodes[guid], context=context)['occupied'] for guid in sorted(members)],
            'blockers':[node_geometry(node, context=context)['occupied'] for guid,node in nodes.items() if guid not in members],
            'internal':internal,'foreign':foreign}


def translation_conflicts(geometry, dx=0, dy=0):
    moved=[(x+dx,y+dy,w,h) for x,y,w,h in geometry['rectangles']]
    internal=[((a[0]+dx,a[1]+dy),(b[0]+dx,b[1]+dy)) for a,b in geometry['internal']]
    return {'box_overlaps':sum(intersects(rect,box) for rect in moved for box in geometry['blockers']),
            'foreign_channel_hits':sum(channel_hits(rect,a,b) for rect in moved for a,b in geometry['foreign']),
            'internal_channel_hits':sum(channel_hits(box,a,b) for a,b in internal for box in geometry['blockers'])}


def safe_translation(geometry, dx=0, dy=0):
    return not any(translation_conflicts(geometry,dx,dy).values())


def packing_choice(geometry, xs, ys, left_limit, right_limit, bottom_limit):
    left=min(rect[0] for rect in geometry['rectangles']);top=min(rect[1] for rect in geometry['rectangles'])
    candidates=[(0,0),*[(snap(x-left),snap(y-top)) for y in ys[:16] for x in xs[:16]]]
    best=None
    for dx,dy in dict.fromkeys(candidates):
        moved=[(x+dx,y+dy,w,h) for x,y,w,h in geometry['rectangles']]
        right=max(x+w for x,y,w,h in moved);bottom=max(y+h for x,y,w,h in moved)
        if min(x for x,y,w,h in moved)<max(left_limit,CONTENT_LEFT) or min(y for x,y,w,h in moved)<CONTENT_TOP or right>right_limit or bottom>bottom_limit:continue
        if not safe_translation(geometry,dx,dy):continue
        candidate=(bottom,right,abs(dx)+abs(dy),dx,dy)
        if best is None or candidate<best:best=candidate
    return best[-2:] if best is not None else None


def graph(workflow):
    ordinary={identity(node):node for node in workflow.findall('Nodes/Item')}
    local={**ordinary,**{identity(node):node for node in workflow.findall('ServiceNodes/Item')
                        if identity(node) in {GUID_INPUT_NODE,GUID_OUTPUT_NODE,GUID_VARS_NODE}}}
    raw=[];connected=set()
    for tag in beautify.LINK_CONTAINERS:
        for link in workflow.findall(tag+'/Item'):
            edge=beautify.endpoints(link)
            if edge and edge[0] in local and edge[2] in local:
                raw.append((tag,link.get('Guid'),edge));connected.update((edge[0],edge[2]))
    nodes={**ordinary,**{guid:node for guid,node in local.items() if guid in connected}}
    edges=[];outgoing={guid:set() for guid in nodes};incoming={guid:set() for guid in nodes}
    for tag,guid,edge in raw:
        edges.append((tag,guid,edge))
        outgoing[edge[0]].add(edge[2]);incoming[edge[2]].add(edge[0])
    # Iterative Kosaraju: no recursive/exponential path expansion.
    visited=set();finish=[]
    for start in sorted(nodes):
        if start in visited:continue
        stack=[(start,False)]
        while stack:
            current,done=stack.pop()
            if done:finish.append(current);continue
            if current in visited:continue
            visited.add(current);stack.append((current,True))
            stack.extend((target,False) for target in sorted(outgoing[current],reverse=True) if target not in visited)
    components=[];owner={}
    for start in reversed(finish):
        if start in owner:continue
        number=len(components);members=[];pending=[start]
        while pending:
            current=pending.pop()
            if current in owner:continue
            owner[current]=number;members.append(current);pending.extend(incoming[current]-owner.keys())
        components.append(sorted(members))
    successors={number:set() for number in range(len(components))};predecessors={number:set() for number in successors}
    for source,targets in outgoing.items():
        for target in targets:
            if owner[source]!=owner[target]:
                successors[owner[source]].add(owner[target]);predecessors[owner[target]].add(owner[source])
    ranks={};pending=sorted(number for number in successors if not predecessors[number])
    while pending:
        number=pending.pop(0)
        ranks[number]=max((ranks[p]+1 for p in predecessors[number]),default=0)
        for target in sorted(successors[number]):
            if target not in ranks and target not in pending and predecessors[target]<=ranks.keys():pending.append(target)
    # Compact only true ordinary roots. Incoming anchors and SCC roots retain
    # their longest-source-path ranks; this is not sink-distance layering.
    compacted=[]
    for guid in sorted(ordinary):
        number=owner[guid]
        if incoming[guid] or len(components[number])!=1 or not successors[number]:continue
        candidate=min(ranks[target] for target in successors[number])-1
        if candidate>ranks[number]:ranks[number]=candidate;compacted.append(guid)
    weak=[];seen=set()
    for start in sorted(nodes):
        if start in seen:continue
        members=set();pending=[start]
        while pending:
            current=pending.pop()
            if current in members:continue
            members.add(current);pending.extend((incoming[current]|outgoing[current])-members)
        seen.update(members);weak.append(members)
    return {'nodes':nodes,'ordinary':ordinary,'anchors':set(nodes)-set(ordinary),'edges':edges,'scc':owner,'components':components,'ranks':{guid:ranks[owner[guid]] for guid in nodes},
            'incoming':incoming,'outgoing':outgoing,'weak':weak,'compacted_roots':compacted}



def geometry_context(roots, extra_xml=None):
    """One current-package proof context; element identities survive XY-only edits."""
    import agent_graph
    import dependencies
    empty={'model_references':set(),'reference_limitations':[],'archives':set(),'archive_limitations':[],
           'common_notes':{},'reference_records':{},'archive_records':{}}
    candidates_present=any(node.getparent() is not None and node.getparent().tag in beautify.NODE_CONTAINERS and
                           ('__Archive' in {node.get('DisplayName'),node.get('Name')} or
                            (node.find('Component/Engine') is not None and node.find('Component/Engine').get(beautify.XSI_TYPE)=='TBGReferenceNodeComponentEngine'))
                           for root in roots.values() for node in root.iter('Item'))
    if not candidates_present:return empty
    extra_xml={name:payload for name,payload in (extra_xml or {}).items() if name.endswith('.xml') and not name.endswith('/Unit.xml')}
    elements = {('package', module, beautify.scoped(scope, guid)): node
                for module, root in roots.items() for unit, scope in dependencies.unit_scopes(root)
                for guid, node in beautify.node_map(unit.find('WorkFlow')).items()}
    identities = agent_graph.reference_identities(elements)
    model_refs = set(); reference_limits = []; archives = set(); archive_limits = []; reference_records = {}; archive_records = {}
    candidates = [(key, node) for key, node in elements.items() if '__Archive' in {node.get('DisplayName'), node.get('Name')}]
    index = dependencies.build(roots, extra_xml) if candidates else None
    for key, node in elements.items():
        engine = node.find('Component/Engine')
        if engine is None or engine.get(beautify.XSI_TYPE) != 'TBGReferenceNodeComponentEngine': continue
        try:
            observed=node;position=beautify.position_element(node)
            if position is not None:
                if set(position.attrib) - {'Left', 'Top', 'Width', 'Height'}: raise ValueError('unknown_reference_position')
                beautify.geometry(position)
                if {'Width','Height'} & set(position.attrib):
                    # Keep the actual native bindings in the proof's ancestry.
                    workflow=next(parent for parent in node.iterancestors() if parent.tag=='WorkFlow')
                    observed_workflow=copy.deepcopy(workflow)
                    observed=beautify.node_map(observed_workflow)[identity(node)]
                    for attr in ('Width','Height'):observed.find('Position').attrib.pop(attr,None)
            _, target = agent_graph.result_reference_target(observed, elements, identities=identities)
            if target.find('Component/Engine/ModelUnit/WorkFlow') is None or target.find('Component/Engine').get(beautify.XSI_TYPE) != 'TBGModelGenericComponentEngine':
                raise ValueError('reference_target_is_not_native_model')
            model_refs.add(node)
        except ValueError as error:
            reference_records[node]={'module': key[1], 'id': key[2], 'reason': str(error)}
            reference_limits.append(reference_records[node])
    for key, node in candidates:
        module, scoped_id = key[1:]
        workflow = node.getparent().getparent()
        reason = None
        try:
            if node.find('Component/Engine/ModelUnit/WorkFlow') is None: raise ValueError('archive_is_not_native_model')
            if node.findall('InputPorts/Item') or node.findall('OutputPorts/Item'): raise ValueError('archive_has_boundary_ports')
            for tag in beautify.LINK_CONTAINERS:
                for link in workflow.findall(tag + '/Item'):
                    ends = beautify.endpoints(link)
                    if not ends: raise ValueError('archive_link_context_unknown')
                    if identity(node) in (ends[0], ends[2]): raise ValueError('archive_is_linked')
            observed = copy.deepcopy(node)
            for position in observed.findall('Position'):
                beautify.geometry(position)
                for attr in ('Width', 'Height'): position.attrib.pop(attr, None)
            agent_graph.boundary_ports(observed)
            if dependencies.archive_exclusions(index, module, scoped_id): raise ValueError('archive_has_observed_or_unknown_context')
            # XY placement needs native wrapper identity, no external links or
            # observers. Descendant semantics still limit relocation, not its
            # presentation as a separate existing Archive container.
            archives.add(node)
            import archive
            for child_key, child in elements.items():
                if child_key[1] != module or not (child_key[2] == scoped_id or child_key[2].startswith(scoped_id + '/')): continue
                if dependencies.archive_exclusions(index, module, child_key[2]): raise ValueError('archive_has_observed_or_unknown_context')
                child_engine=child.find('Component/Engine')
                if child_engine is not None and identity(child) not in beautify.SERVICE_IDS:
                    engine_type=child_engine.get(beautify.XSI_TYPE,'')
                    if engine_type not in archive.SAFE_ENGINES and engine_type not in archive.FILE_ENGINES:raise ValueError('archive_has_unknown_engine_context')
                    if any(re.search(r'(?<!\w)Var(?!\w)',value) for value in child_engine.attrib.values()):raise ValueError('archive_has_dynamic_context')
                    if engine_type in archive.FILE_ENGINES and child_engine.get('FileName') and not archive.literal_file(child_engine.get('FileName')):raise ValueError('archive_has_dynamic_resource')
                if child.findall('.//Variables/Elements/*'): raise ValueError('archive_has_variable_context')
                if any(element.tag.lower() in ('code', 'script', 'python', 'pythoncode', 'program') and (element.text or '').strip() for element in child.iter() if isinstance(element.tag, str)):
                    raise ValueError('archive_has_opaque_code')
            for unit in node.findall('.//ModelUnit'):
                if unit.attrib: raise ValueError('archive_has_unknown_model_context')
            for inner in node.findall('.//WorkFlow'):
                if any(child.tag not in {*beautify.NODE_CONTAINERS, *beautify.LINK_CONTAINERS, 'Annotations'} for child in inner if isinstance(child.tag, str)):
                    raise ValueError('archive_has_unknown_workflow_context')
        except ValueError as error:
            reason = str(error)
        if reason:
            archive_records[node]={'module': module, 'id': scoped_id, 'reason': reason};archive_limits.append(archive_records[node])
    return {'model_references': model_refs, 'reference_limitations': reference_limits,
            'archives': archives, 'archive_limitations': archive_limits, 'common_notes': {},
            'reference_records': reference_records, 'archive_records': archive_records}


def context_for(workflow, context=None):
    if context is not None: return context
    unit = workflow.getroottree().getroot()
    return geometry_context({'local': unit}) if unit.tag == 'Unit' else {
        'model_references': set(), 'reference_limitations': [], 'archives': set(),
        'archive_limitations': [], 'common_notes': {}}


def reservations(workflow, context=None, nested=None):
    """The same conservative UI envelope is used by arrangement and checks."""
    parent = workflow.getparent()
    is_nested = nested if nested is not None else parent is None or parent.tag != 'Unit'
    exit_rect = (CONTENT_LEFT, 24, 320, 56) if is_nested else None
    service_right = max((node_geometry(node, context=context)['occupied'][0] + node_geometry(node, context=context)['occupied'][2] -
                         node_geometry(node, context=context)['body'][0] for node in workflow.findall('ServiceNodes/Item')
                         if identity(node) != GUID_OUTPUT_NODE), default=CONTENT_LEFT-HORIZONTAL_GAP)
    return {'left': CONTENT_LEFT, 'top': CONTENT_TOP, 'working_left': snap(max(CONTENT_LEFT, service_right + HORIZONTAL_GAP)),
            'working_top': snap(max(CONTENT_TOP, exit_rect[1] + exit_rect[3] + NODE_GAP if exit_rect else CONTENT_TOP)),
            'nested': is_nested, 'ancestry_known': parent is not None or nested is not None,
            'exit': exit_rect, 'exit_margin': NODE_GAP, 'service_band_exceptions': True, 'native_widget_geometry_exact': False}


def nearest(value):
    return math.floor(value / 8 + .5) * 8


def endpoint_order_inversions(points):
    """O(E log E) endpoint inversions within rank-pair cuts; shared anchors tie."""
    cuts=defaultdict(list)
    for cut,source,target in points:cuts[cut].append((source,target))
    result=0
    for values in cuts.values():
        indices={value:number+1 for number,value in enumerate(sorted({target for _,target in values}))}
        tree=[0]*(len(indices)+1);total=0;values.sort();start=0
        while start<len(values):
            end=start+1
            while end<len(values) and values[end][0]==values[start][0]:end+=1
            for _,target in values[start:end]:
                index=indices[target];seen=0
                while index:seen+=tree[index];index-=index&-index
                result+=total-seen
            for _,target in values[start:end]:
                index=indices[target];total+=1
                while index<len(tree):tree[index]+=1;index+=index&-index
            start=end
    return result


def ordered_rows(layers, edges, ranks, pitch, limit):
    """Bounded bidirectional sweeps/swaps scored on incoming AND outgoing cuts."""
    layers={rank:sorted(values) for rank,values in layers.items()}
    incoming=defaultdict(list);outgoing=defaultdict(list)
    for source,target,a,b in edges:
        incoming[target].append((source,a,b));outgoing[source].append((target,a,b))
    paths={}
    for rank in sorted(layers):
        for guid in layers[rank]:
            parents={source for source,_,_ in incoming[guid]}
            parent=next(iter(parents)) if len(parents)==1 else None
            paths[guid]=((paths.get(parent,())+((parent,guid),))[:64] if parent and len({target for target,_,_ in outgoing[parent]})>1 else paths.get(parent,()))
    # Preserve the cheap forward endpoint order even when another component
    # has already consumed the bounded inversion-evaluation budget.
    for _ in range(2):
        order={guid:number for values in layers.values() for number,guid in enumerate(values)}
        for rank in sorted(layers):
            def forward(guid):
                values=[order[other]*pitch+a-b for other,a,b in incoming[guid]]
                return tuple(order[child] for _,child in paths[guid] if child!=guid),statistics.median(values) if values else order[guid]*pitch,guid
            layers[rank].sort(key=forward);order.update({guid:number for number,guid in enumerate(layers[rank])})
    initial=copy.deepcopy(layers)
    evaluations=0
    def score(values):
        nonlocal evaluations
        evaluations+=1;order={guid:number for nodes in values.values() for number,guid in enumerate(nodes)}
        return endpoint_order_inversions([((ranks[source],ranks[target]),order[source]*pitch+a,order[target]*pitch+b) for source,target,a,b in edges])
    best=score(layers) if limit else 0
    if not limit:return initial,0
    for direction in (1,-1,1,-1):
        proposal=copy.deepcopy(layers);order={guid:number for nodes in proposal.values() for number,guid in enumerate(nodes)}
        for rank in sorted(proposal,reverse=direction<0):
            def key(guid):
                neighbors=incoming[guid] if direction>0 else outgoing[guid]
                values=[order[other]*pitch+(a-b if direction>0 else b-a) for other,a,b in neighbors]
                return tuple(order[child] for _,child in paths[guid] if child!=guid),statistics.median(values) if values else order[guid]*pitch,guid
            proposal[rank].sort(key=key);order.update({guid:number for number,guid in enumerate(proposal[rank])})
        if evaluations>=limit:break
        value=score(proposal)
        if value<best:layers=proposal;best=value
    for rank in sorted(layers):
        for number in range(len(layers[rank])-1):
            if evaluations>=limit:break
            first,second=layers[rank][number:number+2]
            if tuple(child for _,child in paths[first] if child!=first)!=tuple(child for _,child in paths[second] if child!=second):continue
            proposal=copy.deepcopy(layers);proposal[rank][number:number+2]=second,first
            value=score(proposal)
            if value<best:layers=proposal;best=value
    return layers,evaluations


def lattice(workflow, context, reserve, data=None):
    data = data if data is not None else graph(workflow)
    nodes = {guid: node for guid, node in data['ordinary'].items() if node not in context['archives']}
    shapes = {guid: node_geometry(node, context=context) for guid, node in nodes.items()}
    left = max((shape['body'][0] + shape['body'][2] / 2 - shape['occupied'][0] for shape in shapes.values()), default=58)
    right = max((shape['occupied'][0] + shape['occupied'][2] - shape['body'][0] - shape['body'][2] / 2 for shape in shapes.values()), default=58)
    above = max((shape['body'][1] + shape['body'][3] / 2 - shape['occupied'][1] for shape in shapes.values()), default=70)
    below = max((shape['occupied'][1] + shape['occupied'][3] - shape['body'][1] - shape['body'][3] / 2 for shape in shapes.values()), default=38)
    pitch_x = snap(max(left + right + HORIZONTAL_GAP + 8, max((shape['body'][2] for shape in shapes.values()), default=56) + RANK_GAP))
    pitch_y = snap(above + below + NODE_GAP + 8)
    def phase(axis):
        halves = [shape['body'][axis + 2] / 2 for shape in shapes.values()] or [28]
        def score(value):
            offsets = [nearest(value - half) + half - value for half in halves]
            return max(abs(offset) for offset in offsets), max(offsets) - min(offsets), value
        return min(range(8), key=score)
    notes = workflow.findall('Annotations/Item')
    cursor=reserve['working_top']
    for note in notes:cursor=snap(cursor+beautify.geometry(beautify.position_element(note))[3]+NODE_GAP)
    note_bottom=cursor-NODE_GAP if notes else reserve['working_top']
    graph_top=cursor if notes else reserve['working_top']
    base_x = snap(reserve['working_left'] + left + 4 - phase(0)) + phase(0)
    base_y = snap(graph_top + above + 4 - phase(1)) + phase(1)
    groups = []; remaining = set(nodes)
    while remaining:
        pending = [remaining.pop()]; members = set()
        while pending:
            current = pending.pop()
            if current in members: continue
            members.add(current)
            pending.extend(((data['incoming'][current] | data['outgoing'][current]) & nodes.keys()) - members)
        remaining.difference_update(members); groups.append(members)
    groups.sort(key=lambda members: min(members))
    slots = {};order_evaluations=0;order_limit=128
    if groups and all(len(group) == 1 for group in groups):
        columns = math.ceil(math.sqrt(len(groups)))
        for number, group in enumerate(groups): slots[next(iter(group))] = number % columns, number // columns
    else:
        row_offset = 0; blocks=[]
        ordered_edges=[]
        for tag, _, edge in data['edges']:
            if edge[0] in nodes and edge[2] in nodes and data['ranks'][edge[0]]<data['ranks'][edge[2]]:
                a=port_anchor(nodes[edge[0]],edge[1],'Output',tag=='ServiceLinks',context=context)
                b=port_anchor(nodes[edge[2]],edge[3],'Input',tag=='ServiceLinks',context=context)
                if a and b:ordered_edges.append((edge[0],edge[2],a[1]-shapes[edge[0]]['body'][1]-shapes[edge[0]]['body'][3]/2,b[1]-shapes[edge[2]]['body'][1]-shapes[edge[2]]['body'][3]/2))
        for members in groups:
            layers = defaultdict(list)
            for guid in members: layers[data['ranks'][guid]].append(guid)
            layers,evaluations=ordered_rows(layers,[edge for edge in ordered_edges if edge[0] in members and edge[1] in members],data['ranks'],pitch_y,order_limit-order_evaluations)
            order_evaluations+=evaluations
            origin=min(layers);width=max(layers)-origin+1;height=max(map(len,layers.values()),default=1)
            local={guid:(rank-origin,number) for rank,values in layers.items() for number,guid in enumerate(values)}
            blocks.append((width,height,local))
        # ROOT products occupy rectangular lattice blocks. A connected block
        # keeps every internal rank/row; only whole blocks start a new grid row.
        columns=max([math.ceil(math.sqrt(sum(width*height for width,height,_ in blocks))),*[width for width,_,_ in blocks]],default=1)
        column=0;row_height=0
        for width,height,local in blocks:
            if not reserve['nested'] and column+width>columns:
                row_offset+=row_height;column=0;row_height=0
            for guid,(x,y) in local.items():slots[guid]=(column+x,row_offset+y)
            if reserve['nested']:row_offset+=height
            else:column+=width;row_height=max(row_height,height)
    centres = {guid: (base_x + column * pitch_x, base_y + row * pitch_y) for guid, (column, row) in slots.items()}
    return {'nodes': nodes, 'centres': centres, 'slots': slots, 'pitch_x': pitch_x, 'pitch_y': pitch_y,
            'row_order_evaluations':order_evaluations,'row_order_limit':order_limit,
            'phase_x': phase(0), 'phase_y': phase(1), 'graph_top': graph_top, 'note_bottom': note_bottom}


def ordered_notes(workflow,context):
    notes=workflow.findall('Annotations/Item');common=context['common_notes'].get(workflow)
    if common is not None and not any(identity(note)==common for note in notes):raise ValueError('Common note identity missing')
    positioned=all(beautify.position_element(note) is not None and {'Left','Top'}<=set(beautify.position_element(note).attrib) for note in notes)
    # Current source geometry preserves an established order when the current
    # operation supplies no new coverage choice. Declared coverage wins.
    return sorted(notes,key=lambda note:(identity(note)!=common,beautify.geometry(beautify.position_element(note))[1] if positioned else 0,identity(note)))


def archive_origin(shape, graph, obstacles, exit_rect=None, channels=(), viewport=None):
    """Bounded near-graph choices; notes constrain safety, never the anchor."""
    ox,oy,width,height=shape
    left=min(box[0] for box in graph);top=min(box[1] for box in graph)
    right=max(box[0]+box[2] for box in graph);bottom=max(box[1]+box[3] for box in graph)
    origins=[(right+2*NODE_GAP,max(top,bottom-height)),(left,bottom+2*NODE_GAP),
             (right+2*NODE_GAP,top),(max(left,right-width),bottom+2*NODE_GAP),
             (right+2*NODE_GAP,bottom+2*NODE_GAP)]
    choices=[]
    for x,y in origins:
        origin=snap(x-ox),snap(y-oy);box=origin[0]+ox,origin[1]+oy,width,height
        if min(origin)<0 or box[0]+width>beautify.MAX_COORD or box[1]+height>beautify.MAX_COORD:continue
        if exit_rect and intersects(box,exit_rect):continue
        if any(channel_hits(box,start,end) for start,end in channels):continue
        if any(intersects((box[0]-HORIZONTAL_GAP/2,box[1]-(16 if note else NODE_GAP)/2,
                           width+HORIZONTAL_GAP,height+(16 if note else NODE_GAP)),
                          (other[0]-HORIZONTAL_GAP/2,other[1]-(16 if note else NODE_GAP)/2,
                           other[2]+HORIZONTAL_GAP,other[3]+(16 if note else NODE_GAP))) for other,note in obstacles):continue
        overflow=(max(0,max(right,box[0]+width)-viewport['width'])+max(0,max(bottom,box[1]+height)-viewport['height'])) if viewport else 0
        choices.append(((bool(overflow),overflow,(max(right,box[0]+width)-left)*(max(bottom,box[1]+height)-top)),origin))
    return min(choices)[1] if choices else None


def _place_regular_archives(workflow, context, reserve, plan, put):
    main = [box for box in occupied_boxes(workflow, context=context) if box[1] not in context['archives']]
    graph=[node_geometry(node,context=context)['occupied'] for node in plan['nodes'].values()] or [(reserve['working_left'],plan['graph_top'],0,0)]
    obstacles=[(box[2:],box[0]=='Annotations') for box in main]
    for node in sorted((node for node in workflow.findall('Nodes/Item') if node in context['archives']), key=identity):
        shape = node_geometry(node, context=context)
        origin=archive_origin((shape['occupied'][0]-shape['body'][0],shape['occupied'][1]-shape['body'][1],*shape['occupied'][2:]),graph,obstacles,reserve['exit'],
                              [(start,end) for _,_,start,end in segments(workflow,context=context)])
        if origin is None:raise ValueError('No safe near-graph Archive position')
        put(node,*origin);obstacles.append((node_geometry(node,context=context)['occupied'],False))


def _regular_readability(workflow, context, endpoints, max_foreign=None):
    nodes = occupied_boxes(workflow, context)
    ordinary = [rect[2:] for rect in nodes if rect[0] == 'Nodes']
    height = max(y+h for _,y,_,h in ordinary) - min(y for _,y,_,_ in ordinary)
    segments_seen = segments(workflow, context)
    foreign = 0
    obstacles = [(identity(node), (x,y,w,h)) for tag,node,x,y,w,h in nodes if tag != 'Annotations']
    for tag,guid,start,end in segments_seen:
        edge = endpoints[tag,guid]
        foreign += sum(channel_hits(box,start,end) for node,box in obstacles if node not in (edge[0],edge[2]))
        if max_foreign is not None and foreign > max_foreign:
            return height, foreign, None
    lines = sorted({(start,end) for _,_,start,end in segments_seen})
    crossings = sum(crosses(line,other) for index,line in enumerate(lines) for other in lines[index+1:])
    return height, foreign, crossings


def _compact_regular_rows(workflow, context, reserve, plan, put):
    # Keep columns, order, notes and service anchors. A tall node contributes
    # to the spacing of its own row, without imposing its size on every row.
    rows = defaultdict(list)
    for guid,node in plan['nodes'].items():
        rows[plan['slots'][guid][1]].append((guid,node))
    if len(plan['nodes']) <= 10 or len(rows) < 2:
        return
    phase = plan['phase_y']
    cursor = plan['graph_top'] + 4
    local_centres = {}
    saved = {}
    for _,members in sorted(rows.items()):
        extents = []
        for guid,node in members:
            shape = node_geometry(node, context)
            _,y,_,h = shape['body']; _,top,_,height = shape['occupied']
            middle = y + h/2
            extents.append((middle-top,top+height-middle))
            saved[guid] = (beautify.position_element(node), y, h)
        center = snap(cursor + max(e[0] for e in extents) - phase) + phase
        for guid,_ in members:
            local_centres[guid] = center
        cursor = center + max(e[1] for e in extents) + NODE_GAP + 8
    original = {guid:plan['centres'][guid][1] for guid in saved}
    if max(original.values()) - max(local_centres.values()) < 128:
        return
    endpoints = {(tag,item.get('Guid')):beautify.endpoints(item)
                 for tag in beautify.LINK_CONTAINERS for item in workflow.findall(tag+'/Item')}
    baseline_height, baseline_foreign, baseline_crossings = _regular_readability(workflow,context,endpoints)
    archive_coordinates = [(node,beautify.geometry(beautify.position_element(node))[:2])
                           for node in workflow.findall('Nodes/Item') if node in context['archives']]
    committed = False
    try:
        # Fixed, deterministic candidates between the old and local step.
        # Reject changes that introduce occupied overlap, backward DAG edges,
        # note/navigation interference or additional modeled obstructions.
        samples = 64
        for units in range(samples, 0, -1):
            fraction = units / samples
            for guid,(position,_,height) in saved.items():
                target = nearest(original[guid] + fraction*(local_centres[guid]-original[guid]) - phase) + phase
                position.set('Top',str(nearest(target-height/2)))
            try:
                _place_regular_archives(workflow,context,reserve,plan,put)
            except ValueError:
                continue
            height, foreign, crossings = _regular_readability(workflow,context,endpoints,max_foreign=baseline_foreign)
            if height >= baseline_height or foreign > baseline_foreign or crossings > baseline_crossings:
                continue
            try:
                validate(workflow,context=context,check_reservations=True)
            except ValueError:
                continue
            committed = True
            return
    finally:
        if not committed:
            for position,y,_ in saved.values():
                position.set('Top',str(int(y)))
            for node,(x,y) in archive_coordinates:
                put(node,x,y)


def validate_compact_regular(workflow, context=None, *, common_note=None):
    context = context_for(workflow,context)
    validate(workflow,context=context,check_reservations=True)
    positions = [beautify.position_element(node) for _,node,*_ in occupied_boxes(workflow,context)]
    coordinates = [(position, beautify.geometry(position)[:2]) for position in positions]
    try:
        arrange(workflow,context=context,common_note=common_note,compact_regular=True)
        if any(beautify.geometry(p)[:2] != original for p,original in coordinates):
            raise ValueError('Regular compact positions differ from the deterministic layout')
    finally:
        for position,(x,y) in coordinates:
            position.set('Left',str(int(x))); position.set('Top',str(int(y)))
    return measure(workflow,context=context)


def arrange(workflow, context=None, *, common_note=None, nested=None, profile=None, compact_regular=False):
    context = context_for(workflow, context); reserve = reservations(workflow, context, nested)
    if common_note is not None:
        if not any(identity(note) == common_note for note in workflow.findall('Annotations/Item')): raise ValueError('Common note identity missing')
        context['common_notes'][workflow] = common_note
    if profile is not None:
        import adaptive_layout
        planned = adaptive_layout.plan(workflow, profile, context, nested, _capture_repair=True)
        for tag in (*beautify.NODE_CONTAINERS, 'Annotations'):
            for node in workflow.findall(tag+'/Item'):
                x, y = planned['notes' if tag=='Annotations' else 'positions'][identity(node)]
                position=beautify.position_element(node,create=True);position.set('Left',str(x));position.set('Top',str(y))
        _validate(workflow, context=context, regular=True, nested=nested, profile=profile,
                  _replay_repair=planned['_prepared'])
        return
    def put(node, x, y):
        x, y = nearest(x), nearest(y)
        if x < 0 or y < 0 or x > beautify.MAX_COORD or y > beautify.MAX_COORD: raise ValueError('Layered layout coordinate range exceeded')
        position = beautify.position_element(node,create=True); position.set('Left', str(x)); position.set('Top', str(y))
    notes=ordered_notes(workflow,context)
    cursor = reserve['working_top']
    for note in notes:
        put(note, reserve['working_left'], cursor)
        cursor = snap(cursor + beautify.geometry(beautify.position_element(note))[3] + NODE_GAP)
    plan = lattice(workflow, context, reserve)
    for guid, node in plan['nodes'].items():
        geometry = node_geometry(node, context=context); centre = plan['centres'][guid]
        put(node, centre[0] - geometry['body'][2] / 2, centre[1] - geometry['body'][3] / 2)
    # Linked channels stay wholly below the note block; native gutters remain.
    cursor = plan['graph_top']
    for node in workflow.findall('ServiceNodes/Item'):
        if identity(node) == GUID_OUTPUT_NODE: continue
        geometry = node_geometry(node, context=context); above = geometry['body'][1] - geometry['occupied'][1]
        put(node, 0, snap(cursor + above))
        occupied = node_geometry(node, context=context)['occupied']; cursor = snap(occupied[1] + occupied[3] + NODE_GAP)
    main_right = max([reserve['working_left'],
                      *[node_geometry(node, context=context)['occupied'][0] + node_geometry(node, context=context)['occupied'][2] for node in plan['nodes'].values()]])
    for node in workflow.findall('ServiceNodes/Item'):
        if identity(node) != GUID_OUTPUT_NODE: continue
        geometry = node_geometry(node, context=context)
        put(node, snap(main_right + HORIZONTAL_GAP + geometry['body'][0] - geometry['occupied'][0]),
            snap(plan['graph_top'] + geometry['body'][1] - geometry['occupied'][1]))
    _place_regular_archives(workflow,context,reserve,plan,put)
    validate(workflow, context=context, regular=True, nested=nested)
    if compact_regular:
        _compact_regular_rows(workflow,context,reserve,plan,put)


def occupied_boxes(workflow, context=None):
    boxes=[]
    for tag in (*beautify.NODE_CONTAINERS,'Annotations'):
        for node in workflow.findall(tag+'/Item'):
            rect=beautify.geometry(beautify.position_element(node)) if tag=='Annotations' else node_geometry(node, context=context)['occupied']
            boxes.append((tag,node,*rect))
    return boxes


def _validate(workflow, context=None, *, regular=False, nested=None, check_reservations=False, profile=None, _plan_sink=None, _replay_repair=None):
    context=context_for(workflow,context)
    boxes=occupied_boxes(workflow,context=context)
    for tag,node,x,y,w,h in boxes:
        pos=beautify.position_element(node)
        if pos is None or 'Left' not in pos.attrib or 'Top' not in pos.attrib:raise ValueError('Layered node/note position missing')
        bx,by,_,_=beautify.geometry(pos)
        if bx<0 or by<0 or not bx.is_integer() or not by.is_integer() or bx%8 or by%8:raise ValueError('Layered positions must use nonnegative 8px grid')
        if x<-CAPTION_WIDTH or y<0 or x+w>beautify.MAX_COORD or y+h>beautify.MAX_COORD:raise ValueError('Layered occupied geometry outside supported range')
        if tag in ('Nodes','Annotations') and (x<CONTENT_LEFT or y<CONTENT_TOP):
            error=ValueError('Ordinary content intersects reserved left/top bands')
            error.diagnostic={'code':'reserved_content_bands','container':tag,'node':identity(node),
                              'occupied':[x,y,w,h],'body':list(beautify.geometry(pos)),
                              'bounds':{'left':CONTENT_LEFT,'top':CONTENT_TOP}}
            raise error
    for index,first in enumerate(boxes):
        for second in boxes[index+1:]:
            if intersects(first[2:],second[2:]):raise ValueError('Layered body/caption/ports/notes overlap')
    metrics=measure(workflow,context=context,nested=nested)
    if metrics['backward_dag_edges']:raise ValueError('Layered dependency points backward between SCCs')
    if regular or check_reservations:
        if metrics['navigation_reservation_violations']:raise ValueError('Layered content intersects reserved exit navigation')
        if metrics['note_channel_intersections']:raise ValueError('Layered note intersects modeled link channel')
    if profile is not None:
        import adaptive_layout
        if _replay_repair is None:planned=adaptive_layout.plan(workflow,profile,context,nested)
        else:planned=adaptive_layout.plan(workflow,profile,context,nested,_replay_repair=_replay_repair)
        if _plan_sink is not None:_plan_sink.append(planned)
        for tag,node,x,y,w,h in boxes:
            expected=planned['notes' if tag=='Annotations' else 'positions'][identity(node)]
            if beautify.geometry(beautify.position_element(node))[:2] != expected:raise ValueError('Adaptive position differs from canonical profile')
        edges={(tag,item.get('Guid')):beautify.endpoints(item) for tag in beautify.LINK_CONTAINERS for item in workflow.findall(tag+'/Item')}
        for tag,guid,start,end in segments(workflow,context=context):
            edge=edges[tag,guid]
            if any(channel_hits(box[2:],start,end) for box in boxes if box[0]=='Annotations' or identity(box[1]) not in (edge[0],edge[2])):
                raise ValueError('Adaptive foreign link channel intersects content')
        return boxes
    if regular:
        reserve=metrics['content_reservation'];cursor=reserve['working_top']
        for note in ordered_notes(workflow,context):
            x,y,_,height=beautify.geometry(beautify.position_element(note))
            if x!=reserve['working_left'] or y!=cursor:raise ValueError('Layered note is outside the declared top-left note block')
            cursor=snap(cursor+height+NODE_GAP)
        if metrics['lattice']['max_quantization_residual']>4.000001:raise ValueError('Layered body centre deviates from ideal lattice')
        notes=workflow.findall('Annotations/Item')
        bottom=max((beautify.geometry(beautify.position_element(note))[1]+beautify.geometry(beautify.position_element(note))[3] for note in notes),default=0)
        if notes and any(box[3]<bottom+NODE_GAP for box in boxes if box[0] in beautify.NODE_CONTAINERS):raise ValueError('Layered graph or service band intrudes into top note block')
    return boxes



def validate(workflow, context=None, *, regular=False, nested=None, check_reservations=False, profile=None):
    return _validate(workflow,context,regular=regular,nested=nested,check_reservations=check_reservations,profile=profile)


def validate_and_measure(workflow, context=None, *, regular=False, nested=None, check_reservations=False, profile=None):
    planned=[]
    _validate(workflow,context,regular=regular,nested=nested,check_reservations=check_reservations,profile=profile,_plan_sink=planned)
    return _measure(workflow,context,nested=nested,profile=profile,_planned=planned[0] if planned else None)

def segments(workflow, context=None):
    nodes={identity(node):node for tag in beautify.NODE_CONTAINERS for node in workflow.findall(tag+'/Item')}
    result=[]
    for tag in beautify.LINK_CONTAINERS:
        for item in workflow.findall(tag+'/Item'):
            edge=beautify.endpoints(item)
            if not edge or edge[0] not in nodes or edge[2] not in nodes:continue
            import completion
            service=tag=='ServiceLinks' or completion.geometry_sync(nodes,edge,tag)
            start=port_anchor(nodes[edge[0]],edge[1],'Output',service,context=context);end=port_anchor(nodes[edge[2]],edge[3],'Input',service,context=context)
            if start is not None and end is not None:result.append((tag,item.get('Guid'),start,end))
    return result


def crosses(first,second):
    if set(first)&set(second):return False
    def orientation(a,b,c):return (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0])
    return orientation(*first,second[0])*orientation(*first,second[1])<0 and orientation(*second,first[0])*orientation(*second,first[1])<0


def _measure(workflow, context=None, *, nested=None, profile=None, _planned=None):
    context = context_for(workflow, context); reserve = reservations(workflow, context, nested)
    data = graph(workflow); feedback = []; backward = []; long = []
    for tag, guid, edge in data['edges']:
        if data['scc'][edge[0]] == data['scc'][edge[2]]: feedback.append(guid); continue
        source = node_geometry(data['nodes'][edge[0]], context=context)['body'][0]
        target = node_geometry(data['nodes'][edge[2]], context=context)['body'][0]
        if target <= source: backward.append(guid)
        if data['ranks'][edge[2]] - data['ranks'][edge[0]] > 1: long.append(guid)
    boxes = occupied_boxes(workflow, context=context)
    bounds = [min((box[2] for box in boxes), default=0), min((box[3] for box in boxes), default=0),
              max((box[2] + box[4] for box in boxes), default=0), max((box[3] + box[5] for box in boxes), default=0)]
    segments_seen = segments(workflow, context=context); lines = list(set((a, b) for _, _, a, b in segments_seen))
    crossings = sum(crosses(line, other) for number, line in enumerate(lines) for other in lines[number + 1:])
    collisions = sum(intersects(first[2:], second[2:]) for number, first in enumerate(boxes) for second in boxes[number + 1:])
    reserved = [{'container': tag, 'guid': identity(node), 'occupied': [x, y, w, h]} for tag, node, x, y, w, h in boxes
                if tag in ('Nodes', 'Annotations') and (x < CONTENT_LEFT or y < CONTENT_TOP)]
    navigation = [{'container': tag, 'guid': identity(node)} for tag, node, x, y, w, h in boxes
                  if reserve['exit'] and intersects((x, y, w, h), reserve['exit'])]
    note_channels = [{'note': identity(note), 'container': tag, 'link': guid} for note in workflow.findall('Annotations/Item')
                     for tag, guid, a, b in segments_seen if channel_hits(beautify.geometry(beautify.position_element(note)), a, b)]
    plan = lattice(workflow, context, reserve,data=data); centres = []
    for guid, node in plan['nodes'].items():
        x, y, w, h = node_geometry(node, context=context)['body']; actual = x + w / 2, y + h / 2; ideal = plan['centres'][guid]
        centres.append({'id': guid, 'column': plan['slots'][guid][0], 'row': plan['slots'][guid][1],
                        'ideal': list(ideal), 'actual': list(actual), 'residual': [actual[0] - ideal[0], actual[1] - ideal[1]]})
    unresolved = []
    if data['anchors']:
        for members in data['weak']:
            if members & data['anchors']: continue
            conflicts = translation_conflicts(fragment_geometry(workflow, members, context=context))
            if conflicts['foreign_channel_hits'] or conflicts['internal_channel_hits']: unresolved.append({'nodes': sorted(members), **conflicts})
    scope_nodes = set(beautify.node_map(workflow).values())
    archive_limits = [context['archive_records'][node] for node in sorted(scope_nodes,key=identity) if node in context.get('archive_records',{})]
    reference_limits = [context['reference_records'][node] for node in sorted(scope_nodes,key=identity) if node in context.get('reference_records',{})]
    adaptive = {}
    if profile is not None:
        import adaptive_layout
        planned=_planned if _planned is not None else adaptive_layout.plan(workflow,profile,context,nested)
        right=max((box[2]+box[4] for box in boxes),default=0);bottom=max((box[3]+box[5] for box in boxes),default=0)
        overflow={'width':max(0,right-profile['viewport']['width']),'height':max(0,bottom-profile['viewport']['height'])}
        adaptive={'adaptive':{**planned['metrics'],'right':right,'bottom':bottom,'overflow':overflow,'fits_viewport':not any(overflow.values())}}
    return {**adaptive, 'geometry_model': 'native-like body-origin/caption/ordered-port approximation', 'bbox': bounds, 'width': bounds[2] - bounds[0], 'height': bounds[3] - bounds[1],
            'backward_dag_edges': len(backward), 'backward_dag_edge_ids': backward, 'feedback_edges': len(feedback), 'feedback_edge_ids': feedback,
            'weak_components': len(data['weak']), 'long_skip_edges': len(long), 'port_anchor_crossings': crossings, 'occupied_collisions': collisions,
            'connected_layout_anchors': sorted(data['anchors']), 'compacted_ordinary_roots': data['compacted_roots'],
            'weak_component_model': 'ordinary nodes plus explicitly connected local Input/Output/Variables anchors',
            'unresolved_independent_channels': unresolved, 'content_reservation': reserve, 'content_reservation_violations': reserved,
            'navigation_reservation_violations': navigation, 'note_channel_intersections': note_channels,
            'separate_archives': sorted(identity(node) for node in scope_nodes if node in context['archives']), 'archive_layout_limitations': archive_limits,
            'proven_model_references': sorted(identity(node) for node in scope_nodes if node in context['model_references']),
            'reference_geometry_limitations': reference_limits,
            'lattice': {'pitch_x': plan['pitch_x'], 'pitch_y': plan['pitch_y'], 'phase_x': plan['phase_x'], 'phase_y': plan['phase_y'],
                        'centres': centres, 'max_quantization_residual': max((abs(value) for row in centres for value in row['residual']), default=0),
                        'quantization_bound': 4, 'native_centres_exact': False,
                        'row_order_evaluations': plan['row_order_evaluations'], 'row_order_limit': plan['row_order_limit']},
            'overflow_1600_width': bounds[2] - bounds[0] > 1600, 'overflow_1000_height': bounds[3] - bounds[1] > 1000,
            'rank_spacing': RANK_GAP, 'component_spacing': NODE_GAP, 'port_rows': 28, 'exact_native_routing': False}


def measure(workflow, context=None, *, nested=None, profile=None):
    return _measure(workflow,context,nested=nested,profile=profile)
