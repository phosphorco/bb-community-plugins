// Public starting points. Adapt coverage to the actual request before installing.
export const EXAMPLES = [
  {
    name: "PR progress and blockers, including conflicts on the same head",
    parameters: { REPO: "OWNER/REPO", PR: "123" },
    script: `set -euo pipefail
gh pr view "$PR" --repo "$REPO" --json url,headRefOid,state,isDraft,mergeable,reviewDecision,reviews |
  jq -ce 'select(.headRefOid and .state and .mergeable) |
    .reviews |= map({id,state,submittedAt})' >> "$SUB_OUTPUT"`,
    evaluation: { kind: "json_snapshot" },
    coverage:
      "Compare all returned facts. Sampled PR state and reviews only. Add checks and thread details when requested. Review transient UNKNOWN before reporting.",
  },
  {
    name: "Public deployment revision equals an exact SHA",
    parameters: { STATUS_URL: "https://example.com/status.json" },
    script:
      'set -euo pipefail\ncurl --fail --silent --show-error --max-time 20 "$STATUS_URL" > "$SUB_WORKDIR/status.json"\njq -e \'{revision} | select(.revision != null)\' "$SUB_WORKDIR/status.json" >> "$SUB_OUTPUT"',
    evaluation: {
      kind: "json_equals",
      path: ["revision"],
      value: "EXPECTED_SHA",
    },
    coverage: "Current endpoint revision only; no descendant-commit proof.",
  },
];
