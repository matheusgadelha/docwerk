import { ElementSchema, stripHtml, type SlideElement } from './doc.js';
import { shapeSvg } from './shapeSvg.js';

/**
 * DocWerk figure helpers shared by the editor, the CLI and exporters:
 * curated shape presets (drawn as vector paths), smart-connector geometry and
 * a standalone SVG rendering of a figure canvas.
 */

export type FigureShapeKind =
  | 'rect'
  | 'rounded-rect'
  | 'ellipse'
  | 'diamond'
  | 'triangle'
  | 'hexagon'
  | 'star'
  | 'chevron'
  | 'cylinder'
  | 'line'
  | 'arrow'
  | 'double-arrow'
  | 'brace';

export interface FigureShapePreset {
  kind: FigureShapeKind;
  label: string;
  shape: 'rect' | 'ellipse' | 'line' | 'arrow' | 'brace' | 'path';
  path?: string;
  radius?: number;
  defaultFill?: string | null;
  defaultStroke?: string;
  arrowStart?: boolean;
  arrowEnd?: boolean;
}

const STAR_POINTS = (() => {
  const points: string[] = [];
  for (let i = 0; i < 10; i++) {
    const radius = i % 2 === 0 ? 48 : 20;
    const angle = (-Math.PI / 2) + (i * Math.PI) / 5;
    points.push(`${(50 + Math.cos(angle) * radius).toFixed(1)} ${(50 + Math.sin(angle) * radius).toFixed(1)}`);
  }
  return points.join(' L ');
})();

export const FIGURE_SHAPES: Record<FigureShapeKind, FigureShapePreset> = {
  rect: { kind: 'rect', label: 'Rectangle', shape: 'rect', defaultFill: '#ffffff', defaultStroke: '#3b82f6' },
  'rounded-rect': { kind: 'rounded-rect', label: 'Rounded rectangle', shape: 'rect', radius: 22, defaultFill: '#ffffff', defaultStroke: '#3b82f6' },
  ellipse: { kind: 'ellipse', label: 'Ellipse', shape: 'ellipse', defaultFill: '#dbeafe', defaultStroke: '#3b82f6' },
  diamond: { kind: 'diamond', label: 'Diamond', shape: 'path', path: 'M 50 3 L 97 50 L 50 97 L 3 50 Z', defaultFill: '#ffffff', defaultStroke: '#3b82f6' },
  triangle: { kind: 'triangle', label: 'Triangle', shape: 'path', path: 'M 50 4 L 96 94 L 4 94 Z', defaultFill: '#ffffff', defaultStroke: '#3b82f6' },
  hexagon: { kind: 'hexagon', label: 'Hexagon', shape: 'path', path: 'M 25 4 L 75 4 L 98 50 L 75 96 L 25 96 L 2 50 Z', defaultFill: '#ffffff', defaultStroke: '#3b82f6' },
  star: { kind: 'star', label: 'Star', shape: 'path', path: `M ${STAR_POINTS} Z`, defaultFill: '#fde68a', defaultStroke: '#d97706' },
  chevron: { kind: 'chevron', label: 'Chevron', shape: 'path', path: 'M 4 8 L 42 8 L 78 50 L 42 92 L 4 92 L 38 50 Z', defaultFill: '#ffffff', defaultStroke: '#3b82f6' },
  cylinder: {
    kind: 'cylinder', label: 'Cylinder', shape: 'path',
    path: 'M 6 16 A 44 12 0 0 1 94 16 L 94 84 A 44 12 0 0 1 6 84 Z M 6 16 A 44 12 0 0 0 94 16',
    defaultFill: '#ffffff', defaultStroke: '#3b82f6',
  },
  line: { kind: 'line', label: 'Line', shape: 'line' },
  arrow: { kind: 'arrow', label: 'Arrow', shape: 'arrow', arrowEnd: true },
  'double-arrow': { kind: 'double-arrow', label: 'Double arrow', shape: 'arrow', arrowStart: true, arrowEnd: true },
  brace: { kind: 'brace', label: 'Brace', shape: 'brace' },
};

export const FIGURE_SHAPE_LIST: FigureShapePreset[] = Object.values(FIGURE_SHAPES);

