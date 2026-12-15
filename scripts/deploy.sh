#!/usr/bin/env bash

set -Eeuo pipefail

readonly APP_DIR="${CONSTRUCTION_OS_DEPLOY_DIR:-/opt/construction-os}"
readonly COMPOSE_FILE="compose.staging.yaml"
readonly PUBLIC_HEALTH_URL="https://185-143-145-25.sslip.io/api/v1/health/ready"

ensure_server_dependencies() {
  if command -v docker >/dev/null 2>&1 \
    && docker compose version >/dev/null 2>&1 \
    && command -v openssl >/dev/null 2>&1; then
    systemctl enable --now docker
    return
  fi

  if [[ "$(id -u)" -ne 0 ]] || ! command -v apt-get >/dev/null 2>&1; then
    echo "Automatic dependency installation requires root on Debian or Ubuntu." >&2
    exit 1
  fi

  export DEBIAN_FRONTEND=noninteractive
  apt-get update
  apt-get install --yes ca-certificates curl openssl

  if ! command -v docker >/dev/null 2>&1 \
    || ! docker compose version >/dev/null 2>&1; then
    # shellcheck disable=SC1091
    . /etc/os-release
    case "${ID:-}" in
      debian | ubuntu) ;;
      *)
        echo "Automatic Docker installation supports Debian and Ubuntu only." >&2
        exit 1
        ;;
    esac

    install -m 0755 -d /etc/apt/keyrings
    curl -fsSL "https://download.docker.com/linux/${ID}/gpg" \
      -o /etc/apt/keyrings/docker.asc
    chmod a+r /etc/apt/keyrings/docker.asc
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/${ID} ${VERSION_CODENAME} stable" \
      >/etc/apt/sources.list.d/docker.list
    apt-get update
    apt-get install --yes \
      docker-ce \
      docker-ce-cli \
      containerd.io \
      docker-buildx-plugin \
      docker-compose-plugin
  fi

  systemctl enable --now docker
}

# A restored VPS may lag behind the fresh Actions checkout, breaking TLS.
check_release_clock() {
  local release now host header stamp delta
  release="$(stat -c %Y "$0")"
  now="$(date +%s)"
  if (( release <= now + 300 )); then
    return
  fi
  echo "Server clock behind release by $((release - now)) seconds."
  if systemctl is-active --quiet chrony || systemctl is-active --quiet chronyd; then
    chronyc online || true
    chronyc burst 4/4 || true
  elif systemctl is-active --quiet systemd-timesyncd; then
    systemctl restart systemd-timesyncd || true
  else
    timedatectl set-ntp true || true
  fi
  for _ in $(seq 1 12); do
    sleep 2
    if (( release <= $(date +%s) + 300 )); then
      echo "Clock recovered via NTP."
      return
    fi
  done
  # Only advance a stale clock if two independent TLS-verified origin
  # dates agree with each other and the fresh CI checkout.
  local first=0
  for host in github.com www.google.com www.cloudflare.com; do
    header="$(curl -fsSI --max-time 8 -H 'Cache-Control: no-cache' "https://$host/" |
      awk 'tolower($1)=="date:" {$1=""; sub(/\r$/, ""); print; exit}')" || continue
    [[ -n "$header" ]] || continue
    stamp="$(date -u -d "$header" +%s)" || continue
    (( stamp >= release && stamp <= release + 900 )) || continue
    if (( first > 0 )); then
      delta=$((stamp - first))
      if (( delta >= -30 && delta <= 30 && stamp > $(date +%s) + 300 )); then
        date -u -s "@$stamp"
        echo "Clock advanced after independent HTTPS time checks."
        return
      fi
    fi
    first="$stamp"
  done
  if (( release > $(date +%s) + 300 )); then
    echo "Clock still behind release; check VPS time synchronization." >&2
    exit 1
  fi
}

check_release_clock
ensure_server_dependencies
cd "${APP_DIR}"

if [[ ! -f .env ]]; then
  umask 077
  database_password="$(openssl rand -hex 24)"
  jwt_secret="$(openssl rand -hex 32)"
  cat >.env <<EOF
CONSTRUCTION_OS_ENVIRONMENT=staging
CONSTRUCTION_OS_SECRET_KEY=${jwt_secret}
CONSTRUCTION_OS_DATABASE_URL=postgresql+asyncpg://construction:${database_password}@db:5432/construction
CONSTRUCTION_OS_REDIS_URL=redis://redis:6379/0
CONSTRUCTION_OS_LOG_LEVEL=INFO
CONSTRUCTION_OS_DOCUMENT_STORAGE_PATH=/var/lib/construction-os/documents
CONSTRUCTION_OS_MAX_DOCUMENT_SIZE_MB=200
CONSTRUCTION_OS_DOCUMENT_UPLOAD_TOKEN_EXPIRE_MINUTES=10
CONSTRUCTION_OS_PUBLIC_API_URL=https://185-143-145-25.sslip.io/api/v1
CONSTRUCTION_OS_CORS_ALLOWED_ORIGINS=https://buildos.top,https://www.buildos.top,https://construction-os-dashboard.hlpumg.chatgpt.site
CONSTRUCTION_OS_POSTGRES_DB=construction
CONSTRUCTION_OS_POSTGRES_USER=construction
CONSTRUCTION_OS_POSTGRES_PASSWORD=${database_password}
CONSTRUCTION_OS_BIND_ADDRESS=0.0.0.0
CONSTRUCTION_OS_PORT=8000
EOF
elif ! grep -qx "CONSTRUCTION_OS_ENVIRONMENT=staging" .env; then
  echo "Existing .env is not a staging environment; deployment stopped." >&2
  exit 1
