# instamind-ai

React Router SSR scaffolded by camelAI with Tailwind v4 and shadcn-style UI primitives.

## Commands

- `bun install` installs explicit dependencies and CLIs.
- `bun run dev` starts React Router local development.
- `bun run typecheck` regenerates React Router route types and checks TypeScript.
- `bun run build` typechecks first (`react-router typegen && tsc --noEmit`), then runs `react-router build`, bundles a Cloudflare Worker wrapper, and writes `build/server/wrangler.json` for `deploy_project`. Type errors fail the build — fix them rather than loosening tsconfig.
- `bun run deploy` is included for compatibility; camelAI's `deploy_project` uses the platform direct-deploy path.
- In camelAI chat, call `deploy_project({ project: "<project>" })` once to build, publish, return the live URL, and open the app in preview. Use `dry_run: true` only for build validation without publishing. No manual `set_preview` or `list_apps` call is needed after deploy; `set_preview` remains available for an explicit preview switch.
- In camelAI chat, add bundled shadcn/ui components or full blocks (login pages, sidebar layouts, dashboards) with `add_shadcn_component({ project: "<project>", components: ["accordion", "chart", "login-03"] })` — the whole shadcn catalog is bundled, dependencies resolve automatically, and needed npm packages are added to package.json. Block pages land under `app/blocks/<name>/page.tsx`; register them in `app/routes.ts`. For local development outside camelAI, use `bunx --bun shadcn@latest add <component> --yes`. `components.json`, `app/app.css`, and `~/lib/utils` are already configured.

Build scripts must declare every CLI they use in `dependencies` or `devDependencies`; package scripts can then resolve those binaries from `node_modules/.bin`.

`wrangler.jsonc` aliases `virtual:react-router/server-build` to `./build/server/index.js`, so run `npm run build` before `wrangler deploy`. The React Router Vite plugin still owns that virtual module during `npm run dev`; the alias is only for Wrangler's esbuild bundle.

## Persistence (Durable Objects + SQLite)

Use SQLite-backed Durable Objects for persistence: add the class under `workers/`, export it from `workers/app.ts`, and declare it in `wrangler.jsonc` under `durable_objects.bindings` plus a `migrations` entry with `new_sqlite_classes`.

Durable Object SQLite is NOT the D1 API. `this.ctx.storage.sql` has no `.prepare()`, `.bind()`, `.all()`, `.first()`, or `.run()` — D1-style calls fail the build's typecheck. Pass parameters directly to `exec` and read the cursor:

```ts
const rows = this.ctx.storage.sql
  .exec("SELECT * FROM items WHERE owner = ?", ownerId)
  .toArray(); // .one() for a single row, .raw() for column arrays
```

## Backend routes

- `GET/POST /api/state` loads/saves the workspace (contacts, persona, settings). This is authoritative; `localStorage` is only a browser backup.
- `GET/POST /api/instagram` handles Meta webhook verification and signed messaging events. Incoming DMs become contacts/messages in the workspace.
- `POST /api/instagram/send` sends a DM via the Graph API and records the outgoing message.
- `GET /api/instagram/status` reports connection state and auto-reply queue status without exposing secrets.
- `POST /api/instagram/simulate` is development-only and injects an incoming DM for testing.
- `POST /api/draft` generates a review-only reply draft through the `CAMELRUN` binding.
- `POST /login` and `POST /api/logout` manage the optional password session.

## Auto-reply

Auto-reply runs only when **Master AI** is on, the contact's **AI preference** is on, and the contact has an Instagram PSID. Incoming webhook events are deduplicated and scheduled with a Durable Object alarm; local development uses an in-memory scheduler because internal Durable Objects cannot run in the platform proxy.

The configured **reply delay**, **sleeping hours (IST)**, **conversation memory**, and **message splitting** are all applied. Jobs re-check settings when they run, so turning off Master AI or a contact's AI preference stops queued replies. AI output is instructed to be short, non-committal, and to treat conversation text as untrusted data; the app still never claims actions it cannot verify.

Copy `.dev.vars.example` to `.dev.vars` for local values. Required secrets/bindings: `AUTH_PASSWORD`/`AUTH_SECRET`, `IG_VERIFY_TOKEN`, `META_APP_SECRET`, `IG_ACCESS_TOKEN`, `IG_ACCOUNT_ID`, and the `CAMELRUN` binding.
