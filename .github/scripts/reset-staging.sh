#!/usr/bin/env bash
# Start the "staging" branch afresh from main (Joanna's live content, and main's
# workflow files, which decide how staging gets rebuilt), then add an empty
# commit recording which PR's code the staging site should be built with.
# Uses the GitHub API rather than a git push, so it works with the workflow token.
#
#   reset-staging.sh <code-sha> <pr-number>
# Needs GH_TOKEN and GITHUB_REPOSITORY.
set -euo pipefail
code_sha="$1"; pr="$2"; repo="$GITHUB_REPOSITORY"

main_sha=$(gh api "repos/$repo/git/ref/heads/main" -q .object.sha)
main_tree=$(gh api "repos/$repo/git/commits/$main_sha" -q .tree.sha)

if gh api "repos/$repo/git/ref/heads/staging" >/dev/null 2>&1; then
  gh api -X DELETE "repos/$repo/git/refs/heads/staging" >/dev/null
fi
message=$(printf 'Staging: start from the live site, for PR #%s\n\nPreview-PR: %s\nPreview-Code: %s\n' "$pr" "$pr" "$code_sha")
commit=$(jq -n --arg m "$message" --arg t "$main_tree" --arg p "$main_sha" '{message: $m, tree: $t, parents: [$p]}' |
  gh api -X POST "repos/$repo/git/commits" --input - -q .sha)
gh api -X POST "repos/$repo/git/refs" -f ref=refs/heads/staging -f sha="$commit" >/dev/null
echo "Staging restarted from main ($main_sha); it will use code $code_sha."
