"""Bounded, source-shape-only layout planning. Does not mutate XML."""
from collections import defaultdict
import copy
import math
import random
import statistics

import beautify
import layered_layout
from boundary import GUID_OUTPUT_NODE


class NoSafeLayout(ValueError):
    def __init__(self, graph_blocked=False):
        super().__init__('No safe bounded adaptive layout')
        self.graph_blocked=graph_blocked


def _admissible_rank(inversions, overflow, viewport, soft):
    """Rank safe candidates; first four soft terms describe structural continuity.

    A real fit wins at equal inversions; among overflowing candidates retain
    column, skip/main and group-anchor coherence before shaving overflow.
    """
    return (inversions, int(any(overflow.values())), *soft[:4],
            max(overflow[axis]/viewport[axis] for axis in ('width','height')),
            sum(overflow.values()), *soft[4:])


def _compact_rank(inversions, overflow, viewport, soft):
    height, width, strategy = soft[7:10]
    return (int(any(overflow.values())), inversions,
            max(overflow[axis]/viewport[axis] for axis in ('width','height')),
            int(strategy != 'top'), width*height,
            *soft[:4], *soft[6:], *soft[4:6])


def require_profile(profile):
    beautify.exact_keys(profile, ['mode', 'viewport', 'presentation'], ['mode', 'viewport'])
    if profile['mode'] != 'adaptive':raise ValueError('Unsupported layout mode')
    if 'presentation' in profile and profile['presentation'] != 'compact':raise ValueError('Unsupported layout presentation')
    beautify.exact_keys(profile['viewport'], ['width', 'height'], ['width', 'height'])
    if any(type(value) not in (int, float) or not math.isfinite(value) or not 0 < value <= beautify.MAX_COORD
           for value in profile['viewport'].values()):raise ValueError('Invalid adaptive viewport dimensions')
    return profile


