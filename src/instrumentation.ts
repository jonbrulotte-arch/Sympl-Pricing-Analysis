export async function register() {
  // Automatic database backups (Admin > Backup & Restore). Node.js runtime only: it uses the file system.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startBackupScheduler } = await import("@/lib/backup/scheduler");
    startBackupScheduler();
  }
}
