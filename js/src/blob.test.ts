import { afterEach, describe, it, expect, vi } from "vitest";
import type { ModalGrpcClient } from "./client";
import type { Profile } from "./config";
import {
  blobDownload,
  blobUpload,
  _retryHttpRequest as retryHttpRequest,
} from "./blob";

describe("retryHttpRequest", () => {
  it("succeeds on first attempt", async () => {
    const fn = vi.fn().mockResolvedValue("ok");
    const result = await retryHttpRequest(fn, 3, 1);
    expect(result).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("retries on failure and eventually succeeds", async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(new Error("fail 1"))
      .mockRejectedValueOnce(new Error("fail 2"))
      .mockResolvedValue("ok");
    const result = await retryHttpRequest(fn, 3, 1);
    expect(result).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("throws after exhausting all attempts", async () => {
    const fn = vi.fn().mockRejectedValue(new Error("persistent error"));
    await expect(retryHttpRequest(fn, 3, 1)).rejects.toThrow(
      "persistent error",
    );
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("respects custom attempt count", async () => {
    const fn = vi.fn().mockRejectedValue(new Error("error"));
    await expect(retryHttpRequest(fn, 5, 1)).rejects.toThrow("error");
    expect(fn).toHaveBeenCalledTimes(5);
  });

  it("throws the last error when all attempts fail", async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(new Error("error 1"))
      .mockRejectedValueOnce(new Error("error 2"))
      .mockRejectedValueOnce(new Error("error 3"));
    await expect(retryHttpRequest(fn, 3, 1)).rejects.toThrow("error 3");
  });

  it("uses exponential backoff between retries", async () => {
    vi.useFakeTimers();
    const fn = vi
      .fn()
      .mockRejectedValueOnce(new Error("fail"))
      .mockResolvedValue("ok");

    const promise = retryHttpRequest(fn, 3, 300);
    await vi.advanceTimersByTimeAsync(0);
    expect(fn).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(300);
    expect(fn).toHaveBeenCalledTimes(2);

    const result = await promise;
    expect(result).toBe("ok");
    vi.useRealTimers();
  });
});

describe("blob response cleanup", () => {
  const profile = {} as Profile;
  const url = "https://example.com/blob";
  const target = {
    blobGet: async () => ({ downloadUrl: url }),
    blobCreate: async () => ({
      uploadUrl: url,
      blobId: "bl-test",
      blobIds: [],
    }),
  } as unknown as ModalGrpcClient;

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("cancels a failed download body before retrying and reads the successful body", async () => {
    const cancel = vi.fn();
    const retry = vi.fn(async () => new Response("result"));
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(new ReadableStream({ cancel }), { status: 503 }),
        )
        .mockImplementationOnce(retry),
    );

    const result = await blobDownload(target, profile, "bl-test");

    expect(new TextDecoder().decode(result)).toBe("result");
    expect(cancel).toHaveBeenCalledBefore(retry);
  });

  it("does not retry a successful upload if its response body fails to cancel", async () => {
    const cancel = vi.fn().mockRejectedValue(new Error("connection reset"));
    const fetch = vi.fn(
      async () => new Response(new ReadableStream({ cancel })),
    );
    vi.stubGlobal("fetch", fetch);

    await expect(
      blobUpload(target, profile, new Uint8Array([1])),
    ).resolves.toBe("bl-test");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
