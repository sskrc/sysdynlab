import { create } from 'zustand';

/** Per-browser preferences of the AI features. */
interface AiPrefs {
  /** show predicted equations while the user writes one */
  suggest: boolean;
  setSuggest(on: boolean): void;
}

const KEY = 'wv-ai-suggest';

function load(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
}

export const useAiPrefs = create<AiPrefs>((set) => ({
  suggest: load(),
  setSuggest(on) {
    try {
      localStorage.setItem(KEY, on ? 'on' : 'off');
    } catch {
      /* private mode */
    }
    set({ suggest: on });
  },
}));
