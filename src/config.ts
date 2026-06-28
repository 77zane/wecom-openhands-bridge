export interface BridgeConfig {
  wecomBotId: string;
  wecomBotSecret: string;
  openHandsBaseUrl: string;
  databasePath: string;
}

export function loadConfig(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): BridgeConfig {
  return {
    wecomBotId: requireEnvironment(environment, "WECOM_BOT_ID"),
    wecomBotSecret: requireEnvironment(environment, "WECOM_BOT_SECRET"),
    openHandsBaseUrl: environment.OPENHANDS_BASE_URL?.trim() || "http://localhost:4000",
    databasePath: environment.DATABASE_PATH?.trim() || "data/bridge.sqlite",
  };
}

function requireEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
  name: string,
): string {
  const value = environment[name]?.trim();
  if (!value) {
    throw new Error(`missing required environment variable: ${name}`);
  }
  return value;
}
