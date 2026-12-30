export type CommunityRole = "admin" | "community_manager" | "homeowner" | "resident" | "service_provider";
export type AccessStatus = "active" | "disabled";
export type SubCommunity =
  | "Bella Vista Apartments"
  | "Mirabella and Signature Villas"
  | "La Perla Bungalows"
  | "Riviera Townhouses"
  | "Kingswood Park";
export type HomeownerApplicationStatus = "pending" | "approved" | "rejected" | "expired";
export type HomeownerIdOcrStatus = "pending" | "name_found" | "no_name" | "failed";

export type CommunityMemberKind = "self" | "sponsored" | "estate";
export type CommunityMemberRelation = "owner" | "family" | "tenant" | "staff";
export type CommunityMemberStatus = "requested" | "active" | "removal_requested" | "removed" | "orphaned";

export type Profile = {
  id: string;
  display_name: string | null;
  email: string;
  phone: string | null;
  sub_community: SubCommunity | null;
  unit_number: string | null;
  role: CommunityRole;
  access_status: AccessStatus;
  can_manage_community: boolean;
  created_at: string;
  updated_at: string;
};
export type CommunityMember = {
  id: string;
  sponsor_id: string | null;
  kind: CommunityMemberKind;
  relation: CommunityMemberRelation | null;
  full_name: string | null;
  phone: string | null;
  sub_community: SubCommunity | null;
  status: CommunityMemberStatus;
  request_key: string;
  consent_attested_at: string | null;
  privacy_notice_version: string | null;
  note: string | null;
  review_by: string | null;
  created_by: string | null;
  applied_at: string | null;
  applied_by: string | null;
  removal_requested_at: string | null;
  removed_at: string | null;
  removed_by: string | null;
  grace_until: string | null;
  anonymized_at: string | null;
  created_at: string;
  updated_at: string;
};
export type HomeownerApplication = {
  id: string;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  sub_community: SubCommunity | null;
  unit_number: string | null;
  status: HomeownerApplicationStatus;
  reviewed_at: string | null;
  reviewed_by: string | null;
  rejection_reason: string | null;
  auth_user_id: string | null;
  invitation_sent_at: string | null;
  invitation_error: string | null;
  id_required: boolean;
  id_image_path: string | null;
  id_image_mime_type: string | null;
  id_image_size: number | null;
  id_ocr_status: HomeownerIdOcrStatus | null;
  id_ocr_suggested_name: string | null;
  name_confirmed_at: string | null;
  privacy_notice_version: string | null;
  privacy_accepted_at: string | null;
  id_verified_at: string | null;
  id_verified_by: string | null;
  id_delete_after: string | null;
  id_deleted_at: string | null;
  expired_at: string | null;
  anonymized_at: string | null;
  created_at: string;
  updated_at: string;
};
export type WhatsappGroupSection = "estate" | "neighbourhood" | "services" | "committees";
export type WhatsappGroupVisibility = "open" | "by_invitation" | "hidden";

export type WhatsappGroup = {
  id: string;
  name: string;
  purpose: string;
  audience: string | null;
  section: WhatsappGroupSection;
  sub_community: SubCommunity | null;
  invite_link: string | null;
  sort_order: number;
  visibility: WhatsappGroupVisibility;
  needs_approval: boolean;
  /** The community's own announcements group: never a choice, never a removal. */
  is_announcements: boolean;
  whatsapp_jid: string | null;
  synced_at: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
};

export type CommunityGroupRequestStatus = "waiting" | "approved" | "declined" | "invited" | "joined" | "leaving" | "left";

export type CommunityGroupRequest = {
  id: string;
  member_id: string;
  group_id: string;
  status: CommunityGroupRequestStatus;
  requested_by: string | null;
  decided_by: string | null;
  decided_at: string | null;
  invited_at: string | null;
  joined_at: string | null;
  left_at: string | null;
  created_at: string;
  updated_at: string;
};

export type VisitorPass = {
  id: string;
  resident_id: string;
  guest_name: string | null;
  request_key: string;
  valid_from: string;
  valid_until: string;
  token_hash: string;
  revoked_at: string | null;
  created_at: string;
  updated_at: string;
};

export type VisitorPassVerification = {
  status: "valid" | "not_yet_valid" | "expired" | "revoked" | "invalid";
  resident_name: string | null;
  resident_sub_community: SubCommunity | null;
  resident_unit_number: string | null;
  valid_from: string | null;
  valid_until: string | null;
};

