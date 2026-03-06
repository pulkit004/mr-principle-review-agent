# MR Principles Review Agent

Open-source reviewer for GitLab merge requests and GitHub pull requests. It checks changed code against your own engineering principles and posts concise findings back to the review thread.

## Features
- VCS support: GitLab + GitHub
- Repo/principles agnostic via env vars
- OpenAI structured review output
- Findings-only note with copyable `Agent prompt`
- Diff-hash dedupe to avoid repeat spend
- Cost/scope guardrails

## Provider Selection
- Explicit: `MR_REVIEW_VCS_PROVIDER=gitlab` or `github`
- Auto-detect:
  - GitHub when `GITHUB_REPOSITORY` or `GITHUB_ACTIONS` exists
  - otherwise GitLab

## Required Environment Variables
Common:
- `OPENAI_API_KEY`
- `MR_REVIEW_PRINCIPLES_TEXT` or `MR_REVIEW_PRINCIPLES_FILE`

GitLab mode:
- `GITLAB_TOKEN` (or `CI_JOB_TOKEN`)
- `CI_API_V4_URL`
- `CI_PROJECT_ID`
- `CI_MERGE_REQUEST_IID`

GitHub mode:
- `GITHUB_TOKEN` (or `GH_TOKEN`)
- `GITHUB_REPOSITORY` (`owner/repo`)
- PR number from one of:
  - `GITHUB_PR_NUMBER`
  - `GITHUB_REF` (`refs/pull/<id>/merge`)
  - `GITHUB_EVENT_PATH`

## Optional Environment Variables
- `OPENAI_MODEL` (default: `gpt-4.1-mini`)
- `MR_REVIEW_VCS_PROVIDER` (`gitlab|github`)
- `MR_REVIEW_CODE_FILE_REGEX` (default: `\\.(ts|tsx|js|jsx)$`)
- `MR_REVIEW_TARGET_BRANCHES` (default: `main`)
- `MR_REVIEW_MAX_DIFF_CHARS` (default: `60000`)
- `MR_REVIEW_MAX_OUTPUT_TOKENS` (default: `700`)
- `MR_REVIEW_MAX_FINDINGS` (default: `3`)
- `MR_REVIEW_MIN_SEVERITY` (default: `low`)
- `MR_REVIEW_FORCE_REVIEW` (`true/false`)
- `MR_REVIEW_BLOCKING` (`true/false`)
- `MR_REVIEW_MAX_ESTIMATED_RUN_COST_USD` (default: `0.20`)
- `MR_REVIEW_MONTHLY_MR_COUNT` (default: `120`)
- `MR_REVIEW_MONTHLY_BUDGET_USD` (default: `30`)

## Local Run Examples
GitLab:
```bash
OPENAI_API_KEY=... \
MR_REVIEW_VCS_PROVIDER=gitlab \
GITLAB_TOKEN=... \
CI_API_V4_URL=https://gitlab.com/api/v4 \
CI_PROJECT_ID=123456 \
CI_MERGE_REQUEST_IID=42 \
MR_REVIEW_PRINCIPLES_FILE=.agent/coding-principles.md \
node src/index.mjs
```

GitHub:
```bash
OPENAI_API_KEY=... \
MR_REVIEW_VCS_PROVIDER=github \
GITHUB_TOKEN=... \
GITHUB_REPOSITORY=owner/repo \
GITHUB_PR_NUMBER=42 \
MR_REVIEW_PRINCIPLES_FILE=.agent/coding-principles.md \
node src/index.mjs
```

## CI Templates
- GitLab: [`templates/gitlab-ci.yml`](./templates/gitlab-ci.yml)
- GitHub Actions: [`templates/github-pr-review.yml`](./templates/github-pr-review.yml)

## Output
The posted comment contains:
- Severity + principle
- File
- Issue
- Agent prompt in a copyable fenced block

## Test
```bash
npm test
```
