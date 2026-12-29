export function readConfig(env = process.env) {
  const apiKey = env.HEYPAY_API_KEY?.trim() || "";
  const secret = env.HEYPAY_WEBHOOK_SECRET?.trim() || "";
  const apiUrl = URL.parse(env.HEYPAY_API_URL ?? "https://app.heypayfi.xyz");
  const port = Number(env.PORT ?? 3000);
  const dataDir = (env.DATA_DIR ?? "./data").trim();

  if (apiKey && !/^hp_(live|test)_[\w-]+$/.test(apiKey)) {
    throw new Error("HEYPAY_API_KEY must be a live or test key from HeyPay.");
  }
  if (secret && !/^whsec_[\w-]+$/.test(secret)) {
    throw new Error("HEYPAY_WEBHOOK_SECRET must be a signing secret starting with whsec_.");
  }
  if (
    !apiUrl ||
    apiUrl.href !== apiUrl.origin + "/" ||
    !(
      apiUrl.protocol === "https:" ||
      (apiUrl.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(apiUrl.hostname))
    )
  ) {
    throw new Error("HEYPAY_API_URL must be an HTTPS origin, or HTTP on localhost.");
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be a number from 1 to 65535.");
  }
  if (!dataDir) throw new Error("Set DATA_DIR to a folder for the store database.");

  return {
    apiKey,
    secret,
    apiUrl: apiUrl.origin,
    port,
    dataDir,
    mode: !apiKey ? null : apiKey.startsWith("hp_live_") ? "LIVE" : "TEST",
    railway: Boolean(env.RAILWAY_ENVIRONMENT),
  };
}
