import {USER_PREVIEW_WIRE_BUDGET} from '../user-preview-budget.mjs';

const fills = ['#fae1e4', '#fae6dc', '#ffefc9', '#e1f0e1', '#dff0f4', '#e5e1f4', '#ecedf2'];
const strokes = ['#f5c4cb', '#f5ceb9', '#ffe093', '#c3e2c4', '#bfe1ea', '#cbc3e9', '#ecedf2'];
const colors = [
  ['розовый', 'pink'], ['персиковый', 'peach'], ['жёлтый', 'yellow'],
  ['бледно-зелёный', 'pale green'], ['голубой', 'pale blue'], ['сиреневый', 'lavender'], ['серый', 'gray'],
];

export const noteStyles = Array.from({length: 21}, (_, i) => ({
  fill: i < 7 ? fills[i] : 'none',
  stroke: i < 7 ? 'none' : strokes[i % 7],
  dashed: i >= 14,
  aliases: colors[i % 7].map((color, language) =>
    [color, [language ? 'solid border' : 'сплошная рамка', language ? 'dashed border' : 'пунктирная рамка'][
      Math.floor(i / 7) - 1]].filter(Boolean).join(' ')),
}));

const fields = {
  read: ['include_preview', 'annotation_id', 'node_id'],
  annotation_create: ['text', 'style', 'position', 'size'],
  annotation_update: ['annotation_id', 'annotation_ids', 'expected_text', 'text', 'style', 'position', 'delta', 'size'],
  annotation_delete: ['annotation_ids'],
  annotation_clipboard: ['clipboard_action', 'annotation_ids', 'position'],
  comment_set: ['node_id', 'text', 'visible', 'expanded', 'position', 'offset', 'size'],
  comment_delete: ['node_id'],
  set_markdown: ['markdown_enabled'],
};
export const notesActions = Object.keys(fields);
export const snapNoteGrid = value => Math.round(value / 8) * 8 || 0;
export const notesBudget = USER_PREVIEW_WIRE_BUDGET;

export function notesPreflight(p) {
  const identity = ['operation_id', 'document_id', 'workflow_id', 'action'];
  const has = key => Object.hasOwn(p, key);
  const fieldsForAction = fields[p.action];
  if (!fieldsForAction || Object.keys(p).some(key => !identity.includes(key) && !fieldsForAction.includes(key)))
    return 'NOTES_PREFLIGHT';
  if ([p.text, p.expected_text].some(text => text?.length > 100_000)) return 'NOTES_TEXT_TOO_LONG';
  if (has('style') && (!Number.isInteger(p.style) || !noteStyles[p.style])) return 'NOTES_INVALID_STYLE';
  if (p.annotation_ids && new Set(p.annotation_ids.map(id => id.replace(/[{}]/g, '').toLowerCase())).size
      !== p.annotation_ids.length) return 'NOTES_PREFLIGHT';
  const geometry = [p.position, p.size, p.offset, p.delta].filter(Boolean).flatMap(Object.values);
  if (geometry.some(value => !Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER - 8))
    return 'NOTES_INVALID_GEOMETRY';

  const isComment = p.action === 'comment_set';
  if (p.size && (p.size.width < (isComment ? 100 : 64) || p.size.height < 40 ||
      (isComment && (p.size.width > 1280 || p.size.height > 720)))) return 'NOTES_INVALID_GEOMETRY';
  if (p.position && (p.delta || p.offset)) return 'NOTES_INVALID_GEOMETRY';
  if (p.action === 'annotation_update') {
    const ids = p.annotation_ids;
    if (Boolean(p.annotation_id) === Boolean(ids) || !['text', 'style', 'position', 'delta', 'size'].some(has)
        || (ids?.length > 1 && ['text', 'position', 'size', 'expected_text'].some(has))) return 'NOTES_PREFLIGHT';
  }
  if (p.action === 'annotation_delete' && !p.annotation_ids) return 'NOTES_PREFLIGHT';
  if (p.action === 'annotation_clipboard' && (!p.clipboard_action || (p.clipboard_action === 'paste'
      ? has('annotation_ids') : !p.annotation_ids || has('position')))) return 'NOTES_PREFLIGHT';
  if (p.action === 'read' && (p.include_preview ? Boolean(p.annotation_id) === Boolean(p.node_id)
      : has('annotation_id') || has('node_id'))) return 'NOTES_PREFLIGHT';
  if (p.action.startsWith('comment_') && !p.node_id) return 'NOTES_PREFLIGHT';
  if (isComment && !fields.comment_set.filter(key => key !== 'node_id').some(has)) return 'NOTES_PREFLIGHT';
  if (isComment && has('text') && !p.text.trim()) return 'NOTES_EMPTY_COMMENT';
  if (p.action === 'set_markdown' && !has('markdown_enabled')) return 'NOTES_PREFLIGHT';
  return null;
}

