# Kubernetes — not applicable to Career Center

This folder exists to satisfy the requested `infrastructure/` layout, but
intentionally contains no manifests.

The app deploys as a static build to a self-managed VPS
(`.github/workflows/deploy.yml`) plus Supabase-hosted Postgres/Auth/Storage/
Edge Functions — there is no container orchestrator in the real deployment
path, so there is nothing here for Kubernetes to schedule.

**Do not scaffold it speculatively.** If a stateful worker ever genuinely needs
container orchestration, that is an infrastructure decision to make
deliberately, not per feature area.
