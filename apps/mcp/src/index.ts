import { createDatabase, createSql, resolveApiToken } from "@pip/db";
import { buildMcpServer } from "./server.js";

const port = Number(process.env.MCP_PORT ?? 3002);
const sql = createSql();
const { db } = createDatabase(sql);
const server = buildMcpServer({ resolveToken: (presented) => resolveApiToken(db, presented) });
server.listen(port, "0.0.0.0", () => console.log(JSON.stringify({ msg: "mcp listening", port })));

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () =>
    server.close(async () => {
      await sql.end({ timeout: 5 });
      process.exit(0);
    }),
  );
}