// Count both structured and escaped copies of the MCP reply.
export function budgetNotesOutput(output, budget) {
  const result = JSON.parse(JSON.stringify(output));
  const listRows = () => [...(result.annotations ?? []), ...(result.comments ?? [])];
  const rows = [...listRows(), ...[result.annotation, result.comment, result.preview].filter(Boolean)];
  const texts = new Map(rows.map(row => [row, row.text]));
  const byteLength = text => {
    let bytes = 0;
    for (const character of text) {
      const code = character.codePointAt(0);
      bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    }
    return bytes;
  };
  const measure = () => {
    const json = JSON.stringify(result);
    return byteLength(json) + byteLength(JSON.stringify(json));
  };
  const truncate = (rows, limit) => rows.forEach(row => {
    const text = texts.get(row);
    const prefix = text.slice(0, limit);
    row.text = prefix.replace(/[\uD800-\uDBFF]$/u, end => prefix.length < text.length ? '' : end);
    row.text_length = text.length;
    row.text_truncated = row.text.length < row.text_length;
  });
  const fit = (apply, high) => {
    let low = 0;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      apply(middle);
      if (measure() <= budget) low = middle;
      else high = middle - 1;
    }
    apply(low);
  };
  const maxLength = rows => rows.reduce((max, row) => Math.max(max, texts.get(row).length), 0);
  const fitText = rows => fit(limit => truncate(rows, limit), maxLength(rows));
  truncate(rows, maxLength(rows));
  if (measure() <= budget) return result;
  if (result.action === 'read') {
    truncate(listRows(), 0);
    if (measure() > budget) {
      const lists = {annotations: result.annotations, comments: result.comments};
      const limitLists = limit => {
        for (const [key, list] of Object.entries(lists)) {
          result[key] = list.slice(0, limit);
          if (list.length > limit) {
            result[key + '_total'] = list.length;
            result[key + '_truncated'] = true;
          } else {
            delete result[key + '_total'];
            delete result[key + '_truncated'];
          }
        }
      };
      limitLists(0);
      if (result.preview && measure() > budget) fitText([result.preview]);
      fit(limitLists, Math.max(lists.annotations.length, lists.comments.length));
    }
    fitText(listRows());
  } else fitText(rows);
  if (measure() > budget) throw Error('NOTES_PREFLIGHT');
  return result;
}

