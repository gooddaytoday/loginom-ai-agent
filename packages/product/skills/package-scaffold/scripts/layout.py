"""Regular layered geometry for fresh scenario DAGs, evaluated offline."""


from collections import defaultdict
import copy
import math
import statistics
import textwrap

import geometry_xml
from native import GUID_INPUT_NODE, GUID_OUTPUT_NODE, GUID_VARS_NODE
from text_geometry import TextEstimate
from note_format import note_height, note_size


class ChannelCollision(ValueError):
    """A modeled link obstructs the occupied envelope of another node."""


RANK_GAP = 130


NODE_GAP = 44


HORIZONTAL_GAP = 64


CAPTION_WIDTH = 116


FONT_SIZE = 13.5


LINE_HEIGHT = 18


CONTENT_LEFT = 128


CONTENT_TOP = 80


def snap(value):
    return math.ceil(value / 8) * 8


def identity(node):
    return node.get('Guid') or node.get('__baseGuid')


def label_lines(node):
    label = node.get('DisplayName') or node.get('Name') or identity(node) or ''
    lines = textwrap.wrap(label, 16, replace_whitespace=False) or ['']
    if len(lines) > 3:
        lines = lines[:3]
        lines[-1] = lines[-1][:15] + '…'
    return lines


def node_geometry(node, context=None):
    pos = geometry_xml.position_element(node)
    x, y, explicit_w, explicit_h = geometry_xml.geometry(pos) if pos is not None else (0.0, 0.0, 56.0, 56.0)
    inputs = node.findall('InputPorts/Item')
    outputs = node.findall('OutputPorts/Item')
    count = max(len(inputs), len(outputs))
    generic = node.find('Component/Engine/ModelUnit/WorkFlow') is not None or identity(node) in geometry_xml.SERVICE_IDS or node in (context or {}).get('model_references', set())
    width = max(56, explicit_w if pos is not None and pos.get('Width') else 56)
    height = max(76 if generic else 56, 28 * count + 20 if count else 0, explicit_h if pos is not None and pos.get('Height') else 0)
    lines = label_lines(node)
    caption_w = min(CAPTION_WIDTH, max(24, max((len(line) for line in lines)) * 7.2))
    caption_h = len(lines) * LINE_HEIGHT
    caption = (x + width / 2 - caption_w / 2, y - caption_h - 8, caption_w, caption_h)
    ports = []
    for direction, values in [('Input', inputs), ('Output', outputs)]:
        stack = 28 * len(values) - 4 if values else 0
        top = y + (height - stack) / 2
        for index, port in enumerate(values):
            px = x - 15 if direction == 'Input' else x + width
            ports.append({'guid': port.get('Guid'), 'direction': direction, 'rect': (px, top + 28 * index, 15, 24), 'anchor': (px if direction == 'Input' else px + 15, top + 28 * index + 12)})
    rectangles = [(x, y, width, height), caption, *[port['rect'] for port in ports]]
    left = min((rect[0] for rect in rectangles))
    top = min((rect[1] for rect in rectangles))
    right = max((rect[0] + rect[2] for rect in rectangles))
    bottom = max((rect[1] + rect[3] for rect in rectangles))
    return {'body': (x, y, width, height), 'caption': caption, 'occupied': (left, top, right - left, bottom - top), 'ports': ports, 'label_lines': lines, 'font_size': FONT_SIZE}


def port_anchor(node, guid, direction, service=False, context=None):
    geometry = node_geometry(node, context=context)
    if not service:
        return next((port['anchor'] for port in geometry['ports'] if port['guid'] == guid and port['direction'] == direction), None)
    values = node.findall('Service' + direction + 'Ports/Item')
    index = next((index for index, port in enumerate(values) if port.get('Guid') == guid), None)
    if index is None:
        return None
    x, y, w, h = geometry['body']
    return (x if direction == 'Input' else x + w, y + min(h - 4, 4 + index * 8))


def intersects(first, second):
    return first[0] < second[0] + second[2] and first[0] + first[2] > second[0] and (first[1] < second[1] + second[3]) and (first[1] + first[3] > second[1])


def channel_hits(rect, start, end):
    left, top, width, height = rect
    left -= 8
    top -= 8
    width += 16
    height += 16
    low, high = (0.0, 1.0)
    x = start[0]
    dx = end[0] - start[0]
    right = left + width
    y = start[1]
    dy = end[1] - start[1]
    bottom = top + height
    if not dx:
        if x < left or x > right:
            return False
    else:
        first = (left - x) / dx
        second = (right - x) / dx
        if second < first:
            first, second = (second, first)
        if first > low:
            low = first
        if second < high:
            high = second
        if low > high:
            return False
    if not dy:
        if y < top or y > bottom:
            return False
    else:
        first = (top - y) / dy
        second = (bottom - y) / dy
        if second < first:
            first, second = (second, first)
        if first > low:
            low = first
        if second < high:
            high = second
        if low > high:
            return False
    return True


