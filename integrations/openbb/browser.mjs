import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKSPACE = "http://127.0.0.1:1420";
const INBOX = "http://127.0.0.1:1425";

function assertOrigin(page, expected) {
  if (new URL(page.url()).origin !== expected) throw new Error("Refusing login outside the expected loopback service");
}

export async function openWorkspace() {
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: This local browser launcher is not a cached Turbo task.
  const localAppData = process.env.LOCALAPPDATA;
  if (!localAppData) throw new Error("This launcher requires the configured Windows environment");
  const runtime = join(localAppData, "OpenBB-dev", "siteping");
  if (!existsSync(join(runtime, "access.json"))) throw new Error("Start scripts/start-openbb.ps1 first");
  const context = await chromium.launchPersistentContext(join(runtime, "browser-profile"), {
    channel: "chrome",
    headless: false,
    viewport: { width: 1680, height: 1000 },
    args: ["--disable-background-networking", "--no-first-run"],
  });
  let stage = "opening the feedback inbox";
  try {
    const inbox = context.pages()[0] ?? (await context.newPage());
    await inbox.goto(INBOX, { waitUntil: "domcontentloaded" });
    assertOrigin(inbox, INBOX);
    if (await inbox.getByLabel("Local access key").isVisible()) {
      stage = "unlocking the feedback inbox";
      const { password } = JSON.parse(readFileSync(join(runtime, "access.json"), "utf8"));
      await inbox.getByLabel("Local access key").fill(password);
      assertOrigin(inbox, INBOX);
      await inbox.getByRole("button", { name: "Unlock inbox", exact: true }).click();
    }
    stage = "waiting for the feedback inbox";
    await inbox.waitForFunction(() => document.title === "OpenBB feedback inbox");
    const workspace = await context.newPage();
    stage = "opening Workspace";
    await workspace.goto(`${WORKSPACE}/app`, { waitUntil: "domcontentloaded" });
    await Promise.race([
      workspace.getByLabel("Email", { exact: true }).waitFor({ timeout: 90000 }),
      workspace.getByRole("link", { name: "Connections", exact: true }).waitFor({ timeout: 90000 }),
    ]);
    assertOrigin(workspace, WORKSPACE);
    if (new URL(workspace.url()).pathname === "/login") {
      stage = "logging in to Workspace";
      const credentialsPath = join(
        HERE,
        "..",
        "..",
        "..",
        "OpenBB",
        "third_party",
        "workspace",
        "backend-api",
        "backend",
        "workspace-admin-credentials.secrets",
      );
      const credentials = JSON.parse(readFileSync(credentialsPath, "utf8").replace(/^\uFEFF/, ""));
      await workspace.getByLabel("Email", { exact: true }).fill(credentials.Email);
      await workspace.getByLabel("Password", { exact: true }).fill(credentials.Password);
      assertOrigin(workspace, WORKSPACE);
      await workspace.getByRole("button", { name: "Login", exact: true }).click();
      await workspace.waitForURL((url) => url.origin === WORKSPACE && url.pathname.startsWith("/app"), {
        timeout: 90000,
      });
    }
    stage = "checking Workspace terms and the feedback widget";
    if (await workspace.getByRole("button", { name: "tos-accept-button" }).isVisible()) {
      stage = "waiting for manual Workspace terms acceptance";
      throw new Error("Review and accept Workspace terms manually before continuing");
    }
    stage = "waiting for the feedback widget";
    await workspace.locator("siteping-widget").waitFor({ state: "attached" });
    await workspace.bringToFront();
    return { context, workspace, inbox };
  } catch {
    await context.close();
    throw new Error(`Local browser setup failed while ${stage}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { context } = await openWorkspace();
    console.log("Workspace and the private feedback inbox are open in Chrome.");
    await new Promise((done) => context.once("close", done));
  } catch {
    console.error(
      "Could not open local feedback. Check both local services, managed login, and manual terms acceptance.",
    );
    process.exitCode = 1;
  }
}
