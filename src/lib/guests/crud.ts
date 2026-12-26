/**
 * Guest Management - CRUD Service
 *
 * Service layer for guest family CRUD operations with validation and audit logging
 */

import { isSeatedRsvpChange, SeatedRsvpError } from '@/lib/guests/seated-rsvp';
import { lockFamilyMembers } from '@/lib/guests/seated-lock';
import { prisma } from '@/lib/db/prisma';
import { logAuditEvent } from './audit';
import { MEMBER_ORDER, memberCreatedAt } from './ordering';
import {
  createFamilySchema,
  updateFamilySchema,
  type CreateFamilyInput,
  type UpdateFamilyInput,
} from './validation';
import type { Family, FamilyMember, Prisma } from '@prisma/client';
import { assignShortCode } from '@/lib/short-url';
import { processPhoneNumber } from '@/lib/phone-utils';

export interface FamilyWithMembers extends Family {
  members: FamilyMember[];
}

export interface DeleteFamilyResult {
  success: boolean;
  had_rsvp: boolean;
  deleted_members_count: number;
  deleted_events_count: number;
  deleted_gifts_count: number;
}

/**
 * Generate reference code for automated payment mode
 */
function generateReferenceCode(): string {
  // Generate a 6-character alphanumeric code
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // Excluding similar-looking characters
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return code;
}

/**
 * Create a new family with members and generate magic token
 */
export async function createFamily(
  input: CreateFamilyInput,
  admin_id: string
): Promise<FamilyWithMembers> {
  // Validate input
  const validatedInput = createFamilySchema.parse(input);

  // Check if wedding exists and get payment mode and country
  const wedding = await prisma.wedding.findUnique({
    where: { id: validatedInput.wedding_id },
    select: {
      payment_tracking_mode: true,
      wedding_country: true,
    },
  });

  if (!wedding) {
    throw new Error('Wedding not found');
  }

  // Resolve invited_by_admin_id: use provided value or default to first admin
  let invited_by_admin_id = validatedInput.invited_by_admin_id ?? null;
  if (!invited_by_admin_id) {
    const firstAdmin = await prisma.weddingAdmin.findFirst({
      where: { wedding_id: validatedInput.wedding_id },
      orderBy: { created_at: 'asc' },
      select: { id: true },
    });
    if (firstAdmin) {
      invited_by_admin_id = firstAdmin.id;
    }
  }

  // Generate magic token
  const magic_token = crypto.randomUUID();

  // Generate reference code if automated payment mode
  const reference_code =
    wedding.payment_tracking_mode === 'AUTOMATED' ? generateReferenceCode() : null;

  // Process phone numbers with country prefix
  const processedPhone = processPhoneNumber(validatedInput.phone, wedding.wedding_country);
  const processedWhatsapp = processPhoneNumber(
    validatedInput.whatsapp_number,
    wedding.wedding_country
  );

  // Create family with members in a transaction
  const family = await prisma.$transaction(async (tx) => {
    // Create family
    const newFamily = await tx.family.create({
      data: {
        wedding_id: validatedInput.wedding_id,
        name: validatedInput.name,
        email: validatedInput.email || null,
        phone: processedPhone,
        whatsapp_number: processedWhatsapp,
        magic_token,
        reference_code,
        channel_preference: validatedInput.channel_preference || null,
        preferred_language: validatedInput.preferred_language,
        invited_by_admin_id,
        private_notes: validatedInput.private_notes || null,
      },
      include: {
        members: true,
      },
    });

    // Assign short-URL code while still inside the transaction
    await assignShortCode(tx, newFamily.id, validatedInput.wedding_id);

    // Create family members if provided
    if (validatedInput.members && validatedInput.members.length > 0) {
      const batchStart = new Date();
      await tx.familyMember.createMany({
        data: validatedInput.members.map((member, index) => ({
          family_id: newFamily.id,
          created_at: memberCreatedAt(batchStart, index),
          name: member.name,
          type: member.type,
          age: member.age || null,
          dietary_restrictions: member.dietary_restrictions || null,
          accessibility_needs: member.accessibility_needs || null,
          added_by_guest: false,
          guest_yn_question_1_answer: member.guest_yn_question_1_answer || null,
          guest_yn_question_2_answer: member.guest_yn_question_2_answer || null,
          guest_yn_question_3_answer: member.guest_yn_question_3_answer || null,
          guest_dropdown_question_1_answer: member.guest_dropdown_question_1_answer || null,
          guest_dropdown_question_2_answer: member.guest_dropdown_question_2_answer || null,
          guest_dropdown_question_3_answer: member.guest_dropdown_question_3_answer || null,
          guest_text_question_1_answer: member.guest_text_question_1_answer || null,
          guest_text_question_2_answer: member.guest_text_question_2_answer || null,
          guest_text_question_3_answer: member.guest_text_question_3_answer || null,
        })),
      });

      // Fetch family with members
      const familyWithMembers = await tx.family.findUnique({
        where: { id: newFamily.id },
        include: { members: { orderBy: MEMBER_ORDER } },
      });

      return familyWithMembers!;
    }

    // Assign labels if provided
    if (validatedInput.label_ids && validatedInput.label_ids.length > 0) {
      await tx.familyLabelAssignment.createMany({
        data: validatedInput.label_ids.map((label_id) => ({
          family_id: newFamily.id,
          label_id,
        })),
        skipDuplicates: true,
      });
    }

    // Fetch family with members and labels
    const familyWithMembers = await tx.family.findUnique({
      where: { id: newFamily.id },
      include: {
        members: {
          orderBy: MEMBER_ORDER,
        },
        labels: {
          include: { label: true },
        },
      },
    });

    const { labels: rawLabels, ...rest } = familyWithMembers!;
    return { ...rest, labels: (rawLabels || []).map((la) => la.label) };
  });

  // Log audit event
  await logAuditEvent({
    action: 'create',
    family_id: family.id,
    wedding_id: validatedInput.wedding_id,
    admin_id,
    details: {
      family_name: family.name,
      members_count: family.members.length,
      has_reference_code: !!reference_code,
    },
  });

  return family as FamilyWithMembers;
}

