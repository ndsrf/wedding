/**
 * Gallery photos for the summary, downscaled to thumbnails.
 */

import { prisma } from '@/lib/db/prisma';
import { batchGetMediaItems } from '@/lib/google-photos/client';
import { getWeddingAccessToken } from '@/lib/google-photos/upload-helper';
import { loadStoredFile, toThumbnail } from './files';

export const MAX_PHOTOS = 120;
const MAX_PHOTO_BYTES = 25 * 1024 * 1024;
const PARALLEL_DOWNLOADS = 8;
const GOOGLE_BATCH = 50;
// The attached files come after the photos and matter more, so photos cannot use up all the time
const PHOTOS_BUDGET_MS = 60_000;

/** Google Photos URLs expire after an hour, so they are always requested again. */
async function freshGoogleUrls(weddingId: string, mediaIds: string[]): Promise<Map<string, string>> {
  const urls = new Map<string, string>();
  if (mediaIds.length === 0) return urls;
  try {
    const token = await getWeddingAccessToken(weddingId);
    if (!token) return urls;
    for (let i = 0; i < mediaIds.length; i += GOOGLE_BATCH) {
      for (const item of await batchGetMediaItems(token, mediaIds.slice(i, i + GOOGLE_BATCH))) {
        urls.set(item.id, `${item.baseUrl}=w640-h640`);
      }
    }
  } catch (error) {
    console.warn('[wedding-summary] Could not refresh Google Photos URLs:', error);
  }
  return urls;
}

export async function collectPhotos(weddingId: string, summaryDeadline: number) {
  const deadline = Math.min(summaryDeadline, Date.now() + PHOTOS_BUDGET_MS);
  const where = { wedding_id: weddingId, approved: true };
  const [photos, total] = await Promise.all([
    prisma.weddingPhoto.findMany({ where, orderBy: { created_at: 'asc' }, take: MAX_PHOTOS }),
    prisma.weddingPhoto.count({ where }),
  ]);
  const googleUrls = await freshGoogleUrls(
    weddingId,
    photos.flatMap((photo) => photo.google_photos_media_id ?? []),
  );

  const items: { src: string; caption: string }[] = [];
  for (let i = 0; i < photos.length && Date.now() < deadline; i += PARALLEL_DOWNLOADS) {
    const batch = await Promise.all(photos.slice(i, i + PARALLEL_DOWNLOADS).map(async (photo) => {
      try {
        const url = (photo.google_photos_media_id && googleUrls.get(photo.google_photos_media_id)) || photo.url;
        const src = await toThumbnail(await loadStoredFile(url, MAX_PHOTO_BYTES, '/gallery/'));
        return { src, caption: [photo.sender_name, photo.caption].filter(Boolean).join(': ') };
      } catch (error) {
        console.warn('[wedding-summary] Skipping photo:', error);
        return null;
      }
    }));
    items.push(...batch.filter((item) => item !== null));
  }
  return { items, total };
}
