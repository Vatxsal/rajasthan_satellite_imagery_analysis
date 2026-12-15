
## Urban draw-and-analyse flow
/urban exposes only the place cascade, Draw, and urban results. Saving a drawn shape calls POST /api/urban/areas (validated, unique-named, fixed construction/road classes), then POST /api/urban/analyze without dates. The analyze route selects automatic dates when omitted via /api/urban/dates (latest clear 60-day AFTER; same-season last-year BEFORE +/-20 then +/-45, else six months +/-20) and processes UINT16 single-day SIMPLE requests at native 10 m. Events store evidence.engine = urban-v1 and only builtup_increase/road_candidate. Results reload through the urban-results-updated event.


### Urban flow part 2
- First /urban area selection auto-opens Draw once via FiltersPanel; later selections only fit, Draw area here remains.
- UrbanProgressPanel polls /api/urban/progress every 2 s, shows six stages/elapsed/error/Retry. ShapeCard dispatches urban-analysis-start.
- Areas tab has Analyse again and Advanced clear-date dropdowns via /api/urban/clear-dates; same dates rejected.
- Event drawer has Open swipe on map; UrbanEventSwipe uses two synced secondary maps with cached watch-area imagery, event outline, divider, composite selector and Exit/Esc.
- Setup cleans events lacking evidence.engine=urban-v1 and re-analyses urban areas sequentially with cancel.


### Urban finish status (cron branch)
Blocked: the scheduler->urban-engine extraction was not completed. PR #57 is still open and not merged into main; this branch was based on eat/urban-draw-flow-2 to retain that work. No new screenshots or real Jaipur run were produced. Next/Previous cursor wiring and wiring tests remain unfinished.


## Self-hosting on Oracle Cloud (Ubuntu 24.04 ARM64)

Build uses Next.js standalone output in a multi-stage Node 22 Bookworm image (Dockerfile). Build args are NEXT_PUBLIC_DATA_SOURCE and NEXT_PUBLIC_SITE_URL; runtime uses a non-root user and GET /api/health checks liveness without upstream calls. TILE_CACHE_DIR=/data/tiles uses the mounted volume.

### One-time setup
On the server: sudo bash scripts/server-setup.sh. It installs Docker Engine + Compose from Docker's arm64 apt repo, opens Oracle iptables ports 80/443 and persists them, creates 4 GB swap, prepares /opt/rajasthan/{app-prod,app-staging,env,data/prod,data/staging}, clones main and staging (fallback main), writes hosts.env with sslip.io hosts, and creates the GitHub Actions deploy key. Run the printed cat /home/ubuntu/github-actions-key, paste it into secret SSH_KEY, then delete the file.

Secrets in GitHub: SSH_HOST, SSH_USER, SSH_KEY, PROD_ENV, STAGING_ENV. Every deploy overwrites /opt/rajasthan/env/{production,staging}.env with mode 600. Staging should set MONITOR_ENABLED=false and EMAIL_PROVIDER=console because it shares Supabase with production.

### Deploy and operations
.github/workflows/deploy.yml deploys main to prod and staging to staging (or manual environment choice), one deploy at a time per environment. scripts/deploy.sh <prod|staging> fetches and hard-resets the folder, builds first, recreates only on success, waits up to 120 s for Docker health, and prunes dangling images. The compose stack in deploy/ runs app-prod (3000), app-staging (3001), Caddy automatic HTTPS with gzip, and a busybox cron scheduler calling the production cron route daily at 03:17 UTC with the bearer secret.

Logs: cd deploy && docker compose logs -f app-prod caddy scheduler. Switch to a real domain by editing PROD_HOST/STAGING_HOST in /opt/rajasthan/hosts.env and re-running deploy. Roll back by checking out a previous commit in the matching folder and running scripts/deploy.sh <prod|staging> (hard-reset to origin by default, so pin manually before deploy).