let shapeCounter = 0;
function nextElementId(prefix: string): string {
  shapeCounter = (shapeCounter + 1) % 46656;
  return `${prefix}-${Date.now().toString(36)}${shapeCounter.toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

export function newFigureShapeElement(
  kind: FigureShapeKind,
  x: number,
  y: number,
  w: number,
  h: number,
): SlideElement {
  const preset = FIGURE_SHAPES[kind];
  const partial: Record<string, unknown> = {
    id: nextElementId('el'),
    type: 'shape',
    shape: preset.shape,
    x: Math.round(x),
    y: Math.round(y),
    w: Math.max(2, Math.round(w)),
    h: Math.max(2, Math.round(h)),
    fill: preset.shape === 'line' || preset.shape === 'arrow' || preset.shape === 'brace' ? null : preset.defaultFill ?? '#ffffff',
    stroke: preset.defaultStroke ?? '#3b82f6',
    strokeWidth: preset.shape === 'line' || preset.shape === 'arrow' ? 4 : 3,
    radius: preset.radius ?? 0,
    arrowStart: preset.arrowStart ?? false,
    arrowEnd: preset.arrowEnd ?? false,
  };
  if (preset.shape === 'path') {
    partial.path = preset.path;
    partial.pathSize = { w: 100, h: 100 };
  }
  return ElementSchema.parse(partial) as SlideElement;
}

export interface Point {
  x: number;
  y: number;
}

export type BoundedElement = Extract<SlideElement, { type: 'shape' | 'text' | 'image' | 'code' | 'web' | 'html' }>;
export type ShapeElement = Extract<SlideElement, { type: 'shape' }>;

export function isConnectorLine(element: SlideElement): element is ShapeElement {
  return element.type === 'shape' && (element.shape === 'line' || element.shape === 'arrow');
}

function centerOf(element: SlideElement): Point {
  return { x: element.x + element.w / 2, y: element.y + element.h / 2 };
}

/**
 * Where the ray from `from` toward `to` leaves `element`'s outline. Shapes are
 * approximated by their bounding box; ellipses use the exact ellipse boundary.
 */
export function boundaryPointToward(element: SlideElement, from: Point, to: Point): Point {
  const center = centerOf(element);
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (dx === 0 && dy === 0) return center;
  const hw = element.w / 2 + 2;
  const hh = element.h / 2 + 2;
  if (element.type === 'shape' && element.shape === 'ellipse') {
    const scale = 1 / Math.sqrt((dx * dx) / (hw * hw) + (dy * dy) / (hh * hh));
    return { x: center.x + dx * scale, y: center.y + dy * scale };
  }
  const tx = dx === 0 ? Infinity : hw / Math.abs(dx);
  const ty = dy === 0 ? Infinity : hh / Math.abs(dy);
  const t = Math.min(tx, ty);
  return { x: center.x + dx * t, y: center.y + dy * t };
}

/**
 * Place a connector's box so it runs between its two attached elements. The
 * line element is always drawn left-centre to right-centre in its own box, so
 * the box is positioned at the midpoint and rotated to the chosen angle.
 */
export function updateConnectorGeometry(canvas: { elements: SlideElement[] }): void {
  const byId = new Map(canvas.elements.map((element) => [element.id, element]));
  for (const element of canvas.elements) {
    if (!isConnectorLine(element) || !element.connectorFrom || !element.connectorTo) continue;
    const from = byId.get(element.connectorFrom);
    const to = byId.get(element.connectorTo);
    if (!from || !to || from.id === to.id || isConnectorLine(from) || isConnectorLine(to)) continue;
    const a = boundaryPointToward(from, centerOf(from), centerOf(to));
    const b = boundaryPointToward(to, centerOf(to), centerOf(from));
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.max(2, Math.hypot(dx, dy));
    const thickness = Math.max(2, element.h);
    element.w = Math.round(length * 100) / 100;
    element.h = thickness;
    element.x = Math.round((a.x + dx / 2 - length / 2) * 100) / 100;
    element.y = Math.round((a.y + dy / 2 - thickness / 2) * 100) / 100;
    element.rot = Math.round((Math.atan2(dy, dx) * 180) / Math.PI * 100) / 100;
    element.flipX = undefined;
    element.flipY = undefined;
    element.control = null;
  }
}

/** Four connection ports around a shape, for the figure toolbar's drag handles. */
export function connectorPorts(element: SlideElement): Array<{ side: 'top' | 'right' | 'bottom' | 'left'; x: number; y: number }> {
  return [
    { side: 'top', x: element.x + element.w / 2, y: element.y },
    { side: 'right', x: element.x + element.w, y: element.y + element.h / 2 },
    { side: 'bottom', x: element.x + element.w / 2, y: element.y + element.h },
    { side: 'left', x: element.x, y: element.y + element.h / 2 },
  ];
}

/** Whether the given canvas point lies within an element's box (with a little slop). */
export function elementAtPoint(elements: readonly SlideElement[], point: Point, excludeId?: string, slop = 10): SlideElement | null {
  let fallback: SlideElement | null = null;
  for (let index = elements.length - 1; index >= 0; index--) {
    const element = elements[index]!;
    if (element.id === excludeId) continue;
    if (element.type === 'html') continue;
    if (isConnectorLine(element)) continue;
    if (
      point.x >= element.x - slop && point.x <= element.x + element.w + slop
      && point.y >= element.y - slop && point.y <= element.y + element.h + slop
    ) {
      // Labels sitting inside a box should not steal the connection target
      // from the box itself; prefer a non-text container behind them.
      if (element.type === 'text' || element.type === 'code') {
        fallback ??= element;
        continue;
      }
      return element;
    }
  }
  return fallback;
}

export interface ConnectorDraft {
  fromId: string;
  toId: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export function newConnectorElement(draft: ConnectorDraft): SlideElement {
  const dx = draft.x2 - draft.x1;
  const dy = draft.y2 - draft.y1;
  const length = Math.max(2, Math.hypot(dx, dy));
  const element = ElementSchema.parse({
    id: nextElementId('el'),
    type: 'shape',
    shape: 'arrow',
    x: Math.round(draft.x1 + dx / 2 - length / 2),
    y: Math.round(draft.y1 + dy / 2 - 2),
    w: Math.round(length),
    h: 4,
    rot: Math.round((Math.atan2(dy, dx) * 180) / Math.PI * 100) / 100,
    fill: null,
    stroke: '#263042',
    strokeWidth: 4,
    arrowEnd: true,
    arrowStart: false,
    connectorFrom: draft.fromId,
    connectorTo: draft.toId,
  }) as SlideElement;
  return element;
}

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function transformAttr(element: SlideElement): string {
  const cx = element.w / 2;
  const cy = element.h / 2;
  const parts: string[] = [];
  if (element.rot) parts.push(`rotate(${element.rot} ${cx} ${cy})`);
  const sx = element.flipX ? -1 : 1;
  const sy = element.flipY ? -1 : 1;
  if (sx !== 1 || sy !== 1) parts.push(`translate(${cx} ${cy}) scale(${sx} ${sy}) translate(${-cx} ${-cy})`);
  return parts.join(' ');
}

/**
 * Standalone SVG for a figure canvas. Shape drawing reuses `shapeSvg` so the
 * export matches the editor; text and code are drawn as SVG text lines so the
 * result renders in SVG viewers, browsers and Word without HTML foreignObjects.
 */
export function figureToSvg(
  canvas: { w: number; h: number; background?: string | null; elements: readonly SlideElement[] },
  options: { resolveImage?: (src: string) => string | undefined; padding?: number } = {},
): string {
  const sorted = [...canvas.elements].sort((a, b) => a.z - b.z);
  const parts: string[] = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${canvas.w}" height="${canvas.h}" viewBox="0 0 ${canvas.w} ${canvas.h}">`);
  parts.push(`<rect x="0" y="0" width="${canvas.w}" height="${canvas.h}" fill="${escapeXml(canvas.background ?? '#ffffff')}"/>`);
  for (const element of sorted) {
    const transform = transformAttr(element);
    const open = `<g transform="translate(${element.x} ${element.y})${transform ? ` ${transform}` : ''}" opacity="${element.opacity ?? 1}">`;
    if (element.type === 'shape') {
      const svg = shapeSvgForExport(element);
      parts.push(open + svg + '</g>');
    } else if (element.type === 'text') {
      parts.push(open + textToSvg(element) + '</g>');
    } else if (element.type === 'code') {
      parts.push(open + codeToSvg(element) + '</g>');
    } else if (element.type === 'image') {
      const href = options.resolveImage?.(element.src);
      if (href) {
        const fit = element.fit ?? 'contain';
        const preserve = fit === 'cover' ? 'xMidYMid slice' : fit === 'fill' ? 'none' : 'xMidYMid meet';
        parts.push(open + `<image href="${escapeXml(href)}" x="0" y="0" width="${element.w}" height="${element.h}" preserveAspectRatio="${preserve}"/>` + '</g>');
      }
    }
  }
  parts.push('</svg>');
  return parts.join('');
}

