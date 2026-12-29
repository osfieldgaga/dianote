import { today } from '../shared/dates'
import { download, safeName } from './export'

/** Saves a graph or a timeline as a PNG or a PDF: all of it, not only what is in view. */

export interface Picture {
  title: string
  kind: 'graph' | 'timeline'
  /** A copy of what to draw, which may be changed freely. */
  content: HTMLElement
  width: number
  height: number
  legend?: Element[]
}

const HEAD = 56
const EDGE = 24
/** Browsers refuse larger pictures. */
const MAX_SIDE = 16_000
const MAX_PIXELS = 100_000_000

const element = (className: string, ...children: (Node | string)[]) => {
  const made = document.createElement('div')
  made.className = className
  made.append(...children)
  return made
}

async function draw({ title, kind, content, width, height, legend = [] }: Picture) {
  const [fullWidth, fullHeight] = [Math.ceil(Math.max(width, 480) + 2 * EDGE), Math.ceil(height + HEAD + EDGE)]
  for (const mark of ['box-selected', 'arrow-selected', 'lit']) content.querySelectorAll(`.${mark}`).forEach((el) => el.classList.remove(mark))
  const frame = element(`${kind} picture-content`, content)
  frame.style.cssText = `width: ${width}px; height: ${height}px`
  const heading = document.createElement('strong')
  heading.textContent = title
  const page = element('picture', element('picture-head', heading, element('muted', new Date().toLocaleDateString([], { dateStyle: 'medium' })), element('grow'), ...legend.map((el) => el.cloneNode(true))), frame)
  page.style.cssText = `width: ${fullWidth}px; height: ${fullHeight}px`
  const style = document.createElement('style')
  style.textContent = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules]).map((rule) => rule.cssText).join('\n')
  page.prepend(style)

  const scale = Math.min(2, MAX_SIDE / fullWidth, MAX_SIDE / fullHeight, Math.sqrt(MAX_PIXELS / (fullWidth * fullHeight)))
  const canvas = document.createElement('canvas')
  canvas.width = Math.floor(fullWidth * scale)
  canvas.height = Math.floor(fullHeight * scale)
  const image = new Image()
  // Always light, whatever the screen uses, since it may be printed.
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${canvas.width}" height="${canvas.height}" viewBox="0 0 ${fullWidth} ${fullHeight}" style="color-scheme: light"><foreignObject width="100%" height="100%">${new XMLSerializer().serializeToString(page)}</foreignObject></svg>`,
  )}`
  await image.decode()
  const context = canvas.getContext('2d')!
  context.fillStyle = '#fff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  return { canvas, width: fullWidth, height: fullHeight }
}

/** A PDF with one page, filled by one JPEG. `width` and `height` are in screen pixels. */
export function pdfOf(jpeg: Uint8Array<ArrayBuffer>, pixels: { width: number; height: number }, width: number, height: number): Blob {
  // 96 pixels or 72 points to an inch. Readers allow pages up to 14400 points.
  const size = Math.min(0.75, 14_400 / width, 14_400 / height)
  const [w, h] = [(width * size).toFixed(2), (height * size).toFixed(2)]
  const parts: (string | Uint8Array<ArrayBuffer>)[] = []
  const starts: number[] = []
  let length = 0
  // Everything besides the JPEG is plain ASCII, so characters and bytes are the same.
  const add = (part: string | Uint8Array<ArrayBuffer>) => { parts.push(part); length += part.length }
  const object = (dictionary: string, stream?: string | Uint8Array<ArrayBuffer>) => {
    starts.push(length)
    add(`${starts.length} 0 obj\n<< ${dictionary}${stream ? ` /Length ${stream.length}` : ''} >>\n`)
    if (stream) { add('stream\n'); add(stream); add('\nendstream\n') }
    add('endobj\n')
  }
  add('%PDF-1.4\n')
  object('/Type /Catalog /Pages 2 0 R')
  object('/Type /Pages /Kids [3 0 R] /Count 1')
  object(`/Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Contents 4 0 R /Resources << /XObject << /Picture 5 0 R >> >>`)
  object('', `q ${w} 0 0 ${h} 0 0 cm /Picture Do Q`)
  object(`/Type /XObject /Subtype /Image /Width ${pixels.width} /Height ${pixels.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`, jpeg)
  const table = length
  add(`xref\n0 ${starts.length + 1}\n0000000000 65535 f \n${starts.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}`)
  add(`trailer\n<< /Size ${starts.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`)
  return new Blob(parts, { type: 'application/pdf' })
}

export async function savePicture(picture: Picture, format: 'png' | 'pdf') {
  const { canvas, width, height } = await draw(picture)
  const encoded = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, format === 'png' ? 'image/png' : 'image/jpeg', 0.95))
  if (!encoded) throw new Error('This is too large to export.')
  const file = format === 'png' ? encoded : pdfOf(new Uint8Array(await encoded.arrayBuffer()), canvas, width, height)
  download(file, `${safeName(picture.title)} ${picture.kind} ${today()}.${format}`)
}
