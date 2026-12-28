import { CLOSE_ICON, COPY_ICON, iconButton } from '../editor/icons.js';
import type { DocCollabClient } from './collab.js';

export interface CollabPanelHooks {
  host(): Promise<void>;
  disconnect(): Promise<void>;
  hostingUrls(): string[];
  ensureName(): string;
}

function copyText(text: string): void {
  if (navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).catch(() => {});
    return;
  }
  const input = document.createElement('textarea');
  input.value = text;
  document.body.append(input);
  input.select();
  try {
    document.execCommand('copy');
  } catch {
    // ignore
  }
  input.remove();
}

/** Floating panel for hosting / joining a live document collaboration session. */
export class CollabPanel {
  readonly element: HTMLElement;
  private readonly body: HTMLElement;
  private readonly client: DocCollabClient;
  private readonly hooks: CollabPanelHooks;
  private onOpenChange: ((open: boolean) => void) | null = null;
  private pendingHost = false;
  private copied = false;

  constructor(client: DocCollabClient, hooks: CollabPanelHooks) {
    this.client = client;
    this.hooks = hooks;
    const panel = document.createElement('div');
    panel.className = 'collab-panel';
    panel.id = 'collab-panel';
    panel.hidden = true;
    const header = document.createElement('div');
    header.className = 'collab-header';
    const title = document.createElement('h2');
    title.textContent = 'Collaborate';
    const close = iconButton(CLOSE_ICON, 'Close collaboration panel', () => this.hide(), 'ui-icon-button');
    header.append(title, close);
    this.body = document.createElement('div');
    this.body.className = 'collab-body';
    panel.append(header, this.body);
    this.element = panel;
    this.render();
  }

  setOnOpenChange(fn: (open: boolean) => void): void {
    this.onOpenChange = fn;
  }

  show(): void {
    this.element.hidden = false;
    this.render();
    this.onOpenChange?.(true);
  }

  hide(): void {
    this.element.hidden = true;
    this.onOpenChange?.(false);
  }

  toggle(): void {
    if (this.element.hidden) this.show();
    else this.hide();
  }

  update(): void {
    if (!this.element.hidden) this.render();
  }

