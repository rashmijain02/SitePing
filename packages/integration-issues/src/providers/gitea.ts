import { isClosedStatus } from "@siteping/core";
import {
  GITEA_DEFAULT_LABEL_COLOR,
  GITEA_LABEL_COLOR_PATTERN,
  GITEA_PAGE_SIZE,
  GITEA_REPOSITORY_PATTERN,
} from "../constants/gitea.js";
import { TRACKER_MAX_LISTED_PAGES } from "../constants/http.js";
import { SITEPING_ISSUE_LABEL } from "../constants/issue-format.js";
import { createJsonHttpClient, isIssueTrackerRequestError, UnlabelledIssueError } from "../core/http-client.js";
import type { IssueTracker, TrackedIssue } from "../core/issue-tracker.js";
import { checkApiBaseUrl, checkPositiveInteger, checkTimeout, checkToken } from "../core/tracker-options.js";

export interface GiteaTrackerOptions {
  /** `owner/name` of the repository issues are created in. */
  repository: string;
  /** Access token with the `write:issue` scope (and `write:repository` to create missing labels). */
  token: string;
  /**
   * API root of the instance, e.g. `https://gitea.acme.com/api/v1`. Required:
   * Gitea is self-hosted, there is no default instance.
   */
  apiBaseUrl: string;
  fetch?: typeof fetch | undefined;
  timeoutMs?: number | undefined;
  /**
   * Most pages of 50 issues listed, newest first: on a project-wide delete,
   * and to find a feedback's issue when the search fails. Also bounds the
   * comment and label listings. Defaults to 10.
   */
  maxListedPages?: number | undefined;
  /**
   * Gitea's issue API takes label ids, not names. Labels the repository
   * lacks are created on first use, unless this is `false`: then a missing
   * label fails the issue creation (the token may lack repository write).
   * Defaults to `true`.
   */
  createMissingLabels?: boolean | undefined;
  /** Colour of each label created by name (`#rrggbb`); others get a light grey. */
  labelColors?: Readonly<Record<string, string>> | undefined;
}

interface GiteaLabel {
  id: number;
  name: string;
}

interface GiteaIssue {
  number: number;
  html_url: string;
  body: string | null;
  state: "open" | "closed";
  labels: GiteaLabel[] | null;
  pull_request?: unknown;
}

interface GiteaComment {
  body: string | null;
}

function toTrackedIssue(issue: GiteaIssue, body: string): TrackedIssue {
  return { reference: { key: String(issue.number), url: issue.html_url }, body, isOpen: issue.state === "open" };
}

/**
 * `IssueTracker` on Gitea Issues (Gitea API v1, also Forgejo). Gitea has no
 * close reason, so `resolved` and `wont_fix` both close the issue. Labels are
 * resolved from name to id once per tracker and created when missing.
 */
