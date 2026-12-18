"use server";

import { createClient } from "@/lib/supabase/server";
import type { NotificationRow } from "@/types/database";

/**
 * Aksi lonceng notifikasi (Alur Klaim via Pusat, Fase 1). Semua lewat klien
 * pengguna — RLS membatasi ke baris milik sendiri dan hanya kolom read_at
 * yang boleh diubah (migrasi 087). Filter user_id di sini hanya agar query
 * memakai indeks; keamanannya tetap di RLS.
 */

export type BellNotification = Pick<
  NotificationRow,
  "id" | "campaign_id" | "type" | "title" | "body" | "created_at" | "read_at"
>;

const NOTIFICATION_LIST_LIMIT = 30;

const COLUMNS = "id, campaign_id, type, title, body, created_at, read_at";

async function currentUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return { supabase, userId: user?.id ?? null };
}

/** Notifikasi terbaru (terbaru di atas) + jumlah belum dibaca. */
export async function getMyNotificationsAction(): Promise<{
  items: BellNotification[];
  unreadCount: number;
}> {
  const { supabase, userId } = await currentUser();
  if (!userId) return { items: [], unreadCount: 0 };

  const [list, unread] = await Promise.all([
    supabase
      .from("notifications")
      .select(COLUMNS)
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(NOTIFICATION_LIST_LIMIT),
    supabase
      .from("notifications")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .is("read_at", null),
  ]);

  return {
    items: (list.data ?? []) as BellNotification[],
    unreadCount: unread.count ?? 0,
  };
}

export async function markNotificationReadAction(id: string): Promise<{ error?: string }> {
  const { supabase, userId } = await currentUser();
  if (!userId) return { error: "Unauthorized" };

  const { error } = await supabase
    .from("notifications")
    .update({ read_at: new Date().toISOString() })
    .eq("id", id)
    .eq("user_id", userId)
    .is("read_at", null);
  return error ? { error: error.message } : {};
}

export async function markAllNotificationsReadAction(): Promise<{ error?: string }> {
  const { supabase, userId } = await currentUser();
  if (!userId) return { error: "Unauthorized" };

  const { error } = await supabase
    .from("notifications")
    .update({ read_at: new Date().toISOString() })
    .eq("user_id", userId)
    .is("read_at", null);
  return error ? { error: error.message } : {};
}