def plan(workflow, profile, context=None, nested=None, *, prepared=None, _capture_repair=False, _replay_repair=None):
    require_profile(profile)
    compact = profile.get('presentation') == 'compact'
    rank_candidate = _compact_rank if compact else _admissible_rank
    context = layered_layout.context_for(workflow, context)
    reserve = layered_layout.reservations(workflow, context, nested)
    if prepared is None:
        data = layered_layout.graph(workflow)
        nodes = beautify.node_map(workflow)
        shapes = {}
        for guid, node in nodes.items():
            local=copy.deepcopy(node);position=beautify.ensure(local,'Position');position.set('Left','0');position.set('Top','0')
            shape_context={**context,'model_references':{local} if node in context['model_references'] else set()}
            shape = layered_layout.node_geometry(local, context=shape_context);x, y, w, h = shape['body']
            ox, oy, ow, oh = shape['occupied']
            shapes[guid] = {'body': (w, h), 'rect': (ox-x, oy-y, ow, oh),
                            'left': w/2-(ox-x), 'right': ox-x+ow-w/2,
                            'above': h/2-(oy-y), 'below': oy-y+oh-h/2,
                            'anchors': {(direction,item.get('Guid'),service):layered_layout.port_anchor(local,item.get('Guid'),direction,service,context=shape_context)
                                        for direction in ('Input','Output') for service in (False,True)
                                        for item in local.findall(('Service' if service else '')+direction+'Ports/Item')}}
        ordinary = {guid for guid in data['ordinary'] if nodes[guid] not in context['archives']}
        blocks = []
        ordered_lattice=layered_layout.lattice(workflow,context,reserve,data=data);ordering=ordered_lattice['slots']
        for component in sorted(data['weak'], key=lambda members: min(members)):
            members = ordinary & component
            if not members:continue
            layers = defaultdict(list)
            for guid in sorted(members,key=lambda guid:(ordering[guid][1],guid)):layers[data['ranks'][guid]].append(guid)
            origin = min(layers)
            blocks.append((max(layers)-origin+1, max(map(len, layers.values())),
                           {guid: (rank-origin, row) for rank, values in layers.items() for row, guid in enumerate(values)}))
        edges = []
        for tag in beautify.LINK_CONTAINERS:
            for item in workflow.findall(tag+'/Item'):
                edge = beautify.endpoints(item)
                if not edge or edge[0] not in nodes or edge[2] not in nodes:continue
                import completion
                service=tag=='ServiceLinks' or completion.geometry_sync(nodes,edge,tag)
                offsets = []
                for guid, port, direction in ((edge[0], edge[1], 'Output'), (edge[2], edge[3], 'Input')):
                    offsets.append(shapes[guid]['anchors'].get((direction,port,service)))
                if all(offsets):edges.append((edge[0], edge[2], *offsets))
        branches=defaultdict(list)
        for item in workflow.findall('Links/Item'):
            edge=beautify.endpoints(item)
            if edge and edge[0] in ordinary and edge[2] in nodes:
                a=shapes[edge[0]]['anchors'].get(('Output',edge[1],False));b=shapes[edge[2]]['anchors'].get(('Input',edge[3],False))
                if a and b:branches[edge[0],edge[1]].append((edge[2],a,b))
        fanouts=[(source,port,targets) for (source,port),targets in sorted(branches.items())
                 if len(targets)>=2 and len({target for target,_,_ in targets})==len(targets)
                 and all(target in ordinary and data['ranks'][target]==data['ranks'][source]+1 and data['incoming'][target]=={source} for target,_,_ in targets)
                 and sum(key[0]==source and len(value)>=2 for key,value in branches.items())==1]
        flows=[(source,target,a,b) for source,target,a,b in edges if source in ordinary and target in ordinary and data['ranks'][source]<data['ranks'][target]]
        components={guid:number for number,members in enumerate(data['weak']) for guid in members}
        rank_members=defaultdict(set)
        for guid in ordinary:rank_members[components[guid],data['ranks'][guid]].add(guid)
        groups=[]
        for direction in ('fanout','join'):
            for owner in sorted(ordinary):
                links=[(target,a,b) if direction=='fanout' else (source,b,a) for source,target,a,b in flows
                       if (source==owner and data['ranks'][target]==data['ranks'][owner]+1 if direction=='fanout' else target==owner and data['ranks'][source]==data['ranks'][owner]-1)]
                neighbors={neighbor for neighbor,_,_ in links}
                exclusive=all((data['incoming'][neighbor] if direction=='fanout' else data['outgoing'][neighbor]) & ordinary=={owner} for neighbor in neighbors)
                if len(neighbors)>=2 and (len(rank_members[components[owner],data['ranks'][owner]])==1 or exclusive):
                    groups.append({'owner':owner,'direction':direction,'links':links,'neighbors':sorted(neighbors),'exclusive':exclusive})
        depth={}
        for guid in sorted(ordinary,key=lambda guid:(-data['ranks'][guid],guid)):
            depth[guid]=1+max((depth[target] for target in data['outgoing'][guid]&ordinary if data['ranks'][target]>data['ranks'][guid]),default=0)
        main=[]
        for source,target,a,b in flows:
            children=data['outgoing'][source]&ordinary;parents=data['incoming'][target]&ordinary
            primary_out=len(children)>1 and depth[target]>max((depth[child] for child in children if child!=target),default=0)
            primary_in=len(parents)>1 and data['ranks'][source]>max((data['ranks'][parent] for parent in parents if parent!=source),default=-1)
            if primary_out or primary_in or children=={target} and parents=={source}:main.append((source,target,a,b))
        main_pairs=defaultdict(list)
        for source,target,a,b in main:main_pairs[source,target].append((a,b))
        main=[(source,target,((min(a[0] for a,_ in links)+max(a[0] for a,_ in links))/2,(min(a[1] for a,_ in links)+max(a[1] for a,_ in links))/2),
              ((min(b[0] for _,b in links)+max(b[0] for _,b in links))/2,(min(b[1] for _,b in links)+max(b[1] for _,b in links))/2)) for (source,target),links in sorted(main_pairs.items())]
        prepared={'data':data,'nodes':nodes,'shapes':shapes,'blocks':blocks,'edges':edges,'ordering':ordering,'ordinary':ordinary,'fanouts':fanouts,
                  'groups':groups,'flows':flows,'depth':depth,'main':main,'components':components,
                  'row_order_evaluations':ordered_lattice['row_order_evaluations'],'row_order_limit':ordered_lattice['row_order_limit']}
    data=prepared['data'];nodes=prepared['nodes'];shapes=prepared['shapes'];blocks=prepared['blocks'];edges=prepared['edges'];ordering=prepared['ordering'];ordinary=prepared['ordinary']
    fanouts=prepared['fanouts']
    groups=prepared['groups'];flows=prepared['flows'];depth=prepared['depth'];main=prepared['main']
    components=prepared['components']
    skips=[edge for edge in flows if data['ranks'][edge[1]]>data['ranks'][edge[0]]+1]
    structured=bool(groups or skips)
    variants=((True,True),(True,False),(False,False)) if skips else ((True,False),(False,False)) if structured else ((False,False),)
    notes = sorted(workflow.findall('Annotations/Item'), key=lambda node: (layered_layout.identity(node) != context['common_notes'].get(workflow), layered_layout.identity(node)))
    note_shapes = [(layered_layout.identity(node), *beautify.geometry(beautify.position_element(node))[2:]) for node in notes]
    note_height = sum(height + layered_layout.NODE_GAP for _, _, height in note_shapes)
    note_width = max((width for _, width, _ in note_shapes), default=0)
    service_ids = [layered_layout.identity(node) for node in workflow.findall('ServiceNodes/Item')]
    content_ids = {layered_layout.identity(node) for tag in ('Nodes','Annotations')
                   for node in workflow.findall(tag+'/Item')}
    if _capture_repair or _replay_repair is not None:
        # A fresh preparation checks the graph, shapes and row ordering after
        # coordinates were written. Identical note sizes and macro inputs keep
        # the deterministic repair seed sequence and its template prefix.
        signature = (copy.deepcopy(profile), dict(reserve), list(note_shapes), list(service_ids), set(content_ids),
                     {key:value for key,value in prepared.items()
                      if key not in ('repair_seeds','repair_work','repair_debug','_repair_replay_signature')})
        if _replay_repair is not None and _replay_repair.get('_repair_replay_signature') == signature:
            prepared['repair_seeds'] = copy.deepcopy(_replay_repair.get('repair_seeds',{}))
        if _capture_repair:prepared['_repair_replay_signature'] = signature
    geometry_cache = {}
    cached_members = 0
    def group_geometry(members, dimension, low, high):
        nonlocal cached_members
        key=(tuple(members),dimension,low,high)
        if key in geometry_cache:return geometry_cache[key]
        def residual(phase):
            return max(abs(layered_layout.nearest(phase-shapes[guid]['body'][dimension]/2)+shapes[guid]['body'][dimension]/2-phase) for guid in members)
        phase=min(range(8),key=lambda phase:(residual(phase),phase))
        offsets={guid:layered_layout.nearest(phase-shapes[guid]['body'][dimension]/2)+shapes[guid]['body'][dimension]/2-phase for guid in members}
        before=max(shapes[guid][low]-offsets[guid] for guid in members)
        after=max(shapes[guid][high]+offsets[guid] for guid in members)
        result=(phase,offsets,before,after)
        size=len(members)
        if size<=16384:
            while geometry_cache and (len(geometry_cache)>=2048 or cached_members+size>16384):
                oldest=next(iter(geometry_cache));cached_members-=len(oldest[0]);del geometry_cache[oldest]
            geometry_cache[key]=result;cached_members+=size
        return result
    def centres(slots, top, gaps, compact_rows):
        columns = defaultdict(list);rows = defaultdict(list)
        for guid, (column, row) in slots.items():columns[column].append(guid);rows[row].append(guid)
        def axis(groups, start, low, high, dimension):
            result = {};cursor = start
            for number in sorted(groups):
                members = groups[number]
                phase,offsets,before,after=group_geometry(members,dimension,low,high)
                centre = layered_layout.snap(cursor+before-phase)+phase
                result[number] = centre;cursor = centre+after+gaps[dimension]
            return result
        xs = axis(columns, reserve['working_left'], 'left', 'right', 0)
        if not compact_rows:
            ys=axis(rows,top,'above','below',1)
            return {guid:(layered_layout.nearest(xs[column]-shapes[guid]['body'][0]/2),layered_layout.nearest(ys[row]-shapes[guid]['body'][1]/2)) for guid,(column,row) in slots.items()}
        # A row envelope is local to the columns it occupies. Disjoint rows
        # may interleave vertically while every shared column keeps its gap.
        # This avoids making a tall card widen empty space across the canvas.
        ys={};placed={}
        for row in sorted(rows):
            members=rows[row]
            phase,offsets,before,_=group_geometry(members,1,'above','below')
            centre=top+before
            for guid in members:
                x=layered_layout.nearest(xs[slots[guid][0]]-shapes[guid]['body'][0]/2)+shapes[guid]['rect'][0]
                right=x+shapes[guid]['rect'][2]
                for previous,(px,pright,bottom) in placed.items():
                    if max(x-pright,px-right)<gaps[0]:centre=max(centre,bottom+gaps[1]+shapes[guid]['above']-offsets[guid])
            centre=layered_layout.snap(centre-phase)+phase;ys[row]=centre
            for guid in members:
                x=layered_layout.nearest(xs[slots[guid][0]]-shapes[guid]['body'][0]/2)+shapes[guid]['rect'][0]
                placed[guid]=(x,x+shapes[guid]['rect'][2],centre+offsets[guid]+shapes[guid]['below'])
        return {guid: (layered_layout.nearest(xs[column]-shapes[guid]['body'][0]/2),
                       layered_layout.nearest(ys[row]-shapes[guid]['body'][1]/2)) for guid, (column, row) in slots.items()}
    graph_rejections=0
    admissible_count=fitting_count=0
    count=0
    def complete(slots, strategy, anchor, *, diagnostic=False, gaps=(layered_layout.HORIZONTAL_GAP,44), compact_rows=True, note_gap=44, align_fanout=False, corridor=False, corridor_option=None):
        nonlocal graph_rejections,count,admissible_count,fitting_count
        if corridor and corridor_option is None and not diagnostic:
            # Four common policies compete through the same full safety/score.
            # Apply one policy to all skips, never a Cartesian product of choices.
            choices=[complete(slots,strategy,anchor,gaps=gaps,compact_rows=compact_rows,note_gap=note_gap,
                              align_fanout=align_fanout,corridor=True,corridor_option=option) for option in range(4)]
            return min((choice for choice in choices if choice is not None),key=lambda choice:choice[0],default=None)
        if not diagnostic:
            if count>=64:return None
            count+=1
        top = reserve['working_top'] + (note_height-layered_layout.NODE_GAP+note_gap if note_shapes and strategy == 'top' and not diagnostic else 0)
        positions = centres(slots, top, gaps, compact_rows)
        base_positions=dict(positions);band=max(1,profile['viewport']['height']-top)
        def group_record(group):
            owner=group['owner'];neighbors=group['neighbors'];links=group['links']
            low=min(positions[neighbor][1] for neighbor in neighbors)
            high=max(positions[neighbor][1]+shapes[neighbor]['body'][1] for neighbor in neighbors)
            span=high-low;own=(min(a[1] for _,a,_ in links)+max(a[1] for _,a,_ in links))/2
            strategy='centre';anchor=(low+high)/2
            if group['direction']=='fanout':
                longest=sorted(neighbors,key=lambda neighbor:(-depth[neighbor],neighbor))
                if depth[longest[0]]>depth[longest[1]]:
                    active=[(a,b) for neighbor,a,b in links if neighbor==longest[0]]
                    own=(min(a[1] for a,_ in active)+max(a[1] for a,_ in active))/2
                    anchor=positions[longest[0]][1]+(min(b[1] for _,b in active)+max(b[1] for _,b in active))/2;strategy='main_continuation'
                elif span>band:
                    anchor=min(positions[neighbor][1]+b[1] for neighbor,_,b in links);strategy='upper_inlet'
            expected=slots[owner][0]+(1 if group['direction']=='fanout' else -1)
            dispersion=max(slots[neighbor][0] for neighbor in neighbors)-min(slots[neighbor][0] for neighbor in neighbors)+sum(abs(slots[neighbor][0]-expected) for neighbor in neighbors)
            return {'owner':owner,'direction':group['direction'],'neighbors':neighbors,'body_span':span,'usable_band':band,'strategy':strategy,
                    'anchor_offset':own,'requested_anchor_y':anchor,'column_dispersion':dispersion,
                    'group_anchor_residual':abs(positions[owner][1]+own-anchor)}
        alignment_offsets={}
        corridor_records=[]
        if align_fanout:
            ordered=sorted(groups,key=lambda group:(group['direction']=='join',-data['ranks'][group['owner']] if group['direction']=='fanout' else data['ranks'][group['owner']],group['owner']))
            for group in ordered:
                record=group_record(group)
                if record['column_dispersion']:continue
                owner=group['owner'];y=layered_layout.nearest(record['requested_anchor_y']-record['anchor_offset'])
                positions[owner]=(positions[owner][0],y)
            for source,target,a,b in sorted(main,key=lambda edge:(data['ranks'][edge[0]],data['ranks'][edge[1]],edge[0],edge[1])):
                y=layered_layout.nearest(positions[source][1]+a[1]-b[1]);positions[target]=(positions[target][0],y)
            if corridor:
                for source,target,a,b in skips:
                    left=positions[source][0]+a[0];right=positions[target][0]+b[0]
                    middle=[guid for guid in ordinary if components[guid]==components[source] and data['ranks'][source]<data['ranks'][guid]<data['ranks'][target]
                            and positions[guid][0]+shapes[guid]['rect'][0]<max(left,right) and positions[guid][0]+shapes[guid]['rect'][0]+shapes[guid]['rect'][2]>min(left,right)]
                    boxes=[(positions[guid][0]+shapes[guid]['rect'][0],positions[guid][1]+shapes[guid]['rect'][1],*shapes[guid]['rect'][2:]) for guid in middle]
                    source_y=positions[source][1]+a[1];target_y=positions[target][1]+b[1]
                    options=[source_y,target_y]
                    if boxes:options.extend((min(box[1] for box in boxes)-layered_layout.NODE_GAP,max(box[1]+box[3] for box in boxes)+layered_layout.NODE_GAP))
                    choices=[]
                    for option,y in enumerate(options):
                        proposal=dict(positions);proposal[source]=(positions[source][0],layered_layout.nearest(y-a[1]));proposal[target]=(positions[target][0],layered_layout.nearest(y-b[1]))
                        start=proposal[source][0]+a[0],proposal[source][1]+a[1];end=proposal[target][0]+b[0],proposal[target][1]+b[1]
                        if any(layered_layout.channel_hits(box,start,end) for box in boxes):continue
                        if option==corridor_option:choices.append(proposal)
                    if choices:
                        positions=choices[0]
                        corridor_records.append({'source':source,'target':target,'intermediate_nodes':sorted(middle),'candidate_count':len(options)})
            alignment_offsets={guid:positions[guid][1]-base_positions[guid][1] for guid in positions if positions[guid][1]!=base_positions[guid][1]}
        def rect(guid):
            x, y = positions[guid];ox, oy, w, h = shapes[guid]['rect'];return x+ox, y+oy, w, h
        cursor = top
        for guid in service_ids:
            if guid == GUID_OUTPUT_NODE:continue
            positions[guid] = (0, layered_layout.snap(cursor-shapes[guid]['rect'][1]))
            box = rect(guid);cursor = layered_layout.snap(box[1]+box[3]+layered_layout.NODE_GAP)
        service_boxes = [rect(guid) for guid in positions]
        right = max((box[0]+box[2] for box in service_boxes), default=reserve['working_left'])
        for guid in service_ids:
            if guid != GUID_OUTPUT_NODE:continue
            positions[guid] = (layered_layout.snap(right+layered_layout.HORIZONTAL_GAP-shapes[guid]['rect'][0]),
                               layered_layout.snap(top-shapes[guid]['rect'][1]))
        position_boxes = {guid:rect(guid) for guid in positions}
        main_right = max((box[0]+box[2] for box in position_boxes.values()), default=reserve['working_left'])
        main_bottom = max((box[1]+box[3] for box in position_boxes.values()), default=top)
        note_x, note_y = (reserve['working_left'], reserve['working_top']) if strategy == 'top' else anchor(positions, rect, main_right, main_bottom)
        note_positions = {};note_boxes = []
        for guid, width, height in ([] if diagnostic else note_shapes):
            note_positions[guid] = (layered_layout.snap(note_x), layered_layout.snap(note_y))
            note_boxes.append((guid, (*note_positions[guid], width, height)))
            note_y = layered_layout.snap(note_y+height+layered_layout.NODE_GAP)
        graph_boxes=[position_boxes[guid] for guid in ordinary] or [(reserve['working_left'],top,0,0)]
        for guid in sorted(set(nodes)-positions.keys()):
            origin=layered_layout.archive_origin(shapes[guid]['rect'],graph_boxes,
                       [(position_boxes[other],False) for other in positions]+[(box,True) for _,box in note_boxes],reserve['exit'],
                       [((positions[source][0]+a[0],positions[source][1]+a[1]),(positions[target][0]+b[0],positions[target][1]+b[1])) for source,target,a,b in edges],profile['viewport'])
            if origin is None:return None
            positions[guid]=origin
            position_boxes[guid]=rect(guid)
        boxes = list(position_boxes.items())
        all_boxes = boxes + note_boxes
        if any(not all(math.isfinite(value) for value in box) or box[1]<0 or box[0]+box[2]>beautify.MAX_COORD or box[1]+box[3]>beautify.MAX_COORD for _, box in all_boxes):return None
        reserved=sum(box[0]<layered_layout.CONTENT_LEFT or box[1]<layered_layout.CONTENT_TOP
                     for guid,box in all_boxes if guid in content_ids)
        if reserved and not diagnostic:return None
        channels=[];violations=reserved;forward=0;foreign=0;conflicted=set()
        for source, target, a, b in edges:
            start = (positions[source][0]+a[0], positions[source][1]+a[1]);end = (positions[target][0]+b[0], positions[target][1]+b[1])
            if source in data['scc'] and target in data['scc'] and data['scc'][source]!=data['scc'][target] and end[0]<=start[0]:forward+=1;violations+=5
            # A one-pixel allowance around the 8-pixel channel envelope keeps
            # floating-point boundary cases for the exact clipping predicate.
            left=min(start[0],end[0]);right=max(start[0],end[0])
            top_edge=min(start[1],end[1]);bottom=max(start[1],end[1])
            blockers=[guid for guid,box in boxes if guid not in (source,target)
                      and left<=box[0]+box[2]+9 and right>=box[0]-9
                      and top_edge<=box[1]+box[3]+9 and bottom>=box[1]-9
                      and layered_layout.channel_hits(box,start,end)]
            if blockers:conflicted.update((source,target,*blockers))
            hits=len(blockers);foreign+=hits;violations+=hits
            channels.append((start,end))
        if violations and not diagnostic:graph_rejections+=1;return None
        violations+=sum(layered_layout.channel_hits(box,start,end) for start,end in channels for _,box in note_boxes)
        # Expanding both envelopes by half the common clearance checks the real
        # occupied gap, including captions and ports, rather than body boxes.
        pair_conflicts=0
        expanded=[]
        for guid,(x,y,w,h) in all_boxes:
            gx,gy=gaps
            expanded.append((guid,(x-gx/2,y-gy/2,w+gx,h+gy),
                             (x-gx/2,y-note_gap/2,w+gx,h+note_gap)))
        for number,(guid,normal,note) in enumerate(expanded):
            for other,other_normal,other_note in expanded[number+1:]:
                note_pair=guid in note_positions or other in note_positions
                if layered_layout.intersects(note if note_pair else normal,
                                             other_note if note_pair else other_normal):pair_conflicts+=1
        violations+=pair_conflicts
        violations+=sum(bool(reserve['exit'] and layered_layout.intersects(box,reserve['exit'])) for _,box in all_boxes)
        if violations and not diagnostic:return None
        # Native input gutters may extend left of zero. Every positive right
        # and bottom coordinate still counts against the visible viewport.
        width = max((box[0]+box[2] for _,box in all_boxes), default=0)
        height = max((box[1]+box[3] for _, box in all_boxes), default=0)
        overflow = {'width': max(0, width-profile['viewport']['width']), 'height': max(0, height-profile['viewport']['height'])}
        if diagnostic:
            allowance=128 if note_shapes else 0
            extra=max(0,width-profile['viewport']['width'])+max(0,height+allowance+layered_layout.NODE_GAP-profile['viewport']['height'])
            cost=violations*100000000+extra*10000+width*height/10000+height/20
            return cost,violations,width,height,{'forward':forward,'foreign':foreign,'gaps':pair_conflicts,'reserved_content_bands':reserved,'conflicted':sorted(conflicted)}
        fits = not any(overflow.values())
        admissible_count+=1
        fitting_count+=int(fits)
        inversions=layered_layout.endpoint_order_inversions([((components[source],slots[source][0],slots[target][0]),positions[source][1]+a[1],positions[target][1]+b[1])
                    for source,target,a,b in edges if source in ordinary and target in ordinary and data['ranks'][source]<data['ranks'][target]])
        fanout_alignment=[{'source':source,'port':port,'targets':sorted(target for target,_,_ in targets),
                           'column_dispersion':max(slots[target][0] for target,_,_ in targets)-min(slots[target][0] for target,_,_ in targets),
                           'port_residual':abs(positions[source][1]+targets[0][1][1]-statistics.median(positions[target][1]+b[1] for target,_,b in targets))}
                          for source,port,targets in fanouts]
        group_alignment=[group_record(group) for group in groups]
        main_residual=sum(abs(positions[source][1]+a[1]-positions[target][1]-b[1]) for source,target,a,b in main)
        skip_residual=sum(abs(positions[source][1]+a[1]-positions[target][1]-b[1]) for source,target,a,b in skips)
        length=sum(abs(positions[target][0]+b[0]-positions[source][0]-a[0])+abs(positions[target][1]+b[1]-positions[source][1]-a[1]) for source,target,a,b in edges)
        score = rank_candidate(inversions,overflow,profile['viewport'],(sum(row['column_dispersion'] for row in group_alignment),skip_residual,main_residual,
                 sum(row['group_anchor_residual'] for row in group_alignment), layered_layout.HORIZONTAL_GAP+44-sum(gaps), 44-note_gap,
                 length,
                 height, width, strategy, tuple(sorted(positions.items()))))
        row_centers=defaultdict(list);column_centers=defaultdict(list)
        for guid,(column,row) in slots.items():
            row_centers[row].append(positions[guid][1]-alignment_offsets.get(guid,0)+shapes[guid]['body'][1]/2)
            column_centers[column].append(positions[guid][0]+shapes[guid]['body'][0]/2)
        center_error=max(((max(values)-min(values))/2 for values in [*row_centers.values(),*column_centers.values()]),default=0)
        horizontal=[max(b[0]-a[0]-a[2],a[0]-b[0]-b[2]) for number,(_,a) in enumerate(boxes) for _,b in boxes[number+1:]
                    if a[1]<b[1]+b[3] and b[1]<a[1]+a[3]]
        vertical=[max(b[1]-a[1]-a[3],a[1]-b[1]-b[3]) for number,(_,a) in enumerate(boxes) for _,b in boxes[number+1:]
                  if a[0]<b[0]+b[2] and b[0]<a[0]+a[2]]
        return score, positions, note_positions, {'strategy': strategy, 'fits_viewport': fits, 'overflow': overflow,
                                                'viewport': dict(profile['viewport']), 'right': width, 'bottom': height,
                                                'gaps':{'horizontal':gaps[0],'vertical':gaps[1]},'envelope_mode':'local' if compact_rows else 'global','note_gap':note_gap,'max_center_quantization_error':center_error,
                                                'alignment_offsets':alignment_offsets,'fanout_alignment':fanout_alignment,'channel_length':length,
                                                'group_alignment':group_alignment,'group_alignment_basis':'unique-neighbor BODY envelope and active own-port span; geometry-dependent viewport band',
                                                'main_continuation_residual':main_residual,
                                                'longskip_anchor_residual':skip_residual,'longskip_corridors':corridor_records,
                                                'fanout_alignment_metric_basis':'legacy single-port median-inlet residual; structured groups use the separate BODY-envelope record',
                                                'endpoint_order_inversions':inversions,'crossing_metric_basis':'endpoint-order inversions within common actual slot-column pairs of one connected component; exact shared anchors do not count',
                                                'centre_alignment_basis':'body lattice after declared per-node port-alignment offsets',
                                                'minimum_node_gaps':{'horizontal':min(horizontal,default=None),'vertical':min(vertical,default=None)}}
    widths = sorted(set([max((width for width, _, _ in blocks), default=1),
                         *[max(1, min(sum(width for width, _, _ in blocks), number)) for number in range(1, 9)]]))[:8]
    arrangements=[]
    for limit in widths:
        slots={};column=row=row_height=0
        for width,height,local in blocks:
            if column and column+width>limit:row+=row_height;column=0;row_height=0
            slots.update({guid:(column+x,row+y) for guid,(x,y) in local.items()})
            column+=width;row_height=max(row_height,height)
        if slots not in arrangements:arrangements.append(slots)
    initial={};prefit=False
    for slots in arrangements:
        for aligned,corridor in variants:
            choice=complete(slots,'top',None,align_fanout=aligned,corridor=corridor);initial[tuple(sorted(slots.items())),aligned,corridor]=choice
            if choice is not None and choice[3]['fits_viewport']:prefit=True
    # A legal tighter TOP gap can make the coherent original matrix fit.
    # Test up to two of its best matrices before spending repair work, retaining
    # the same full-macro cap and all old repair seeds for cases that need them.
    coherent=sorted(arrangements,key=lambda slots:min((choice[0] for key,choice in initial.items()
                    if key[0]==tuple(sorted(slots.items())) and choice is not None),default=(math.inf,)))
    if compact:
        # Reserve macro budget for repaired matrices when the initial graph
        # has no admissible arrangement. Legacy retries remain unchanged.
        admissible={key[0] for key,choice in initial.items() if choice is not None}
        coherent=[slots for slots in coherent if tuple(sorted(slots.items())) in admissible]
    for slots in coherent[:2]:
        for aligned,corridor in variants:
            choice=complete(slots,'top',None,note_gap=16,align_fanout=aligned,corridor=corridor)
            initial[tuple(sorted(slots.items())),aligned,corridor,16]=choice
            if choice is not None and choice[3]['fits_viewport']:prefit=True
    repair_eligible=2<=len(ordinary)<=20 and bool(edges)
    if compact and (prefit or not repair_eligible):
        for vertical_gap in (32,24):
            for slots in coherent[:2]:
                for aligned,corridor in variants:
                    if count>=64:break
                    choice=complete(slots,'top',None,gaps=(layered_layout.HORIZONTAL_GAP,vertical_gap),note_gap=16,
                                    align_fanout=aligned,corridor=corridor)
                    initial[tuple(sorted(slots.items())),aligned,corridor,16,vertical_gap]=choice
                    if choice is not None and choice[3]['fits_viewport']:prefit=True
    templates=[];repair_candidates=[];repair_evaluations=0;repair_this_call=0;repair_limit=8192
    if not prefit and repair_eligible:
        repair_key=(profile['viewport']['width'],profile['viewport']['height'],reserve['working_left'],reserve['working_top'],reserve['nested'],reserve['exit'],bool(note_shapes),compact)
        seed_cache=prepared.setdefault('repair_seeds',{}).setdefault(repair_key,{})
        widths_seen=sorted(shapes[guid]['rect'][2] for guid in ordinary)
        base_columns=max(1,min(len(ordinary),int((profile['viewport']['width']-reserve['working_left']+layered_layout.HORIZONTAL_GAP)/(widths_seen[len(widths_seen)//2]+layered_layout.HORIZONTAL_GAP))))
        base_rows=max(2,min(6,math.ceil(len(ordinary)/max(1,base_columns))+1))
        feasible=len(set(data['ranks'][guid] for guid in ordinary))<=base_columns
        for seed in (range(8) if feasible else (6,7)):
            gaps=(layered_layout.HORIZONTAL_GAP,(44,44,32,32,32,32,24,24)[seed])
            # Reserve two existing seeds for safe overflow rather than making
            # viewport width a restriction on available graph arrangements.
            columns=base_columns if seed<6 else min(len(ordinary),max(base_columns+1,len(set(data['ranks'][guid] for guid in ordinary))+1)) if seed==6 else len(ordinary)
            rows=base_rows if seed<6 else max(base_rows,4 if seed==6 else 6)
            configuration=(seed,columns,rows,gaps)
            cached=seed_cache.get(configuration)
            if cached is not None:
                best_slots,local_best,seed_evaluations=cached
            else:
                seed_evaluations=0
                rng=random.Random(seed);spread=1+seed%3;slots={};base=0
                for component in sorted(data['weak'],key=lambda members:min(members)):
                    members=ordinary&component
                    if not members:continue
                    layers=defaultdict(list)
                    for guid in sorted(members,key=lambda guid:(ordering[guid][1],guid)):layers[data['ranks'][guid]].append(guid)
                    skipped_ranks={rank for source,target,_,_ in edges if source in members and target in members
                           for rank in range(data['ranks'][source]+1,data['ranks'][target])}
                    for rank,values in sorted(layers.items()):
                        for number,guid in enumerate(values):slots[guid]=(base+number%spread,(number//spread+(rank in skipped_ranks))%rows)
                        base+=min(spread,len(values))
                slots={guid:(min(columns-1,column),row) for guid,(column,row) in slots.items()}
                if templates:slots=dict(templates[-1][0])
                order=sorted(slots);current=complete(slots,'top',None,diagnostic=True,gaps=gaps,compact_rows=False);seed_evaluations+=1
                if current is None:
                    seed_cache[configuration]=(None,None,seed_evaluations)
                    prepared['repair_work']=prepared.get('repair_work',0)+seed_evaluations
                    repair_this_call+=seed_evaluations;repair_evaluations+=seed_evaluations
                    continue
                best_slots=dict(slots);local_best=current
                for step in range(1021):
                    if seed<2:
                        guid=order[rng.randrange(len(order))];proposal=dict(slots)
                        cell=(rng.randrange(columns),rng.randrange(rows))
                    else:
                        offenders=[guid for guid in current[4]['conflicted'] if guid in slots]
                        pool=offenders if offenders and rng.random()<.75 else order
                        guid=pool[rng.randrange(len(pool))];proposal=dict(slots)
                        mode=rng.random()
                        cell=(slots[guid][0] if mode<.5 else rng.randrange(columns),slots[guid][1] if .5<=mode<.75 else rng.randrange(rows))
                        sinks=[key for key in order if not data['outgoing'][key]]
                        if len(sinks)>1 and mode>.9:
                            target=max(sinks,key=lambda key:(shapes[key]['body'][1],key))
                            guid=max((key for key in sinks if key!=target),key=lambda key:(shapes[key]['body'][1],key))
                            cell=(slots[guid][0],slots[target][1])
                    other=next((key for key,value in proposal.items() if value==cell and key!=guid),None)
                    if other is not None:proposal[other]=proposal[guid]
                    proposal[guid]=cell
                    measured=complete(proposal,'top',None,diagnostic=True,gaps=gaps,compact_rows=False);seed_evaluations+=1
                    if measured is None:continue
                    temperature=max(100,60000000*(1-step/1023))
                    if measured[0]<=current[0] or rng.random()<math.exp(min(0,(current[0]-measured[0])/temperature)):
                        slots=proposal;current=measured
                    if measured[0]<local_best[0]:best_slots=proposal;local_best=measured
                    if ((not compact or step>=63) and local_best[1]==0 and
                            local_best[2]<=profile['viewport']['width'] and
                            local_best[3]+(172 if note_shapes else 0)<=profile['viewport']['height']):break
                seed_cache[configuration]=(dict(best_slots),local_best,seed_evaluations)
                prepared['repair_work']=prepared.get('repair_work',0)+seed_evaluations
                repair_this_call+=seed_evaluations
            repair_evaluations+=seed_evaluations
            if local_best is None:continue
            prepared.setdefault('repair_debug',[]).append({'seed':seed,'best':local_best,'slots':dict(best_slots),'gaps':gaps})
            if local_best[1]==0:templates.append((best_slots,gaps,False))
            fitting=None
            if local_best[1]==0:
                fitting=complete(best_slots,'top',None,gaps=gaps,compact_rows=False,note_gap=16 if compact else 44)
                if fitting is not None:repair_candidates.append(fitting)
                if fitting is None or (not compact and not fitting[3]['fits_viewport']):
                    fitting=complete(best_slots,'top',None,gaps=gaps,compact_rows=False,note_gap=44 if compact else 16)
                    if fitting is not None:repair_candidates.append(fitting)
            if fitting is not None and fitting[3]['fits_viewport'] and (not compact or seed>=2):break
    # Proven safe repair results remain eligible even when no macro budget
    # remains to evaluate their templates again. Keep both attempted TOP gaps.
    best=min((choice for choice in [*initial.values(),*repair_candidates] if choice is not None),key=lambda choice:choice[0],default=None);seen_slots=set()
    anchors = [lambda positions, rect, right, bottom: (layered_layout.snap(right+layered_layout.NODE_GAP), reserve['working_top']),
               lambda positions, rect, right, bottom: (reserve['working_left'], layered_layout.snap(bottom+layered_layout.NODE_GAP))]
    for index in range(5):
        anchors.append(lambda positions, rect, right, bottom, index=index:
                       (layered_layout.snap(reserve['working_left']+index*(note_width+layered_layout.NODE_GAP)), reserve['working_top']))
    # Tighter TOP versions of original matrices already competed above.
    # Repairs retain up to eight matrices with bounded TOP/free-zone placements.
    for slots,gaps,compact_rows in (templates if templates else [(slots,(layered_layout.HORIZONTAL_GAP,44),True) for slots in arrangements])[:8]:
        signature=(tuple(sorted(slots.items())),gaps,compact_rows)
        if signature in seen_slots:continue
        seen_slots.add(signature)
        for strategy,anchor,note_gap in [('top',None,44),('top',None,16),*[('free-zone',anchor,44) for anchor in anchors[:6]]]:
            if strategy!='top' and best is not None and best[3]['fits_viewport'] and best[3]['strategy']=='top':break
            for aligned,corridor in variants:
                key=tuple(sorted(slots.items())),aligned,corridor
                if strategy=='top' and gaps==(layered_layout.HORIZONTAL_GAP,44) and compact_rows and note_gap==44 and key in initial:choice=initial[key]
                else:
                    if count>=64:break
                    choice=complete(slots,strategy,anchor,gaps=gaps,compact_rows=compact_rows,note_gap=note_gap,align_fanout=aligned,corridor=corridor)
                if choice is not None and (best is None or choice[0]<best[0]):best=choice
    if best is None:
        error=NoSafeLayout(graph_rejections==count);error.details=prepared.get('repair_debug',[]);error.prepared=prepared;raise error
    return {'_prepared':prepared,'positions': best[1], 'notes': best[2], 'metrics': {**best[3], 'candidate_count': count+repair_evaluations, 'candidate_limit': 64+repair_limit,
                                                            'admissible_candidate_count':admissible_count,'fitting_candidate_count':fitting_count,
                                                            'fit_search_basis':'evaluated admissible candidates only; zero is not an impossibility proof',
                                                            'macro_evaluations':count,'macro_limit':64,'repair_evaluations':repair_evaluations,'repair_limit':repair_limit,
                                                            'repair_evaluations_this_call':repair_this_call,'repair_evaluations_total':prepared.get('repair_work',0),
                                                            'layout_eval_count':count+repair_evaluations,
                                                            'row_order_evaluations':prepared['row_order_evaluations'],'row_order_limit':prepared['row_order_limit'],
                                                            'shape_count': len(shapes), 'arrangement_count': len(seen_slots), 'native_geometry_exact': False}}
