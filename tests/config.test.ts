import { describe, expect, it } from "vitest";

import { loadConfig } from "../src/config.js";

describe("loadConfig", () => {
  it("loads secrets only from the provided environment", () => {
    expect(loadConfig({
      WECOM_BOT_ID: "bot-from-env",
      WECOM_BOT_SECRET: "secret-from-env",
    })).toEqual({
      wecomBotId: "bot-from-env",
      wecomBotSecret: "secret-from-env",
      openHandsBaseUrl: "http://localhost:4000",
      databasePath: "data/bridge.sqlite",
    });
  });

  it("fails fast without exposing another credential", () => {
    expect(() => loadConfig({ WECOM_BOT_ID: "bot-only" }))
      .toThrow("WECOM_BOT_SECRET");
  });
});
