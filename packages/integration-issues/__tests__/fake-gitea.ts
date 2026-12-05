/**
 * In-memory stand-in for the Gitea API v1, injected as `fetch`, in the style
 * of `fake-trackers.ts`: only the endpoints the tracker calls, with the real
 * request/response shapes (issues take label ids, lists page with `limit`).
 */
import type { FakeIssue, FakeTracker } from "./fake-trackers.js";
import { createFakeServer, escapeRegExp } from "./fake-trackers.js";

/** Gitea pages with `limit`, capped at its MAX_RESPONSE_ITEMS (50 by default). */
function giteaPage<Item>(items: Item[], url: URL): Item[] {
  const limit = Math.min(Number(url.searchParams.get("limit") ?? "30"), 50);
  const pageNumber = Number(url.searchParams.get("page") ?? "1");
  return items.slice((pageNumber - 1) * limit, pageNumber * limit);
}

export function createFakeGitea(repository: string): FakeTracker & {
  /** Labels the repository holds. Issues reference them by id, as the real API does. */
  labels: Array<{ id: number; name: string }>;
} {
  const repo = `/api/v1/repos/${repository}`;
  const escapedRepo = escapeRegExp(repo);
  const escapedBase = escapeRegExp(`${repo}/issues`);
  let server: ReturnType<typeof createFakeServer>;
  const labels: Array<{ id: number; name: string }> = [];
  const find = (key: string | undefined) => server.issues.find((issue) => issue.key === key);
  const toGitea = (issue: FakeIssue) => ({
    number: Number(issue.key),
    html_url: `https://gitea.acme.test/${repository}/issues/${issue.key}`,
    body: issue.body,
    state: issue.isOpen ? "open" : "closed",
    labels: issue.labels.map((name) => ({ id: labels.find((label) => label.name === name)?.id ?? 0, name })),
  });

  server = createFakeServer(
    [
      ["GET", new RegExp(`^${escapedRepo}/labels$`), (_request, _match, url) => Response.json(giteaPage(labels, url))],
      [
        "POST",
        new RegExp(`^${escapedRepo}/labels$`),
        async (request) => {
          const { name } = (await request.json()) as { name: string; color: string };
          if (labels.some((label) => label.name === name)) {
            return new Response(JSON.stringify({ message: "label already exists" }), { status: 409 });
          }
          const label = { id: labels.length + 101, name };
          labels.push(label);
          return Response.json(label, { status: 201 });
        },
      ],
      [
        "POST",
        new RegExp(`^${escapedBase}$`),
        async (request) => {
          const sent = (await request.json()) as { title: string; body: string; labels: unknown[] };
          if (sent.labels.some((id) => typeof id !== "number")) {
            return new Response(JSON.stringify({ message: "labels must be ids" }), { status: 422 });
          }
          const issue: FakeIssue = {
            key: String(server.issues.length + 1),
            title: sent.title,
            body: sent.body,
            labels: server.settings.dropLabels
              ? []
              : (sent.labels as number[]).map((id) => labels.find((label) => label.id === id)?.name ?? `#${id}`),
            isOpen: true,
            stateReason: null,
            comments: [],
          };
          server.issues.push(issue);
          return Response.json(toGitea(issue), { status: 201 });
        },
      ],
      [
        "GET",
        new RegExp(`^${escapedBase}$`),
        (_request, _match, url) => {
          const label = url.searchParams.get("labels");
          const q = url.searchParams.get("q");
          if (q !== null && server.settings.searchLags) return Response.json([]);
          // Like the real API: open issues unless `state` says otherwise, newest first.
          const state = url.searchParams.get("state") ?? "open";
          const listed = server.issues
            .filter((issue) => !label || issue.labels.includes(label))
            .filter((issue) => state === "all" || (state === "open") === issue.isOpen)
            .filter((issue) => q === null || issue.body.includes(q))
            .reverse();
          return Response.json(giteaPage(listed, url).map(toGitea));
        },
      ],
      [
        "GET",
        new RegExp(`^${escapedBase}/(\\d+)$`),
        (_request, match) => {
          const issue = find(match[1]);
          return issue ? Response.json(toGitea(issue)) : new Response(null, { status: 404 });
        },
      ],
      [
        "PATCH",
        new RegExp(`^${escapedBase}/(\\d+)$`),
        async (request, match) => {
          const issue = find(match[1]);
          if (!issue) return new Response(null, { status: 404 });
          const { state } = (await request.json()) as { state: string };
          issue.isOpen = state === "open";
          return Response.json(toGitea(issue), { status: 201 });
        },
      ],
      [
        "GET",
        new RegExp(`^${escapedBase}/(\\d+)/comments$`),
        (_request, match, url) =>
          Response.json(giteaPage(find(match[1])?.comments ?? [], url).map((body) => ({ body }))),
      ],
      [
        "POST",
        new RegExp(`^${escapedBase}/(\\d+)/comments$`),
        async (request, match) => {
          const { body } = (await request.json()) as { body: string };
          find(match[1])?.comments.push(body);
          return Response.json({ body }, { status: 201 });
        },
      ],
    ],
    "authorization",
  );
  return { ...server, labels };
}
