import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { getPermissions } from "@/lib/permissions";
import { BackupRestore } from "@/components/admin/backup-restore";

export default async function BackupRestorePage() {
  const session = await auth();
  if (!session?.user?.id) redirect("/login");
  if (!(await getPermissions(session.user.role)).has("admin:settings")) redirect("/dashboard");

  return (
    <div className="p-6 max-w-5xl mx-auto">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-900">Backup &amp; Restore</h1>
        <p className="text-sm text-gray-500 mt-1">Back up the whole database, download backups, and restore one if something goes wrong.</p>
      </div>
      <BackupRestore />
    </div>
  );
}
