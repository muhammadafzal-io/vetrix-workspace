// Runs before every test file (vitest.config.ts setupFiles). Database tests
// open Neon connections with the plain Pool; like the app (neon-pool.ts),
// they use the `ws` WebSocket package, because Node's built-in WebSocket
// failed to connect here with only "non-101 status code".
import { neonConfig } from "@neondatabase/serverless";
import ws from "ws";

neonConfig.webSocketConstructor = ws;
