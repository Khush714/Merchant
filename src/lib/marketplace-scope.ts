import { createHmac } from "node:crypto";

/**
 * Companion to Marketplace's `merchant-app-scope.ts`. The paired apps share
 * `MERCHANT_APP_INTEGRATION_SECRET` server-side; this module signs the exact
 * capability the Merchant route checked before calling Marketplace.
 */

export const MERCHANT_SCOPE_HEADER = "x-savour-scope";
export const MERCHANT_SCOPE_TIMESTAMP_HEADER = "x-savour-scope-timestamp";
export const MERCHANT_SCOPE_SIGNATURE_HEADER = "x-savour-scope-signature";

export type MarketplaceScope = "settlements.read" | "finance.write";

export function marketplaceScopeMessage(input: {
  businessId: string;
  scope: MarketplaceScope;
  timestamp: number | string;
  method: string;
  path: string;
}): string {
  return [
    "savour-merchant-scope:v1",
    input.businessId,
    input.scope,
    String(input.timestamp),
    input.method.toUpperCase(),
    input.path,
  ].join("\n");
}

export function marketplaceScopeHeaders(input: {
  secret: string;
  businessId: string;
  scope: MarketplaceScope;
  method: string;
  path: string;
  nowEpochSeconds?: number;
}): Record<string, string> {
  const secret = input.secret.trim();
  if (secret.length < 32) throw new Error("Merchant pairing secret is not configured.");
  const timestamp = String(input.nowEpochSeconds ?? Math.floor(Date.now() / 1000));
  const signature = createHmac("sha256", secret)
    .update(marketplaceScopeMessage({
      businessId: input.businessId,
      scope: input.scope,
      timestamp,
      method: input.method,
      path: input.path,
    }), "utf8")
    .digest("hex");
  return {
    [MERCHANT_SCOPE_HEADER]: input.scope,
    [MERCHANT_SCOPE_TIMESTAMP_HEADER]: timestamp,
    [MERCHANT_SCOPE_SIGNATURE_HEADER]: signature,
  };
}
