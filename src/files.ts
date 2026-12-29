import { type Attachment, MAX_FILE_BYTES } from '../shared/items'
import { api, flush } from './store'

const MAX_SIDE = 2400
const SHRINK_OVER = 1024 * 1024

/** Makes large photos smaller. Anything that cannot be shrunk is sent as it is. */
async function shrink(file: File): Promise<File> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size <= SHRINK_OVER) return file
  try {
    const bitmap = await createImageBitmap(file)
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(bitmap.width * scale)
    canvas.height = Math.round(bitmap.height * scale)
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close()
    // WebP keeps transparency, which JPEG would turn black.
    const type = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/webp'
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.85))
    if (!blob || blob.type !== type || blob.size >= file.size) return file
    const name = type === file.type ? file.name : file.name.replace(/\.\w+$/, '') + '.webp'
    return new File([blob], name, { type })
  } catch {
    return file
  }
}

export async function upload(itemId: string, original: File): Promise<Attachment> {
  const file = await shrink(original)
  if (file.size > MAX_FILE_BYTES) throw new Error(`“${file.name}” is over the 25 MB limit.`)
  await flush() // The item has to exist on the server first.
  const query = new URLSearchParams({ item: itemId, name: file.name || 'file' })
  const { attachment } = await api<{ attachment: Attachment }>(`/api/attachments?${query}`, {
    method: 'POST',
    headers: { 'Content-Type': file.type || 'application/octet-stream' },
    body: file,
  })
  return attachment
}

export const fileUrl = (attachment: Attachment) => `/api/files/${attachment.id}`
export const isPicture = (type: string) => /^image\/(png|jpeg|gif|webp|avif)$/.test(type)
