// Stream snapshot capture for the theater (main window and pop-outs). The
// current frame is taken at the stream's native size (videoWidth x
// videoHeight, not the tile size) and encoded to PNG in a short-lived worker,
// so playback never waits on the encode. Nothing runs between snapshots.
const WORKER = new URL('./snapshot-worker.js', import.meta.url)
const TIMEOUT = 20000

/** onGrab runs once the frame is held, before the encode.
 * @param {HTMLVideoElement} video @param {() => void} [onGrab]
 * @returns {Promise<{png: ArrayBuffer, width: number, height: number}>} */
export async function captureFrame(video, onGrab) {
  const width = video.videoWidth, height = video.videoHeight
  if (!width || !height || video.readyState < 2) throw new Error('No video frame yet')
  const bitmap = await createImageBitmap(video)
  if (bitmap.width !== width || bitmap.height !== height) {
    bitmap.close()
    throw new Error('The stream changed size')
  }
  onGrab?.()
  const worker = new Worker(WORKER)
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Encoding timed out')), TIMEOUT)
      worker.onmessage = ({data}) => {
        clearTimeout(timer)
        if (data?.png instanceof ArrayBuffer && data.width === width && data.height === height) resolve(data)
        else reject(new Error(data?.error || 'Encoding failed'))
      }
      worker.onerror = () => { clearTimeout(timer); reject(new Error('Encoding failed')) }
      worker.postMessage({bitmap}, [bitmap])
    })
  } finally { worker.terminate() }
}
