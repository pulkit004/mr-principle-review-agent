#!/usr/bin/env node

import crypto from "node:crypto";
import fs from "node:fs/promises";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const NOTE_MARKER = "<!-- mr-principles-review -->";
const NOTE_HASH_PREFIX = "<!-- mr-principles-review-hash:";
const INPUT_TOKEN_CHARS_RATIO = 4;
const ESTIMATED_OUTPUT_TOKENS = Number.parseInt(
    process.env.MR_REVIEW_ESTIMATED_OUTPUT_TOKENS || "900",
    10,
);

const DEFAULTS = {
    provider: getProvider(),
    model: process.env.OPENAI_MODEL || "gpt-4.1-mini",
    principlesFile: process.env.MR_REVIEW_PRINCIPLES_FILE || ".agent/coding-principles.md",
    maxDiffChars: Number.parseInt(process.env.MR_REVIEW_MAX_DIFF_CHARS || "60000", 10),
    maxOutputTokens: Number.parseInt(process.env.MR_REVIEW_MAX_OUTPUT_TOKENS || "700", 10),
    maxFindings: Number.parseInt(process.env.MR_REVIEW_MAX_FINDINGS || "3", 10),
    minSeverity: String(process.env.MR_REVIEW_MIN_SEVERITY || "low").toLowerCase(),
    codeFileRegex: process.env.MR_REVIEW_CODE_FILE_REGEX || "\\.(ts|tsx|js|jsx)$",
    targetBranches: String(process.env.MR_REVIEW_TARGET_BRANCHES || "main")
        .split(",")
        .map((branch) => branch.trim())
        .filter(Boolean),
    forceReview: isTruthy(process.env.MR_REVIEW_FORCE_REVIEW),
    blocking: isTruthy(process.env.MR_REVIEW_BLOCKING),
    enforceGuardrails: isTruthy(process.env.MR_REVIEW_GUARDRAIL_ENFORCE || "true"),
    maxEstimatedRunCostUsd: Number.parseFloat(
        process.env.MR_REVIEW_MAX_ESTIMATED_RUN_COST_USD || "0.20",
    ),
    monthlyMrCount: Number.parseInt(process.env.MR_REVIEW_MONTHLY_MR_COUNT || "120", 10),
    monthlyBudgetUsd: Number.parseFloat(process.env.MR_REVIEW_MONTHLY_BUDGET_USD || "30"),
};

const MODEL_PRICING_PER_1M = {
    "gpt-4.1-mini": {
        input: Number.parseFloat(process.env.MR_REVIEW_PRICE_GPT41_MINI_INPUT_PER_1M || "0.40"),
        output: Number.parseFloat(process.env.MR_REVIEW_PRICE_GPT41_MINI_OUTPUT_PER_1M || "1.60"),
    },
    "gpt-4.1": {
        input: Number.parseFloat(process.env.MR_REVIEW_PRICE_GPT41_INPUT_PER_1M || "2.00"),
        output: Number.parseFloat(process.env.MR_REVIEW_PRICE_GPT41_OUTPUT_PER_1M || "8.00"),
    },
};

const REVIEW_SCHEMA = {
    type: "object",
    additionalProperties: false,
    required: ["findings"],
    properties: {
        findings: {
            type: "array",
            maxItems: 15,
            items: {
                type: "object",
                additionalProperties: false,
                required: ["principle", "severity", "file", "issue", "recommendation", "evidence"],
                properties: {
                    principle: { type: "string", maxLength: 80 },
                    severity: { type: "string", enum: ["low", "medium", "high"] },
                    file: { type: "string", maxLength: 200 },
                    issue: { type: "string", maxLength: 600 },
                    recommendation: { type: "string", maxLength: 800 },
                    evidence: { type: "string", maxLength: 300 },
                },
            },
        },
    },
};

function isTruthy(value) {
    const normalized = String(value || "").trim().toLowerCase();
    return normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "y";
}