/**
 * Get family with all members and labels
 */
export async function getFamilyWithMembers(
  family_id: string,
  wedding_id: string
): Promise<FamilyWithMembers | null> {
  const family = await prisma.family.findFirst({
    where: {
      id: family_id,
      wedding_id,
    },
    include: {
      members: {
        orderBy: MEMBER_ORDER,
      },
      labels: {
        include: { label: true },
      },
    },
  });

  if (!family) return null;

  const { labels: rawLabels, ...rest } = family;
  return { ...rest, labels: (rawLabels || []).map((la) => la.label) } as FamilyWithMembers;
}

/**
 * Update family and members
 */
export async function updateFamily(
  family_id: string,
  wedding_id: string,
  input: UpdateFamilyInput,
  admin_id: string
): Promise<FamilyWithMembers> {
  // Validate input
  const validatedInput = updateFamilySchema.parse(input);

  // Verify family exists and belongs to wedding
  const existingFamily = await prisma.family.findFirst({
    where: {
      id: family_id,
      wedding_id,
    },
    include: {
      members: { select: { id: true } },
      wedding: {
        select: { wedding_country: true },
      },
    },
  });

  if (!existingFamily) {
    throw new Error('Family not found');
  }

  // Member ids come from the client: they must not reach another family's guests.
  const ownIds = new Set((existingFamily.members ?? []).map((m) => m.id));
  if (validatedInput.members?.some((m) => m.id && !ownIds.has(m.id))) {
    throw new Error('Family member not found');
  }

  // Process phone numbers with country prefix if they are being updated
  const processedPhone =
    validatedInput.phone !== undefined
      ? processPhoneNumber(validatedInput.phone, existingFamily.wedding.wedding_country)
      : undefined;
  const processedWhatsapp =
    validatedInput.whatsapp_number !== undefined
      ? processPhoneNumber(validatedInput.whatsapp_number, existingFamily.wedding.wedding_country)
      : undefined;

  // Update family and members in a transaction
  const family = await prisma.$transaction(async (tx) => {
    if (validatedInput.members?.some((m) => m.id && !m._delete && m.attending !== undefined)) {
      const current = new Map((await lockFamilyMembers(tx, [family_id])).map((m) => [m.id, m]));
      const seated = validatedInput.members.flatMap((input) => {
        const member = input._delete || !input.id ? undefined : current.get(input.id);
        return member && isSeatedRsvpChange(member, input.attending)
          ? [{ name: member.name, tableNumber: member.table_number }]
          : [];
      });
      if (seated.length > 0) throw new SeatedRsvpError(seated);
    }

    // Update family fields
    const familyUpdateData: Prisma.FamilyUpdateInput = {};
    if (validatedInput.name !== undefined) familyUpdateData.name = validatedInput.name;
    if (validatedInput.email !== undefined) familyUpdateData.email = validatedInput.email;
    if (processedPhone !== undefined) familyUpdateData.phone = processedPhone;
    if (processedWhatsapp !== undefined)
      familyUpdateData.whatsapp_number = processedWhatsapp;
    if (validatedInput.channel_preference !== undefined)
      familyUpdateData.channel_preference = validatedInput.channel_preference;
    if (validatedInput.preferred_language !== undefined)
      familyUpdateData.preferred_language = validatedInput.preferred_language;
    if (validatedInput.invited_by_admin_id !== undefined)
      familyUpdateData.invited_by_admin_id = validatedInput.invited_by_admin_id;
    if (validatedInput.private_notes !== undefined)
      familyUpdateData.private_notes = validatedInput.private_notes;
    // RSVP Question Answers
    if (validatedInput.transportation_answer !== undefined)
      familyUpdateData.transportation_answer = validatedInput.transportation_answer;
    if (validatedInput.extra_question_1_answer !== undefined)
      familyUpdateData.extra_question_1_answer = validatedInput.extra_question_1_answer;
    if (validatedInput.extra_question_2_answer !== undefined)
      familyUpdateData.extra_question_2_answer = validatedInput.extra_question_2_answer;
    if (validatedInput.extra_question_3_answer !== undefined)
      familyUpdateData.extra_question_3_answer = validatedInput.extra_question_3_answer;
    if (validatedInput.extra_info_1_value !== undefined)
      familyUpdateData.extra_info_1_value = validatedInput.extra_info_1_value;
    if (validatedInput.extra_info_2_value !== undefined)
      familyUpdateData.extra_info_2_value = validatedInput.extra_info_2_value;
    if (validatedInput.extra_info_3_value !== undefined)
      familyUpdateData.extra_info_3_value = validatedInput.extra_info_3_value;
    if (validatedInput.family_dropdown_question_1_answer !== undefined)
      familyUpdateData.family_dropdown_question_1_answer = validatedInput.family_dropdown_question_1_answer;

    await tx.family.update({
      where: { id: family_id },
      data: familyUpdateData,
    });

    // Handle member updates if provided
    if (validatedInput.members) {
      const batchStart = new Date();
      for (const [index, memberInput] of validatedInput.members.entries()) {
        if (memberInput._delete && memberInput.id) {
          // Delete member
          await tx.familyMember.delete({
            where: { id: memberInput.id },
          });
        } else if (memberInput.id) {
          // Update existing member
          const memberUpdateData: Prisma.FamilyMemberUpdateInput = {};
          if (memberInput.name !== undefined) memberUpdateData.name = memberInput.name;
          if (memberInput.type !== undefined) memberUpdateData.type = memberInput.type;
          if (memberInput.age !== undefined) memberUpdateData.age = memberInput.age;
          if (memberInput.attending !== undefined) memberUpdateData.attending = memberInput.attending;
          if (memberInput.dietary_restrictions !== undefined)
            memberUpdateData.dietary_restrictions = memberInput.dietary_restrictions;
          if (memberInput.accessibility_needs !== undefined)
            memberUpdateData.accessibility_needs = memberInput.accessibility_needs;
          if (memberInput.guest_yn_question_1_answer !== undefined)
            memberUpdateData.guest_yn_question_1_answer = memberInput.guest_yn_question_1_answer;
          if (memberInput.guest_yn_question_2_answer !== undefined)
            memberUpdateData.guest_yn_question_2_answer = memberInput.guest_yn_question_2_answer;
          if (memberInput.guest_yn_question_3_answer !== undefined)
            memberUpdateData.guest_yn_question_3_answer = memberInput.guest_yn_question_3_answer;
          if (memberInput.guest_dropdown_question_1_answer !== undefined)
            memberUpdateData.guest_dropdown_question_1_answer = memberInput.guest_dropdown_question_1_answer;
          if (memberInput.guest_dropdown_question_2_answer !== undefined)
            memberUpdateData.guest_dropdown_question_2_answer = memberInput.guest_dropdown_question_2_answer;
          if (memberInput.guest_dropdown_question_3_answer !== undefined)
            memberUpdateData.guest_dropdown_question_3_answer = memberInput.guest_dropdown_question_3_answer;
          if (memberInput.guest_text_question_1_answer !== undefined)
            memberUpdateData.guest_text_question_1_answer = memberInput.guest_text_question_1_answer;
          if (memberInput.guest_text_question_2_answer !== undefined)
            memberUpdateData.guest_text_question_2_answer = memberInput.guest_text_question_2_answer;
          if (memberInput.guest_text_question_3_answer !== undefined)
            memberUpdateData.guest_text_question_3_answer = memberInput.guest_text_question_3_answer;

          await tx.familyMember.update({
            where: { id: memberInput.id },
            data: memberUpdateData,
          });
        } else {
          // Create new member
          await tx.familyMember.create({
            data: {
              family_id: family_id,
              created_at: memberCreatedAt(batchStart, index),
              name: memberInput.name!,
              type: memberInput.type!,
              age: memberInput.age || null,
              dietary_restrictions: memberInput.dietary_restrictions || null,
              accessibility_needs: memberInput.accessibility_needs || null,
              added_by_guest: false,
              guest_yn_question_1_answer: memberInput.guest_yn_question_1_answer || null,
              guest_yn_question_2_answer: memberInput.guest_yn_question_2_answer || null,
              guest_yn_question_3_answer: memberInput.guest_yn_question_3_answer || null,
              guest_dropdown_question_1_answer: memberInput.guest_dropdown_question_1_answer || null,
              guest_dropdown_question_2_answer: memberInput.guest_dropdown_question_2_answer || null,
              guest_dropdown_question_3_answer: memberInput.guest_dropdown_question_3_answer || null,
              guest_text_question_1_answer: memberInput.guest_text_question_1_answer || null,
              guest_text_question_2_answer: memberInput.guest_text_question_2_answer || null,
              guest_text_question_3_answer: memberInput.guest_text_question_3_answer || null,
            },
          });
        }
      }
    }

    // Replace labels if label_ids provided
    if (validatedInput.label_ids !== undefined) {
      await tx.familyLabelAssignment.deleteMany({ where: { family_id } });
      if (validatedInput.label_ids.length > 0) {
        await tx.familyLabelAssignment.createMany({
          data: validatedInput.label_ids.map((label_id) => ({ family_id, label_id })),
          skipDuplicates: true,
        });
      }
    }

    // Fetch updated family with members and labels
    const familyWithMembers = await tx.family.findUnique({
      where: { id: family_id },
      include: {
        members: {
          orderBy: MEMBER_ORDER,
        },
        labels: {
          include: { label: true },
        },
      },
    });

    const { labels: rawLabels, ...rest } = familyWithMembers!;
    return { ...rest, labels: (rawLabels || []).map((la) => la.label) };
  });

  // Log audit event
  await logAuditEvent({
    action: 'update',
    family_id,
    wedding_id,
    admin_id,
    details: {
      family_name: family.name,
      updated_fields: Object.keys(validatedInput),
      members_count: family.members.length,
    },
  });

  return family as FamilyWithMembers;
}

