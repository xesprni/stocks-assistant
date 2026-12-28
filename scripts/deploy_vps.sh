#!/usr/bin/env bash
set -Eeuo pipefail

# One-command Ubuntu/Debian deployment for Stocks Assistant.
# Defaults assume you created the subdomain stocks.sgsedggs.xyz in Namecheap.
#
# Usage:
#   sudo DOMAIN=stocks.sgsedggs.xyz EMAIL=you@example.com bash scripts/deploy_vps.sh
#
# Optional overrides:
#   DOMAIN=stocks.sgsedggs.xyz
#   REPO_URL=https://github.com/xesprni/stocks-assistant.git
#   REPO_REF=main
#   APP_DIR=/opt/stocks-assistant
#   APP_USER=stocks
#   PYTHON_BIN=/usr/bin/python3.12
#   BACKEND_PORT=8000
#   LOG_DIR=/var/log/stocks-assistant-deploy
#   DEPLOY_DEBUG=1

DOMAIN="${DOMAIN:-stocks.sgsedggs.xyz}"
REPO_URL="${REPO_URL:-https://github.com/xesprni/stocks-assistant.git}"
REPO_REF="${REPO_REF:-main}"
APP_DIR="${APP_DIR:-/opt/stocks-assistant}"
APP_USER="${APP_USER:-stocks}"
PYTHON_BIN="${PYTHON_BIN:-python3}"
BACKEND_PORT="${BACKEND_PORT:-8000}"
DATA_DIR="${DATA_DIR:-/var/lib/stocks-assistant}"
DB_PATH="${DB_PATH:-$DATA_DIR/stocks-assistant.db}"
WEBROOT="${WEBROOT:-/var/www/stocks-assistant-certbot}"
NGINX_CONF="${NGINX_CONF:-/etc/nginx/sites-enabled/zz-stocks-assistant.conf}"
LEGACY_NGINX_CONF="${LEGACY_NGINX_CONF:-/etc/nginx/conf.d/stocks-assistant.conf}"
EMAIL="${EMAIL:-}"
NODE_MAJOR_REQUIRED="${NODE_MAJOR_REQUIRED:-20}"
LOG_DIR="${LOG_DIR:-/var/log/stocks-assistant-deploy}"
LOG_FILE="${LOG_FILE:-}"
TOTAL_STEPS=13
STEP=0
CURRENT_STEP="startup"

timestamp() {
  date '+%Y-%m-%d %H:%M:%S'
}

init_logging() {
  if [[ -z "$LOG_FILE" ]]; then
    install -d -m 755 "$LOG_DIR"
    LOG_FILE="$LOG_DIR/deploy-$(date '+%Y%m%d-%H%M%S').log"
  else
    install -d -m 755 "$(dirname "$LOG_FILE")"
  fi
  touch "$LOG_FILE"
  chmod 640 "$LOG_FILE" || true
  exec > >(tee -a "$LOG_FILE") 2>&1

  if [[ "${DEPLOY_DEBUG:-0}" == "1" ]]; then
    export PS4='+ ${BASH_SOURCE}:${LINENO}: '
    set -x
  fi
}

log() {
  printf '\n\033[1;32m==>\033[0m [%s] %s\n' "$(timestamp)" "$*"
}

warn() {
  printf '\n\033[1;33mWARN:\033[0m [%s] %s\n' "$(timestamp)" "$*" >&2
}

die() {
  printf '\n\033[1;31mERROR:\033[0m [%s] %s\n' "$(timestamp)" "$*" >&2
  if [[ -n "${LOG_FILE:-}" ]]; then
    printf 'Log file: %s\n' "$LOG_FILE" >&2
  fi
  exit 1
}

print_progress() {
  local label="$1"
  local percent=$((STEP * 100 / TOTAL_STEPS))
  printf '\n\033[1;36m[%02d/%02d %3d%%]\033[0m %s\n' "$STEP" "$TOTAL_STEPS" "$percent" "$label"
}

run_step() {
  CURRENT_STEP="$1"
  shift
  local started_at=$SECONDS
  STEP=$((STEP + 1))
  print_progress "$CURRENT_STEP"
  "$@"
  log "Completed: $CURRENT_STEP ($((SECONDS - started_at))s)"
}

