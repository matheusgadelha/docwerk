/**
 * Inline SVG icons for the editor's small controls. One visual language:
 * 16px boxes drawn with the current text colour, so buttons can stay icon-only
 * and explain themselves through `title` / `aria-label`.
 */

function icon(body: string, className = 'ui-icon'): string {
  return `<svg class="${className}" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
}

export const AGENT_ICON = icon(
  '<rect x="2.5" y="5.2" width="11" height="8.3" rx="2.2"/>'
  + '<circle cx="5.9" cy="9.4" r="1.05" fill="currentColor" stroke="none"/>'
  + '<circle cx="10.1" cy="9.4" r="1.05" fill="currentColor" stroke="none"/>'
  + '<path d="M8 5.2V3.1"/><circle cx="8" cy="2.2" r="0.9" fill="currentColor" stroke="none"/>'
  + '<path d="M6.4 11.4h3.2"/>',
);

export const CLOSE_ICON = icon('<path d="M4 4l8 8M12 4l-8 8"/>');

export const COPY_ICON = icon(
  '<rect x="5.5" y="5.5" width="8" height="8" rx="1.6"/>'
  + '<path d="M10.5 5.5v-1A1.5 1.5 0 0 0 9 3H4A1.5 1.5 0 0 0 2.5 4.5v5A1.5 1.5 0 0 0 4 11h1.5"/>',
);

export const CHECK_ICON = icon('<path d="M3 8.4l3.2 3.1L13 4.8"/>');

export const LINK_ICON = icon(
  '<path d="M6.8 9.2l2.4-2.4"/>'
  + '<path d="M5.5 7.3 4.3 8.5a2.5 2.5 0 0 0 3.5 3.5l1.2-1.2"/>'
  + '<path d="M10.5 8.7l1.2-1.2a2.5 2.5 0 0 0-3.5-3.5L7 5.2"/>',
);

export const UNLINK_ICON = icon(
  '<path d="M9.6 6.4 10.8 5.2a2.3 2.3 0 0 0-3.2-3.2L6.4 3.2"/>'
  + '<path d="M6.4 9.6 5.2 10.8a2.3 2.3 0 0 0 3.2 3.2l1.2-1.2"/>'
  + '<path d="M2.5 2.5l11 11"/>',
);

export const SEND_ICON = icon(
  '<path d="M14 2 7.2 8.8"/><path d="M14 2 9.7 14l-2.5-5.2L2 6.3 14 2Z"/>',
  'ui-icon comment-send-icon',
);

export const END_SESSION_ICON = icon(
  '<path d="M6.5 2.5H4.2A1.7 1.7 0 0 0 2.5 4.2v7.6a1.7 1.7 0 0 0 1.7 1.7h2.3"/>'
  + '<path d="M10.5 5l3 3-3 3M13.5 8H6"/>',
);

export const SCRATCHPAD_ICON = icon(
  '<rect x="2" y="3" width="12" height="10" rx="1.8"/><path d="M2 6.3h12"/>'
  + '<circle cx="4.3" cy="4.7" r="0.5" fill="currentColor" stroke="none"/>',
);

export const SOURCE_ICON = icon(
  '<path d="M5.4 4.6 2 8l3.4 3.4M10.6 4.6 14 8l-3.4 3.4M9 3.6l-2 8.8"/>',
);

export const IMPORTED_ICON = icon(
  '<path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z"/>'
  + '<circle cx="8" cy="8" r="1.8"/>',
);

export const SLIDES_ICON = icon(
  '<rect x="2" y="3.5" width="12" height="9" rx="1.5"/><path d="M6 6.5h4M6 9h6"/>',
);

export const CONTACT_SHEET_ICON = icon(
  '<rect x="2.4" y="2.4" width="4.6" height="4.6" rx="0.8"/><rect x="9" y="2.4" width="4.6" height="4.6" rx="0.8"/>'
  + '<rect x="2.4" y="9" width="4.6" height="4.6" rx="0.8"/><rect x="9" y="9" width="4.6" height="4.6" rx="0.8"/>',
);

/** An icon-only button whose tooltip and accessible name are the same words. */
export function iconButton(
  iconSvg: string,
  tooltip: string,
  action: () => void,
  className = 'ui-icon-button',
): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.title = tooltip;
  button.setAttribute('aria-label', tooltip);
  button.innerHTML = iconSvg;
  button.addEventListener('click', action);
  return button;
}

/** Change both the drawing and the words on an icon button. */
export function setButtonIcon(button: HTMLButtonElement, iconSvg: string, tooltip: string): void {
  button.innerHTML = iconSvg;
  button.title = tooltip;
  button.setAttribute('aria-label', tooltip);
}

// --- additional controls used by DocWerk's document editor ---

export const PENCIL_ICON = icon('<path d="M11.2 2.8l2 2L5.4 12.6 2.5 13.5l.9-2.9 7.8-7.8Z"/><path d="M9.6 4.4l2 2"/>');

export const TRASH_ICON = icon(
  '<path d="M2.5 4.5h11M6 4.5V3.2A.7.7 0 0 1 6.7 2.5h2.6a.7.7 0 0 1 .7.7v1.3"/>'
  + '<path d="M4 4.5l.6 8.1a1 1 0 0 0 1 .9h4.8a1 1 0 0 0 1-.9L12 4.5M6.7 7v4M9.3 7v4"/>',
);

export const PLUS_ICON = icon('<path d="M8 3.5v9M3.5 8h9"/>');

export const COMMENT_ICON = icon(
  '<path d="M2.5 3.8A1.3 1.3 0 0 1 3.8 2.5h8.4a1.3 1.3 0 0 1 1.3 1.3v6a1.3 1.3 0 0 1-1.3 1.3H6.2L3.6 13.4v-2.3h.2a1.3 1.3 0 0 1-1.3-1.3v-6Z"/>',
);

export const RECT_ICON = icon('<rect x="2.5" y="3.5" width="11" height="9" rx="1.2"/>');
export const ELLIPSE_ICON = icon('<ellipse cx="8" cy="8" rx="5.6" ry="4.4"/>');
export const ARROW_TOOL_ICON = icon('<path d="M2.5 12.5 13 3.5M13 3.5H8.6M13 3.5v4.4"/>');
export const TEXT_TOOL_ICON = icon('<path d="M3 4.2V3h10v1.2M8 3v10M6 13h4"/>');
export const IMAGE_TOOL_ICON = icon('<rect x="2" y="3" width="12" height="10" rx="1.4"/><circle cx="5.6" cy="6.2" r="1"/><path d="M2.6 11.4 6.2 8l2.2 2 1.8-1.6 2.6 2.6"/>');
export const DOTS_ICON = icon('<circle cx="3.5" cy="8" r="1.1" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1.1" fill="currentColor" stroke="none"/><circle cx="12.5" cy="8" r="1.1" fill="currentColor" stroke="none"/>');
export const UP_ICON = icon('<path d="M8 12.5v-9M4.2 7.3 8 3.5l3.8 3.8"/>');
export const DOWN_ICON = icon('<path d="M8 3.5v9M4.2 8.7 8 12.5l3.8-3.8"/>');
export const EXPORT_ICON = icon('<path d="M8 10V2.5M5 5.3 8 2.5l3 2.8M3 9.5v2.7a1.3 1.3 0 0 0 1.3 1.3h7.4a1.3 1.3 0 0 0 1.3-1.3V9.5"/>');
export const FILE_ICON = icon('<path d="M4 2.5h5l3 3v8H4v-11Z"/><path d="M9 2.5v3h3"/>');
export const PRINT_ICON = icon('<path d="M4.5 5.5V2.5h7v3M4.5 11H3.2A1.2 1.2 0 0 1 2 9.8V7a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v2.8a1.2 1.2 0 0 1-1.2 1.2h-1.3"/><rect x="4.5" y="9" width="7" height="4.5" rx=".7"/>');

export const SHARE_ICON = icon(
  '<circle cx="5.2" cy="4.2" r="1.8"/><circle cx="11.2" cy="8" r="1.8"/><circle cx="5.2" cy="11.8" r="1.8"/>'
  + '<path d="M6.8 5.1 9.6 7M6.8 10.9 9.6 9"/>',
);
