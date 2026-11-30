import { describe, expect, it } from 'vitest';
import { sseMessages, type SseMessage } from '../src/lib/sse';

/** A stream that delivers `chunks` one by one (split anywhere, like the network does). */
function stream(chunks: (string | Uint8Array)[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(c) {
      for (const ch of chunks) c.enqueue(typeof ch === 'string' ? enc.encode(ch) : ch);
      c.close();
    },
  });
}

async function all(chunks: (string | Uint8Array)[]): Promise<SseMessage[]> {
  const out: SseMessage[] = [];
  for await (const m of sseMessages(stream(chunks))) out.push(m);
  return out;
}

describe('sseMessages', () => {
  it('reads events, comments and messages split across chunks', async () => {
    const text = 'retry: 3000\n\n: ping\n\nevent: project-added\ndata: {"a":1}\n\nevent: project-upd';
    const rest = 'ated\r\ndata: {"b":\r\ndata: 2}\r\n\r\ndata: plain\n\n';
    const want = [
      { event: 'project-added', data: '{"a":1}' },
      { event: 'project-updated', data: '{"b":\n2}' },
      { event: 'message', data: 'plain' },
    ];
    expect(await all([text, rest])).toEqual(want);
    // byte by byte, also through a multi-byte character
    const bytes = [...new TextEncoder().encode(text + rest + 'data: 日本\n\n')].map((b) => Uint8Array.of(b));
    expect(await all(bytes)).toEqual([...want, { event: 'message', data: '日本' }]);
  });

  it('drops a message the stream cut off', async () => {
    expect(await all(['event: x\ndata: 1\n'])).toEqual([]);
  });
});
