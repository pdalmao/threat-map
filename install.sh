#!/usr/bin/env bash
set -euo pipefail

REPO_URL="https://github.com/pdalmao/threat-map.git"

if [ "${EUID:-$(id -u)}" -eq 0 ]; then
  DEFAULT_DIR="/opt/threat-map"
else
  DEFAULT_DIR="${HOME}/threat-map"
fi

INSTALL_DIR="${INSTALL_DIR:-$DEFAULT_DIR}"
HAS_TTY=false
if [ -r /dev/tty ] && [ -w /dev/tty ]; then
  HAS_TTY=true
fi

prompt_value() {
  local message="$1"
  local default_val="$2"
  local secret="${3:-false}"
  local reply=""

  if [ "$HAS_TTY" = true ]; then
    if [ "$secret" = true ]; then
      printf "%s" "$message" > /dev/tty
      IFS= read -rs reply < /dev/tty || reply=""
      printf "\n" > /dev/tty
    else
      printf "%s" "$message" > /dev/tty
      IFS= read -r reply < /dev/tty || reply=""
    fi
  fi

  if [ -z "$reply" ]; then
    printf "%s" "$default_val"
  else
    printf "%s" "$reply"
  fi
}

echo "==> Live Threat Map VPS Installer"

if ! command -v git >/dev/null 2>&1; then
  echo "Error: git is required. Install git first (e.g. apt install -y git) and re-run." >&2
  exit 1
fi

run_priv() {
  if [ "${EUID:-$(id -u)}" -eq 0 ]; then
    "$@"
  elif command -v sudo >/dev/null 2>&1; then
    sudo "$@"
  else
    echo "Error: root privileges or sudo required to run: $*" >&2
    exit 1
  fi
}

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker is not installed."
  if [ "$HAS_TTY" = true ] && { [ "${EUID:-$(id -u)}" -eq 0 ] || command -v sudo >/dev/null 2>&1; }; then
    answer="$(prompt_value "Install Docker using the official get.docker.com script? [Y/n]: " "Y")"
    case "$answer" in
      [Yy]|[Yy][Ee][Ss])
        curl -fsSL https://get.docker.com | run_priv sh
        if command -v systemctl >/dev/null 2>&1; then
          run_priv systemctl enable --now docker || true
        fi
        ;;
      *)
        echo "Please install Docker and Docker Compose, then re-run this script." >&2
        exit 1
        ;;
    esac
  else
    echo "Please install Docker (https://docs.docker.com/engine/install/) and Docker Compose, then re-run." >&2
    exit 1
  fi
fi

DOCKER_CMD=(docker)
if ! docker info >/dev/null 2>&1; then
  if command -v sudo >/dev/null 2>&1 && sudo docker info >/dev/null 2>&1; then
    DOCKER_CMD=(sudo docker)
  else
    echo "Error: cannot connect to the Docker daemon. Ensure Docker is running and you have permission." >&2
    exit 1
  fi
fi

if ! "${DOCKER_CMD[@]}" compose version >/dev/null 2>&1; then
  echo "Error: 'docker compose' plugin is required. Install docker-compose-plugin and re-run." >&2
  exit 1
fi

if [ -d "${INSTALL_DIR}/.git" ]; then
  echo "==> Updating existing installation in ${INSTALL_DIR}..."
  git -C "$INSTALL_DIR" pull --ff-only origin main
else
  if [ -e "$INSTALL_DIR" ] && [ -n "$(ls -A "$INSTALL_DIR" 2>/dev/null || true)" ]; then
    echo "Error: ${INSTALL_DIR} already exists and is not a git repository." >&2
    exit 1
  fi
  echo "==> Cloning ${REPO_URL} into ${INSTALL_DIR}..."
  mkdir -p "$(dirname "$INSTALL_DIR")"
  git clone "$REPO_URL" "$INSTALL_DIR"
fi

cd "$INSTALL_DIR"

WRITE_ENV=true
if [ -f ".env" ]; then
  if [ "$HAS_TTY" = true ]; then
    overwrite="$(prompt_value ".env already exists. Overwrite it? [y/N]: " "N")"
    case "$overwrite" in
      [Yy]|[Yy][Ee][Ss]) WRITE_ENV=true ;;
      *) WRITE_ENV=false ;;
    esac
  else
    WRITE_ENV=false
  fi
fi

if [ "$WRITE_ENV" = true ]; then
  PORT_VAL="${PORT:-}"
  if [ -z "$PORT_VAL" ]; then
    PORT_VAL="$(prompt_value "HTTP listen port [8080]: " "8080")"
  fi

  CF_TOKEN="${CLOUDFLARE_API_TOKEN:-}"
  if [ -z "$CF_TOKEN" ] && [ "$HAS_TTY" = true ]; then
    CF_TOKEN="$(prompt_value "Cloudflare Radar API token (optional, press Enter to skip): " "" true)"
  fi

  INGEST_VAL="${INGEST_TOKEN:-}"
  if [ -z "$INGEST_VAL" ] && [ "$HAS_TTY" = true ]; then
    INGEST_VAL="$(prompt_value "Splunk / firewall ingest Bearer token (optional, press Enter to disable): " "" true)"
  fi

  {
    printf "PORT=%s\n" "$PORT_VAL"
    printf "CLOUDFLARE_API_TOKEN=%s\n" "$CF_TOKEN"
    printf "RADAR_POLL_INTERVAL=5m\n"
    printf "RADAR_CACHE_TTL=30m\n"
    printf "INGEST_TOKEN=%s\n" "$INGEST_VAL"
    printf "PING_RATE_MIN=3.0\n"
    printf "PING_RATE_MAX=5.0\n"
    printf "MAX_SSE_CLIENTS=200\n"
  } > .env
  chmod 600 .env
  echo "==> Wrote .env (permissions 600)"
else
  PORT_VAL="$(grep -E '^PORT=' .env | head -n1 | cut -d= -f2- || echo "8080")"
  PORT_VAL="${PORT_VAL:-8080}"
  echo "==> Keeping existing .env"
fi

echo "==> Building and starting threat-map container..."
"${DOCKER_CMD[@]}" compose up -d --build

if command -v curl >/dev/null 2>&1; then
  echo "==> Waiting for health check on http://127.0.0.1:${PORT_VAL}/healthz ..."
  healthy=false
  for _ in $(seq 1 15); do
    if curl -fsS "http://127.0.0.1:${PORT_VAL}/healthz" >/dev/null 2>&1; then
      healthy=true
      break
    fi
    sleep 1
  done
  if [ "$healthy" = true ]; then
    echo "==> Health check passed!"
  else
    echo "Warning: container started, but /healthz did not respond within 15s. Check logs below." >&2
  fi
fi

cat <<EOF

Installation complete!
  Directory : ${INSTALL_DIR}
  Local URL : http://127.0.0.1:${PORT_VAL}

Useful commands:
  cd ${INSTALL_DIR}
  ${DOCKER_CMD[*]} compose logs -f
  ${DOCKER_CMD[*]} compose down
  git pull --ff-only && ${DOCKER_CMD[*]} compose up -d --build
EOF
