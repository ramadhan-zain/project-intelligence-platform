// Web shell (T-070): sign-in errors and success, the organization / project switcher, and the SSE hook refreshing
// a project's queries on a change message without a reload (FR-9.13).
import type { SessionResponse } from "@pip/contracts";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const replace = vi.fn();
let search = new URLSearchParams();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push: vi.fn() }),
  useSearchParams: () => search,
  useParams: () => ({}),
  usePathname: () => "/",
}));

const { SignInForm } = await import("@/components/auth/sign-in-form");
const { Switcher } = await import("@/components/shell/switcher");
const { LiveIndicator } = await import("@/components/shell/live-indicator");
const { projectKey, useProjectChanges } = await import("@/lib/sse");

function wrap(
  children: ReactNode,
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

/** A fetch answering by path; unknown paths answer 404. */
function mockFetch(routes: Record<string, (init?: RequestInit) => { status: number; body?: unknown }>) {
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url, "http://localhost").pathname;
    const answer = routes[`${init?.method ?? "GET"} ${path}`]?.(init) ?? {
      status: 404,
      body: { error: "not_found", message: "Not found" },
    };
    return new Response(answer.body === undefined ? null : JSON.stringify(answer.body), {
      status: answer.status,
    });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

beforeEach(() => {
  replace.mockReset();
  search = new URLSearchParams();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const USER = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Jamie Doe",
  email: "jamie@acme.test",
  image: null,
};
const ORG = { id: "22222222-2222-4222-8222-222222222222", name: "Acme Studio", slug: "acme-studio" };
const OTHER = { id: "33333333-3333-4333-8333-333333333333", name: "Northwind", slug: "northwind" };
const PROJECT_ID = "44444444-4444-4444-8444-444444444444";
const SESSION = {
  user: USER,
  memberships: [
    { organization: ORG, role: "owner", status: "active" },
    { organization: OTHER, role: "member", status: "active" },
  ],
} as SessionResponse;

describe("sign-in", () => {
  it("shows the invalid_credentials message, then lands on `next` after a good sign-in", async () => {
    search = new URLSearchParams({ next: "/acme-studio" });
    let attempt = 0;
    const fetch = mockFetch({
      "POST /api/auth/sign-in": () => {
        attempt += 1;
        return attempt === 1
          ? { status: 401, body: { error: "invalid_credentials", message: "Invalid e-mail or password" } }
          : { status: 200, body: SESSION };
      },
    });
    render(wrap(<SignInForm />));
    fireEvent.change(screen.getByLabelText("E-mail"), { target: { value: "jamie@acme.test" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "wrong" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect((await screen.findByRole("alert")).textContent).toContain("E-mail or password is incorrect.");
    expect(replace).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "correct horse battery" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/acme-studio"));
    const body = JSON.parse(String(fetch.mock.calls.at(-1)?.[1]?.body));
    expect(body).toEqual({ email: "jamie@acme.test", password: "correct horse battery" });
  });

  it("never follows a `next` that leaves the site", async () => {
    search = new URLSearchParams({ next: "//evil.example/path" });
    mockFetch({ "POST /api/auth/sign-in": () => ({ status: 200, body: SESSION }) });
    render(wrap(<SignInForm />));
    fireEvent.change(screen.getByLabelText("E-mail"), { target: { value: "jamie@acme.test" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "correct horse battery" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
  });
});

describe("switcher", () => {
  it("lists the caller's organizations and the current organization's projects", async () => {
    mockFetch({
      "GET /api/projects": () => ({
        status: 200,
        body: {
          items: [{ id: PROJECT_ID, name: "Client Portal", status: "active" }],
          next_cursor: null,
          total: 1,
        },
      }),
    });
    render(wrap(<Switcher session={SESSION} org={ORG} projectId={PROJECT_ID} />));
    const trigger = screen.getByRole("button");
    expect(trigger.textContent).toContain("Acme Studio");
    await waitFor(() => expect(trigger.textContent).toContain("Client Portal"));
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    expect((await screen.findByRole("menuitem", { name: /Northwind/ })).getAttribute("href")).toBe(
      "/northwind",
    );
    expect(screen.getByRole("menuitem", { name: /Client Portal/ }).getAttribute("href")).toBe(
      `/acme-studio/p/${PROJECT_ID}/overview`,
    );
  });
});

class FakeEventSource {
  static last: FakeEventSource | null = null;
  readonly listeners = new Map<string, Set<() => void>>();
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(readonly url: string) {
    FakeEventSource.last = this;
  }
  addEventListener(type: string, fn: () => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)?.add(fn);
  }
  removeEventListener(type: string, fn: () => void) {
    this.listeners.get(type)?.delete(fn);
  }
  close() {
    this.closed = true;
  }
  emit(type: string) {
    for (const fn of this.listeners.get(type) ?? []) fn();
  }
}

/** A page with one project query and the live state, as a project screen has them. */
function LivePage({ load }: { load: () => Promise<{ titles: string[] }> }) {
  const live = useProjectChanges(PROJECT_ID);
  const tasks = useQuery({ queryKey: [...projectKey(PROJECT_ID), "tasks"], queryFn: load });
  return (
    <>
      <LiveIndicator state={live} />
      <ul>
        {tasks.data?.titles.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
    </>
  );
}

describe("project changes (SSE)", () => {
  it("opens the project's stream, shows Live, and refreshes the project's queries on a change", async () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    let version = 0;
    const load = vi.fn(async () => {
      version += 1;
      return { titles: [`Task v${version}`] };
    });

    const view = render(wrap(<LivePage load={load} />));
    expect(await screen.findByText("Task v1")).toBeTruthy();
    const source = FakeEventSource.last as FakeEventSource;
    expect(source.url).toBe(`/api/events/stream?project_id=${PROJECT_ID}`);
    expect(screen.getByText("Connecting…")).toBeTruthy();

    act(() => source.onopen?.());
    expect(screen.getByText("Live")).toBeTruthy();

    act(() => source.emit("task.changed"));
    expect(await screen.findByText("Task v2")).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);

    act(() => source.onerror?.());
    expect(screen.getByText("Reconnecting…")).toBeTruthy();

    view.unmount();
    expect(source.closed).toBe(true);
  });
});
