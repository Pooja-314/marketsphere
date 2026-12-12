#!/usr/bin/env bash
# Applies branch protection to main via the GitHub API (requires `gh auth login` with admin rights).
# Usage: infra/scripts/protect-main.sh owner/repo
set -euo pipefail
REPO="${1:?owner/repo}"
gh api -X PUT "repos/$REPO/branches/main/protection" --input - <<'JSON'
{
  "required_status_checks": { "strict": true, "contexts": ["lint-typecheck", "api-tests", "web-tests", "python", "ai-evals", "security", "docker-build"] },
  "enforce_admins": true,
  "required_pull_request_reviews": { "required_approving_review_count": 1, "require_code_owner_reviews": true, "dismiss_stale_reviews": true },
  "restrictions": null,
  "required_linear_history": false,
  "allow_force_pushes": false,
  "allow_deletions": false,
  "required_conversation_resolution": true
}
JSON
echo "main is protected on $REPO"
