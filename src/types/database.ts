// User Roles in the Scheduling System
export type UserRole = "coordinator" | "sse" | "admin";

// Extra responsibilities an Admin gives an SSE
export type SseDuty = "club" | "class";

// Proposal Lifecycle Statuses
export type ProposalStatus = "pending" | "approved" | "rejected" | "cancelled";

// Legacy Booking status for backwards compatibility
export type BookingStatus = "pending" | "approved" | "rejected" | "cancelled";

export type RoomStatus = "active" | "maintenance";

export type ScheduleStatus = "active" | "cancelled";

export type DayOfWeek =
  | "Monday"
  | "Tuesday"
  | "Wednesday"
  | "Thursday"
  | "Friday"
  | "Saturday"
  | "Sunday";

// Standard audit metadata stored across Firestore collections
export interface AuditFields {
  created_at?: string;
  updated_at?: string;
  created_by?: string;
  updated_by?: string;
}

// User Profile (Firestore collection: `profiles`, doc id = Firebase Auth UID)
export interface Profile extends AuditFields {
  id: string;
  email: string;
  full_name: string;
  role: UserRole;
  /** What an SSE may change; none means view only */
  sse_duties?: SseDuty[];
  club_name?: string | null;
  phone_number?: string | null;
  is_active?: boolean;
  /** Set when an Admin gives a temporary password; the next sign-in must choose a new one */
  must_change_password?: boolean;
  created_at: string;
}

/**
 * Someone who forgot their password asked an Admin for a new one
 * (Firestore collection: `password_resets`, doc id = the account's UID).
 * No email is sent: the Admin gives a temporary password in person.
 */
export interface PasswordResetRequest {
  id: string;
  email: string;
  full_name: string;
  role: UserRole;
  club_name?: string | null;
  /** When it was first asked for, and the latest time */
  requested_at: string;
  last_requested_at: string;
  times: number;
}

// Room Details (Firestore collection: `rooms`)
export interface Room extends AuditFields {
  id: string;
  name: string; // e.g. "Room 1", "Theater Room"
  campus: string; // e.g. "U Wisara", "Panchan Tower", "Pyay Campus"
  building: string; // e.g. "Main Wing", "Tower A"
  floor: number;
  capacity: number;
  has_projector: boolean;
  has_ac: boolean;
  has_whiteboard: boolean;
  /** Anything else an Admin typed, e.g. "Sound system" */
  other_facilities?: string[];
  status: RoomStatus;
  notes?: string | null;
}

// Club Activity Proposal submitted by Club Coordinator (Firestore collection: `activity_proposals`)
/** Whether a request's Event Request Form was emailed to the events team */
export type RequestEmailStatus = "sent" | "failed" | "not_set_up";

export interface ActivityProposal extends AuditFields {
  id: string;
  coordinator_id: string;
  coordinator_name: string;
  club_name: string;
  title: string;
  description: string;
  expected_attendees: number;
  campus: string;
  room_id: string;
  room_name: string;
  activity_date: string; // YYYY-MM-DD
  start_time: string; // e.g. "09:00 AM" or "09:00"
  end_time: string; // e.g. "12:00 PM" or "12:00"
  start_minutes?: number; // Normalized minutes from midnight for overlap & range queries
  end_minutes?: number; // Normalized minutes from midnight for overlap & range queries

  // Budget & Supplier Details from Event Request Form
  expected_budget?: string;
  budget_details?: string;
  supplier_name?: string;
  supplier_phone?: string;
  suppliers?: { name: string; phone: string }[];

  // Organizer Contact Details
  organizer_name?: string;
  organizer_role?: string;
  organizer_email?: string;
  organizer_phone?: string;

  // Equipment & Facilities
  additional_requests?: string;
  requested_equipment?: string[];

  // Approval Status & Lifecycle
  status: ProposalStatus;
  is_completed?: boolean; // True if past event date or completed
  rejection_reason?: string | null;
  reviewed_by?: string | null;
  reviewed_at?: string | null;
  cancelled_at?: string | null;
  cancelled_by?: string | null;
  email_status?: RequestEmailStatus;
  email_error?: string | null;
  email_sent_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface RoomBusySlot {
  id: string;
  source: "class_schedule" | "approved_proposal" | "pending_proposal";
  title: string;
  subtitle: string;
  start_time: string;
  end_time: string;
  start_minutes: number;
  end_minutes: number;
}

/** What occupies rooms on one date, as the signed-in user may see it. */
export interface DaySchedule {
  classes: ClassSchedule[];
  proposals: ActivityProposal[];
}

export interface RoomAvailabilityResult {
  room: Room;
  activity_date: string;
  is_available: boolean;
  conflict_reason: string | null;
  busy_slots: RoomBusySlot[];
  pending_slots: RoomBusySlot[];
  alternative_rooms: Room[];
}

// Classroom Timetable Schedule managed by Admin (Firestore collection: `class_schedules`)
export interface ClassSchedule extends AuditFields {
  id: string;
  campus: string;
  room_id: string;
  room_name: string;
  course_code: string;
  course_title: string;
  lecturer_name: string;
  day_of_week: DayOfWeek;
  date?: string; // One-off class on this date (YYYY-MM-DD); weekly when empty
  start_date?: string; // Weekly: first day it may meet
  end_date?: string; // Weekly: last day it may meet
  skipped_dates?: string[]; // Weekly: single dates it does not meet
  replaces_class_ids?: string[]; // One-off: weekly classes it replaces that day
  start_time: string; // e.g. "08:30"
  end_time: string; // e.g. "11:30"
  start_minutes?: number;
  end_minutes?: number;
  batch: string; // e.g. "Batch 24"
  status?: ScheduleStatus;
}

// Legacy Booking interface for backwards compatibility
export interface Booking extends AuditFields {
  id: string;
  room_id: string;
  user_id: string;
  title: string;
  description?: string | null;
  start_time: string;
  end_time: string;
  status: BookingStatus;
  rejection_reason?: string | null;
  reviewed_by?: string | null;
  reviewed_at?: string | null;
  created_at: string;
  updated_at: string;
  room?: Room;
  profile?: Profile;
}

// Immutable Security & Operations Audit Log (Firestore collection: `audit_logs`)
export interface AuditLog {
  id: string;
  collection: "profiles" | "rooms" | "activity_proposals" | "class_schedules";
  document_id: string;
  action: "create" | "update" | "approve" | "reject" | "cancel" | "delete";
  actor_id: string;
  actor_role: UserRole | "system";
  details?: Record<string, unknown>;
  /** Class edits: the class as it was before, so the change can be undone */
  before?: Record<string, unknown>;
  /** The record's updated_at after this change; undo only while it still matches */
  after_updated_at?: string;
  /** Set when this change was undone */
  undone_at?: string;
  undone_by?: string;
  created_at: string;
}
