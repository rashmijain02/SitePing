# Local OpenBB feedback

SitePing adds an annotation button to the local Workspace and a private triage
inbox. It does not publish reports to GitHub or change the pinned Workspace
submodule.

## Use

- Workspace: <http://127.0.0.1:1420>
- Inbox: <http://127.0.0.1:1425>

Use the dedicated Chrome window opened below. Click the round SitePing button
at the bottom left, select the pencil/annotation action, and drag over the
broken area. Select **Bug**, describe the expected and actual behavior, and
click **Send**. The report appears in the inbox, where it can be discussed,
marked in progress, resolved, reopened, or deleted.

The button is available on Workspace `/app` pages, not its login page.
Existing Chrome profiles need a separate inbox unlock; the browser launcher
unlocks its own dedicated profile without printing or embedding credentials.
Close that dedicated Chrome window before running the browser launcher again.

## Build and start on Windows

Requirements: the sibling `OpenBB` checkout with its supported local setup
already completed, PowerShell 7, Node.js, Bun, and installed Google Chrome.
From the SitePing checkout, install dependencies on a fresh checkout and build:

```powershell
bun install --frozen-lockfile --linker=hoisted
bun run openbb:build
.\scripts\start-openbb.ps1
```

Keep that PowerShell window running. The startup script protects the runtime
directory and refuses to replace an existing listener on port 1425. It does
not start, stop, or reconfigure other services.
`bun run openbb:start` invokes the same protected startup script.

In another PowerShell window, use only OpenBB's supported lifecycle scripts.
When changing an already running Workspace to enable this overlay:

```powershell
Set-Location ..\OpenBB
.\scripts\stop_self_hosted_workspace.ps1
.\scripts\run_self_hosted_workspace.ps1 -SitePing
.\scripts\test_self_hosted_workspace.ps1
```

When Workspace is stopped, omit the stop step. Do not rerun setup for a
restart: setup rotates the managed credentials. SitePing must be healthy
before the enabled launcher will change the Workspace stack.

Finally, from the SitePing checkout:

```powershell
bun run openbb:open
```

This opens Workspace and the unlocked inbox in two Chrome tabs, using the
existing managed local Workspace login. It never accepts legal terms.
If terms require review, open Workspace and complete that review manually.

Stop SitePing with Ctrl+C in its service window. To disable the overlay,
use OpenBB's supported stop/run/test flow again, without `-SitePing`.
No Windows service, scheduled task, or unattended startup is installed.

## Storage, access, and privacy

Runtime data is outside Git, under `%LOCALAPPDATA%\OpenBB-dev\siteping`.
The startup script restricts inherited directory access to the current
Windows user and SYSTEM. `access.json` contains the private local access key;
never print, commit, or share it. Reports and comments persist in
`feedback.json`, atomically replaced on successful mutations. The private
Chrome profile and sanitized service log live in the same directory.
Keep this directory across restarts; losing it loses local feedback.

The service binds only to `127.0.0.1:1425`. Reads and writes require an
HttpOnly, SameSite=Strict cookie. Host, write Origin, and project checks
restrict the integration to the two exact local origins and
`openbb-workspace`. It is not a multi-user or remotely exposed deployment.

Screenshots, console capture, and network diagnostics are disabled.
The server removes automatic anchor text, URL queries/fragments, screenshots,
and diagnostics before saving a report. It retains the message, comments,
page path, viewport/user-agent, and structural DOM anchors/geometry.
Generic local reviewer/maintainer identities are used, not a personal email.

**Browser retry caveat:** the stock widget transiently collects anchor text.
Failed/offline submissions can retain that text in the Workspace browser's
`siteping_retry_queue` localStorage entry until retried or removed. Server
redaction happens after receipt, not before that browser queue. Do not put
secrets in reports or annotate sensitive content. Clearing browser site data
also removes unsent reports and signs you out.

No issue-tracker hooks, webhooks, screenshots, or external feedback sync are
configured. Workspace and its data providers retain their existing network
behavior; this is not an offline mode for OpenBB. Publish only deliberately
reviewed, redacted reports rather than uploading the runtime directory.

## Focused checks

```powershell
bun run test:run e2e/openbb-feedback.test.mjs
bun run biome check integrations\openbb e2e\openbb-feedback.test.mjs package.json
```

The OpenBB launcher tests are
`OpenBB\scripts\tests\Run-SelfHostedWorkspace.Tests.ps1` and use Pester 4.
