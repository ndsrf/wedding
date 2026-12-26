/**
 * Database Model Types
 *
 * TypeScript type definitions for database entities.
 * These types match the Prisma schema but are intended for application use.
 * For Prisma-generated types, import from @prisma/client.
 */

import type { ThemeConfig } from './theme';

export interface LayoutElement {
  id: string;
  type: 'line' | 'text';
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  text?: string;
  x?: number;
  y?: number;
  fontSize?: number;
  size?: number;
  color?: string;
}

// ============================================================================
// ENUMS - Import and re-export from Prisma for convenience
// ============================================================================

import type {
  Language,
  AuthProvider,
  PaymentMode,
  WeddingStatus,
  MemberType,
  EventType,
  Channel,
  GiftStatus,
  TranslationContext,
  SubscriptionStatus,
  WhatsAppMode,
  LocationType,
} from '@prisma/client';

export type {
  Language,
  AuthProvider,
  PaymentMode,
  WeddingStatus,
  MemberType,
  EventType,
  Channel,
  GiftStatus,
  TranslationContext,
  SubscriptionStatus,
  WhatsAppMode,
  LocationType,
};

// ============================================================================
// PLATFORM MANAGEMENT MODELS
// ============================================================================

export interface MasterAdmin {
  id: string;
  email: string;
  name: string;
  preferred_language: Language;
  created_at: Date;
}

export interface WeddingPlanner {
  id: string;
  email: string;
  name: string;
  google_id: string | null;
  auth_provider: AuthProvider;
  last_login_provider: AuthProvider | null;
  preferred_language: Language;
  logo_url: string | null;
  enabled: boolean;
  subscription_status: SubscriptionStatus;
  created_at: Date;
  created_by: string;
  last_login_at: Date | null;
}

// ============================================================================
// THEME MODELS
// ============================================================================

export interface Theme {
  id: string;
  planner_id: string | null;
  name: string;
  description: string;
  is_default: boolean;
  is_system_theme: boolean;
  config: ThemeConfig; // JSONB field
  preview_image_url: string | null;
  created_at: Date;
  updated_at: Date;
}

// ThemeConfig is imported from theme.ts and used here
export type { ThemeConfig };

// ============================================================================
// WEDDING MANAGEMENT MODELS
// ============================================================================

export interface Location {
  id: string;
  planner_id: string;
  name: string;
  url: string | null;
  notes: string | null;
  google_maps_url: string | null;
  address: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface ItineraryItem {
  id: string;
  wedding_id: string;
  location_id: string;
  item_type: LocationType;
  date_time: Date;
  notes: string | null;
  order: number;
  created_at: Date;
  updated_at: Date;
  location?: Location;
}

export interface Wedding {
  id: string;
  planner_id: string;
  theme_id: string | null;
  wedding_day_theme_id: string | null;
  wedding_day_invitation_template_id: string | null;
  couple_names: string;
  wedding_date: Date;
  wedding_time: string;
  location: string | null;
  main_event_location_id: string | null;
  rsvp_cutoff_date: Date;
  dress_code: string | null;
  additional_info: string | null;
  payment_tracking_mode: PaymentMode;
  gift_iban: string | null;
  show_iban_on_rsvp: boolean;
  show_nupcibot_whatsapp_link: boolean;
  show_nupci_banner: boolean;
  allow_guest_additions: boolean;
  default_language: Language;
  wedding_country: string;
  status: WeddingStatus;
  is_disabled: boolean;
  disabled_at: Date | null;
  disabled_by: string | null;
  deleted_at: Date | null;
  deleted_by: string | null;
  created_at: Date;
  created_by: string;
  updated_at: Date;
  updated_by: string | null;

  // RSVP Configuration - Transportation question
  transportation_question_enabled: boolean;
  transportation_question_text: Record<string, string> | null;

  // RSVP Configuration - Dietary restrictions
  dietary_restrictions_enabled: boolean;
  accessibility_needs_enabled: boolean;

  // Messaging Configuration - Save the Date
  save_the_date_enabled: boolean;

  // Messaging Configuration - WhatsApp mode
  whatsapp_mode: WhatsAppMode;

  // Wedding Code for Short URLs
  short_url_initials: string | null;

  // RSVP Configuration - Per-family Yes/No questions (up to 3)
  extra_question_1_enabled: boolean;
  extra_question_1_text: Record<string, string> | null;
  extra_question_2_enabled: boolean;
  extra_question_2_text: Record<string, string> | null;
  extra_question_3_enabled: boolean;
  extra_question_3_text: Record<string, string> | null;

  // RSVP Configuration - Per-family mandatory info fields (up to 3)
  extra_info_1_enabled: boolean;
  extra_info_1_label: Record<string, string> | null;
  extra_info_2_enabled: boolean;
  extra_info_2_label: Record<string, string> | null;
  extra_info_3_enabled: boolean;
  extra_info_3_label: Record<string, string> | null;

  // RSVP Configuration - Per-family dropdown question
  family_dropdown_question_1_enabled: boolean;
  family_dropdown_question_1_label: Record<string, string> | null;
  family_dropdown_question_1_options: Record<string, string[]> | null;