/**
 * Delete family and all related data
 */
export async function deleteFamily(
  family_id: string,
  wedding_id: string,
  admin_id: string
): Promise<DeleteFamilyResult> {
  // Verify family exists and belongs to wedding
  const existingFamily = await prisma.family.findFirst({
    where: {
      id: family_id,
      wedding_id,
    },
    include: {
      members: true,
      tracking_events: true,
      gifts: true,
    },
  });

  if (!existingFamily) {
    throw new Error('Family not found');
  }

  // Check if family has submitted RSVP
  const had_rsvp = existingFamily.members.some((m) => m.attending !== null);

  // Count related records before deletion
  const deleted_members_count = existingFamily.members.length;
  const deleted_events_count = existingFamily.tracking_events.length;
  const deleted_gifts_count = existingFamily.gifts.length;

  // Delete family (cascade will handle members, events, gifts)
  await prisma.family.delete({
    where: { id: family_id },
  });

  // Log audit event
  await logAuditEvent({
    action: 'delete',
    family_id,
    wedding_id,
    admin_id,
    details: {
      family_name: existingFamily.name,
      had_rsvp,
      deleted_members_count,
      deleted_events_count,
      deleted_gifts_count,
    },
  });

  return {
    success: true,
    had_rsvp,
    deleted_members_count,
    deleted_events_count,
    deleted_gifts_count,
  };
}
