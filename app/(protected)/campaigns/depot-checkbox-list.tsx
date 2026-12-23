import type { DepotListRow } from "@/lib/distributor-depots";

/** Daftar centang depo, dipakai form SKP dan dialog "Ubah Depo". */
export function DepotCheckboxList({
  options,
  selectedIds,
  onChange,
}: {
  options: DepotListRow[];
  selectedIds: string[];
  onChange: (ids: string[]) => void;
}) {
  if (options.length === 0) {
    return (
      <p className="rounded-md border border-white/10 bg-white/3 px-3 py-2.5 text-sm text-slate-500">
        Belum ada depo terdaftar untuk distributor ini di region ini
      </p>
    );
  }
  return (
    <div className="max-h-44 space-y-2 overflow-y-auto rounded-md border border-white/10 bg-white/3 px-3 py-2.5">
      {options.map((d) => (
        <label key={d.id} className="flex cursor-pointer items-center gap-2">
          <input
            type="checkbox"
            className="h-4 w-4 accent-emerald-500"
            checked={selectedIds.includes(d.id)}
            onChange={(e) =>
              onChange(
                e.target.checked ? [...selectedIds, d.id] : selectedIds.filter((id) => id !== d.id)
              )
            }
          />
          <span className="text-sm text-slate-200">
            {d.name}
            {!d.is_active && <span className="text-slate-500"> (nonaktif)</span>}
          </span>
        </label>
      ))}
    </div>
  );
}
