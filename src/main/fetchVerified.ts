import { net } from 'electron'
import { createHash } from 'node:crypto'
import { chmodSync, createReadStream, createWriteStream, renameSync, rmSync } from 'node:fs'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

/**
 * fetch through Electron's own network stack. Unlike Node's fetch it trusts the operating system's
 * certificates and follows its proxy settings, so downloads also work behind company proxies and
 * antivirus programs that inspect secure connections.
 */
export const appFetch: typeof fetch = (input, init) => net.fetch(input as string, init as RequestInit)

export function sha256OfFile(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')))
  })
}

/**
 * Downloads a file and keeps it only if its SHA-256 matches. The file appears at `dest` only once
 * it has been checked, so a half-finished or tampered download is never left lying around.
 */
export async function downloadVerified(
  url: string,
  dest: string,
  expectedSha256: string,
  options: { executable?: boolean } = {},
  onPercent?: (percent: number) => void
): Promise<void> {
  const res = await appFetch(url, { redirect: 'follow' })
  if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status}).`)

  const total = Number(res.headers.get('content-length') ?? 0)
  const partial = `${dest}.download`
  let received = 0

  // Each chunk is copied: under Electron's Node the fetch stream can reuse its buffers before the
  // file write has finished, which silently corrupts the download.
  const counter = new Transform({
    transform(chunk: Uint8Array, _encoding, callback) {
      const copy = Buffer.from(chunk)
      received += copy.length
      if (total > 0) onPercent?.((received / total) * 100)
      callback(null, copy)
    }
  })
  const source = Readable.fromWeb(res.body as import('node:stream/web').ReadableStream)
  try {
    await pipeline(source, counter, createWriteStream(partial))
    // Verify the file that will actually be used, not the bytes that streamed past.
    if ((await sha256OfFile(partial)) !== expectedSha256.toLowerCase()) {
      throw new Error('The downloaded file failed its integrity check and was discarded.')
    }
    renameSync(partial, dest)
    if (options.executable && process.platform !== 'win32') chmodSync(dest, 0o755)
  } catch (err) {
    rmSync(partial, { force: true })
    throw err
  }
}
