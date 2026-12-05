import { createWebDemoServer } from "./bootstrap/web-demo.ts";

const app = createWebDemoServer(process.env, undefined, {
  reportDiagnostic: ({ operation, step, code, upstreamStatus, elapsedMs, reason }) => {
    console.error("Core synthetic development:", JSON.stringify({
      operation, step, code, upstreamStatus, elapsedMs, reason
    }));
  }
});
const port = Number(process.env.PORT ?? "3000");
app.listen(port, "127.0.0.1", () => {
  const address = app.address();
  if (address && typeof address !== "string") {
    const mode = process.env.TPA_BACKEND === "core" ? "Core synthetic development" : "mock identity / mock coverage";
    console.log("TPA AI server listening on http://127.0.0.1:" + address.port + " (" + mode + ")");
  }
});