  private render(): void {
    const client = this.client;
    this.body.replaceChildren();
    const status = document.createElement('div');
    status.className = 'collab-status';
    const dot = document.createElement('span');
    dot.className = `collab-dot collab-dot-${client.state}`;
    const statusText = document.createElement('span');
    statusText.textContent = client.state === 'connected' ? 'Connected' : client.state === 'connecting' ? 'Connecting…' : 'Not connected';
    status.append(dot, statusText);
    this.body.append(status);

    if (client.error) {
      const error = document.createElement('div');
      error.className = 'collab-error';
      error.textContent = client.error;
      this.body.append(error);
    }

    const nameRow = document.createElement('label');
    nameRow.className = 'collab-field';
    const nameLabel = document.createElement('span');
    nameLabel.textContent = 'Your name';
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.value = client.name === 'Guest' ? this.hooks.ensureName() : client.name;
    nameInput.placeholder = 'Your name';
    nameInput.disabled = client.state === 'connected';
    nameInput.addEventListener('keydown', (event) => event.stopPropagation());
    nameInput.addEventListener('change', () => {
      const value = nameInput.value.trim() || 'Guest';
      localStorage.setItem('docwerk-collab-name', value);
      if (client.state !== 'connected') client.name = value;
    });
    nameRow.append(nameLabel, nameInput);
    this.body.append(nameRow);

    if (client.state === 'disconnected') {
      const hostButton = document.createElement('button');
      hostButton.type = 'button';
      hostButton.className = 'collab-primary';
      hostButton.textContent = this.pendingHost ? 'Starting session…' : 'Host a session';
      hostButton.title = 'Host this document on this computer so others can join';
      hostButton.disabled = this.pendingHost;
      hostButton.addEventListener('click', async () => {
        this.pendingHost = true;
        this.render();
        try {
          client.name = nameInput.value.trim() || 'Guest';
          localStorage.setItem('docwerk-collab-name', client.name);
          await this.hooks.host();
        } finally {
          this.pendingHost = false;
          this.render();
        }
      });
      this.body.append(hostButton);

      const divider = document.createElement('div');
      divider.className = 'collab-divider';
      divider.textContent = 'or join a session';
      this.body.append(divider);

      const joinRow = document.createElement('div');
      joinRow.className = 'collab-join';
      const urlInput = document.createElement('input');
      urlInput.type = 'text';
      urlInput.placeholder = 'ws://host:port';
      urlInput.setAttribute('aria-label', 'Collaboration server address');
      urlInput.addEventListener('keydown', (event) => {
        event.stopPropagation();
        if (event.key === 'Enter') join();
      });
      const joinButton = document.createElement('button');
      joinButton.type = 'button';
      joinButton.className = 'collab-primary';
      joinButton.textContent = 'Join';
      const join = (): void => {
        const url = urlInput.value.trim();
        if (!url) {
          urlInput.focus();
          return;
        }
        client.name = nameInput.value.trim() || 'Guest';
        localStorage.setItem('docwerk-collab-name', client.name);
        client.connect(url, client.name);
      };
      joinButton.addEventListener('click', join);
      joinRow.append(urlInput, joinButton);
      this.body.append(joinRow);
    } else if (client.state === 'connecting') {
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'collab-secondary';
      cancel.textContent = 'Cancel';
      cancel.addEventListener('click', () => client.disconnect());
      this.body.append(cancel);
    } else {
      const urls = this.hooks.hostingUrls();
      if (urls.length > 0) {
        const shareTitle = document.createElement('div');
        shareTitle.className = 'collab-section-title';
        shareTitle.textContent = 'Share this address';
        this.body.append(shareTitle);
        const list = document.createElement('div');
        list.className = 'collab-urls';
        for (const url of urls) {
          const row = document.createElement('div');
          row.className = 'collab-url-row';
          const code = document.createElement('code');
          code.textContent = url;
          const copy = iconButton(COPY_ICON, 'Copy address', () => {
            copyText(url);
            this.copied = true;
            this.render();
            window.setTimeout(() => {
              this.copied = false;
              this.update();
            }, 1600);
          }, 'ui-icon-button');
          row.append(code, copy);
          list.append(row);
        }
        this.body.append(list);
        if (this.copied) {
          const note = document.createElement('div');
          note.className = 'collab-note';
          note.textContent = 'Address copied.';
          this.body.append(note);
        }
      } else if (client.url) {
        const joined = document.createElement('div');
        joined.className = 'collab-note';
        joined.textContent = `Connected to ${client.url}`;
        this.body.append(joined);
      }

      const peersTitle = document.createElement('div');
      peersTitle.className = 'collab-section-title';
      peersTitle.textContent = `In this session (${client.peers.length || 1})`;
      this.body.append(peersTitle);
      const peersList = document.createElement('div');
      peersList.className = 'collab-peers';
      const seen = new Set<string>();
      const all = [{ clientId: client.clientId, name: client.name, color: '#3b82f6', blockId: null }, ...client.peers];
      for (const peer of all) {
        if (seen.has(peer.clientId)) continue;
        seen.add(peer.clientId);
        const row = document.createElement('div');
        row.className = 'collab-peer';
        const swatch = document.createElement('span');
        swatch.className = 'collab-peer-color';
        swatch.style.background = peer.color;
        const name = document.createElement('span');
        name.textContent = `${peer.name}${peer.clientId === client.clientId ? ' (you)' : ''}`;
        row.append(swatch, name);
        peersList.append(row);
      }
      this.body.append(peersList);

      const disco = document.createElement('button');
      disco.type = 'button';
      disco.className = 'collab-secondary';
      disco.textContent = 'Leave session';
      disco.addEventListener('click', () => void this.hooks.disconnect());
      this.body.append(disco);
    }
  }
}
