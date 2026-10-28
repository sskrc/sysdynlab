/**
 * The messages between the embedded editor (`embed.html`) and the page that frames it.
 * See docs/EMBEDDING.md. The page names the protocol it speaks in nothing: the editor says
 * which one it speaks in `wv:ready`, and a page that does not know it should not send `wv:load`.
 *
 * A change that an embedding page has to follow (a message removed or a field's meaning
 * changed) is a new protocol name (`wv-embed/2`). Adding an optional field or a message the
 * page may ignore is not.
 *
 * Files travel as bytes (`ArrayBuffer`), because a `.mdl` file may be Shift_JIS; the editor
 * always writes UTF-8 with Vensim's `{UTF-8}` mark.
 */
export const EMBED_PROTOCOL = 'wv-embed/1';

export type EmbedTheme = 'light' | 'dark';

/** Appearance the page may set with `wv:load` and change any time with `wv:config`. */
export interface EmbedConfig {
  /** UI language (`en`, `ja`; others fall back to English) */
  lang?: string;
  theme?: EmbedTheme;
}

/** page -> editor */
export type HostMessage =
  /** Opens a file. Sending it again replaces the file (unsaved changes are dropped). */
  | ({ type: 'wv:load'; data: ArrayBuffer; name: string; readOnly?: boolean } & EmbedConfig)
  | ({ type: 'wv:config' } & EmbedConfig)
  /** Asks for the file as it is now; answered by `wv:save-data` or `wv:save-error` with the same id. */
  | { type: 'wv:save'; requestId: string }
  /** The page stored the bytes of that `wv:save-data`: they are now the file. */
  | { type: 'wv:saved'; requestId: string }
  /**
   * The file was changed elsewhere (another program, another person). The editor applies
   * the difference to the open document; the user's unsaved changes to other things stay.
   * Sending the bytes the editor saved last is harmless.
   */
  | { type: 'wv:external-change'; data: ArrayBuffer };

export interface EmbedWarning {
  code: string;
  message: string;
  line?: number;
  varName?: string;
}

/** editor -> page */
export type EmbedMessage =
  /** The editor is listening. `version` is WebVensim's version (informational). */
  | { type: 'wv:ready'; protocol: typeof EMBED_PROTOCOL; version: string }
  | { type: 'wv:loaded'; warnings: EmbedWarning[] }
  | { type: 'wv:load-error'; message: string }
  /** Whether the document differs from the file (sent when that changes). */
  | { type: 'wv:changed'; dirty: boolean }
  | { type: 'wv:save-data'; requestId: string; data: ArrayBuffer }
  | { type: 'wv:save-error'; requestId: string; message: string }
  /** The user pressed Ctrl+S / Cmd+S in the editor: the page decides whether to save. */
  | { type: 'wv:save-shortcut' }
  /** A `wv:external-change` was applied (`changed: false` when it held nothing new). */
  | { type: 'wv:external-applied'; changed: boolean };

export function isHostMessage(v: unknown): v is HostMessage {
  if (!v || typeof v !== 'object') return false;
  const m = v as Record<string, unknown>;
  switch (m.type) {
    case 'wv:load':
      return m.data instanceof ArrayBuffer && typeof m.name === 'string';
    case 'wv:config':
      return true;
    case 'wv:save':
    case 'wv:saved':
      return typeof m.requestId === 'string';
    case 'wv:external-change':
      return m.data instanceof ArrayBuffer;
    default:
      return false;
  }
}
