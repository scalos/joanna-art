#!/usr/bin/env bash
# Point the "staging" branch's content/ at main's latest content, and record
# which code the staging site should be built with. Uses the GitHub API (not a
# git push) and only ever changes content/, so it works with the workflow token.
#
#   reset-staging.sh <code-sha> <pr-number>
# Needs GH_TOKEN and GITHUB_REPOSITORY.
set -euo pipefail
code_sha="$1"; pr="$2"; repo="$GITHUB_REPOSITORY"

main_sha=$(gh api "repos/$repo/git/ref/heads/main" -q .object.sha)
main_tree=$(gh api "repos/$repo/git/commits/$main_sha" -q .tree.sha)
content_tree=$(gh api "repos/$repo/git/trees/$main_tree" -q '.tree[] | select(.path == "content") | .sha')

if ! staging_sha=$(gh api "repos/$repo/git/ref/heads/staging" -q .object.sha 2>/dev/null); then
  gh api -X POST "repos/$repo/git/refs" -f ref=refs/heads/staging -f sha="$main_sha" >/dev/null
  staging_sha="$main_sha"
  echo "Created the staging branch from main."
fi
staging_tree=$(gh api "repos/$repo/git/commits/$staging_sha" -q .tree.sha)

new_tree=$(jq -n --arg base "$staging_tree" --arg sha "$content_tree" \
  '{base_tree: $base, tree: [{path: "content", mode: "040000", type: "tree", sha: $sha}]}' |
  gh api -X POST "repos/$repo/git/trees" --input - -q .sha)
message=$(printf 'Staging: start from the live content, for PR #%s\n\nPreview-PR: %s\nPreview-Code: %s\n' "$pr" "$pr" "$code_sha")
new_commit=$(jq -n --arg m "$message" --arg t "$new_tree" --arg p "$staging_sha" '{message: $m, tree: $t, parents: [$p]}' |
  gh api -X POST "repos/$repo/git/commits" --input - -q .sha)
gh api -X PATCH "repos/$repo/git/refs/heads/staging" -f sha="$new_commit" -F force=false >/dev/null
echo "Staging now has main's content ($main_sha) and will use code $code_sha."
