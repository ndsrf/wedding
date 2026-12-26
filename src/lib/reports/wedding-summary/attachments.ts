/**
 * Collects the files attached to a wedding (provider contracts and payment documents)
 * and converts them to PDF within the time and size available.
 */

import type { PDFDocument } from '@cantoo/pdf-lib';
import {
  attachmentName, attachmentToPdf, FileNotAllowedError, FileTooLargeError, loadStoredFile,
} from './files';

const MAX_FILE_BYTES = 40 * 1024 * 1024;
// Functions have 2 GB of memory; 110 MB of attachments peaked at about 1.6 GB
const MAX_TOTAL_BYTES = 100 * 1024 * 1024;
const PARALLEL_DOWNLOADS = 4;

export type AttachmentStatus = 'included' | 'unsupported' | 'tooLarge' | 'external' | 'noTime' | 'unreadable';

export interface AttachmentSource {
  url: string;
  /** What the file belongs to, e.g. "Catering - payment 12/03/2026" */
  origin: string;
}

export interface Attachment extends AttachmentSource {
  name: string;
  status: AttachmentStatus;
  document: PDFDocument | null;
}

/**
 * Never throws: a file that cannot be included is returned with the reason, so that the
 * summary can list it with a link instead.
 */
export async function collectAttachments(sources: AttachmentSource[], deadline: number): Promise<Attachment[]> {
  const unique = [...new Map(sources.map((source) => [source.url, source])).values()];
  const result: Attachment[] = [];
  let totalBytes = 0;

  for (let i = 0; i < unique.length; i += PARALLEL_DOWNLOADS) {
    const batch = unique.slice(i, i + PARALLEL_DOWNLOADS);
    const outOfTime = Date.now() > deadline;
    const files = await Promise.all(batch.map(async ({ url }): Promise<Buffer | AttachmentStatus> => {
      if (outOfTime) return 'noTime';
      try {
        return await loadStoredFile(url, MAX_FILE_BYTES);
      } catch (error) {
        if (error instanceof FileNotAllowedError) return 'external';
        if (error instanceof FileTooLargeError) return 'tooLarge';
        console.warn('[wedding-summary] Could not read attachment:', error);
        return 'unreadable';
      }
    }));

    // Converted one at a time to keep memory bounded
    for (const [j, source] of batch.entries()) {
      const file = files[j];
      const name = attachmentName(source.url);
      let status: AttachmentStatus;
      let document: PDFDocument | null = null;
      if (typeof file === 'string') {
        status = file;
      } else if (totalBytes + file.length > MAX_TOTAL_BYTES) {
        status = 'tooLarge';
      } else {
        try {
          document = await attachmentToPdf(file, name);
          status = document ? 'included' : 'unsupported';
          if (document) totalBytes += file.length;
        } catch (error) {
          console.warn('[wedding-summary] Could not convert attachment:', error);
          status = 'unreadable';
        }
      }
      result.push({ ...source, name, status, document });
    }
  }
  return result;
}
