# Contributing

Thanks for contributing to MR Principles Review Agent.

## Development Setup

Requirements:
- Node.js 20 or newer
- npm

Install dependencies:

```bash
npm ci
```

Run tests:

```bash
npm test
```

Run locally:

```bash
cp .env.example .env
# Fill required variables, then:
npm start
```

## Pull Request Expectations

- Keep changes focused and small.
- Add or update tests when behavior changes.
- Update docs when user-facing behavior or configuration changes.
- Ensure `npm test` passes before opening a PR.
- Use clear PR titles and include context for reviewers.

## Review Process

- Maintainers will review for correctness, regressions, and documentation impact.
- Security-sensitive reports should not be opened as public issues; use the process in `SECURITY.md`.