on_error() {
  local exit_code=$?
  local line_no="${1:-unknown}"
  local command="${2:-unknown}"

  set +x
  printf '\n\033[1;31mDEPLOYMENT FAILED\033[0m\n' >&2
  printf 'Step: %s/%s - %s\n' "$STEP" "$TOTAL_STEPS" "$CURRENT_STEP" >&2
  printf 'Exit code: %s\n' "$exit_code" >&2
  printf 'Line: %s\n' "$line_no" >&2
  printf 'Command: %s\n' "$command" >&2
  if [[ -n "${LOG_FILE:-}" ]]; then
    printf 'Log file: %s\n' "$LOG_FILE" >&2
    printf '\nLast 40 log lines:\n' >&2
    tail -n 40 "$LOG_FILE" >&2 || true
  fi
  exit "$exit_code"
}

need_root() {
  if [[ "${EUID}" -ne 0 ]]; then
    die "Run this script as root, for example: sudo DOMAIN=$DOMAIN bash $0"
  fi
}

ensure_git_safe_directory() {
  if [[ ! -d "$APP_DIR/.git" ]]; then
    return
  fi

  local configured=""
  configured="$(git config --global --get-all safe.directory 2>/dev/null || true)"
  if printf '%s\n' "$configured" | grep -Fxq "$APP_DIR"; then
    return
  fi
  if printf '%s\n' "$configured" | grep -Fxq "*"; then
    return
  fi

  log "Registering $APP_DIR as a safe Git directory for root"
  git config --global --add safe.directory "$APP_DIR"
}

detect_os() {
  if [[ ! -r /etc/os-release ]]; then
    die "Cannot detect OS. This script supports Ubuntu/Debian."
  fi
  # shellcheck disable=SC1091
  . /etc/os-release
  case "${ID:-}" in
    ubuntu|debian) ;;
    *) die "Unsupported OS '${ID:-unknown}'. This script supports Ubuntu/Debian." ;;
  esac
  log "Detected ${PRETTY_NAME:-$ID}"
}

print_plan() {
  log "Starting Stocks Assistant deployment"
  cat <<EOF
Domain:      $DOMAIN
Repository:  $REPO_URL
Branch/tag:  $REPO_REF
App dir:     $APP_DIR
Data dir:    $DATA_DIR
DB path:     $DB_PATH
Backend:     127.0.0.1:$BACKEND_PORT
Nginx conf:  $NGINX_CONF
Log file:    $LOG_FILE
EOF
}

apt_install_base() {
  log "Installing system packages"
  apt-get update
  DEBIAN_FRONTEND=noninteractive apt-get install -y \
    bubblewrap \
    ca-certificates \
    certbot \
    curl \
    git \
    gnupg \
    nginx \
    python3 \
    python3-pip \
    python3-venv \
    build-essential
}

ensure_python() {
  command -v "$PYTHON_BIN" >/dev/null 2>&1 || die "Python interpreter not found: $PYTHON_BIN"
  local interpreters=("$PYTHON_BIN")
  local interpreter
  if [[ -e "$APP_DIR/.venv" ]]; then
    [[ -x "$APP_DIR/.venv/bin/python" ]] || die "Invalid existing virtual environment: $APP_DIR/.venv. Rebuild it with Python 3.12+."
    interpreters+=("$APP_DIR/.venv/bin/python")
  fi
  # 在源码切换和依赖安装前检查旧环境，避免留下半更新部署。
  for interpreter in "${interpreters[@]}"; do
    "$interpreter" - <<'PYTHON' || die "Python 3.12+ is required. Set PYTHON_BIN and rebuild any older $APP_DIR/.venv before updating."
import sys
if sys.version_info < (3, 12):
    raise SystemExit(f"Unsupported Python {sys.version.split()[0]}: {sys.executable}")
print(f"Python {sys.version.split()[0]}: {sys.executable}")
PYTHON
  done
}

ensure_node() {
  local major=""
  if command -v node >/dev/null 2>&1; then
    major="$(node -p "process.versions.node.split('.')[0]" 2>/dev/null || true)"
  fi
  if [[ -n "$major" && "$major" -ge "$NODE_MAJOR_REQUIRED" ]]; then
    log "Node.js $(node --version) is already installed"
    return
  fi

  log "Installing Node.js ${NODE_MAJOR_REQUIRED}.x from signed NodeSource APT repository"
  install -d -m 755 /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
    | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
  chmod 644 /etc/apt/keyrings/nodesource.gpg
  cat >/etc/apt/sources.list.d/nodesource.list <<EOF
deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_${NODE_MAJOR_REQUIRED}.x nodistro main
EOF
  apt-get update
  DEBIAN_FRONTEND=noninteractive apt-get install -y nodejs
  node --version
  npm --version
}

