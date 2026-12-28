/**
 * The messages between the embedded editor (`embed.html`) and the page that frames it.
 * See docs/EMBEDDING.md. The page names the protocol it speaks in nothing: the editor says
 * which one it speaks in `sdl:ready`, and a page that does not know it should not send `sdl:load`.
 *
 * A change that an embedding page has to follow (a message removed or a field's meaning
 * changed) is a new protocol name (`sdl-embed/2`). Adding an optional field or a message the
 * page may ignore is not.
 *
 * Files travel as bytes (`ArrayBuffer`), because a `.mdl` file may be Shift_JIS; the editor
 * always writes UTF-8 with Vensim's `{UTF-8}` mark.
 */
export const EMBED_PROTOCOL = 'sdl-embed/1';

export type EmbedTheme = 'light' | 'dark';

/** Appearance the page may set with `sdl:load` and change any time with `sdl:config`. */
export interface EmbedConfig {
  /** UI language (`en`, `ja`; others fall back to English) */
  lang?: string;
  theme?: EmbedTheme;
}

/** page -> editor */
export type HostMessage =
  /** Opens a file. Sending it again replaces the file (unsaved changes are dropped). */
  | ({ type: 'sdl:load'; data: ArrayBuffer; name: string; readOnly?: boolean } & EmbedConfig)
  | ({ type: 'sdl:config' } & EmbedConfig)
  /** Asks for the file as it is now; answered by `sdl:save-data` or `sdl:save-error` with the same id. */
  | { type: 'sdl:save'; requestId: string }
  /** The page stored the bytes of that `sdl:save-data`: they are now the file. */
  | { type: 'sdl:saved'; requestId: string }
  /**
   * The file was changed elsewhere (another program, another person). The editor applies
   * the difference to the open document; the user's unsaved changes to other things stay.
   * Sending the bytes the editor saved last is harmless.
   */
  | { type: 'sdl:external-change'; data: ArrayBuffer };

export interface EmbedWarning {
  code: string;
  message: string;
  line?: number;
  varName?: string;
}

/** editor -> page */
export type EmbedMessage =
  /** The editor is listening. `version` is SysDynLab's version (informational). */
  | { type: 'sdl:ready'; protocol: typeof EMBED_PROTOCOL; version: string }
  | { type: 'sdl:loaded'; warnings: EmbedWarning[] }
  | { type: 'sdl:load-error'; message: string }
  /** Whether the document differs from the file (sent when that changes). */
  | { type: 'sdl:changed'; dirty: boolean }
  | { type: 'sdl:save-data'; requestId: string; data: ArrayBuffer }
  | { type: 'sdl:save-error'; requestId: string; message: string }
  /** The user pressed Ctrl+S / Cmd+S in the editor: the page decides whether to save. */
  | { type: 'sdl:save-shortcut' }
  /** A `sdl:external-change` was applied (`changed: false` when it held nothing new). */
  | { type: 'sdl:external-applied'; changed: boolean };

export function isHostMessage(v: unknown): v is HostMessage {
  if (!v || typeof v !== 'object') return false;
  const m = v as Record<string, unknown>;
  switch (m.type) {
    case 'sdl:load':
      return m.data instanceof ArrayBuffer && typeof m.name === 'string';
    case 'sdl:config':
      return true;
    case 'sdl:save':
    case 'sdl:saved':
      return typeof m.requestId === 'string';
    case 'sdl:external-change':
      return m.data instanceof ArrayBuffer;
    default:
      return false;
  }
}
