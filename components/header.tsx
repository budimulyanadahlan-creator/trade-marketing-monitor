"use client";

import Link from "next/link";
import { KeyRound } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Badge } from "@/components/ui/badge";
import { NotificationBell } from "@/components/notification-bell";
import type { UserRole } from "@/types/database";

const roleLabel: Record<UserRole, string> = {
  distributor: "Distributor",
  user: "User",
  manager: "Manager",
  finance: "Finance",
  admin: "Admin",
  superadmin: "Superadmin",
};

interface HeaderProps {
  fullName: string;
  role: UserRole;
  userId: string;
  /** SKP yang menunggu persetujuan pengguna (bagian "Perlu persetujuan"). */
  notificationCount: number;
  onLogout: () => void;
}

export function Header({ fullName, role, userId, notificationCount, onLogout }: HeaderProps) {
  const initials = fullName
    .split(" ")
    .map((n) => n[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  return (
    <header className="flex h-14 items-center justify-between border-b border-white/6 bg-[#0a1020]/80 backdrop-blur-md px-4 shrink-0">
      {/* Page title placeholder — will be replaced per-page via <title> */}
      <div />

      <div className="flex items-center gap-2">
        <NotificationBell
          userId={userId}
          approvalCount={notificationCount}
          approvalsHref={role === "admin" || role === "superadmin" ? "/approvals" : "/campaigns"}
        />

        {/* User menu */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-white/6 transition-colors focus:outline-none focus:ring-2 focus:ring-emerald-500">
              <div className="flex h-7 w-7 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-400 text-xs font-semibold">
                {initials}
              </div>
              <div className="text-left hidden sm:block">
                <p className="text-xs font-medium text-slate-200 leading-tight">
                  {fullName}
                </p>
                <p className="text-xs text-slate-500">{roleLabel[role]}</p>
              </div>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuLabel className="font-normal">
              <p className="text-sm font-medium text-slate-100">{fullName}</p>
              <Badge variant="secondary" className="mt-1 text-xs">
                {roleLabel[role]}
              </Badge>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild>
              <Link href="/ganti-password" className="flex items-center gap-2">
                <KeyRound className="h-4 w-4" />
                Ganti Password
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={onLogout}
              className="text-rose-400 focus:text-rose-400 focus:bg-rose-500/10"
            >
              Keluar
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
