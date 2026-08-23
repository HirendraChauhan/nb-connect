# BetterAuth Setup Guide

## Prerequisites

Make sure your Cloudflare API token is valid. If you're having authentication issues:

```bash
# Unset the token and log in via OAuth
unset CLOUDFLARE_API_TOKEN
npx wrangler login
```

## Setup Steps

### 1. Create the D1 Database

```bash
npx wrangler d1 create boost-auth-db --update-config
```

This will:
- Create the database on Cloudflare
- Update your `wrangler.jsonc` with the database ID

### 2. Apply Migrations

After the database is created, apply the initial schema:

```bash
# For local development
pnpm db:migrate:local

# For production (after deploying)
pnpm db:migrate:remote
```

### 3. Start Development

```bash
# Terminal 1: Start the API
pnpm dev

# Terminal 2: Start the web app (from apps/web)
pnpm dev
```

### 4. Test Authentication

- Visit http://localhost:3000
- Click "Sign up" to create an account
- Create a new account with email and password
- You'll be redirected to home page where navbar shows your user menu
- Click on user dropdown to sign out

## Database Queries (Local Development)

To query the local database:

```bash
# List all users
pnpm db:query:local --command "SELECT * FROM user;"

# List all sessions
pnpm db:query:local --command "SELECT * FROM session;"

# Count users
pnpm db:query:local --command "SELECT COUNT(*) FROM user;"
```

## Environment Variables

The API uses these environment variables from `.dev.vars`:

- `BETTER_AUTH_SECRET` - Secret key for signing tokens (auto-set in dev)
- `BETTER_AUTH_URL` - Base URL for the auth service
- `FRONTEND_URL` - URL of the frontend (for CORS)

## Troubleshooting

### "Unable to authenticate request" error

Your Cloudflare API token may be invalid:

```bash
# Check current auth status
npx wrangler whoami

# If not authenticated, log in again
unset CLOUDFLARE_API_TOKEN
npx wrangler login
```

### Database already exists error

If you get an error that the database already exists, update your `wrangler.jsonc` with the correct `database_id`:

```bash
# List your D1 databases
npx wrangler d1 list
```

Copy the database ID and paste it into `wrangler.jsonc`:

```jsonc
"d1_databases": [
  {
    "binding": "DB",
    "database_name": "boost-auth-db",
    "database_id": "YOUR_DATABASE_ID_HERE"
  }
]
```

## Architecture

- **Backend**: Hono on Cloudflare Workers
- **Database**: Cloudflare D1 (SQLite)
- **ORM**: Drizzle ORM
- **Auth**: BetterAuth with email/password
- **Frontend**: Next.js with React

## API Endpoints

- `POST /api/auth/sign-up` - Sign up with email/password
- `POST /api/auth/sign-in` - Sign in with email/password
- `POST /api/auth/sign-out` - Sign out (invalidate session)
- `GET /api/user` - Get current user (requires auth)
- `GET /api/protected` - Protected route example
- `GET /health` - Health check
