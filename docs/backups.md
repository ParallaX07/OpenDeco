# Backups

Every night, and at start if today's backup is missing, the panel writes two files to the `backups` folder of its data directory (`/data` in Docker, `/var/lib/opendeco` under systemd, the `data` folder next to the program otherwise) and keeps the newest 14 of each (a panel running the fake Deco writes to `backups/fake` instead):

- `deco-panel-YYYY-MM-DD.sqlite`: a copy of the panel's database (SQLite online backup).
- `snapshot-YYYY-MM-DD.json`: a reference copy of router settings the panel already holds; the backup reads nothing from the Deco. For each kind of read it takes the newer of what the panel has read since it started and the last copy saved before a write, with its time (`readAt`) and where it came from (`source`). So it is not a full or fresh copy: a settings page nobody has opened since the last start, and never written to, is missing, and a backup made right after a start holds only the saved copies.

The `.sqlite` copy contains your Wi-Fi passwords (and may hold other secrets), like the database itself, so keep it private. The JSON file has the passwords removed, but still holds private details such as network names and device addresses.

To restore the database of a live panel (the fake one is `deco-panel.fake.db`), replace the date and run one of these.

Docker (to copy backups off the machine: `docker compose cp deco-panel:/data/backups ./backups`):

```bash
docker compose stop
docker compose run --rm --no-deps deco-panel sh -c \
  'cp /data/backups/deco-panel-YYYY-MM-DD.sqlite /data/deco-panel.db && rm -f /data/deco-panel.db-wal /data/deco-panel.db-shm'
docker compose -f compose.yaml -f compose.live.yaml up -d
```

systemd:

```bash
sudo systemctl stop opendeco
sudo cp /var/lib/opendeco/backups/deco-panel-YYYY-MM-DD.sqlite /var/lib/opendeco/deco-panel.db
sudo rm -f /var/lib/opendeco/deco-panel.db-wal /var/lib/opendeco/deco-panel.db-shm
sudo chown opendeco:opendeco /var/lib/opendeco/deco-panel.db
sudo systemctl start opendeco
```

Windows (stop the panel first, then in the panel's folder):

```powershell
Copy-Item data\backups\deco-panel-YYYY-MM-DD.sqlite data\deco-panel.db
Remove-Item data\deco-panel.db-wal, data\deco-panel.db-shm -ErrorAction SilentlyContinue
```

A restored panel starts with writes stopped, because the settings, a newer stop or a newer login lock may have changed since that night. The login lock and any unfinished write jobs of that night come back too, and newer ones are gone. Check the Deco's settings (in the panel or the Deco app) before you clear the stop. Don't use a restore to get around a lock or a stop.

The JSON file is for re-entering settings by hand, in the panel or the Deco app. The panel never sends it to the router.
