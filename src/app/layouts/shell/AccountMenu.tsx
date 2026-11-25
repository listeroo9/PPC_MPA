import { ChevronDown, LogOut, User as UserIcon } from "lucide-react";
import { useNavigate } from "react-router";

import { Avatar, AvatarFallback, AvatarImage } from "../../components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import type { User } from "../../contexts/AuthContext";

export function initialsOf(name: string): string {
  return name
    .split(" ")
    .filter(Boolean)
    .map((part) => part[0])
    .join("")
    .toUpperCase()
    .slice(0, 2);
}

const roleLabel = (role: string) => (role === "admin" ? "Admin" : "Staff");

/** Avatar + name/role trigger; the menu offers Profile and (visually separated) Log out. Nothing else exists today. */
export function AccountMenu({ user, onSignOut }: { user: User; onSignOut: () => void | Promise<void> }) {
  const navigate = useNavigate();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-account-trigger=""
          className="flex min-h-10 items-center justify-center gap-2.5 rounded-lg p-1 transition-colors hover:bg-hover pointer-coarse:min-h-11 pointer-coarse:min-w-11 lg:pr-2"
        >
          <span className="sr-only">Account: {user.name} ({roleLabel(user.role)})</span>
          <Avatar aria-hidden="true" className="size-8 border border-line-strong">
            <AvatarImage src={user.avatar} alt="" />
            <AvatarFallback aria-hidden="true" className="bg-surface-raised text-xs font-semibold text-fg">{initialsOf(user.name)}</AvatarFallback>
          </Avatar>
          <span aria-hidden="true" className="hidden min-w-0 text-left leading-tight lg:block">
            <span className="block max-w-40 truncate text-sm font-medium text-fg">{user.name}</span>{" "}
            <span className="block text-xs text-fg-muted">{roleLabel(user.role)}</span>
          </span>
          <ChevronDown className="hidden size-4 text-fg-muted lg:block" aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel className="space-y-0.5">
          <span className="block truncate text-sm font-medium text-fg">{user.name}</span>
          <span className="block truncate text-xs font-normal text-fg-muted">{roleLabel(user.role)} · {user.email}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => navigate("/dashboard/profile")} className="min-h-9 pointer-coarse:min-h-11">
          <UserIcon aria-hidden="true" />
          Profile
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onClick={() => void onSignOut()} className="min-h-9 pointer-coarse:min-h-11">
          <LogOut aria-hidden="true" />
          Log out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
