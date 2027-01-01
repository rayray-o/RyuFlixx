
import { env } from "@/utils/env";
import { isEmpty } from "@/utils/helpers";
import { TMDB } from "tmdb-ts";

/**
 * Keep the native fetch invocation attached to the global context.
 *
 * tmdb-ts stores the supplied fetch function and invokes it later
 * as a standalone function. This wrapper preserves the correct
 * browser context and avoids "Illegal invocation" errors.
 */
const safeFetch: typeof fetch = (input, init) => {
  return globalThis.fetch(input, init);
};

const token = env.NEXT_PUBLIC_TMDB_ACCESS_TOKEN;

if (isEmpty(token)) {
  throw new Error("TMDB_ACCESS_TOKEN is not defined");
}

export const tmdb = new TMDB(token, {
  fetch: safeFetch,
});
