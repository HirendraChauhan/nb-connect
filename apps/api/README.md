# Boost API

A Cloudflare Workers API built with TypeScript and integrated into the Boost monorepo.

## Getting Started

### Prerequisites

- Node.js 18+
- pnpm 9.15.2+
- Wrangler CLI (installed via dependencies)

### Development

Start the local development server:

```bash
pnpm dev
```

This will start a local Cloudflare Workers development server on `http://localhost:8787`.

### Building

Build the worker:

```bash
pnpm build
```

### Type Checking

Run TypeScript type checking:

```bash
pnpm check-types
```

### Deployment

Deploy to Cloudflare:

```bash
pnpm deploy
```

**Note:** You'll need to configure your Cloudflare account and update `wrangler.jsonc` with your account details.

## Project Structure

```
src/
├── index.ts      # Main worker entry point and route handlers
├── router.ts     # Simple routing utility
└── ...           # Add more modules as needed
```

## Configuration

### wrangler.jsonc

Contains Cloudflare Workers configuration including:
- Worker name and type
- Environment-specific settings (development, production)
- Routes and bindings
- Scheduled triggers (crons)

### tsconfig.json

TypeScript configuration extending the shared base config with Cloudflare Workers-specific settings.

### biome.json

Code quality configuration using Biome linter and formatter.

## Environment Variables

Create a `.env` file in this directory for local development:

```
# Add environment variables here
```

## Adding Routes

Routes are defined in `src/index.ts`. Add new routes like this:

```typescript
router.get("/api/users", (request: Request, env: Env) => {
	return new Response(JSON.stringify({ users: [] }));
});

router.post("/api/users", async (request: Request, env: Env) => {
	const body = await request.json();
	// Handle creation
	return new Response(JSON.stringify({ id: 1 }), { status: 201 });
});
```

## Bindings

Add Cloudflare bindings (KV, Durable Objects, etc.) in `wrangler.jsonc` and type them in the `Env` interface in `src/index.ts`:

```typescript
export interface Env {
	MY_KV_STORE: KVNamespace;
	MY_DURABLE_OBJECT: DurableObjectNamespace;
}
```

## Code Standards

This project uses Biome with the Ultracite preset for code quality. Run linting and formatting:

```bash
pnpm dlx ultracite fix
```

## Learn More

- [Cloudflare Workers Documentation](https://developers.cloudflare.com/workers/)
- [Wrangler CLI](https://developers.cloudflare.com/workers/wrangler/install-and-update/)
- [Biome Documentation](https://biomejs.dev/)