def graph(workflow):
    ordinary = {identity(node): node for node in workflow.findall('Nodes/Item')}
    local = {**ordinary, **{identity(node): node for node in workflow.findall('ServiceNodes/Item') if identity(node) in {GUID_INPUT_NODE, GUID_OUTPUT_NODE, GUID_VARS_NODE}}}
    raw = []
    connected = set()
    for tag in geometry_xml.LINK_CONTAINERS:
        for link in workflow.findall(tag + '/Item'):
            edge = geometry_xml.endpoints(link)
            if edge and edge[0] in local and (edge[2] in local):
                raw.append((tag, link.get('Guid'), edge))
                connected.update((edge[0], edge[2]))
    nodes = {**ordinary, **{guid: node for guid, node in local.items() if guid in connected}}
    edges = []
    outgoing = {guid: set() for guid in nodes}
    incoming = {guid: set() for guid in nodes}
    for tag, guid, edge in raw:
        edges.append((tag, guid, edge))
        outgoing[edge[0]].add(edge[2])
        incoming[edge[2]].add(edge[0])
    visited = set()
    finish = []
    for start in sorted(nodes):
        if start in visited:
            continue
        stack = [(start, False)]
        while stack:
            current, done = stack.pop()
            if done:
                finish.append(current)
                continue
            if current in visited:
                continue
            visited.add(current)
            stack.append((current, True))
            stack.extend(((target, False) for target in sorted(outgoing[current], reverse=True) if target not in visited))
    components = []
    owner = {}
    for start in reversed(finish):
        if start in owner:
            continue
        number = len(components)
        members = []
        pending = [start]
        while pending:
            current = pending.pop()
            if current in owner:
                continue
            owner[current] = number
            members.append(current)
            pending.extend(incoming[current] - owner.keys())
        components.append(sorted(members))
    successors = {number: set() for number in range(len(components))}
    predecessors = {number: set() for number in successors}
    for source, targets in outgoing.items():
        for target in targets:
            if owner[source] != owner[target]:
                successors[owner[source]].add(owner[target])
                predecessors[owner[target]].add(owner[source])
    ranks = {}
    pending = sorted((number for number in successors if not predecessors[number]))
    while pending:
        number = pending.pop(0)
        ranks[number] = max((ranks[p] + 1 for p in predecessors[number]), default=0)
        for target in sorted(successors[number]):
            if target not in ranks and target not in pending and (predecessors[target] <= ranks.keys()):
                pending.append(target)
    compacted = []
    for guid in sorted(ordinary):
        number = owner[guid]
        if incoming[guid] or len(components[number]) != 1 or (not successors[number]):
            continue
        candidate = min((ranks[target] for target in successors[number])) - 1
        if candidate > ranks[number]:
            ranks[number] = candidate
            compacted.append(guid)
    weak = []
    seen = set()
    for start in sorted(nodes):
        if start in seen:
            continue
        members = set()
        pending = [start]
        while pending:
            current = pending.pop()
            if current in members:
                continue
            members.add(current)
            pending.extend((incoming[current] | outgoing[current]) - members)
        seen.update(members)
        weak.append(members)
    return {'nodes': nodes, 'ordinary': ordinary, 'anchors': set(nodes) - set(ordinary), 'edges': edges, 'scc': owner, 'components': components, 'ranks': {guid: ranks[owner[guid]] for guid in nodes}, 'incoming': incoming, 'outgoing': outgoing, 'weak': weak, 'compacted_roots': compacted}


def reservations(workflow, context=None, nested=None):
    """The same conservative UI envelope is used by arrangement and checks."""
    parent = workflow.getparent()
    is_nested = nested if nested is not None else parent is None or parent.tag != 'Unit'
    exit_rect = (CONTENT_LEFT, 24, 320, 56) if is_nested else None
    service_right = max((node_geometry(node, context=context)['occupied'][0] + node_geometry(node, context=context)['occupied'][2] - node_geometry(node, context=context)['body'][0] for node in workflow.findall('ServiceNodes/Item') if identity(node) != GUID_OUTPUT_NODE), default=CONTENT_LEFT - HORIZONTAL_GAP)
    return {'left': CONTENT_LEFT, 'top': CONTENT_TOP, 'working_left': snap(max(CONTENT_LEFT, service_right + HORIZONTAL_GAP)), 'working_top': snap(max(CONTENT_TOP, exit_rect[1] + exit_rect[3] + NODE_GAP if exit_rect else CONTENT_TOP)), 'nested': is_nested, 'ancestry_known': parent is not None or nested is not None, 'exit': exit_rect, 'exit_margin': NODE_GAP, 'service_band_exceptions': True, 'native_widget_geometry_exact': False}


def nearest(value):
    return math.floor(value / 8 + 0.5) * 8


def endpoint_order_inversions(points):
    """O(E log E) endpoint inversions within rank-pair cuts; shared anchors tie."""
    cuts = defaultdict(list)
    for cut, source, target in points:
        cuts[cut].append((source, target))
    result = 0
    for values in cuts.values():
        indices = {value: number + 1 for number, value in enumerate(sorted({target for _, target in values}))}
        tree = [0] * (len(indices) + 1)
        total = 0
        values.sort()
        start = 0
        while start < len(values):
            end = start + 1
            while end < len(values) and values[end][0] == values[start][0]:
                end += 1
            for _, target in values[start:end]:
                index = indices[target]
                seen = 0
                while index:
                    seen += tree[index]
                    index -= index & -index
                result += total - seen
            for _, target in values[start:end]:
                index = indices[target]
                total += 1
                while index < len(tree):
                    tree[index] += 1
                    index += index & -index
            start = end
    return result


