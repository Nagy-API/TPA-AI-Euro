import { createWebDemoServer } from "./bootstrap/web-demo.ts";

const app = createWebDemoServer(process.env);
const port = Number(process.env.PORT ?? "3000");
app.listen(port, "127.0.0.1", () => {
  const address = app.address();
  if (address && typeof address !== "string") {
    console.log("TPA AI demo server listening on http://127.0.0.1:" + address.port + " (mock identity / mock coverage)");
  }
});
