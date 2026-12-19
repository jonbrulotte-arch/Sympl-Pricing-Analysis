"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ArchiveRestore, DatabaseBackup, Download, Loader2, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { LocalDateTime } from "@/components/ui/local-date-time";

interface BackupMeta {
  name: string;
  kind: "manual" | "auto" | "pre-restore" | "uploaded";
  createdAt: string;
  createdBy: string | null;
  note: string | null;
  size: number;
  totalRows: number;
}

interface Settings {
  autoEnabled: boolean;
  frequency: "daily" | "weekly";
  hour: number;
  keep: number;
  lastAutoAt: string | null;
}

interface Inspection {
  createdAt: string;
  totalRows: number;
  tables: { name: string; backup: number | null; current: number | null }[];
  report: { missingTables: string[]; newTables: string[]; droppedColumns: Record<string, string[]>; defaultedColumns: Record<string, string[]> };
}

const KIND: Record<BackupMeta["kind"], { label: string; variant: "default" | "success" | "warning" | "secondary" }> = {
  manual: { label: "Manual", variant: "default" },
  auto: { label: "Automatic", variant: "success" },
  "pre-restore": { label: "Before restore", variant: "warning" },
  uploaded: { label: "Uploaded", variant: "secondary" },
};

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const hourLabel = (h: number) => `${String(h).padStart(2, "0")}:00`;

