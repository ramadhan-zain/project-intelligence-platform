// One LISTEN on `project_changes` per API process, fanned out to the streams subscribed to each project
// (T-038, FR-9.10, ARCHITECTURE §4). Permission filtering is the stream's (stream.ts); the hub only routes.
import { ProjectChangeNotice } from "@pip/contracts";
import { type createSql, PROJECT_CHANGES_CHANNEL } from "@pip/db";
import type { FastifyBaseLogger } from "fastify";

export type Sql = ReturnType<typeof createSql>;
export type ChangeListener = (notice: ProjectChangeNotice) => void;

export class ChangeHub {
  private readonly byProject = new Map<string, Set<ChangeListener>>();
  private listening: Promise<{ unlisten: () => Promise<void> }> | null = null;

  constructor(
    private readonly sql: Sql,
    private readonly log: FastifyBaseLogger,
  ) {}

  /**
   * Starts listening, once; a failed start is tried again on the next call. Once started, postgres.js
   * reconnects and listens again by itself after a lost connection.
   */
  async start(): Promise<void> {
    this.listening ??= this.sql.listen(PROJECT_CHANGES_CHANNEL, (payload) => this.dispatch(payload));
    try {
      await this.listening;
    } catch (err) {
      this.listening = null;
      throw err;
    }
  }

  async stop(): Promise<void> {
    const listening = this.listening;
    this.listening = null;
    if (listening) await (await listening.catch(() => null))?.unlisten();
  }

  /** Calls `listener` with each change of `projectId` until the returned function is called. */
  subscribe(projectId: string, listener: ChangeListener): () => void {
    let listeners = this.byProject.get(projectId);
    if (!listeners) {
      listeners = new Set();
      this.byProject.set(projectId, listeners);
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0 && this.byProject.get(projectId) === listeners)
        this.byProject.delete(projectId);
    };
  }

  private dispatch(payload: string): void {
    let notice: ProjectChangeNotice;
    try {
      notice = ProjectChangeNotice.parse(JSON.parse(payload));
    } catch (err) {
      this.log.warn({ err }, "ignored an invalid project_changes notification");
      return;
    }
    for (const listener of this.byProject.get(notice.project_id) ?? []) listener(notice);
  }
}
