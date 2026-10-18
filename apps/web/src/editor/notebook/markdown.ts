import DOMPurify from 'dompurify';
import { marked } from 'marked';

/**
 * Notebook content can come from any collaborator (or an imported .ipynb), so
 * every piece of HTML is sanitized: no scripts, event handlers, frames or forms.
 */
const FORBID_TAGS = ['script', 'iframe', 'frame', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select', 'base', 'meta', 'link'];

let hooked = false;
function purifier() {
  if (!hooked) {
    hooked = true;
    DOMPurify.addHook('afterSanitizeAttributes', (node) => {
      if (node.tagName === 'A' && node.getAttribute('href')) {
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer');
      }
    });
  }
  return DOMPurify;
}

/** Sanitized HTML. `<style>` is only kept for output rendered in a shadow root (where it cannot leak). */
export function sanitizeHtml(html: string, { allowStyleTags = false } = {}): string {
  return purifier().sanitize(html, {
    FORBID_TAGS: allowStyleTags ? FORBID_TAGS : [...FORBID_TAGS, 'style'],
    ADD_ATTR: ['target'],
  });
}

export function renderMarkdown(src: string): string {
  const html = marked.parse(src, { async: false, gfm: true, breaks: false });
  return sanitizeHtml(html);
}
