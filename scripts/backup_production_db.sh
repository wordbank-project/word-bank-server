#!/usr/bin/env bash
# Backs up the live words.db, the only data on the droplet that can't be rebuilt,
# into a dated file on this Mac, then checks the copy before keeping it.
#
# Usage (from the word-bank-server folder):
#   ./scripts/backup_production_db.sh                       # ssh host "wordbank", container "word-bank"
#   ./scripts/backup_production_db.sh <ssh-host> <container>
#   BACKUP_DIR=/some/folder ./scripts/backup_production_db.sh
#
# Backups go to ~/Backups/word-bank unless BACKUP_DIR is set. Run it before every
# deploy that touches the server, and whenever you want a fresh copy.
#
# Why not just copy words.db: the server runs SQLite in WAL mode, so recent writes
# live in a separate words.db-wal file. Copying words.db alone gave a file with no
# tables at all. This script asks SQLite itself for a complete copy (VACUUM INTO),
# which is consistent and safe while the server keeps running.
#
# Needs: ssh access to the host, and sqlite3 on this Mac (macOS ships it).
# Restore a backup: see "If something goes wrong" in deploy-production.md.

set -euo pipefail

HOST="${1:-wordbank}"
CONTAINER="${2:-word-bank}"
BACKUP_DIR="${BACKUP_DIR:-$HOME/Backups/word-bank}"
# Paths inside the container. DB_PATH in the server's Dockerfile.
REMOTE_DB="${REMOTE_DB:-/app/data/words.db}"
REMOTE_TMP="${REMOTE_TMP:-/tmp/words-backup.db}"

if ! command -v sqlite3 >/dev/null 2>&1; then
  echo "sqlite3 is not installed on this machine; it's needed to check the backup." >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"
FILE="$BACKUP_DIR/words-backup-$(date +%Y%m%d-%H%M%S).db"
# Written under a temporary name and only renamed once it passes the checks, so a
# failed or half-finished run never leaves something that looks like a backup.
PARTIAL="$FILE.partial"
trap 'rm -f "$PARTIAL"' EXIT

echo "==> Making a complete copy inside '$CONTAINER' on '$HOST'..."
ssh "$HOST" "docker exec -i '$CONTAINER' node - '$REMOTE_DB' '$REMOTE_TMP'" <<'JS'
const { DatabaseSync } = require("node:sqlite");
const [source, target] = process.argv.slice(2);
require("node:fs").rmSync(target, { force: true });
new DatabaseSync(source, { readOnly: true }).exec(`VACUUM INTO '${target}'`);
JS

echo "==> Downloading it..."
ssh "$HOST" "docker exec '$CONTAINER' cat '$REMOTE_TMP'" > "$PARTIAL"
ssh "$HOST" "docker exec '$CONTAINER' rm -f '$REMOTE_TMP'" || true

echo "==> Checking it..."
INTEGRITY="$(sqlite3 "$PARTIAL" "PRAGMA integrity_check;" 2>&1 || true)"
COUNT="$(sqlite3 "$PARTIAL" "SELECT count(*) FROM words;" 2>/dev/null || true)"
if [[ "$INTEGRITY" != "ok" || ! "$COUNT" =~ ^[0-9]+$ || "$COUNT" -eq 0 ]]; then
  echo "Backup FAILED the check, nothing was kept." >&2
  echo "  integrity: ${INTEGRITY:-<none>}" >&2
  echo "  words:     ${COUNT:-<no words table>}" >&2
  exit 1
fi

mv "$PARTIAL" "$FILE"
echo "==> Done: $COUNT words, $(du -h "$FILE" | cut -f1)"
echo "    $FILE"

echo "==> Opening the backup folder..."
open "$BACKUP_DIR"
