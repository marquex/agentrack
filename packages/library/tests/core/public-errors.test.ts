import { describe, expect, test } from "bun:test";
import { AgentrackError, ErrorCodes, TransactionRecoveryError } from "../../src/core/errors";
import {
  UNEXPECTED_PUBLIC_ERROR,
  withPublicErrors,
  withPublicErrorsAsync,
} from "../../src/core/public-errors";

describe("public error boundaries", () => {
  test("sync helper returns successful values without an envelope", () => {
    const value = { id: "issue-1" };
    expect(withPublicErrors(() => value)).toBe(value);
    expect(withPublicErrors(() => 0)).toBe(0);
  });

  test("sync helper preserves an AgentrackError instance", () => {
    const error = new AgentrackError("NOT_FOUND", "Missing issue", 5);
    expect(
      withPublicErrors(() => {
        throw error;
      }),
    ).toBe(error);
  });

  test("sync helper sanitizes unexpected errors and thrown values", () => {
    const secret = "token=super-secret /Users/alice/private";
    for (const thrown of [new Error(secret), secret, { message: secret }, null]) {
      const result = withPublicErrors(() => {
        throw thrown;
      });
      expect(result).toBeInstanceOf(AgentrackError);
      expect(result).toMatchObject(UNEXPECTED_PUBLIC_ERROR);
      expect(JSON.stringify(result)).not.toContain("super-secret");
      expect(result.message).not.toContain("/Users/alice");
    }
  });

  test("async helper returns successful values without an envelope", async () => {
    const value = ["a", "b"];
    await expect(withPublicErrorsAsync(() => Promise.resolve(value))).resolves.toBe(value);
  });

  test("async helper preserves AgentrackError on sync throw and rejection", async () => {
    const syncError = new AgentrackError("INVALID_PARAMS", "Bad input", 10);
    const rejectedError = new AgentrackError("NOT_FOUND", "Missing", 5);
    await expect(
      withPublicErrorsAsync(() => {
        throw syncError;
      }),
    ).resolves.toBe(syncError);
    await expect(withPublicErrorsAsync(() => Promise.reject(rejectedError))).resolves.toBe(
      rejectedError,
    );
  });

  test("preserves structured recovery errors and safe retry guidance", async () => {
    const recovery = new TransactionRecoveryError("/private/tracker/journal", undefined, "tx-id");
    const result = await withPublicErrorsAsync(() => Promise.reject(recovery));
    expect(result).toBe(recovery);
    expect(result).toMatchObject({
      result: ErrorCodes.TRANSACTION_RECOVERY_REQUIRED.result,
      retryGuidance: expect.stringContaining("Do not retry"),
      transactionId: "tx-id",
    });
    expect(JSON.stringify(result)).not.toContain("/private/tracker");
  });

  test("async helper sanitizes unexpected sync throws and rejections", async () => {
    const secret = "password=hunter2";
    const syncResult = await withPublicErrorsAsync(() => {
      throw new Error(secret);
    });
    const rejectedResult = await withPublicErrorsAsync(() => Promise.reject(secret));
    for (const result of [syncResult, rejectedResult]) {
      expect(result).toBeInstanceOf(AgentrackError);
      expect(result).toMatchObject(UNEXPECTED_PUBLIC_ERROR);
      expect(result.message).not.toContain(secret);
    }
  });

  test("sync helper does not absorb a later async rejection", async () => {
    const rejected = Promise.reject(new Error("private detail"));
    const result = withPublicErrors(() => rejected);
    expect(result).toBe(rejected);
    await expect(result).rejects.toThrow("private detail");
  });

  test("helpers do not invoke synchronization themselves", async () => {
    let syncCalls = 0;
    const noSyncOperation = () => {
      syncCalls++;
      return "local result";
    };

    expect(withPublicErrors(noSyncOperation)).toBe("local result");
    await expect(withPublicErrorsAsync(noSyncOperation)).resolves.toBe("local result");
    expect(syncCalls).toBe(2);
  });
});
