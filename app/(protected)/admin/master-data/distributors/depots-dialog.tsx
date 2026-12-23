"use client";

import { useMemo, useState, useTransition } from "react";
import { addDistributorDepotAction } from "@/app/actions/master-data";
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
import { AlertCircle, Loader2, Plus, Warehouse } from "lucide-react";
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
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Depo {distributor.name}</DialogTitle>
          <DialogDescription>
            Cabang/gudang milik perusahaan ini. Region tidak bisa diubah setelah depo dibuat.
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
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length > 0 ? (
                rows.map((depot) => (
                  <TableRow key={depot.id}>
                    <TableCell className="font-medium">{depot.name}</TableCell>
                    <TableCell className="text-slate-400">{depot.region_name}</TableCell>
                    <TableCell>
                      <Badge variant={depot.is_active ? "default" : "outline"}>
                        {depot.is_active ? "Aktif" : "Nonaktif"}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))
              ) : (
                <TableRow>
                  <TableCell colSpan={3} className="py-8 text-center text-slate-500">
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
