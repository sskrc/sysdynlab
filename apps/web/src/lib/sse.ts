/** One message of a Server-Sent Events stream. */
export interface SseMessage {
  event: string;
  data: string;
}

/**
 * The messages of a Server-Sent Events stream (the `text/event-stream` format: `event:` and
 * `data:` lines, a blank line ends a message, lines starting with `:` are comments; lines end
 * with LF or CRLF). Read with fetch rather than EventSource, which cannot send headers.
 */
export async function* sseMessages(body: ReadableStream<Uint8Array>): AsyncGenerator<SseMessage> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let event = '';
  let data: string[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buf += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, buf[nl - 1] === '\r' ? nl - 1 : nl);
        buf = buf.slice(nl + 1);
        if (line === '') {
          if (data.length) yield { event: event || 'message', data: data.join('\n') };
          event = '';
          data = [];
          continue;
        }
        if (line.startsWith(':')) continue;
        const colon = line.indexOf(':');
        const field = colon < 0 ? line : line.slice(0, colon);
        let v = colon < 0 ? '' : line.slice(colon + 1);
        if (v.startsWith(' ')) v = v.slice(1);
        if (field === 'event') event = v;
        else if (field === 'data') data.push(v);
      }
    }
  } finally {
    // the reader stopped early (the connection is going away): let go of the stream
    reader.cancel().catch(() => {});
  }
}