  // RSVP Configuration - Per-guest Yes/No questions (up to 3)
  guest_yn_question_1_enabled: boolean;
  guest_yn_question_1_text: Record<string, string> | null;
  guest_yn_question_2_enabled: boolean;
  guest_yn_question_2_text: Record<string, string> | null;
  guest_yn_question_3_enabled: boolean;
  guest_yn_question_3_text: Record<string, string> | null;

  // RSVP Configuration - Per-guest Dropdown questions (up to 3)
  guest_dropdown_question_1_enabled: boolean;
  guest_dropdown_question_1_label: Record<string, string> | null;
  guest_dropdown_question_1_options: Record<string, string[]> | null;
  guest_dropdown_question_2_enabled: boolean;
  guest_dropdown_question_2_label: Record<string, string> | null;
  guest_dropdown_question_2_options: Record<string, string[]> | null;
  guest_dropdown_question_3_enabled: boolean;
  guest_dropdown_question_3_label: Record<string, string> | null;
  guest_dropdown_question_3_options: Record<string, string[]> | null;

  // RSVP Configuration - Per-guest Text input questions (up to 3)
  guest_text_question_1_enabled: boolean;
  guest_text_question_1_label: Record<string, string> | null;
  guest_text_question_2_enabled: boolean;
  guest_text_question_2_label: Record<string, string> | null;
  guest_text_question_3_enabled: boolean;
  guest_text_question_3_label: Record<string, string> | null;

  // RSVP Configuration - Song suggestion questions (Spotify integration)
  song_question_family_enabled: boolean;
  song_question_family_text: Record<string, string> | null;
  song_question_family_source: string | null;
  song_question_individual_enabled: boolean;
  song_question_individual_text: Record<string, string> | null;
  song_question_individual_source: string | null;
  spotify_playlist_id: string | null;
  spotify_playlist_url: string | null;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  layout_elements?: any | null; // JSON value for canvas elements

  // CRM linkage
  customer_id: string | null;
  contract_id: string | null;
}

export interface WeddingAdmin {
  id: string;
  email: string;
  name: string;
  google_id: string | null;
  auth_provider: AuthProvider;
  last_login_provider: AuthProvider | null;
  preferred_language: Language;
  wedding_id: string;
  invited_by: string;
  invited_at: Date;
  accepted_at: Date | null;
  last_login_at: Date | null;
  created_at: Date;
}

// ============================================================================
// GUEST MANAGEMENT MODELS
// ============================================================================

export interface GuestLabel {
  id: string;
  wedding_id: string;
  name: string;
  color: string | null;
  created_at: Date;
}

export interface Family {
  id: string;
  wedding_id: string;
  name: string;
  email: string | null;
  phone: string | null;
  whatsapp_number: string | null;
  magic_token: string;
  reference_code: string | null;
  channel_preference: Channel | null;
  preferred_language: Language;
  invited_by_admin_id: string | null;
  private_notes: string | null;
  save_the_date_sent: Date | null;
  created_at: Date;

