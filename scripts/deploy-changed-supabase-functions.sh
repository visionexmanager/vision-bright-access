#!/usr/bin/env bash

set -euo pipefail

readonly FUNCTIONS_DIR="supabase/functions"
readonly MAX_ATTEMPTS=4

# This list, not supabase/config.toml, is what the deploy actually applies:
# `supabase functions deploy` takes the flag from the command line here. A
# function that needs the exemption must be listed in BOTH — config.toml for
# `functions serve` locally, and here for production.
declare -A NO_VERIFY_JWT=(
  # Scheduled OpenAI model discovery: Bearer <CRON_SECRET>; admin JWT for the rest.
  [provider-hub]=1
  # Visionex Voice installer and add-on: no account, the code is the credential.
  [voice-license]=1
  # Visionex Reader program: no account, the code is the credential.
  [reader-license]=1
  # These three were exempt in config.toml and missing here, which is the
  # dangerous direction of that drift. Production already runs them without
  # JWT verification — probed 2026-08-20, all three answer 400 from the
  # function rather than 401 from the gateway — so this list was simply out of
  # step with reality, and the mismatch was latent: harmless until one of them
  # changed, at which point this script would have redeployed it *with*
  # verification and Stripe's webhook would have started failing signature
  # delivery with a 401 it cannot see. Listing them keeps a redeploy faithful
  # to what is already live.
  [bazaar-stripe-webhook]=1
  # Same pattern as bazaar-stripe-webhook: verifies stripe-signature itself.
  # Was missing from both this list and config.toml, so production rejected
  # every real Stripe delivery with 401 before the function ever ran.
  [career-billing-webhook]=1
  [newsletter-preferences]=1
  [ai-chat]=1
  [health-check]=1
  [library-crypto-webhook]=1
  [library-paypal-webhook]=1
  [library-process-background-jobs]=1
  [library-stripe-webhook]=1
  [news-generate]=1
  # Cron-driven retention drain, authenticated with CRON_SECRET rather than a
  # JWT. See the note beside [functions.voice-studio] in config.toml.
  [voice-studio]=1
  [trial-billing]=1
  [tv-stream-token]=1
  [tv-validate-stream]=1
  # Meta cannot present a Supabase JWT; the function authenticates each
  # delivery itself with an X-Hub-Signature-256 HMAC and fails closed.
  [whatsapp-webhook]=1
  # The OAuth callback is a platform-issued browser redirect and carries no
  # Supabase JWT. Its POST actions check the caller's session and admin role;
  # its GET callback authenticates the sealed, expiring `state`.
  [social-oauth]=1
  # Driven by a scheduled Actions job presenting CRON_SECRET, not a JWT. The
  # function fails closed: unset secret means it answers nobody.
  [social-publish]=1
  # Messenger and Instagram deliveries carry no Supabase JWT. The function
  # verifies each one with an X-Hub-Signature-256 HMAC and fails closed.
  [meta-messaging-webhook]=1
)

list_all_functions() {
  find "$FUNCTIONS_DIR" -mindepth 1 -maxdepth 1 -type d \
    ! -name '_shared' -printf '%f\n' | sort
}

list_changed_functions() {
  # A push event names its base. A workflow_run event does not, so deploy.yml
  # passes the commit production last deployed successfully. The first parent
  # is only the last resort: it is right for a single-commit push and wrong for
  # a rebase merge, where it silently skipped every function changed in all but
  # the last commit (ai-chat and newsletter-preferences on 2026-09-16).
  local before_sha="${GITHUB_EVENT_BEFORE:-${DEPLOY_BASE_SHA:-}}"
  local target_sha="${DEPLOY_SHA:-${GITHUB_SHA:-HEAD}}"

  # A manual recovery deploy refreshes the functions it names, or every
  # function when it names none. A workflow_run event, however, has no
  # `before` field. Treating that missing value as "deploy everything"
  # exhausted the project's function quota and made unrelated frontend
  # releases fail.
  if [[ "${GITHUB_EVENT_NAME:-}" == "workflow_dispatch" ]]; then
    local requested="${DEPLOY_FUNCTIONS:-}"
    if [[ -n "${requested// /}" ]]; then
      local -a names
      read -ra names <<<"$requested"
      printf '%s\n' "${names[@]}" | sort -u
      return
    fi
    list_all_functions
    return
  fi

  if [[ -z "$before_sha" ]] || [[ "$before_sha" =~ ^0+$ ]]; then
    before_sha="${target_sha}^"
  fi

  if ! git rev-parse --verify --quiet "${before_sha}^{commit}" >/dev/null; then
    echo "::error::Cannot resolve deployment base ${before_sha}; refusing to deploy every Edge Function." >&2
    return 1
  fi

  local changed_files
  changed_files="$(git diff --name-only "$before_sha" "$target_sha" -- "$FUNCTIONS_DIR")"

  if grep -q "^${FUNCTIONS_DIR}/_shared/" <<<"$changed_files"; then
    list_all_functions
    return
  fi

  # A removed function is still in the diff, and there is nothing left to deploy:
  # passing its name on would fail the check below and deploy nothing at all.
  # Removing it from the Supabase project is a separate, deliberate step.
  awk -F/ -v root="$FUNCTIONS_DIR" \
    '$1 "/" $2 == root && $3 != "" && $3 != "_shared" { print $3 }' \
    <<<"$changed_files" | sort -u | while read -r name; do
      if [[ -d "$FUNCTIONS_DIR/$name" ]]; then printf '%s\n' "$name"; fi
    done
}

deploy_function() {
  local function_name="$1"
  local -a args=(
    functions deploy "$function_name"
    --project-ref "$SUPABASE_PROJECT_REF"
    --yes
  )

  if [[ -n "${NO_VERIFY_JWT[$function_name]:-}" ]]; then
    args+=(--no-verify-jwt)
  fi

  for ((attempt = 1; attempt <= MAX_ATTEMPTS; attempt++)); do
    echo "Deploying ${function_name} (attempt ${attempt}/${MAX_ATTEMPTS})..."

    if supabase "${args[@]}"; then
      return 0
    fi

    if (( attempt == MAX_ATTEMPTS )); then
      echo "::error::Failed to deploy ${function_name} after ${MAX_ATTEMPTS} attempts."
      return 1
    fi

    local wait_seconds=$((attempt * 15))
    echo "Deployment failed; retrying in ${wait_seconds} seconds."
    sleep "$wait_seconds"
  done
}

mapfile -t functions < <(list_changed_functions)

# A name typed into a manual deploy is checked before anything is deployed.
# Validated here, not in list_changed_functions: a failure inside the process
# substitution above would be read as "nothing changed".
for function_name in "${functions[@]}"; do
  if [[ ! "$function_name" =~ ^[a-z0-9][a-z0-9-]*$ ]] || [[ ! -d "$FUNCTIONS_DIR/$function_name" ]]; then
    echo "::error::'${function_name}' is not an Edge Function in ${FUNCTIONS_DIR}; nothing was deployed." >&2
    exit 1
  fi
done

if (( ${#functions[@]} == 0 )); then
  echo "No Supabase Edge Function changes detected; nothing to deploy."
  exit 0
fi

printf 'Functions selected for deployment:\n'
printf ' - %s\n' "${functions[@]}"

for function_name in "${functions[@]}"; do
  deploy_function "$function_name"
done
