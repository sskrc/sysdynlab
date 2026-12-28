import { create } from 'zustand';

/** Per-browser preferences of the AI features. */
interface AiPrefs {
  /** show predicted equations while the user writes one */
  suggest: boolean;
  /** the model of the assistant the user picked (an AI-Router model id); null: the server's choice */
  chatModel: string | null;
  /** the model of the equation predictions the user picked; null: the server's choice */
  suggestModel: string | null;
  setSuggest(on: boolean): void;
  setChatModel(id: string | null): void;
  setSuggestModel(id: string | null): void;
}

const KEY = 'sdl-ai-suggest';
const CHAT_MODEL_KEY = 'sdl-ai-chat-model';
const SUGGEST_MODEL_KEY = 'sdl-ai-suggest-model';

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* private mode */
  }
}

export const useAiPrefs = create<AiPrefs>((set) => ({
  suggest: read(KEY) !== 'off',
  chatModel: read(CHAT_MODEL_KEY) || null,
  suggestModel: read(SUGGEST_MODEL_KEY) || null,
  setSuggest(on) {
    write(KEY, on ? 'on' : 'off');
    set({ suggest: on });
  },
  setChatModel(id) {
    write(CHAT_MODEL_KEY, id);
    set({ chatModel: id });
  },
  setSuggestModel(id) {
    write(SUGGEST_MODEL_KEY, id);
    set({ suggestModel: id });
  },
}));

/** The `aiModel` field of a request: the model the user picked, if any. */
export function pickedModel(use: 'chat' | 'suggest'): { aiModel?: string } {
  const p = useAiPrefs.getState();
  const id = use === 'chat' ? p.chatModel : p.suggestModel;
  return id ? { aiModel: id } : {};
}
