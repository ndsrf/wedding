/**
 * Public Tasting Score Image API
 * POST   /api/tasting/[token]/score/image  - Upload photo for a dish rating
 * DELETE /api/tasting/[token]/score/image  - Remove photo from a dish rating
 */

import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'crypto';
import { prisma } from '@/lib/db/prisma';
import { uploadFile, deleteFile } from '@/lib/storage';
import { computeEffectiveStatus } from '@/lib/tasting/status';

const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const MAX_FILE_SIZE = 20 * 1024 * 1024; // 20 MB — reject before reading into memory
const MAX_DIMENSION = 1200;
const TARGET_MAX_BYTES = 150 * 1024;

async function compressImage(inputBuffer: Buffer): Promise<Buffer> {
  const sharp = (await import('sharp')).default;
  for (const quality of [80, 65, 50, 40]) {
    const result = await sharp(inputBuffer)
      .resize(MAX_DIMENSION, MAX_DIMENSION, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality })
      .toBuffer();
    if (result.length <= TARGET_MAX_BYTES) return result;
  }
  return sharp(inputBuffer)
    .resize(MAX_DIMENSION, MAX_DIMENSION, { fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 40 })
    .toBuffer();
}
type Params = { params: Promise<{ token: string }> };

export async function POST(request: NextRequest, { params }: Params) {
  const { token } = await params;

  const participant = await prisma.tastingParticipant.findUnique({
    where: { magic_token: token },
    include: { menu: { select: { wedding_id: true, status: true, tasting_date: true } } },
  });
  if (!participant) {
    return NextResponse.json({ success: false, error: { code: 'NOT_FOUND', message: 'Invalid tasting link' } }, { status: 404 });
  }

  const effective_status = computeEffectiveStatus(participant.menu.status, participant.menu.tasting_date);
  if (effective_status === 'CLOSED') {
    return NextResponse.json({ success: false, error: { code: 'FORBIDDEN', message: 'Tasting menu is currently closed' } }, { status: 403 });
  }

  const formData = await request.formData();
  const dishId = formData.get('dish_id') as string | null;
  const file = formData.get('file') as File | null;

  if (!dishId || !file) {
    return NextResponse.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'dish_id and file are required' } }, { status: 400 });
  }

  if (!ALLOWED_TYPES.includes(file.type)) {
    return NextResponse.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid image type' } }, { status: 400 });
  }

  if (file.size > MAX_FILE_SIZE) {
    return NextResponse.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'File too large (max 20 MB)' } }, { status: 413 });
  }

  // Verify dish belongs to this participant's menu
  const dish = await prisma.tastingDish.findFirst({
    where: { id: dishId, section: { menu_id: participant.menu_id } },
  });
  if (!dish) {
    return NextResponse.json({ success: false, error: { code: 'NOT_FOUND', message: 'Dish not found' } }, { status: 404 });
  }

  // Remove old image if the score already has one
  const existing = await prisma.tastingScore.findUnique({
    where: { participant_id_dish_id: { participant_id: participant.id, dish_id: dishId } },
    select: { image_url: true },
  });
  if (existing?.image_url) {
    await deleteFile(existing.image_url).catch(() => {});
  }

  try {
    const rawBuffer = Buffer.from(await file.arrayBuffer());
    const compressed = await compressImage(rawBuffer);

    const filename = `${Date.now()}-${randomUUID().split('-')[0]}.jpg`;
    const filepath = `uploads/weddings/${participant.menu.wedding_id}/tasting/scores/${participant.id}/${dishId}/${filename}`;

    const { url } = await uploadFile(filepath, compressed, { contentType: 'image/jpeg' });

    const score = await prisma.tastingScore.upsert({
      where: { participant_id_dish_id: { participant_id: participant.id, dish_id: dishId } },
      create: { participant_id: participant.id, dish_id: dishId, score: 0, image_url: url },
      update: { image_url: url },
    });

    return NextResponse.json({ success: true, data: score });
  } catch {
    return NextResponse.json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Failed to process or upload image' } }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest, { params }: Params) {
  const { token } = await params;

  const participant = await prisma.tastingParticipant.findUnique({
    where: { magic_token: token },
    include: { menu: { select: { status: true, tasting_date: true } } },
  });
  if (!participant) {
    return NextResponse.json({ success: false, error: { code: 'NOT_FOUND' } }, { status: 404 });
  }

  const effective_status = computeEffectiveStatus(participant.menu.status, participant.menu.tasting_date);
  if (effective_status === 'CLOSED') {
    return NextResponse.json({ success: false, error: { code: 'FORBIDDEN', message: 'Tasting menu is currently closed' } }, { status: 403 });
  }

  const { dish_id: dishId } = await request.json();
  if (!dishId) {
    return NextResponse.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'dish_id required' } }, { status: 400 });
  }

  const existing = await prisma.tastingScore.findUnique({
    where: { participant_id_dish_id: { participant_id: participant.id, dish_id: dishId } },
    select: { image_url: true },
  });
  if (existing?.image_url) {
    await deleteFile(existing.image_url).catch(() => {});
    await prisma.tastingScore.update({
      where: { participant_id_dish_id: { participant_id: participant.id, dish_id: dishId } },
      data: { image_url: null },
    });
    // Without its photo, an unrated row with no note holds nothing.
    await prisma.tastingScore.deleteMany({
      where: { participant_id: participant.id, dish_id: dishId, score: 0, notes: null },
    });
  }

  return NextResponse.json({ success: true });
}
