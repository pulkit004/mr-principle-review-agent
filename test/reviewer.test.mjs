import assert from "node:assert/strict";
import test from "node:test";

import {
    NOTE_HASH_PREFIX,
    buildDiffPayload,
    computeDiffHash,
    computeRunCostUsd,
    estimateInputTokens,
    extractDiffHash,
    formatReviewNote,
    getProvider,
    normalizeFindings,
} from "../src/index.mjs";

test("computeDiffHash is stable regardless of change order", () => {
    const a = [
        { new_path: "a.ts", diff: "+const a = 1;" },
        { new_path: "b.ts", diff: "+const b = 1;" },
    ];
    const b = [
        { new_path: "b.ts", diff: "+const b = 1;" },
        { new_path: "a.ts", diff: "+const a = 1;" },
    ];

    assert.equal(computeDiffHash(a), computeDiffHash(b));
});

test("extractDiffHash returns marker hash when present", () => {
    const body = "<!-- mr-principles-review -->\n<!-- mr-principles-review-hash:abc123 -->";
    assert.equal(extractDiffHash(body), "abc123");
    assert.equal(extractDiffHash("no-hash"), null);
});

test("buildDiffPayload marks truncation for oversized diff", () => {
    const changes = [
        {
            old_path: "x.ts",
            new_path: "x.ts",
            diff: `+${"x".repeat(2000)}`,
        },
    ];

    const result = buildDiffPayload(changes, 400);
    assert.equal(result.truncated, true);
    assert.match(result.payload, /\[truncated\]/);
});

test("normalizeFindings applies severity filter and max findings", () => {
    const findings = [
        {
            principle: "p1",
            severity: "low",
            file: "a.ts",
            issue: "x",
            recommendation: "r",
            evidence: "const x = 1",
        },
        {
            principle: "p2",
            severity: "high",
            file: "b.ts",
            issue: "x",
            recommendation: "r",
            evidence: "const y = 1",
        },
    ];

    const result = normalizeFindings(findings, { minSeverity: "medium", maxFindings: 1 });
    assert.equal(result.length, 1);
    assert.equal(result[0].severity, "high");
});

test("formatReviewNote renders findings-only output and copyable prompt", () => {
    const note = formatReviewNote({
        review: {
            findings: [
                {
                    severity: "medium",
                    principle: "extract-non-react-logic",
                    file: "apps/example/ReportFilterView.tsx",
                    issue: "Non-React logic is declared inside the component body.",
                    recommendation:
                        "Extract default value generators and transformation logic into helpers outside the component.",
                    evidence: "const defaultFilters = useMemo(() => ...)",
                },
            ],
        },
        diffHash: "deadbeef",
    });

    assert.match(note, new RegExp(`${NOTE_HASH_PREFIX}deadbeef`));
    assert.match(note, /## MR Principles Findings/);
    assert.match(note, /\*\*Agent prompt:\*\*\n```text/);
    assert.doesNotMatch(note, /### Metadata/);
});

test("estimateInputTokens and computeRunCostUsd return stable numbers", () => {
    assert.equal(estimateInputTokens("x".repeat(4000)), 1000);

    const cost = computeRunCostUsd({
        model: "gpt-4.1-mini",
        inputTokens: 1000,
        outputTokens: 500,
    });
    assert.equal(typeof cost, "number");
    assert.ok(cost > 0);
});

test("getProvider auto-detects github when GITHUB_REPOSITORY is set", () => {
    const previousProvider = process.env.MR_REVIEW_VCS_PROVIDER;
    const previousRepo = process.env.GITHUB_REPOSITORY;

    delete process.env.MR_REVIEW_VCS_PROVIDER;
    process.env.GITHUB_REPOSITORY = "owner/repo";
    assert.equal(getProvider(), "github");

    if (previousProvider === undefined) {
        delete process.env.MR_REVIEW_VCS_PROVIDER;
    } else {
        process.env.MR_REVIEW_VCS_PROVIDER = previousProvider;
    }
    if (previousRepo === undefined) {
        delete process.env.GITHUB_REPOSITORY;
    } else {
        process.env.GITHUB_REPOSITORY = previousRepo;
    }
});

test("getProvider honors explicit MR_REVIEW_VCS_PROVIDER", () => {
    const previousProvider = process.env.MR_REVIEW_VCS_PROVIDER;
    process.env.MR_REVIEW_VCS_PROVIDER = "gitlab";
    assert.equal(getProvider(), "gitlab");
    process.env.MR_REVIEW_VCS_PROVIDER = "github";
    assert.equal(getProvider(), "github");

    if (previousProvider === undefined) {
        delete process.env.MR_REVIEW_VCS_PROVIDER;
    } else {
        process.env.MR_REVIEW_VCS_PROVIDER = previousProvider;
    }
});
