/**
 * Plain text of the shared notes, which only exist as a Yjs document in Liveblocks.
 */

import * as Y from 'yjs';
import { getLiveblocks, notesRoomId } from '@/lib/collaboration/liveblocks';

const TIMEOUT_MS = 15_000;
const INLINE_NODES = new Set(['mention', 'hardBreak']);

function nodeText(node: Y.XmlFragment | Y.XmlElement | Y.XmlText | Y.XmlHook): string {
  if (node instanceof Y.XmlText) {
    return node.toDelta().map((op: { insert?: unknown }) => (typeof op.insert === 'string' ? op.insert : '')).join('');
  }
  if (node instanceof Y.XmlElement) {
    if (node.nodeName === 'mention') return `@${node.getAttribute('label') ?? ''}`;
    if (node.nodeName === 'hardBreak') return '\n';
    if (node.nodeName === 'listItem') return `• ${childrenText(node)}`;
  }
  return node instanceof Y.XmlFragment ? childrenText(node) : '';
}

function childrenText(parent: Y.XmlFragment): string {
  return (parent.toArray() as (Y.XmlElement | Y.XmlText)[]).reduce((text, child) => {
    const inline = child instanceof Y.XmlText || INLINE_NODES.has(child.nodeName);
    return inline || text === '' ? text + nodeText(child) : `${text}\n${nodeText(child)}`;
  }, '');
}

export function yjsUpdateToText(update: Uint8Array): string {
  const document = new Y.Doc();
  Y.applyUpdate(document, update);
  return childrenText(document.getXmlFragment('default')).trim();
}

export async function fetchNotesText(weddingId: string): Promise<string> {
  if (!process.env.LIVEBLOCKS_SECRET) return '';
  try {
    const update = await getLiveblocks().getYjsDocumentAsBinaryUpdate(
      notesRoomId(weddingId),
      undefined,
      { signal: AbortSignal.timeout(TIMEOUT_MS) },
    );
    return yjsUpdateToText(new Uint8Array(update));
  } catch (error) {
    // The room is only created when somebody first opens the notes
    if ((error as { status?: number }).status === 404) return '';
    throw error;
  }
}
