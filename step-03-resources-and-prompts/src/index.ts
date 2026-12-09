import { createMcpHandler } from "agents/mcp/server";
import { setNotifier } from "./notify";
import { createServer } from "./server";

// Created once, when the Worker starts. We pass the factory itself, not a
// server instance. The handler serves /mcp by default.
const handler = createMcpHandler(createServer);

// The handler's notify controls send list-changed messages to open streams.
setNotifier(handler.notify);

export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
