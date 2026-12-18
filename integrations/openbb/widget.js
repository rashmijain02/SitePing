import { initSiteping } from "../../packages/widget/dist/index.js";

if (window.location.origin === "http://127.0.0.1:1420") {
  let widget;
  const update = () => {
    if (window.location.pathname.startsWith("/app")) {
      widget ??= initSiteping({
        endpoint: "/__siteping/api",
        projectName: "openbb-workspace",
        forceShow: true,
        position: "bottom-left",
        theme: "dark",
        enableScreenshot: false,
        captureDiagnostics: false,
        defaultPanelScope: "all",
        deepLink: true,
        identity: { name: "Local reviewer", email: "reviewer@localhost.invalid" },
        panelActions: [{ id: "inbox", label: "Open feedback inbox", href: "http://127.0.0.1:1425" }],
      });
    } else {
      widget?.destroy();
      widget = undefined;
    }
  };
  update();
  window.setInterval(update, 1000);
}
