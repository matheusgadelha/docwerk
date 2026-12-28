import { ElementSchema, type FigureBlock, type FigureCanvas, type SlideElement } from '@shared/doc.js';
import { shapeSvg } from '@shared/shapeSvg.js';
import {
  ARROW_TOOL_ICON,
  ELLIPSE_ICON,
  IMAGE_TOOL_ICON,
  PENCIL_ICON,
  RECT_ICON,
  TEXT_TOOL_ICON,
  TRASH_ICON,
  CHECK_ICON,
  iconButton,
} from '../editor/icons.js';
import { sanitizeInlineHtml } from './text.js';
import type { DocViewContext } from './context.js';

const EDITOR_FONT = 'Helvetica Neue, Inter, system-ui, sans-serif';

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

/**
 * Render one figure block's canvas. In edit mode the elements become live:
 * select, drag, resize, double-click text, add shapes/text/arrows/images,
 * delete, and Done. Commits go straight to the store without a full document
 * rerender so pointer drags stay smooth.
 */
export function renderFigure(block: FigureBlock, ctx: DocViewContext): HTMLElement {
  const view = document.createElement('div');
  view.className = 'figure-view';
  let editing = ctx.editingFigureId === block.id;
  view.classList.toggle('editing', editing);
  const canvas: FigureCanvas = structuredClone(block.canvas);
  let selectedId: string | null = null;

  const stage = document.createElement('div');
  stage.className = 'figure-stage';
  stage.style.aspectRatio = `${canvas.w} / ${canvas.h}`;
  const canvasEl = document.createElement('div');
  canvasEl.className = 'figure-canvas';
  canvasEl.style.width = `${canvas.w}px`;
  canvasEl.style.height = `${canvas.h}px`;
  canvasEl.style.background = canvas.background ?? '#ffffff';
  stage.append(canvasEl);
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

  const commit = (history = true): void => {
    ctx.changeFigure(block.id, structuredClone(canvas), { render: false, history });
  };

  const redraw = (): void => {
    canvasEl.replaceChildren();
    for (const element of canvas.elements) {
      canvasEl.append(elementNode(element));
    }
    updateSelection();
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

  const syncSelection = (): void => {
    for (const node of canvasEl.querySelectorAll<HTMLElement>('.fig-el')) {
      node.classList.toggle('selected', editing && node.dataset.elementId === selectedId);
      node.querySelector('.fig-handle')?.remove();
    }
    if (!editing || !selectedId) return;
    const node = canvasEl.querySelector<HTMLElement>(`.fig-el[data-element-id="${CSS.escape(selectedId)}"]`);
    if (!node) return;
    const handle = document.createElement('div');
    handle.className = 'fig-handle';
    handle.title = 'Resize';
    node.append(handle);
  };
  const updateSelection = syncSelection;

  const select = (id: string | null): void => {
    selectedId = id;
    updateSelection();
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
    const node = canvasEl.querySelector<HTMLElement>(`.fig-el[data-element-id="${CSS.escape(element.id)}"]`);
    onWindowPointer(
      (move) => {
        element.x = Math.round(originX + (move.clientX - startX) / scale);
        element.y = Math.round(originY + (move.clientY - startY) / scale);
        if (node) {
          node.style.left = `${element.x}px`;
          node.style.top = `${element.y}px`;
        }
      },
      () => commit(true),
    );
  };

  const beginResize = (element: SlideElement, event: PointerEvent): void => {
    const startX = event.clientX;
    const startY = event.clientY;
    const originW = element.w;
    const originH = element.h;
    const scale = scaleOf();
    const node = canvasEl.querySelector<HTMLElement>(`.fig-el[data-element-id="${CSS.escape(element.id)}"]`);
    onWindowPointer(
      (move) => {
        element.w = Math.max(20, Math.round(originW + (move.clientX - startX) / scale));
        element.h = Math.max(16, Math.round(originH + (move.clientY - startY) / scale));
        if (node) {
          node.style.width = `${element.w}px`;
          node.style.height = `${element.h}px`;
        }
      },
      () => commit(true),
    );
  };

  stage.addEventListener('pointerdown', (event) => {
    if (!editing) return;
    if ((event.target as HTMLElement).closest('.fig-toolbar')) return;
    if ((event.target as HTMLElement).closest('[contenteditable="true"]')) return;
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

  const addElement = (partial: Record<string, unknown>): void => {
    const fallbackIndex = canvas.elements.length;
    const parsed = ElementSchema.parse({
      id: `el-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      rot: 0, z: fallbackIndex + 1, opacity: 1, class: [], style: {},
      ...partial,
    }) as SlideElement;
    canvas.elements.push(parsed);
    redraw();
    select(parsed.id);
    commit(true);
  };

  const addAtCenter = (w: number, h: number): { x: number; y: number } => {
    const offset = (canvas.elements.length % 5) * 18;
    return {
      x: Math.round((canvas.w - w) / 2 + offset),
      y: Math.round((canvas.h - h) / 2 + offset),
    };
  };

  if (editing) {
    const toolbar = document.createElement('div');
    toolbar.className = 'fig-toolbar';
    toolbar.addEventListener('pointerdown', (event) => event.stopPropagation());
    const addButton = (icon: string, tooltip: string, action: () => void) =>
      iconButton(icon, tooltip, action, 'ui-icon-button fig-tool');
    const addRect = () => {
      const box = addAtCenter(300, 160);
      addElement({
        type: 'shape', shape: 'rect', ...box, w: 300, h: 160,
        fill: '#ffffff', stroke: '#3b82f6', strokeWidth: 3, radius: 16,
      });
    };
    const addEllipse = () => {
      const box = addAtCenter(240, 160);
      addElement({
        type: 'shape', shape: 'ellipse', ...box, w: 240, h: 160,
        fill: '#dbeafe', stroke: '#3b82f6', strokeWidth: 3,
      });
    };
    const addArrow = () => {
      const box = addAtCenter(280, 100);
      addElement({
        type: 'shape', shape: 'line', x: box.x, y: box.y + 48, w: 280, h: 2,
        fill: null, stroke: '#263042', strokeWidth: 4, arrowEnd: true,
      });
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
    toolbar.append(
      addButton(RECT_ICON, 'Add rectangle', addRect),
      addButton(ELLIPSE_ICON, 'Add ellipse', addEllipse),
      addButton(ARROW_TOOL_ICON, 'Add arrow', addArrow),
      addButton(TEXT_TOOL_ICON, 'Add text', addText),
      addButton(IMAGE_TOOL_ICON, 'Add image', () => void addImage()),
      addButton(TRASH_ICON, 'Delete selected element', () => {
        if (!selectedId) return;
        canvas.elements = canvas.elements.filter((candidate) => candidate.id !== selectedId);
        selectedId = null;
        redraw();
        commit(true);
      }),
      addButton(CHECK_ICON, 'Done editing figure', () => {
        ctx.setFigureEditing(null);
      }),
    );
    view.append(toolbar);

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
      canvas.elements = canvas.elements.filter((candidate) => candidate.id !== selectedId);
      selectedId = null;
      redraw();
      commit(true);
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
  // Initial fit after insertion into the DOM.
  requestAnimationFrame(() => fitScale());

  redraw();
  fitScale();
  return view;
}
