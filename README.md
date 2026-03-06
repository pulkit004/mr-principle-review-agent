# MR Principles Review Agent

Open-source GitLab Merge Request reviewer that checks code against your own engineering principles and posts findings to the MR thread.

## Features
- Works with any repository (principles are fully configurable)
- Runs in GitLab CI for MR pipelines
- Uses OpenAI Responses API for structured findings
- Findings-only MR note format with copyable `Agent prompt`
- Diff-hash dedupe to avoid repeated spend
- Cost and scope guardrails via env vars

## Required Environment Variables
- `OPENAI_API_KEY`
- `GITLAB_TOKEN` (or `CI_JOB_TOKEN`)
- `CI_API_V4_URL`
- `CI_PROJECT_ID`
- `CI_MERGE_REQUEST_IID`

## Principles Input
Use one of:
- `MR_REVIEW_PRINCIPLES_TEXT` (inline principles text)
- `MR_REVIEW_PRINCIPLES_FILE` (defaults to `.agent/coding-principles.md`)

## Optional Environment Variables
- `OPENAI_MODEL` (default: `gpt-4.1-mini`)
- `MR_REVIEW_MAX_DIFF_CHARS` (default: `60000`)
- `MR_REVIEW_MAX_OUTPUT_TOKENS` (default: `700`)
- `MR_REVIEW_MAX_FINDINGS` (default: `3`)
- `MR_REVIEW_MIN_SEVERITY` (default: `low`)
- `MR_REVIEW_CODE_FILE_REGEX` (default: `\\.(ts|tsx|js|jsx)$`)
- `MR_REVIEW_TARGET_BRANCHES` (default: `main`)
- `MR_REVIEW_FORCE_REVIEW` (`true/false`, default: `false`)
- `MR_REVIEW_BLOCKING` (`true/false`, default: `false`)
- `MR_REVIEW_MAX_ESTIMATED_RUN_COST_USD` (default: `0.20`)
- `MR_REVIEW_MONTHLY_MR_COUNT` (default: `120`)
- `MR_REVIEW_MONTHLY_BUDGET_USD` (default: `30`)

## Local Run
```bash
OPENAI_API_KEY=... \
GITLAB_TOKEN=... \
CI_API_V4_URL=https://gitlab.com/api/v4 \
CI_PROJECT_ID=123456 \
CI_MERGE_REQUEST_IID=42 \
MR_REVIEW_PRINCIPLES_FILE=.agent/coding-principles.md \
node src/index.mjs
```

## GitLab CI Integration
Use [`templates/gitlab-ci.yml`](./templates/gitlab-ci.yml) as a base and adjust image/rules for your org.

## Output Shape
The MR note contains:
- Severity + principle
- File
- Issue
- Agent prompt in a copyable fenced block

No metadata/summary bloat by default.

## Test
```bash
npm test
```
