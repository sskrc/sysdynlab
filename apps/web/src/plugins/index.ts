import { registerPlugin } from './registry';
import { markdownDocPlugin } from './builtin/markdownDoc';
import './engineExtensions';

export * from './registry';

/** Registers the plugins that ship with WebVensim. Add your own here. */
export function registerBuiltinPlugins(): void {
  registerPlugin(markdownDocPlugin);
}
