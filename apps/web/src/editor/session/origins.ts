/** Transaction origins of the changes to a session's document, by where they come from. */

/** Local edits (tracked by the per-user undo manager). */
export const LOCAL_ORIGIN = { source: 'local' };
/** Automatic fix-ups that must not be undoable (e.g. creating the first view). */
export const SYSTEM_ORIGIN = { source: 'system' };
/** The model a session starts with (a {@link LocalSession} of a file). */
export const LOAD_ORIGIN = { source: 'load' };
/** A change made to an embedded editor's file elsewhere (`sdl:external-change`). */
export const EXTERNAL_ORIGIN = { source: 'external' };
