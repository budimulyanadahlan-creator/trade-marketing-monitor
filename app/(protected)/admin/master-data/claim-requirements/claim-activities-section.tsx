"use client";

import { useState, useTransition } from "react";
import { saveClaimActivityDocumentsAction } from "@/app/actions/master-data";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Info, Loader2, Settings } from "lucide-react";
import { toast } from "sonner";
import type {
  ClaimActivityCategoryRow,
  ClaimActivityDocumentRow,
  ClaimActivityRow,
  ClaimDocumentTypeRow,
  PromotionCategoryRow,
} from "@/types/database";

/** Dokumen terpilih → wajib (true) atau opsional (false). */
type Selection = Map<string, boolean>;

function toSelection(documents: ClaimActivityDocumentRow[]): Selection {
  return new Map(documents.map((d) => [d.document_type_id, d.is_required]));
}

function ActivityDocumentsDialog({
  activity,
  documentTypes,
  current,
}: {
  activity: ClaimActivityRow;
  documentTypes: ClaimDocumentTypeRow[];
  current: ClaimActivityDocumentRow[];
}) {
  const [open, setOpen] = useState(false);
  const [isPending, startTransition] = useTransition();
  const [selection, setSelection] = useState<Selection>(() => toSelection(current));

  function handleOpenChange(next: boolean) {
    if (next) setSelection(toSelection(current));
    setOpen(next);
  }

  function update(change: (draft: Selection) => void) {
    setSelection((prev) => {
      const next = new Map(prev);
      change(next);
      return next;
    });
  }

  function handleSave() {
    startTransition(async () => {
      const result = await saveClaimActivityDocumentsAction(
        activity.id,
        [...selection].map(([documentTypeId, isRequired]) => ({ documentTypeId, isRequired }))
      );
      if (result.error) {
        toast.error(result.error);
      } else {
        toast.success(`Dokumen untuk "${activity.name}" disimpan`);
        setOpen(false);
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <Settings className="h-3 w-3" />
          Atur Dokumen
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Dokumen Klaim — {activity.name}</DialogTitle>
        </DialogHeader>

        <p className="text-sm text-slate-400 -mt-2">
          Centang dokumen yang diminta, lalu tentukan sifatnya. Dokumen opsional tetap tampil,
          tetapi tidak menahan klaim bila kosong.
        </p>

        <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
          {documentTypes.map((dt) => {
            const isRequired = selection.get(dt.id);
            const isSelected = isRequired !== undefined;
            return (
              <div
                key={dt.id}
                className="flex items-center gap-3 rounded-lg border border-white/8 px-4 py-2.5"
              >
                <label className="flex flex-1 cursor-pointer items-center gap-3">
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={() =>
                      update((draft) => {
                        if (isSelected) draft.delete(dt.id);
                        else draft.set(dt.id, true);
                      })
                    }
                    disabled={isPending}
                    className="h-4 w-4 rounded border-slate-600 bg-slate-800 accent-emerald-500"
                  />
                  <span className="text-sm text-slate-200">{dt.name}</span>
                </label>
                {isSelected && (
                  <select
                    aria-label={`Sifat ${dt.name}`}
                    value={isRequired ? "wajib" : "opsional"}
                    onChange={(e) => {
                      const required = e.target.value === "wajib";
                      update((draft) => draft.set(dt.id, required));
                    }}
                    disabled={isPending}
                    className="rounded-md border border-white/10 bg-slate-800 px-2 py-1 text-xs text-slate-200"
                  >
                    <option value="wajib">Wajib</option>
                    <option value="opsional">Opsional</option>
                  </select>
                )}
              </div>
            );
          })}
        </div>

        <DialogFooter className="pt-2">
          <Button variant="outline" onClick={() => setOpen(false)} disabled={isPending}>
            Batal
          </Button>
          <Button onClick={handleSave} disabled={isPending}>
            {isPending ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Menyimpan...
              </>
            ) : (
              "Simpan"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ClaimActivitiesSection({
  activities,
  activityCategories,
  activityDocuments,
  categories,
  documentTypes,
}: {
  activities: ClaimActivityRow[];
  activityCategories: ClaimActivityCategoryRow[];
  activityDocuments: ClaimActivityDocumentRow[];
  categories: PromotionCategoryRow[];
  documentTypes: ClaimDocumentTypeRow[];
}) {
  const linkedCategoryIds = new Set(activityCategories.map((l) => l.promotion_category_id));
  const unlinkedCategories = categories.filter((c) => !linkedCategoryIds.has(c.id));

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold text-slate-100">Dokumen per Aktivitas Klaim</h2>
        <p className="text-sm text-slate-400 mt-0.5">
          Daftar dokumen untuk setiap aktivitas klaim dan kategori promosi yang memakainya. Dipakai
          checklist dan verifikasi klaim.
        </p>
      </div>

      <div className="flex items-start gap-2 rounded-md border border-sky-500/30 bg-sky-500/10 px-4 py-3 text-sm text-sky-300">
        <Info className="mt-0.5 h-4 w-4 flex-shrink-0" />
        <span>
          Perubahan langsung berlaku untuk SKP yang klaimnya belum sampai Finance. Klaim yang sudah
          di Finance tetap memakai daftar saat klaimnya diteruskan.
        </span>
      </div>

      <div className="rounded-xl border border-white/8 bg-white/2 overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow className="border-white/8 hover:bg-transparent">
              <TableHead>Aktivitas Klaim</TableHead>
              <TableHead>Dipakai kategori</TableHead>
              <TableHead>Dokumen</TableHead>
              <TableHead className="text-right">Aksi</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {activities.length > 0 ? (
              activities.map((activity) => {
                const usedBy = new Set(
                  activityCategories
                    .filter((l) => l.claim_activity_id === activity.id)
                    .map((l) => l.promotion_category_id)
                );
                const current = activityDocuments.filter((d) => d.claim_activity_id === activity.id);
                const selection = toSelection(current);
                return (
                  <TableRow key={activity.id} className="align-top">
                    <TableCell className="font-medium">{activity.name}</TableCell>
                    <TableCell className="whitespace-normal text-sm text-slate-300">
                      {categories
                        .filter((c) => usedBy.has(c.id))
                        .map((c) => (
                          <div key={c.id}>{c.name}</div>
                        ))}
                      {usedBy.size === 0 && <span className="text-slate-500">—</span>}
                    </TableCell>
                    <TableCell className="whitespace-normal">
                      {current.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {documentTypes
                            .filter((dt) => selection.has(dt.id))
                            .map((dt) => (
                              <span
                                key={dt.id}
                                className="rounded bg-white/5 px-2 py-0.5 text-xs text-slate-300"
                              >
                                {dt.name}
                                {!selection.get(dt.id) && (
                                  <span className="ml-1.5 text-amber-400">Opsional</span>
                                )}
                              </span>
                            ))}
                        </div>
                      ) : (
                        <span className="text-sm text-slate-500">Tanpa syarat dokumen</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <ActivityDocumentsDialog
                        activity={activity}
                        documentTypes={documentTypes}
                        current={current}
                      />
                    </TableCell>
                  </TableRow>
                );
              })
            ) : (
              <TableRow>
                <TableCell colSpan={4} className="text-center py-12 text-slate-500">
                  Belum ada aktivitas klaim.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      {activities.length > 0 && unlinkedCategories.length > 0 && (
        <p className="text-sm text-slate-500">
          Kategori tanpa aktivitas klaim: {unlinkedCategories.map((c) => c.name.trim()).join(", ")}.
        </p>
      )}
    </div>
  );
}
