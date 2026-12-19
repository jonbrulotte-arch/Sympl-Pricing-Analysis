import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { getPermissions } from "@/lib/permissions";

/** Backup & Restore is limited to roles with Manage Settings (admin:settings). */
export async function requireBackupAdmin(): Promise<{ error: NextResponse } | { userId: string; userName: string | null }> {
  const session = await auth();
  if (!session?.user?.id) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  if (!(await getPermissions(session.user.role)).has("admin:settings"))
    return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
  return { userId: session.user.id, userName: session.user.name ?? session.user.email ?? null };
}

export function errorResponse(err: unknown, fallbackStatus = 500) {
  const message = err instanceof Error ? err.message : String(err);
  const status = err?.constructor?.name === "BackupBusyError" ? 409 : fallbackStatus;
  return NextResponse.json({ error: message }, { status });
}
