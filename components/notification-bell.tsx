"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bell, CheckCheck, ClipboardCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import {
  getMyNotificationsAction,
  markAllNotificationsReadAction,
  markNotificationReadAction,
  type BellNotification,
} from "@/app/actions/notifications";

/**
 * Lonceng notifikasi (Alur Klaim via Pusat, Fase 1).
 *
 * - Badge = notifikasi belum dibaca + SKP yang menunggu persetujuan pengguna.
 * - Panel: bagian "Perlu persetujuan" (hitungan lama, tidak berubah) di atas
 *   daftar notifikasi tersimpan, terbaru di atas.
 * - Klik notifikasi membuka SKP sekaligus menandainya dibaca.
 * - Notifikasi baru masuk lewat realtime → pop-up + masuk daftar. Yang masuk
 *   saat offline terbaca saat lonceng dimuat/dibuka.
 */

const LIST_LIMIT = 30;

function formatTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const min = Math.floor(diffMs / 60000);
  if (min < 1) return "baru saja";
  if (min < 60) return `${min} menit lalu`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} jam lalu`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day} hari lalu`;
  return new Date(iso).toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" });
}

interface NotificationBellProps {
  userId: string;
  /** SKP yang menunggu persetujuan pengguna (hitungan lama). */
  approvalCount: number;
  /** Tujuan klik bagian "Perlu persetujuan". */
  approvalsHref: string;
}

export function NotificationBell({ userId, approvalCount, approvalsHref }: NotificationBellProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<BellNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const res = await getMyNotificationsAction();
      setItems(res.items);
      setUnreadCount(res.unreadCount);
    } catch {
      // Lonceng tidak boleh merusak halaman; coba lagi saat dibuka.
    } finally {
      setLoaded(true);
    }
  }, []);

  // Muat awal: notifikasi yang masuk selama offline langsung tampil di badge.
  useEffect(() => {
    let cancelled = false;
    getMyNotificationsAction()
      .then((res) => {
        if (cancelled) return;
        setItems(res.items);
        setUnreadCount(res.unreadCount);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const supabase = createClient();
    const channel = supabase
      .channel(`bell-${userId}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "notifications", filter: `user_id=eq.${userId}` },
        (payload) => {
          const n = payload.new as BellNotification & { user_id: string };
          if (n.user_id !== userId) return;
          setItems((prev) =>
            prev.some((p) => p.id === n.id) ? prev : [n, ...prev].slice(0, LIST_LIMIT)
          );
          setUnreadCount((c) => c + 1);
          toast.info(n.title, {
            description: n.body,
            duration: 10000,
            action: n.campaign_id
              ? {
                  label: "Lihat",
                  onClick: () => {
                    markNotificationReadAction(n.id).catch(() => {});
                    setItems((prev) =>
                      prev.map((p) => (p.id === n.id ? { ...p, read_at: new Date().toISOString() } : p))
                    );
                    setUnreadCount((c) => Math.max(0, c - 1));
                    router.push(`/campaigns/${n.campaign_id}`);
                  },
                }
              : undefined,
          });
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [userId, router]);

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (next) refresh();
  }

  function handleClick(n: BellNotification) {
    if (!n.read_at) {
      setItems((prev) =>
        prev.map((p) => (p.id === n.id ? { ...p, read_at: new Date().toISOString() } : p))
      );
      setUnreadCount((c) => Math.max(0, c - 1));
      markNotificationReadAction(n.id).catch(() => {});
    }
    setOpen(false);
    if (n.campaign_id) router.push(`/campaigns/${n.campaign_id}`);
  }

  async function handleMarkAll() {
    const now = new Date().toISOString();
    setItems((prev) => prev.map((p) => (p.read_at ? p : { ...p, read_at: now })));
    setUnreadCount(0);
    const res = await markAllNotificationsReadAction();
    if (res.error) {
      toast.error("Gagal menandai dibaca", { description: res.error });
      refresh();
    }
  }

  const badge = unreadCount + approvalCount;

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative text-slate-400"
          aria-label={unreadCount > 0 ? `Notifikasi, ${unreadCount} belum dibaca` : "Notifikasi"}
        >
          <Bell className="h-5 w-5" />
          {badge > 0 && (
            <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-0.5 text-[10px] font-bold text-white leading-none">
              {badge > 9 ? "9+" : badge}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[22rem] max-w-[calc(100vw-1rem)] p-0">
        <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
          <p className="text-sm font-semibold text-slate-100">Notifikasi</p>
          <button
            type="button"
            onClick={handleMarkAll}
            disabled={unreadCount === 0}
            className="flex items-center gap-1 text-xs text-emerald-400 hover:text-emerald-300 disabled:cursor-default disabled:text-slate-600"
          >
            <CheckCheck className="h-3.5 w-3.5" />
            Tandai semua dibaca
          </button>
        </div>

        {approvalCount > 0 && (
          <Link
            href={approvalsHref}
            onClick={() => setOpen(false)}
            className="flex items-center gap-3 border-b border-white/10 bg-amber-500/5 px-4 py-3 hover:bg-amber-500/10"
          >
            <ClipboardCheck className="h-4 w-4 shrink-0 text-amber-400" />
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-wide text-amber-400">
                Perlu persetujuan
              </p>
              <p className="text-sm text-slate-200">
                {approvalCount} SKP menunggu persetujuan Anda
              </p>
            </div>
          </Link>
        )}

        <div className="max-h-[60vh] overflow-y-auto">
          {items.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-slate-500">
              {loaded ? "Belum ada notifikasi" : "Memuat…"}
            </p>
          ) : (
            <ul>
              {items.map((n) => (
                <li key={n.id}>
                  <button
                    type="button"
                    onClick={() => handleClick(n)}
                    className={cn(
                      "flex w-full gap-3 border-b border-white/5 px-4 py-3 text-left hover:bg-white/5",
                      !n.read_at && "bg-emerald-500/5"
                    )}
                  >
                    <span
                      className={cn(
                        "mt-1.5 h-2 w-2 shrink-0 rounded-full",
                        n.read_at ? "bg-transparent" : "bg-emerald-400"
                      )}
                      aria-hidden
                    />
                    <span className="min-w-0 flex-1">
                      <span
                        className={cn(
                          "block text-sm",
                          n.read_at ? "text-slate-300" : "font-medium text-slate-100"
                        )}
                      >
                        {n.title}
                      </span>
                      {n.body && (
                        <span className="mt-0.5 block text-xs text-slate-400 line-clamp-3">{n.body}</span>
                      )}
                      <span className="mt-1 block text-[11px] text-slate-500">{formatTime(n.created_at)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
