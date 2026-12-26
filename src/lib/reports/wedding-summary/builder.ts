/**
 * Assembles the summary: concatenates the PDFs of every section behind a title page each,
 * then adds the cover, a clickable index and the PDF bookmarks.
 */

import {
  PDFArray, PDFDocument, PDFHexString, PDFName, PDFNull, PDFNumber, StandardFonts, rgb,
  type PDFFont, type PDFPage, type PDFRef,
} from '@cantoo/pdf-lib';
import { pdfText } from './text';

const A4: [number, number] = [595.28, 841.89];
const ROSE = rgb(0.745, 0.071, 0.235);
const ROSE_LIGHT = rgb(1, 0.945, 0.949);
const GRAY = rgb(0.42, 0.45, 0.5);
const DARK = rgb(0.07, 0.09, 0.15);
const MARGIN = 56;
const INDEX_LINE = 24;
const INDEX_LINES_PER_PAGE = 26;

interface Bookmark {
  title: string;
  page: PDFPage;
  children: Bookmark[];
}

/**
 * Parses a PDF so that its pages can be copied. Throws when it is damaged or needs a password.
 * Form fields are flattened: their values live outside the pages and would not be copied.
 */
export async function openPdf(bytes: Uint8Array): Promise<PDFDocument> {
  const open = () => PDFDocument.load(bytes, { updateMetadata: false, password: '' });
  const document = await open();
  if (document.getPageCount() === 0) throw new Error('PDF has no pages');
  try {
    const form = document.getForm();
    if (form.getFields().length > 0) form.flatten();
    return document;
  } catch {
    // Signature and other unusual fields cannot be flattened; keep the original instead
    return open();
  }
}

export class SummaryBuilder {
  private readonly bookmarks: Bookmark[] = [];

  private constructor(
    private readonly document: PDFDocument,
    private readonly regular: PDFFont,
    private readonly bold: PDFFont,
  ) {}

  static async create(): Promise<SummaryBuilder> {
    const document = await PDFDocument.create();
    return new SummaryBuilder(
      document,
      await document.embedFont(StandardFonts.Helvetica),
      await document.embedFont(StandardFonts.HelveticaBold),
    );
  }

  /** Starts a section: every PDF appended from here on belongs to it. */
  startSection(title: string, note?: string): void {
    const page = this.document.addPage(A4);
    const [width, height] = A4;
    page.drawRectangle({ x: 0, y: 0, width, height, color: ROSE_LIGHT });
    page.drawRectangle({ x: MARGIN, y: height / 2 + 62, width: 48, height: 3, color: ROSE });
    const number = this.bookmarks.length + 1;
    page.drawText(String(number), { x: MARGIN, y: height / 2 + 78, size: 16, font: this.bold, color: GRAY });
    this.drawWrapped(page, title, { y: height / 2 + 20, size: 30, font: this.bold, color: DARK });
    if (note) this.drawWrapped(page, note, { y: height / 2 - 50, size: 11, font: this.regular, color: GRAY });
    this.bookmarks.push({ title: `${number}. ${title}`, page, children: [] });
  }

  /** Appends every page of a PDF to the current section, with its own bookmark when titled. */
  async append(source: PDFDocument | Uint8Array, title?: string): Promise<void> {
    const document = source instanceof PDFDocument ? source : await openPdf(source);
    const pages = await this.document.copyPages(document, document.getPageIndices());
    for (const page of pages) this.document.addPage(page);
    if (title) this.bookmarks.at(-1)?.children.push({ title, page: pages[0], children: [] });
  }

  async finish(cover: {
    coupleNames: string;
    title: string;
    date: string;
    place: string | null;
    indexTitle: string;
    generatedOn: string;
  }): Promise<Uint8Array> {
    const coverPage = this.document.insertPage(0, A4);
    this.drawCover(coverPage, cover);

    const indexPages = Math.max(1, Math.ceil(this.bookmarks.length / INDEX_LINES_PER_PAGE));
    for (let i = 0; i < indexPages; i++) this.document.insertPage(1 + i, A4);
    this.drawIndex(cover.indexTitle, indexPages);
    this.writeBookmarks();

    this.document.setTitle(pdfText(`${cover.title} - ${cover.coupleNames}`));
    this.document.setCreator('Nupci');
    this.document.setProducer('Nupci');
    return this.document.save();
  }

  get pageCount(): number {
    return this.document.getPageCount();
  }