function getProvider() {
    const explicit = String(process.env.MR_REVIEW_VCS_PROVIDER || "").trim().toLowerCase();
    if (explicit === "gitlab" || explicit === "github") {
        return explicit;
    }
    if (process.env.GITHUB_ACTIONS || process.env.GITHUB_REPOSITORY) {
        return "github";
    }
    return "gitlab";
}

function severityRank(severity) {
    if (severity === "high") return 3;
    if (severity === "medium") return 2;
    return 1;
}

function getPath(change) {
    return change.new_path || change.old_path || "unknown";
}

function normalizeText(value) {
    return String(value || "").toLowerCase().replace(/\s+/g, " ").trim();
}

function truncateText(value, maxChars) {
    const text = String(value || "").trim().replace(/\s+/g, " ");
    if (text.length <= maxChars) {
        return text;
    }
    return `${text.slice(0, Math.max(0, maxChars - 3)).trimEnd()}...`;
}

function wrapText(value, maxChars = 90) {
    const words = String(value || "").trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
        return "";
    }

    const lines = [];
    let current = words[0];
    for (let i = 1; i < words.length; i += 1) {
        const next = `${current} ${words[i]}`;
        if (next.length > maxChars) {
            lines.push(current);
            current = words[i];
        } else {
            current = next;
        }
    }
    lines.push(current);
    return lines.join("\n");
}

function normalizeFindings(findings, config = DEFAULTS) {
    const minRank = severityRank(config.minSeverity);
    return (Array.isArray(findings) ? findings : [])
        .map((finding) => ({
            principle: truncateText(finding?.principle || "general-principle", 80),
            severity: ["high", "medium", "low"].includes(String(finding?.severity))
                ? String(finding.severity)
                : "low",
            file: truncateText(finding?.file || "unknown-file", 200),
            issue: truncateText(finding?.issue || "", 600),
            recommendation: truncateText(finding?.recommendation || "", 800),
            evidence: truncateText(finding?.evidence || "", 300),
        }))
        .filter(
            (finding) =>
                finding.principle && finding.file && finding.issue && finding.recommendation && finding.evidence,
        )
        .filter((finding) => severityRank(finding.severity) >= minRank)
        .sort((a, b) => severityRank(b.severity) - severityRank(a.severity))
        .slice(0, Math.max(0, config.maxFindings));
}

function buildAgentPrompt(finding) {
    const wrappedRecommendation = wrapText(finding.recommendation, 90)
        .split("\n")
        .map((line, index) => (index === 0 ? `- ${line}` : `  ${line}`));

    return [
        `Goal: Resolve '${finding.principle}'.`,
        `File: ${finding.file}`,
        "Required changes:",
        ...wrappedRecommendation,
        "Constraints:",
        "- Keep behavior unchanged unless correction is required.",
        "- Add/update tests if logic changes.",
    ].join("\n");
}

function formatReviewNote({ review, diffHash }) {
    const findings =
        review.findings.length === 0
            ? "- No gaps found against configured coding principles."
            : review.findings
                  .map((finding, index) => {
                      const agentPrompt = buildAgentPrompt(finding);
                      return [
                          `### ${index + 1}. ${finding.severity.toUpperCase()} - ${finding.principle}`,
                          "**File:**",
                          `\`${finding.file}\``,
                          "",
                          "**Issue:**",
                          finding.issue,
                          "",
                          "**Agent prompt:**",
                          "```text",
                          agentPrompt,
                          "```",
                      ].join("\n");
                  })
                  .join("\n\n");

    return [
        NOTE_MARKER,
        `${NOTE_HASH_PREFIX}${diffHash} -->`,
        "## MR Principles Findings",
        "### Findings",
        findings,
    ].join("\n");
}

function computeDiffHash(changes) {
    const payload = (Array.isArray(changes) ? changes : [])
        .map((change) => `${getPath(change)}\n${change.diff || ""}`)
        .sort()
        .join("\n---\n");

    return crypto.createHash("sha256").update(payload).digest("hex").slice(0, 16);
}

function extractDiffHash(noteBody) {
    const match = String(noteBody || "").match(/<!-- mr-principles-review-hash:([a-f0-9]+) -->/i);
    return match ? match[1] : null;
}

