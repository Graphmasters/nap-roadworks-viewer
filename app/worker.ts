// Web Worker: parses the file off the main thread and extracts record XML on demand. The file
// never leaves the browser.

import { analyseDatex, extractText, isGzip, type AnalysisResult, type AxisOrder, type ByteSource } from '../src/index'

/**
 * `id` numbers the loads of a file: the page ignores progress, results and errors of a load that another one has
 * replaced. `requestId` pairs an answer with the extract or decompress request that it belongs to.
 */
export type WorkerRequest =
  | { type: 'analyse'; id: number; file: Blob; fileName: string; axisOrder?: AxisOrder; profileId?: string }
  | { type: 'extract'; requestId: number; start: number; end: number }
  | { type: 'decompress'; requestId: number }

export type WorkerResponse =
  | { type: 'progress'; id: number; bytesRead: number; totalBytes?: number; situations: number; records: number }
  | { type: 'result'; id: number; result: AnalysisResult }
  /** The failure of an analyse request (`id`) or of an extract or decompress request (`requestId`). */
  | { type: 'error'; message: string; id?: number; requestId?: number }
  | { type: 'extracted'; requestId: number; text: string }
  | { type: 'decompressed'; requestId: number; bytes: Uint8Array }

let source: ByteSource | undefined

const post = (m: WorkerResponse, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer)

self.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data
  try {
    if (msg.type === 'analyse') {
      const file = msg.file
      source = { size: file.size, stream: () => file.stream() }
      const result = await analyseDatex(source, {
        fileName: msg.fileName,
        axisOrder: msg.axisOrder,
        profileId: msg.profileId,
        onProgress: (p) => post({ type: 'progress', id: msg.id, bytesRead: p.bytesRead, totalBytes: p.totalBytes, situations: p.situations, records: p.records }),
      })
      post({ type: 'result', id: msg.id, result })
    } else if (msg.type === 'extract') {
      if (!source) throw new Error('No file loaded')
      post({ type: 'extracted', requestId: msg.requestId, text: await extractText(source, msg.start, msg.end) })
    } else if (msg.type === 'decompress') {
      if (!source) throw new Error('No file loaded')
      // The raw document bytes (gunzipped if needed) for XSD validation.
      const raw = new Uint8Array(await new Response(source.stream()).arrayBuffer())
      const bytes = isGzip(raw)
        ? new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
        : raw
      post({ type: 'decompressed', requestId: msg.requestId, bytes }, [bytes.buffer])
    }
  } catch (e) {
    const message = (e as Error).message ?? String(e)
    post(msg.type === 'analyse' ? { type: 'error', message, id: msg.id } : { type: 'error', message, requestId: msg.requestId })
  }
}
