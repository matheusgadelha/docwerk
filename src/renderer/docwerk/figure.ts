import { ElementSchema, type FigureBlock, type FigureCanvas, type SlideElement } from '@shared/doc.js';
import { shapeSvg } from '@shared/shapeSvg.js';
import {
  FIGURE_SHAPES,
  connectorPorts,
  elementAtPoint,
  newConnectorElement,
  newFigureShapeElement,
  updateConnectorGeometry,
  type FigureShapeKind,
} from '@shared/docFigures.js';
import {
  ELLIPSE_ICON,
  TEXT_TOOL_ICON,
  IMAGE_TOOL_ICON,
  PENCIL_ICON,
  TRASH_ICON,
  CHECK_ICON,
  iconButton,
} from '../editor/icons.js';
import { sanitizeInlineHtml } from './text.js';
import type { DocViewContext } from './context.js';

const EDITOR_FONT = 'Helvetica Neue, Inter, system-ui, sans-serif';

function toolIcon(body: string): string {
  return `<svg class="ui-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
}

const SHAPE_TOOL_ICONS: Record<FigureShapeKind, string> = {
  rect: toolIcon('<rect x="2.5" y="3.5" width="11" height="9" rx="0.8"/>'),
  'rounded-rect': toolIcon('<rect x="2.5" y="3.5" width="11" height="9" rx="3"/>'),
  ellipse: ELLIPSE_ICON,
  diamond: toolIcon('<path d="M8 2.2 13.8 8 8 13.8 2.2 8Z"/>'),
  triangle: toolIcon('<path d="M8 2.5 13.8 13H2.2Z"/>'),
  hexagon: toolIcon('<path d="M5.2 2.8h5.6L14 8l-3.2 5.2H5.2L2 8Z"/>'),
  star: toolIcon('<path d="M8 2.2l1.8 3.7 4.1.6-3 2.9.7 4.1L8 11.6l-3.6 1.9.7-4.1-3-2.9 4.1-.6Z"/>'),
  chevron: toolIcon('<path d="M2.5 3h4.2L11 8l-4.3 5H2.5l4.2-5Z"/>'),
  cylinder: toolIcon('<ellipse cx="8" cy="4.2" rx="4.8" ry="1.8"/><path d="M3.2 4.2v7.6c0 1 2.1 1.8 4.8 1.8s4.8-.8 4.8-1.8V4.2"/>'),
  line: toolIcon('<path d="M2.5 11.5 13.5 4.5"/>'),
  arrow: toolIcon('<path d="M2.5 12.5 13 3.5M13 3.5H8.6M13 3.5v4.4"/>'),
  'double-arrow': toolIcon('<path d="M2.5 12.5 13 3.5M13 3.5H8.6M13 3.5v4.4M2.5 12.5h4.4M2.5 12.5V8.1"/>'),
  brace: toolIcon('<path d="M5 2.5c-1.4 0-1.6 1-1.6 2.2v1.4c0 1-.5 1.9-1.4 1.9.9 0 1.4.9 1.4 1.9v1.4c0 1.2.2 2.2 1.6 2.2M11 2.5c1.4 0 1.6 1 1.6 2.2v1.4c0 1 .5 1.9 1.4 1.9-.9 0-1.4.9-1.4 1.9v1.4c0 1.2-.2 2.2-1.6 2.2"/>'),
};

const CODE_TOOL_ICON = toolIcon('<path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5M9.2 3.2 6.8 12.8"/>');

function transformOf(element: SlideElement): string {
  const parts: string[] = [];
  if (element.rot) parts.push(`rotate(${element.rot}deg)`);
  const sx = element.flipX ? -1 : 1;
  const sy = element.flipY ? -1 : 1;
  if (sx !== 1 || sy !== 1) parts.push(`scale(${sx}, ${sy})`);
  return parts.join(' ');
}

function styleFor(element: SlideElement): Partial<CSSStyleDeclaration> & Record<string, string> {
  return {
    position: 'absolute',
    left: `${element.x}px`,
    top: `${element.y}px`,
    width: `${element.w}px`,
    height: `${element.h}px`,
    opacity: String(element.opacity ?? 1),
    transform: transformOf(element),
    ...(element.style ?? {}),
  };
}

function applyStyles(node: HTMLElement, styles: Record<string, string>): void {
  for (const [property, value] of Object.entries(styles)) {
    if (value) node.style.setProperty(property, value);
  }
}

function rotatePoint(x: number, y: number, cx: number, cy: number, degrees: number): { x: number; y: number } {
  if (!degrees) return { x, y };
  const rad = (degrees * Math.PI) / 180;
  const dx = x - cx;
  const dy = y - cy;
  return {
    x: cx + dx * Math.cos(rad) - dy * Math.sin(rad),
    y: cy + dx * Math.sin(rad) + dy * Math.cos(rad),
  };
}

/**
 * Render one figure block's canvas. In edit mode the elements become live:
 * select, drag, resize, double-click text, insert shapes/text/connectors/
 * images/code, style the selection, delete, and Done. Commits go straight to
 * the store without a full document rerender so pointer drags stay smooth.
 */
export function renderFigure(block: FigureBlock, ctx: DocViewContext): HTMLElement {
  const view = document.createElement('div');
  view.className = 'figure-view';
  const editing = ctx.editingFigureId === block.id;
  view.classList.toggle('editing', editing);
  const canvas: FigureCanvas = structuredClone(block.canvas);
  let selectedId: string | null = null;
  updateConnectorGeometry(canvas);

  const stage = document.createElement('div');
  stage.className = 'figure-stage';
  stage.style.aspectRatio = `${canvas.w} / ${canvas.h}`;
  const canvasEl = document.createElement('div');
  canvasEl.className = 'figure-canvas';
  canvasEl.style.width = `${canvas.w}px`;
  canvasEl.style.height = `${canvas.h}px`;
  canvasEl.style.background = canvas.background ?? '#ffffff';
  stage.append(canvasEl);
  const overlays = document.createElement('div');
  overlays.className = 'fig-overlays';
  overlays.style.cssText = 'position:absolute;inset:0;pointer-events:none;';
  canvasEl.append(overlays);
  view.append(stage);

  const fitScale = (): number => {
    const width = stage.clientWidth || 1;
    const scale = width / canvas.w;
    canvasEl.style.transform = `scale(${scale})`;
    return scale;
  };
  const scaleOf = (): number => {
    const rect = canvasEl.getBoundingClientRect();
    return rect.width > 0 ? rect.width / canvas.w : fitScale();
  };
  const eventToCanvas = (event: PointerEvent): { x: number; y: number } => {
    const rect = canvasEl.getBoundingClientRect();
    const scale = scaleOf();
    return { x: (event.clientX - rect.left) / scale, y: (event.clientY - rect.top) / scale };
  };

  const commit = (history = true): void => {
    updateConnectorGeometry(canvas);
    ctx.changeFigure(block.id, structuredClone(canvas), { render: false, history });
  };

  const elementNode = (element: SlideElement): HTMLElement => {
    const node = document.createElement('div');
    node.className = `fig-el fig-${element.type}`;
    node.dataset.elementId = element.id;
    node.classList.add(...(element.class ?? []));
    applyStyles(node, styleFor(element));
    node.style.zIndex = '';
    switch (element.type) {
      case 'shape':
        node.innerHTML = shapeSvg(element);
        break;
      case 'image': {
        const img = document.createElement('img');
        img.src = ctx.assetUrl(element.src);
        img.alt = element.alt ?? '';
        img.draggable = false;
        img.style.cssText = `width:100%;height:100%;object-fit:${element.fit ?? 'contain'};pointer-events:none;display:block;border-radius:${element.borderRadius ?? 0}px;`;
        node.append(img);
        break;
      }
      case 'text': {
        node.style.display = 'flex';
        node.style.flexDirection = 'column';
        node.style.justifyContent = element.valign === 'middle' ? 'center' : element.valign === 'bottom' ? 'flex-end' : 'flex-start';
        node.style.textAlign = element.align ?? 'left';
        node.style.fontFamily = element.style?.['font-family'] ?? EDITOR_FONT;
        if (!element.style?.['font-size']) node.style.fontSize = '28px';
        if (!element.style?.color) node.style.color = '#141821';
        if (!element.style?.['line-height']) node.style.lineHeight = '1.3';
        const content = document.createElement('div');
        content.className = 'fig-text-content';
        content.innerHTML = element.html ?? '';
        node.append(content);
        break;
      }
      case 'code': {
        const pre = document.createElement('pre');
        pre.className = 'fig-code';
        pre.textContent = element.code;
        pre.style.cssText = 'margin:0;width:100%;height:100%;overflow:hidden;font:14px/1.5 ui-monospace,Menlo,monospace;white-space:pre-wrap;';
        node.append(pre);
        break;
      }
      case 'web': {
        const frame = document.createElement('iframe');
        frame.src = ctx.assetUrl(element.src);
        frame.title = element.title || 'Embedded page';
        frame.setAttribute('sandbox', 'allow-scripts');
        frame.style.cssText = 'width:100%;height:100%;border:0;pointer-events:none;';
        node.append(frame);
        break;
      }
      default:
        break;
    }
    return node;
  };

  const redraw = (): void => {
    for (const child of [...canvasEl.children]) {
      if (child !== overlays) child.remove();
    }
    for (const element of canvas.elements) {
      canvasEl.insertBefore(elementNode(element), overlays);
    }
    syncSelection();
  };

  const refreshConnectorNodes = (): void => {
    for (const element of canvas.elements) {
      if (element.type !== 'shape' || (element.shape !== 'line' && element.shape !== 'arrow')) continue;
      const node = canvasEl.querySelector<HTMLElement>(`.fig-el[data-element-id="${CSS.escape(element.id)}"]`);
      if (!node) continue;
      applyStyles(node, styleFor(element));
      node.innerHTML = shapeSvg(element);
    }
  };

  const syncSelection = (): void => {
    for (const node of canvasEl.querySelectorAll<HTMLElement>('.fig-el')) {
      node.classList.toggle('selected', editing && node.dataset.elementId === selectedId);
      node.querySelector('.fig-handle')?.remove();
    }
    for (const port of canvasEl.querySelectorAll<HTMLElement>('.fig-port')) port.remove();
    if (!editing || !selectedId) {
      renderProps();
      return;
    }
    const element = canvas.elements.find((candidate) => candidate.id === selectedId);
    const node = canvasEl.querySelector<HTMLElement>(`.fig-el[data-element-id="${CSS.escape(selectedId)}"]`);
    if (!element || !node) {
      renderProps();
      return;
    }
    if (element.type !== 'shape' || (element.shape !== 'line' && element.shape !== 'arrow' && element.shape !== 'brace')) {
      const handle = document.createElement('div');
      handle.className = 'fig-handle';
      handle.title = 'Resize';
      node.append(handle);
    }
    if (element.type !== 'shape' || (element.shape !== 'line' && element.shape !== 'arrow' && element.shape !== 'brace')) {
      const cx = element.x + element.w / 2;
      const cy = element.y + element.h / 2;
      for (const port of connectorPorts(element)) {
        const rotated = rotatePoint(port.x, port.y, cx, cy, element.rot ?? 0);
        const dot = document.createElement('div');
        dot.className = 'fig-port';
        dot.dataset.side = port.side;
        dot.dataset.portFrom = element.id;
        dot.title = 'Drag to connect to another element';
        dot.style.left = `${rotated.x}px`;
        dot.style.top = `${rotated.y}px`;
        overlays.append(dot);
      }
    }
    renderProps();
  };

  const cleanup: Array<() => void> = [];
  const onWindowPointer = (move: (event: PointerEvent) => void, up: (event: PointerEvent) => void): void => {
    const moveListener = (event: PointerEvent) => move(event);
    const upListener = (event: PointerEvent) => {
      window.removeEventListener('pointermove', moveListener);
      window.removeEventListener('pointerup', upListener);
      up(event);
    };
    window.addEventListener('pointermove', moveListener);
    window.addEventListener('pointerup', upListener);
    cleanup.push(() => {
      window.removeEventListener('pointermove', moveListener);
      window.removeEventListener('pointerup', upListener);
    });
  };

  const beginDrag = (element: SlideElement, event: PointerEvent): void => {
    const startX = event.clientX;
    const startY = event.clientY;
    const originX = element.x;
    const originY = element.y;
    const scale = scaleOf();
    let moved = false;
    let detached = false;
    onWindowPointer(
      (move) => {
        const dx = (move.clientX - startX) / scale;
        const dy = (move.clientY - startY) / scale;
        if (Math.abs(dx) + Math.abs(dy) > 0.5) moved = true;
        if (moved && !detached && element.type === 'shape' && (element.shape === 'line' || element.shape === 'arrow')) {
          // Dragging a connected line by hand detaches it from its anchors.
          delete element.connectorFrom;
          delete element.connectorTo;
          detached = true;
        }
        element.x = Math.round(originX + dx);
        element.y = Math.round(originY + dy);
        updateConnectorGeometry(canvas);
        const node = canvasEl.querySelector<HTMLElement>(`.fig-el[data-element-id="${CSS.escape(element.id)}"]`);
        if (node) applyStyles(node, styleFor(element));
        refreshConnectorNodes();
        syncSelection();
      },
      () => {
        if (moved) commit(true);
        else syncSelection();
      },
    );
  };

  const beginResize = (element: SlideElement, event: PointerEvent): void => {
    const startX = event.clientX;
    const startY = event.clientY;
    const originW = element.w;
    const originH = element.h;
    const scale = scaleOf();
    onWindowPointer(
      (move) => {
        element.w = Math.max(20, Math.round(originW + (move.clientX - startX) / scale));
        element.h = Math.max(16, Math.round(originH + (move.clientY - startY) / scale));
        updateConnectorGeometry(canvas);
        const node = canvasEl.querySelector<HTMLElement>(`.fig-el[data-element-id="${CSS.escape(element.id)}"]`);
        if (node) {
          node.style.width = `${element.w}px`;
          node.style.height = `${element.h}px`;
        }
        refreshConnectorNodes();
        syncSelection();
      },
      () => commit(true),
    );
  };

  const beginConnectorDrag = (source: SlideElement, start: { x: number; y: number }): void => {
    const draft = document.createElement('div');
    draft.className = 'fig-connector-draft';
    overlays.append(draft);
    const from = {
      x: source.x + source.w / 2,
      y: source.y + source.h / 2,
    };
    const updateDraft = (pointer: { x: number; y: number }): void => {
      // Draw from the source boundary toward the pointer.
      let sx = start.x;
      let sy = start.y;
      const dx = pointer.x - from.x;
      const dy = pointer.y - from.y;
      if (source.type === 'shape' && source.shape === 'ellipse') {
        const scale = 1 / Math.sqrt((dx * dx) / ((source.w / 2 + 2) ** 2) + (dy * dy) / ((source.h / 2 + 2) ** 2));
        sx = from.x + dx * scale;
        sy = from.y + dy * scale;
      }
      const length = Math.max(2, Math.hypot(pointer.x - sx, pointer.y - sy));
      const angle = Math.atan2(pointer.y - sy, pointer.x - sx);
      draft.style.left = `${sx}px`;
      draft.style.top = `${sy - 2}px`;
      draft.style.width = `${length}px`;
      draft.style.transformOrigin = '0 50%';
      draft.style.transform = `rotate(${angle}rad)`;
    };
    updateDraft(start);
    onWindowPointer(
      (move) => updateDraft(eventToCanvas(move)),
      (up) => {
        draft.remove();
        const point = eventToCanvas(up);
        const target = elementAtPoint(canvas.elements, point, source.id);
        if (!target) return;
        const startCenter = { x: source.x + source.w / 2, y: source.y + source.h / 2 };
        const endCenter = { x: target.x + target.w / 2, y: target.y + target.h / 2 };
        const connector = newConnectorElement({
          fromId: source.id,
          toId: target.id,
          x1: startCenter.x,
          y1: startCenter.y,
          x2: endCenter.x,
          y2: endCenter.y,
        });
        connector.z = canvas.elements.length + 1;
        canvas.elements.push(connector);
        updateConnectorGeometry(canvas);
        selectedId = connector.id;
        redraw();
        commit(true);
      },
    );
  };

  stage.addEventListener('pointerdown', (event) => {
    if (!editing) return;
    if ((event.target as HTMLElement).closest('.fig-toolbar, .fig-props')) return;
    if ((event.target as HTMLElement).closest('[contenteditable="true"]')) return;
    const port = (event.target as HTMLElement).closest<HTMLElement>('.fig-port');
    if (port) {
      const source = canvas.elements.find((candidate) => candidate.id === port.dataset.portFrom);
      if (source) {
        event.preventDefault();
        event.stopPropagation();
        const point = eventToCanvas(event);
        beginConnectorDrag(source, point);
      }
      return;
    }
    const handle = (event.target as HTMLElement).closest<HTMLElement>('.fig-handle');
    if (handle) {
      const id = handle.closest<HTMLElement>('.fig-el')?.dataset.elementId;
      const element = canvas.elements.find((candidate) => candidate.id === id);
      if (element) {
        event.preventDefault();
        event.stopPropagation();
        beginResize(element, event);
      }
      return;
    }
    const node = (event.target as HTMLElement).closest<HTMLElement>('.fig-el');
    if (!node) {
      select(null);
      return;
    }
    event.preventDefault();
    const id = node.dataset.elementId!;
    const element = canvas.elements.find((candidate) => candidate.id === id);
    if (!element) return;
    select(id);
    ctx.selectBlock(block.id);
    beginDrag(element, event);
  });

  stage.addEventListener('dblclick', (event) => {
    if (!editing) return;
    const node = (event.target as HTMLElement).closest<HTMLElement>('.fig-el');
    if (!node) return;
    const element = canvas.elements.find((candidate) => candidate.id === node.dataset.elementId);
    if (!element || element.type !== 'text') return;
    const content = node.querySelector<HTMLElement>('.fig-text-content');
    if (!content) return;
    event.preventDefault();
    event.stopPropagation();
    content.contentEditable = 'true';
    content.focus();
    const range = document.createRange();
    range.selectNodeContents(content);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    const finish = (): void => {
      content.contentEditable = 'false';
      element.html = sanitizeInlineHtml(content.innerHTML);
      content.innerHTML = element.html;
      commit(true);
    };
    content.addEventListener('blur', finish, { once: true });
  });

  const select = (id: string | null): void => {
    selectedId = id;
    syncSelection();
  };

  const removeSelected = (): void => {
    if (!selectedId) return;
    const id = selectedId;
    canvas.elements = canvas.elements.filter((candidate) => {
      if (candidate.id === id) return false;
      if (candidate.type === 'shape' && (candidate.connectorFrom === id || candidate.connectorTo === id)) return false;
      return true;
    });
    selectedId = null;
    redraw();
    commit(true);
  };

  const addElement = (partial: Record<string, unknown>, selectNew = true): SlideElement => {
    const fallbackIndex = canvas.elements.length;
    const parsed = ElementSchema.parse({
      id: `el-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      rot: 0, z: fallbackIndex + 1, opacity: 1, class: [], style: {},
      ...partial,
    }) as SlideElement;
    canvas.elements.push(parsed);
    updateConnectorGeometry(canvas);
    if (selectNew) selectedId = parsed.id;
    redraw();
    commit(true);
    return parsed;
  };

  const addAtCenter = (w: number, h: number): { x: number; y: number } => {
    const offset = (canvas.elements.length % 5) * 22;
    return {
      x: Math.round((canvas.w - w) / 2 + offset),
      y: Math.round((canvas.h - h) / 2 + offset),
    };
  };

  let props: HTMLElement | null = null;
  function renderProps(): void {
    if (!props) return;
    props.replaceChildren();
    if (!editing || !selectedId) {
      props.hidden = true;
      return;
    }
    const element = canvas.elements.find((candidate) => candidate.id === selectedId);
    if (!element) {
      props.hidden = true;
      return;
    }
    if (element.type !== 'shape') {
      props.hidden = true;
      return;
    }
    props.hidden = false;
    const isLine = element.shape === 'line' || element.shape === 'arrow';
    const makeColor = (title: string, value: string | null | undefined, onChange: (next: string | null) => void): HTMLElement => {
      const label = document.createElement('label');
      label.className = 'fig-prop';
      label.title = title;
      const input = document.createElement('input');
      input.type = 'color';
      input.value = /^#[0-9a-f]{6}$/i.test(value ?? '') ? value! : '#3b82f6';
      input.setAttribute('aria-label', title);
      input.addEventListener('pointerdown', (event) => event.stopPropagation());
      input.addEventListener('input', () => {
        onChange(input.value);
        refreshShapeAfterStyle(element);
      });
      input.addEventListener('change', () => commit(true));
      label.append(input);
      return label;
    };
    if (!isLine) {
      props.append(makeColor('Fill colour', element.fill, (next) => { element.fill = next; }));
      const noFill = document.createElement('button');
      noFill.type = 'button';
      noFill.className = 'fig-prop-button';
      noFill.textContent = 'No fill';
      noFill.title = 'Remove fill';
      noFill.addEventListener('click', () => {
        element.fill = null;
        refreshShapeAfterStyle(element);
        commit(true);
      });
      props.append(noFill);
    }
    props.append(makeColor('Stroke colour', element.stroke, (next) => { element.stroke = next; }));
    const widthLabel = document.createElement('label');
    widthLabel.className = 'fig-prop fig-prop-number';
    widthLabel.title = 'Stroke width';
    const widthInput = document.createElement('input');
    widthInput.type = 'number';
    widthInput.min = '0';
    widthInput.max = '24';
    widthInput.step = '1';
    widthInput.value = String(element.strokeWidth ?? 2);
    widthInput.setAttribute('aria-label', 'Stroke width');
    widthInput.addEventListener('pointerdown', (event) => event.stopPropagation());
    widthInput.addEventListener('change', () => {
      const value = Number(widthInput.value);
      if (Number.isFinite(value)) {
        element.strokeWidth = Math.max(0, Math.min(24, value));
        refreshShapeAfterStyle(element);
        commit(true);
      }
    });
    widthLabel.append(widthInput);
    props.append(widthLabel);
    if (element.shape === 'arrow' || element.shape === 'line') {
      const head = document.createElement('button');
      head.type = 'button';
      head.className = `fig-prop-button${element.arrowEnd ? ' active' : ''}`;
      head.textContent = 'Arrowhead';
      head.title = 'Toggle an arrowhead at the end';
      head.addEventListener('click', () => {
        element.arrowEnd = !element.arrowEnd;
        refreshShapeAfterStyle(element);
        syncSelection();
        commit(true);
      });
      props.append(head);
    }
    const duplicate = document.createElement('button');
    duplicate.type = 'button';
    duplicate.className = 'fig-prop-button';
    duplicate.textContent = 'Duplicate';
    duplicate.title = 'Duplicate the selected element';
    duplicate.addEventListener('click', () => {
      const copy = ElementSchema.parse({
        ...structuredClone(element),
        id: `el-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
        x: element.x + 24,
        y: element.y + 24,
        z: canvas.elements.length + 1,
      }) as SlideElement;
      if (copy.type === 'shape') {
        delete copy.connectorFrom;
        delete copy.connectorTo;
      }
      canvas.elements.push(copy);
      selectedId = copy.id;
      redraw();
      commit(true);
    });
    props.append(duplicate);
    const forward = document.createElement('button');
    forward.type = 'button';
    forward.className = 'fig-prop-button';
    forward.textContent = 'Forward';
    forward.title = 'Bring forward';
    forward.addEventListener('click', () => {
      const index = canvas.elements.indexOf(element);
      if (index >= 0 && index < canvas.elements.length - 1) {
        canvas.elements.splice(index, 1);
        canvas.elements.splice(index + 1, 0, element);
        redraw();
        commit(true);
      }
    });
    const backward = document.createElement('button');
    backward.type = 'button';
    backward.className = 'fig-prop-button';
    backward.textContent = 'Back';
    backward.title = 'Send backward';
    backward.addEventListener('click', () => {
      const index = canvas.elements.indexOf(element);
      if (index > 0) {
        canvas.elements.splice(index, 1);
        canvas.elements.splice(index - 1, 0, element);
        redraw();
        commit(true);
      }
    });
    props.append(forward, backward);
  }

  const refreshShapeAfterStyle = (element: SlideElement): void => {
    if (element.type !== 'shape') return;
    const node = canvasEl.querySelector<HTMLElement>(`.fig-el[data-element-id="${CSS.escape(element.id)}"]`);
    if (!node) return;
    node.innerHTML = shapeSvg(element);
    const handle = document.createElement('div');
    handle.className = 'fig-handle';
    handle.title = 'Resize';
    if (element.shape !== 'line' && element.shape !== 'arrow' && element.shape !== 'brace') node.append(handle);
  };

  if (editing) {
    const toolbar = document.createElement('div');
    toolbar.className = 'fig-toolbar';
    toolbar.addEventListener('pointerdown', (event) => event.stopPropagation());
    const addButton = (icon: string, tooltip: string, action: () => void) =>
      iconButton(icon, tooltip, action, 'ui-icon-button fig-tool');
    const addShape = (kind: FigureShapeKind) => {
      const horizontal = kind === 'line' || kind === 'arrow' || kind === 'double-arrow' || kind === 'brace';
      const w = horizontal ? 280 : kind === 'star' || kind === 'hexagon' ? 180 : 260;
      const h = horizontal ? 20 : kind === 'star' || kind === 'hexagon' ? 180 : 160;
      const box = addAtCenter(w, h);
      const element = newFigureShapeElement(kind, box.x, box.y, w, h);
      if (horizontal && kind !== 'brace') {
        element.y = box.y + h / 2 - 2;
        element.h = 4;
      }
      element.z = canvas.elements.length + 1;
      canvas.elements.push(element);
      updateConnectorGeometry(canvas);
      selectedId = element.id;
      redraw();
      commit(true);
    };
    const addText = () => {
      const box = addAtCenter(340, 70);
      addElement({
        type: 'text', ...box, w: 340, h: 70,
        html: '<p style="margin:0;">Text</p>', align: 'center', valign: 'middle',
        style: { 'font-size': '30px', color: '#141821' },
      });
    };
    const addImage = async () => {
      const src = await ctx.importImage();
      if (!src) return;
      const box = addAtCenter(480, 320);
      addElement({ type: 'image', ...box, w: 480, h: 320, src, fit: 'contain', alt: '' });
    };
    const addCode = () => {
      const box = addAtCenter(360, 140);
      addElement({ type: 'code', ...box, w: 360, h: 140, code: '// code', language: 'plaintext', style: { background: '#111827', borderRadius: '10px', padding: '10px' } });
    };
    for (const preset of Object.values(FIGURE_SHAPES)) {
      toolbar.append(addButton(
        SHAPE_TOOL_ICONS[preset.kind],
        `Add ${preset.label.toLowerCase()}`,
        () => addShape(preset.kind),
      ));
    }
    toolbar.append(
      addButton(TEXT_TOOL_ICON, 'Add text', addText),
      addButton(IMAGE_TOOL_ICON, 'Add image', () => void addImage()),
      addButton(CODE_TOOL_ICON, 'Add code block', addCode),
      addButton(TRASH_ICON, 'Delete selected element', removeSelected),
      addButton(CHECK_ICON, 'Done editing figure', () => {
        ctx.setFigureEditing(null);
      }),
    );
    props = document.createElement('div');
    props.className = 'fig-props';
    props.hidden = true;
    props.addEventListener('pointerdown', (event) => event.stopPropagation());
    view.append(toolbar, props);

    const onKeyDown = (event: KeyboardEvent): void => {
      if (!view.isConnected) {
        window.removeEventListener('keydown', onKeyDown);
        return;
      }
      if (event.key !== 'Delete' && event.key !== 'Backspace') return;
      const active = document.activeElement;
      if (active && (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || (active instanceof HTMLElement && active.isContentEditable))) return;
      if (!selectedId) return;
      event.preventDefault();
      removeSelected();
    };
    window.addEventListener('keydown', onKeyDown);
  }

  if (!editing) {
    const editButton = iconButton(PENCIL_ICON, 'Edit figure', () => ctx.setFigureEditing(block.id), 'ui-icon-button figure-edit-button');
    view.append(editButton);
    stage.addEventListener('click', () => ctx.selectBlock(block.id));
  }

  const observer = new ResizeObserver(() => fitScale());
  observer.observe(stage);
  requestAnimationFrame(() => fitScale());

  redraw();
  fitScale();
  return view;
}