fi

if grep -q '^CONSTRUCTION_OS_MAX_DOCUMENT_SIZE_MB=' .env; then
  sed -i 's/^CONSTRUCTION_OS_MAX_DOCUMENT_SIZE_MB=.*/CONSTRUCTION_OS_MAX_DOCUMENT_SIZE_MB=200/' .env
else
  echo 'CONSTRUCTION_OS_MAX_DOCUMENT_SIZE_MB=200' >>.env
fi
if ! grep -q '^CONSTRUCTION_OS_DOCUMENT_STORAGE_PATH=' .env; then
  echo 'CONSTRUCTION_OS_DOCUMENT_STORAGE_PATH=/var/lib/construction-os/documents' >>.env
fi
if ! grep -q '^CONSTRUCTION_OS_DOCUMENT_UPLOAD_TOKEN_EXPIRE_MINUTES=' .env; then
  echo 'CONSTRUCTION_OS_DOCUMENT_UPLOAD_TOKEN_EXPIRE_MINUTES=10' >>.env
fi
if ! grep -q '^CONSTRUCTION_OS_PUBLIC_API_URL=' .env; then
  echo 'CONSTRUCTION_OS_PUBLIC_API_URL=https://185-143-145-25.sslip.io/api/v1' >>.env
fi
if grep -q '^CONSTRUCTION_OS_CORS_ALLOWED_ORIGINS=' .env; then
  sed -i 's|^CONSTRUCTION_OS_CORS_ALLOWED_ORIGINS=.*|CONSTRUCTION_OS_CORS_ALLOWED_ORIGINS=https://buildos.top,https://www.buildos.top,https://construction-os-dashboard.hlpumg.chatgpt.site|' .env
else
  echo 'CONSTRUCTION_OS_CORS_ALLOWED_ORIGINS=https://buildos.top,https://www.buildos.top,https://construction-os-dashboard.hlpumg.chatgpt.site' >>.env
fi

chmod 600 .env

if [[ -n "$(docker compose -f "${COMPOSE_FILE}" ps -q db)" ]]; then
  export CONSTRUCTION_OS_BACKUP_DIR="${CONSTRUCTION_OS_BACKUP_DIR:-/var/backups/construction-os}"
  snapshot="$(bash scripts/backup.sh)"
  bash scripts/verify-restore.sh "${snapshot}"
fi

docker compose -f "${COMPOSE_FILE}" build --pull api
# Existing volumes were created by the former root process. Preserve files and
# grant the new dedicated runtime user access before starting the new image.
docker compose -f "${COMPOSE_FILE}" run --rm --no-deps --user 0:0 --cap-add CHOWN --cap-add DAC_OVERRIDE api \
  chown -R 10001:10001 /var/lib/construction-os/documents
docker compose -f "${COMPOSE_FILE}" up -d db redis
docker compose -f "${COMPOSE_FILE}" run --rm api alembic upgrade head
docker compose -f "${COMPOSE_FILE}" up -d --remove-orphans
# Tar may replace a bind-mounted Caddyfile with a new inode.
if ! docker compose -f "${COMPOSE_FILE}" exec -T caddy cat /etc/caddy/Caddyfile | cmp -s Caddyfile -; then
  docker compose -f "${COMPOSE_FILE}" up -d --no-deps --force-recreate caddy
fi
docker compose -f "${COMPOSE_FILE}" exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile


api_is_healthy=false
for _ in $(seq 1 18); do
  if docker compose -f "${COMPOSE_FILE}" exec -T api \
    python -c \
    "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/v1/health/ready', timeout=12)"; then
    api_is_healthy=true
    break
  fi
  sleep 5
done

if [[ "${api_is_healthy}" != true ]]; then
  docker compose -f "${COMPOSE_FILE}" ps
  docker compose -f "${COMPOSE_FILE}" logs --tail=100 api
  echo "Construction OS API did not become healthy in time." >&2
  exit 1
fi

for _ in $(seq 1 24); do
  if curl --fail --silent --show-error --max-time 10 "${PUBLIC_HEALTH_URL}" >/dev/null; then
    docker compose -f "${COMPOSE_FILE}" ps
    docker compose -f "${COMPOSE_FILE}" exec -T api sh -c '
      set -- $(df -kP /var/lib/construction-os/documents | tail -n 1)
      printf "Document storage: total=%sKB used=%sKB available=%sKB usage=%s\n" "$2" "$3" "$4" "$5"
      du -sh /var/lib/construction-os/documents 2>/dev/null | awk "{print \"Stored documents: \" \$1}"
    '
    echo "Maximum PDF upload size: 200 MB."
    echo "Construction OS deployment is healthy at ${PUBLIC_HEALTH_URL}."
    exit 0
  fi
  sleep 5
done

docker compose -f "${COMPOSE_FILE}" ps
docker compose -f "${COMPOSE_FILE}" logs --tail=100 caddy
echo "Construction OS HTTPS endpoint did not become healthy in time." >&2
exit 1

