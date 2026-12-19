"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOut } from "next-auth/react";
import { SidebarBrand } from "@/components/branding/branding";
import {
  LayoutDashboard,
  Building2,
  Upload,
  Settings,
  Users,
  LogOut,
  ChevronLeft,
  ChevronRight,
  DollarSign,
  BarChart3,
  Package,
  FolderKanban,
  ScrollText,
  Bug,
  Bell,
  Settings as SettingsIcon,
  ClipboardList,
  Shield,
  Calculator,
  LifeBuoy,
  DatabaseBackup,
} from "lucide-react";
import { cn, getInitials } from "@/lib/utils";
import { useState } from "react";
import type { SafeUser, Permission } from "@/types";

const navItems: { href: string; label: string; icon: React.ElementType; permission: Permission | null }[] = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard, permission: null },
  { href: "/products", label: "Products", icon: Package, permission: "module:products" },
  { href: "/customers", label: "Customers", icon: Building2, permission: "module:customers" },
  { href: "/projects", label: "Projects", icon: FolderKanban, permission: "module:projects" },
  { href: "/single-sku", label: "Single SKU Analysis", icon: Calculator, permission: "module:singleSku" },
  { href: "/royalty-rules", label: "Royalty Rules", icon: DollarSign, permission: "module:royalties" },
  { href: "/activity-log", label: "Activity Log", icon: ClipboardList, permission: "module:activityLog" },
  { href: "/help", label: "Help & Docs", icon: LifeBuoy, permission: null },
];

const adminNavItems: { href: string; label: string; icon: React.ElementType; permission: Permission | null }[] = [
  { href: "/admin/users", label: "Users", icon: Users, permission: "admin:users" },
  { href: "/admin/roles", label: "Roles", icon: Shield, permission: "admin:roles" },
  { href: "/admin/settings", label: "Settings", icon: Settings, permission: "admin:settings" },
  { href: "/admin/backup", label: "Backup & Restore", icon: DatabaseBackup, permission: "admin:settings" },
];

interface SidebarProps {
  user: SafeUser;
  grantedPermissions: Set<Permission>;
  salsifyDebugEnabled?: boolean;
}

export function Sidebar({ user, grantedPermissions, salsifyDebugEnabled = false }: SidebarProps) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);

  return (
    <aside
      className={cn(
        "flex flex-col h-screen bg-gray-900 text-white transition-all duration-200 shrink-0",
        collapsed ? "w-16" : "w-56"
      )}
    >
      {/* Logo */}
      <div className="flex items-center h-14 px-4 border-b border-gray-700">
        <SidebarBrand collapsed={collapsed} />
      </div>

      {/* Nav */}
      <nav className="flex-1 overflow-y-auto py-4 space-y-1 px-2">
        {navItems
          .filter(({ permission }) => permission === null || grantedPermissions.has(permission))
          .map(({ href, label, icon: Icon }) => (
          <Link
            key={href}
            href={href}
            className={cn(
              "flex items-center gap-3 rounded-lg px-2 py-2 text-sm font-medium transition-colors",
              pathname.startsWith(href)
                ? "bg-blue-600 text-white"
                : "text-gray-300 hover:bg-gray-800 hover:text-white"
            )}
          >
            <Icon className="h-5 w-5 shrink-0" />
            {!collapsed && <span>{label}</span>}
          </Link>
        ))}

        {(() => {
          const visibleAdminItems = adminNavItems.filter(({ permission }) =>
            permission === null || grantedPermissions.has(permission)
          );
          if (salsifyDebugEnabled && grantedPermissions.has("admin:settings")) {
            visibleAdminItems.push({ href: "/admin/salsify-debug", label: "Salsify Debug", icon: Bug, permission: "admin:settings" });
            visibleAdminItems.push({ href: "/admin/salsify-log", label: "Salsify Log", icon: ScrollText, permission: "admin:settings" });
          }
          if (visibleAdminItems.length === 0) return null;
          return (
            <>
              <div className={cn("pt-4 pb-1", collapsed ? "px-0" : "px-2")}>
                {!collapsed && (
                  <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Admin</p>
                )}
              </div>
              {visibleAdminItems.map(({ href, label, icon: Icon }) => (
                <Link
                  key={href}
                  href={href}
                  className={cn(
                    "flex items-center gap-3 rounded-lg px-2 py-2 text-sm font-medium transition-colors",
                    pathname.startsWith(href)
                      ? "bg-blue-600 text-white"
                      : "text-gray-300 hover:bg-gray-800 hover:text-white"
                  )}
                >
                  <Icon className="h-5 w-5 shrink-0" />
                  {!collapsed && <span>{label}</span>}
                </Link>
              ))}
            </>
          );
        })()}
      </nav>

      {/* User section */}
      <div className="border-t border-gray-700 p-3">
        <div className={cn("flex items-center gap-3", collapsed && "justify-center")}>
          <Link href="/profile" className="flex items-center gap-3 min-w-0 flex-1 group">
            <div className="flex-shrink-0 h-8 w-8 rounded-full bg-blue-500 flex items-center justify-center text-xs font-bold text-white">
              {getInitials(user.name)}
            </div>
            {!collapsed && (
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-white truncate group-hover:underline">{user.name}</p>
                <p className="text-xs text-gray-400 truncate">{user.role}</p>
              </div>
            )}
          </Link>
        </div>
        {!collapsed && (
          <div className="mt-3 flex items-center gap-2">
            <button
              className="p-1.5 rounded-md text-gray-400 hover:text-white hover:bg-gray-800"
              title="Notifications"
            >
              <Bell className="h-4 w-4" />
            </button>
            <Link
              href="/profile"
              className="p-1.5 rounded-md text-gray-400 hover:text-white hover:bg-gray-800"
              title="Settings"
            >
              <SettingsIcon className="h-4 w-4" />
            </Link>
            <button
              onClick={() => signOut({ callbackUrl: "/login" })}
              className="p-1.5 rounded-md text-gray-400 hover:text-white hover:bg-gray-800"
              title="Sign out"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>

      {/* Collapse toggle */}
      <button
        onClick={() => setCollapsed(!collapsed)}
        className="flex items-center justify-center h-8 border-t border-gray-700 text-gray-400 hover:text-white hover:bg-gray-800 transition-colors"
      >
        {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
      </button>
    </aside>
  );
}