  private drawWrapped(
    page: PDFPage,
    text: string,
    options: { y: number; size: number; font: PDFFont; color: ReturnType<typeof rgb>; center?: boolean },
  ): number {
    const maxWidth = A4[0] - MARGIN * 2;
    const lines: string[] = [];
    for (const word of pdfText(text, 600).split(/\s+/)) {
      const candidate = lines.length ? `${lines[lines.length - 1]} ${word}` : word;
      if (lines.length && options.font.widthOfTextAtSize(candidate, options.size) <= maxWidth) {
        lines[lines.length - 1] = candidate;
      } else {
        lines.push(word);
      }
    }
    let y = options.y;
    for (const line of lines) {
      const x = options.center ? (A4[0] - options.font.widthOfTextAtSize(line, options.size)) / 2 : MARGIN;
      page.drawText(line, { x, y, size: options.size, font: options.font, color: options.color });
      y -= options.size * 1.3;
    }
    return y;
  }

  private drawCover(page: PDFPage, cover: Parameters<SummaryBuilder['finish']>[0]): void {
    const [width, height] = A4;
    page.drawRectangle({ x: 0, y: height - 14, width, height: 14, color: ROSE });
    page.drawRectangle({ x: 0, y: 0, width, height: 14, color: ROSE });
    const centered = { center: true } as const;
    this.drawWrapped(page, cover.title, { y: height * 0.66, size: 15, font: this.regular, color: ROSE, ...centered });
    let y = this.drawWrapped(page, cover.coupleNames, { y: height * 0.56, size: 38, font: this.bold, color: DARK, ...centered });
    y = this.drawWrapped(page, cover.date, { y: y - 10, size: 15, font: this.regular, color: GRAY, ...centered });
    if (cover.place) this.drawWrapped(page, cover.place, { y: y - 4, size: 13, font: this.regular, color: GRAY, ...centered });
    this.drawWrapped(page, cover.generatedOn, { y: 40, size: 9, font: this.regular, color: GRAY, ...centered });
  }

  private drawIndex(title: string, indexPages: number): void {
    const pageNumbers = new Map(this.document.getPages().map((page, i) => [page.ref, i + 1]));
    const [width, height] = A4;
    for (let i = 0; i < indexPages; i++) {
      const page = this.document.getPage(1 + i);
      if (i === 0) this.drawWrapped(page, title, { y: height - 90, size: 24, font: this.bold, color: DARK });
      const links: PDFRef[] = [];
      this.bookmarks.slice(i * INDEX_LINES_PER_PAGE, (i + 1) * INDEX_LINES_PER_PAGE).forEach((bookmark, line) => {
        const y = height - 140 - line * INDEX_LINE;
        const number = String(pageNumbers.get(bookmark.page.ref));
        page.drawText(pdfText(bookmark.title, 80), { x: MARGIN, y, size: 12, font: this.regular, color: DARK });
        page.drawText(number, {
          x: width - MARGIN - this.regular.widthOfTextAtSize(number, 12), y, size: 12, font: this.regular, color: GRAY,
        });
        page.drawLine({
          start: { x: MARGIN, y: y - 7 }, end: { x: width - MARGIN, y: y - 7 }, thickness: 0.5, color: rgb(0.9, 0.9, 0.92),
        });
        links.push(this.document.context.register(this.document.context.obj({
          Type: 'Annot',
          Subtype: 'Link',
          Rect: [MARGIN, y - 7, width - MARGIN, y + INDEX_LINE - 7],
          Border: [0, 0, 0],
          Dest: this.destination(bookmark.page),
        })));
      });
      page.node.set(PDFName.of('Annots'), this.document.context.obj(links));
    }
  }

  private destination(page: PDFPage): PDFArray {
    return this.document.context.obj([page.ref, PDFName.of('XYZ'), PDFNull, PDFNull, PDFNull]);
  }

  private writeBookmarks(): void {
    const { context, catalog } = this.document;
    const writeLevel = (items: Bookmark[], parent: PDFRef): { First: PDFRef; Last: PDFRef } => {
      const refs = items.map(() => context.nextRef());
      items.forEach((item, i) => {
        const node = context.obj({ Parent: parent, Dest: this.destination(item.page) });
        node.set(PDFName.of('Title'), PDFHexString.fromText(item.title));
        if (i > 0) node.set(PDFName.of('Prev'), refs[i - 1]);
        if (i < items.length - 1) node.set(PDFName.of('Next'), refs[i + 1]);
        if (item.children.length > 0) {
          const children = writeLevel(item.children, refs[i]);
          node.set(PDFName.of('First'), children.First);
          node.set(PDFName.of('Last'), children.Last);
          // Negative: the children start collapsed
          node.set(PDFName.of('Count'), PDFNumber.of(-item.children.length));
        }
        context.assign(refs[i], node);
      });
      return { First: refs[0], Last: refs[refs.length - 1] };
    };

    if (this.bookmarks.length === 0) return;
    const root = context.nextRef();
    const { First, Last } = writeLevel(this.bookmarks, root);
    context.assign(root, context.obj({ Type: 'Outlines', First, Last, Count: this.bookmarks.length }));
    catalog.set(PDFName.of('Outlines'), root);
    catalog.set(PDFName.of('PageMode'), PDFName.of('UseOutlines'));
  }
}
