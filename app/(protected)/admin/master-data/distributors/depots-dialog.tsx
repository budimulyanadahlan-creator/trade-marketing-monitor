"use client";

import { useMemo, useState, useTransition } from "react";
import {
  addDistributorDepotAction,
  renameDistributorDepotAction,
  setDistributorDepotActiveAction,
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { AlertCircle, Loader2, Pencil, Plus, Warehouse } from "lucide-react";
import { toast } from "sonner";
import {
  depotRegionOptions,
  depotsOfDistributor,
  type DepotListRow,
  type DepotRegion,
} from "@/lib/distributor-depots";
import type { DistributorRow } from "@/types/database";

function AddDepotForm({
  distributorId,
  regions,
}: {
  distributorId: string;
  regions: DepotRegion[];
}) {
  const options = useMemo(() => depotRegionOptions(regions), [regions]);
  const [regionId, setRegionId] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData();
    formData.set("distributor_id", distributorId);
    formData.set("region_id", regionId);
    formData.set("name", name);
    startTransition(async () => {
      const result = await addDistributorDepotAction(formData);
      if (result.error) {
        setError(result.error);
        return;
      }
      setError(null);
      // Region dipertahankan: depo biasanya ditambah beberapa sekaligus per region.
      setName("");
      toast.success("Depo ditambahkan");
    });
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      {error && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-md border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-400"
        >
          <AlertCircle className="h-4 w-4 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
        <div className="space-y-1.5">
          <Label htmlFor="depot-region">Region</Label>
          <Select
            id="depot-region"
            value={regionId}
            onChange={(e) => setRegionId(e.target.value)}
            placeholder="Pilih region"
            required
            disabled={isPending}
          >
            {options.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="depot-name">Nama Depo</Label>
          <Input
            id="depot-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Contoh: Depo Bandung"
            required
            disabled={isPending}
          />
        </div>
        <Button type="submit" disabled={isPending}>
          {isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
          Tambah
        </Button>
      </div>
    </form>
  );
}

function DepotRow({ depot }: { depot: DepotListRow & { region_name: string } }) {
  // null = tidak sedang mengganti nama.
  const [draftName, setDraftName] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function handleRename(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (draftName === null) return;
    if (draftName.trim() === depot.name) {
      setDraftName(null);
      return;
    }
    startTransition(async () => {
      const result = await renameDistributorDepotAction(depot.id, draftName);
      if (result.error) {
        toast.error(result.error);
        return;
      }
      setDraftName(null);
      toast.success("Nama depo diperbarui");
    });
  }

  function handleToggle() {
    startTransition(async () => {
      const result = await setDistributorDepotActiveAction(depot.id, !depot.is_active);
      if (result.error) {
        toast.error(result.error);
        return;
      }
      toast.success(depot.is_active ? "Depo dinonaktifkan" : "Depo diaktifkan");
    });
  }

  return (
    <TableRow>
      <TableCell className="font-medium">
        {draftName === null ? (
          depot.name
        ) : (
          <form onSubmit={handleRename} className="flex items-center gap-2">
            <Input
              aria-label={`Nama baru untuk ${depot.name}`}
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
              required
              autoFocus
              disabled={isPending}
            />
            <Button type="submit" size="sm" disabled={isPending}>
              Simpan
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setDraftName(null)}
              disabled={isPending}
            >
              Batal
            </Button>
          </form>
        )}
      </TableCell>
      <TableCell className="text-slate-400">{depot.region_name}</TableCell>
      <TableCell>
        <Badge variant={depot.is_active ? "default" : "outline"}>
          {depot.is_active ? "Aktif" : "Nonaktif"}
        </Badge>
      </TableCell>
      <TableCell className="text-right">
        {draftName === null && (
          <div className="flex items-center justify-end gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setDraftName(depot.name)}
              disabled={isPending}
            >
              <Pencil className="h-3 w-3" />
              Ganti Nama
            </Button>
            <Button
              variant={depot.is_active ? "destructive" : "outline"}
              size="sm"
              onClick={handleToggle}
              disabled={isPending}
            >
              {depot.is_active ? "Nonaktifkan" : "Aktifkan"}
            </Button>
          </div>
        )}
      </TableCell>
    </TableRow>
  );
}

export function DepotsDialog({
  distributor,
  depots,
  regions,
}: {
  distributor: Pick<DistributorRow, "id" | "name">;
  depots: DepotListRow[];
  regions: DepotRegion[];
}) {
  const rows = useMemo(
    () => depotsOfDistributor(depots, regions, distributor.id),
    [depots, regions, distributor.id]
  );

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <Warehouse className="h-3 w-3" />
          Depo
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>Depo {distributor.name}</DialogTitle>
          <DialogDescription>
            Cabang/gudang milik perusahaan ini. Region tidak bisa diubah setelah depo
            dibuat; bila salah, nonaktifkan lalu tambah depo baru.
          </DialogDescription>
        </DialogHeader>

        <AddDepotForm distributorId={distributor.id} regions={regions} />

        <div className="max-h-[50vh] overflow-y-auto rounded-xl border border-white/8 bg-white/2">
          <Table>
            <TableHeader>
              <TableRow className="border-white/8 hover:bg-transparent">
                <TableHead>Nama Depo</TableHead>
                <TableHead>Region</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Aksi</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length > 0 ? (
                rows.map((depot) => <DepotRow key={depot.id} depot={depot} />)
              ) : (
                <TableRow>
                  <TableCell colSpan={4} className="py-8 text-center text-slate-500">
                    Belum ada depo untuk distributor ini.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      </DialogContent>
    </Dialog>
  );
}