function buildDiffPayload(changes, maxChars) {
    const chunks = [];
    let consumed = 0;
    let truncated = false;

    for (const change of changes) {
        const chunk = [`File: ${getPath(change)}`, "Diff:", change.diff || "(no diff)", ""].join("\n");
        if (consumed + chunk.length > maxChars) {
            const remaining = Math.max(0, maxChars - consumed);
            chunks.push(`${chunk.slice(0, remaining)}\n[truncated]`);
            truncated = true;
            break;
        }
        chunks.push(chunk);
        consumed += chunk.length;
    }

    return { payload: chunks.join("\n"), truncated };
}

function estimateInputTokens(text) {
    return Math.ceil(String(text || "").length / INPUT_TOKEN_CHARS_RATIO);
}

function getPricing(model) {
    return MODEL_PRICING_PER_1M[model] || MODEL_PRICING_PER_1M["gpt-4.1-mini"];
}

function computeRunCostUsd({ model, inputTokens, outputTokens }) {
    if (!Number.isFinite(inputTokens) || !Number.isFinite(outputTokens)) {
        return null;
    }

    const pricing = getPricing(model);
    const inputCost = (inputTokens / 1_000_000) * pricing.input;
    const outputCost = (outputTokens / 1_000_000) * pricing.output;
    return Number((inputCost + outputCost).toFixed(6));
}

function getGitLabTokenConfig() {
    if (process.env.GITLAB_TOKEN) {
        return { header: "PRIVATE-TOKEN", value: process.env.GITLAB_TOKEN };
    }
    if (process.env.CI_JOB_TOKEN) {
        return { header: "JOB-TOKEN", value: process.env.CI_JOB_TOKEN };
    }
    throw new Error("Missing GITLAB_TOKEN (or CI_JOB_TOKEN). ");
}

function getGitHubToken() {
    const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
    if (!token) {
        throw new Error("Missing GITHUB_TOKEN (or GH_TOKEN).");
    }
    return token;
}

