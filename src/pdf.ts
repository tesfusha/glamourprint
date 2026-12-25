import { apiAddress } from './lib.tsx';

// A PDF file of a paper, made in the browser. Phones, and the browsers inside Telegram and similar apps, often cannot print to a file.
// The paper goes in as a picture, so Amharic letters look the same on every phone.

/** A4 at 96 dots per inch, and its margin. */
const PAGE = { width: 794, height: 1123, margin: 45 };
const SCALE = 2;

/** One JPEG per A4 page. */
function pdfOf(pages: { jpeg: Uint8Array; width: number; height: number }[], title: string): Blob {
  const parts: (string | Uint8Array)[] = [];
  const offsets: number[] = [];
  let size = 0;
  const encoder = new TextEncoder();
  const add = (part: string | Uint8Array) => { const bytes = typeof part === 'string' ? encoder.encode(part) : part; parts.push(bytes); size += bytes.length; };
  const object = (number: number, ...body: (string | Uint8Array)[]) => { offsets[number] = size; add(`${number} 0 obj\n`); body.forEach(add); add('\nendobj\n'); };
  const pt = (px: number) => ((px * 72) / 96).toFixed(2);
  const hex = [...`\uFEFF${title}`].flatMap((letter) => letter.split('')).map((unit) => unit.charCodeAt(0).toString(16).padStart(4, '0')).join('');
  add('%PDF-1.4\n');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, index) => `${4 + index * 3} 0 R`).join(' ')}] >>`);
  object(3, `<< /Title <${hex}> >>`);
  pages.forEach(({ jpeg, width, height }, index) => {
    const first = 4 + index * 3;
    const draw = `q ${pt(width / SCALE)} 0 0 ${pt(height / SCALE)} 0 ${pt(PAGE.height - PAGE.margin - height / SCALE)} cm /Paper Do Q`;
    object(first, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pt(PAGE.width)} ${pt(PAGE.height)}] /Resources << /XObject << /Paper ${first + 2} 0 R >> >> /Contents ${first + 1} 0 R >>`);
    object(first + 1, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`);
    object(first + 2, `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`, jpeg, '\nendstream');
  });
  const start = size;
  add(`xref\n0 ${offsets.length}\n0000000000 65535 f \n${offsets.slice(1).map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${offsets.length} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${start}\n%%EOF`);
  return new Blob(parts as BlobPart[], { type: 'application/pdf' });
}

/** Pictures in the paper become drawings: a picture from another website comes through our own server, and a name stands in when it cannot be loaded. */
async function embedPictures(copy: HTMLElement): Promise<void> {
  for (const picture of copy.querySelectorAll('img')) {
    try {
      const answer = await fetch(picture.src.startsWith('data:') || picture.src.startsWith(location.origin) ? picture.src : apiAddress('/logo'));
      if (!answer.ok) throw new Error('No picture');
      const bitmap = await createImageBitmap(await answer.blob());
      const drawing = document.createElement('canvas');
      drawing.width = bitmap.width;
      drawing.height = bitmap.height;
      drawing.getContext('2d')!.drawImage(bitmap, 0, 0);
      drawing.style.cssText = `display:block;height:62px;width:${Math.round((62 * bitmap.width) / bitmap.height)}px`;
      picture.replaceWith(drawing);
    } catch {
      const name = document.createElement('div');
      name.className = 'wordmark';
      name.textContent = picture.alt;
      picture.replaceWith(name);
    }
  }
}

/** Where each page ends, so that no row or block is cut in two. */
function pageEnds(blocks: { top: number; bottom: number }[], total: number, room: number): number[] {
  const ends: number[] = [];
  let from = 0;
  while (total - from > room) {
    const cut = blocks.find((block) => block.top > from && block.top < from + room && block.bottom > from + room);
    from = cut ? cut.top : from + room;
    ends.push(from);
  }
  return [...ends, total];
}

export async function paperFile(name: string): Promise<Blob> {
  const paper = document.querySelector<HTMLElement>('.sheet');
  if (!paper) throw new Error('No paper');
  const { default: draw } = await import('html2canvas-pro');
  // A copy outside the window, at its real size: the one on the page may be hidden or made smaller.
  const holder = document.createElement('div');
  holder.style.cssText = `position:absolute;left:-10000px;top:0;width:${PAGE.width}px`;
  const copy = paper.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('.crop').forEach((mark) => mark.remove());
  copy.style.zoom = '1';
  copy.style.paddingBlock = '0';
  const room = PAGE.height - PAGE.margin * 2;
  if (!copy.classList.contains('short')) copy.style.minHeight = `${room}px`;
  holder.append(copy);
  document.body.append(holder);
  try {
    await embedPictures(copy);
    await document.fonts.ready;
    const top = copy.getBoundingClientRect().top;
    const blocks = [...copy.querySelectorAll('tr, .doc-totals, .doc-notes, .doc-sign, .doc-foot')].map((block) => { const box = block.getBoundingClientRect(); return { top: Math.floor(box.top - top), bottom: Math.ceil(box.bottom - top) }; });
    const canvas = await draw(copy, { scale: SCALE, backgroundColor: '#ffffff', logging: false, windowWidth: 1280 });
    let from = 0;
    const pages = [];
    for (const end of pageEnds(blocks, canvas.height / SCALE, room)) {
      const page = document.createElement('canvas');
      page.width = canvas.width;
      page.height = Math.max(1, Math.round((end - from) * SCALE));
      page.getContext('2d')!.drawImage(canvas, 0, -Math.round(from * SCALE));
      const blob = await new Promise<Blob>((done, fail) => page.toBlob((made) => (made ? done(made) : fail(new Error('No picture'))), 'image/jpeg', 0.92));
      pages.push({ jpeg: new Uint8Array(await blob.arrayBuffer()), width: page.width, height: page.height });
      from = end;
    }
    return pdfOf(pages, name);
  } finally {
    holder.remove();
  }
}

export const paperName = (name: string) => `${name.replace(/[\\/:*?"<>|]/g, ' ')}.pdf`;
export async function downloadPaper(name: string): Promise<void> {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(await paperFile(name));
  link.download = paperName(name);
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}
