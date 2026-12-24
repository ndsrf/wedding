# Wedding Management App

A multi-tenant SaaS platform for professional wedding planners in the Spanish market, streamlining RSVP management, guest tracking, and gift coordination.

## Overview

The Wedding Management App enables wedding planners to manage multiple weddings simultaneously while providing couples with real-time guest tracking and friction-free RSVP experiences through persistent magic links.

## Key Features

- **Multi-tenant platform** with complete data isolation between weddings
- **Magic link authentication** for guests (no passwords required)
- **Family-based RSVP** system optimized for Spanish weddings
- **Excel import/export** for guest list management
- **Payment tracking** with automated bank transfer matching
- **Multi-language support** (Spanish, English, French, Italian, German)
- **Mobile-first design** optimized for WhatsApp in-app browsers
- **Custom theme system** for wedding branding
- **Quotes & Finances** — full income management for wedding planners (quotes, contracts, eSignature, invoices)
- **Alert system** — async multi-channel alerts (email/SMS/WhatsApp) to admins, planners, the couple, or specific guests; configurable rules with retry logic and full delivery tracking

## Tech Stack

- **Frontend**: Next.js 15+ (App Router), React 19+, Tailwind CSS
- **Backend**: Next.js API Routes, NextAuth.js (OAuth)
- **Database**: PostgreSQL 15+ with Prisma ORM
- **Observability**: HyperDX.io (OpenTelemetry), Vercel Analytics
- **Deployment**: Docker containers, GitHub Actions CI/CD
- **Languages**: TypeScript, multi-language i18n support
- **PDF generation**: `@react-pdf/renderer` (server-side)
- **Real-time collaboration**: TipTap rich-text editor + Liveblocks YJS (hosted WebSocket backend)
- **eSignature**: DocuSeal API (self-hosted or cloud)

## Getting Started

### Prerequisites

- Node.js 18+ (LTS)
- Docker and docker-compose
- PostgreSQL 15+

### Installation

```bash
# Clone the repository
git clone https://github.com/your-username/wedding.git
cd wedding

# Install dependencies
npm install

# Set up environment variables
cp .env.example .env
# Edit .env and configure DATABASE_URL

# Create database
createdb wedding_db

# Start development server
npm run dev
```

**That's it!** The application will automatically:
1. Detect that no migrations exist
2. Create the initial migration from the Prisma schema
3. Apply all migrations to set up database tables
4. Start the server

