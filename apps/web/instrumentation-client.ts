// Next runs this in the browser before everything else, also before any schema exists.
import { config } from "zod/v4/core";

// Otherwise zod tries whether it may compile its schemas. The Content-Security-Policy forbids that,
// and the browser would report the attempt as an error on every page with a schema.
config({ jitless: true });