ensure_user_and_dirs() {
  log "Preparing service user and directories"
  if ! id "$APP_USER" >/dev/null 2>&1; then
    useradd --system --home "$DATA_DIR" --create-home --shell /usr/sbin/nologin "$APP_USER"
  fi
  install -d -o "$APP_USER" -g "$APP_USER" -m 750 "$DATA_DIR"
  # 应用源码、虚拟环境和运维脚本由 root 拥有且对运行用户只读，阻断服务账号到本地 root 的提权链。
  install -d -o root -g root -m 755 "$APP_DIR"
  install -d -m 755 "$WEBROOT"
  install -d -m 755 "$(dirname "$NGINX_CONF")"
}

disable_legacy_nginx_conf() {
  if [[ "$LEGACY_NGINX_CONF" == "$NGINX_CONF" || ! -f "$LEGACY_NGINX_CONF" ]]; then
    return
  fi

  local backup="${LEGACY_NGINX_CONF}.bak.$(date '+%Y%m%d-%H%M%S')"
  warn "Moving legacy Nginx config out of conf.d to avoid stealing the default 443 server: $backup"
  mv "$LEGACY_NGINX_CONF" "$backup"
}

deploy_source() {
  log "Deploying source from $REPO_URL ($REPO_REF)"
  if [[ -d "$APP_DIR/.git" ]]; then
    ensure_git_safe_directory
    git -C "$APP_DIR" fetch --depth 1 origin "$REPO_REF"
    git -C "$APP_DIR" reset --hard "origin/$REPO_REF"
  elif [[ -e "$APP_DIR" && -n "$(find "$APP_DIR" -mindepth 1 -maxdepth 1 2>/dev/null)" ]]; then
    die "$APP_DIR exists and is not a git checkout. Move it away or set APP_DIR to a new path."
  else
    git clone --depth 1 --branch "$REPO_REF" "$REPO_URL" "$APP_DIR"
  fi
}

build_backend() {
  log "Installing backend dependencies"
  if [[ ! -x "$APP_DIR/.venv/bin/python" ]]; then
    "$PYTHON_BIN" -m venv "$APP_DIR/.venv"
  fi
  "$APP_DIR/.venv/bin/python" -m pip install --upgrade pip setuptools wheel
  "$APP_DIR/.venv/bin/python" -m pip install -e "$APP_DIR"
}

build_frontend() {
  log "Building frontend"
  npm --prefix "$APP_DIR/frontend" ci
  npm --prefix "$APP_DIR/frontend" run build
}

fix_permissions() {
  log "Fixing file ownership"
  # 代码与虚拟环境归 root 只读拥有，仅运行数据目录交由低权服务账号写入。
  chown -R root:root "$APP_DIR"
  chmod -R a+rX,go-w "$APP_DIR"
  chown -R "$APP_USER:$APP_USER" "$DATA_DIR"
  chmod 750 "$DATA_DIR"
}

write_systemd_service() {
  log "Writing systemd service"
  cat >/etc/systemd/system/stocks-assistant.service <<EOF
[Unit]
Description=Stocks Assistant FastAPI backend
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$APP_USER
Group=$APP_USER
WorkingDirectory=$APP_DIR
Environment=STOCKS_ASSISTANT_DB_PATH=$DB_PATH
Environment=PYTHONUNBUFFERED=1
ExecStart=$APP_DIR/.venv/bin/uvicorn app.main:app --host 127.0.0.1 --port $BACKEND_PORT --proxy-headers --forwarded-allow-ips=127.0.0.1
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true
ProtectSystem=strict
ReadOnlyPaths=$APP_DIR
ReadWritePaths=$DATA_DIR

[Install]
WantedBy=multi-user.target
EOF

  systemctl daemon-reload
  systemctl enable --now stocks-assistant.service
}

write_temporary_nginx() {
  log "Writing temporary Nginx config for ACME challenge"
  disable_legacy_nginx_conf
  cat >"$NGINX_CONF" <<EOF
server {
    listen 80;
    server_name $DOMAIN;
    access_log off;

    root $WEBROOT;

    location /.well-known/acme-challenge/ {
        root $WEBROOT;
    }

    location / {
        return 200 "stocks-assistant certificate challenge endpoint\\n";
        add_header Content-Type text/plain;
    }
}
EOF
  nginx -t
  systemctl reload nginx
}