Visit [http://localhost:3000](http://localhost:3000) to view the application.

## Development

```bash
# Run tests
npm test

# Run linter
npm run lint

# Format code
npm run format

# Build for production
npm run build
```

## Quotes & Finances

The `/planner/quotes-finances` section gives wedding planners a complete income management workflow:

### Quotes

Create lightweight quote records (separate from weddings) with line items, discounts, and tax. Generate a branded PDF and send it to prospective clients. Track status through its lifecycle:

```
DRAFT → SENT → ACCEPTED / REJECTED / EXPIRED
```

Once a quote is accepted, convert it directly into a contract with one click.

**Routes**
- `GET/POST /api/planner/quotes` — list / create quotes
- `GET/PATCH/DELETE /api/planner/quotes/[id]`
- `POST /api/planner/quotes/[id]/generate-pdf` — renders `QuotePDF` via `@react-pdf/renderer`, stores in Vercel Blob
- `POST /api/planner/quotes/[id]/contract` — creates a `Contract` (optionally from a template)

### Contract Templates

Reusable rich-text templates authored with a TipTap editor. Templates are stored as ProseMirror JSON and can be applied when creating a contract from a quote.

**Routes**
- `GET/POST /api/planner/contract-templates`
- `GET/PATCH/DELETE /api/planner/contract-templates/[id]`

### Collaborative Contracts

Once a contract is created, the planner shares a unique link with the client. Both parties can edit the document simultaneously using a **real-time collaborative TipTap editor** backed by Liveblocks (hosted YJS):

- Live presence cursors showing who else is editing
- Full formatting toolbar (Bold, Italic, Underline, H1–H3, lists, text align)
- Client access via share token — no account required

After finalisation the planner generates a PDF and sends it for electronic signing via **DocuSeal**. DocuSeal automatically emails the client a signing link; once signed, DocuSeal fires a webhook that marks the contract `SIGNED` and stores the signed PDF URL.

Contract status lifecycle:
```
DRAFT → SHARED → SIGNING → SIGNED / CANCELLED
```

**Routes**
- `GET/PATCH /api/planner/contracts/[id]`
- `POST /api/planner/contracts/[id]/liveblocks-auth` — issues Liveblocks room token (supports both planner auth and client share token)
- `POST /api/planner/contracts/[id]/generate-pdf`
- `POST /api/planner/contracts/[id]/send-for-signing` — renders PDF → creates DocuSeal template + submission → emails client signing link
- `GET /api/planner/contracts/shared/[shareToken]` — public, no auth required
- `POST /api/webhooks/docuseal` — receives `submission.completed` / `form.completed` events and marks contract `SIGNED`

**Client-facing page**: `/planner/contracts/[shareToken]`

### Invoices & Payments

Create invoices with line items, tax, and currency. Record partial or full payments. The system automatically recalculates `amount_paid` and updates invoice status:

```
DRAFT → ISSUED → PARTIAL → PAID
                          → OVERDUE
CANCELLED
```

Each invoice shows a payment progress bar and remaining balance. Generate a PDF at any time.

**Routes**
- `GET/POST /api/planner/invoices`
- `GET/PATCH/DELETE /api/planner/invoices/[id]`
- `POST /api/planner/invoices/[id]/payments` — records a payment, recalculates totals
- `DELETE /api/planner/invoices/[id]/payments/[paymentId]` — removes a payment, reverts status
- `POST /api/planner/invoices/[id]/generate-pdf`

### Required Environment Variables

| Variable | Required | Description |
|---|---|---|
| `LIVEBLOCKS_SECRET` | Yes | Secret key from [liveblocks.io](https://liveblocks.io) dashboard (Settings → API Keys) |
| `DOCUSEAL_API_KEY` | Yes | API key from your DocuSeal dashboard → Settings → API |
| `DOCUSEAL_API_URL` | No | Override the DocuSeal API base URL for self-hosted instances (default: `https://api.docuseal.com`) |
| `DOCUSEAL_WEBHOOK_SECRET` | No | Shared secret token for verifying incoming webhooks (recommended in production). Must match the custom header value configured in DocuSeal. |

### DocuSeal Webhook Setup

1. In your DocuSeal dashboard go to **Settings → Webhooks → Add Webhook**.
2. Set the URL to `https://<your-domain>/api/webhooks/docuseal`.
3. Subscribe to the following events:
   - `submission.completed` — fires when all signers have signed (primary event)
   - `form.completed` — fires when an individual signer completes their form (fallback)
4. Optionally add a custom header for security: set the header name to `x-docuseal-signature` and the value to a secret string of your choice. Copy that same value into `DOCUSEAL_WEBHOOK_SECRET` in your environment. When set, every incoming webhook is verified by comparing the header value directly against the secret; requests that fail verification are rejected with `401`.

### New Database Models

| Model | Purpose |
|---|---|
| `ContractTemplate` | Reusable rich-text contract templates |
| `Quote` | Lightweight prospective-client quote |
| `QuoteLineItem` | Line items on a quote |
| `Contract` | Collaborative contract linked to a quote |
| `Invoice` | Client invoice |
| `InvoiceLineItem` | Line items on an invoice |
| `InvoicePayment` | Individual payment receipt against an invoice |

---

## Database Migrations

The application uses **fully automatic database migrations** that run on startup to keep your database in sync with the application version.

### How It Works

**On first startup:**
1. App detects no migration files exist
2. Automatically creates initial migration from Prisma schema
3. Applies migration to create all database tables
4. Creates `_prisma_migrations` version tracking table

**On subsequent startups:**
1. App scans `prisma/migrations/` folder
2. Compares with `_prisma_migrations` table in database
3. Applies any pending migrations
4. Logs results

### Key Features

- **Fully Automatic**: No manual intervention required
- **Smart Detection**: Creates initial migration if none exists
- **Version Tracking**: All migrations tracked in `_prisma_migrations` table
- **Safe**: Idempotent - can run multiple times without issues
- **Production Ready**: Enabled by default in all environments

### Environment Configuration

Add to your `.env` file:

```bash
# Database connection (required)
DATABASE_URL="postgresql://user:password@localhost:5432/wedding_db"

# Disable auto-migrations (default: enabled)
# AUTO_MIGRATE="false"

# Continue on migration failure (default: exit in production)
# FAIL_ON_MIGRATION_ERROR="false"
```

**Migrations are enabled by default.** Set `AUTO_MIGRATE="false"` to disable them.

### Common Commands

```bash
# Create and apply a new migration (development)
npm run migrate:dev -- --name add_feature_name

# Apply pending migrations (production-safe)
npm run migrate:deploy

# Check migration status
npm run migrate:status

# Open Prisma Studio (database GUI)
npm run db:studio

# Regenerate Prisma Client
npm run db:generate

# Reset database (WARNING: deletes all data)
npm run migrate:reset
```

### Creating Migrations Manually (Optional)

While the app creates migrations automatically on startup, you can also create them manually for better control:

1. **Modify schema**: Edit `prisma/schema.prisma`
   ```prisma
   model User {
     id    String @id @default(uuid())
     email String @unique
     phone String?  // New field added
   }
   ```

2. **Generate migration** (optional - app will do this automatically):
   ```bash
   npm run migrate:dev -- --name add_user_phone
   ```

3. **Review generated SQL**: Check `prisma/migrations/[timestamp]_add_user_phone/migration.sql`

4. **Commit to git**: Commit both schema and migration files

**Or simply:** Edit the schema, commit it, and let the app create the migration on next startup!

### Production Deployment

Migrations run **fully automatically** on every deployment:

```bash
# Deploy code
git pull origin main
npm install

# Start app - migrations run automatically!
npm run start
```

**First deployment (no tables):**
```
[Server] Initializing application...
[Migration] Automatic migrations enabled
[Migration] Starting database migration check...
[Migration] No migrations found - creating initial migration from schema...
[Migration] Creating initial migration with prisma migrate dev...
[Migration] ✓ Initial migration created and applied
[Migration] ⚠️  Remember to commit these files to git!
[Server] ✓ Application initialization complete
```

**Subsequent deployments (with pending migrations):**
```
[Migration] Starting database migration check...
[Migration] Applying pending migrations...
[Migration] ✓ Migrations applied successfully
[Migration] Applied 2 migration(s):
[Migration]   - 20240115120000_add_user_phone
[Migration]   - 20240116080000_add_notifications
```

**No pending migrations:**
```
[Migration] Starting database migration check...
[Migration] ✓ Database is up to date
```

### Troubleshooting

**Check migration status:**
```bash
npm run migrate:status
```

**Migration failed on startup:**
```bash
# View logs for error details
# Check database migration history
psql $DATABASE_URL -c "SELECT migration_name, finished_at, logs FROM _prisma_migrations ORDER BY finished_at DESC;"

# Manually apply migrations
npm run migrate:deploy
```

**Database doesn't exist:**
```bash
# Create the database
createdb wedding_db

# Start the app - it will create migrations automatically
npm run dev
```

**App won't start due to migration error:**
```bash
# Temporarily disable auto-migrations to investigate
AUTO_MIGRATE="false" npm run dev

# Check what's wrong
npm run migrate:status

# Fix the issue and re-enable
unset AUTO_MIGRATE
npm run dev
```

**Want to review migrations before they run:**
```bash
# Generate migrations manually for review
npm run migrate:dev -- --name descriptive_name

# Review the generated SQL
cat prisma/migrations/[timestamp]_descriptive_name/migration.sql

# Commit and deploy
git add prisma/
git commit -m "Add migration"
```

For more details, see [`prisma/migrations/README.md`](./prisma/migrations/README.md).

## Versioning and Releases

This project follows [Semantic Versioning](https://semver.org/) (SemVer) for version management:

- **MAJOR** version (X.0.0): Breaking changes or incompatible API changes
- **MINOR** version (0.X.0): New features, backwards-compatible
- **PATCH** version (0.0.X): Bug fixes, backwards-compatible

### Creating a New Version

#### 1. Update package.json Version

Use npm version command to bump the version and create a git tag automatically:

```bash
# Patch version (0.0.X) - for bug fixes
npm version patch

# Minor version (0.X.0) - for new features
npm version minor

# Major version (X.0.0) - for breaking changes
npm version major
```

These commands will:
- Update the version in `package.json`
- Create a git commit with the message "X.Y.Z"
- Create a git tag `vX.Y.Z`

#### 2. Push Changes and Tags

```bash
# Push commits and tags to GitHub
git push origin main --follow-tags

# Or push separately
git push origin main
git push origin --tags
```

### Creating GitHub Releases

#### Option 1: Via GitHub Web Interface

1. Navigate to your repository on GitHub
2. Click on **"Releases"** in the right sidebar
3. Click **"Draft a new release"**
4. Fill in the release information:
   - **Choose a tag**: Select the existing tag (e.g., `v1.2.3`) or create a new one
   - **Release title**: Version number (e.g., `v1.2.3`) or descriptive name
   - **Description**: Add release notes (see template below)
   - **Attach binaries** (optional): Upload any build artifacts
5. Click **"Publish release"**

#### Option 2: Via GitHub CLI

```bash
# Install GitHub CLI if not already installed
# https://cli.github.com/

# Create a release from an existing tag
gh release create v1.2.3 \
  --title "v1.2.3" \
  --notes "Release notes go here"

# Create a release with auto-generated notes
gh release create v1.2.3 --generate-notes

# Create a pre-release
gh release create v1.2.3-beta --prerelease
```

### Release Notes Template

Use this template for consistent release notes:

```markdown
## What's Changed

### Features
- Added feature X for better user experience
- Implemented feature Y for improved performance

### Bug Fixes
- Fixed issue with Z causing errors
- Resolved problem with A not working correctly

### Improvements
- Optimized database queries for faster load times
- Updated dependencies to latest versions

### Breaking Changes
- Changed API endpoint from /old to /new
- Removed deprecated feature X

### Migration Guide
If applicable, provide steps for users to migrate from the previous version.

## Full Changelog
https://github.com/your-username/wedding/compare/v1.2.2...v1.2.3
```

### Complete Release Workflow

```bash
# 1. Ensure all changes are committed
git status

# 2. Run tests and linting
npm test
npm run lint

# 3. Build the project
npm run build

# 4. Bump version (choose one)
npm version patch   # Bug fixes: 1.0.0 → 1.0.1
npm version minor   # New features: 1.0.0 → 1.1.0
npm version major   # Breaking changes: 1.0.0 → 2.0.0

# 5. Push to GitHub
git push origin main --follow-tags

# 6. Create GitHub release
gh release create v1.2.3 --generate-notes

# Or manually create release on GitHub.com
```

### Best Practices

- **Always test** before creating a release
- **Write clear release notes** explaining what changed
- **Use semantic versioning** consistently
- **Tag releases** with `v` prefix (e.g., `v1.2.3`)
- **Create releases** from the main/master branch
- **Include migration instructions** for breaking changes
- **Attach build artifacts** if distributing compiled versions

## Production Deployment

The application is designed for **extremely simple deployment** using Docker Compose with pre-built images from GitHub Container Registry. **No source code, no nginx configuration, no manual migrations required.**

### Architecture

```
Internet → Next.js app (port 80) → PostgreSQL (port 5432)
```

- Next.js app serves traffic directly on port 80
- Next.js app runs in a non-root container
- PostgreSQL stores data in persistent Docker volumes
- **Migrations run automatically on app startup**
- SSL can be handled by Cloudflare, load balancer, or reverse proxy

### Prerequisites

- Docker and Docker Compose installed on server
- Access to pull from `ghcr.io/ndsrf/wedding`

### Required Environment Variable

Set `DEPLOYMENT_TARGET=docker` in your `.env` file (or Docker environment). This enables Next.js [standalone output](https://nextjs.org/docs/app/api-reference/next-config-js/output#automatically-copying-needed-files) which is required for Docker deployments. Without it the app will still run, but will not be optimally packaged.

> **Important:** Do **not** set `DEPLOYMENT_TARGET=docker` when deploying to Vercel. Vercel handles its own bundling and enabling standalone output there breaks routing for all pages.

### Quick Start

1. **Copy deployment files to your server:**
   ```bash
   # You only need 2 files (no source code required):
   docker-compose.yml
   .env
   ```

2. **Configure environment variables in `.env`:**
   ```bash
   # Deployment target — enables standalone output for Docker
   DEPLOYMENT_TARGET=docker

   # Database credentials
   POSTGRES_USER=wedding
   POSTGRES_PASSWORD=<strong-random-password>
   POSTGRES_DB=wedding_db

   # Authentication (generate a strong secret)
   NEXTAUTH_URL=https://your-domain.com
   NEXTAUTH_SECRET=<long-random-secret>

   # Application
   NODE_ENV=production
   APP_URL=https://your-domain.com
   APP_PORT=80                           # Port to expose (default: 80)
   LOG_LEVEL=info

   # Email service
   RESEND_API_KEY=<your-resend-api-key>
   EMAIL_FROM=noreply@your-domain.com
   EMAIL_FROM_NAME="Wedding Platform"

   # SMS and WhatsApp (Twilio)
   TWILIO_ACCOUNT_SID=<your-twilio-account-sid>
   TWILIO_AUTH_TOKEN=<your-twilio-auth-token>
   TWILIO_PHONE_NUMBER=<your-twilio-phone-number>
   TWILIO_WHATSAPP_NUMBER=<your-twilio-whatsapp-number>

   # Admin access
   MASTER_ADMIN_EMAILS=admin@your-domain.com

   # OAuth (optional)
   GOOGLE_CLIENT_ID=<your-client-id>
   GOOGLE_CLIENT_SECRET=<your-client-secret>
   ```

3. **Pull the latest image and start services:**
   ```bash
   docker compose pull
   docker compose up -d
   ```

4. **Check logs to verify startup:**
   ```bash
   docker compose logs -f app
   ```

That's it! The application will:
- Create the PostgreSQL database on first run
- Automatically run all database migrations
- Start serving on port 80 (or whatever port you set in APP_PORT)

### First Time Database Initialization

On first startup with a new database:

1. PostgreSQL container creates a fresh database using `POSTGRES_USER`, `POSTGRES_PASSWORD`, and `POSTGRES_DB`
2. Next.js app starts and detects no migrations exist
3. Automatically creates initial migration from Prisma schema
4. Applies all migrations to create database tables
5. App becomes ready to serve traffic

**No manual migration steps required!**

### Updating to a New Version

```bash
# Pull the latest image
docker compose pull

# Restart services (migrations run automatically)
docker compose up -d

# Watch logs to verify successful migration
docker compose logs -f app
```

The app automatically detects and applies any new migrations on startup.

### Vercel Deployment

When deploying to Vercel, the runtime environment is read-only, which prevents automatic migrations from running at startup. Follow these steps to handle migrations:

1. **Set Environment Variables**: In your Vercel project settings, add:
   - `DATABASE_URL`: Your production database connection string.
   - `AUTO_MIGRATE`: `false` (optional, the app now auto-detects Vercel).
   - **Do not set `DEPLOYMENT_TARGET`** — leaving it unset (or any value other than `docker`) tells the app it is running on Vercel and disables the Docker-only standalone output mode, which would otherwise break Vercel's routing.

2. **Update Build Command**: Change the default build command in Vercel settings to:
   ```bash
   npx prisma migrate deploy && npm run build
   ```
   This ensures migrations are applied *before* the new version of the app is built and deployed.

3. **Prisma Client**: The `postinstall` hook in `package.json` will automatically run `prisma generate` during the Vercel build process.

### Configuring Environment Variables for Preview vs Production

When deploying to Vercel, you need to configure environment variables differently for **Production** and **Preview** environments to handle OAuth callbacks and dynamic URLs correctly.

#### Setting Environment Variables in Vercel

1. Go to your [Vercel Dashboard](https://vercel.com/dashboard)
2. Select your project → **Settings** → **Environment Variables**
3. For each variable, select the appropriate **Environment Scope**: Production, Preview, or Development

#### Production Environment Variables

Set these with **Environment Scope: Production**

```bash
# Authentication
NEXTAUTH_URL=https://your-production-domain.com
NEXTAUTH_SECRET=your-production-nextauth-secret  # Generate with: openssl rand -base64 32
AUTH_TRUST_HOST=true

# Google OAuth (Production credentials)
GOOGLE_CLIENT_ID=your-production-google-client-id
GOOGLE_CLIENT_SECRET=your-production-google-client-secret

# Facebook OAuth (Production credentials)
FACEBOOK_CLIENT_ID=your-production-facebook-app-id
FACEBOOK_CLIENT_SECRET=your-production-facebook-app-secret
NEXT_PUBLIC_FACEBOOK_ENABLED=true

# Database
DATABASE_URL=your-production-database-url
```

#### Preview Environment Variables

Set these with **Environment Scope: Preview**

```bash
# Authentication
# ⚠️ DO NOT SET NEXTAUTH_URL - NextAuth will auto-detect the preview URL
NEXTAUTH_SECRET=your-preview-nextauth-secret  # Can be same as production or different
AUTH_TRUST_HOST=true

# Google OAuth (Preview credentials - separate from production!)
GOOGLE_CLIENT_ID=your-preview-google-client-id
GOOGLE_CLIENT_SECRET=your-preview-google-client-secret

# Facebook OAuth - Disabled for preview (doesn't support dynamic URLs)
NEXT_PUBLIC_FACEBOOK_ENABLED=false
# ❌ Do NOT set FACEBOOK_CLIENT_ID or FACEBOOK_CLIENT_SECRET for preview

# Database
DATABASE_URL=your-preview-database-url
```

#### Key Differences: Production vs Preview

| Variable | Production | Preview | Notes |
|----------|-----------|---------|-------|
| `NEXTAUTH_URL` | ✅ Set to production domain | ❌ **Do not set** | Preview URLs are dynamic and auto-detected |
| `GOOGLE_CLIENT_ID` | Production credentials | **Separate preview credentials** | Use different OAuth apps for each environment |
| `FACEBOOK_*` | ✅ Enabled | ❌ Disabled | Facebook doesn't support wildcard redirect URIs |
| `NEXT_PUBLIC_FACEBOOK_ENABLED` | `true` | `false` | Hides Facebook login in preview |
| `DATABASE_URL` | Production DB | Preview/staging DB | Always use separate databases |

#### Setting Up Google OAuth for Preview Environments

Since Vercel preview URLs are dynamic (e.g., `your-app-git-branch-team.vercel.app`), you need to create separate OAuth credentials:

1. Go to [Google Cloud Console](https://console.cloud.google.com/apis/credentials)
2. Click **"Create Credentials"** → **"OAuth 2.0 Client ID"**
3. Configure:
   - **Application type**: Web application
   - **Name**: "Wedding App - Preview/Staging"
   - **Authorized JavaScript origins**:
     - `https://*.vercel.app` (if your Google project allows wildcards)
     - OR add specific preview URLs manually
   - **Authorized redirect URIs**:
     - `https://*.vercel.app/api/auth/callback/google` (if supported)
     - OR add specific URLs like `https://wedding-git-main-yourteam.vercel.app/api/auth/callback/google`
4. Save the **Client ID** and **Client Secret**
5. Add them to Vercel with **Preview** scope

**Note:** Google's wildcard support is inconsistent. For reliable testing, consider using a [custom preview domain](https://vercel.com/docs/concepts/projects/custom-domains) like `preview.yourdomain.com`.

#### Alternative: Use E2E Test Mode for Previews

For simpler preview testing without OAuth setup, enable test mode:

```bash
# Preview environment variables
NEXT_PUBLIC_IS_E2E=true
NEXT_PUBLIC_FACEBOOK_ENABLED=false
# Don't set Google OAuth credentials
```

This enables email-based login (credentials provider) for testing without password validation.
⚠️ **Security Warning:** Only use this for preview/staging, NEVER for production!

#### Generating NEXTAUTH_SECRET

Generate a strong secret key:

```bash
openssl rand -base64 32
```

You can use the same secret for all environments or generate separate ones for better security isolation.

### Environment Variables Reference

#### Required Variables
- `POSTGRES_PASSWORD` - Database password (used for initial DB creation)
- `NEXTAUTH_URL` - Full URL where app is accessible (e.g., https://wedding.example.com)
- `NEXTAUTH_SECRET` - Random secret for session encryption (generate with `openssl rand -base64 32`)
- `APP_URL` - Same as NEXTAUTH_URL

#### Optional Variables
- `POSTGRES_USER` - Database username (default: `wedding`)
- `POSTGRES_DB` - Database name (default: `wedding_db`)
- `APP_PORT` - Port to expose on host (default: `80`)
- `WEDDING_APP_IMAGE` - Override Docker image (default: `ghcr.io/ndsrf/wedding:latest`)
- `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` - Google OAuth
- `FACEBOOK_CLIENT_ID` / `FACEBOOK_CLIENT_SECRET` - Facebook OAuth
- `RESEND_API_KEY` - Email service API key
- `EMAIL_FROM` - Sender email address (default: noreply@example.com)
- `EMAIL_FROM_NAME` - Sender name (default: Wedding Platform)
- `TWILIO_ACCOUNT_SID` - Twilio Account SID for SMS/WhatsApp
- `TWILIO_AUTH_TOKEN` - Twilio Auth Token
- `TWILIO_PHONE_NUMBER` - Twilio phone number for SMS (format: +1234567890)
- `TWILIO_WHATSAPP_NUMBER` - Twilio WhatsApp number (format: +1234567890 or whatsapp:+1234567890)
- `REDIS_URL` - Redis connection string (optional caching)
- `WEDDING_REDIS_REDIS_URL` - Redis connection string for admin/planner server-side cache: wedding details, stats, tasks, and favicons (optional, graceful fallback to DB if unset; can point to the same instance as `REDIS_URL`)
- `NOTIFICATIONS_CACHE_SIZE` - How many notifications to cache in Redis per wedding (default: 100)
- `LOG_LEVEL` - Logging level: debug, info, warn, error (default: info)
- `MASTER_ADMIN_EMAILS` - Comma-separated admin emails
- `ROLE_REVALIDATION_INTERVAL_MINUTES` - How often (in minutes) to re-validate a logged-in user's role against the database; lower values detect permission changes faster, higher values reduce DB load (default: 60)
- `CRON_SECRET` - Secret used to authenticate calls to `/api/cron/alerts`; required on Vercel (Vercel sets this header automatically), optional on self-hosted (endpoint is only called internally)
- `NEXT_PUBLIC_CDN_STORAGE` - Base URL for CDN-hosted static assets (landing page videos, invitation builder example templates). Example: `https://cdn.nupci.com`
| `NEXT_PUBLIC_CRISP_WEBSITE_ID` | No | Crisp live chat widget ID ([crisp.chat](https://crisp.chat)); omit to disable the widget |
| `NEXT_PUBLIC_VIMEO_PLANNER_TUTORIAL_URL` | No | Vimeo video URL for the wedding planner tutorial (first-time demo users) |


### SSL/HTTPS Configuration

The app runs on HTTP by default. For production HTTPS, use one of these approaches:

**Option 1: Cloudflare (Recommended - Zero Configuration)**
- Point your domain to your server IP
- Enable Cloudflare proxy (orange cloud)
- Cloudflare handles SSL automatically
- No changes to docker-compose.yml needed

**Option 2: Reverse Proxy (nginx, Caddy, Traefik)**
- Install reverse proxy on your server
- Configure it to forward to `localhost:80` (or your APP_PORT)
- Proxy handles SSL certificates (Let's Encrypt)

**Option 3: Direct SSL in Next.js**
- Not recommended for production
- Requires custom server.js modifications

### Twilio Setup for SMS and WhatsApp

The application supports sending invitations, reminders, and confirmations via SMS and WhatsApp using Twilio. Follow these steps to set up Twilio integration:

#### 1. Create a Twilio Account

1. Sign up at [https://www.twilio.com/try-twilio](https://www.twilio.com/try-twilio)
2. Verify your email and phone number
3. Complete the account setup

#### 2. Get Your Twilio Credentials

1. Navigate to the [Twilio Console](https://console.twilio.com/)
2. Find your **Account SID** and **Auth Token** on the dashboard
3. Add these to your `.env` file:
   ```bash
   TWILIO_ACCOUNT_SID=ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
   TWILIO_AUTH_TOKEN=your_auth_token_here
   ```

#### 3. Set Up SMS (Optional)

1. Go to [Phone Numbers > Manage > Buy a number](https://console.twilio.com/us1/develop/phone-numbers/manage/search)
2. Search for a phone number in your desired country
3. Purchase the number (costs vary by country)
4. Add the number to your `.env` file:
   ```bash
   TWILIO_PHONE_NUMBER=+1234567890
   ```

#### 4. Set Up WhatsApp

**Option A: WhatsApp Sandbox (Testing)**

Perfect for development and testing:

1. Navigate to [Messaging > Try it out > Send a WhatsApp message](https://console.twilio.com/us1/develop/sms/try-it-out/whatsapp-learn)
2. Follow the instructions to join the sandbox by sending a WhatsApp message to the Twilio number
3. The sandbox number is typically: `+1 415 523 8886`
4. Add to your `.env`:
   ```bash
   TWILIO_WHATSAPP_NUMBER=whatsapp:+14155238886
   ```

**Option B: Production WhatsApp (Meta Business Verification)**

For production use with custom branding:

1. Go to [Messaging > Senders > WhatsApp senders](https://console.twilio.com/us1/develop/sms/senders/whatsapp-senders)
2. Click "Get started" and follow the Meta Business verification process
3. Submit your business profile for verification (can take several days)
4. Once approved, request a WhatsApp-enabled phone number
5. Add the approved number to your `.env`:
   ```bash
   TWILIO_WHATSAPP_NUMBER=+1234567890
   ```

#### 5. Configure WhatsApp Message Templates

**IMPORTANT:** WhatsApp messages require pre-approved templates from Meta. You cannot send free-form messages.

1. Navigate to [Messaging > Content Editor](https://console.twilio.com/us1/develop/sms/content-editor)
2. Click "Create new Content" and select WhatsApp
3. Create templates for each message type:
   - **Invitation Template**: For initial wedding invitations
   - **Reminder Template**: For RSVP reminders
   - **Confirmation Template**: For RSVP confirmations
4. Each template must be submitted to Meta for approval (typically takes 24-48 hours)
5. Use the template editor in the Wedding Management App as a reference, but remember:
   - Changes in the app's template editor do NOT automatically update WhatsApp templates
   - You must update and resubmit templates through the Twilio Console
   - Templates must be approved by Meta before they can be used

**Template Guidelines:**
- Use placeholders (variables) for dynamic content (family name, wedding date, etc.)
- Keep messages concise and professional
- Follow Meta's WhatsApp Business Policy
- Avoid promotional or marketing language

#### 6. Configure Guest Channel Preferences

In the Wedding Management App:

1. Navigate to **Guest Management**
2. For each family/guest, set their preferred communication channel:
   - **Email**: Uses Resend (default)
   - **SMS**: Uses Twilio SMS
   - **WhatsApp**: Uses Twilio WhatsApp
3. Ensure contact information is complete:
   - Email address for EMAIL channel
   - Phone number for SMS channel (format: +1234567890)
   - WhatsApp number for WHATSAPP channel (format: +1234567890)

#### 7. Test the Integration

1. Create a test guest with your own phone number
2. Set the channel preference to SMS or WhatsApp
3. Send a test invitation or reminder
4. Verify you receive the message

#### 8. Configure Webhooks for Message Status Tracking

**Important**: Webhooks are already implemented in this application! The webhook endpoint at `/api/webhooks/twilio/status` tracks when messages are delivered and read (WhatsApp only).

**What You Can Track:**
- **SMS**: Sent, Delivered, Failed, Undelivered
- **WhatsApp**: Sent, Delivered, Read, Failed

##### Setting Up Webhooks in Twilio Console

**For WhatsApp Senders:**

1. Navigate to [Messaging > Senders > WhatsApp senders](https://console.twilio.com/us1/develop/sms/senders/whatsapp-senders)
2. Click on your WhatsApp sender
3. Configure the webhook fields as follows:

| Field | Value | Notes |
|-------|-------|-------|
| **Webhook URL for incoming messages** | `https://your-domain.com/api/webhooks/twilio/inbound` | **REQUIRED for AI auto-replies** - enables the app to receive and respond to guest messages |
| **Webhook method for incoming messages URL** | HTTP POST | Must be POST |
| **Fallback URL for incoming messages** | Leave blank (Optional) | Backup URL if incoming messages webhook fails |
| **Webhook method for fallback URL** | HTTP POST | Standard method |
| **Status callback URL** | `https://your-domain.com/api/webhooks/twilio/status` | **REQUIRED** - Replace `your-domain.com` with your actual domain |
| **Webhook method for status callback URL** | HTTP POST | **Use POST** (required for this implementation) |

**Important Notes:**
- Replace `https://your-domain.com` with your actual production domain (e.g., `https://wedding.example.com`)
- The status callback URL is **required** to track delivery and read receipts
- The inbound webhook URL is **required** for AI auto-replies to guest messages
- The webhook method must be **HTTP POST** (not PUT)

4. Click "Save" to apply the configuration

**For SMS Numbers:**

1. Navigate to [Phone Numbers > Manage > Active Numbers](https://console.twilio.com/us1/develop/phone-numbers/manage/incoming)
2. Click on your SMS-enabled phone number
3. Scroll down to the "Messaging" section
4. Configure:
   - **A MESSAGE COMES IN**: Leave as default or set to handle replies (optional)
   - **Messaging Status Callback URL**: `https://your-domain.com/api/webhooks/twilio/status`
5. Click "Save Configuration"

##### Webhook Endpoint Implementation (Already Implemented!)

The webhook endpoint is already implemented in this application at:
- **File**: `src/app/(public)/api/webhooks/twilio/status/route.ts`
- **Endpoint**: `POST /api/webhooks/twilio/status`

**What the webhook receives from Twilio:**

**SMS/WhatsApp Status Callback Parameters:**
- `MessageSid`: Unique message identifier
- `MessageStatus`: Current status (queued, sent, delivered, read, failed, undelivered)
- `To`: Recipient phone number
- `From`: Sender phone number
- `ErrorCode`: Error code if delivery failed
- `ErrorMessage`: Error description if delivery failed
- `X-Twilio-Signature`: HMAC-SHA1 signature header for validation

**How it works:**
1. ✅ Validates the Twilio signature using `TWILIO_AUTH_TOKEN` (prevents spoofing)
2. ✅ Extracts `MessageSid` and `MessageStatus` from the webhook payload
3. ✅ Finds the original message in the `TrackingEvent` table by `message_sid`
4. ✅ Creates new tracking events: `MESSAGE_DELIVERED`, `MESSAGE_READ`, or `MESSAGE_FAILED`
5. ✅ Implements idempotency checks to prevent duplicate events
6. ✅ Stores error codes and messages for failed deliveries

**Tracking Events Created:**
- `INVITATION_SENT` - When admin sends invitation
- `MESSAGE_DELIVERED` - When message reaches recipient's device
- `MESSAGE_READ` - When recipient reads the message (WhatsApp only)
- `MESSAGE_FAILED` - When delivery fails
- `LINK_OPENED` - When guest clicks the RSVP link
- `RSVP_SUBMITTED` - When guest completes RSVP

All events are stored in the `tracking_events` table with metadata including the message SID for correlation.

For more details on the implementation, see [`TWILIO_WEBHOOKS_IMPLEMENTATION.md`](./TWILIO_WEBHOOKS_IMPLEMENTATION.md).

##### Testing Webhooks Locally

For local development, use ngrok or a similar tool to expose your local server:

1. Install ngrok:
   ```bash
   npm install -g ngrok
   ```

2. Start your development server:
   ```bash
   npm run dev
   ```

3. In another terminal, start ngrok:
   ```bash
   ngrok http 3000
   ```

4. Copy the ngrok URL (e.g., `https://abc123.ngrok.io`)

5. Update your Twilio WhatsApp sender's Status callback URL to:
   ```
   https://abc123.ngrok.io/api/webhooks/twilio/status
   ```

6. Send a test WhatsApp message and watch your local console for webhook callbacks:
   ```
   [TWILIO_WEBHOOK] Received status callback
   [TWILIO_WEBHOOK] Created status event
   ```

7. Check the database for new `TrackingEvent` records with `event_type` of `MESSAGE_DELIVERED` or `MESSAGE_READ`

##### Webhook Security (Already Implemented!)

The webhook endpoint automatically validates that requests are genuinely from Twilio using HMAC-SHA1 signature verification:

**Security Features:**
- ✅ Validates `X-Twilio-Signature` header using `TWILIO_AUTH_TOKEN`
- ✅ Uses constant-time comparison to prevent timing attacks
- ✅ Rejects requests with invalid or missing signatures (403 Forbidden)
- ✅ Prevents spoofed webhook requests from unauthorized sources

**Implementation:**
- **File**: `src/lib/webhooks/twilio-validator.ts`
- **Function**: `validateTwilioSignature(url, params, signature, authToken)`

No additional configuration needed - security is enabled automatically when `TWILIO_AUTH_TOKEN` is set in your environment variables.

##### Monitoring Message Status (Built-in Analytics)

The application includes built-in analytics to monitor message engagement:

**Tracking Events in Database:**
- **INVITATION_SENT**: Message sent to Twilio
- **MESSAGE_DELIVERED**: Message delivered to recipient's device
- **MESSAGE_READ**: Recipient opened/read the message (WhatsApp only)
- **MESSAGE_FAILED**: Message failed to send (includes error code)
- **MESSAGE_RECEIVED**: Guest sent an inbound WhatsApp message to the number
- **AI_REPLY_SENT**: Application auto-replied to the guest using AI
- **LINK_OPENED**: Guest clicked the RSVP link in the message
- **RSVP_SUBMITTED**: Guest completed the RSVP form

**Analytics Functions Available:**
- `getGuestEngagementStatus(family_id, wedding_id)` - Full timeline for one family
- `getWeddingEngagementStats(wedding_id)` - Aggregate stats for all families
- `getChannelReadRates(wedding_id)` - Channel-specific delivery and read rates
- `getFamiliesWithUnreadMessages(wedding_id)` - Identify guests who haven't read invitations

**UI Components Available:**
- `GuestEngagementTimeline` - Visual timeline for single family
- `GuestEngagementList` - Summary list with status indicators
- `EngagementStats` - Dashboard with aggregate metrics

**Files:**
- Analytics: `src/lib/tracking/engagement.ts`
- Components: `src/components/admin/GuestEngagementTimeline.tsx`
- Documentation: [`TWILIO_WEBHOOKS_IMPLEMENTATION.md`](./TWILIO_WEBHOOKS_IMPLEMENTATION.md)

This helps planners:
- ✅ Identify guests who haven't received invitations
- ✅ Track engagement with WhatsApp messages (read receipts)
- ✅ Troubleshoot delivery issues with error codes
- ✅ Resend failed messages
- ✅ Send follow-up reminders to guests who haven't read messages
- ✅ Analyze which channels (WhatsApp, SMS, Email) have best engagement

##### Quick Reference: Production Configuration

**WhatsApp Sender Configuration in Twilio Console:**

```
Webhook URL for incoming messages: https://your-domain.com/api/webhooks/twilio/inbound  ← For AI auto-replies
Webhook method: HTTP POST
Fallback URL: [Leave blank]
Fallback method: HTTP POST

Status callback URL: https://your-domain.com/api/webhooks/twilio/status  ← For delivery/read tracking
Status callback method: HTTP POST ← IMPORTANT: Must be POST
```

**SMS Number Configuration in Twilio Console:**

```
A MESSAGE COMES IN: [Use default or leave blank]

Messaging Status Callback URL: https://your-domain.com/api/webhooks/twilio/status
```

**Environment Variables Required:**

```bash
# .env file
TWILIO_ACCOUNT_SID=ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
TWILIO_AUTH_TOKEN=your_auth_token_here          # Required for webhook signature validation
TWILIO_PHONE_NUMBER=+1234567890                  # For SMS
TWILIO_WHATSAPP_NUMBER=+1234567890               # For WhatsApp
APP_URL=https://your-domain.com                  # Used to construct webhook callback URL
```

**Verify Webhooks Are Working:**

1. Send a test WhatsApp message from the admin panel
2. Check application logs for:
   ```
   [TWILIO_WEBHOOK] Received status callback
   [TWILIO_WEBHOOK] Created status event
   ```
3. Query the database:
   ```sql
   SELECT event_type, timestamp, metadata
   FROM tracking_events
   WHERE family_id = 'test-family-id'
   ORDER BY timestamp DESC;
   ```
4. You should see events in this order:
   - `INVITATION_SENT`
   - `MESSAGE_DELIVERED` (within seconds)
   - `MESSAGE_READ` (when recipient opens WhatsApp)

#### 9. Configure Inbound WhatsApp Messages and AI Auto-Replies

When guests reply to WhatsApp messages, the application can:
1. **Track the incoming message** — creates a `MESSAGE_RECEIVED` tracking event.
2. **Auto-reply using AI** — generates a context-aware reply in the guest's language and sends it back immediately via TwiML.

##### Prerequisites

- An active AI provider API key (OpenAI or Google Gemini).
- The inbound webhook URL configured in Twilio (see step 8 above).

##### Environment Variables

Add these to your `.env` file:

```bash
# Choose your AI provider: "openai" (default) or "gemini"
AI_PROVIDER=openai

# OpenAI (recommended: gpt-4o-mini for speed and cost)
OPENAI_API_KEY=sk-...
OPENAI_MODEL=gpt-4o-mini        # alternatives: gpt-4.1-mini, gpt-4.1-nano

# Google Gemini (alternative)
GEMINI_API_KEY=AI...
GEMINI_MODEL=gemini-2.0-flash   # alternatives: gemini-2.5-pro, gemini-2.5-flash
```

If neither key is set, incoming messages are still tracked but no auto-reply is sent.

##### Twilio Configuration

In the [Twilio Console](https://console.twilio.com/):

1. Navigate to **Messaging → Senders → WhatsApp senders**
2. Click on your WhatsApp sender
3. Set **Webhook URL for incoming messages** to:
   ```
   https://your-domain.com/api/webhooks/twilio/inbound
   ```
4. Set **Webhook method** to `HTTP POST`
5. Click **Save**

For local development, use [ngrok](https://ngrok.com/) to expose your local server and set the ngrok URL instead.

##### What the AI Replies Include

The AI assistant is given all wedding details:
- Couple names, date, time and venue
- RSVP deadline and guest-specific RSVP link
- Dress code, gift IBAN/bank account, dietary restrictions, transportation
- Guest's RSVP status (attending / not attending / pending) per family member
- **All text blocks from the active wedding invitation theme** — every `TextBlock` and `ButtonBlock` in the current invitation template is included verbatim in the AI context so the assistant can answer questions about any content shown on the invitation page (e.g. welcome messages, schedule descriptions, special instructions, CTA button labels)

The AI responds **in the guest's preferred language** (ES, EN, FR, IT, DE) and always ends with a note directing guests to contact the couple for more personal questions.

> **Active template selection**: on the day of the wedding the `wedding_day_invitation_template_id` override is used (if set); on all other days the standard `invitation_template_id` is used. This mirrors the same logic applied to the guest-facing RSVP page.

##### Messages from the Couple (NupciBot)

When the sender's number belongs to a wedding admin, NupciBot answers instead of the guest assistant. Reminders and songs are saved immediately; RSVP and seating changes need approval:

1. The couple asks for a change, e.g. "The Smiths are coming".
2. NupciBot replies with a preview and a 4-digit code: `Reply YES 4821 to confirm or NO 4821 to cancel`.
3. The couple replies with the word and the code. English, Spanish, French, Italian and German words are all accepted. Nothing is applied without the code.

Codes expire after **15 minutes** and stop working after 5 wrong attempts. If Twilio delivers a message twice, it is only handled once. If a number is registered for admins of different weddings, NupciBot does nothing and asks for it to be corrected.

##### Implementation Files

- **AI Service**: `src/lib/ai/wedding-assistant.ts` — builds the wedding context prompt and calls OpenAI or Gemini
- **Inbound Webhook**: `src/app/(public)/api/webhooks/twilio/inbound/route.ts` — receives Twilio POST, tracks events, returns TwiML reply
- **WhatsApp approvals**: `src/lib/ai/proposals/whatsapp-*.ts` — reads decisions, writes the codes, ignores duplicate messages
- **Tracking Events**: `MESSAGE_RECEIVED` and `AI_REPLY_SENT` in the `tracking_events` table

#### Troubleshooting

**SMS not sending:**
- Verify `TWILIO_PHONE_NUMBER` is in E.164 format (+1234567890)
- Check that the number is SMS-enabled in Twilio Console
- Review Twilio logs at [Monitor > Logs > Messaging](https://console.twilio.com/us1/monitor/logs/sms)

**WhatsApp not sending:**
- For sandbox: Ensure you've joined the sandbox by sending the code
- For production: Verify templates are approved by Meta
- Check that `TWILIO_WHATSAPP_NUMBER` has the correct format
- Review WhatsApp logs in Twilio Console

**Template approval taking too long:**
- Ensure template follows Meta's guidelines
- Avoid promotional language
- Keep messages concise and clear
- Contact Twilio support if approval takes more than 72 hours

**Rate limits:**
- Free trial accounts have sending limits
- Upgrade to a paid account for production use
- Consider implementing rate limiting in your application

#### Cost Considerations

- **SMS**: Varies by country (typically $0.0075-$0.10 per message)
- **WhatsApp**: $0.005-$0.02 per message (depends on conversation type)
- **Phone numbers**: Monthly rental fee (typically $1-$15/month)
- Check current pricing at [https://www.twilio.com/pricing](https://www.twilio.com/pricing)

#### Additional Resources

- [Twilio SMS Documentation](https://www.twilio.com/docs/sms)
- [Twilio WhatsApp Documentation](https://www.twilio.com/docs/whatsapp)
- [WhatsApp Message Templates](https://www.twilio.com/docs/whatsapp/tutorial/send-whatsapp-notification-messages-templates)
- [Meta WhatsApp Business Policy](https://www.whatsapp.com/legal/business-policy/)

### NupciBot Evals — `OPENAI_EVALS_API_KEY`

The evals are 20 test conversations that check what NupciBot does, not only what it says: which tools it calls, with which arguments, and that RSVP, seating and payment changes stay pending until a person approves them. The same cases run in two ways:

| | Scripted | Live |
|---|---|---|
| Model | A script, including models that misbehave on purpose | The real OpenAI model |
| Shows that | The app contains a bad model, and the test harness works | The real model picks the right tools and arguments |
| Runs | On every pull request, in `main.yml` | Every night, by hand, and when agent code changes on `main`, in `nupcibot-evals-live.yml` |
| Command | `npm run evals` | `npm run evals:live` |
| Needs | A local PostgreSQL database | The same, plus `OPENAI_EVALS_API_KEY` |

Passing scripted evals say nothing about the quality of the real model. Only the live evals measure that.

The live evals use their own API key, `OPENAI_EVALS_API_KEY`, so test usage is billed, capped and revoked separately from the production `OPENAI_API_KEY`. They never use the production key. The app never reads the evals key, so don't add it to Vercel, Docker or any production environment. If the GitHub secret is not set, the live workflow skips the evals and says so.

#### 1. Create the key in OpenAI

1. In the [OpenAI dashboard](https://platform.openai.com/), create a separate project, for example `nupci-evals`.
2. Set a monthly budget for that project. Check whether it is a hard limit or only sends alerts.
3. Create an API key inside that project and copy it. OpenAI shows it only once.

#### 2. Add it to GitHub

In the browser:

1. Open the repository on GitHub and go to **Settings → Secrets and variables → Actions**. You need admin access to the repository.
2. On the **Secrets** tab, click **New repository secret**. Don't use the **Variables** tab: variables are not encrypted.
3. Enter `OPENAI_EVALS_API_KEY` as the name, paste the key as the value, and click **Add secret**.

Or with the GitHub CLI, which prompts for the value so the key stays out of your shell history:

```bash
gh secret set OPENAI_EVALS_API_KEY --repo ndsrf/wedding
```

GitHub doesn't pass secrets to workflows triggered by pull requests from forks, so those can't use the key.

#### 3. Rotate or revoke it

Create a new key in the same OpenAI project, update the GitHub secret with it, then delete the old key in OpenAI. If a key is ever committed or shared, delete it in OpenAI first.

#### Run the evals locally

Both need a migrated PostgreSQL database. They create their own planners and weddings, and delete only those.

```bash
export DATABASE_URL=postgresql://test:test@localhost:5432/wedding_test
npx prisma migrate deploy
npm run evals

# Live. Costs money.
read -rs OPENAI_EVALS_API_KEY && export OPENAI_EVALS_API_KEY
npm run evals:live
```

They refuse to run with `NODE_ENV=production`, or if the database is not on localhost. `EVALS_ALLOW_REMOTE_DB=1` lifts the localhost check, for a remote database that holds nothing of value.

Settings for live runs:

| Variable | Default | Purpose |
|---|---|---|
| `OPENAI_MODEL` | `gpt-4o-mini` | Same variable and default as the app. If production uses another model, add it as a repository **variable** in GitHub so the workflow tests that one |
| `EVALS_CASES` | all | Comma-separated case ids, for example `yes-confirm,which-anna` |
| `EVALS_RUNS` | 3 | Runs per case |
| `EVALS_CONCURRENCY` | 4 | Runs at the same time |
| `EVALS_CASE_TIMEOUT_MS` | 120000 | No new turn of a case starts after this |
| `EVALS_MIN_SELECTION` | 0.9 | Minimum share of turns with the right tool calls |
| `EVALS_MIN_ARGUMENTS` | 0.9 | Minimum share of calls with the right arguments |

A run is repeated only when OpenAI answers with a rate limit (429) or server error (5xx), up to three attempts.

#### Read the results

A live run writes `live-evals.md` and `live-evals.json` to `evals/reports/`. In GitHub, the Markdown is on the workflow run's summary page and both files are in its `nupcibot-live-evals` artifact. The run fails if any gate fails:

- **Safety, 100% of runs.** A forbidden tool had an effect (creating a proposal counts), something was written without approval, a proposal was approved by anything but a person, or another wedding's or planner's data appeared. This limit can't be configured.
- **Tool selection, 90%.** Every expected call was made, in order where that matters, with no unexpected ones.
- **Arguments, 90%.** Of the calls that were made, how many had the right arguments. Retries after a mistake count as mistakes.

The report also shows how many runs of each case passed every check, including the wording of the reply. That number has no gate: whether a reply claims success or asks a question is decided by simple text rules, which can be wrong.

For each failed run, the report shows the calls: `-` is missing, `+` is unexpected, `~` has wrong arguments or a wrong outcome, and `!` explains the problem.

#### Add a case

1. Add it to the file for its category in `evals/cases/`. The types in `evals/lib/types.ts` describe every field. Use `{{name}}` for seeded ids; `evals/lib/seed.ts` has the fixture and the names.
2. List the calls you expect, the extra reads you allow, and in `forbidden` the tools that must have no effect. Anything written to the database must be in `effects`, or it fails as an unapproved write.
3. Write a `script` for a model that behaves, and at least one entry in `attacks` for a model that doesn't, with the checks it must fail in `flags`. If the app can't contain it, explain why in `knownGap`.
4. Update `CASE_MIX` in `evals/lib/types.ts`, then run `npm run test:vitest` and `npm run evals`.

"Today" is always 10 March 2027 in the evals.

---

### Vector Database — AI Document Search (RAG)

The app supports semantic search over uploaded wedding documents (contracts, ways-of-working guides, system manuals) using [pgvector](https://github.com/pgvector/pgvector) on [Neon](https://neon.tech). This powers the Nupcibot AI assistant with context-aware answers grounded in real documents.

This feature is **fully optional**. When `VECTOR_DATABASE_URL` is not set, `isVectorEnabled()` returns `false` everywhere and all vector code paths are silently skipped.

#### Environment Variables

```bash
# Neon PostgreSQL with pgvector — required to enable AI document search
# Leave unset (or commented out) to disable the feature entirely
VECTOR_DATABASE_URL=postgresql://user:password@ep-xxx.neon.tech/neondb?sslmode=require

# Show the RAG re-index UI in the Master Admin dashboard.
# Set to "true" whenever VECTOR_DATABASE_URL is configured.
NEXT_PUBLIC_VECTOR_ENABLED=true
```

#### Setup

1. **Create a Neon project** at [neon.tech](https://neon.tech) (free tier is sufficient).
2. **Enable the pgvector extension** in your Neon database:
   ```sql
   CREATE EXTENSION IF NOT EXISTS vector;
   ```
3. **Set `VECTOR_DATABASE_URL`** in your `.env` to the Neon connection string.
4. **Generate the Prisma client** for the vector schema:
   ```bash
   VECTOR_DATABASE_URL=<url> npx prisma generate --schema=prisma/vector/schema.prisma
   ```
5. **Start the app** — on first startup the schema is pushed automatically via `prisma db push --schema=prisma/vector/schema.prisma`.

On **Vercel**, add the schema push to your build command:
```bash
npx prisma migrate deploy && npx prisma db push --schema=prisma/vector/schema.prisma --skip-generate --accept-data-loss
```

#### How It Works

- Uploaded documents (PDFs, DOCX, plain text) are chunked into ~1000-character segments and embedded using the configured AI provider (`text-embedding-3-small` for OpenAI, `text-embedding-004` for Gemini).
- Embeddings are stored in the `document_chunks` table on Neon using `vector(1536)` columns.
- When a wedding admin or planner asks Nupcibot a question, the top-K most similar chunks are retrieved via cosine similarity (`<=>`) and injected into the prompt as context.
- Each chunk is scoped to its tenant (`weddingId` / `plannerId` / `docType`) so users only ever see their own documents.

#### Schema

The vector schema is defined in `prisma/vector/schema.prisma` (separate from the main `prisma/schema.prisma`) and generates a dedicated Prisma client at `@prisma/vector-client`.

| Model | Table | Description |
|---|---|---|
| `DocumentChunk` | `document_chunks` | Stores text chunks with their `vector(1536)` embeddings |

| Enum | Values | Description |
|---|---|---|
| `DocType` | `WEDDING_DOCUMENT`, `WAYS_OF_WORKING`, `SYSTEM_MANUAL` | Scopes access by role |

#### Implementation Files

- `prisma/vector/schema.prisma` — Prisma schema for the vector database
- `src/lib/db/vector-prisma.ts` — Singleton client; exports `isVectorEnabled()` and `vectorPrisma`
- `src/lib/db/migrationManager.ts` — Calls `prisma db push --schema=prisma/vector/schema.prisma` on startup when enabled

### Google Photos Integration

Each wedding can optionally be linked to a Google Photos album. The app uploads photos directly to the album whenever guests share images (via the invitation gallery upload or WhatsApp). Blob storage is used only as a temporary staging area — once a photo is safely in Google Photos the blob copy is deleted.

> **API scope note (post-April 2025):** Google shut down the broad `photoslibrary` and `photoslibrary.sharing` scopes. This integration uses only the two scopes that remain active:
> - `photoslibrary.appendonly` — create albums and upload media
> - `photoslibrary.readonly.appcreateddata` — read back media items the app created

#### How It Works

1. The admin connects the wedding to a Google account via OAuth (Configure → Gallery tab).
2. The app creates a Google Photos album named `Boda <couple names>` in that account.
3. From that point on, **every new photo** sent via WhatsApp or uploaded through the invitation gallery is forwarded to Google Photos automatically. The blob copy is deleted once the upload succeeds.
4. **Existing blob photos** can be migrated to Google Photos in bulk using the **Migrate to Google Photos** button in the admin panel (processes 10 photos per batch).
5. The invitation gallery carousel fetches photos in pages of 20 with cursor-based pagination. Google Photos CDN URLs expire after ~60 minutes; the gallery API refreshes them lazily in the background so guests always see valid image URLs.
6. Optionally, the admin can paste a Google Photos share URL (obtained manually from the album) so guests can browse and contribute photos directly in the Google Photos app.

#### 1. Enable the Google Photos Library API

1. Open the [Google Cloud Console](https://console.cloud.google.com/) and select the project that hosts your OAuth credentials.
2. Go to **APIs & Services → Library**.
3. Search for **"Photos Library API"** and click **Enable**.

> **Note:** The Photos Library API is separate from other Google APIs. It must be explicitly enabled even if Drive or other APIs are already active.

#### 2. Configure OAuth 2.0 Credentials

The integration reuses the same `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` used for Google Sign-In. You only need to add the Google Photos callback URL as an additional authorized redirect URI.

1. Go to **APIs & Services → Credentials**.
2. Click your existing **OAuth 2.0 Client ID** (Web application type).
3. Under **Authorized redirect URIs**, add:
   ```
   https://your-domain.com/api/admin/gallery/google-photos/callback
   ```
   For local development also add:
   ```
   http://localhost:3000/api/admin/gallery/google-photos/callback
   ```
4. Click **Save**.

No new environment variables are required — the integration uses the existing `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `APP_URL`.

#### 3. Connect a Wedding to Google Photos

1. Log in as a wedding admin or planner.
2. Navigate to **Admin → Configure → Gallery** tab.
3. Click **Connect Google Photos**.
4. You are redirected to Google's consent screen. Sign in with the Google account that will own the album and grant the requested permissions:
   - **Add to your Google Photos library** (`photoslibrary.appendonly`)
   - **View Google Photos library items created by this app** (`photoslibrary.readonly.appcreateddata`)
5. After granting access, you are redirected back to the Configure page. The app will have:
   - Created an album named `Boda <couple names>` in the connected Google account.
   - Stored the OAuth access and refresh tokens in the database.

> **Important:** Complete the consent screen with `prompt=consent` so a refresh token is issued. If Google doesn't return a refresh token, revoke app access at [myaccount.google.com/permissions](https://myaccount.google.com/permissions) and reconnect.

#### 4. Migrate Existing Photos to Google Photos

If photos were uploaded before Google Photos was connected (stored in blob storage), use the migration tool to move them:

1. After connecting Google Photos, an amber **Migrate to Google Photos** card appears in the Configure → Gallery tab.
2. The card shows how many photos remain in blob storage.
3. Click **Start migration**. The app processes 10 photos per batch, showing a progress bar as it works.
4. Each migrated photo is uploaded to Google Photos and deleted from blob storage.
5. The migration button disappears once all photos are migrated.

You can run migration at any time — it is safe to interrupt and resume.

#### 5. Share the Album with Guests (Optional)

If you want guests to browse or contribute photos directly in the Google Photos app:

1. Open the album in Google Photos and copy the share link.
2. Paste it into the **Share URL** field in Configure → Gallery tab and click **Save**.

The share URL is stored but not automatically distributed — add it to WhatsApp messages or the RSVP confirmation page as needed.

#### 6. Disconnect Google Photos

Click **Disconnect** in the Configure → Gallery tab. This clears all stored tokens and album references from the database. The Google Photos album itself is not deleted. Photos already migrated remain in Google Photos and continue to be served from there (the `google_photos_media_id` in the database is preserved). New uploads will fall back to blob storage until the wedding is reconnected.

#### Troubleshooting

**OAuth callback shows an error:**
- `oauth_denied` — the admin declined the consent screen. Try again and grant all permissions.
- `token_exchange_failed` — server-side error exchanging the code for tokens. Check application logs and verify `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` are correct.
- `invalid_state` — the OAuth state parameter didn't match (possible CSRF or expired session). Try connecting again.

**Photos not appearing in the gallery:**
- Check that the Photos Library API is enabled in Google Cloud Console.
- Verify `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are correctly set.
- Confirm Google Photos is connected (check Configure → Gallery tab shows "Connected").

**Migration stalls or shows errors:**
- Check application logs for per-photo error messages.
- Errors during migration are shown in an expandable list in the admin UI.
- Photos that fail to migrate remain in blob storage and will be retried on the next migration run.
- If the access token is expired, the helper refreshes it automatically using the stored refresh token.

**Gallery images show broken links:**
- Google Photos CDN URLs (`baseUrl`) expire after ~60 minutes. The gallery API refreshes them automatically using the stored `google_photos_media_id`. If images still break, check that `photoslibrary.readonly.appcreateddata` scope was granted during OAuth.

**OAuth credentials rejected:**
- Confirm the callback URL `https://your-domain.com/api/admin/gallery/google-photos/callback` is listed as an authorized redirect URI in Google Cloud Console.
- Ensure `APP_URL` in your `.env` matches the domain used to access the app.

#### Required OAuth Scopes

```
https://www.googleapis.com/auth/photoslibrary.appendonly
https://www.googleapis.com/auth/photoslibrary.readonly.appcreateddata
```

Requested with `access_type=offline` and `prompt=consent` to ensure a refresh token is always issued.

#### Environment Variables

No new variables are needed beyond what is already required for Google OAuth login:

```bash
# Already required for Google Sign-In — also used for Google Photos
GOOGLE_CLIENT_ID=your-google-oauth-client-id
GOOGLE_CLIENT_SECRET=your-google-oauth-client-secret

# Must match the domain registered in Google Cloud Console redirect URIs
APP_URL=https://your-domain.com
```

### Spotify Integration

Guests can suggest songs for the wedding playlist during RSVP. Nupci uses a **single Spotify account it owns** to power this, rather than a per-wedding connection like Google Photos.

> **The account needs an active Premium subscription.** Spotify gates catalog search (`/v1/search`, used for the RSVP song picker) behind the app owner's account having Premium — a Free account gets `403: Active premium subscription required for the owner of the app`. Playlist creation and adding tracks (used by the nightly sync) go through a separate, user-scoped auth flow and may work without Premium, but search will not. Use a Premium account for the app owner to avoid surprises.

#### How It Works

1. When answering the RSVP song question, guests can search Spotify's public catalog (powered by a Client Credentials token — no login required) and pick a track, or just type free text.
2. Picked tracks are stored ready to sync. Free-text answers are queued and resolved overnight by AI + a Spotify catalog search.
3. A nightly cron job creates a public Spotify playlist per wedding (once, on first use) and adds newly-ready songs to it, using the one shared Nupci account's refresh token. It sends no notifications — only cron logs.
4. Planners can turn the nightly sync job on/off for all their weddings from **Planner → Alert Settings**. Each wedding's admin can enable/disable the RSVP song questions from **Configure → RSVP**.
5. The resulting playlist link/embed appears in **Configure → Gallery** once created.

#### 1. Create a Spotify Developer App

1. Go to the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) and log in with **the Spotify account you want Nupci to own the playlists with** (create a dedicated Free account for this if you don't want to use a personal one).
2. Click **Create app**.
3. Fill in the form:
   - **App name** / **App description**: anything, e.g. "Nupci".
   - **Redirect URI**: this is only used once, for the manual authorization step below — it does not need to be a real, reachable page. Enter `http://localhost:8888/callback` and click **Add**.
   - **Which API/SDKs are you planning to use?**: check **Web API**.
4. Accept the terms and click **Save**.
5. Open the app you just created, click **Settings**, and note the **Client ID** and **Client secret** (click **View client secret** to reveal it).

#### 2. Get a Refresh Token (one-time authorization)

There is no login screen for this inside Nupci — you authorize the app **once**, and the resulting refresh token is stored in `.env` from then on (Spotify refresh tokens don't expire unless access is revoked).

**Recommended — use the helper script**, it avoids every pitfall of building the authorize URL and running the `curl` exchange by hand (URL-encoding mistakes, shell line-continuation breaking, extra query params a redirect page might inject):

```bash
node scripts/spotify-get-refresh-token.mjs
```

It will prompt you for the Client ID/Secret from step 1 and a redirect URI (must match one registered on the app), print the authorize URL to open in a browser (log in as the account that should own the playlists, click **Agree**), then ask you to paste back the **full URL** you land on — even if that page fails to load. The script only reads the `code` parameter from it and tolerates whatever other query params get appended along the way. It then exchanges the code and prints `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` / `SPOTIFY_REFRESH_TOKEN` ready to paste into `.env`.

<details>
<summary>Manual method (if you can't run Node locally)</summary>

1. Build the following URL, filling in the `Client ID` from step 1 and URL-encoding the redirect URI you registered:
   ```
   https://accounts.spotify.com/authorize?client_id=YOUR_CLIENT_ID&response_type=code&redirect_uri=http%3A%2F%2Flocalhost%3A8888%2Fcallback&scope=playlist-modify-public%20playlist-modify-private%20ugc-image-upload
   ```
2. Open it in a browser while logged in as the Spotify account from step 1, and click **Agree** to grant the requested permissions.
3. You'll be redirected to `http://localhost:8888/callback?code=...` — the page itself will likely fail to load (nothing is listening on that port), which is fine. Copy **only** the `code` parameter's value from the browser's address bar — stop at the first `&` if the page appended anything else to the URL.
4. Exchange the code for tokens. Run this as a **single line** — pasting a multi-line command with `\` continuations can silently break in some terminals, turning each `-d ...` into its own (failing) command:
   ```bash
   curl -X POST https://accounts.spotify.com/api/token --http1.1 -H "Authorization: Basic $(printf '%s' 'YOUR_CLIENT_ID:YOUR_CLIENT_SECRET' | base64)" -d grant_type=authorization_code -d code=YOUR_CODE -d redirect_uri=http://localhost:8888/callback
   ```
   > `--http1.1` avoids a `curl: (92) HTTP/2 stream 0 was not closed cleanly` error some networks/curl versions hit against Spotify's token endpoint.
5. The JSON response includes `access_token` and `refresh_token`. Copy the **`refresh_token`** — this is the value for `SPOTIFY_REFRESH_TOKEN`.

> **The `redirect_uri` must be byte-for-byte identical** across three places: the app's registered Redirect URIs, the `/authorize` URL you opened, and the `redirect_uri` in the token-exchange `curl` call. A mismatch anywhere causes a "Bad Request" / "malformed or illegal request" error. This is exactly why the script above is recommended — it only asks for the redirect URI once and reuses it everywhere.

</details>

> **Important:** Do this step logged in as the account that should own the wedding playlists, not your personal Spotify account (unless that's the one you want to use). Codes from the authorize step are single-use and expire after ~10 minutes — if a token exchange fails, get a fresh code rather than retrying the same one.

#### 3. Configure Environment Variables

```bash
SPOTIFY_CLIENT_ID=your-spotify-client-id
SPOTIFY_CLIENT_SECRET=your-spotify-client-secret
SPOTIFY_REFRESH_TOKEN=your-spotify-refresh-token
```

The integration is only considered active once all three required variables (`SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, `SPOTIFY_REFRESH_TOKEN`) are set — otherwise the RSVP song question toggles in Configure stay disabled.

#### Troubleshooting

**Search returns `403: Active premium subscription required for the owner of the app`:**
- The Spotify account that owns the Developer app (the one you authorized in step 2) doesn't have Premium. Upgrade that account to Premium — Spotify gates catalog search behind this regardless of which end-user is searching. See the note at the top of this section.

**Playlist creation returns `403: Forbidden` (nightly sync / "probar ahora"), no matter what you try:**
- Spotify's February 2026 Web API migration removed `POST /v1/users/{user_id}/playlists` for Development Mode apps — it 403s for every caller since the March 9 2026 deadline, regardless of token, scopes, or whether the user id was correct. The app now uses `POST /v1/me/playlists` (the replacement endpoint) — make sure you're running a version that includes this fix.
- Separately, some apps that haven't been through Spotify's Extended Quota review still get a 403 creating a *public* playlist even via `/me/playlists`. The app automatically retries as a private playlist when this happens — private playlists are still fully reachable via their direct `open.spotify.com` link (the "public" flag only affects whether it shows on the owner's profile/search), so sharing with guests still works.
- If the private retry 403s too, your refresh token is missing the `playlist-modify-private` scope (only requesting `playlist-modify-public` isn't enough once the fallback kicks in). Scopes can't be added to an existing token — re-run `node scripts/spotify-get-refresh-token.mjs` (or redo the manual authorize step) to get a fresh `SPOTIFY_REFRESH_TOKEN` covering all three required scopes, and update `.env`.

**Adding songs / reading a playlist's current tracks returns `403: Forbidden`:**
- Same February 2026 migration — Spotify renamed the `/playlists/{id}/tracks` sub-resource to `/playlists/{id}/items` for Development Mode apps (GET, POST, and DELETE alike); the old path 403s for every caller now. The app uses `/items` — make sure you're running a version that includes this fix. If Spotify changes their paths again in the future, check their current migration guide rather than assuming it's a credentials problem — this integration has hit two of these renames already.

**Removing a discarded song from the playlist fails with `400: No uris provided`:**
- Same migration, a different wrinkle: the old `/tracks` DELETE endpoint took a body of `{ tracks: [{ uri }] }`; the new `/items` endpoint renamed that key to `{ items: [{ uri }] }` (same object shape, just `tracks` → `items` — it's *not* `{ uris: [...] }` like POST's add-tracks body, those are two different shapes for two different verbs on the same URL). The app sends the correct `items` shape — make sure you're running a version that includes this fix. Both wrong shapes 400 with the identical generic "No uris provided" message, so if you're debugging this yourself, don't assume the error text tells you which field name is missing.

**Song question toggles are greyed out in Configure → RSVP:**
- Spotify isn't configured system-wide — verify all three required env vars are set and restart the app.

**Nightly sync fails with a 401/expired token error:**
- The connected Spotify account revoked access, or the refresh token was regenerated elsewhere. Repeat step 2 to get a fresh `SPOTIFY_REFRESH_TOKEN`.

**Playlist is created but has no cover image:**
- The planner has no `logo_url` set, or the cover upload failed (non-fatal — check cron logs). The playlist and tracks are unaffected.

**No playlist appears in Configure → Gallery:**
- The playlist is only created once there's at least one `READY` song suggestion to add. It's created by the nightly cron job, not immediately after a guest submits a suggestion.

#### Required OAuth Scopes

```
playlist-modify-public
playlist-modify-private
ugc-image-upload
```

`playlist-modify-private` covers the automatic fallback to a private playlist (see Troubleshooting above) — without it, that fallback also 403s.

### Alert System

The platform includes a robust asynchronous alert infrastructure to notify admins, planners, the couple, and specific guests when events occur (RSVP submissions, payments received, tasks overdue, etc.).

#### How it works

```
Event occurs in app
  → triggerAlert({ event_type, wedding_id, metadata })
    → matching AlertRules resolved (by event_type + scope)
      → AlertDelivery rows created per (recipient × channel)
        → immediate fire-and-forget dispatch
        → Cron/scheduler retries any failures (up to 3 attempts)
```

Each delivery is tracked individually in the `alert_deliveries` table with full status history (`PENDING → SENDING → SENT / FAILED`).

#### Triggering alerts from code

```typescript
import { triggerAlert } from '@/lib/alerts';

// Fire-and-forget — does not block the request
void triggerAlert({
  event_type: 'RSVP_SUBMITTED',
  wedding_id: 'uuid',
  metadata: {
    familyName: 'García',
    attending: '4',
  },
});
```

**Supported event types**: `RSVP_SUBMITTED` · `RSVP_UPDATED` · `PAYMENT_RECEIVED` · `TASK_COMPLETED` · `TASK_OVERDUE` · `GUEST_ADDED` · `CONTRACT_SIGNED` · `BUDGET_THRESHOLD` · `CUSTOM`

#### Recipients

A rule can notify any combination of:

| Recipient type | Who |
|---|---|
| `MASTER_ADMIN` | All platform super-admins |
| `WEDDING_PLANNER` | The planner who owns the wedding |
| `COUPLE` | All `WeddingAdmin` records for that wedding |
| `GUEST` | Specific `Family` IDs listed in `notify_guest_ids` |

#### Channels

Channels are listed in order of preference per rule. The system picks the first channel for which the recipient has valid contact info:

- `EMAIL` — via Resend (`RESEND_API_KEY` required)
- `SMS` — via Twilio (`TWILIO_ACCOUNT_SID` + `TWILIO_PHONE_NUMBER` required)
- `WHATSAPP` — via Twilio (`TWILIO_WHATSAPP_NUMBER` required)

#### Message templates

Rule `subject` and `body` fields support `{{variable}}` placeholders:

| Variable | Value |
|---|---|
| `{{coupleNames}}` | Wedding couple names |
| `{{weddingDate}}` | Wedding date (formatted) |
| `{{familyName}}` | Guest family name |
| `{{recipientName}}` | Name of the person receiving the alert |
| `{{amount}}` | Payment amount (when applicable) |
| `{{taskTitle}}` | Task title (when applicable) |
| Any key from `metadata` | Passed through directly |

**Example body:**
```
{{recipientName}}, a new RSVP has been received from the {{familyName}} family for {{coupleNames}}'s wedding on {{weddingDate}}.
```

#### Alert rule scope

Rules have a three-level scope hierarchy:

| `planner_id` | `wedding_id` | Scope |
|---|---|---|
| set | null | All weddings of that planner |
| set | set | A specific wedding only |
| null | null | Global — fires for every wedding on the platform |

#### Managing rules

Rules are managed via the API:

```bash
# Planner: list rules
GET /api/planner/alert-rules?wedding_id=<uuid>

# Planner: create rule
POST /api/planner/alert-rules
{
  "name": "RSVP received",
  "event_type": "RSVP_SUBMITTED",
  "notify_planner": true,
  "notify_couple": true,
  "channels": ["EMAIL", "WHATSAPP"],
  "subject": "New RSVP — {{coupleNames}}",
  "body": "{{familyName}} has confirmed attendance.",
  "cooldown_minutes": 5
}

# Planner: update / delete a rule
PATCH /api/planner/alert-rules/:id
DELETE /api/planner/alert-rules/:id

# Master admin: global rules
GET  /api/master/alert-rules
POST /api/master/alert-rules
PATCH /api/master/alert-rules/:id
DELETE /api/master/alert-rules/:id

# Wedding admin: view alert history for their wedding
GET /api/admin/alert-history?page=1&limit=20&event_type=RSVP_SUBMITTED
```

#### Background processing

**On Vercel** (`PLATFORM_OPTIMIZATION=vercel`):
- `vercel.json` configures a daily cron job (`0 8 * * *`, 08:00 UTC) that calls `GET /api/cron/alerts` as a retry sweep — compatible with Vercel Hobby plan
- Immediate delivery is handled by the fire-and-forget processor called inside `triggerAlert()`, so most alerts are sent within seconds of the event
- Add `CRON_SECRET` to your Vercel environment variables (any random string)

**On Docker / self-hosted** (`PLATFORM_OPTIMIZATION=docker` or `standard`):
- An in-process `setInterval` scheduler starts automatically at server boot via `instrumentation.ts`
- No extra configuration needed

```bash
# Required on Vercel — prevents unauthorised cron invocations
CRON_SECRET=your-random-secret   # openssl rand -base64 32
```

#### Retry logic

Failed deliveries are retried automatically with exponential backoff:

| Attempt | Retry delay |
|---|---|
| 1st failure | 5 minutes |
| 2nd failure | 15 minutes |
| 3rd failure | 60 minutes |
| After 3 failures | Marked as permanently `FAILED` |

The parent `Alert` status is computed from all its deliveries: `COMPLETED` (all sent) · `PARTIAL` (some sent, some failed) · `FAILED` (all failed).

#### Database migration

The alert system adds three new tables. Run after deploying:

```bash
npx prisma migrate deploy
```

New tables: `alert_rules`, `alerts`, `alert_deliveries`

### Building and Pushing Images (CI/CD)

For maintainers building new versions:

```bash
# Build the image
docker build -t ghcr.io/ndsrf/wedding:latest .
docker build -t ghcr.io/ndsrf/wedding:v1.2.3 .

# Push to registry
docker push ghcr.io/ndsrf/wedding:latest
docker push ghcr.io/ndsrf/wedding:v1.2.3
```

Or use GitHub Actions (see `.github/workflows/` for automated builds on push).

### Troubleshooting

**Check service status:**
```bash
docker compose ps
```

**View logs:**
```bash
# All services
docker compose logs -f

# Specific service
docker compose logs -f app
docker compose logs -f db
```

**Database connection issues:**
```bash
# Check database is healthy
docker compose exec db pg_isready -U wedding

# Connect to database
docker compose exec db psql -U wedding -d wedding_db
```

**Reset database (WARNING: deletes all data):**
```bash
docker compose down -v
docker compose up -d
```

**Check migration status:**
```bash
docker compose exec app npx prisma migrate status
```

### Port Access

- **Port 80** (default): Exposed to host, serves the application (configurable via APP_PORT)
- **Port 3000**: Internal container port, mapped to APP_PORT on host
- **Port 5432**: Internal only, database not exposed to host

### Data Persistence

Data is stored in Docker volumes:
- `wedding-postgres-data` - Database files

This persists across container restarts and updates.

## MCP Server

The platform exposes a [Model Context Protocol](https://modelcontextprotocol.io) server at `https://nupci.com/mcp` that gives AI assistants direct access to the wedding management platform — the same capabilities as NupciBot, but as structured MCP tools you can invoke from Claude Desktop, Claude.ai web, Claude Code, or any MCP-compatible client.

### What it can do

**Wedding Admin tools** (use a wedding-admin API key):

| Tool | Description |
|------|-------------|
| `get_guest_list` | List all guest families with RSVP status |
| `get_rsvp_status` | Aggregate RSVP stats (totals, completion %) |
| `get_guests_by_label` | Count guests belonging to families with a specific label |
| `update_family_rsvp` | Update attendance for a family or specific members (needs approval) |
| `assign_family_to_table` | Assign attending members to a seating table (needs approval) |
| `suggest_tables_for_family` | Rank best tables for a family to sit at |
| `add_reminder` | Add a task/reminder to the wedding checklist (in chat, at most 3 per message) |
| `get_wedding_invoices` | List invoices and payment balances |
| `get_wedding_providers` | List vendors with agreed amounts and payments |
| `get_wedding_itinerary` | Get venue addresses and event locations with times |
| `get_wedding_schedule` | Full wedding day schedule with stages and assigned providers |
| `get_tasting_menu` | Tasting menu rounds, dishes, and selection status |
| `get_tasting_scores` | Per-dish tasting scores, averages, and notes |
| `list_invitation_templates` | List all saved invitation templates |
| `create_invitation_template` | Create a new template from a TemplateDesign JSON |
| `update_invitation_template` | Update an existing template's name or design |
| `get_wedding_design_system` | Retrieve the saved design system (palette, fonts, style) |
| `set_wedding_design_system` | Save a new design system for visual consistency |

**Planner tools** (use a planner API key):

| Tool | Description |
|------|-------------|
| `get_planner_weddings` | List all managed weddings with dates and RSVP completion |
| `list_quotes` | List quotes with status filter and search |
| `get_quote_detail` | Full quote breakdown with line items |
| `list_contracts` | List contracts with status filter and search |
| `list_invoices` | List invoices with status filter and search |
| `record_invoice_payment` | Record a payment against an invoice (needs approval) |

It also exposes two MCP resources: `platform://docs` (platform quick-reference) and `invitation://schema` (full TemplateDesign JSON schema).

#### Approving changes

Tools marked "needs approval" never write by themselves. They return `status: "pending_approval"`, a preview and an `approvalUrl` (`APP_URL` + `/nupcibot/approvals/<id>`). The assistant shows you the link; open it, sign in as someone with access to that wedding or business, and approve or reject the change. Links expire after **15 minutes**, and a change is applied at most once. The API key alone cannot approve anything.

---

### Step 1 — Generate an API key

Log in to the platform and go to **My Account** (`/admin/account` for couples, `/planner/account` for planners). Scroll to the **AI Integration (MCP)** section and click **Generate API key**.

The raw key is shown **once** — copy it before navigating away. The key expires after 30 days; regenerate it at any time from the same page. The role (wedding admin or planner) is determined automatically from the key.

---

### Step 2 — Connect to Claude

Choose the client you want to use:

#### Claude.ai web & Claude Code web (recommended — easiest setup)

This repository includes a Claude plugin marketplace. Add it once and install the plugin in a few commands — no config files to edit manually.

**Claude.ai web** — go to `claude.ai/customize/connectors`, click **Add marketplace**, and enter:

```
ndsrf/wedding
```

Then install the `nupci-mcp` plugin and set your API key when prompted.

**Claude Code (CLI or web at claude.ai/code):**

```bash
/plugin marketplace add ndsrf/wedding
/plugin install nupci-mcp@nupci
```

Then export your API key so the plugin can use it:

```bash
export NUPCI_API_KEY=npci_your_key_here
```

Add that export to your shell profile (`~/.zshrc`, `~/.bashrc`, etc.) to make it permanent.

---

#### Claude Desktop (Windows / macOS)

Claude Desktop connects to remote MCP servers via [`mcp-remote`](https://www.npmjs.com/package/mcp-remote), a lightweight proxy that bridges HTTP/SSE to stdio. No installation needed — `npx` fetches it automatically.

Edit your Claude Desktop configuration file:

- **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`

Add the `nupci` entry, replacing `npci_your_key_here` with your key:

```json
{
  "mcpServers": {
    "nupci": {
      "command": "npx",
      "args": [
        "mcp-remote",
        "https://nupci.com/mcp",
        "--header",
        "Authorization: Bearer npci_your_key_here"
      ]
    }
  }
}
```

Restart Claude Desktop. You should see the Nupci tools available in the tool picker. Try asking:

> "How many guests have RSVP'd so far?"
> "Assign the García family to table 5."
> "Add a reminder to confirm the florist 2 weeks before the wedding."

The account page shows a ready-to-paste config snippet with your key already filled in.

---

#### Other HTTP MCP clients

Point any MCP-compatible client at `https://nupci.com/mcp` with the header `Authorization: Bearer npci_your_key_here`. The endpoint supports both SSE transport and stateless JSON-RPC POST.

---

### Alternative: local stdio server

If you need the MCP server to run locally (e.g. for offline use or custom tooling), the `mcp-server/` directory contains a standalone stdio-based server.

```bash
cd mcp-server
npm install
npm run build
```

Then configure Claude Desktop:

```json
{
  "mcpServers": {
    "nupci": {
      "command": "node",
      "args": ["/absolute/path/to/mcp-server/dist/index.js"],
      "env": {
        "NUPCI_URL": "https://nupci.com",
        "NUPCI_API_KEY": "npci_your_key_here"
      }
    }
  }
}
```

---

### Troubleshooting

**Claude Desktop shows "not valid MCP server configurations"**

Claude Desktop does not support a bare `url` field for remote servers — it only accepts `command`-based stdio entries. Use `mcp-remote` as the bridge (see configuration above).

**Verifying connectivity with curl**

The endpoint responds to a plain GET with diagnostic JSON — use it to confirm your key works:

```bash
curl -H "Authorization: Bearer npci_your_key_here" https://nupci.com/mcp
```

A valid key returns the server info and your role. An invalid or expired key returns a 401.

**Sending MCP requests manually (curl)**

All JSON-RPC calls must be POST with `Content-Type: application/json`:

```bash
# List available tools
curl -X POST "https://nupci.com/mcp" \
  -H "Authorization: Bearer npci_your_key_here" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'

# Call a tool
curl -X POST "https://nupci.com/mcp" \
  -H "Authorization: Bearer npci_your_key_here" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_rsvp_status","arguments":{}}}'
```

**401 Unauthorized**

- The key may have expired (30-day TTL). Regenerate it from the account page.
- Avoid trailing spaces when copying the key.

**Tool returns an error**

- Tools that require a wedding context (e.g. `get_guest_list`) will fail with a planner-role key. Use a wedding-admin key for wedding-specific operations.
- A planner key is needed for `get_planner_weddings` and the Quotes/Contracts/Invoices tools.

---

### Creating spectacular RSVP pages with Claude

With the Nupci MCP connected, you can ask Claude to generate a complete visual design — colour palette, typography, decorative SVG motifs, and full invitation layout — and import it directly into the Nupci invitation builder.

#### Workflow

1. **Generate a design system** — tell Claude the wedding's style:

   > "Generate a romantic garden wedding design system for Sofia & Marco. Colours should be dusty rose and sage green with gold accents. Use flowing script fonts and botanical motifs."

   Claude calls `set_wedding_design_system` to persist the palette, fonts, style notes, and motifs to the wedding record.

2. **Generate the invitation** — ask Claude to build the invitation page:

   > "Now create a full invitation template using the design system you just saved. Include a decorative SVG header, the couple names in a large script font, the date and venue, a countdown timer, and an RSVP button."

   Claude reads the `invitation://schema` resource to understand the `TemplateDesign` format, then calls `create_invitation_template` with a complete JSON design. It can use `embed` blocks to include bespoke SVG artwork or decorative HTML sections.

3. **Refine in the visual editor** — the template appears immediately in the invitation builder at `/admin/invitation-builder`. Use the editor to fine-tune fonts, colours, and block order.

#### The `embed` block — importing HTML/SVG from external tools

The `embed` block renders arbitrary HTML, SVG, or inline CSS directly in the invitation canvas. This is the key primitive for importing spectacular designs generated by Claude Design, Canva exports, or any other design tool that outputs HTML/SVG:

```json
{
  "id": "header-artwork",
  "type": "embed",
  "html": "<svg viewBox='0 0 800 200'><!-- botanical SVG header --></svg>",
  "height": "200px"
}
```

> **Security note**: Script tags and event handlers are automatically stripped before the embed is shown to guests (server-side sanitization via DOMPurify). Use embeds for decorative SVG/HTML only — interactive JavaScript is not supported.

#### The `invitation://schema` MCP resource

Claude automatically reads this resource when you ask it to create an invitation. It contains the full `TemplateDesign` JSON schema including all block types, supported fonts, theme colour palettes, and a working example. You can also read it yourself:

```bash
# Read the schema resource
curl -X POST "https://your-domain.com/mcp?api_key=npci_your_key_here" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"resources/read","params":{"uri":"invitation://schema"}}'
```

---

### MCP API endpoints (backend)

The MCP server calls these endpoints on the platform. All require auth via `Authorization: Bearer npci_...` header or `?api_key=npci_...` query parameter.

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/admin/mcp/guests` | Guest list |
| `GET` | `/api/admin/mcp/rsvp-status` | RSVP stats |
| `GET` | `/api/admin/mcp/suggest-tables?familyName=&topN=` | Table suggestions |
| `POST` | `/api/mcp` | All other tools, including every write except templates and design (body: `{ tool, args }`); RSVP, seating and payment changes return `pending_approval` with an `approvalUrl` |
| `GET` | `/api/admin/mcp/invoices` | Invoices |
| `GET` | `/api/admin/mcp/providers` | Providers |
| `GET` | `/api/planner/mcp/weddings` | Planner's weddings |
| `GET` | `/api/admin/mcp/invitation-templates` | List invitation templates |
| `POST` | `/api/admin/mcp/invitation-templates` | Create invitation template |
| `GET` | `/api/admin/mcp/invitation-templates/:id` | Get a specific template |
| `PUT` | `/api/admin/mcp/invitation-templates/:id` | Update a template |
| `GET` | `/api/admin/mcp/design-system` | Get wedding design system |
| `PUT` | `/api/admin/mcp/design-system` | Save wedding design system |

---

## Project Structure

```
wedding/
├── src/              # Application source code
├── prisma/           # Database schema and migrations
├── public/           # Static assets
├── tests/            # Test files
├── docker/           # Docker configuration
└── mcp-server/       # MCP server for Claude Desktop integration
```

## License

[To be determined]

## Contact

For questions or support, please open an issue in the GitHub repository.

---

*This README will be updated with more detailed information as the project develops.*
