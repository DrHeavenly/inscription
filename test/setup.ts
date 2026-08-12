import { afterEach } from "vitest";
import { __setClient, __setNow } from "@/lib/db";

// Nothing here opens a database. Each integration file opens its own through
// `withTestDb()` in test/helpers/db.ts; this only guarantees that a file which
// swapped the process client or the clock cannot leak either into the next one.
afterEach(() => {
  __setClient(null);
  __setNow(null);
});
