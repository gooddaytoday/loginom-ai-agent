"""Source-bound presentation; no execution or approval authority."""
import copy
import hashlib
import json

VERSION = 'package-beautify-proposal-1'


def _keys(value, allowed):
    if not isinstance(value, dict) or set(value) - set(allowed):
        raise ValueError('PROPOSAL_SCHEMA')


def _text(value):
    if not isinstance(value, str) or not value.strip():
        raise ValueError('PROPOSAL_TEXT_REQUIRED')
    return value


def validate(author, bundle, *, steps=None):
    """Resolve only captured ordinary identities and current authored groups."""
    p = author['proposal']
    _keys(p, ('schema', 'module_intents', 'editorial_intent', 'archive', 'access_changes', 'limitations'))
    if p.get('schema') != VERSION:
        raise ValueError('PROPOSAL_SCHEMA')
    selected = bundle['planning_snapshot']['selected_modules']
    index = {r['case_id']: r for r in bundle['node_index'] if r['module'] in selected and r['container'] == 'Nodes'}
    universe = {(r['module'], r['node']) for r in index.values()}
    groups = {}

    def node(value):
        _keys(value, ('case',))
        r = index.get(value.get('case'))
        if r is None:
            raise ValueError('PROPOSAL_UNKNOWN_REF')
        # A source submodel owns its local ordinary descendants, without expansion of libraries.
        return {k for k in universe if k[0] == r['module'] and (k[1] == r['node'] or k[1].startswith(r['node'] + '/'))}

    def merge(parts):
        result = set()
        for part in parts:
            if result & part:
                raise ValueError('PROPOSAL_OVERLAPPING_ASSIGNMENT')
            result.update(part)
        return result

    def group(g, m, s):
        key = (author['step_id'], m, s, g['id'])
        if key in groups:
            raise ValueError('PROPOSAL_DUPLICATE_GROUP')
        children = [group(c, m, s) for c in g.get('groups', [])]
        members = merge([node(v) for v in g.get('members', [])] + children)
        groups[key] = members
        return members

    if author['operation'] == 'structure':
        for row in author['selection']['scopes']:
            scope = row['scope']
            if set(scope) == {'owner'}:
                owner = index.get(scope['owner'].get('case'))
                if owner is None:
                    raise ValueError('PROPOSAL_UNKNOWN_REF')
                m, s = owner['module'], owner['node']
            else:
                m, s = scope['module'], scope['scope']
            for g in row.get('groups', []):
                group(g, m, s)

    intents = p.get('module_intents', [])
    if not isinstance(intents, list):
        raise ValueError('PROPOSAL_SCHEMA')
    steps = steps if steps is not None else author.get('project', {}).get('steps', [{'id': author['step_id'], 'operation': author['operation']}])
    if any(s.get('operation') == 'modules' for s in steps) and not intents:
        raise ValueError('PROPOSAL_MODULE_INTENT_REQUIRED')
    ids, sources, owned, resolved = set(), set(), set(), []
    for row in intents:
        _keys(row, ('id', 'name', 'purpose', 'source_module', 'members'))
        identity = _text(row.get('id'))
        _text(row.get('name')); _text(row.get('purpose'))
        if identity in ids:
            raise ValueError('PROPOSAL_DUPLICATE_MODULE')
        ids.add(identity)
        if 'source_module' in row:
            m = row['source_module']
            if m not in selected or m in sources:
                raise ValueError('PROPOSAL_SOURCE_MODULE')
            sources.add(m)
        if not isinstance(row.get('members'), list):
            raise ValueError('PROPOSAL_SCHEMA')
        parts = []
        for v in row['members']:
            if isinstance(v, dict) and set(v) == {'group'}:
                g = v['group']
                _keys(g, ('step', 'module', 'scope', 'id'))
                key = tuple(g.get(k) for k in ('step', 'module', 'scope', 'id'))
                if key not in groups:
                    raise ValueError('PROPOSAL_UNKNOWN_GROUP')
                parts.append(groups[key])
            else:
                parts.append(node(v))
        members = merge(parts)
        if owned & members:
            raise ValueError('PROPOSAL_OVERLAPPING_ASSIGNMENT')
        owned.update(members)
        resolved.append({**copy.deepcopy(row), 'original_members': [{'module': m, 'node': n} for m, n in sorted(members)], 'ordinary_count': len(members)})
    if intents and owned != universe:
        raise ValueError('PROPOSAL_INCOMPLETE_ASSIGNMENT')
    editorial = p.get('editorial_intent', {})
    _keys(editorial, ('individual_name_audit', 'renew_notes', 'preserve_author_text', 'markdown_enabled', 'layout'))
    for k, v in editorial.items():
        if k != 'layout' and type(v) is not bool:
            raise ValueError('PROPOSAL_BOOLEAN_REQUIRED')
    if editorial.get('renew_notes') is True and editorial.get('markdown_enabled') is False:
        raise ValueError('PROPOSAL_MARKDOWN_CONFLICT')
    if 'layout' in editorial:
        import adaptive_layout
        adaptive_layout.require_profile(editorial['layout'])
    archive = p.get('archive')
    if archive is not None:
        _keys(archive, ('decision', 'basis'))
        _text(archive.get('basis'))
        if archive.get('decision') not in ('none', 'planned'):
            raise ValueError('PROPOSAL_ARCHIVE_DECISION')
        if archive['decision'] == 'planned' and not any(s.get('operation') == 'archive' for s in steps):
            raise ValueError('PROPOSAL_ARCHIVE_STEP_REQUIRED')
    access = p.get('access_changes', {})
    _keys(access, ('supported_as_needed',))
    if 'supported_as_needed' in access and type(access['supported_as_needed']) is not bool:
        raise ValueError('PROPOSAL_BOOLEAN_REQUIRED')
    if not isinstance(p.get('limitations', []), list):
        raise ValueError('PROPOSAL_SCHEMA')
    for v in p.get('limitations', []):
        _text(v)
    return {'module_intents': resolved, 'ordinary_source_count': len(universe), 'steps': copy.deepcopy(steps), 'source_coverage': copy.deepcopy(bundle.get('coverage', {})), 'authored_groups': copy.deepcopy(author['selection'].get('scopes', [])) if author['operation'] == 'structure' else []}


