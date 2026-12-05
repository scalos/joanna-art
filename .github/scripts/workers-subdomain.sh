#!/usr/bin/env bash
# Print this Cloudflare account's workers.dev subdomain (the "calos-sam" in
# joanna-art-admin.calos-sam.workers.dev).
set -euo pipefail
curl -fsS -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/subdomain" | jq -r '.result.subdomain'
