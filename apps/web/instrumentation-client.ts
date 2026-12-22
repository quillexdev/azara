// Next runs this in the browser before everything else.
//
// zod tries whether it may compile its schemas. The Content-Security-Policy forbids that, and the
// browser reports the attempt on every page with a schema. This is where zod keeps its settings. Its
// own config({ jitless: true }) sets the same, but would add 8 KB to every page, also to those without
// a schema. `check:browser` notices when this no longer works.
Object.assign(globalThis, { __zod_globalConfig: { jitless: true } });