async function gitLabRequest(apiBase, path, tokenConfig, options = {}) {
    const method = options.method || "GET";
    const response = await fetch(`${apiBase}${path}`, {
        method,
        headers: {
            [tokenConfig.header]: tokenConfig.value,
            "Content-Type": "application/json",
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
    });

    if (!response.ok) {
        const bodyText = await response.text();
        throw new Error(`GitLab API ${method} ${path} failed (${response.status}): ${bodyText}`);
    }

    if (response.status === 204) {
        return null;
    }

    return response.json();
}

async function gitHubRequest(apiBase, path, token, options = {}) {
    const method = options.method || "GET";
    const response = await fetch(`${apiBase}${path}`, {
        method,
        headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "Content-Type": "application/json",
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
    });

    if (!response.ok) {
        const bodyText = await response.text();
        throw new Error(`GitHub API ${method} ${path} failed (${response.status}): ${bodyText}`);
    }

    if (response.status === 204) {
        return null;
    }

    return response.json();
}

function getGitLabContext() {
    const mergeRequestIid = process.env.CI_MERGE_REQUEST_IID;
    const apiBase = process.env.CI_API_V4_URL;
    const projectId = process.env.CI_PROJECT_ID;

    if (!mergeRequestIid || !apiBase || !projectId) {
        throw new Error("Missing CI_MERGE_REQUEST_IID, CI_API_V4_URL, or CI_PROJECT_ID.");
    }

    return {
        provider: "gitlab",
        apiBase,
        projectId,
        reviewId: mergeRequestIid,
    };
}

function getGitHubPullRequestNumber() {
    const direct = process.env.GITHUB_PR_NUMBER || process.env.PR_NUMBER;
    if (direct && /^\d+$/.test(String(direct))) {
        return String(direct);
    }

    const ref = String(process.env.GITHUB_REF || "");
    const match = ref.match(/^refs\/pull\/(\d+)\/(merge|head)$/);
    if (match) {
        return match[1];
    }

    const eventPath = process.env.GITHUB_EVENT_PATH;
    if (!eventPath) {
        return "";
    }

    return fs
        .readFile(eventPath, "utf8")
        .then((raw) => {
            const payload = JSON.parse(raw);
            return String(payload?.pull_request?.number || "");
        })
        .catch(() => "");
}

async function getGitHubContext() {
    const repository = process.env.GITHUB_REPOSITORY;
    const apiBase = process.env.GITHUB_API_URL || "https://api.github.com";
    const reviewId = await getGitHubPullRequestNumber();

    if (!repository || !reviewId) {
        throw new Error("Missing GITHUB_REPOSITORY or PR number (GITHUB_PR_NUMBER/GITHUB_REF/GITHUB_EVENT_PATH).");
    }

    return {
        provider: "github",
        apiBase,
        projectId: repository,
        reviewId,
    };
}

async function getContext(config = DEFAULTS) {
    if (config.provider === "github") {
        return getGitHubContext();
    }
    return getGitLabContext();
}

async function getGitLabMr(apiBase, projectId, mergeRequestIid, tokenConfig) {
    const encodedProjectId = encodeURIComponent(projectId);
    return gitLabRequest(
        apiBase,
        `/projects/${encodedProjectId}/merge_requests/${mergeRequestIid}`,
        tokenConfig,
    );
}

async function getGitLabMrChanges(apiBase, projectId, mergeRequestIid, tokenConfig) {
    const encodedProjectId = encodeURIComponent(projectId);
    return gitLabRequest(
        apiBase,
        `/projects/${encodedProjectId}/merge_requests/${mergeRequestIid}/changes`,
        tokenConfig,
    );
}

async function getGitLabExistingNote(apiBase, projectId, mergeRequestIid, tokenConfig) {
    const encodedProjectId = encodeURIComponent(projectId);
    const notesPath = `/projects/${encodedProjectId}/merge_requests/${mergeRequestIid}/notes`;

    for (let page = 1; page <= 20; page += 1) {
        const notes = await gitLabRequest(
            apiBase,
            `${notesPath}?per_page=100&page=${page}&order_by=updated_at&sort=desc`,
            tokenConfig,
        );

        if (!Array.isArray(notes) || notes.length === 0) {
            return null;
        }

        const existing = notes.find(
            (note) => typeof note?.body === "string" && note.body.includes(NOTE_MARKER),
        );
        if (existing) {
            return existing;
        }

        if (notes.length < 100) {
            return null;
        }
    }

    return null;
}

async function upsertGitLabNote({
    apiBase,
    projectId,
    mergeRequestIid,
    tokenConfig,
    noteBody,
    existingNote,
}) {
    const encodedProjectId = encodeURIComponent(projectId);
    const notesPath = `/projects/${encodedProjectId}/merge_requests/${mergeRequestIid}/notes`;

    if (existingNote?.id) {
        await gitLabRequest(apiBase, `${notesPath}/${existingNote.id}`, tokenConfig, {
            method: "PUT",
            body: { body: noteBody },
        });
        console.log(`Updated MR note ${existingNote.id}.`);
        return;
    }

    await gitLabRequest(apiBase, notesPath, tokenConfig, {
        method: "POST",
        body: { body: noteBody },
    });
    console.log("Created MR note.");
}

async function getGitHubPr(apiBase, repository, pullNumber, token) {
    return gitHubRequest(apiBase, `/repos/${repository}/pulls/${pullNumber}`, token);
}

async function getGitHubPrChanges(apiBase, repository, pullNumber, token) {
    const files = [];
    for (let page = 1; page <= 20; page += 1) {
        const response = await gitHubRequest(
            apiBase,
            `/repos/${repository}/pulls/${pullNumber}/files?per_page=100&page=${page}`,
            token,
        );

        if (!Array.isArray(response) || response.length === 0) {
            break;
        }

        files.push(...response);
        if (response.length < 100) {
            break;
        }
    }

    return {
        changes: files.map((file) => ({
            new_path: file.filename,
            old_path: file.previous_filename || file.filename,
            diff: file.patch || "",
        })),
    };
}

async function getGitHubExistingNote(apiBase, repository, pullNumber, token) {
    for (let page = 1; page <= 20; page += 1) {
        const comments = await gitHubRequest(
            apiBase,
            `/repos/${repository}/issues/${pullNumber}/comments?per_page=100&page=${page}`,
            token,
        );

        if (!Array.isArray(comments) || comments.length === 0) {
            return null;
        }

        const existing = comments.find(
            (comment) => typeof comment?.body === "string" && comment.body.includes(NOTE_MARKER),
        );
        if (existing) {
            return existing;
        }

        if (comments.length < 100) {
            return null;
        }
    }

    return null;
}

async function upsertGitHubNote({ apiBase, repository, pullNumber, token, noteBody, existingNote }) {
    if (existingNote?.id) {
        await gitHubRequest(apiBase, `/repos/${repository}/issues/comments/${existingNote.id}`, token, {
            method: "PATCH",
            body: { body: noteBody },
        });
        console.log(`Updated PR comment ${existingNote.id}.`);
        return;
    }

    await gitHubRequest(apiBase, `/repos/${repository}/issues/${pullNumber}/comments`, token, {
        method: "POST",
        body: { body: noteBody },
    });
    console.log("Created PR comment.");
}

async function getReviewApiData(context) {
    if (context.provider === "github") {
        const token = getGitHubToken();
        const pr = await getGitHubPr(context.apiBase, context.projectId, context.reviewId, token);
        const changesResponse = await getGitHubPrChanges(
            context.apiBase,
            context.projectId,
            context.reviewId,
            token,
        );
        const existingNote = await getGitHubExistingNote(
            context.apiBase,
            context.projectId,
            context.reviewId,
            token,
        );

        return {
            title: pr?.title || "",
            description: pr?.body || "",
            targetBranch: String(pr?.base?.ref || "").trim(),
            changesResponse,
            existingNote,
            writeNote: async (noteBody) =>
                upsertGitHubNote({
                    apiBase: context.apiBase,
                    repository: context.projectId,
                    pullNumber: context.reviewId,
                    token,
                    noteBody,
                    existingNote,
                }),
        };
    }

    const tokenConfig = getGitLabTokenConfig();
    const mr = await getGitLabMr(
        context.apiBase,
        context.projectId,
        context.reviewId,
        tokenConfig,
    );
    const changesResponse = await getGitLabMrChanges(
        context.apiBase,
        context.projectId,
        context.reviewId,
        tokenConfig,
    );
    const existingNote = await getGitLabExistingNote(
        context.apiBase,
        context.projectId,
        context.reviewId,
        tokenConfig,
    );

    return {
        title: mr?.title || "",
        description: mr?.description || "",
        targetBranch: String(mr?.target_branch || "").trim(),
        changesResponse,
        existingNote,
        writeNote: async (noteBody) =>
            upsertGitLabNote({
                apiBase: context.apiBase,
                projectId: context.projectId,
                mergeRequestIid: context.reviewId,
                tokenConfig,
                noteBody,
                existingNote,
            }),
    };
}

async function loadPrinciplesText(config = DEFAULTS) {
    const inlineText = String(process.env.MR_REVIEW_PRINCIPLES_TEXT || "").trim();
    if (inlineText) {
        return inlineText;
    }

    const principles = await fs.readFile(config.principlesFile, "utf8");
    if (!principles.trim()) {
        throw new Error(`Principles file is empty: ${config.principlesFile}`);
    }

    return principles;
}

function extractUsage(payload) {
    const usage = payload?.usage || {};
    return {
        inputTokens: usage.input_tokens ?? usage.inputTokens ?? null,
        outputTokens: usage.output_tokens ?? usage.outputTokens ?? null,
    };
}

function extractResponseText(payload) {
    if (!payload) return "";

    if (typeof payload.output_text === "string" && payload.output_text.trim()) {
        return payload.output_text;
    }

    if (!Array.isArray(payload.output)) {
        return "";
    }

    for (const item of payload.output) {
        if (!Array.isArray(item?.content)) continue;
        for (const content of item.content) {
            if (typeof content?.text === "string" && content.text.trim()) {
                return content.text;
            }
            if (typeof content?.output_text === "string" && content.output_text.trim()) {
                return content.output_text;
            }
        }
    }

    return "";
}

function tryParseJsonObject(text) {
    try {
        return JSON.parse(text);
    } catch {
        const start = text.indexOf("{");
        const end = text.lastIndexOf("}");
        if (start === -1 || end === -1 || end <= start) {
            return null;
        }
        try {
            return JSON.parse(text.slice(start, end + 1));
        } catch {
            return null;
        }
    }
}

function normalizeEvidence(evidence) {
    return normalizeText(evidence).replace(/[^a-z0-9]/g, "");
}

function evidenceExistsInDiff(finding, codeChanges) {
    const normalizedEvidence = normalizeEvidence(finding?.evidence);
    if (normalizedEvidence.length < 8) {
        return false;
    }

    const diffText = codeChanges
        .map((change) => String(change?.diff || ""))
        .join("\n");

    return normalizeEvidence(diffText).includes(normalizedEvidence);
}

function filterFindingsByEvidence(findings, codeChanges) {
    return (Array.isArray(findings) ? findings : []).filter((finding) =>
        evidenceExistsInDiff(finding, codeChanges),
    );
}

function buildReviewPrompts({ title, description, principles, diffPayload, config = DEFAULTS }) {
    const systemPrompt = [
        "You are an engineering principles reviewer for merge requests.",
        "Return only code-level principle violations that are visible in changed lines.",
        "Do not include non-code process feedback or generic style comments.",
        `Return at most ${config.maxFindings} findings.`,
        "If no actionable gaps, return findings: [].",
        "Every finding must include principle, severity, file, issue, recommendation, and exact evidence copied from changed lines.",
        "Keep issue and recommendation concise and directly actionable.",
    ].join(" ");

    const userPrompt = [
        "Coding principles:",
        principles,
        "",
        "Merge request title:",
        title || "(no title)",
        "",
        "Merge request description:",
        description || "(no description)",
        "",
        "Code diff:",
        diffPayload || "(no diff available)",
    ].join("\n");

    return { systemPrompt, userPrompt };
}

async function generateReview({ title, description, principles, diffPayload, config = DEFAULTS }) {
    if (!process.env.OPENAI_API_KEY) {
        throw new Error("Missing OPENAI_API_KEY.");
    }

    const { systemPrompt, userPrompt } = buildReviewPrompts({
        title,
        description,
        principles,
        diffPayload,
        config,
    });

    const estimatedInputTokens = estimateInputTokens(`${systemPrompt}\n${userPrompt}`);

    const response = await fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: {
            Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            model: config.model,
            input: [
                { role: "system", content: systemPrompt },
                { role: "user", content: userPrompt },
            ],
            max_output_tokens: config.maxOutputTokens,
            text: {
                format: {
                    type: "json_schema",
                    name: "mr_principles_review",
                    schema: REVIEW_SCHEMA,
                    strict: true,
                },
            },
        }),
    });

    if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`OpenAI API failed (${response.status}): ${errorText.slice(0, 2000)}`);
    }

    const payload = await response.json();
    const outputText = extractResponseText(payload);
    const parsed = tryParseJsonObject(outputText);

    if (!parsed) {
        throw new Error("Could not parse JSON review output from OpenAI.");
    }

    return {
        review: parsed,
        usage: extractUsage(payload),
        estimatedInputTokens,
    };
}