export type Database = {
  public: {
    Tables: {
      profiles: {
        Row: Profile;
        Insert: Omit<Profile, "created_at" | "updated_at" | "can_manage_community"> & { can_manage_community?: boolean; created_at?: string; updated_at?: string };
        Update: Partial<Profile>;
        Relationships: [];
      };
      homeowner_applications: {
        Row: HomeownerApplication;
        Insert: Pick<HomeownerApplication, "full_name" | "email" | "phone" | "sub_community" | "unit_number"> & {
          id?: string;
          status?: HomeownerApplicationStatus;
          reviewed_at?: string | null;
          reviewed_by?: string | null;
          rejection_reason?: string | null;
          auth_user_id?: string | null;
          invitation_sent_at?: string | null;
          invitation_error?: string | null;
          id_required?: boolean;
          id_image_path?: string | null;
          id_image_mime_type?: string | null;
          id_image_size?: number | null;
          id_ocr_status?: HomeownerIdOcrStatus | null;
          id_ocr_suggested_name?: string | null;
          name_confirmed_at?: string | null;
          privacy_notice_version?: string | null;
          privacy_accepted_at?: string | null;
          id_verified_at?: string | null;
          id_verified_by?: string | null;
          id_delete_after?: string | null;
          id_deleted_at?: string | null;
          expired_at?: string | null;
          anonymized_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: Partial<HomeownerApplication>;
        Relationships: [];
      };
      homeowner_id_upload_drafts: {
        Row: {
          id: string; email: string; token_hash: string; ip_hash: string; storage_path: string;
          mime_type: string | null; file_size: number | null; ocr_status: HomeownerIdOcrStatus;
          ocr_suggested_name: string | null; processed_at: string | null; consumed_at: string | null;
          expires_at: string; created_at: string; updated_at: string;
        };
        Insert: {
          id?: string; email: string; token_hash: string; ip_hash: string; storage_path: string;
          mime_type?: string | null; file_size?: number | null; ocr_status?: HomeownerIdOcrStatus;
          ocr_suggested_name?: string | null; processed_at?: string | null; consumed_at?: string | null;
          expires_at?: string; created_at?: string; updated_at?: string;
        };
        Update: Partial<Database["public"]["Tables"]["homeowner_id_upload_drafts"]["Row"]>;
        Relationships: [];
      };
      homeowner_id_rate_limits: {
        Row: { id: number; email_hash: string; ip_hash: string; event_type: "upload" | "ocr"; created_at: string };
        Insert: { id?: number; email_hash: string; ip_hash: string; event_type: "upload" | "ocr"; created_at?: string };
        Update: never;
        Relationships: [];
      };
      homeowner_id_access_log: {
        Row: { id: number; application_id: string; manager_id: string | null; accessed_at: string };
        Insert: { id?: number; application_id: string; manager_id: string; accessed_at?: string };
        Update: never;
        Relationships: [];
      };
      community_members: {
        Row: CommunityMember;
        Insert: Pick<CommunityMember, "full_name" | "phone" | "request_key"> & Partial<Omit<CommunityMember, "full_name" | "phone" | "request_key">>;
        Update: Partial<CommunityMember>;
        Relationships: [];
      };
      community_group_requests: {
        Row: CommunityGroupRequest;
        Insert: Pick<CommunityGroupRequest, "member_id" | "group_id" | "status"> & Partial<Omit<CommunityGroupRequest, "member_id" | "group_id" | "status">>;
        Update: Partial<CommunityGroupRequest>;
        Relationships: [];
      };
      whatsapp_groups: {
        Row: WhatsappGroup;
        Insert: Pick<WhatsappGroup, "name" | "purpose"> & Partial<Omit<WhatsappGroup, "name" | "purpose">>;
        Update: Partial<WhatsappGroup>;
        Relationships: [];
      };
      visitor_passes: {
        Row: VisitorPass;
        Insert: Omit<VisitorPass, "id" | "created_at" | "updated_at"> & {
          id?: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: Partial<Pick<VisitorPass, "token_hash" | "revoked_at">>;
        Relationships: [];
      };
      visitor_pass_tokens: {
        Row: { visitor_pass_id: string; encrypted_token: string; created_at: string };
        Insert: { visitor_pass_id: string; encrypted_token: string; created_at?: string };
        Update: never;
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: {
      verify_visitor_pass: {
        Args: { p_token_hash: string };
        Returns: VisitorPassVerification[];
      };
      community_member_add: {
        Args: {
          p_sponsor_id: string | null;
          p_created_by: string;
          p_kind: CommunityMemberKind;
          p_full_name: string;
          p_phone: string;
          p_sub_community: SubCommunity | null;
          p_request_key: string;
          p_privacy_notice_version: string | null;
          p_note: string | null;
          p_review_by: string | null;
          p_relation?: CommunityMemberRelation | null;
        };
        Returns: { member_id: string | null; member_status: CommunityMemberStatus | null; outcome: "added" | "kept" | "duplicate" | "rate_limited" }[];
      };
      community_member_set_groups: {
        Args: { p_member_id: string; p_sponsor_id: string | null; p_group_ids: string[]; p_actor: string; p_approves: boolean };
        Returns: "ok" | "changed";
      };
      community_member_withdraw: {
        Args: { p_member_id: string; p_sponsor_id: string | null };
        Returns: "removed_never_added" | "removed" | "removal_requested" | "changed";
      };
      community_phone_resolve: {
        Args: { p_member_id: string; p_action: "added" | "not_added" | "removed"; p_actor: string | null };
        Returns: "ok" | "changed";
      };
      community_members_settle_all: {
        Args: Record<string, never>;
        Returns: number;
      };
    };
    Enums: {
      community_role: CommunityRole;
      access_status: AccessStatus;
      sub_community: SubCommunity;
      homeowner_application_status: HomeownerApplicationStatus;
      homeowner_id_ocr_status: HomeownerIdOcrStatus;
      community_member_kind: CommunityMemberKind;
      community_member_status: CommunityMemberStatus;
      whatsapp_group_section: WhatsappGroupSection;
      whatsapp_group_visibility: WhatsappGroupVisibility;
    };
    CompositeTypes: Record<string, never>;
  };
};