  // RSVP Question Answers
  transportation_answer: boolean | null;
  extra_question_1_answer: boolean | null;
  extra_question_2_answer: boolean | null;
  extra_question_3_answer: boolean | null;
  extra_info_1_value: string | null;
  extra_info_2_value: string | null;
  extra_info_3_value: string | null;
  family_dropdown_question_1_answer: string | null;
}

export interface FamilyMember {
  id: string;
  family_id: string;
  name: string;
  type: MemberType;
  attending: boolean | null;
  age: number | null;
  dietary_restrictions: string | null;
  accessibility_needs: string | null;
  added_by_guest: boolean;
  table_id: string | null;
  /** Only loaded by the guest list. */
  table?: { number: number } | null;
  seat_index?: number | null;
  seat_angle?: number | null;
  seating_group: string | null;
  created_at: Date;
  // Per-guest question answers
  guest_yn_question_1_answer: boolean | null;
  guest_yn_question_2_answer: boolean | null;
  guest_yn_question_3_answer: boolean | null;
  guest_dropdown_question_1_answer: string | null;
  guest_dropdown_question_2_answer: string | null;
  guest_dropdown_question_3_answer: string | null;
  guest_text_question_1_answer: string | null;
  guest_text_question_2_answer: string | null;
  guest_text_question_3_answer: string | null;
}

export type SongStatus = 'READY' | 'PENDING_AI' | 'SYNCED' | 'DISCARDED' | 'FAILED';
export type SongSource = 'RSVP' | 'WHATSAPP' | 'COUPLE';

export interface SongSuggestion {
  id: string;
  wedding_id: string;
  family_id: string | null;
  family_member_id: string | null;
  raw_input: string;
  spotify_track_id: string | null;
  spotify_uri: string | null;
  track_title: string | null;
  artist_name: string | null;
  album_art_url: string | null;
  status: SongStatus;
  source: SongSource;
  ai_error: string | null;
  created_at: Date;
  synced_at: Date | null;
}

export interface Table {
  id: string;
  wedding_id: string;
  name: string | null;
  number: number;
  capacity: number;
  type: string;
  color: string | null;
  width: number | null;
  height: number | null;
  x: number | null;
  y: number | null;
  rotation: number | null;
  created_at: Date;
  updated_at: Date;
}

// ============================================================================
// TRACKING & NOTIFICATIONS MODELS
// ============================================================================

export interface TrackingEvent {
  id: string;
  family_id: string;
  wedding_id: string;
  event_type: EventType;
  channel: Channel | null;
  metadata: Record<string, unknown> | null; // JSONB field
  admin_triggered: boolean;
  timestamp: Date;
}

export interface Notification {
  id: string;
  wedding_id: string;
  family_id: string | null;
  event_type: EventType;
  channel: Channel | null;
  details: Record<string, unknown>; // JSONB field
  read: boolean;
  read_at: Date | null;
  admin_id: string;
  created_at: Date;
}

// ============================================================================
// PAYMENT MODELS
// ============================================================================

export interface Gift {
  id: string;
  family_id: string;
  wedding_id: string;
  amount: number; // Decimal(10, 2) in DB
  // OTHER belongs to the shared enum but is never stored for gifts
  payment_method: import('@/lib/payments/methods').GiftMethod | 'OTHER';
  reference_code_used: string | null;
  auto_matched: boolean;
  status: GiftStatus;
  transaction_date: Date;
  created_at: Date;
}

// ============================================================================
// INTERNATIONALIZATION MODELS
// ============================================================================

export interface Translation {
  id: string;
  key: string;
  language: Language;
  value: string;
  context: TranslationContext;
  updated_at: Date;
}

// ============================================================================
// EXTENDED MODELS WITH RELATIONS (for API responses)
// ============================================================================

export interface FamilyWithMembers extends Family {
  members: FamilyMember[];
  labels?: GuestLabel[];
  /** Song suggestions for this family — family-level + each member's (Spotify integration) */
  songs?: SongSuggestion[];
}

export interface FamilyWithRelations extends Family {
  members: FamilyMember[];
  wedding: Wedding;
  tracking_events?: TrackingEvent[];
  gifts?: Gift[];
}

export interface WeddingWithRelations extends Wedding {
  planner: WeddingPlanner;
  theme: Theme | null;
  wedding_admins: WeddingAdmin[];
}

export interface WeddingWithStats extends Wedding {
  guest_count: number;
  rsvp_count: number;
  rsvp_completion_percentage: number;
  attending_count: number;
  payment_received_count: number;
  /** Payment planning estimates — returned as numbers (converted from DB Decimal) */
  planned_guests?: number | null;
  planned_gift_per_person?: number | null;
}

export interface GiftWithFamily extends Gift {
  family: Pick<Family, 'id' | 'name' | 'email'>;
}

// ============================================================================
// UTILITY TYPES
// ============================================================================

// Create types (omit auto-generated fields)
export type CreateFamily = Omit<Family, 'id' | 'created_at' | 'magic_token'>;
export type CreateFamilyMember = Omit<FamilyMember, 'id' | 'created_at'>;
export type CreateWedding = Omit<Wedding, 'id' | 'created_at' | 'updated_at'>;
export type CreateWeddingAdmin = Omit<WeddingAdmin, 'id' | 'created_at' | 'invited_at' | 'accepted_at' | 'last_login_at'>;
export type CreateGift = Omit<Gift, 'id' | 'created_at'>;
export type CreateTrackingEvent = Omit<TrackingEvent, 'id' | 'timestamp'>;
export type CreateTable = Omit<Table, 'id' | 'created_at' | 'updated_at'>;

// Update types (partial updates, exclude immutable fields)
export type UpdateFamily = Partial<Omit<Family, 'id' | 'wedding_id' | 'created_at' | 'magic_token'>>;
export type UpdateFamilyMember = Partial<Omit<FamilyMember, 'id' | 'family_id' | 'created_at'>>;
export type UpdateWedding = Partial<Omit<Wedding, 'id' | 'planner_id' | 'created_at' | 'created_by'>>;
export type UpdateGift = Partial<Omit<Gift, 'id' | 'family_id' | 'wedding_id' | 'created_at'>>;
export type UpdateTable = Partial<Omit<Table, 'id' | 'wedding_id' | 'created_at' | 'updated_at'>>;

// Filter types for queries
export interface FamilyFilter {
  wedding_id: string;
  rsvp_status?: 'pending' | 'pending_not_opened' | 'pending_opened' | 'submitted';
  attendance?: 'yes' | 'no' | 'partial';
  channel?: Channel;
  payment_status?: GiftStatus;
  label_id?: string;
  search?: string; // Search by family name or email
}

export interface TrackingEventFilter {
  wedding_id: string;
  family_id?: string;
  event_type?: EventType[];
  channel?: Channel;
  date_from?: Date;
  date_to?: Date;
  admin_triggered?: boolean;
}

export interface NotificationFilter {
  wedding_id: string;
  family_id?: string;
  event_type?: EventType;
  channel?: Channel;
  read?: boolean;
  date_from?: Date;
  date_to?: Date;
}
