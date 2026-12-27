export type UserRole = "user" | "manager" | "finance" | "admin" | "superadmin" | "distributor";

export type CampaignStatus =
  | "draft"
  | "submitted"
  | "approved_l1"
  | "approved_l2"
  | "approved_l3"
  | "approved_l4"
  | "approved"
  | "rejected"
  | "ongoing"
  // Menunggu Pusat (Alur Klaim via Pusat, migrasi 088): klaim dikirim cabang,
  // belum diteruskan petugas Pusat ke Finance.
  | "pusat_review"
  | "claim_submitted"
  | "claim_verified"
  | "ready_to_pay"
  | "paid"
  | "completed"
  | "cancelled";

export type PromotionType = "TP" | "CP";

/** Cakupan akun distributor: Cabang (region akun) atau Pusat (semua region). */
export type DistributorScope = "cabang" | "pusat";

// -------------------------------------------------------
// Row shapes (match database columns exactly — no joins)
// -------------------------------------------------------

export type DepartmentRow = {
  id: string;
  name: string;
};

export type UserRow = {
  id: string;
  full_name: string;
  department_id: string | null;
  region_id: string | null;
  distributor_id: string | null;
  distributor_scope: DistributorScope | null;
  role: UserRole;
  is_active: boolean;
  must_change_password: boolean;
  created_at: string;
  updated_at: string;
};

export type BrandRow = {
  id: string;
  name: string;
  code: string;
  is_active: boolean;
  created_at: string;
};

export type RegionRow = {
  id: string;
  name: string;
  is_active: boolean;
  created_at: string;
};

export type ChannelRow = {
  id: string;
  name: string;
  is_active: boolean;
};

export type PromotionCategoryRow = {
  id: string;
  name: string;
  type: PromotionType;
  account_code: string;
  is_active: boolean;
  created_at: string;
};

export type VendorRow = {
  id: string;
  name: string;
  contact: string | null;
  service_category: string | null;
  is_active: boolean;
  created_at: string;
};

export type DistributorRow = {
  id: string;
  name: string;
  contact: string | null;
  parent_distributor_id: string | null;
  is_active: boolean;
  created_at: string;
};

export type DistributorDepotRow = {
  id: string;
  distributor_id: string;
  region_id: string;
  name: string;
  is_active: boolean;
  created_at: string;
};

/** Depo sebuah SKP; SKP tanpa baris = berlaku untuk semua depo. */
export type CampaignDepotRow = {
  campaign_id: string;
  depot_id: string;
};

/**
 * Catatan "Ubah Depo" oleh admin (migrasi 101). Nama depo saat itu, bukan id;
 * daftar kosong = semua depo. Hanya ditulis fungsi change_campaign_depots.
 */
export type CampaignDepotChangeRow = {
  id: string;
  campaign_id: string;
  actor_id: string | null;
  before_names: string[];
  after_names: string[];
  created_at: string;
};

/**
 * Catatan "Ubah Aktivitas" oleh admin (migrasi 106). Nama aktivitas saat itu,
 * bukan id; before_name kosong = aktivitas belum ditentukan. Hanya ditulis
 * fungsi change_campaign_claim_activity.
 */
export type CampaignClaimActivityChangeRow = {
  id: string;
  campaign_id: string;
  actor_id: string | null;
  before_name: string | null;
  after_name: string;
  created_at: string;
};

export type MasterBudgetRow = {
  id: string;
  promotion_category_id: string;
  fiscal_year: number;
  quarter: number;
  total_amount: number;
  created_by: string | null;
  created_at: string;
};

export type BudgetAllocationRow = {
  id: string;
  master_budget_id: string;
  brand_id: string;
  allocated_amount: number;
  fiscal_year: number;
  created_at: string;
};

export type ActionApprovalRow = {
  id: string;
  name: string;
  master_budget_id: string | null;
  brand_id: string | null;
  start_date: string;
  end_date: string;
  target_budget: number;
  created_by: string | null;
  created_at: string;
};

export type ApprovalLevelRow = {
  id: string;
  name: string;
  sequence: number;
  is_active: boolean;
  created_at: string;
};

export type ApproverAssignmentRow = {
  id: string;
  level_id: string;
  user_id: string;
  is_active: boolean;
  created_at: string;
};

export type SkpNumberCounterRow = {
  year: number;
  month: number;
  last_sequence: number;
};

export type CampaignRow = {
  id: string;
  action_approval_id: string | null;
  name: string;
  department_id: string;
  brand_id: string;
  region_id: string;
  channel_id: string | null;
  promotion_category_id: string | null;
  /**
   * Aktivitas Klaim (migrasi 105): harus termasuk pilihan kategorinya; kategori
   * beraktivitas tunggal diisi database. Null = belum dipilih / kategori tanpa aktivitas.
   */
  claim_activity_id: string | null;
  vendor_id: string | null;
  distributor_id: string | null;
  store_id: string | null;
  objective: string | null;
  mechanism: string;
  avg_sales_3months: number;
  sales_projection: number;
  requested_budget: number;
  actual_spent: number;
  status: CampaignStatus;
  created_by: string;
  start_date: string | null;
  end_date: string | null;
  submitted_at: string | null;
  skp_number: string | null;
  aa_reference_number: string | null;
  claim_amount: number | null;
  claim_submitted_at: string | null;
  claim_submitted_by: string | null;
  /** Status sebelum dikirim ke Pusat (migrasi 089) — dipulihkan saat dikembalikan / ditarik. */
  pre_pusat_status: CampaignStatus | null;
  /** Catatan pengembalian terakhir dari Pusat; dikosongkan saat dikirim ulang. */
  pusat_return_note: string | null;
  /** Baris realisasi yang memuat invoice siklus klaim berjalan (migrasi 090). */
  claim_invoice_realization_id: string | null;
  /**
   * Awal siklus klaim berjalan (migrasi 095): saat SKP terakhir ditandai
   * Dibayar. Realisasi yang dibuat sesudahnya milik siklus berjalan.
   */
  claim_cycle_started_at: string | null;
  paid_at: string | null;
  paid_note: string | null;
  /** SKP induk nasional (migrasi 074): tanpa distributor, region National. */
  is_national: boolean;
  /** Klaim turunan SKP nasional (migrasi 075): SKP induk; null untuk SKP biasa & induk. */
  parent_campaign_id: string | null;
  /** Pemilik klaim turunan — satu-satunya akun distributor yang boleh mengerjakannya. */
  claim_owner_id: string | null;
  /** Nomor urut klaim turunan per induk (akhiran -K01, -K02, …). */
  child_seq: number | null;
  /** Batas klaim SKP induk nasional (migrasi 080) — pengingat, bukan pemblokir. */
  claim_deadline: string | null;
  /** Terisi = SKP induk nasional sudah ditutup admin: tidak menerima klaim turunan baru. */
  national_closed_at: string | null;
  national_closed_by: string | null;
  /** No surat (migrasi 035); hanya di SKP biasa/induk, selalu null di turunan. */
  reference_number?: string | null;
  updated_at: string;
  created_at: string;
};