function shapeSvgForExport(element: ShapeElement): string {
  // shapeSvg returns a viewBox-sized svg at 100%; give the nested svg the
  // element's own pixel size so it draws inside the translated group.
  return shapeSvg(element).replace(
    'width="100%" height="100%"',
    `x="0" y="0" width="${element.w}" height="${element.h}"`,
  );
}


function fontFamilyOf(element: SlideElement): string {
  const family = element.style?.['font-family'];
  return family ? family.replace(/["']/g, '') : 'Helvetica Neue, Arial, sans-serif';
}

function textLinesOf(element: Extract<SlideElement, { type: 'text' }>): string[] {
  const plain = stripHtml(element.html ?? '');
  if (!plain) return [];
  // Split on paragraph-ish separators captured by block flattening only when
  // explicit <br> present; stripHtml collapses them to spaces, so also scan.
  const html = element.html ?? '';
  const chunks = html.split(/<br\s*\/?>|<\/p>|<\/div>/i).map((chunk) => stripHtml(chunk).trim()).filter(Boolean);
  return chunks.length ? chunks : [plain];
}

function textToSvg(element: Extract<SlideElement, { type: 'text' }>): string {
  const fontSize = parseFloat(element.style?.['font-size'] ?? '28') || 28;
  const color = element.style?.color ?? '#141821';
  const align = element.align ?? 'left';
  const lines = textLinesOf(element);
  const lineHeight = fontSize * (parseFloat(element.style?.['line-height'] ?? '') || 1.3);
  const totalHeight = lines.length * lineHeight;
  let startY: number;
  if (element.valign === 'middle') startY = Math.max(fontSize, (element.h - totalHeight) / 2 + fontSize * 0.85);
  else if (element.valign === 'bottom') startY = Math.max(fontSize, element.h - totalHeight + fontSize * 0.85);
  else startY = fontSize * 0.95;
  const anchor = align === 'center' ? 'middle' : align === 'right' ? 'end' : 'start';
  const x = align === 'center' ? element.w / 2 : align === 'right' ? element.w - 4 : 4;
  const weight = element.style?.['font-weight'] ?? '400';
  const style = element.style?.['font-style'] ?? 'normal';
  const tspans = lines.map((line, index) =>
    `<tspan x="${x}" y="${startY + index * lineHeight}">${escapeXml(line)}</tspan>`).join('');
  return `<text font-family="${escapeXml(fontFamilyOf(element))}" font-size="${fontSize}" font-weight="${escapeXml(weight)}" font-style="${escapeXml(style)}" fill="${escapeXml(color)}" text-anchor="${anchor}" xml:space="preserve">${tspans}</text>`;
}

function codeToSvg(element: Extract<SlideElement, { type: 'code' }>): string {
  const fontSize = 14;
  const lineHeight = fontSize * 1.5;
  const lines = element.code.split('\n');
  const tspans = lines.map((line, index) =>
    `<tspan x="8" y="${fontSize + 6 + index * lineHeight}">${escapeXml(line)}</tspan>`).join('');
  return `<text font-family="Menlo, Consolas, monospace" font-size="${fontSize}" fill="#e5e7eb" xml:space="preserve">${tspans}</text>`;
}
