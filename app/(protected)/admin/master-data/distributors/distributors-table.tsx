"use client";

import { useActionState, useEffect, useMemo, useState, useTransition } from "react";
import {
  saveDistributorAction,
  toggleDistributorActiveAction,
  deleteDistributorAction,
} from "@/app/actions/master-data";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { SearchInput } from "@/components/ui/search-input";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { AlertCircle, Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { formatDate } from "@/lib/utils";
import { filterBySearch } from "@/lib/search";
import { countActiveDepots, type DepotListRow, type DepotRegion } from "@/lib/distributor-depots";
import type { DistributorRow } from "@/types/database";
import { DepotsDialog } from "./depots-dialog";

function DistributorDialog({
  distributor,
  distributors,
  trigger,
}: {
  distributor: DistributorRow | null;
  distributors: DistributorRow[];
  trigger: React.ReactNode;
}) {
  const isEdit = distributor !== null;
  // Hierarki maksimal satu tingkat: perusahaan yang sudah jadi induk tidak bisa
  // diberi induk, dan calon induk hanya perusahaan yang belum punya induk.
  const childCompanies = distributor
    ? distributors.filter((d) => d.parent_distributor_id === distributor.id)
    : [];
  const isParentCompany = childCompanies.length > 0;
  const parentOptions = distributors.filter(
    (d) =>
      d.id !== distributor?.id &&
      d.parent_distributor_id === null &&
      (d.is_active || d.id === distributor?.parent_distributor_id)
  );
  const [open, setOpen] = useState(false);
  const [state, formAction, isPending] = useActionState(saveDistributorAction, {});

  useEffect(() => {
    if (state.success) {
      toast.success(isEdit ? "Distributor diperbarui" : "Distributor ditambahkan");
      setOpen(false);
    }
  }, [state.success, isEdit]);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{isEdit ? "Edit Distributor" : "Tambah Distributor"}</DialogTitle>
        </DialogHeader>

        <form action={formAction} className="space-y-4">
          {distributor && <input type="hidden" name="id" value={distributor.id} />}

          {state.error && (
            <div className="flex items-center gap-2 rounded-md border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-400">
              <AlertCircle className="h-4 w-4 flex-shrink-0" />
              <span>{state.error}</span>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="distributor-name">Nama Distributor</Label>
            <Input
              id="distributor-name"
              name="name"
              defaultValue={distributor?.name ?? ""}
              placeholder="Contoh: PT Distribusi Nusantara"
              required
              disabled={isPending}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="distributor-contact">Kontak</Label>
            <Input
              id="distributor-contact"
              name="contact"
              defaultValue={distributor?.contact ?? ""}
              placeholder="No. telepon atau email"
              disabled={isPending}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="distributor-parent">Perusahaan Induk</Label>
            {isParentCompany ? (
              <>
                <input type="hidden" name="parent_distributor_id" value="" />
                <p className="text-xs text-slate-400">
                  Perusahaan ini adalah induk dari{" "}
                  {childCompanies.map((c) => c.name).join(", ")}, jadi tidak bisa diberi
                  induk.
                </p>
              </>
            ) : (
              <>
                <Select
                  id="distributor-parent"
                  name="parent_distributor_id"
                  defaultValue={distributor?.parent_distributor_id ?? ""}
                  disabled={isPending}
                >
                  <option value="">— Tanpa induk —</option>
                  {parentOptions.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </Select>
                <p className="text-xs text-slate-500">
                  Maksimal satu tingkat. Akun Pusat perusahaan induk bisa melihat SKP anak
                  perusahaan (lihat saja).
                </p>
              </>
            )}
          </div>

          <DialogFooter className="pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setOpen(false)}
              disabled={isPending}
            >
              Batal
            </Button>
            <Button type="submit" disabled={isPending}>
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
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ToggleActiveButton({ id, isActive }: { id: string; isActive: boolean }) {
  const [isPending, startTransition] = useTransition();
  const [current, setCurrent] = useState(isActive);

  function handleToggle() {
    startTransition(async () => {
      const result = await toggleDistributorActiveAction(id, !current);
      if (result.error) {
        toast.error(result.error);
      } else {
        setCurrent(!current);
        toast.success(current ? "Distributor dinonaktifkan" : "Distributor diaktifkan");
      }
    });
  }

  return (
    <Button
      variant={current ? "destructive" : "outline"}
      size="sm"
      onClick={handleToggle}
      disabled={isPending}
    >
      {isPending ? (
        <Loader2 className="h-3 w-3 animate-spin" />
      ) : current ? (
        "Nonaktifkan"
      ) : (
        "Aktifkan"
      )}
    </Button>
  );
}

function DeleteButton({ id, name }: { id: string; name: string }) {
  const [open, setOpen] = useState(false);
  const [isPending, startTransition] = useTransition();

  function handleDelete() {
    startTransition(async () => {
      const result = await deleteDistributorAction(id);
      if (result.error) {
        toast.error(result.error);
      } else {
        toast.success("Distributor dihapus");
        setOpen(false);
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" className="text-rose-400 hover:text-rose-300 hover:border-rose-500/50">
          <Trash2 className="h-3 w-3" />
          Hapus
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Hapus Distributor</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-slate-400">
          Yakin ingin menghapus distributor <span className="font-medium text-slate-200">{name}</span>? Tindakan ini tidak dapat dibatalkan.
        </p>
        <DialogFooter className="pt-2">
          <Button variant="outline" onClick={() => setOpen(false)} disabled={isPending}>
            Batal
          </Button>
          <Button variant="destructive" onClick={handleDelete} disabled={isPending}>
            {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Hapus"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function DistributorsTable({
  distributors,
  depots,
  regions,
}: {
  distributors: DistributorRow[];
  depots: DepotListRow[];
  regions: DepotRegion[];
}) {
  const [query, setQuery] = useState("");
  const nameById = useMemo(
    () => new Map(distributors.map((d) => [d.id, d.name])),
    [distributors]
  );
  const activeDepotCounts = useMemo(() => countActiveDepots(depots), [depots]);
  const filteredDistributors = useMemo(
    () => filterBySearch(distributors, query, (d) => [d.name]),
    [distributors, query]
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <p className="text-sm text-slate-400">{filteredDistributors.length} distributor terdaftar</p>
        <div className="flex items-center gap-2 flex-wrap justify-end">
          <SearchInput
            value={query}
            onChange={setQuery}
            placeholder="Cari nama distributor..."
            className="w-64"
          />
          <DistributorDialog
            distributor={null}
            distributors={distributors}
            trigger={
              <Button size="sm">
                <Plus className="h-4 w-4" />
                Tambah Distributor
              </Button>
            }
          />
        </div>
      </div>

      <div className="rounded-xl border border-white/8 bg-white/2 overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow className="border-white/8 hover:bg-transparent">
              <TableHead>Nama Distributor</TableHead>
              <TableHead>Kontak</TableHead>
              <TableHead>Perusahaan Induk</TableHead>
              <TableHead className="text-right">Depo Aktif</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Dibuat</TableHead>
              <TableHead className="text-right">Aksi</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filteredDistributors.length > 0 ? (
              filteredDistributors.map((distributor) => (
                <TableRow key={distributor.id}>
                  <TableCell className="font-medium">{distributor.name}</TableCell>
                  <TableCell className="text-slate-400">
                    {distributor.contact ?? "—"}
                  </TableCell>
                  <TableCell className="text-slate-400">
                    {distributor.parent_distributor_id
                      ? (nameById.get(distributor.parent_distributor_id) ?? "—")
                      : "—"}
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-slate-300">
                    {activeDepotCounts.get(distributor.id) ?? 0}
                  </TableCell>
                  <TableCell>
                    <Badge variant={distributor.is_active ? "default" : "outline"}>
                      {distributor.is_active ? "Aktif" : "Nonaktif"}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-slate-400 text-xs">
                    {formatDate(distributor.created_at)}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex items-center justify-end gap-2">
                      <DepotsDialog distributor={distributor} depots={depots} regions={regions} />
                      <DistributorDialog
                        distributor={distributor}
                        distributors={distributors}
                        trigger={
                          <Button variant="outline" size="sm">
                            <Pencil className="h-3 w-3" />
                            Edit
                          </Button>
                        }
                      />
                      <ToggleActiveButton id={distributor.id} isActive={distributor.is_active} />
                      {!distributor.is_active && (
                        <DeleteButton id={distributor.id} name={distributor.name} />
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))
            ) : (
              <TableRow>
                <TableCell colSpan={7} className="text-center py-12 text-slate-500">
                  {query.trim() ? (
                    <>Tidak ada hasil untuk &ldquo;{query.trim()}&rdquo;</>
                  ) : (
                    "Belum ada distributor. Tambah distributor pertama Anda."
                  )}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