export type CampaignFileRow = {
  id: string;
  campaign_id: string;
  file_name: string;
  file_url: string;
  file_type: string;
  file_size: number;
  uploaded_by: string;
  uploaded_at: string;
  // Terisi = dokumen klaim (referensi claim_document_types); NULL = lampiran SKP biasa.
  document_type_id: string | null;
};

export type ApprovalAction = "submitted" | "approved_l1" | "approved_l2" | "approved_l3" | "approved_l4" | "approved" | "rejected";

export type ApprovalHistoryRow = {
  id: string;
  campaign_id: string;
  actor_id: string;
  role: UserRole;
  action: ApprovalAction;
  signature_text: string | null;
  signature_image: string | null;
  comment: string | null;
  created_at: string;
};

export type RealizationRow = {
  id: string;
  campaign_id: string;
  invoice_number: string;
  amount: number;
  realization_date: string;
  created_by: string | null;
  created_at: string;
};

export type DistributorReceiptRow = {
  id: string;
  campaign_id: string;
  received_by: string;
  received_at: string;
  notes: string | null;
  created_at: string;
};

export type ClaimDocumentTypeRow = {
  id: string;
  name: string;
  sort_order: number;
  /** Petugas Pusat boleh melengkapi dokumen cabang ini (migrasi 110). */
  pusat_can_complete: boolean;
  created_at: string;
};

// Penunjukan pengunggah khusus sebuah jenis dokumen klaim (migrasi 082).
export type ClaimDocumentTypeUploaderRow = {
  id: string;
  document_type_id: string;
  user_id: string;
  created_by: string | null;
  created_at: string;
};

export type ClaimRequirementRow = {
  id: string;
  promotion_category_id: string;
  document_type_id: string;
  created_at: string;
};

// Aktivitas klaim (migrasi 104): menentukan daftar dokumen klaim sebuah SKP.
export type ClaimActivityRow = {
  id: string;
  name: string;
  sort_order: number;
  is_active: boolean;
  created_at: string;
};

export type ClaimActivityCategoryRow = {
  id: string;
  promotion_category_id: string;
  claim_activity_id: string;
  created_at: string;
};

export type ClaimActivityDocumentRow = {
  id: string;
  claim_activity_id: string;
  document_type_id: string;
  /** true = wajib, false = opsional. */
  is_required: boolean;
  created_at: string;
};

export type DistributorClaimChecklistRow = {
  id: string;
  campaign_id: string;
  // Fase 8 (multi-user distributor): satu baris per SKP + jenis dokumen;
  // kolom ini = akun yang terakhir mengubah, bukan pemilik checklist.
  distributor_id: string;
  document_type_id: string;
  is_fulfilled: boolean;
  updated_at: string;
};

export type ClaimEventAction =
  | "submitted"
  | "cancelled"
  | "claim_verified"
  | "ready_to_pay"
  | "item_accepted"
  | "item_revision_requested"
  | "holder_transferred"
  // Klaim turunan SKP nasional dibatalkan pemilik/admin (migrasi 076).
  | "child_cancelled"
  // Kepemilikan klaim turunan dialihkan admin (migrasi 081); pemilik
  // lama/baru di from_user_id/to_user_id.
  | "owner_transferred"
  // Cabang mengirim klaim ke Pusat (Alur Klaim via Pusat, migrasi 089).
  | "sent_to_pusat"
  // Petugas Pusat meneruskan klaim ke Finance (migrasi 090); claim_amount =
  // Nilai Invoice, note = No. dan Tanggal Invoice.
  | "forwarded_to_finance"
  // Petugas Pusat mengembalikan klaim ke cabang (migrasi 091); note = catatan Pusat.
  | "returned_to_cabang"
  // Klaim ditarik kembali oleh pengirimnya (migrasi 091); note = tahap asal.
  | "withdrawn"
  // Petugas Pusat memperbaiki invoice yang diminta revisi (migrasi 093);
  // claim_amount = Nilai Invoice baru, note = nilai lama → baru.
  | "invoice_updated";

export type NotificationRow = {
  id: string;
  /** Penerima. */
  user_id: string;
  campaign_id: string | null;
  type: string;
  title: string;
  body: string;
  actor_id: string | null;
  created_at: string;
  read_at: string | null;
};

export type ClaimEventRow = {
  id: string;
  campaign_id: string;
  actor_id: string | null;
  action: ClaimEventAction;
  // Nominal klaim pada saat 'submitted'; selalu null untuk 'cancelled' —
  // riwayat nominal per pengajuan, karena campaigns.claim_amount dikosongkan
  // saat dibatalkan.
  claim_amount: number | null;
  // Catatan finance untuk 'item_accepted'/'item_revision_requested' (wajib
  // saat revisi, opsional saat accept); null untuk aksi lain.
  note: string | null;
  // Nama item yang diverifikasi ("Nominal Klaim" atau nama dokumen),
  // didenormalisasi agar riwayat tetap terbaca meski item dihapus.
  item_label: string | null;
  // Pemegang klaim lama/baru untuk 'holder_transferred' (Fase 10, migrasi
  // 073); null untuk aksi lain.
  from_user_id: string | null;
  to_user_id: string | null;
  created_at: string;
};

// -------------------------------------------------------
// Verifikasi klaim per item (Phase 2)
// -------------------------------------------------------

export type ClaimItemType = "document" | "amount";
export type ClaimItemStatus = "pending" | "accepted" | "revision_requested";

export type ClaimItemVerificationRow = {
  id: string;
  campaign_id: string;
  item_type: ClaimItemType;
  // NULL hanya untuk item_type = 'amount'.
  document_type_id: string | null;
  // Sifat dokumen saat klaim sampai ke Finance (migrasi 107). Item nominal: true.
  is_required: boolean;
  // Pernah diminta revisi pada siklus ini; diisi trigger (migrasi 108).
  revision_requested_before: boolean;
  status: ClaimItemStatus;
  note: string | null;
  actor_id: string | null;
  decided_at: string | null;
  created_at: string;
  updated_at: string;
};

export type PosmCategory =
  | "Poster"
  | "Wobbler"
  | "Shelf Talker"
  | "Hanger"
  | "Banner"
  | "Sticker"
  | "Lainnya";
export type PosmUnit = "pcs" | "lembar" | "roll" | "set";

