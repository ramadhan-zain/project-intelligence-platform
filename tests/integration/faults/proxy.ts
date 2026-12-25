// A TCP proxy in front of one dependency (PostgreSQL, Redis, the GitHub mock) for the fault-injection tests
// (T-105): only the code under test connects through it, so cutting it fails that code's connections and leaves
// every other connection of the suite alone. `cut()` drops every open connection and refuses new ones until
// `restore()`, as a stopped container or a dropped network would.
import { connect, createServer, type Server, type Socket } from "node:net";

export interface FaultProxy {
  /** The local port that forwards to the target. */
  port: number;
  /** Rewrites `url`'s host and port to the proxy's. */
  through(url: string): string;
  cut(): void;
  restore(): void;
  readonly down: boolean;
  close(): Promise<void>;
}

export async function startProxy(target: { host: string; port: number }): Promise<FaultProxy> {
  const open = new Set<Socket>();
  let down = false;
  const server: Server = createServer((client) => {
    if (down) {
      client.destroy();
      return;
    }
    const upstream = connect(target.port, target.host);
    open.add(client);
    open.add(upstream);
    const drop = () => {
      client.destroy();
      upstream.destroy();
      open.delete(client);
      open.delete(upstream);
    };
    client.on("error", drop).on("close", drop);
    upstream.on("error", drop).on("close", drop);
    client.pipe(upstream);
    upstream.pipe(client);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return {
    port,
    through(url: string) {
      const u = new URL(url);
      u.hostname = "127.0.0.1";
      u.port = String(port);
      return u.toString();
    },
    cut() {
      down = true;
      for (const socket of open) socket.destroy();
      open.clear();
    },
    restore() {
      down = false;
    },
    get down() {
      return down;
    },
    close() {
      for (const socket of open) socket.destroy();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

/** The host and port of a `postgres://`, `redis://` or `http://` URL. */
export function targetOf(url: string): { host: string; port: number } {
  const u = new URL(url);
  return { host: u.hostname === "localhost" ? "127.0.0.1" : u.hostname, port: Number(u.port) };
}
