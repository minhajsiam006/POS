#!/usr/bin/env bash
# Automated daily MySQL backup script (keeps last 14 days).
# Cron example (runs every night at 02:30):
#   30 2 * * * /var/www/pos/deploy/backup-db.sh >> /var/www/pos/logs/backup.log 2>&1

set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
BACKUP_DIR="${APP_DIR}/backups"
mkdir -p "${BACKUP_DIR}"

# Load DB_* from .env safely
set -a
# shellcheck source=/dev/null
source "${APP_DIR}/.env"
set +a

STAMP="$(date +%Y-%m-%d_%H-%M-%S)"
FILE="${BACKUP_DIR}/${DB_NAME}_${STAMP}.sql.gz"

MYSQL_PWD="${DB_PASSWORD}" mysqldump \
  --single-transaction \
  --routines \
  --triggers \
  --quick \
  -h "${DB_HOST:-127.0.0.1}" \
  -P "${DB_PORT:-3306}" \
  -u "${DB_USER}" \
  "${DB_NAME}" | gzip > "${FILE}"

# Prune backups older than 14 days
find "${BACKUP_DIR}" -type f -name "*.sql.gz" -mtime +14 -delete
echo "[$(date -Is)] Backup saved: ${FILE}"
