#!/usr/bin/env node
// Thin launcher for the local upload app (`npm run app`): registers tsx so the
// TypeScript server runs without a build step, like bin/reanimator.mjs.
// Port: REANIMATOR_APP_PORT (default 8790). Binds 127.0.0.1 only.
import { register } from 'tsx/esm/api';
import { fileURLToPath } from 'node:url';
register();
const { main } = await import('../src/app/server.ts');
await main(fileURLToPath(new URL('..', import.meta.url)));
