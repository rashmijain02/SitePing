import { describe, expect, it } from "vitest";
import { createGiteaTracker } from "../src/providers/gitea.js";
import { createFakeGitea } from "./fake-gitea.js";

const TOKEN = "tracker-secret-token";
const API = "https://gitea.acme.test/api/v1";

const tracker = (fake: ReturnType<typeof createFakeGitea>, options: { createMissingLabels?: boolean } = {}) =>
  createGiteaTracker({ repository: "acme/site", token: TOKEN, apiBaseUrl: API, fetch: fake.fetch, ...options });

describe("createGiteaTracker", () => {
  it("resolves label names to ids, creating missing labels once", async () => {
    const fake = createFakeGitea("acme/site");
    fake.labels.push({ id: 7, name: "feedback" });
    const gitea = tracker(fake);

    const first = await gitea.createIssue({
      title: "One",
      body: "b1",
      labels: ["siteping", "feedback", "app/advisor"],
    });
    await gitea.createIssue({ title: "Two", body: "b2", labels: ["siteping", "feedback", "app/advisor"] });

    expect(first).toEqual({ key: "1", url: "https://gitea.acme.test/acme/site/issues/1" });
    expect(fake.issues[0]?.labels).toEqual(["siteping", "feedback", "app/advisor"]);
    expect(fake.labels.map((label) => label.name)).toEqual(["feedback", "siteping", "app/advisor"]);
    const labelRequests = fake.requests.filter((request) => request.path.endsWith("/labels"));
    // One listing, two creations; the second issue reuses the cached ids.
    expect(labelRequests.map((request) => request.method)).toEqual(["GET", "POST", "POST"]);
    expect(fake.requests.every((request) => request.authorization === `Bearer ${TOKEN}`)).toBe(true);
  });

  it("reads the labels again when another request created one meanwhile", async () => {
    const fake = createFakeGitea("acme/site");
    // Listed empty, then created by someone else just before this tracker's POST (answered 409).
    const racing: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      if (request.method === "POST" && request.url.endsWith("/labels") && fake.labels.length === 0) {
        fake.labels.push({ id: 55, name: "siteping" });
      }
      return fake.fetch(request);
    };
    const gitea = createGiteaTracker({ repository: "acme/site", token: TOKEN, apiBaseUrl: API, fetch: racing });

    await gitea.createIssue({ title: "T", body: "b", labels: ["siteping"] });

    expect(fake.issues[0]?.labels).toEqual(["siteping"]);
    const labelRequests = fake.requests.filter((request) => request.path.endsWith("/labels"));
    expect(labelRequests.map((request) => request.method)).toEqual(["GET", "POST", "GET"]);
  });

  it("refuses a missing label when it may not create labels", async () => {
    const fake = createFakeGitea("acme/site");
    await expect(
      tracker(fake, { createMissingLabels: false }).createIssue({ title: "T", body: "b", labels: ["siteping"] }),
    ).rejects.toThrow(/label "siteping" does not exist in acme\/site/);
    expect(fake.issues).toHaveLength(0);
  });

  it("reports an issue created without its siteping label", async () => {
    const fake = createFakeGitea("acme/site");
    fake.dropLabels();
    await expect(tracker(fake).createIssue({ title: "T", body: "b", labels: ["siteping"] })).rejects.toMatchObject({
      code: "UNLABELLED_ISSUE",
    });
  });

  it("closes for resolved and wont_fix, reopens otherwise", async () => {
    const fake = createFakeGitea("acme/site");
    const gitea = tracker(fake);
    const reference = await gitea.createIssue({ title: "T", body: "b", labels: ["siteping"] });

    await gitea.updateIssueStatus(reference, "wont_fix");
    expect(fake.issues[0]?.isOpen).toBe(false);
    await gitea.updateIssueStatus(reference, "in_progress");
    expect(fake.issues[0]?.isOpen).toBe(true);
    await gitea.updateIssueStatus(reference, "resolved");
    expect(fake.issues[0]?.isOpen).toBe(false);
    expect((await gitea.getIssue?.(reference))?.isOpen).toBe(false);
  });

  it("pages comments and issues by 50, Gitea's response cap", async () => {
    const fake = createFakeGitea("acme/site");
    const gitea = tracker(fake);
    const reference = await gitea.createIssue({ title: "T", body: "marker-1", labels: ["siteping"] });
    for (let n = 0; n < 51; n++) await gitea.addComment(reference, `c${n}`);
    for (let n = 2; n <= 60; n++) await gitea.createIssue({ title: "T", body: `marker-${n}`, labels: ["siteping"] });

    expect(await gitea.listComments(reference)).toHaveLength(51);
    const all = await gitea.findSitepingIssues("marker-");
    expect(all).toMatchObject({ truncated: false });
    expect(all.issues).toHaveLength(60);
    expect(all.issues[0]?.body).toBe("marker-60");
    expect(await gitea.findSitepingIssues("marker-", { maxPages: 1 })).toMatchObject({ truncated: true });
    const listing = fake.requests.filter((request) => request.method === "GET" && request.path.endsWith("/issues"));
    expect(
      listing.every((request) => request.query.includes("limit=50") && request.query.includes("type=issues")),
    ).toBe(true);
  });

  it("searches one feedback with the keyword query, restricted to siteping issues", async () => {
    const fake = createFakeGitea("acme/site");
    const gitea = tracker(fake);
    await gitea.createIssue({ title: "T", body: "fb-1 here", labels: ["siteping"] });
    await gitea.createIssue({ title: "T", body: "fb-1 unlabelled", labels: ["other"] });

    const found = await gitea.searchSitepingIssues?.('fb-"1');
    expect(found?.issues.map((issue) => issue.body)).toEqual(["fb-1 here"]);
    expect(fake.requests.at(-1)?.query).toContain("q=fb-1");
    expect(fake.requests.at(-1)?.query).toContain("labels=siteping");
  });

  it("refuses a repository that is not owner/name and bad label colours, without echoing tokens", () => {
    for (const repository of ["", "acme", "acme/site.git", "https://x:SECRET@gitea.acme.test/acme/site"]) {
      expect(() => createGiteaTracker({ repository, token: TOKEN, apiBaseUrl: API })).toThrow(
        /repository must be "owner\/name"/,
      );
      expect(() => createGiteaTracker({ repository, token: TOKEN, apiBaseUrl: API })).not.toThrow(/SECRET/);
    }
    expect(() =>
      createGiteaTracker({ repository: "a/b", token: TOKEN, apiBaseUrl: API, labelColors: { triage: "red" } }),
    ).toThrow(/labelColors.triage must be "#rrggbb"/);
    expect(() =>
      createGiteaTracker({ repository: "a/b", token: TOKEN, apiBaseUrl: API, labelColors: { triage: "#d93f0b" } }),
    ).not.toThrow();
  });
});
