# Deployment guide

> **Status: deployment-ready, not deployed.** No cloud account, domain or registry credentials were available in the build environment, so **there is no live URL** and none is claimed. Everything below is configured and validated (`docker compose config`, `actionlint`, production-mode run of the compiled services). The remaining manual steps are listed at the end.

## Production architecture
```mermaid
flowchart LR
  U[Users] -->|HTTPS 443| CDN[CDN optional<br/>caches /_next/static, /products]
  CDN --> NG[nginx :443<br/>TLS, HSTS, limits]
  subgraph VM [Ubuntu VM: Docker Compose]
    NG --> WEB[web] & API[api x1..n]
    API --> PG[(Postgres<br/>volume / managed)] & RD[(Redis AOF)]
    API --> AI[ai-service]
    WK[worker] --> PG & RD & AI
  end
  PG -. nightly pg_dump .-> S3[(Off-site backups)]
  PROM[Prometheus + Alertmanager] -. scrape private network .-> API & AI
```
Environments: **staging** (auto-deploy on `main`, smoke-tested) and **production** (GitHub environment protection → manual approval; pre-deploy backup; tag-based rollback). Separate `.env`, secrets, domains and databases per environment.

## Server setup (once)
```bash
# Ubuntu 22.04+, 2 vCPU / 4 GB minimum
curl -fsSL https://get.docker.com | sh && sudo usermod -aG docker deploy
sudo mkdir -p /opt/marketsphere && sudo chown deploy /opt/marketsphere
git clone https://github.com/<owner>/marketsphere /opt/marketsphere && cd /opt/marketsphere
cp .env.example .env && chmod 600 .env     # fill every secret (openssl rand -hex 32)
# Firewall: only 22 (restricted), 80, 443 open. Postgres/Redis are never published (internal networks).
sudo ufw allow OpenSSH && sudo ufw allow 80,443/tcp && sudo ufw enable
```

## Environment variables
See `.env.example` (all documented inline). Production must set: `POSTGRES_*`, `DATABASE_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` (≥32 chars, different), `PAYMENT_WEBHOOK_SECRET`, `SHIPPING_WEBHOOK_SECRET`, `AI_SERVICE_TOKEN`, `DOMAIN`, `CORS_ORIGINS=https://$DOMAIN`, `APP_BASE_URL`, `NEXT_PUBLIC_API_URL=https://$DOMAIN/api/v1` (build arg), `GHCR_OWNER`, `IMAGE_TAG`. Keep `SANDBOX_TOOLS=false` and `SEED_DEMO_DATA=false`. Optional: `LLM_PROVIDER/LLM_API_KEY`. The API refuses to boot if secrets are missing or too short.

## HTTPS
```bash
sudo apt install certbot
sudo certbot certonly --webroot -w /opt/marketsphere/infra/nginx/acme -d $DOMAIN   # first issue: run nginx with the :80 block only
sed -i "s/marketsphere.example.com/$DOMAIN/g" infra/nginx/nginx.conf
# auto-renew: certbot installs a systemd timer; reload nginx after renewal:
echo 'docker compose -f /opt/marketsphere/docker-compose.yml -f /opt/marketsphere/docker-compose.prod.yml exec nginx nginx -s reload' | sudo tee /etc/letsencrypt/renewal-hooks/deploy/reload.sh && sudo chmod +x $_
```
nginx: HTTP→HTTPS redirect, TLS 1.2/1.3, HSTS (2 years), `X-Request-Id` propagation, SSE without buffering for the assistant, `/metrics` denied publicly, immutable caching for `/_next/static` (CDN-friendly).

## Deploy / upgrade / rollback
```bash
export IMAGE_TAG=<git-sha> GHCR_OWNER=<owner>
infra/scripts/backup.sh                                         # migrations are forward-only
docker compose -f docker-compose.yml -f docker-compose.prod.yml pull
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --wait   # migrate job runs first; services wait for it
curl -fsS https://$DOMAIN/health/ready
# Rollback: redeploy the previous tag (GitHub → Deploy → Run workflow → rollback_tag) or set IMAGE_TAG and repeat.
# If a migration must be undone: forward-fix migration, or restore the pre-deploy backup (below).
```
Database migrations run in the one-shot `migrate` service (advisory-locked, checksummed). API replicas start only after it succeeds.

## Backups & restore
- `infra/scripts/backup.sh`: `pg_dump -Fc` + SHA-256, retention `RETENTION_DAYS` (14), with an off-site copy hook. Cron: `0 2 * * * cd /opt/marketsphere && DATABASE_URL=… infra/scripts/backup.sh`.
- `infra/scripts/restore-verify.sh <dump>`: verifies the checksum, restores into a scratch DB, checks migrations, counts and business invariants (no negative stock, no ledger drift, no paid orders without payment), then drops it. **Run weekly.** Last verified run: [backup-restore-verification.txt](../assessment-evidence/backup-restore-verification.txt).
- Redis uses AOF persistence, but it holds no system-of-record data (the outbox in Postgres is the source of truth for jobs).
- Targets: RPO ≤ 24 h with nightly dumps (use managed Postgres PITR for ≤ 5 min), RTO ≤ 1 h.

## Logging & monitoring
- All services log JSON to stdout (`docker compose logs`, or ship with Vector/Fluent Bit to Loki/ELK). Request IDs correlate nginx → API → AI service.
- Prometheus config: `infra/monitoring/prometheus.yml`; alert rules: `infra/monitoring/alerts.yml` (5xx rate, p95 latency, DB pool saturation, payment/order mismatch, webhook rejections, AI latency/fallback/circuit/token budget/refusals/tool errors).
- Health: `/health/live` (process), `/health/ready` (DB required; Redis/AI degraded), worker `:4100` (queue depths, relay age), AI `/health/ready` (DB, circuit state). Compose healthchecks use them; an external uptime check should hit `https://$DOMAIN/health/ready`.

## Recovery procedures
| Failure | Procedure |
|---|---|
| API container crash | Compose `restart: unless-stopped`; readiness gates traffic |
| Database down | Restore service; pools reconnect; then run reconciliation (Admin → Operations) |
| Data loss / corruption | Stop writers → `pg_restore` latest verified dump into a new DB → point `DATABASE_URL` → run reconciliation → replay `failed_jobs` |
| Redis loss | Restart; the outbox re-dispatches pending events; scheduled jobs are re-registered on worker start |
| AI provider outage | Automatic fallback; optionally set `LLM_PROVIDER=mock` or disable flags |
| Bad release | Roll back to the previous image tag (above) |
| Leaked secret | Rotate in `.env`, `up -d`; JWT secret rotation logs everyone out; webhook secret rotation must be coordinated with the provider |

## Remaining manual steps to go live
1. Create the GitHub repository and push the bundled history; run `infra/scripts/protect-main.sh owner/repo`.
2. Create GitHub environments `staging` and `production` (add required reviewers to production); add secrets `STAGING_HOST`, `STAGING_SSH_KEY`, `PROD_HOST`, `PROD_SSH_KEY` and variables `STAGING_DOMAIN`, `PROD_DOMAIN`.
3. Provision two VMs (or one VM + a managed Postgres), point DNS A records, issue certificates (above).
4. Fill production `.env` files, then push to `main` (staging deploys automatically) and approve production.
5. Optional: put a CDN (Cloudflare/CloudFront) in front of nginx; connect real payment/shipping/email providers (adapters exist behind interfaces).