function guardrailViolation(message, config = DEFAULTS) {
    if (config.enforceGuardrails) {
        throw new Error(`Guardrail blocked execution: ${message}`);
    }
    console.warn(`[guardrail] ${message}`);
}

async function main(config = DEFAULTS) {
    const context = await getContext(config);
    const principles = await loadPrinciplesText(config);
    const reviewData = await getReviewApiData(context, config);
    const targetBranch = reviewData.targetBranch;
    if (config.targetBranches.length > 0 && !config.targetBranches.includes(targetBranch)) {
        console.log(`Skipping: target branch '${targetBranch}' is not in [${config.targetBranches.join(", ")}].`);
        return;
    }

    const changesResponse = reviewData.changesResponse;
    const allChanges = Array.isArray(changesResponse?.changes) ? changesResponse.changes : [];
    const codeRegex = new RegExp(config.codeFileRegex, "i");
    const codeChanges = allChanges.filter((change) => codeRegex.test(getPath(change)));

    if (codeChanges.length === 0) {
        console.log("Skipping: no matching code changes in MR.");
        return;
    }

    const existingNote = reviewData.existingNote;
    const diffHash = computeDiffHash(codeChanges);
    const existingDiffHash = extractDiffHash(existingNote?.body || "");

    if (!config.forceReview && existingDiffHash && existingDiffHash === diffHash) {
        console.log("Skipping: code diff hash unchanged from existing note.");
        return;
    }

    const { payload: diffPayload, truncated } = buildDiffPayload(codeChanges, config.maxDiffChars);
    if (truncated) {
        console.log("Diff payload truncated due to MR_REVIEW_MAX_DIFF_CHARS.");
    }

    const { systemPrompt, userPrompt } = buildReviewPrompts({
        title: reviewData.title || "",
        description: reviewData.description || "",
        principles,
        diffPayload,
        config,
    });
    const estimatedInputTokens = estimateInputTokens(`${systemPrompt}\n${userPrompt}`);
    const estimatedRunCostUsd = computeRunCostUsd({
        model: config.model,
        inputTokens: estimatedInputTokens,
        outputTokens: ESTIMATED_OUTPUT_TOKENS,
    });

    if (
        Number.isFinite(estimatedRunCostUsd) &&
        estimatedRunCostUsd > config.maxEstimatedRunCostUsd
    ) {
        guardrailViolation(
            `estimated run cost $${estimatedRunCostUsd.toFixed(4)} exceeds max per-run budget $${config.maxEstimatedRunCostUsd.toFixed(4)}`,
            config,
        );
    }

    const { review, usage } = await generateReview({
        title: reviewData.title || "",
        description: reviewData.description || "",
        principles,
        diffPayload,
        config,
    });

    const normalized = normalizeFindings(review?.findings, config);
    const evidenceChecked = filterFindingsByEvidence(normalized, codeChanges);
    const finalReview = { findings: evidenceChecked };

    const runCostUsd = computeRunCostUsd({
        model: config.model,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
    });
    const projectedMonthlyCostUsd = Number.isFinite(runCostUsd)
        ? Number((runCostUsd * config.monthlyMrCount).toFixed(2))
        : null;

    if (
        Number.isFinite(projectedMonthlyCostUsd) &&
        projectedMonthlyCostUsd > config.monthlyBudgetUsd
    ) {
        guardrailViolation(
            `projected monthly exposure $${projectedMonthlyCostUsd.toFixed(2)} exceeds budget $${config.monthlyBudgetUsd.toFixed(2)}`,
            config,
        );
    }

    const noteBody = formatReviewNote({ review: finalReview, diffHash });
    await reviewData.writeNote(noteBody);

    if (config.blocking && finalReview.findings.length > 0) {
        throw new Error("Blocking mode is enabled and findings were reported.");
    }
}

function isDirectExecution() {
    if (!process.argv[1]) {
        return false;
    }
    try {
        return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
    } catch {
        return false;
    }
}

export {
    NOTE_HASH_PREFIX,
    NOTE_MARKER,
    MODEL_PRICING_PER_1M,
    buildDiffPayload,
    computeDiffHash,
    computeRunCostUsd,
    estimateInputTokens,
    extractDiffHash,
    formatReviewNote,
    getProvider,
    getPath,
    normalizeFindings,
    severityRank,
    wrapText,
};

if (isDirectExecution()) {
    main().catch((error) => {
        console.error(`[mr-principles-review] ${error.message}`);
        process.exit(1);
    });
}
