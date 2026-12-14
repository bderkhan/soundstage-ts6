// One stream snapshot: draws the transferred frame at its own size on an
// OffscreenCanvas and encodes a PNG here, off the page's main thread. The
// page starts this worker per snapshot and ends it straight after.
self.onmessage = async ({data}) => {
  const bitmap = data?.bitmap
  try {
    if (!(bitmap instanceof ImageBitmap) || !bitmap.width || !bitmap.height) throw new Error('No frame')
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const context = canvas.getContext('2d', {alpha: false})
    context.drawImage(bitmap, 0, 0)
    bitmap.close()
    const png = await (await canvas.convertToBlob({type: 'image/png'})).arrayBuffer()
    self.postMessage({png, width: canvas.width, height: canvas.height}, [png])
  } catch (error) {
    bitmap?.close?.()
    self.postMessage({error: String(error?.message || error)})
  }
}
