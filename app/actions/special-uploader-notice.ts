"use server";

import { createClient, createAdminClient } from "@/lib/supabase/server";
import { fetchSpecialUploadersAwaitedOnSubmit } from "@/lib/claim-document-uploaders-data";

/**
 * Untuk pop-up realtime "Klaim diajukan" ke pengunggah khusus: nama jenis
 * dokumen yang ditunggu DARI AKUN YANG LOGIN pada SKP ini. Kosong bila akun
 * bukan pengunggah khusus efektif SKP itu atau dokumennya sudah ada.
 *
 * Hanya mengungkap data milik akun itu sendiri, dan hanya untuk SKP yang
 * bisa ia baca (dicek lewat klien RLS) — klien service-role dipakai untuk
 * membaca penunjukan, sama seperti daftar kerja.
 */
export async function getMyAwaitedClaimDocumentsAction(campaignId: string): Promise<string[]> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return [];

    const { data: visible } = await supabase
      .from("campaigns")
      .select("id")
      .eq("id", campaignId)
      .maybeSingle();
    if (!visible) return [];

    const awaited = await fetchSpecialUploadersAwaitedOnSubmit(createAdminClient(), campaignId);
    return awaited.get(user.id) ?? [];
  } catch (e) {
    console.error("[getMyAwaitedClaimDocumentsAction]", e);
    return [];
  }
}