export function createGiteaTracker({
  repository,
  token,
  apiBaseUrl,
  fetch,
  timeoutMs,
  maxListedPages = TRACKER_MAX_LISTED_PAGES,
  createMissingLabels = true,
  labelColors = {},
}: GiteaTrackerOptions): IssueTracker {
  if (!GITEA_REPOSITORY_PATTERN.test(repository)) {
    // Not echoed: a clone URL may carry a token, and this error is logged.
    throw new Error('[siteping] createGiteaTracker: repository must be "owner/name"');
  }
  const credential = checkToken("createGiteaTracker", token);
  checkApiBaseUrl("createGiteaTracker", apiBaseUrl);
  checkTimeout("createGiteaTracker", timeoutMs);
  checkPositiveInteger("createGiteaTracker", "maxListedPages", maxListedPages);
  for (const [name, color] of Object.entries(labelColors)) {
    if (!GITEA_LABEL_COLOR_PATTERN.test(color)) {
      throw new Error(`[siteping] createGiteaTracker: labelColors.${name} must be "#rrggbb"`);
    }
  }
  const request = createJsonHttpClient({
    tracker: "Gitea",
    baseUrl: apiBaseUrl,
    // Not a custom header: fetch strips `Authorization` on a cross-origin redirect.
    headers: { Accept: "application/json", Authorization: `Bearer ${credential}` },
    ...(fetch ? { fetch } : {}),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  const repoPath = `/repos/${repository}`;
  const issuesPath = `${repoPath}/issues`;

  // name -> id, filled from the repository's labels on first use.
  let labelIds: Map<string, number> | null = null;

  async function listLabels(): Promise<Map<string, number>> {
    const found = new Map<string, number>();
    for (let page = 1; page <= maxListedPages; page++) {
      const labels = await request<GiteaLabel[]>({
        method: "GET",
        path: `${repoPath}/labels`,
        query: { limit: String(GITEA_PAGE_SIZE), page: String(page) },
      });
      for (const label of labels) found.set(label.name, label.id);
      if (labels.length < GITEA_PAGE_SIZE) break;
    }
    return found;
  }

  async function resolveLabelIds(names: readonly string[]): Promise<number[]> {
    labelIds ??= await listLabels();
    const ids: number[] = [];
    for (const name of new Set(names)) {
      let id = labelIds.get(name);
      if (id === undefined && createMissingLabels) {
        try {
          const created = await request<GiteaLabel>({
            method: "POST",
            path: `${repoPath}/labels`,
            body: { name, color: labelColors[name] ?? GITEA_DEFAULT_LABEL_COLOR },
          });
          id = created.id;
        } catch (error) {
          // Created meanwhile by another request (409/422): read the labels again.
          if (!isIssueTrackerRequestError(error) || (error.status !== 409 && error.status !== 422)) throw error;
          labelIds = await listLabels();
          id = labelIds.get(name);
        }
        if (id !== undefined) labelIds.set(name, id);
      }
      if (id === undefined) {
        throw new Error(`[siteping] createGiteaTracker: label "${name}" does not exist in ${repository}`);
      }
      ids.push(id);
    }
    return ids;
  }

  async function listIssues(query: Record<string, string>, maxPages: number) {
    const matches: GiteaIssue[] = [];
    for (let page = 1; page <= Math.min(maxPages, maxListedPages); page++) {
      const issues = await request<GiteaIssue[]>({
        method: "GET",
        path: issuesPath,
        query: {
          type: "issues",
          state: "all",
          labels: SITEPING_ISSUE_LABEL,
          ...query,
          limit: String(GITEA_PAGE_SIZE),
          page: String(page),
        },
      });
      matches.push(...issues.filter((issue) => !issue.pull_request));
      if (issues.length < GITEA_PAGE_SIZE) return { issues: matches, truncated: false };
    }
    return { issues: matches, truncated: true };
  }

  return {
    name: "Gitea",

    async createIssue({ title, body, labels }) {
      const ids = await resolveLabelIds(labels);
      const issue = await request<GiteaIssue>({ method: "POST", path: issuesPath, body: { title, body, labels: ids } });
      const kept = (issue.labels ?? []).map((label) => label.name.toLowerCase());
      if (labels.includes(SITEPING_ISSUE_LABEL) && !kept.includes(SITEPING_ISSUE_LABEL)) {
        throw new UnlabelledIssueError(
          "Gitea",
          `#${issue.number}`,
          `Gitea drops labels set by accounts without write access: give the token's account write access to ${repository}.`,
        );
      }
      return { key: String(issue.number), url: issue.html_url };
    },

    async updateIssueStatus(reference, status) {
      const state = isClosedStatus(status) ? "closed" : "open";
      await request({ method: "PATCH", path: `${issuesPath}/${reference.key}`, body: { state } });
    },

    async addComment(reference, body) {
      await request({ method: "POST", path: `${issuesPath}/${reference.key}/comments`, body: { body } });
    },

    async listComments(reference) {
      const bodies: string[] = [];
      for (let page = 1; page <= maxListedPages; page++) {
        const comments = await request<GiteaComment[]>({
          method: "GET",
          path: `${issuesPath}/${reference.key}/comments`,
          query: { limit: String(GITEA_PAGE_SIZE), page: String(page) },
        });
        bodies.push(...comments.map((comment) => comment.body ?? ""));
        if (comments.length < GITEA_PAGE_SIZE) break;
      }
      return bodies;
    },

    // Gitea's keyword search reads its issue indexer, which may lag a new issue.
    async searchSitepingIssues(feedbackId) {
      const { issues, truncated } = await listIssues({ q: feedbackId.replaceAll('"', "") }, 1);
      return {
        issues: issues.flatMap((issue) => (issue.body ? [toTrackedIssue(issue, issue.body)] : [])),
        truncated,
      };
    },

    async getIssue(reference) {
      const issue = await request<GiteaIssue>({ method: "GET", path: `${issuesPath}/${reference.key}` });
      return toTrackedIssue(issue, issue.body ?? "");
    },

    // Listed by label (consistent right after creation, unlike the search index).
    async findSitepingIssues(marker, { maxPages = maxListedPages } = {}) {
      const { issues, truncated } = await listIssues({}, maxPages);
      return {
        issues: issues.flatMap((issue) => (issue.body?.includes(marker) ? [toTrackedIssue(issue, issue.body)] : [])),
        truncated,
      };
    },
  };
}

export type { IssueReference, IssueTracker } from "../core/issue-tracker.js";