def escape(value):
    """Encode untrusted text as literal Markdown text, including line breaks."""
    return ''.join(c if c.isalnum() or c == ' ' else '&#%d;' % ord(c) for c in str(value))


def render(author, bundle, resolved, bindings):
    p = author['proposal']
    facts = {(r['module'], r['node']): r for r in bundle.get('dossier', {}).get('semantic_facts', [])}
    cases = {r['case_id']: r for r in bundle['node_index']}
    selected = bundle['planning_snapshot']['selected_modules']
    known = {r['module'] for r in bundle['node_index']} | set(selected)
    known.update(m['id'] for m in bundle.get('dossier', {}).get('modules', []) if isinstance(m.get('id'), str))
    known.update(r['module'] for r in bundle.get('analysis', {}).get('objects', []) if r.get('domain') == 'package' and isinstance(r.get('module'), str))
    def label(ref):
        r = cases.get(ref.get('case'), {})
        text = facts.get((r.get('module'), r.get('node')), {}).get('label')
        return escape(text) if isinstance(text, str) and text.strip() else 'название не объявлено'
    def port_label(ep):
        r=cases.get(ep['node'].get('case'),{})
        ports=facts.get((r.get('module'),r.get('node')),{}).get('output_ports',[])
        matches=[v for v in ports if isinstance(v,dict) and v.get('Guid')==ep['port']] if isinstance(ports,list) else []
        if len(matches)==1:
            name=matches[0].get('DisplayName') or matches[0].get('Name')
            if isinstance(name,str) and name.strip():return escape(name)
        return 'название порта не объявлено'
    groups = {}
    def register(g, m, scope):
        groups[(m, scope, g['id'])] = g
        for child in g.get('groups', []):register(child, m, scope)
    for row in resolved['authored_groups']:
        loc = row['scope']
        if 'owner' in loc:
            r = cases[loc['owner']['case']]; m, scope = r['module'], r['node']
        else:m, scope = loc['module'], loc['scope']
        for g in row.get('groups', []):register(g, m, scope)
    lines = ['# Предложение', '', 'Статическое представление локального источника. Не предоставляет согласия или прав выполнения.', '',
             'Источник SHA-256: ' + bindings['source_sha256'], '', '## Область предложения',
             'Выбранные исходные модули: ' + ', '.join(escape(m) for m in selected), str(resolved['ordinary_source_count']) + ' объектов выбранной области.']
    lines.append('По сохранённым фактам известно исходных модулей: ' + str(len(known)) + '. Полнота всего пакета этим числом не подтверждается.')
    unselected = sorted(known - set(selected))
    if unselected:lines.append('Не выбраны для локальной переработки: ' + ', '.join(escape(m) for m in unselected) + '. Для локальной переработки этой области нужен отдельный авторский план; пакетные настройки могут затрагивать её независимо от выбора модулей.')
    lines.append('Полнота назначения проверена только для выбранной области.' if resolved['module_intents'] else 'Назначение объектов модулям не объявлено.')
    lines.extend(['', '## Числовые цели'])
    lines.append('Это цели конечного результата, а не доказательство их выполнения будущими этапами.')
    def numeric(value):
        return str(value) if type(value) is int else 'неизвестен, не проверен'
    goal=resolved.get('quality_goal',{})
    for key,title in [('max_elements','Элементов в области'),('max_ports','Портов'),('max_depth','Глубина')]:
        lines.append('- '+title+': '+(str(goal[key]) if type(goal.get(key)) is int else 'не объявлено')+'.')
    module_count=goal.get('module_count')
    if isinstance(module_count,dict):
        lines.append('- Число модулей: от '+numeric(module_count.get('min'))+' до '+numeric(module_count.get('max'))+'.')
        if module_count.get('user_request_basis'):lines.append('Основание: '+escape(module_count['user_request_basis']))
    budget=resolved.get('current_element_budget')
    lines.append('Отдельный бюджет текущего структурного этапа: '+numeric(budget)+(' элементов; native-проверка впереди.' if type(budget) is int else '.')+' Он не заменяет конечные цели.')
    metrics={'elements':'элементы','max_ports':'порты','depth':'глубина','root_raw_nodes':'обычные узлы ROOT','wrapping_chain':'цепочка оболочек','empty_group':'пустая группа','sole_root_shell':'единственная оболочка ROOT','independent_source_products':'независимые исходные продукты'}
    for key,title in [('scope_limits','Локальный предел'),('exceptions','Объявленное исключение')]:
        for row in goal.get(key,[]):
            scope_label='ROOT' if row['scope']=='' else escape(facts.get((row['module'],row['scope']),{}).get('label') or 'название области неизвестно; точная ссылка в проекции')
            detail=numeric(row.get('max_elements'))+' элементов' if key=='scope_limits' else metrics.get(row['metric'],'метрика неизвестна')
            lines.append('- '+title+': '+escape(row['module'])+', '+scope_label+'; '+detail+'; основание: '+escape(row['basis']))
    lines.append('Объявленные исключения не отменяют технические проверки и не доказывают результат.')
    lines.extend(['', '## Модули'])
    if not resolved['module_intents']:lines.append('Назначение и состав модулей не объявлены.')
    for row in resolved['module_intents']:
        lines.extend(['', '### ' + escape(row['name']), escape(row['purpose']), 'Исходный модуль: ' + escape(row.get('source_module', 'не объявлен')), 'Объектов выбранной области: ' + str(row['ordinary_count']), '', 'Состав:'])
        for member in row['members']:
            if 'group' in member:
                ref = member['group']; text = escape(groups[(ref['module'], ref['scope'], ref['id'])]['name'])
                lines.append('- Группа «' + text + '».')
            else:lines.append('- ' + label(member))
    lines.extend(['', '## Группы'])
    def describe(g, depth=0):
        lines.extend(['', '#' * min(3 + depth, 6) + ' ' + escape(g['name']), 'Основание: ' + escape(g['basis'])])
        lines.extend('- ' + label(ref) for ref in g.get('members', []))
        for field, title in [('results', 'Результат'), ('completion', 'Завершение')]:
            for ep in g.get(field, []):lines.append('- ' + title + ': ' + label(ep['node']) + '; порт ' + port_label(ep) + '; ' + escape(ep['basis']))
        for child in g.get('groups', []):describe(child, depth + 1)
    for row in resolved['authored_groups']:
        for g in row.get('groups', []):describe(g)
    if not resolved['authored_groups']:lines.append('Новые группы не объявлены.')
    lines.extend(['', '## Редактура'])
    intent = p.get('editorial_intent', {})
    for key, title in [('individual_name_audit', 'Индивидуальная проверка названий'), ('renew_notes', 'Обновление пояснений'), ('preserve_author_text', 'Сохранение авторского текста'), ('markdown_enabled', 'Markdown в пояснениях')]:
        lines.append('- ' + title + ': ' + ('не объявлена' if key not in intent else 'предусмотрено' if intent[key] else 'не предусмотрено') + '.')
    if intent.get('renew_notes') is True or intent.get('markdown_enabled') is True:
        lines.append('Markdown — настройка для всего пакета. Если предусмотренный этап выполняет операции с пояснениями, он автоматически включает Markdown для всего пакета: это затрагивает существующие пояснения и комментарии, включая находящиеся вне выбранных модулей. Отдельная операция изменения Markdown этим предложением не проверена; её выполнение здесь не подтверждается.')
    layout = intent.get('layout')
    lines.append('- Адаптивное расположение; область просмотра ' + str(layout['viewport']['width']) + ' × ' + str(layout['viewport']['height']) + '.' if layout else '- Расположение: не объявлено.')
    lines.extend(['', '## Архив'])
    archive = p.get('archive')
    lines.append(('Перенос в архив не планируется.' if archive['decision'] == 'none' else 'Планируется отдельный объявленный этап переноса в архив.') + ' Основание: ' + escape(archive['basis']) if archive else 'Решение не объявлено.')
    lines.extend(['', '## Доступ'])
    access = p.get('access_changes', {})
    lines.append('Поддерживаемые изменения доступа по необходимости: ' + ('не объявлены' if 'supported_as_needed' not in access else 'предусмотрены' if access['supported_as_needed'] else 'не предусмотрены') + '. Технические ограничения сохраняются.')
    lines.extend(['', '## Ограничения'])
    lines.extend('- ' + escape(v) for v in p.get('limitations', []))
    if not p.get('limitations'):lines.append('Дополнительные ограничения не объявлены.')
    lines.extend(['', '## Этапы', 'Ближайший этап: план скомпилирован; семантика и native-выполнение не проверены.'])
    names = {'structure': 'Структура', 'modules': 'Разделение по модулям', 'editorial': 'Редактура', 'archive': 'Архив'}
    current = next((i for i, step in enumerate(resolved['steps']) if step['id'] == author['step_id']), -1)
    for i, step in enumerate(resolved['steps']):
        status = 'план скомпилирован, проверка результата впереди' if i == current else 'PENDING' if i > current else 'предыдущий этап; статус здесь не представлен'
        lines.append('- ' + names[step['operation']] + ': ' + status + '; ' + escape(step.get('goal', 'цель не объявлена')))
    lines.extend(['', 'Внешние библиотеки не раскрываются; неизвестные API остаются неизвестными.', 'Изменение входов требует нового prepare в новом каталоге.', ''])
    markdown = '\n'.join(lines)
    projection = {'schema': VERSION, 'bindings': {**bindings, 'markdown_sha256': hashlib.sha256(markdown.encode('utf8')).hexdigest()}, 'resolved': resolved, 'write_authority': False, 'semantic_correctness': 'not_verified'}
    return markdown, projection
