import { createClient } from "@/lib/supabase/server";
import { fetchAllRows } from "@/lib/fetch-all-rows";
import { DistributorsTable } from "./distributors-table";

export default async function DistributorsPage() {
  const supabase = await createClient();

  const [{ data: distributors }, { data: depots }, { data: regions }] = await Promise.all([
    supabase.from("distributors").select("*").order("name"),
    fetchAllRows(
      supabase.from("distributor_depots").select("id, distributor_id, region_id, name, is_active")
    ),
    supabase.from("regions").select("id, name, is_active").order("name"),
  ]);

  return (
    <DistributorsTable distributors={distributors ?? []} depots={depots} regions={regions ?? []} />
  );
}
