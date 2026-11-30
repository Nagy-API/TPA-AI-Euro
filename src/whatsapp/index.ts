import { createLocalConversationProvider } from "../bootstrap/local-conversation.ts";
import { readWhatsAppConfig } from "./config.ts";
import { createWhatsAppServer } from "./server.ts";

const config = readWhatsAppConfig(process.env);
const provider = createLocalConversationProvider(config.intentMode, process.env);
const server = createWhatsAppServer({ config, provider, report: (event) => console.error("WhatsApp test:", event) });
server.on("error", () => {
  console.error("WhatsApp test: LISTEN_FAILED");
  process.exitCode = 1;
});
server.listen(config.port, "127.0.0.1", () => {
  console.log(`WhatsApp test webhook listening on 127.0.0.1:${config.port} (synthetic accounts)`);
});