issue_certificate() {
  log "Issuing Let's Encrypt certificate for $DOMAIN"
  local cert_args=(certonly --webroot -w "$WEBROOT" -d "$DOMAIN" --agree-tos --non-interactive)
  if [[ -n "$EMAIL" ]]; then
    cert_args+=(--email "$EMAIL")
  else
    warn "EMAIL is empty; registering Let's Encrypt account without email."
    cert_args+=(--register-unsafely-without-email)
  fi
  certbot "${cert_args[@]}"
}

write_final_nginx() {
  log "Writing final Nginx config"
  disable_legacy_nginx_conf
  cat >"$NGINX_CONF" <<EOF
log_format stocks_safe '\$remote_addr [\$time_local] "\$request_method \$uri \$server_protocol" \$status \$body_bytes_sent';
map \$uri \$stocks_log_request {
    default 1;
    /callback 0;
    ~^/api/v1/mcp/oauth/callback/ 0;
}
map \$request_uri \$stocks_callback_cache {
    default "";
    ~^/callback(?:[?]|\$) no-store;
}
limit_req_zone \$binary_remote_addr zone=stocks_auth_limit:10m rate=10r/m;
server {
    listen 80;
    server_name $DOMAIN;
    server_tokens off;
    access_log /var/log/nginx/access.log stocks_safe if=\$stocks_log_request;

    location /.well-known/acme-challenge/ {
        root $WEBROOT;
    }

    location / {
        return 301 https://\$host\$request_uri;
    }
}

server {
    listen 443 ssl http2;
    server_name $DOMAIN;
    server_tokens off;

    ssl_certificate /etc/letsencrypt/live/$DOMAIN/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/$DOMAIN/privkey.pem;

    root $APP_DIR/frontend/dist;
    index index.html;
    client_max_body_size 10m;

    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header X-Frame-Options "DENY" always;
    add_header Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'" always;
    access_log /var/log/nginx/access.log stocks_safe if=\$stocks_log_request;
    add_header Referrer-Policy "no-referrer" always;
    add_header Cache-Control \$stocks_callback_cache always;

    location = /api/v1/auth/login {
        limit_req zone=stocks_auth_limit burst=10 nodelay;
        proxy_pass http://127.0.0.1:$BACKEND_PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$http_host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$remote_addr;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }

    # 不在 location /api/ 内写 add_header，否则按 Nginx 继承规则会丢弃全部 server 级安全头。
    location /api/ {
        proxy_pass http://127.0.0.1:$BACKEND_PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$http_host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$remote_addr;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 3600;
        proxy_send_timeout 3600;
        proxy_buffering off;
    }

    location /docs {
        return 404;
    }

    location /redoc {
        return 404;
    }

    location /openapi.json {
        return 404;
    }

    location / {
        try_files \$uri /index.html;
    }
}
EOF
  nginx -t
  systemctl reload nginx
}

print_summary() {
  log "Deployment complete"
  cat <<EOF

URL:
  https://$DOMAIN/dashboard

Backend:
  systemctl status stocks-assistant.service
  journalctl -u stocks-assistant.service -f

Database:
  $DB_PATH

Nginx config:
  $NGINX_CONF

Next step:
  Open https://$DOMAIN/dashboard and create the first administrator account.
EOF
}

main() {
  need_root
  init_logging
  trap 'on_error "$LINENO" "$BASH_COMMAND"' ERR

  run_step "Detect operating system" detect_os
  print_plan
  run_step "Install system packages" apt_install_base
  run_step "Check Python version" ensure_python
  run_step "Install or verify Node.js" ensure_node
  run_step "Prepare service user and directories" ensure_user_and_dirs
  run_step "Deploy source code" deploy_source
  run_step "Install backend dependencies" build_backend
  run_step "Build frontend" build_frontend
  run_step "Fix file ownership" fix_permissions
  run_step "Write and start systemd service" write_systemd_service
  run_step "Write temporary Nginx ACME config" write_temporary_nginx
  run_step "Issue Let's Encrypt certificate" issue_certificate
  run_step "Write final Nginx HTTPS config" write_final_nginx
  print_summary
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi
