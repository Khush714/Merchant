/**
 * Standalone test loader for modules that use Next.js-only imports and `@/` path aliases.
 *
 * Registers before the test module is evaluated, so tests can import the real source modules
 * instead of duplicating their logic. No database connection is opened: the placeholder URL is
 * only needed because src/db/index.ts validates the environment at import time.
 */
import { registerHooks } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import { existsSync, statSync } from "node:fs";

process.env.DATABASE_URL ??= "postgresql://postgres:postgres@127.0.0.1:5432/unit-tests";

const sourceRoot = pathToFileURL(`${process.cwd()}/src/`);
const stub = (body) => `data:text/javascript,${encodeURIComponent(body)}`;
const empty = "data:text/javascript,";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only") return { url: empty, shortCircuit: true };
    if (specifier === "next/headers") {
      return {
        url: stub(`export function cookies() { throw new Error("cookies() is unavailable in standalone tests"); }
export function headers() { throw new Error("headers() is unavailable in standalone tests"); }`),
        shortCircuit: true,
      };
    }
    if (specifier === "next/server") {
      return {
        url: stub(`
export const NextResponse = {
  json(body, init = {}) {
    return { body, status: init.status ?? 200, headers: new Headers(init.headers ?? {}) };
  },
  next(init = {}) { return { status: 200, headers: new Headers(init.headers ?? {}) }; },
  redirect(url, init = {}) { return { status: init.status ?? 307, headers: new Headers({ location: String(url) }) }; },
};
export class NextRequest {
  constructor(input, init = {}) {
    this.url = String(input);
    this.headers = new Headers(init.headers);
    this.method = init.method ?? "GET";
    this.body = init.body ?? null;
  }
  get nextUrl() { return new URL(this.url); }
}
`),
        shortCircuit: true,
      };
    }

    const resolved = specifier.startsWith("@/")
      ? new URL(specifier.slice(2), sourceRoot).href
      : specifier;
    if (!resolved.startsWith("file:")) return nextResolve(resolved, context);

    const path = fileURLToPath(resolved);
    if (!existsSync(path)) {
      if (existsSync(`${path}.ts`)) return nextResolve(`${resolved}.ts`, context);
      if (existsSync(`${path}/index.ts`)) return nextResolve(`${resolved}/index.ts`, context);
    } else if (statSync(path).isDirectory() && existsSync(`${path}/index.ts`)) {
      return nextResolve(`${resolved}/index.ts`, context);
    }
    return nextResolve(resolved, context);
  },
});
