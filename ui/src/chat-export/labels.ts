/**
 * Fixed texts and value formats of the exported PDF.
 *
 * Role: the words printed around the chat ("Tu", "Allegati", "Pagina 1 di 3"), file types, sizes and dates.
 * Same wording as AION_Agents (`src/chat_export/pdf.py`), in the two languages of the desktop. They are not in
 * the i18n files because the PDF is laid out in a worker, where the UI's language store does not exist.
 * Used by: `render.ts`, `charts.ts`.
 */
import type { ExportFile } from './document'

const LABELS = {
  it: {
    you: 'Tu',
    agent: 'Agente',
    created: 'Creata il',
    exported: 'Esportata il',
    questions: 'domande',
    question: 'domanda',
    includes: 'Include',
    reasoning: 'Ragionamento',
    toolCalls: 'chiamate agli strumenti',
    tool: 'Strumento',
    error: 'errore',
    input: 'Input',
    output: 'Output',
    chart: 'Grafico',
    approval: 'Richiesta di approvazione',
    generatedFile: 'File generato',
    attachments: 'Allegati',
    files: 'File della chat',
    uploaded: "Caricati dall'utente",
    documents: 'Documenti',
    images: 'Immagini',
    scripts: 'Script e codice',
    name: 'Nome',
    type: 'Tipo',
    size: 'Dimensione',
    turn: 'Messaggio',
    page: 'Pagina {n} di {total}',
    missing: 'non più disponibile',
  },
  en: {
    you: 'You',
    agent: 'Agent',
    created: 'Created',
    exported: 'Exported',
    questions: 'questions',
    question: 'question',
    includes: 'Includes',
    reasoning: 'Reasoning',
    toolCalls: 'tool calls',
    tool: 'Tool',
    error: 'error',
    input: 'Input',
    output: 'Output',
    chart: 'Chart',
    approval: 'Approval request',
    generatedFile: 'Generated file',
    attachments: 'Attachments',
    files: 'Chat files',
    uploaded: 'Uploaded by the user',
    documents: 'Documents',
    images: 'Images',
    scripts: 'Scripts and code',
    name: 'Name',
    type: 'Type',
    size: 'Size',
    turn: 'Message',
    page: 'Page {n} of {total}',
    missing: 'no longer available',
  },
} as const

/** Texts of one language. */
export type ExportLabels = Record<keyof (typeof LABELS)['en'], string>

/** Texts of `lang` (`it-IT` counts as `it`); English for any other language. */
export function labelsFor(lang: string): ExportLabels {
  return lang.toLowerCase().startsWith('it') ? LABELS.it : LABELS.en
}

/** Readable type by extension; anything else falls back to the MIME type or the extension itself. */
const KIND_BY_EXT: Record<string, string> = {
  pdf: 'PDF', doc: 'Word', docx: 'Word', odt: 'Writer', rtf: 'RTF',
  xls: 'Excel', xlsx: 'Excel', xlsm: 'Excel', ods: 'Calc', csv: 'CSV',
  ppt: 'PowerPoint', pptx: 'PowerPoint', odp: 'Impress',
  png: 'PNG', jpg: 'JPEG', jpeg: 'JPEG', gif: 'GIF', webp: 'WebP', svg: 'SVG',
  md: 'Markdown', txt: 'Text', json: 'JSON', html: 'HTML', htm: 'HTML', xml: 'XML', yaml: 'YAML', yml: 'YAML',
  py: 'Python', js: 'JavaScript', ts: 'TypeScript', tsx: 'TSX', sql: 'SQL',
  zip: 'ZIP', mp3: 'MP3', wav: 'WAV', mp4: 'MP4', eml: 'Email', msg: 'Email',
}

/** Extensions grouped as "scripts and code" in the closing list. */
const CODE_EXTS = new Set(
  'py js mjs cjs ts tsx jsx sh bash ps1 sql r rb go java c cpp h cs php ipynb yaml yml toml ini css scss html htm'.split(' '),
)
const IMAGE_EXTS = new Set('png jpg jpeg gif webp svg bmp tif tiff'.split(' '))

/** Lower-case extension of a file name, '' when it has none. */
function extensionOf(file: ExportFile): string {
  return /\.([^./\\]+)$/.exec(file.name || file.path)?.[1].toLowerCase() ?? ''
}

/** Short readable type of a file ("Excel", "PDF"). */
export function fileKind(file: ExportFile): string {
  const ext = extensionOf(file)
  if (KIND_BY_EXT[ext]) return KIND_BY_EXT[ext]
  if (file.mime.includes('/') && file.mime !== 'application/octet-stream') {
    return file.mime.split('/')[1].split(';')[0].toUpperCase().slice(0, 16)
  }
  return ext.toUpperCase() || '—'
}

/** Group of a generated file in the closing list. */
export function fileCategory(file: ExportFile): 'documents' | 'images' | 'scripts' {
  const ext = extensionOf(file)
  if (IMAGE_EXTS.has(ext) || file.mime.toLowerCase().startsWith('image/')) return 'images'
  return CODE_EXTS.has(ext) ? 'scripts' : 'documents'
}

/** `1536` → `1.5 KB`; a dash when the size is unknown. */
export function formatSize(bytes: number | null): string {
  if (bytes === null) return '—'
  if (bytes < 1024) return `${bytes} B`
  let value = bytes / 1024
  for (const unit of ['KB', 'MB']) {
    if (value < 1024) return `${value.toFixed(1)} ${unit}`
    value /= 1024
  }
  return `${value.toFixed(1)} GB`
}

/** Date parts in the reader's zone; an unknown zone name falls back to UTC. */
export function dateParts(date: Date, timeZone: string): Record<'day' | 'month' | 'monthName' | 'year' | 'time', string> {
  const format = (options: Intl.DateTimeFormatOptions) => {
    try {
      return new Intl.DateTimeFormat('en-US', { ...options, timeZone }).formatToParts(date)
    } catch {
      return new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' }).formatToParts(date)
    }
  }
  const numeric = format({ day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const get = (type: Intl.DateTimeFormatPartTypes) => numeric.find((p) => p.type === type)?.value ?? ''
  return {
    day: get('day'),
    month: get('month'),
    monthName: format({ month: 'short' }).find((p) => p.type === 'month')?.value ?? '',
    year: get('year'),
    time: `${get('hour')}:${get('minute')}`,
  }
}

/** Date and time as the PDF prints them: `30/12/2026 16:18`, or `30 Dec 2026, 16:18` in English. */
export function formatDateTime(iso: string | undefined, lang: string, timeZone: string): string {
  if (!iso) return '—'
  // The store writes UTC; a timestamp without a zone would otherwise be read as local time.
  const date = new Date(/(Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : `${iso.replace(' ', 'T')}Z`)
  if (Number.isNaN(date.getTime())) return '—'
  const d = dateParts(date, timeZone)
  return labelsFor(lang) === LABELS.it ? `${d.day}/${d.month}/${d.year} ${d.time}` : `${d.day} ${d.monthName} ${d.year}, ${d.time}`
}
