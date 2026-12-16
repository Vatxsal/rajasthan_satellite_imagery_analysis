#!/usr/bin/env bash
set -euo pipefail

if [[ "${EUID}" -ne 0 ]]; then echo "Run with sudo: sudo bash scripts/server-setup.sh" >&2; exit 1; fi
export DEBIAN_FRONTEND=noninteractive
REPO_URL="https://github.com/Vatxsal/rajasthan_satellite_imagery_analysis.git"
BASE="/opt/rajasthan"

apt-get update -y
apt-get install -y ca-certificates curl gnupg git iptables-persistent ufw || true
install -m 0755 -d /etc/apt/keyrings
if [[ ! -f /etc/apt/keyrings/docker.gpg ]]; then
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg | gpg --dearmor -o /etc/apt/keyrings/docker.gpg
  chmod a+r /etc/apt/keyrings/docker.gpg
fi
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" > /etc/apt/sources.list.d/docker.list
apt-get update -y
apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
systemctl enable --now docker
id -u ubuntu >/dev/null 2>&1 && usermod -aG docker ubuntu || true

# Oracle Ubuntu images reject inbound traffic with an iptables REJECT rule.
for port in 80 443; do
  iptables -C INPUT -p tcp --dport "$port" -j ACCEPT 2>/dev/null || iptables -I INPUT 1 -p tcp --dport "$port" -j ACCEPT
done
command -v netfilter-persistent >/dev/null && netfilter-persistent save || true

if [[ ! -f /swapfile ]]; then
  fallocate -l 4G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=4096
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

mkdir -p "$BASE"/{app-prod,app-staging,env,data/prod,data/staging}
chown -R ubuntu:ubuntu "$BASE"
runuser -u ubuntu -- bash -c "
  set -e
  if [[ ! -d '$BASE/app-prod/.git' ]]; then git clone --branch main '$REPO_URL' '$BASE/app-prod'; else git -C '$BASE/app-prod' fetch origin; fi
  if [[ ! -d '$BASE/app-staging/.git' ]]; then
    git clone --branch staging '$REPO_URL' '$BASE/app-staging' 2>/dev/null || git clone --branch main '$REPO_URL' '$BASE/app-staging'
  else git -C '$BASE/app-staging' fetch origin; fi
"

IP="$(curl -fsS --max-time 10 https://ifconfig.me || true)"
IP="${IP:-$(hostname -I | awk '{print $1}')}"
DASHES="${IP//./-}"
if [[ ! -f "$BASE/hosts.env" ]]; then
  cat > "$BASE/hosts.env" <<EOF
PROD_HOST=app.${DASHES}.sslip.io
STAGING_HOST=staging.${DASHES}.sslip.io
EOF
  chown ubuntu:ubuntu "$BASE/hosts.env"
fi
if [[ ! -f "$BASE/env/production.env" ]]; then
  touch "$BASE/env/production.env" "$BASE/env/staging.env"
  chown ubuntu:ubuntu "$BASE"/env/*.env
  chmod 600 "$BASE"/env/*.env
fi
if [[ ! -f "$BASE/env/staging.env" ]]; then touch "$BASE/env/staging.env"; chown ubuntu:ubuntu "$BASE/env/staging.env"; chmod 600 "$BASE/env/staging.env"; fi

mkdir -p /home/ubuntu/.ssh
chmod 700 /home/ubuntu/.ssh
touch /home/ubuntu/.ssh/authorized_keys
chmod 600 /home/ubuntu/.ssh/authorized_keys
if [[ ! -f /home/ubuntu/github-actions-key ]]; then
  runuser -u ubuntu -- ssh-keygen -t ed25519 -N "" -C "github-actions-rajasthan" -f /home/ubuntu/github-actions-key
fi
grep -qxF "$(cat /home/ubuntu/github-actions-key.pub)" /home/ubuntu/.ssh/authorized_keys || cat /home/ubuntu/github-actions-key.pub >> /home/ubuntu/.ssh/authorized_keys

echo "=========================================================="
echo "Live URL:    https://$(grep '^PROD_HOST=' "$BASE/hosts.env" | cut -d= -f2-)"
echo "Staging URL: https://$(grep '^STAGING_HOST=' "$BASE/hosts.env" | cut -d= -f2-)"
echo "Copy the private key into GitHub secret SSH_KEY with:"
echo "  cat /home/ubuntu/github-actions-key"
echo "Then DELETE that file: rm /home/ubuntu/github-actions-key"
echo "=========================================================="
