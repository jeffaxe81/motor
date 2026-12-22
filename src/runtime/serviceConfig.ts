import { createHash, timingSafeEqual } from "node:crypto";

const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const digestPattern = /^[a-f0-9]{64}$/;
const permissionValues = ["assets:read", "assets:write"] as const;
type Permission = typeof permissionValues[number];

export interface ServiceIdentity { tenantId: string; userId: string; permissions: Permission[] }
interface Credential extends ServiceIdentity { digest: Buffer }
export interface ServiceConfig { databaseUrl: string; host: string; port: number; credentials: Credential[] }

function invalidConfig(field: string): never {
  // Never include connection URLs, credentials or raw configuration values in errors.
  throw new Error(`Invalid inventory service configuration: ${field}`);
}
function identifier(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 128 || value !== value.trim() || /[\u0000-\u001f\u007f]/.test(value)) invalidConfig("credential identity");
  return value;
}

export function parseServiceConfig(env: NodeJS.ProcessEnv): ServiceConfig {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) invalidConfig("DATABASE_URL");
  try {
    const url = new URL(databaseUrl);
    if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || url.pathname.length <= 1) invalidConfig("DATABASE_URL");
  } catch { invalidConfig("DATABASE_URL"); }

  const host = env.INVENTORY_HOST ?? "127.0.0.1";
  if (!["127.0.0.1", "::1", "0.0.0.0", "::"].includes(host)) invalidConfig("INVENTORY_HOST");
  const rawPort = env.INVENTORY_PORT ?? "8080";
  const port = Number(rawPort);
  if (!/^[1-9][0-9]{0,4}$/.test(rawPort) || port > 65535) invalidConfig("INVENTORY_PORT");

  let input: unknown;
  try { input = JSON.parse(env.INVENTORY_CLIENTS_JSON ?? "null"); } catch { invalidConfig("INVENTORY_CLIENTS_JSON"); }
  if (!Array.isArray(input) || input.length === 0 || input.length > 100) invalidConfig("INVENTORY_CLIENTS_JSON");
  const seen = new Set<string>();
  const credentials = input.map((item: unknown): Credential => {
    if (!item || typeof item !== "object" || Array.isArray(item)) invalidConfig("credential");
    const record = item as Record<string, unknown>;
    if (Object.keys(record).some(key => !["tokenSha256", "tenantId", "userId", "permissions"].includes(key))) invalidConfig("credential fields");
    const digest = record.tokenSha256;
    if (typeof digest !== "string" || !digestPattern.test(digest) || seen.has(digest)) invalidConfig("credential digest");
    seen.add(digest);
    const permissions = record.permissions;
    if (!Array.isArray(permissions) || permissions.length === 0 || permissions.length > 2 ||
        permissions.some(p => !permissionValues.includes(p)) || new Set(permissions).size !== permissions.length) invalidConfig("credential permissions");
    return { digest: Buffer.from(digest, "hex"), tenantId: identifier(record.tenantId),
      userId: identifier(record.userId), permissions: [...permissions] as Permission[] };
  });
  return { databaseUrl, host, port, credentials };
}

/** Only configured machine credentials confer identity. Headers cannot grant tenant or permission. */
export function resolveServiceIdentity(config: ServiceConfig, authorization: unknown, rawHeaders: readonly string[]): ServiceIdentity | null {
  let count = 0;
  for (let i = 0; i < rawHeaders.length; i += 2) if (rawHeaders[i]?.toLowerCase() === "authorization") count++;
  // Node may discard duplicate Authorization headers in the normalized header map.
  if (count !== 1 || typeof authorization !== "string") return null;
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(authorization);
  const token = match?.[1];
  if (!token || !tokenPattern.test(token)) return null;
  const digest = createHash("sha256").update(token, "utf8").digest();
  let matched: Credential | undefined;
  for (const candidate of config.credentials) {
    if (timingSafeEqual(digest, candidate.digest)) matched = candidate;
  }
  return matched ? { tenantId: matched.tenantId, userId: matched.userId, permissions: [...matched.permissions] } : null;
}
