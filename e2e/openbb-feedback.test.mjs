import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../integrations/openbb/server.mjs";

const ORIGIN = "http://127.0.0.1:1425";
const WORKSPACE = "http://127.0.0.1:1420";
const PROJECT = "openbb-workspace";
const directories = [];

function fixture() {
  const dataDir = mkdtempSync(join(tmpdir(), "siteping-openbb-test-"));
  directories.push(dataDir);
  return { dataDir, password: "synthetic-test-access-key", assetsDir: dataDir };
}

async function login(app) {
  const response = await app(
    new Request(`${ORIGIN}/__siteping/login`, {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/x-www-form-urlencoded" },
      body: "key=synthetic-test-access-key",
    }),
  );
  expect(response.status).toBe(303);
  const cookie = response.headers.get("set-cookie");
  expect(cookie).toContain("HttpOnly");
  expect(cookie).toContain("SameSite=Strict");
  const landing = new URL(response.headers.get("location"), ORIGIN);
  const cookiePath = cookie.match(/;\s*Path=([^;]+)/)[1];
  const page = await app(
    new Request(landing, {
      headers: landing.pathname.startsWith(cookiePath) ? { Cookie: cookie.split(";")[0] } : {},
    }),
  );
  expect(await page.text()).toContain("<title>OpenBB feedback inbox</title>");
  return cookie.split(";")[0];
}

function request(cookie, method = "GET", data, origin = WORKSPACE) {
  return new Request(`${ORIGIN}/__siteping/api?projectName=${PROJECT}`, {
    method,
    headers: { Cookie: cookie, Origin: origin, "Content-Type": "application/json" },
    ...(data ? { body: JSON.stringify(data) } : {}),
  });
}

function payload() {
  return {
    projectName: PROJECT,
    type: "bug",
    message: "Synthetic integration acceptance report",
    url: "/app/test?private-query=synthetic#private-fragment",
    viewport: "1280x720",
    userAgent: "synthetic-test",
    authorName: "Local reviewer",
    authorEmail: "reviewer@localhost.invalid",
    clientId: crypto.randomUUID(),
    screenshotDataUrl: "data:image/jpeg;base64,AAAA",
    diagnostics: { console: [], network: [] },
    annotations: [
      {
        anchor: {
          cssSelector: "#test-widget",
          xpath: "//*[@id='test-widget']",
          elementTag: "DIV",
          textSnippet: "PRIVATE-DOM-SENTINEL",
          textPrefix: "PRIVATE-DOM-SENTINEL",
          textSuffix: "PRIVATE-DOM-SENTINEL",
          neighborText: "PRIVATE-DOM-SENTINEL",
          fingerprint: "1:2:3",
        },
        rect: { xPct: 0, yPct: 0, wPct: 0.5, hPct: 0.5 },
        scrollX: 0,
        scrollY: 0,
        viewportW: 1280,
        viewportH: 720,
        devicePixelRatio: 1,
      },
    ],
  };
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("private OpenBB feedback service", () => {
  it("requires a session, rejects foreign origins and hosts, and scopes the project", async () => {
    const app = createApp(fixture());
    expect((await app(request(""))).status).toBe(401);
    const cookie = await login(app);
    expect((await app(request(cookie, "POST", payload(), "https://untrusted.invalid"))).status).toBe(403);
    expect((await app(request(cookie, "POST", payload(), ""))).status).toBe(403);
    expect((await app(new Request("http://untrusted.invalid/__siteping/api"))).status).toBe(403);
    expect((await app(request(cookie, "POST", { ...payload(), projectName: "other-project" }))).status).toBe(403);
  });

  it("persists redacted reports and status changes across a fresh service instance", async () => {
    const options = fixture();
    const app = createApp(options);
    const cookie = await login(app);
    const created = await app(request(cookie, "POST", payload()));
    expect(created.status).toBe(201);
    const feedback = await created.json();
    expect(feedback.url).toBe("/app/test");
    expect(feedback.screenshotUrl).toBeNull();
    expect(feedback.diagnostics).toBeNull();
    expect(feedback.annotations[0].cssSelector).toBe("#test-widget");
    const changed = await app(
      request(cookie, "PATCH", {
        id: feedback.id,
        projectName: PROJECT,
        status: "resolved",
      }),
    );
    expect(changed.status).toBe(200);
    const restarted = createApp(options);
    const response = await restarted(request(cookie));
    const result = await response.json();
    expect(result.feedbacks).toHaveLength(1);
    expect(result.feedbacks[0].status).toBe("resolved");
    expect(result.feedbacks[0].resolvedAt).toBeTruthy();
    const stored = readFileSync(join(options.dataDir, "feedback.json"), "utf8");
    expect(stored).not.toContain("PRIVATE-DOM-SENTINEL");
    expect(stored).not.toContain("private-query");
    expect(stored).not.toContain("private-fragment");
  });
});
