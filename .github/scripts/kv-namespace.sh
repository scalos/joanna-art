#!/usr/bin/env bash
# Print the id of the Cloudflare KV storage called $1, creating it if needed.
# Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.
set -euo pipefail
title="$1"
api="https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/storage/kv/namespaces"
auth="Authorization: Bearer $CLOUDFLARE_API_TOKEN"
id=$(curl -fsS -H "$auth" "$api?per_page=100" | jq -r --arg t "$title" '.result[] | select(.title == $t) | .id')
if [ -z "$id" ]; then
  id=$(curl -fsS -X POST -H "$auth" -H "Content-Type: application/json" \
    -d "$(jq -n --arg t "$title" '{title: $t}')" "$api" | jq -r '.result.id')
fi
if [ -z "$id" ] || [ "$id" = "null" ]; then
  echo "::error::Couldn't create the KV storage '$title'. Check the Cloudflare API token can edit Workers KV." >&2
  exit 1
fi
echo "$id"
