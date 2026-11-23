/**
 * What the editor shows besides the model itself. The WebVensim app has everything; an editor
 * embedded in another application (`src/embed`) has a file, not a project, and leaves the
 * accounts, sharing, history and language/theme to that application.
 */
export interface EditorFeatures {
  /**
   * The project lives on a WebVensim server: the link back to the projects, renaming the
   * project, sharing, the version history, the connection state, the other people's
   * avatars and the user menu.
   */
  server: boolean;
  /** Python notebooks. They are kept in the project's document, not in a `.mdl` file. */
  notebooks: boolean;
  /** The language and theme menus. An embedding page sets both itself. */
  appearanceMenus: boolean;
  /** The first-time tour. Its last step is about sharing, and in a file manager it gets in the way of the file. */
  tour: boolean;
  /**
   * The AI assistant and the equation predictions (an AI-Router set up on the server, see
   * `src/editor/ai`). Off in the embedded editor, which has no server.
   */
  ai: boolean;
  aiSuggest: boolean;
}

export const APP_FEATURES: EditorFeatures = { server: true, notebooks: true, appearanceMenus: true, tour: true, ai: false, aiSuggest: false };

export const EMBED_FEATURES: EditorFeatures = { server: false, notebooks: false, appearanceMenus: false, tour: false, ai: false, aiSuggest: false };
