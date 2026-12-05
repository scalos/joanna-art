#!/usr/bin/env bash
# Build the site from the code in the current directory and the content in
# content/, and publish it as the "joanna-art-staging" Cloudflare worker.
# Prints the staging site's address. Needs the Cloudflare secrets.
set -euo pipefail
sub=$("$(dirname "$0")/workers-subdomain.sh")
url="https://joanna-art-staging.$sub.workers.dev"
python build.py --site-url "$url" >&2
# Keep the staging copy out of search engines.
printf '/*\n  X-Robots-Tag: noindex\n' > _site/_headers
npx --yes wrangler@4 deploy --name joanna-art-staging --assets _site --compatibility-date 2025-09-01 >&2
echo "$url"
