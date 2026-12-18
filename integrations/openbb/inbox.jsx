import { createRoot } from "react-dom/client";
import { SitepingInbox } from "../../packages/dashboard/dist/index.js";

createRoot(document.getElementById("root")).render(
  <SitepingInbox
    projects="openbb-workspace"
    endpoint="/__siteping/api"
    siteUrl="http://127.0.0.1:1420"
    theme="dark"
    author={{ name: "Local maintainer" }}
  />,
);