export type PosmItemRow = {
  id: string;
  code: string;
  name: string;
  brand_id: string | null;
  category: PosmCategory;
  unit: PosmUnit;
  min_stock: number | null;
  photo_path: string | null;
  is_active: boolean;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

export type GimmickCategory =
  | "Payung"
  | "Tas"
  | "Botol/Gelas"
  | "Mainan"
  | "Pakaian"
  | "Alat Tulis"
  | "Lainnya";
export type GimmickUnit = "pcs" | "set";

export type GimmickItemRow = {
  id: string;
  code: string;
  name: string;
  brand_id: string | null;
  category: GimmickCategory;
  unit: GimmickUnit;
  pcs_per_carton: number | null;
  unit_cost: number;
  suggested_price: number | null;
  min_stock: number | null;
  program: string | null;
  photo_path: string | null;
  is_active: boolean;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

export type PosmMovementType = "opening" | "in" | "out" | "adjustment";

export type GimmickDestination = "region_distributor" | "event" | "internal" | "other";

export type GimmickMovementRow = {
  id: string;
  item_id: string;
  movement_date: string;
  type: PosmMovementType;
  quantity: number;
  unit_cost_snapshot: number;
  destination: GimmickDestination | null;
  region_id: string | null;
  distributor_id: string | null;
  campaign_id: string | null;
  recipient_name: string | null;
  photo_path: string | null;
  notes: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

export type GimmickStockBalanceRow = {
  item_id: string;
  balance: number;
  last_movement_date: string | null;
  movement_count_all: number;
  stock_value: number;
};

export type PosmMovementRow = {
  id: string;
  item_id: string;
  movement_date: string;
  type: PosmMovementType;
  quantity: number;
  region_id: string | null;
  distributor_id: string | null;
  campaign_id: string | null;
  notes: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

export type PosmStockBalanceRow = {
  item_id: string;
  balance: number;
  last_movement_date: string | null;
  movement_count_all: number;
};

// Master jenis asset (migrasi 061), menggantikan daftar tetap.
export type AssetTypeRow = {
  id: string;
  name: string;
  is_active: boolean;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};
export type AssetCondition = "Baik" | "Rusak Ringan" | "Rusak Berat" | "Hilang" | "Dihapusbukukan";
export type AssetDestination = "warehouse" | "placed";

export type MarketingAssetRow = {
  id: string;
  code: string;
  name: string;
  asset_type_id: string;
  brand_id: string | null;
  serial_number: string | null;
  acquisition_date: string;
  acquisition_value: number;
  photo_path: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

export type AssetPlacementRow = {
  id: string;
  asset_id: string;
  event_date: string;
  destination: AssetDestination;
  region_id: string | null;
  distributor_id: string | null;
  store_name: string | null;
  store_address: string | null;
  pic_name: string | null;
  condition: AssetCondition;
  notes: string | null;
  photo_path: string | null;
  /** Catatan pertama yang dibuat saat asset didaftarkan (migrasi 047). */
  is_registration: boolean;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

/** Catatan penempatan terakhir per asset (view asset_current_status). */
export type AssetCurrentStatusRow = {
  asset_id: string;
  placement_id: string;
  event_date: string;
  destination: AssetDestination;
  region_id: string | null;
  distributor_id: string | null;
  store_name: string | null;
  condition: AssetCondition;
  placement_count_all: number;
};

export type EventType =
  | "Senam/Olahraga"
  | "Perayaan"
  | "Bazaar"
  | "Lomba/Run"
  | "Aktivitas Outlet MT"
  | "School to School"
  | "Launching Produk Baru"
  | "Local Region Event"
  | "Lainnya";
export type EventStatus = "rencana" | "terlaksana" | "batal";

export type EventRow = {
  id: string;
  name: string;
  event_type: EventType;
  start_date: string;
  end_date: string;
  /** Diturunkan database dari start_date (kolom generated). */
  fiscal_year: number;
  quarter: number;
  region_id: string;
  location: string;
  distributor_id: string | null;
  pic_name: string;
  target_participants: number;
  target_sales: number;
  status: EventStatus;
  actual_participants: number | null;
  actual_sales: number | null;
  cancel_reason: string | null;
  notes: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

/** Biaya event (1:1 dengan events) — tidak pernah boleh dibaca distributor. */
export type EventCostRow = {
  event_id: string;
  planned_budget: number;
  actual_budget: number | null;
  planned_sample_budget: number;
  vendor_id: string | null;
  created_at: string;
  updated_at: string;
};

/** Tautan event ↔ brand; lepas tautan = soft delete. */
export type EventBrandRow = {
  id: string;
  event_id: string;
  brand_id: string;
  created_by: string | null;
  created_at: string;
  deleted_at: string | null;
};

/**
 * Tautan event ↔ SKP. campaign_id null jika SKP dihapus permanen;
 * skp_number/campaign_name = snapshot saat ditautkan.
 */
export type EventCampaignRow = {
  id: string;
  event_id: string;
  campaign_id: string | null;
  skp_number: string | null;
  campaign_name: string | null;
  created_by: string | null;
  created_at: string;
  deleted_at: string | null;
};

/** Baris rincian sampling event (tanpa nilai Rp); hapus = soft delete. */
export type EventSamplingRow = {
  id: string;
  event_id: string;
  product_name: string;
  quantity: number;
  unit: string;
  sort_order: number;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

/** Nilai Rp baris sampling (1:1) — tidak pernah boleh dibaca distributor. */
export type EventSamplingCostRow = {
  sampling_id: string;
  event_id: string;
  value: number;
  created_at: string;
  updated_at: string;
};

/** Foto dokumentasi event (maks. 10 aktif per event, migrasi 060). */
export type EventPhotoRow = {
  id: string;
  event_id: string;
  path: string;
  uploaded_by: string | null;
  created_at: string;
  deleted_at: string | null;
};

export type PosmAuditAction = "insert" | "update" | "soft_delete";

export type PosmAuditLogRow = {
  id: string;
  table_name: string;
  record_id: string;
  action: PosmAuditAction;
  old_data: Record<string, unknown> | null;
  new_data: Record<string, unknown> | null;
  changed_by: string | null;
  changed_at: string;
};

// Convenience aliases
export type Department = DepartmentRow;
export type UserProfile = UserRow;

// -------------------------------------------------------
// Supabase Database generic
// -------------------------------------------------------
export type Database = {
  public: {
    Tables: {
      departments: {
        Row: DepartmentRow;
        Insert: Omit<DepartmentRow, "id"> & { id?: string };
        Update: Partial<DepartmentRow>;
        Relationships: [];
      };
      users: {
        Row: UserRow;
        Insert: {
          id: string;
          full_name: string;
          department_id?: string | null;
          region_id?: string | null;
          distributor_id?: string | null;
          distributor_scope?: DistributorScope | null;
          role?: UserRole;
          is_active?: boolean;
          must_change_password?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          full_name?: string;
          department_id?: string | null;
          region_id?: string | null;
          distributor_id?: string | null;
          distributor_scope?: DistributorScope | null;
          role?: UserRole;
          is_active?: boolean;
          must_change_password?: boolean;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: "users_department_id_fkey";
            columns: ["department_id"];
            isOneToOne: false;
            referencedRelation: "departments";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "users_distributor_id_fkey";
            columns: ["distributor_id"];
            isOneToOne: false;
            referencedRelation: "distributors";
            referencedColumns: ["id"];
          }
        ];
      };
      brands: {
        Row: BrandRow;
        Insert: { id?: string; name: string; code: string; is_active?: boolean; created_at?: string };
        Update: Partial<Omit<BrandRow, "id" | "created_at">>;
        Relationships: [];
      };
      regions: {
        Row: RegionRow;
        Insert: { id?: string; name: string; is_active?: boolean; created_at?: string };
        Update: Partial<Omit<RegionRow, "id" | "created_at">>;
        Relationships: [];
      };
      channels: {
        Row: ChannelRow;
        Insert: { id?: string; name: string; is_active?: boolean };
        Update: Partial<Omit<ChannelRow, "id">>;
        Relationships: [];
      };
      promotion_categories: {
        Row: PromotionCategoryRow;
        Insert: { id?: string; name: string; type: PromotionType; account_code: string; is_active?: boolean; created_at?: string };
        Update: Partial<Omit<PromotionCategoryRow, "id" | "created_at">>;
        Relationships: [];
      };
      vendors: {
        Row: VendorRow;
        Insert: { id?: string; name: string; contact?: string | null; service_category?: string | null; is_active?: boolean; created_at?: string };
        Update: Partial<Omit<VendorRow, "id" | "created_at">>;
        Relationships: [];
      };
      distributors: {
        Row: DistributorRow;
        Insert: {
          id?: string;
          name: string;
          contact?: string | null;
          parent_distributor_id?: string | null;
          is_active?: boolean;
          created_at?: string;
        };
        Update: Partial<Omit<DistributorRow, "id" | "created_at">>;
        Relationships: [];
      };
      distributor_depots: {
        Row: DistributorDepotRow;
        Insert: {
          id?: string;
          distributor_id: string;
          region_id: string;
          name: string;
          is_active?: boolean;
          created_at?: string;
        };
        Update: Partial<Pick<DistributorDepotRow, "name" | "is_active">>;
        Relationships: [
          {
            foreignKeyName: "distributor_depots_distributor_id_fkey";
            columns: ["distributor_id"];
            isOneToOne: false;
            referencedRelation: "distributors";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "distributor_depots_region_id_fkey";
            columns: ["region_id"];
            isOneToOne: false;
            referencedRelation: "regions";
            referencedColumns: ["id"];
          }
        ];
      };
      master_budgets: {
        Row: MasterBudgetRow;
        Insert: Omit<MasterBudgetRow, "id" | "created_at"> & { id?: string; created_at?: string };
        Update: Partial<Omit<MasterBudgetRow, "id" | "created_at">>;
        Relationships: [
          {
            foreignKeyName: "master_budgets_promotion_category_id_fkey";
            columns: ["promotion_category_id"];
            isOneToOne: false;
            referencedRelation: "promotion_categories";
            referencedColumns: ["id"];
          }
        ];
      };
      budget_allocations: {
        Row: BudgetAllocationRow;
        Insert: Omit<BudgetAllocationRow, "id" | "created_at"> & { id?: string; created_at?: string };
        Update: Partial<Omit<BudgetAllocationRow, "id" | "created_at">>;
        Relationships: [
          {
            foreignKeyName: "budget_allocations_master_budget_id_fkey";
            columns: ["master_budget_id"];
            isOneToOne: false;
            referencedRelation: "master_budgets";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "budget_allocations_brand_id_fkey";
            columns: ["brand_id"];
            isOneToOne: false;
            referencedRelation: "brands";
            referencedColumns: ["id"];
          },
        ];
      };
      action_approvals: {
        Row: ActionApprovalRow;
        Insert: Omit<ActionApprovalRow, "id" | "created_at"> & { id?: string; created_at?: string };
        Update: Partial<Omit<ActionApprovalRow, "id" | "created_at">>;
        Relationships: [
          {
            foreignKeyName: "programs_master_budget_id_fkey";
            columns: ["master_budget_id"];
            isOneToOne: false;
            referencedRelation: "master_budgets";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "programs_brand_id_fkey";
            columns: ["brand_id"];
            isOneToOne: false;
            referencedRelation: "brands";
            referencedColumns: ["id"];
          }
        ];
      };
      campaigns: {
        Row: CampaignRow;
        Insert: Omit<CampaignRow, "id" | "created_at" | "updated_at" | "actual_spent" | "submitted_at" | "skp_number" | "aa_reference_number" | "claim_amount" | "claim_submitted_at" | "claim_submitted_by" | "pre_pusat_status" | "pusat_return_note" | "claim_invoice_realization_id" | "claim_cycle_started_at" | "paid_at" | "paid_note" | "is_national" | "parent_campaign_id" | "claim_owner_id" | "child_seq" | "claim_deadline" | "national_closed_at" | "national_closed_by" | "claim_activity_id"> & {
          id?: string;
          claim_activity_id?: string | null;
          claim_deadline?: string | null;
          national_closed_at?: string | null;
          national_closed_by?: string | null;
          is_national?: boolean;
          parent_campaign_id?: string | null;
          claim_owner_id?: string | null;
          child_seq?: number | null;
          created_at?: string;
          updated_at?: string;
          actual_spent?: number;
          submitted_at?: string | null;
          skp_number?: string | null;
          aa_reference_number?: string | null;
          claim_amount?: number | null;
          claim_submitted_at?: string | null;
          claim_submitted_by?: string | null;
          pre_pusat_status?: CampaignStatus | null;
          pusat_return_note?: string | null;
          claim_invoice_realization_id?: string | null;
          claim_cycle_started_at?: string | null;
          paid_at?: string | null;
          paid_note?: string | null;
          mechanism?: string;
          sales_projection?: number;
        };
        Update: Partial<Omit<CampaignRow, "id" | "created_at">>;
        Relationships: [
          {
            foreignKeyName: "campaigns_action_approval_id_fkey";
            columns: ["action_approval_id"];
            isOneToOne: false;
            referencedRelation: "action_approvals";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "campaigns_department_id_fkey";
            columns: ["department_id"];
            isOneToOne: false;
            referencedRelation: "departments";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "campaigns_brand_id_fkey";
            columns: ["brand_id"];
            isOneToOne: false;
            referencedRelation: "brands";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "campaigns_region_id_fkey";
            columns: ["region_id"];
            isOneToOne: false;
            referencedRelation: "regions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "campaigns_channel_id_fkey";
            columns: ["channel_id"];
            isOneToOne: false;
            referencedRelation: "channels";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "campaigns_promotion_category_id_fkey";
            columns: ["promotion_category_id"];
            isOneToOne: false;
            referencedRelation: "promotion_categories";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "campaigns_claim_activity_id_fkey";
            columns: ["claim_activity_id"];
            isOneToOne: false;
            referencedRelation: "claim_activities";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "campaigns_vendor_id_fkey";
            columns: ["vendor_id"];
            isOneToOne: false;
            referencedRelation: "vendors";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "campaigns_distributor_id_fkey";
            columns: ["distributor_id"];
            isOneToOne: false;
            referencedRelation: "distributors";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "campaigns_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          }
        ];
      };
      campaign_files: {
        Row: CampaignFileRow;
        Insert: Omit<CampaignFileRow, "id" | "uploaded_at"> & { id?: string; uploaded_at?: string };
        Update: Partial<Omit<CampaignFileRow, "id" | "uploaded_at">>;
        Relationships: [
          {
            foreignKeyName: "campaign_files_campaign_id_fkey";
            columns: ["campaign_id"];
            isOneToOne: false;
            referencedRelation: "campaigns";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "campaign_files_document_type_id_fkey";
            columns: ["document_type_id"];
            isOneToOne: false;
            referencedRelation: "claim_document_types";
            referencedColumns: ["id"];
          }
        ];
      };
      campaign_depots: {
        Row: CampaignDepotRow;
        Insert: CampaignDepotRow;
        Update: never;
        Relationships: [
          {
            foreignKeyName: "campaign_depots_campaign_id_fkey";
            columns: ["campaign_id"];
            isOneToOne: false;
            referencedRelation: "campaigns";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "campaign_depots_depot_id_fkey";
            columns: ["depot_id"];
            isOneToOne: false;
            referencedRelation: "distributor_depots";
            referencedColumns: ["id"];
          }
        ];
      };
      campaign_depot_changes: {
        Row: CampaignDepotChangeRow;
        Insert: never;
        Update: never;
        Relationships: [
          {
            foreignKeyName: "campaign_depot_changes_campaign_id_fkey";
            columns: ["campaign_id"];
            isOneToOne: false;
            referencedRelation: "campaigns";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "campaign_depot_changes_actor_id_fkey";
            columns: ["actor_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          }
        ];
      };
      campaign_claim_activity_changes: {
        Row: CampaignClaimActivityChangeRow;
        Insert: never;
        Update: never;
        Relationships: [
          {
            foreignKeyName: "campaign_claim_activity_changes_campaign_id_fkey";
            columns: ["campaign_id"];
            isOneToOne: false;
            referencedRelation: "campaigns";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "campaign_claim_activity_changes_actor_id_fkey";
            columns: ["actor_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          }
        ];
      };
      approval_history: {
        Row: ApprovalHistoryRow;
        Insert: Omit<ApprovalHistoryRow, "id" | "created_at" | "signature_text" | "signature_image"> & { id?: string; created_at?: string; signature_text?: string | null; signature_image?: string | null };
        Update: never;
        Relationships: [
          {
            foreignKeyName: "approval_history_campaign_id_fkey";
            columns: ["campaign_id"];
            isOneToOne: false;
            referencedRelation: "campaigns";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "approval_history_actor_id_fkey";
            columns: ["actor_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          }
        ];
      };
      realizations: {
        Row: RealizationRow;
        Insert: Omit<RealizationRow, "id" | "created_at"> & { id?: string; created_at?: string };
        Update: Partial<Omit<RealizationRow, "id" | "created_at">>;
        Relationships: [
          {
            foreignKeyName: "realizations_campaign_id_fkey";
            columns: ["campaign_id"];
            isOneToOne: false;
            referencedRelation: "campaigns";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "realizations_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          }
        ];
      };
      distributor_receipts: {
        Row: DistributorReceiptRow;
        Insert: Omit<DistributorReceiptRow, "id" | "created_at" | "received_at"> & {
          id?: string;
          received_at?: string;
          created_at?: string;
        };
        Update: Partial<Omit<DistributorReceiptRow, "id" | "created_at">>;
        Relationships: [
          {
            foreignKeyName: "distributor_receipts_campaign_id_fkey";
            columns: ["campaign_id"];
            isOneToOne: false;
            referencedRelation: "campaigns";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "distributor_receipts_received_by_fkey";
            columns: ["received_by"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          }
        ];
      };
      approval_levels: {
        Row: ApprovalLevelRow;
        Insert: { id?: string; name: string; sequence: number; is_active?: boolean; created_at?: string };
        Update: Partial<Omit<ApprovalLevelRow, "id" | "created_at">>;
        Relationships: [];
      };
      approver_assignments: {
        Row: ApproverAssignmentRow;
        Insert: { id?: string; level_id: string; user_id: string; is_active?: boolean; created_at?: string };
        Update: Partial<Omit<ApproverAssignmentRow, "id" | "created_at">>;
        Relationships: [
          {
            foreignKeyName: "approver_assignments_level_id_fkey";
            columns: ["level_id"];
            isOneToOne: false;
            referencedRelation: "approval_levels";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "approver_assignments_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          }
        ];
      };
      skp_number_counters: {
        Row: SkpNumberCounterRow;
        Insert: { year: number; month: number; last_sequence?: number };
        Update: { last_sequence?: number };
        Relationships: [];
      };
      claim_document_types: {
        Row: ClaimDocumentTypeRow;
        Insert: {
          id?: string;
          name: string;
          sort_order: number;
          pusat_can_complete?: boolean;
          created_at?: string;
        };
        Update: Partial<Omit<ClaimDocumentTypeRow, "id" | "created_at">>;
        Relationships: [];
      };
      claim_document_type_uploaders: {
        Row: ClaimDocumentTypeUploaderRow;
        Insert: {
          id?: string;
          document_type_id: string;
          user_id: string;
          created_by?: string | null;
          created_at?: string;
        };
        Update: never;
        Relationships: [
          {
            foreignKeyName: "claim_document_type_uploaders_document_type_id_fkey";
            columns: ["document_type_id"];
            isOneToOne: false;
            referencedRelation: "claim_document_types";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "claim_document_type_uploaders_user_id_fkey";
            columns: ["user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "claim_document_type_uploaders_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          }
        ];
      };
      claim_requirements: {
        Row: ClaimRequirementRow;
        Insert: { id?: string; promotion_category_id: string; document_type_id: string; created_at?: string };
        Update: never;
        Relationships: [
          {
            foreignKeyName: "claim_requirements_promotion_category_id_fkey";
            columns: ["promotion_category_id"];
            isOneToOne: false;
            referencedRelation: "promotion_categories";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "claim_requirements_document_type_id_fkey";
            columns: ["document_type_id"];
            isOneToOne: false;
            referencedRelation: "claim_document_types";
            referencedColumns: ["id"];
          }
        ];
      };
      claim_activities: {
        Row: ClaimActivityRow;
        Insert: { id?: string; name: string; sort_order: number; is_active?: boolean; created_at?: string };
        Update: Partial<Omit<ClaimActivityRow, "id" | "created_at">>;
        Relationships: [];
      };
      claim_activity_categories: {
        Row: ClaimActivityCategoryRow;
        Insert: { id?: string; promotion_category_id: string; claim_activity_id: string; created_at?: string };
        Update: never;
        Relationships: [
          {
            foreignKeyName: "claim_activity_categories_promotion_category_id_fkey";
            columns: ["promotion_category_id"];
            isOneToOne: false;
            referencedRelation: "promotion_categories";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "claim_activity_categories_claim_activity_id_fkey";
            columns: ["claim_activity_id"];
            isOneToOne: false;
            referencedRelation: "claim_activities";
            referencedColumns: ["id"];
          }
        ];
      };
      claim_activity_documents: {
        Row: ClaimActivityDocumentRow;
        Insert: { id?: string; claim_activity_id: string; document_type_id: string; is_required?: boolean; created_at?: string };
        Update: Partial<Pick<ClaimActivityDocumentRow, "is_required">>;
        Relationships: [
          {
            foreignKeyName: "claim_activity_documents_claim_activity_id_fkey";
            columns: ["claim_activity_id"];
            isOneToOne: false;
            referencedRelation: "claim_activities";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "claim_activity_documents_document_type_id_fkey";
            columns: ["document_type_id"];
            isOneToOne: false;
            referencedRelation: "claim_document_types";
            referencedColumns: ["id"];
          }
        ];
      };
      distributor_claim_checklists: {
        Row: DistributorClaimChecklistRow;
        Insert: {
          id?: string;
          campaign_id: string;
          distributor_id: string;
          document_type_id: string;
          is_fulfilled?: boolean;
          updated_at?: string;
        };
        Update: { is_fulfilled?: boolean; distributor_id?: string; updated_at?: string };
        Relationships: [
          {
            foreignKeyName: "distributor_claim_checklists_campaign_id_fkey";
            columns: ["campaign_id"];
            isOneToOne: false;
            referencedRelation: "campaigns";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "distributor_claim_checklists_distributor_id_fkey";
            columns: ["distributor_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "distributor_claim_checklists_document_type_id_fkey";
            columns: ["document_type_id"];
            isOneToOne: false;
            referencedRelation: "claim_document_types";
            referencedColumns: ["id"];
          }
        ];
      };
      notifications: {
        Row: NotificationRow;
        Insert: Omit<NotificationRow, "id" | "created_at" | "read_at" | "campaign_id" | "actor_id"> & {
          id?: string;
          created_at?: string;
          read_at?: string | null;
          campaign_id?: string | null;
          actor_id?: string | null;
        };
        Update: { read_at?: string | null };
        Relationships: [
          {
            foreignKeyName: "notifications_campaign_id_fkey";
            columns: ["campaign_id"];
            isOneToOne: false;
            referencedRelation: "campaigns";
            referencedColumns: ["id"];
          }
        ];
      };
      claim_events: {
        Row: ClaimEventRow;
        Insert: Omit<
          ClaimEventRow,
          "id" | "created_at" | "note" | "item_label" | "from_user_id" | "to_user_id"
        > & {
          id?: string;
          created_at?: string;
          note?: string | null;
          item_label?: string | null;
          from_user_id?: string | null;
          to_user_id?: string | null;
        };
        Update: never;
        Relationships: [
          {
            foreignKeyName: "claim_events_campaign_id_fkey";
            columns: ["campaign_id"];
            isOneToOne: false;
            referencedRelation: "campaigns";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "claim_events_actor_id_fkey";
            columns: ["actor_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "claim_events_from_user_id_fkey";
            columns: ["from_user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "claim_events_to_user_id_fkey";
            columns: ["to_user_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          }
        ];
      };
      claim_item_verifications: {
        Row: ClaimItemVerificationRow;
        Insert: Omit<
          ClaimItemVerificationRow,
          "id" | "created_at" | "updated_at" | "note" | "actor_id" | "decided_at" | "is_required" | "revision_requested_before"
        > & {
          id?: string;
          is_required?: boolean;
          created_at?: string;
          updated_at?: string;
          note?: string | null;
          actor_id?: string | null;
          decided_at?: string | null;
        };
        Update: Partial<
          Pick<ClaimItemVerificationRow, "status" | "note" | "actor_id" | "decided_at" | "updated_at">
        >;
        Relationships: [
          {
            foreignKeyName: "claim_item_verifications_campaign_id_fkey";
            columns: ["campaign_id"];
            isOneToOne: false;
            referencedRelation: "campaigns";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "claim_item_verifications_document_type_id_fkey";
            columns: ["document_type_id"];
            isOneToOne: false;
            referencedRelation: "claim_document_types";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "claim_item_verifications_actor_id_fkey";
            columns: ["actor_id"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          }
        ];
      };
      posm_items: {
        Row: PosmItemRow;
        Insert: {
          id?: string;
          code: string;
          name: string;
          brand_id?: string | null;
          category: PosmCategory;
          unit: PosmUnit;
          min_stock?: number | null;
          photo_path?: string | null;
          is_active?: boolean;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
          deleted_at?: string | null;
        };
        Update: Partial<Omit<PosmItemRow, "id" | "created_at" | "created_by">>;
        Relationships: [
          {
            foreignKeyName: "posm_items_brand_id_fkey";
            columns: ["brand_id"];
            isOneToOne: false;
            referencedRelation: "brands";
            referencedColumns: ["id"];
          }
        ];
      };
      gimmick_items: {
        Row: GimmickItemRow;
        Insert: {
          id?: string;
          code: string;
          name: string;
          brand_id?: string | null;
          category: GimmickCategory;
          unit: GimmickUnit;
          pcs_per_carton?: number | null;
          unit_cost: number;
          suggested_price?: number | null;
          min_stock?: number | null;
          program?: string | null;
          photo_path?: string | null;
          is_active?: boolean;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
          deleted_at?: string | null;
        };
        Update: Partial<Omit<GimmickItemRow, "id" | "created_at" | "created_by">>;
        Relationships: [
          {
            foreignKeyName: "gimmick_items_brand_id_fkey";
            columns: ["brand_id"];
            isOneToOne: false;
            referencedRelation: "brands";
            referencedColumns: ["id"];
          }
        ];
      };
      gimmick_movements: {
        Row: GimmickMovementRow;
        Insert: {
          id?: string;
          item_id: string;
          movement_date: string;
          type: PosmMovementType;
          quantity: number;
          // Diisi trigger dari harga master; nilai dari klien diabaikan.
          unit_cost_snapshot?: number;
          destination?: GimmickDestination | null;
          region_id?: string | null;
          distributor_id?: string | null;
          campaign_id?: string | null;
          recipient_name?: string | null;
          photo_path?: string | null;
          notes?: string | null;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
          deleted_at?: string | null;
        };
        Update: Partial<Omit<GimmickMovementRow, "id" | "unit_cost_snapshot" | "created_at" | "created_by">>;
        Relationships: [
          {
            foreignKeyName: "gimmick_movements_item_id_fkey";
            columns: ["item_id"];
            isOneToOne: false;
            referencedRelation: "gimmick_items";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "gimmick_movements_region_id_fkey";
            columns: ["region_id"];
            isOneToOne: false;
            referencedRelation: "regions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "gimmick_movements_distributor_id_fkey";
            columns: ["distributor_id"];
            isOneToOne: false;
            referencedRelation: "distributors";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "gimmick_movements_campaign_id_fkey";
            columns: ["campaign_id"];
            isOneToOne: false;
            referencedRelation: "campaigns";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "gimmick_movements_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          }
        ];
      };
      posm_movements: {
        Row: PosmMovementRow;
        Insert: {
          id?: string;
          item_id: string;
          movement_date: string;
          type: PosmMovementType;
          quantity: number;
          region_id?: string | null;
          distributor_id?: string | null;
          campaign_id?: string | null;
          notes?: string | null;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
          deleted_at?: string | null;
        };
        Update: Partial<Omit<PosmMovementRow, "id" | "item_id" | "created_at" | "created_by">>;
        Relationships: [
          {
            foreignKeyName: "posm_movements_item_id_fkey";
            columns: ["item_id"];
            isOneToOne: false;
            referencedRelation: "posm_items";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "posm_movements_region_id_fkey";
            columns: ["region_id"];
            isOneToOne: false;
            referencedRelation: "regions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "posm_movements_distributor_id_fkey";
            columns: ["distributor_id"];
            isOneToOne: false;
            referencedRelation: "distributors";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "posm_movements_campaign_id_fkey";
            columns: ["campaign_id"];
            isOneToOne: false;
            referencedRelation: "campaigns";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "posm_movements_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          }
        ];
      };
      marketing_assets: {
        Row: MarketingAssetRow;
        Insert: {
          id?: string;
          code: string;
          name: string;
          asset_type_id: string;
          brand_id?: string | null;
          serial_number?: string | null;
          acquisition_date: string;
          acquisition_value: number;
          photo_path?: string | null;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
          deleted_at?: string | null;
        };
        Update: Partial<Omit<MarketingAssetRow, "id" | "created_at" | "created_by">>;
        Relationships: [
          {
            foreignKeyName: "marketing_assets_brand_id_fkey";
            columns: ["brand_id"];
            isOneToOne: false;
            referencedRelation: "brands";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "marketing_assets_asset_type_id_fkey";
            columns: ["asset_type_id"];
            isOneToOne: false;
            referencedRelation: "asset_types";
            referencedColumns: ["id"];
          }
        ];
      };
      asset_types: {
        Row: AssetTypeRow;
        Insert: {
          id?: string;
          name: string;
          is_active?: boolean;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
          deleted_at?: string | null;
        };
        Update: Partial<Omit<AssetTypeRow, "id" | "created_at" | "created_by">>;
        Relationships: [];
      };
      asset_placements: {
        Row: AssetPlacementRow;
        Insert: {
          id?: string;
          asset_id: string;
          event_date: string;
          destination: AssetDestination;
          region_id?: string | null;
          distributor_id?: string | null;
          store_name?: string | null;
          store_address?: string | null;
          pic_name?: string | null;
          condition: AssetCondition;
          notes?: string | null;
          photo_path?: string | null;
          is_registration?: boolean;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
          deleted_at?: string | null;
        };
        Update: Partial<
          Omit<AssetPlacementRow, "id" | "asset_id" | "is_registration" | "created_at" | "created_by">
        >;
        Relationships: [
          {
            foreignKeyName: "asset_placements_asset_id_fkey";
            columns: ["asset_id"];
            isOneToOne: false;
            referencedRelation: "marketing_assets";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "asset_placements_region_id_fkey";
            columns: ["region_id"];
            isOneToOne: false;
            referencedRelation: "regions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "asset_placements_distributor_id_fkey";
            columns: ["distributor_id"];
            isOneToOne: false;
            referencedRelation: "distributors";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "asset_placements_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          }
        ];
      };
      events: {
        Row: EventRow;
        Insert: {
          id?: string;
          name: string;
          event_type: EventType;
          start_date: string;
          end_date: string;
          region_id: string;
          location: string;
          distributor_id?: string | null;
          pic_name: string;
          target_participants: number;
          target_sales: number;
          status?: EventStatus;
          actual_participants?: number | null;
          actual_sales?: number | null;
          cancel_reason?: string | null;
          notes?: string | null;
          created_by?: string | null;
          created_at?: string;
          updated_at?: string;
          deleted_at?: string | null;
        };
        Update: Partial<Omit<EventRow, "id" | "fiscal_year" | "quarter" | "created_at" | "created_by">>;
        Relationships: [
          {
            foreignKeyName: "events_region_id_fkey";
            columns: ["region_id"];
            isOneToOne: false;
            referencedRelation: "regions";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "events_distributor_id_fkey";
            columns: ["distributor_id"];
            isOneToOne: false;
            referencedRelation: "distributors";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "events_created_by_fkey";
            columns: ["created_by"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "events_updated_by_fkey";
            columns: ["updated_by"];
            isOneToOne: false;
            referencedRelation: "users";
            referencedColumns: ["id"];
          }
        ];
      };
      event_costs: {
        Row: EventCostRow;
        Insert: {
          event_id: string;
          planned_budget: number;
          actual_budget?: number | null;
          planned_sample_budget: number;
          vendor_id?: string | null;
        };
        Update: Partial<Omit<EventCostRow, "event_id" | "created_at">>;
        Relationships: [
          {
            foreignKeyName: "event_costs_event_id_fkey";
            columns: ["event_id"];
            isOneToOne: true;
            referencedRelation: "events";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "event_costs_vendor_id_fkey";
            columns: ["vendor_id"];
            isOneToOne: false;
            referencedRelation: "vendors";
            referencedColumns: ["id"];
          }
        ];
      };
      event_brands: {
        Row: EventBrandRow;
        Insert: { id?: string; event_id: string; brand_id: string; deleted_at?: string | null };
        Update: { deleted_at?: string | null };
        Relationships: [
          {
            foreignKeyName: "event_brands_event_id_fkey";
            columns: ["event_id"];
            isOneToOne: false;
            referencedRelation: "events";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "event_brands_brand_id_fkey";
            columns: ["brand_id"];
            isOneToOne: false;
            referencedRelation: "brands";
            referencedColumns: ["id"];
          }
        ];
      };
      event_campaigns: {
        Row: EventCampaignRow;
        Insert: { id?: string; event_id: string; campaign_id: string; deleted_at?: string | null };
        Update: { deleted_at?: string | null };
        Relationships: [
          {
            foreignKeyName: "event_campaigns_event_id_fkey";
            columns: ["event_id"];
            isOneToOne: false;
            referencedRelation: "events";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "event_campaigns_campaign_id_fkey";
            columns: ["campaign_id"];
            isOneToOne: false;
            referencedRelation: "campaigns";
            referencedColumns: ["id"];
          }
        ];
      };
      event_samplings: {
        Row: EventSamplingRow;
        Insert: never;
        Update: { deleted_at?: string | null };
        Relationships: [
          {
            foreignKeyName: "event_samplings_event_id_fkey";
            columns: ["event_id"];
            isOneToOne: false;
            referencedRelation: "events";
            referencedColumns: ["id"];
          }
        ];
      };
      event_sampling_costs: {
        Row: EventSamplingCostRow;
        Insert: never;
        Update: never;
        Relationships: [
          {
            foreignKeyName: "event_sampling_costs_sampling_fkey";
            columns: ["sampling_id", "event_id"];
            isOneToOne: true;
            referencedRelation: "event_samplings";
            referencedColumns: ["id", "event_id"];
          }
        ];
      };
      event_photos: {
        Row: EventPhotoRow;
        Insert: { event_id: string; path: string };
        Update: { deleted_at?: string | null };
        Relationships: [
          {
            foreignKeyName: "event_photos_event_id_fkey";
            columns: ["event_id"];
            isOneToOne: false;
            referencedRelation: "events";
            referencedColumns: ["id"];
          }
        ];
      };
      posm_audit_log: {
        Row: PosmAuditLogRow;
        Insert: never;
        Update: never;
        Relationships: [];
      };
    };
    Views: {
      posm_stock_balances: {
        Row: PosmStockBalanceRow;
        Relationships: [];
      };
      gimmick_stock_balances: {
        Row: GimmickStockBalanceRow;
        Relationships: [];
      };
      asset_current_status: {
        Row: AssetCurrentStatusRow;
        Relationships: [];
      };
      asset_store_names: {
        Row: { store_name: string };
        Relationships: [];
      };
    };
    Functions: {
      can_manage_posm: {
        Args: Record<string, never>;
        Returns: boolean;
      };
      is_posm_reader: {
        Args: Record<string, never>;
        Returns: boolean;
      };
      search_posm_campaigns: {
        Args: { p_query: string };
        Returns: { id: string; skp_number: string | null; name: string }[];
      };
      posm_campaign_refs: {
        Args: { p_ids: string[] };
        Returns: { id: string; skp_number: string | null; name: string }[];
      };
      search_event_campaigns: {
        Args: { p_query: string };
        Returns: {
          id: string;
          skp_number: string | null;
          name: string;
          region_id: string | null;
          distributor_id: string | null;
          brand_id: string | null;
        }[];
      };
      event_campaign_refs: {
        Args: { p_ids: string[] };
        Returns: { id: string; skp_number: string | null; name: string; status: string; distributor_id: string | null }[];
      };
      gimmick_campaign_refs: {
        Args: { p_ids: string[] };
        Returns: { id: string; skp_number: string | null; name: string }[];
      };
      create_national_child_claim: {
        Args: { p_parent_id: string; p_owner_id: string };
        Returns: string;
      };
      forward_claim_to_finance: {
        Args: {
          p_campaign_id: string;
          p_actor_id: string;
          p_invoice_number: string;
          p_invoice_amount: number;
          p_invoice_date: string;
        };
        Returns: undefined;
      };
      // Migrasi 091 — keduanya mengembalikan status yang dipulihkan.
      return_claim_to_cabang: {
        Args: { p_campaign_id: string; p_actor_id: string; p_note: string };
        Returns: CampaignStatus;
      };
      withdraw_claim_from_pusat: {
        Args: { p_campaign_id: string; p_actor_id: string };
        Returns: CampaignStatus;
      };
      pull_claim_back_to_pusat: {
        Args: { p_campaign_id: string; p_actor_id: string };
        Returns: undefined;
      };
      send_claim_to_pusat: {
        Args: { p_campaign_id: string; p_actor_id: string };
        Returns: undefined;
      };
      update_claim_invoice: {
        Args: {
          p_campaign_id: string;
          p_actor_id: string;
          p_invoice_number: string;
          p_invoice_amount: number;
          p_invoice_date: string;
        };
        Returns: undefined;
      };
      submit_claim_direct: {
        Args: {
          p_campaign_id: string;
          p_actor_id: string;
          p_invoice_number: string;
          p_invoice_amount: number;
          p_invoice_date: string;
        };
        Returns: undefined;
      };
      cancel_national_child_claim: {
        Args: { p_child_id: string; p_actor_id: string };
        Returns: undefined;
      };
      transfer_national_child_owner: {
        Args: {
          p_child_id: string;
          p_actor_id: string;
          p_new_owner_id: string;
          p_expected_owner_id: string | null;
        };
        Returns: undefined;
      };
      create_marketing_asset: {
        Args: {
          p_code: string;
          p_name: string;
          p_asset_type_id: string;
          p_brand_id: string | null;
          p_serial_number: string | null;
          p_acquisition_date: string;
          p_acquisition_value: number;
          p_event_date: string;
          p_destination: AssetDestination;
          p_region_id: string | null;
          p_distributor_id: string | null;
          p_store_name: string | null;
          p_store_address: string | null;
          p_pic_name: string | null;
          p_condition: AssetCondition;
          p_notes: string | null;
        };
        Returns: string;
      };
      create_marketing_assets_bulk: {
        Args: {
          p_codes: string[];
          p_name: string;
          p_asset_type_id: string;
          p_brand_id: string | null;
          p_acquisition_date: string;
          p_acquisition_value: number;
          p_event_date: string;
          p_destination: AssetDestination;
          p_region_id: string | null;
          p_distributor_id: string | null;
          p_store_name: string | null;
          p_store_address: string | null;
          p_pic_name: string | null;
          p_condition: AssetCondition;
          p_notes: string | null;
        };
        Returns: string[];
      };
      move_marketing_assets_bulk: {
        Args: {
          p_asset_ids: string[];
          p_event_date: string;
          p_destination: AssetDestination;
          p_region_id: string | null;
          p_distributor_id: string | null;
          p_store_name: string | null;
          p_store_address: string | null;
          p_pic_name: string | null;
          /** Null = tiap unit mempertahankan kondisi terakhirnya. */
          p_condition: AssetCondition | null;
          p_notes: string | null;
        };
        Returns: string[];
      };
      create_event: {
        Args: {
          p_name: string;
          p_event_type: EventType;
          p_start_date: string;
          p_end_date: string;
          p_region_id: string;
          p_location: string;
          p_pic_name: string;
          p_target_participants: number;
          p_target_sales: number;
          p_planned_budget: number;
          p_planned_sample_budget: number;
          p_distributor_id: string | null;
          p_vendor_id: string | null;
          p_notes: string | null;
          p_brand_ids: string[];
          p_campaign_ids: string[];
        };
        Returns: string;
      };
      update_event: {
        Args: {
          p_id: string;
          p_name: string;
          p_event_type: EventType;
          p_start_date: string;
          p_end_date: string;
          p_region_id: string;
          p_location: string;
          p_pic_name: string;
          p_target_participants: number;
          p_target_sales: number;
          p_planned_budget: number;
          p_planned_sample_budget: number;
          p_distributor_id: string | null;
          p_vendor_id: string | null;
          p_notes: string | null;
          p_brand_ids: string[];
          p_campaign_ids: string[];
        };
        Returns: undefined;
      };
      set_event_status: {
        Args: {
          p_id: string;
          p_status: EventStatus;
          p_actual_participants: number | null;
          p_actual_sales: number | null;
          p_actual_budget: number | null;
          p_cancel_reason: string | null;
        };
        Returns: undefined;
      };
      save_event_sampling: {
        Args: {
          p_event_id: string;
          p_id: string | null;
          p_product_name: string;
          p_quantity: number;
          p_unit: string;
          p_value: number;
        };
        Returns: string;
      };
      save_campaign_form: {
        Args: {
          p_id: string | null;
          p_fields: Partial<CampaignRow>;
          p_depot_ids: string[] | null;
        };
        Returns: string | null;
      };
      change_campaign_depots: {
        Args: { p_campaign_id: string; p_depot_ids: string[] };
        Returns: boolean;
      };
      change_campaign_claim_activity: {
        Args: { p_campaign_id: string; p_claim_activity_id: string };
        Returns: { changed: boolean; children_changed: number; children_skipped: number };
      };
      increment_skp_counter: {
        Args: { p_year: number; p_month: number };
        Returns: number;
      };
    };
    Enums: {
      user_role: UserRole;
      promotion_type: PromotionType;
      campaign_status: CampaignStatus;
      distributor_scope: DistributorScope;
    };
    CompositeTypes: Record<string, never>;
  };
};