export function createNotesGeometry({rt, graph, canvas, guard, drawing, noteDrawing, rendered,
  select, mutate, wait, quiet, geometry, grid, equal}) {
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const center = el => {
    const {x, y, width, height} = el.getBoundingClientRect();
    return {x: x + width / 2, y: y + height / 2};
  };
  const drag = async function* (item, change, resizing = false, commentOwner = null) {
    const el = commentOwner ? noteDrawing(commentOwner) : drawing(item);
    const scale = graph.view.scale;
    guard(el && rt.visible(el) && Number.isFinite(scale) && scale > 0);
    const mouseDx = change.dx * scale, mouseDy = change.dy * scale;
    const cr = canvas.getBoundingClientRect?.();
    const inset = 16;
    const viewport = cr?.width > 2 * inset && cr.height > 2 * inset &&
      [cr.left, cr.right, cr.top, cr.bottom].every(Number.isFinite)
      ? {left: cr.left + inset, right: cr.right - inset, top: cr.top + inset, bottom: cr.bottom - inset}
      : null;
    const scrollGrabIntoView = ({x, y}) => {
      if (!viewport) return;
      const {left, right, top, bottom} = viewport;
      // Leave room for one grid step in the requested direction after scrolling.
      const scroll = (axis, start, min, max, delta) => {
        const room = Math.min(8 * scale, (max - min) / 2);
        const anchor = clamp(start, min + (delta < 0 ? room : 0), max - (delta > 0 ? room : 0));
        if (start !== anchor && Number.isFinite(canvas[axis]))
          canvas[axis] = Math.max(0, canvas[axis] + start - anchor);
      };
      scroll('scrollLeft', x, left, right, change.dx);
      scroll('scrollTop', y, top, bottom, change.dy);
    };
    let point;
    if (resizing) {
      const asset = commentOwner ? 'sizer.svg' : 'resize_default.svg';
      const images = rt.all('image', canvas).filter(image =>
        (image.getAttribute('href') ?? image.getAttribute('xlink:href') ?? '').endsWith(asset));
      let handle;
      if (commentOwner) {
        const rects = rt.all('rect', el);
        const body = rects.find(rect => rect.getAttribute('fill') === '#fcf7ae') ?? rects[0];
        const rect = (body ?? el).getBoundingClientRect();
        handle = images.find(image => {
          const {x, y} = center(image);
          return Math.abs(x - (rect.right - 11 * scale)) < 3 &&
            Math.abs(y - (rect.bottom - 15 * scale)) < 3;
        });
      } else {
        handle = rt.one(images, 'note resize handle');
      }
      guard(handle);
      scrollGrabIntoView(center(handle));
      point = rt.hitPoint(handle);
    } else {
      const {x, y} = el.getBoundingClientRect();
      scrollGrabIntoView({x: x + 8, y: y + 8});
      const bounds = el.getBoundingClientRect();
      const labelEl = commentOwner ? rendered(commentOwner, ';Note;Label') : rendered(item, ';Label');
      for (const [ox, oy] of [[8, 8], [16, 8], [8, 16], [16, 16]]) {
        const x = bounds.x + ox, y = bounds.y + oy;
        const hit = document.elementFromPoint(x, y);
        if (hit && (el.contains(hit) || labelEl?.contains(hit))) {
          point ??= {x, y};
          if (!viewport || (x + mouseDx >= viewport.left && x + mouseDx <= viewport.right &&
              y + mouseDy >= viewport.top && y + mouseDy <= viewport.bottom)) {
            point = {x, y};
            break;
          }
        }
      }
    }
    guard(point);
    const clampDelta = (start, delta, min, max) => {
      if (!delta || !viewport) return delta;
      const step = Math.min(Math.abs(delta), 8 * scale);
      if (delta > 0) return max - start >= step ? Math.min(delta, max - start) : delta;
      return start - min >= step ? Math.max(delta, min - start) : delta;
    };
    const dx = clampDelta(point.x, mouseDx, viewport?.left, viewport?.right);
    const dy = clampDelta(point.y, mouseDy, viewport?.top, viewport?.bottom);
    guard(dx || dy);
    mutate();
    yield {kind: 'drag', ...point, dx, dy};
  };
  const move = async function* (targets, position, delta, commentOwner = null) {
    if (!position && !delta) return;
    const from = targets.map(item => geometry(item, commentOwner).position);
    const expected = from.map(({x, y}) => ({
      x: grid(position?.x ?? x + delta.dx), y: grid(position?.y ?? y + delta.dy),
    }));
    for (let step = 0; step < 6; step++) {
      const current = targets.map(item => geometry(item, commentOwner).position);
      if (current.every((position, index) => equal(position, expected[index]))) break;
      if (commentOwner) graph.setSelectionCell(targets[0].FCell);
      else select([], targets);
      const dx = expected[0].x - current[0].x, dy = expected[0].y - current[0].y;
      if (!dx && !dy) break;
      yield* drag(targets[0], {dx, dy}, false, commentOwner);
      await wait(() => quiet() && !equal(geometry(targets[0], commentOwner).position, current[0]));
    }
    await wait(() => quiet() && targets.every((item, index) =>
      equal(geometry(item, commentOwner).position, expected[index])));
  };
  const resize = async function* (item, size, commentOwner = null) {
    if (!size) return;
    const target = commentOwner
      ? {width: size.width === 100 ? 100 : grid(size.width), height: grid(size.height)}
      : {width: grid(size.width), height: grid(size.height)};
    for (let step = 0; step < 6; step++) {
      const current = geometry(item, commentOwner).size;
      if (equal(current, target)) break;
      const {width, height} = current;
      if (commentOwner) graph.setSelectionCell(item.FCell);
      else select([], [item]);
      // Studio snaps to 8 px before clamping a callout's width to 100 px.
      const dragWidth = commentOwner && target.width === 100 && width !== 100 ? 96 : target.width;
      yield* drag(item, {dx: dragWidth - width, dy: target.height - height}, true, commentOwner);
      await wait(() => quiet() && !equal(geometry(item, commentOwner).size, current));
    }
    await wait(() => quiet() && equal(geometry(item, commentOwner).size, target));
  };
  return {move, resize};
}