def ordered_rows(layers, edges, ranks, pitch, limit):
    """Bounded bidirectional sweeps/swaps scored on incoming AND outgoing cuts."""
    layers = {rank: sorted(values) for rank, values in layers.items()}
    incoming = defaultdict(list)
    outgoing = defaultdict(list)
    for source, target, a, b in edges:
        incoming[target].append((source, a, b))
        outgoing[source].append((target, a, b))
    paths = {}
    for rank in sorted(layers):
        for guid in layers[rank]:
            parents = {source for source, _, _ in incoming[guid]}
            parent = next(iter(parents)) if len(parents) == 1 else None
            paths[guid] = (paths.get(parent, ()) + ((parent, guid),))[:64] if parent and len({target for target, _, _ in outgoing[parent]}) > 1 else paths.get(parent, ())
    for _ in range(2):
        order = {guid: number for values in layers.values() for number, guid in enumerate(values)}
        for rank in sorted(layers):

            def forward(guid):
                values = [order[other] * pitch + a - b for other, a, b in incoming[guid]]
                return (tuple((order[child] for _, child in paths[guid] if child != guid)), statistics.median(values) if values else order[guid] * pitch, guid)
            layers[rank].sort(key=forward)
            order.update({guid: number for number, guid in enumerate(layers[rank])})
    initial = copy.deepcopy(layers)
    evaluations = 0

    def score(values):
        nonlocal evaluations
        evaluations += 1
        order = {guid: number for nodes in values.values() for number, guid in enumerate(nodes)}
        return endpoint_order_inversions([((ranks[source], ranks[target]), order[source] * pitch + a, order[target] * pitch + b) for source, target, a, b in edges])
    best = score(layers) if limit else 0
    if not limit:
        return (initial, 0)
    for direction in (1, -1, 1, -1):
        proposal = copy.deepcopy(layers)
        order = {guid: number for nodes in proposal.values() for number, guid in enumerate(nodes)}
        for rank in sorted(proposal, reverse=direction < 0):

            def key(guid):
                neighbors = incoming[guid] if direction > 0 else outgoing[guid]
                values = [order[other] * pitch + (a - b if direction > 0 else b - a) for other, a, b in neighbors]
                return (tuple((order[child] for _, child in paths[guid] if child != guid)), statistics.median(values) if values else order[guid] * pitch, guid)
            proposal[rank].sort(key=key)
            order.update({guid: number for number, guid in enumerate(proposal[rank])})
        if evaluations >= limit:
            break
        value = score(proposal)
        if value < best:
            layers = proposal
            best = value
    for rank in sorted(layers):
        for number in range(len(layers[rank]) - 1):
            if evaluations >= limit:
                break
            first, second = layers[rank][number:number + 2]
            if tuple((child for _, child in paths[first] if child != first)) != tuple((child for _, child in paths[second] if child != second)):
                continue
            proposal = copy.deepcopy(layers)
            proposal[rank][number:number + 2] = (second, first)
            value = score(proposal)
            if value < best:
                layers = proposal
                best = value
    return (layers, evaluations)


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
            return (max((abs(offset) for offset in offsets)), max(offsets) - min(offsets), value)
        return min(range(8), key=score)
    notes = workflow.findall('Annotations/Item')
    cursor = reserve['working_top']
    for note in notes:
        cursor = snap(cursor + geometry_xml.geometry(geometry_xml.position_element(note))[3] + NODE_GAP)
    note_bottom = cursor - NODE_GAP if notes else reserve['working_top']
    graph_top = cursor if notes else reserve['working_top']
    base_x = snap(reserve['working_left'] + left + 4 - phase(0)) + phase(0)
    base_y = snap(graph_top + above + 4 - phase(1)) + phase(1)
    groups = []
    remaining = set(nodes)
    while remaining:
        pending = [remaining.pop()]
        members = set()
        while pending:
            current = pending.pop()
            if current in members:
                continue
            members.add(current)
            pending.extend(((data['incoming'][current] | data['outgoing'][current]) & nodes.keys()) - members)
        remaining.difference_update(members)
        groups.append(members)
    groups.sort(key=lambda members: min(members))
    slots = {}
    order_evaluations = 0
    order_limit = 128
    if groups and all((len(group) == 1 for group in groups)):
        columns = math.ceil(math.sqrt(len(groups)))
        for number, group in enumerate(groups):
            slots[next(iter(group))] = (number % columns, number // columns)
    else:
        row_offset = 0
        blocks = []
        ordered_edges = []
        for tag, _, edge in data['edges']:
            if edge[0] in nodes and edge[2] in nodes and (data['ranks'][edge[0]] < data['ranks'][edge[2]]):
                a = port_anchor(nodes[edge[0]], edge[1], 'Output', tag == 'ServiceLinks', context=context)
                b = port_anchor(nodes[edge[2]], edge[3], 'Input', tag == 'ServiceLinks', context=context)
                if a and b:
                    ordered_edges.append((edge[0], edge[2], a[1] - shapes[edge[0]]['body'][1] - shapes[edge[0]]['body'][3] / 2, b[1] - shapes[edge[2]]['body'][1] - shapes[edge[2]]['body'][3] / 2))
        for members in groups:
            layers = defaultdict(list)
            for guid in members:
                layers[data['ranks'][guid]].append(guid)
            layers, evaluations = ordered_rows(layers, [edge for edge in ordered_edges if edge[0] in members and edge[1] in members], data['ranks'], pitch_y, order_limit - order_evaluations)
            order_evaluations += evaluations
            origin = min(layers)
            width = max(layers) - origin + 1
            height = max(map(len, layers.values()), default=1)
            local = {guid: (rank - origin, number) for rank, values in layers.items() for number, guid in enumerate(values)}
            blocks.append((width, height, local))
        columns = max([math.ceil(math.sqrt(sum((width * height for width, height, _ in blocks)))), *[width for width, _, _ in blocks]], default=1)
        column = 0
        row_height = 0
        for width, height, local in blocks:
            if not reserve['nested'] and column + width > columns:
                row_offset += row_height
                column = 0
                row_height = 0
            for guid, (x, y) in local.items():
                slots[guid] = (column + x, row_offset + y)
            if reserve['nested']:
                row_offset += height
            else:
                column += width
                row_height = max(row_height, height)
    centres = {guid: (base_x + column * pitch_x, base_y + row * pitch_y) for guid, (column, row) in slots.items()}
    graph_width = max((centres[guid][0] - shape['body'][0] - shape['body'][2] / 2
                       + shape['occupied'][0] + shape['occupied'][2] - reserve['working_left']
                       for guid, shape in shapes.items()), default=0)
    return {'nodes': nodes, 'centres': centres, 'slots': slots, 'pitch_x': pitch_x, 'pitch_y': pitch_y, 'row_order_evaluations': order_evaluations, 'row_order_limit': order_limit, 'phase_x': phase(0), 'phase_y': phase(1), 'graph_top': graph_top, 'note_bottom': note_bottom, 'graph_width': graph_width}


def ordered_notes(workflow, context):
    notes = workflow.findall('Annotations/Item')
    common = context['common_notes'].get(workflow)
    if common is not None and (not any((identity(note) == common for note in notes))):
        raise ValueError('Common note identity missing')
    positioned = all((geometry_xml.position_element(note) is not None and {'Left', 'Top'} <= set(geometry_xml.position_element(note).attrib) for note in notes))
    return sorted(notes, key=lambda note: (identity(note) != common, geometry_xml.geometry(geometry_xml.position_element(note))[1] if positioned else 0, identity(note)))


def occupied_boxes(workflow, context=None):
    boxes = []
    for tag in (*geometry_xml.NODE_CONTAINERS, 'Annotations'):
        for node in workflow.findall(tag + '/Item'):
            rect = geometry_xml.geometry(geometry_xml.position_element(node)) if tag == 'Annotations' else node_geometry(node, context=context)['occupied']
            boxes.append((tag, node, *rect))
    return boxes


def context_for(workflow):
    references = {node for node in workflow.findall('Nodes/Item')
                  if node.find('Component/Engine') is not None and
                  node.find('Component/Engine').get('{http://www.w3.org/2001/XMLSchema-instance}type') ==
                  'TBGReferenceNodeComponentEngine'}
    notes = workflow.findall('Annotations/Item')
    return {'model_references': references, 'archives': set(),
            'common_notes': {workflow: identity(notes[0])} if notes else {}}


def arrange(workflow, *, nested=False, legacy=False):
    context = context_for(workflow)
    reserve = reservations(workflow, context, nested)

    def put(node, x, y):
        x, y = nearest(x), nearest(y)
        if x < 0 or y < 0 or x > geometry_xml.MAX_COORD or y > geometry_xml.MAX_COORD:
            raise ValueError('Layered coordinate range exceeded')
        position = geometry_xml.position_element(node, create=True)
        position.set('Left', str(x))
        position.set('Top', str(y))

    data = graph(workflow)
    plan = lattice(workflow, context, reserve, data)
    notes = ordered_notes(workflow, context)
    cursor = reserve['working_top']
    for index, note in enumerate(notes):
        width, height = note_size(
            note.get('Text', ''),
            graph_width=plan['graph_width'] if index == 0 and not legacy else 0,
            available=1400 - reserve['working_left'] - 16 if not legacy else 768,
            legacy=legacy)
        position = geometry_xml.position_element(note)
        position.set('Width', str(width))
        position.set('Height', str(height))
        put(note, reserve['working_left'], cursor)
        cursor = snap(cursor + height + NODE_GAP)
    shift = cursor - plan['graph_top']
    plan['graph_top'] = cursor
    plan['centres'] = {guid: (x, y + shift) for guid, (x, y) in plan['centres'].items()}
    for guid, node in plan['nodes'].items():
        body = node_geometry(node, context)['body']
        centre = plan['centres'][guid]
        put(node, centre[0] - body[2] / 2, centre[1] - body[3] / 2)
    cursor = plan['graph_top']
    for node in workflow.findall('ServiceNodes/Item'):
        if identity(node) == GUID_OUTPUT_NODE:
            continue
        shape = node_geometry(node, context)
        put(node, 0, snap(cursor + shape['body'][1] - shape['occupied'][1]))
        box = node_geometry(node, context)['occupied']
        cursor = snap(box[1] + box[3] + NODE_GAP)
    main_right = max([reserve['working_left'], *[
        node_geometry(node, context)['occupied'][0] + node_geometry(node, context)['occupied'][2]
        for node in plan['nodes'].values()]])
    for node in workflow.findall('ServiceNodes/Item'):
        if identity(node) != GUID_OUTPUT_NODE:
            continue
        shape = node_geometry(node, context)
        put(node, snap(main_right + HORIZONTAL_GAP + shape['body'][0] - shape['occupied'][0]),
            snap(plan['graph_top'] + shape['body'][1] - shape['occupied'][1]))
    return clear_channels(workflow, plan, context, reserve, put, nested, data=data, legacy=legacy)


def corridor_candidates(centres, shapes, endpoint_offsets, ranks):
    """Compare common above/below policies over actual port anchors."""
    short_links = defaultdict(list)
    bypasses = []
    for _, _, edge, start, end in endpoint_offsets:
        source, _, target, _ = edge
        if source not in centres or target not in centres:
            continue
        span = ranks[target] - ranks[source]
        source_y = start[1] - shapes[source]['body'][3] / 2
        target_y = end[1] - shapes[target]['body'][3] / 2
        if span == 1:
            short_links[target].append((source, source_y - target_y))
        elif span > 1:
            bypasses.append((source, target, source_y, target_y))
    if not bypasses:
        return

    first_rank = min(ranks[guid] for guid in centres)
    ordered = sorted(centres, key=lambda guid: (ranks[guid], guid))
    aligned = {}
    for guid in ordered:
        x, y = centres[guid]
        targets = [aligned[source][1] + offset for source, offset in short_links[guid]]
        aligned[guid] = (x + (ranks[guid] - first_rank) * 48,
                         statistics.median(targets) if targets and len(short_links[guid]) == 1 else y)

    def envelope(guid):
        shape = shapes[guid]
        centre = shape['body'][1] + shape['body'][3] / 2
        top = shape['occupied'][1] - centre
        return top, top + shape['occupied'][3]

    extents = {guid: envelope(guid) for guid in centres}
    before = min(centres[guid][1] + extents[guid][0] for guid in centres)
    for below in (True, False):
        for use_target in (False, True):
            proposal = dict(aligned)
            for source, target, start, end in bypasses:
                guide = proposal[target][1] + end if use_target else proposal[source][1] + start
                proposal[source] = proposal[source][0], guide - start
                proposal[target] = proposal[target][0], guide - end
                for guid in ordered:
                    if ranks[source] < ranks[guid] < ranks[target]:
                        x, y = proposal[guid]
                        top, bottom = extents[guid]
                        y = max(y, guide + 16 - top) if below else min(y, guide - 16 - bottom)
                        proposal[guid] = x, y
            after = min(proposal[guid][1] + extents[guid][0] for guid in centres)
            yield {guid: (x, y + before - after) for guid, (x, y) in proposal.items()}


def boundary_candidates(centres, shapes, ranks):
    """Leave a vertical corridor for links that bypass a boundary column."""
    columns = {rank: index for index, rank in enumerate(sorted({ranks[guid] for guid in centres}))}
    if len(columns) < 2:
        return
    pitch = snap(max(shape['occupied'][3] for shape in shapes.values()) + 16)
    for direction in (1, -1):
        for step in (pitch, snap(pitch * 2 / 3)):
            staggered = {}
            for guid, (x, y) in centres.items():
                column = columns[ranks[guid]]
                level = column if direction == 1 else len(columns) - column - 1
                staggered[guid] = (x, y + level * step)
            for bias in (0, 28, 56):
                yield staggered, ('boundary', direction * bias)


def clear_channels(workflow, plan, context, reserve, put, nested, *, data, legacy=False):
    """Keep clear geometry, then try compact columns before a convex fallback."""
    endpoint_nodes = {identity(node): node for tag in geometry_xml.NODE_CONTAINERS
                      for node in workflow.findall(tag + '/Item')}
    endpoint_offsets = []
    for tag, guid, edge, start, end in segments(workflow, context):
        source_body = node_geometry(endpoint_nodes[edge[0]], context)['body']
        target_body = node_geometry(endpoint_nodes[edge[2]], context)['body']
        endpoint_offsets.append((tag, guid, edge,
            (start[0] - source_body[0], start[1] - source_body[1]),
            (end[0] - target_body[0], end[1] - target_body[1])))

    def candidate_lines(origins):
        return [(tag, guid, edge,
                 (origins[edge[0]][0] + start[0], origins[edge[0]][1] + start[1]),
                 (origins[edge[2]][0] + end[0], origins[edge[2]][1] + end[1]))
                for tag, guid, edge, start, end in endpoint_offsets]

    def port_slopes(lines):
        adjacent, skips = [], []
        for _, _, edge, start, end in lines:
            if edge[0] in plan['nodes'] and edge[2] in plan['nodes']:
                rank_span = data['ranks'][edge[2]] - data['ranks'][edge[0]]
                slope = abs(end[1] - start[1]) / max(1, end[0] - start[0])
                (adjacent if rank_span == 1 else skips).append(slope)
        return (max(adjacent, default=0), sum(adjacent), max(skips, default=0), sum(skips))

    def candidate_score(report, lines):
        overflow = report['overflow']
        length = sum(abs(end[0] - start[0]) + abs(end[1] - start[1])
                     for _, _, _, start, end in lines)
        readability = ()
        if not legacy:
            short_max, short_total, skip_max, skip_total = port_slopes(lines)
            if report['fits_viewport']:
                footprint = 0.65 * report['right'] / 1400 + 0.35 * report['bottom'] / 800
                short_max += footprint + 0.15 * skip_max
            readability = (short_max, short_total, skip_max, skip_total)
        return (not report['fits_viewport'],
                max(overflow['width'] / 1400, overflow['height'] / 800),
                *readability,
                report['right'] * report['bottom'], length)

    def positions():
        return [(node, dict(geometry_xml.position_element(node).attrib))
                for tag in geometry_xml.NODE_CONTAINERS
                for node in workflow.findall(tag + '/Item')]

    best = None
    baseline_fits = False
    try:
        report = validate(workflow, nested=nested, legacy=legacy)
        baseline_fits = report['fits_viewport']
        if baseline_fits and legacy:
            return report
        origins = {guid: geometry_xml.geometry(geometry_xml.position_element(node))[:2]
                   for guid, node in endpoint_nodes.items()}
        lines = candidate_lines(origins)
        if baseline_fits:
            short_max, _, skip_max, _ = port_slopes(lines)
            if short_max <= 0.25 and skip_max <= 0.15:
                return report
        best = (candidate_score(report, lines), positions())
    except ChannelCollision:
        pass
    nodes = sorted(plan['nodes'].values(), key=lambda node: (data['ranks'][identity(node)], identity(node)))
    services = {identity(node): node for node in workflow.findall('ServiceNodes/Item')}
    boundary_links = defaultdict(list)
    if not legacy and nested and not baseline_fits:
        for _, _, (source, _, target, _), start, end in endpoint_offsets:
            if data['ranks'][target] - data['ranks'][source] <= 1:
                continue
            if source == GUID_INPUT_NODE and target in plan['nodes']:
                boundary_links[source].append((target, end[1] - start[1]))
            elif target == GUID_OUTPUT_NODE and source in plan['nodes']:
                boundary_links[target].append((source, start[1] - end[1]))
    candidates = []
    first_y = min((centre[1] for centre in plan['centres'].values()), default=plan['graph_top'] + plan['pitch_y'])
    for scale in (() if baseline_fits else (1, 2)):
        for output_row in (0, 0.5):
            rows = defaultdict(int)
            centres = {}
            ranks = sorted({data['ranks'][identity(node)] for node in nodes})
            for node in nodes:
                guid = identity(node)
                rank = data['ranks'][guid]
                # Shared boundaries can connect otherwise independent branches.
                centres[guid] = (
                    reserve['working_left'] + plan['pitch_x'] * (ranks.index(rank) + 1),
                    first_y + rows[rank] * plan['pitch_y'] * scale)
                rows[rank] += 1
            candidates.append((centres, output_row))
    # Local occupied envelopes avoid imposing the widest node's pitch on every
    # column. Curved rank offsets provide short corridors for skip connections.
    ranks = sorted({data['ranks'][identity(node)] for node in nodes})
    shapes = {identity(node): node_geometry(node, context) for node in nodes}
    widen_columns = not legacy and 3 <= len(ranks) <= 4 and any(
        source in shapes and target in shapes and data['ranks'][target] - data['ranks'][source] > 1
        for _, _, (source, _, target, _), _, _ in endpoint_offsets)
    rank_index = {rank: index for index, rank in enumerate(ranks)}
    columns = {}
    left = reserve['working_left']
    for rank in ranks:
        column_shapes = [shapes[identity(node)] for node in nodes
                         if data['ranks'][identity(node)] == rank]
        before = max(shape['body'][0] + shape['body'][2] / 2 - shape['occupied'][0]
                     for shape in column_shapes)
        after = max(shape['occupied'][0] + shape['occupied'][2] - shape['body'][0] - shape['body'][2] / 2
                    for shape in column_shapes)
        columns[rank] = snap(left + before)
        left = columns[rank] + after + HORIZONTAL_GAP
    curvatures = (0,) if baseline_fits else (0, 16, -16, 32, -32, 64, -64, 128, -128)
    for curvature in curvatures:
        centres = {}
        for index, rank in enumerate(ranks):
            cursor = curvature * (index - (len(ranks) - 1) / 2) ** 2
            for node in nodes:
                guid = identity(node)
                if data['ranks'][guid] != rank:
                    continue
                shape = shapes[guid]
                above = shape['body'][1] + shape['body'][3] / 2 - shape['occupied'][1]
                below = shape['occupied'][1] + shape['occupied'][3] - shape['body'][1] - shape['body'][3] / 2
                centres[guid] = (columns[rank], cursor + above)
                cursor += above + below + NODE_GAP
        top = min((centres[guid][1] - (shape['body'][1] + shape['body'][3] / 2 - shape['occupied'][1])
                   for guid, shape in shapes.items()), default=0)
        centres = {guid: (x, y + plan['graph_top'] - top) for guid, (x, y) in centres.items()}
        output_rows = (0,) if baseline_fits else (0, 0.5, 1)
        for output_row in output_rows:
            candidates.append((centres, output_row))
        if widen_columns and curvature in (32, -32, 64, -64):
            # A single wider corridor per ranked placement keeps the same
            # routing pattern while making short bends less abrupt.
            widened = {guid: (x + 56 * rank_index[data['ranks'][guid]], y)
                       for guid, (x, y) in centres.items()}
            candidates.append((widened, 0))
        if curvature == 0:
            aligned = dict(centres)
            for _, _, edge, start, end in sorted(
                    endpoint_offsets, key=lambda item: data['ranks'][item[2][0]]):
                source, _, target, _ = edge
                if source not in shapes or target not in shapes:
                    continue
                if data['outgoing'][source] != {target} or data['incoming'][target] != {source}:
                    continue
                offset = (start[1] - shapes[source]['body'][3] / 2
                          - end[1] + shapes[target]['body'][3] / 2)
                aligned[target] = (aligned[target][0], aligned[source][1] + offset)
            for output_row in output_rows:
                candidates.append((aligned, output_row))
            if not legacy:
                for proposal in corridor_candidates(centres, shapes, endpoint_offsets, data['ranks']):
                    candidates.append((proposal, 0))
                if boundary_links:
                    candidates.extend(boundary_candidates(centres, shapes, data['ranks']))
    extent = max((max(node_geometry(node, context)['occupied'][2:]) for node in [*nodes, *services.values()]), default=128)
    for horizontal_scale in (() if baseline_fits else (1, 2, 4)):
        horizontal = snap(plan['pitch_x'] * horizontal_scale)
        for vertical_scale in (0.25, 0.5, 1):
            vertical = snap(extent * vertical_scale)
            for direction in (1, -1):
                offsets = [direction * vertical * (index - (len(nodes) + 1) / 2) ** 2
                           for index in range(len(nodes) + 2)]
                low = min(offsets)
                centres = {identity(node): (
                    reserve['working_left'] + horizontal * (index + 1),
                    plan['graph_top'] + extent + offsets[index + 1] - low)
                    for index, node in enumerate(nodes)}
                anchors = {
                    GUID_INPUT_NODE: (0, plan['graph_top'] + extent + offsets[0] - low),
                    GUID_OUTPUT_NODE: (reserve['working_left'] + horizontal * (len(nodes) + 1),
                                       plan['graph_top'] + extent + offsets[-1] - low)}
                candidates.append((centres, anchors))
    # A bounded circular arc keeps endpoint slopes smaller than an expanded
    # parabola while retaining strict convexity for dense long connections.
    for radius in (() if baseline_fits else (512, 768, 1024, 1536, 2048, 3072, 4096)):
        angles = [math.radians(-60 + 120 * index / (len(nodes) + 1))
                  for index in range(len(nodes) + 2)]
        points = [(radius * (math.sin(angle) - math.sin(angles[0])),
                   radius * (1 - math.cos(angle))) for angle in angles]
        for direction in (1, -1):
            low = min(direction * y for _, y in points)
            centres = {identity(node): (
                reserve['working_left'] + points[index + 1][0],
                plan['graph_top'] + extent + direction * points[index + 1][1] - low)
                for index, node in enumerate(nodes)}
            anchors = {GUID_INPUT_NODE: (0, plan['graph_top'] + extent + direction * points[0][1] - low),
                       GUID_OUTPUT_NODE: (reserve['working_left'] + points[-1][0],
                                          plan['graph_top'] + extent + direction * points[-1][1] - low)}
            candidates.append((centres, anchors))
    for scale in (() if baseline_fits else (0.125, 0.1875, 0.25, 0.375, 0.5, 0.75, 1, 1.5, 2)):
        # Strict convexity separates every chord from intermediate node centres.
        # Increasing both scales also absorbs body/port offsets near each end.
        vertical = snap(extent * 4 * scale)
        horizontal = snap(max(plan['pitch_x'], extent * (len(nodes) + 2) * scale))
        centres = {identity(node): (reserve['working_left'] + horizontal * (index + 1),
                    plan['graph_top'] + vertical * ((index + 1 - (len(nodes) + 1) / 2) ** 2 + 1))
                   for index, node in enumerate(nodes)}
        candidates.append((centres, ('convex', horizontal, vertical)))
    # Shape properties are unchanged while candidates move nodes. Rebuild only
    # the inexpensive occupied rectangle at each snapped numeric origin.
    fixed_shapes = {guid: node_geometry(node, context) for guid, node in endpoint_nodes.items()}
    port_counts = {guid: (len(node.findall('InputPorts/Item')), len(node.findall('OutputPorts/Item')))
                   for guid, node in endpoint_nodes.items()}
    node_entries = [(tag, node, identity(node)) for tag in geometry_xml.NODE_CONTAINERS
                    for node in workflow.findall(tag + '/Item')]
    note_boxes = [('Annotations', node, identity(node),
                   *geometry_xml.geometry(geometry_xml.position_element(node)))
                  for node in workflow.findall('Annotations/Item')]

    def occupied(guid, origin):
        x, y = origin
        shape = fixed_shapes[guid]
        width, height = shape['body'][2:]
        caption_width, caption_height = shape['caption'][2:]
        caption_left = x + width / 2 - caption_width / 2
        caption_top = y - caption_height - 8
        rects = [(x, y, width, height), (caption_left, caption_top, caption_width, caption_height)]
        for direction, count in enumerate(port_counts[guid]):
            stack = 28 * count - 4 if count else 0
            top = y + (height - stack) / 2
            for index in range(count):
                px = x - 15 if direction == 0 else x + width
                rects.append((px, top + 28 * index, 15, 24))
        left = min(rect[0] for rect in rects)
        top = min(rect[1] for rect in rects)
        right = max(rect[0] + rect[2] for rect in rects)
        bottom = max(rect[1] + rect[3] for rect in rects)
        return left, top, right - left, bottom - top

    def rounded_origin(x, y):
        x, y = nearest(x), nearest(y)
        if x < 0 or y < 0 or x > geometry_xml.MAX_COORD or y > geometry_xml.MAX_COORD:
            raise ValueError('Layered coordinate range exceeded')
        return float(x), float(y)

    searching_fallback = False
    for centres, output_row in candidates:
        mode = output_row[0] if isinstance(output_row, tuple) else None
        expanded = isinstance(output_row, dict) or mode == 'convex'
        if expanded and not searching_fallback:
            if not legacy and best is not None and not best[0][0]:
                break
            searching_fallback = True
        origins = {}
        for node in nodes:
            guid = identity(node)
            geometry = fixed_shapes[guid]
            shape = geometry['body']
            x, y = centres[guid]
            occupied_offset = shape[1] - geometry['occupied'][1]
            top = max(y - shape[3] / 2, snap(plan['graph_top'] + occupied_offset))
            origins[guid] = rounded_origin(x - shape[2] / 2, top)
        node_boxes = {guid: occupied(guid, origins[guid]) for guid in origins}
        right = max((box[0] + box[2] for box in node_boxes.values()), default=reserve['working_left'])
        bottom = max((box[1] + box[3] for box in node_boxes.values()), default=plan['graph_top'])
        for guid, node in services.items():
            shape = fixed_shapes[guid]
            if guid == GUID_VARS_NODE:
                input_node = services.get(GUID_INPUT_NODE)
                input_bottom = occupied(GUID_INPUT_NODE, origins[GUID_INPUT_NODE]) if input_node is not None else (0, plan['graph_top'], 0, 0)
                origins[guid] = rounded_origin(0, input_bottom[1] + input_bottom[3] + NODE_GAP + shape['body'][1] - shape['occupied'][1])
                continue
            if isinstance(output_row, dict):
                x, centre_y = output_row[guid]
                y = centre_y - shape['body'][3] / 2
            elif mode == 'convex':
                _, horizontal, vertical = output_row
                index = len(nodes) + 1 if guid == GUID_OUTPUT_NODE else 0
                x = reserve['working_left'] + horizontal * index if index else 0
                y = plan['graph_top'] + vertical * ((index - (len(nodes) + 1) / 2) ** 2 + 1) - shape['body'][3] / 2
            else:
                x = right + HORIZONTAL_GAP + shape['body'][0] - shape['occupied'][0] if guid == GUID_OUTPUT_NODE else 0
                y = first_y - shape['body'][3] / 2
                if guid == GUID_OUTPUT_NODE:
                    if mode is None:
                        y += output_row * max(0, bottom - plan['graph_top'] - plan['pitch_y'])
                if mode == 'boundary' and boundary_links.get(guid):
                    y = statistics.median(origins[node][1] + offset for node, offset in boundary_links[guid])
                    if guid == GUID_INPUT_NODE:
                        y += output_row[1]
            occupied_offset = shape['body'][1] - shape['occupied'][1]
            y = max(y, snap(plan['graph_top'] + occupied_offset))
            origins[guid] = rounded_origin(x, y)
        boxes = [(tag, node, guid, *occupied(guid, origins[guid]))
                 for tag, node, guid in node_entries]
        boxes.extend(note_boxes)
        if any(intersects(first[3:], second[3:]) for number, first in enumerate(boxes)
               for second in boxes[number + 1:]):
            continue
        lines = candidate_lines(origins)
        right = max((box[3] + box[5] for box in boxes), default=0)
        bottom = max((box[4] + box[6] for box in boxes), default=0)
        overflow = {'width': max(0, right - 1400), 'height': max(0, bottom - 800)}
        report = {'right': right, 'bottom': bottom, 'overflow': overflow,
                  'fits_viewport': not any(overflow.values())}
        score = candidate_score(report, lines)
        # A safe incumbent wins ties, so a candidate that cannot improve its
        # score needs no further channel checks.
        if best is not None and score >= best[0]:
            continue
        if any(channel_hits(box, start, end)
               for _, _, edge, start, end in lines
               for tag, node, guid, *box in boxes
               if guid not in (edge[0], edge[2])):
            continue
        best = (score, origins)
    if best is None:
        raise ValueError('Unable to place nodes with clear link channels')
    if isinstance(best[1], dict):
        for guid, (x, y) in best[1].items():
            put(endpoint_nodes[guid], x, y)
    return validate(workflow, nested=nested, legacy=legacy)


def segments(workflow, context=None):
    context = context if context is not None else context_for(workflow)
    nodes = {identity(node): node for tag in geometry_xml.NODE_CONTAINERS for node in workflow.findall(tag + '/Item')}
    result = []
    for tag in geometry_xml.LINK_CONTAINERS:
        for link in workflow.findall(tag + '/Item'):
            edge = geometry_xml.endpoints(link)
            if edge is None or edge[0] not in nodes or edge[2] not in nodes:
                raise ValueError('Layout link endpoint is missing')
            service = tag == 'ServiceLinks'
            start = port_anchor(nodes[edge[0]], edge[1], 'Output', service, context)
            end = port_anchor(nodes[edge[2]], edge[3], 'Input', service, context)
            if start is None or end is None:
                raise ValueError('Layout port anchor is missing')
            result.append((tag, identity(link), edge, start, end))
    return result


def validate(workflow, *, nested=False, viewport=(1400, 800), legacy=False):
    """Inspect actual XML geometry without moving nodes or resizing notes."""
    context = context_for(workflow)
    reserve = reservations(workflow, context, nested)
    boxes = occupied_boxes(workflow, context)
    for tag, node, x, y, width, height in boxes:
        position = geometry_xml.position_element(node)
        if position is None or not {'Left', 'Top'} <= set(position.attrib):
            raise ValueError('Layout position is missing')
        body_x, body_y = geometry_xml.geometry(position)[:2]
        if body_x < 0 or body_y < 0 or body_x % 8 or body_y % 8:
            raise ValueError('Layout requires a nonnegative 8px grid')
        if x < -CAPTION_WIDTH or y < 0 or x + width > geometry_xml.MAX_COORD or y + height > geometry_xml.MAX_COORD:
            raise ValueError('Occupied geometry exceeds supported bounds')
        if tag in ('Nodes', 'Annotations') and (x < reserve['working_left'] or y < reserve['working_top']):
            raise ValueError('Content intersects reserved gutter or top band')
        if tag == 'Annotations':
            required_height = note_height(node.get('Text', ''), width, legacy=legacy)
            if height < required_height:
                raise ValueError('Note does not fit conservative text estimate')
    collisions = [(first[1], second[1]) for index, first in enumerate(boxes)
                  for second in boxes[index + 1:] if intersects(first[2:], second[2:])]
    if collisions:
        raise ValueError('Layered body/caption/ports/notes overlap')
    navigation = [identity(node) for _, node, *box in boxes if reserve['exit'] and intersects(box, reserve['exit'])]
    if navigation:
        raise ValueError('Content intersects reserved exit navigation')
    lines = segments(workflow, context)
    note_channels = [identity(note) for note in workflow.findall('Annotations/Item')
                     for _, _, _, start, end in lines
                     if channel_hits(geometry_xml.geometry(geometry_xml.position_element(note)), start, end)]
    if note_channels:
        raise ValueError('Note intersects a modeled link channel')
    data = graph(workflow)
    backward = [guid for _, guid, edge in data['edges'] if
                node_geometry(data['nodes'][edge[2]], context)['body'][0] <=
                node_geometry(data['nodes'][edge[0]], context)['body'][0]]
    if backward:
        raise ValueError('Layered DAG dependency points backward')
    plan = lattice(workflow, context, reserve, data)
    residual = 0
    for guid, node in plan['nodes'].items():
        x, y, width, height = node_geometry(node, context)['body']
        expected = plan['centres'][guid]
        residual = max(residual, abs(x + width / 2 - expected[0]), abs(y + height / 2 - expected[1]))
    cursor = reserve['working_top']
    for note in ordered_notes(workflow, context):
        x, y, _, height = geometry_xml.geometry(geometry_xml.position_element(note))
        if (x, y) != (reserve['working_left'], cursor):
            raise ValueError('Note is outside the top-left overview block')
        cursor = snap(cursor + height + NODE_GAP)
    if workflow.findall('Annotations/Item') and any(box[3] < cursor for box in boxes if box[0] in geometry_xml.NODE_CONTAINERS):
        raise ValueError('Graph or service nodes intrude into note block')
    right = max((box[2] + box[4] for box in boxes), default=0)
    bottom = max((box[3] + box[5] for box in boxes), default=0)
    overflow = {'width': max(0, right - viewport[0]), 'height': max(0, bottom - viewport[1])}
    foreign_channels = [{'link': guid, 'node': identity(node)} for _, guid, edge, start, end in lines
                        for tag, node, *box in boxes if tag != 'Annotations' and identity(node) not in (edge[0], edge[2])
                        and channel_hits(box, start, end)]
    if foreign_channels:
        raise ChannelCollision('Link channel intersects a foreign node')
    return {'geometry_model': 'body-caption-ordered-port estimate', 'occupied_collisions': 0,
            'navigation_reservation_violations': navigation, 'note_channel_intersections': note_channels,
            'backward_dag_edges': len(backward), 'foreign_channel_intersections': foreign_channels,
            'content_reservation': reserve, 'right': right, 'bottom': bottom,
            'viewport': {'width': viewport[0], 'height': viewport[1]}, 'overflow': overflow,
            'fits_viewport': not any(overflow.values()), 'native_geometry_verified': False,
            'exact_native_routing': False,
            'lattice': {'pitch_x': plan['pitch_x'], 'pitch_y': plan['pitch_y'],
                        'max_quantization_residual': residual}}
