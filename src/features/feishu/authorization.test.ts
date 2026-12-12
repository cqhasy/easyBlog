import { describe, expect, it, vi } from "vitest";
import { createFeishuAuthorization } from "./authorization";

const pending = { connected: false, pending: true, error: null };
const connected = { connected: true, pending: false, error: null };

function credentials() {
  const data = new FormData();
  data.set("client-id", "cli_example");
  data.set("client-secret", "test-only-value");
  return data;
}

async function withTimers(run: () => Promise<void>) {
  vi.useFakeTimers();
  try {
    await run();
  } finally {
    vi.useRealTimers();
  }
}

describe("shared Feishu authorization flow", () => {
  it("waits for browser authorization and reports its completion once", () => withTimers(async () => {
    const start = vi.fn(async () => undefined);
    const status = vi.fn().mockResolvedValueOnce(pending).mockResolvedValue(connected);
    const onChange = vi.fn();
    const authorization = createFeishuAuthorization({ feishuAuthorizationStatus: status, startFeishuAuthorization: start }, onChange, () => true);

    await authorization.start(credentials());
    expect(start).toHaveBeenCalledExactlyOnceWith("cli_example", "test-only-value");
    expect(authorization.view().status).toEqual(pending);
    expect(onChange).not.toHaveBeenCalledWith(true);

    await vi.advanceTimersByTimeAsync(3000);
    expect(authorization.view().status).toEqual(connected);
    expect(status).toHaveBeenCalledTimes(2);
    expect(onChange.mock.calls.filter(([completed]) => completed)).toEqual([[true]]);
  }));

  it("stops polling after leaving the page and reads the resulting connection on return", () => withTimers(async () => {
    const status = vi.fn().mockResolvedValueOnce(pending).mockResolvedValue(connected);
    let active = true;
    const api = { feishuAuthorizationStatus: status, startFeishuAuthorization: async () => undefined };
    const authorization = createFeishuAuthorization(api, () => undefined, () => active);
    await authorization.start(credentials());
    active = false;
    await vi.advanceTimersByTimeAsync(3000);
    expect(status).toHaveBeenCalledTimes(1);

    const reopened = createFeishuAuthorization(api, () => undefined, () => true);
    reopened.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(reopened.view().status).toEqual(connected);
  }));
});