export function BackupRestore() {
  const [backups, setBackups] = useState<BackupMeta[] | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [folder, setFolder] = useState("");
  const [serverTime, setServerTime] = useState("");
  const [job, setJob] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [note, setNote] = useState("");
  const [settingsSaved, setSettingsSaved] = useState(false);
  const [restoreTarget, setRestoreTarget] = useState<BackupMeta | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/admin/backups", { cache: "no-store" });
    if (!res.ok) {
      setMessage({ type: "error", text: "Couldn't load backups" });
      setBackups([]);
      return;
    }
    const data = await res.json();
    setBackups(data.backups);
    setSettings(data.settings);
    setFolder(data.folder);
    setServerTime(data.serverTime);
    setJob(data.job);
  }, []);

  useEffect(() => { load(); }, [load]);

  async function run(label: string, fn: () => Promise<Response>, success: (data: Record<string, unknown>) => string) {
    setBusy(label);
    setMessage(null);
    try {
      const res = await fn();
      const data = await res.json().catch(() => ({}));
      if (!res.ok) setMessage({ type: "error", text: data.error ?? `${label} failed` });
      else setMessage({ type: "success", text: success(data) });
    } catch {
      setMessage({ type: "error", text: `${label} failed: the connection was lost. Check the list before trying again.` });
    } finally {
      setBusy(null);
      load();
    }
  }

  function createBackup() {
    run(
      "Backup",
      () => fetch("/api/admin/backups", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ note }) }),
      (d) => {
        setNote("");
        const b = d.backup as BackupMeta;
        return `Backup created: ${b.totalRows.toLocaleString()} rows, ${formatSize(b.size)}.`;
      },
    );
  }

  function upload(file: File) {
    run(
      "Upload",
      () => fetch("/api/admin/backups/upload", { method: "PUT", headers: { "X-File-Name": file.name }, body: file }),
      (d) => `Uploaded ${file.name}: ${(d.backup as BackupMeta).totalRows.toLocaleString()} rows. Choose Restore on it to use it.`,
    );
  }

  function remove(b: BackupMeta) {
    if (!confirm(`Delete the backup from ${new Date(b.createdAt).toLocaleString()}? This can't be undone.`)) return;
    run("Delete", () => fetch(`/api/admin/backups/${encodeURIComponent(b.name)}`, { method: "DELETE" }), () => "Backup deleted.");
  }

  async function saveSettings(next: Settings) {
    setSettings(next);
    setSettingsSaved(false);
    const res = await fetch("/api/admin/backups/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(next),
    });
    if (!res.ok) setMessage({ type: "error", text: (await res.json().catch(() => null))?.error ?? "Couldn't save the settings" });
    else setSettingsSaved(true);
  }

  if (!backups || !settings) return <p className="text-sm text-gray-500">Loading...</p>;
  const working = !!busy || !!job;

  return (
    <div className="space-y-6">
      {message && (
        <div className={message.type === "error" ? "rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700" : "rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800"}>
          {message.text}
        </div>
      )}
      {(busy || job) && (
        <div className="flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-800">
          <Loader2 className="h-4 w-4 animate-spin shrink-0" />
          {busy ? `${busy} in progress. Large databases can take a few minutes; keep this page open.` : `Running on the server: ${job}.`}
        </div>
      )}

      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Back up now</CardTitle>
            <p className="text-xs text-gray-500">A complete copy of the database: products, history, customers, channels, projects, royalty rules, users, roles and settings.</p>
          </CardHeader>
          <CardContent className="space-y-3">
            <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional), e.g. Before price update" maxLength={500} />
            <div className="flex flex-wrap gap-2">
              <Button onClick={createBackup} disabled={working}>
                <DatabaseBackup className="h-4 w-4 mr-1.5" />
                Create Backup
              </Button>
              <Button variant="outline" onClick={() => fileInput.current?.click()} disabled={working}>
                <Upload className="h-4 w-4 mr-1.5" />
                Upload Backup File
              </Button>
              <input
                ref={fileInput}
                type="file"
                accept=".gz,application/gzip"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) upload(f);
                }}
              />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Automatic backups</CardTitle>
            <p className="text-xs text-gray-500">Server time: {serverTime.replace(/ \(.*\)$/, "")}</p>
          </CardHeader>
          <CardContent className="space-y-3">
            <label className="flex items-center gap-3 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.autoEnabled}
                onChange={(e) => saveSettings({ ...settings, autoEnabled: e.target.checked })}
                className="h-4 w-4 rounded border-gray-300 text-blue-600"
              />
              <span className="text-sm text-gray-900">Back up automatically</span>
              {settings.autoEnabled && <Badge variant="success" className="text-[10px]">On</Badge>}
            </label>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Every</label>
                <Select value={settings.frequency} onValueChange={(v) => saveSettings({ ...settings, frequency: v as Settings["frequency"] })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="daily">Day</SelectItem>
                    <SelectItem value="weekly">Week</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">At</label>
                <Select value={String(settings.hour)} onValueChange={(v) => saveSettings({ ...settings, hour: Number(v) })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {Array.from({ length: 24 }, (_, h) => (
                      <SelectItem key={h} value={String(h)}>{hourLabel(h)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-700 mb-1">Keep</label>
                <Input
                  type="number"
                  min={1}
                  max={365}
                  value={settings.keep}
                  onChange={(e) => setSettings({ ...settings, keep: Number(e.target.value) })}
                  onBlur={() => saveSettings(settings)}
                />
              </div>
            </div>
            <p className="text-xs text-gray-500">
              Keeps the newest {settings.keep} automatic backups; older ones are deleted. Manual and uploaded backups are never deleted automatically.
              {settings.lastAutoAt && <> Last automatic backup: <LocalDateTime value={settings.lastAutoAt} />.</>}
              {settingsSaved && <span className="text-green-600"> Saved.</span>}
            </p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Backups ({backups.length})</CardTitle>
          <p className="text-xs text-gray-500">Stored on the server in <code className="text-gray-700">{folder}</code>. Download copies to keep somewhere else too.</p>
        </CardHeader>
        <CardContent>
          {backups.length === 0 ? (
            <p className="text-sm text-gray-500">No backups yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-gray-200 bg-gray-50 text-left text-gray-600">
                    <th className="py-2 px-3 font-medium">Created</th>
                    <th className="py-2 px-3 font-medium">Type</th>
                    <th className="py-2 px-3 font-medium">By / note</th>
                    <th className="py-2 px-3 font-medium text-right">Rows</th>
                    <th className="py-2 px-3 font-medium text-right">Size</th>
                    <th className="py-2 px-3" />
                  </tr>
                </thead>
                <tbody>
                  {backups.map((b) => (
                    <tr key={b.name} className="border-b border-gray-100 align-top">
                      <td className="py-2 px-3 whitespace-nowrap text-gray-900"><LocalDateTime value={b.createdAt} /></td>
                      <td className="py-2 px-3 whitespace-nowrap"><Badge variant={KIND[b.kind].variant} className="whitespace-nowrap">{KIND[b.kind].label}</Badge></td>
                      <td className="py-2 px-3 text-gray-700">
                        {b.createdBy ?? (b.kind === "auto" ? "Scheduled" : "-")}
                        {b.note && <span className="block text-xs text-gray-500">{b.note}</span>}
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums">{b.totalRows.toLocaleString()}</td>
                      <td className="py-2 px-3 text-right tabular-nums whitespace-nowrap">{formatSize(b.size)}</td>
                      <td className="py-2 px-3">
                        <div className="flex justify-end gap-1">
                          <a href={`/api/admin/backups/${encodeURIComponent(b.name)}`} download>
                            <Button size="sm" variant="ghost" title="Download"><Download className="h-4 w-4" /></Button>
                          </a>
                          <Button size="sm" variant="outline" onClick={() => setRestoreTarget(b)} disabled={working}>
                            <ArchiveRestore className="h-4 w-4 mr-1" />
                            Restore
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => remove(b)} disabled={working} title="Delete">
                            <Trash2 className="h-4 w-4 text-red-600" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
        Backups contain everything in the database, including password hashes and encrypted Salsify API keys. Keep downloaded files
        somewhere secure. Encrypted API keys only work on a server with the same <code>INTEGRATION_SECRET_KEY</code>.
      </div>

      <RestoreDialog
        target={restoreTarget}
        onClose={() => setRestoreTarget(null)}
        onRestore={(b) => {
          setRestoreTarget(null);
          run(
            "Restore",
            () => fetch(`/api/admin/backups/${encodeURIComponent(b.name)}/restore`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ confirm: "RESTORE" }) }),
            (d) => `Database restored: ${Number(d.totalRows).toLocaleString()} rows. The data from before is saved as a "Before restore" backup. Reload other open pages to see the restored data.`,
          );
        }}
      />
    </div>
  );
}

function RestoreDialog({ target, onClose, onRestore }: { target: BackupMeta | null; onClose: () => void; onRestore: (b: BackupMeta) => void }) {
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState("");

  useEffect(() => {
    setInspection(null);
    setError(null);
    setTyped("");
    if (!target) return;
    let cancelled = false;
    fetch(`/api/admin/backups/${encodeURIComponent(target.name)}/inspect`, { cache: "no-store" })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) setError(data.error ?? "Couldn't read the backup");
        else setInspection(data);
      })
      .catch(() => !cancelled && setError("Couldn't read the backup"));
    return () => { cancelled = true; };
  }, [target]);

  const r = inspection?.report;
  const warnings = r
    ? [
        ...r.missingTables.map((t) => `Table ${t} isn't in this version of the app; its rows will be skipped.`),
        ...r.newTables.map((t) => `Table ${t} is newer than the backup; it will be empty after restoring.`),
        ...Object.entries(r.droppedColumns).map(([t, c]) => `${t}: ${c.join(", ")} no longer exist and will be skipped.`),
        ...Object.entries(r.defaultedColumns).map(([t, c]) => `${t}: ${c.join(", ")} aren't in the backup and will get their default values.`),
      ]
    : [];

  return (
    <Dialog open={!!target} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Restore the database</DialogTitle>
          <DialogDescription>
            Everything in the database is replaced with this backup{target && <> from <LocalDateTime value={target.createdAt} /></>}. Changes made since then are lost,
            but a backup of the current data is taken first, so this can be undone.
          </DialogDescription>
        </DialogHeader>

        {error && <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}
        {!inspection && !error && (
          <p className="flex items-center gap-2 text-sm text-gray-500"><Loader2 className="h-4 w-4 animate-spin" /> Checking the backup...</p>
        )}
        {inspection && (
          <div className="space-y-3">
            <div className="max-h-64 overflow-y-auto rounded-md border border-gray-200">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-gray-50">
                  <tr className="text-left text-gray-600">
                    <th className="py-1.5 px-3 font-medium">Table</th>
                    <th className="py-1.5 px-3 font-medium text-right">Now</th>
                    <th className="py-1.5 px-3 font-medium text-right">After restore</th>
                  </tr>
                </thead>
                <tbody>
                  {inspection.tables.map((t) => (
                    <tr key={t.name} className="border-t border-gray-100">
                      <td className="py-1 px-3 text-gray-700">{t.name}</td>
                      <td className="py-1 px-3 text-right tabular-nums text-gray-500">{t.current?.toLocaleString() ?? "-"}</td>
                      <td className={`py-1 px-3 text-right tabular-nums ${t.backup !== t.current ? "font-medium text-gray-900" : "text-gray-500"}`}>
                        {t.current == null ? "skipped" : (t.backup ?? 0).toLocaleString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {warnings.length > 0 && (
              <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 space-y-1">
                <p className="flex items-center gap-1 font-medium"><AlertTriangle className="h-3.5 w-3.5" /> This backup was made with a different version of the app:</p>
                <ul className="list-disc pl-5">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>
              </div>
            )}
            <div>
              <label className="block text-sm text-gray-700 mb-1">Type <strong>RESTORE</strong> to confirm</label>
              <Input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="RESTORE" autoComplete="off" />
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant="destructive" disabled={!inspection || typed !== "RESTORE"} onClick={() => target && onRestore(target)}>
            <ArchiveRestore className="h-4 w-4 mr-1.5" />
            Restore Database
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
