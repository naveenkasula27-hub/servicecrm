# ServiceCRM

A separate, buildless SaaS prototype for service businesses. It is independent of Unity CRM.

## Included product areas

- Workspace onboarding, agency branding, plans and usage limits
- Role-based team directory and invitations
- Leads, customers, pipeline and follow-ups
- Bookings, staff capacity and reminders
- Quotes, payment tracking and projects
- Client review portal concepts and white-label controls
- Automation rules, consent-aware outreach drafts and analytics
- Optional industry modules for agencies, salons, clinics, property and home services

## Run the dashboard locally

For the new persistent local build, run `npm install`, then `npm run dev` and open `http://localhost:4173`. Do not open `dist/index.html` directly; it needs the local server for setup, login, and saved data. Add `MONGODB_URI` to `.env.local` to store CRM data in MongoDB. Without it, the server uses `data/servicecrm.json` (which Git ignores). This creates a safe local development path with password hashing, sessions, workspace isolation, and persistent records.

Before commercial launch, replace the local JSON store with a managed database, add password reset/invitation email delivery, rate limiting, durable session storage, backups, monitoring, and a deployed HTTPS origin.

## Deploy on Vercel

This repository includes a Vercel serverless adapter. In the Vercel project settings, add `MONGODB_URI` as an environment variable for Production, Preview, and Development, then deploy. Do not add `.env.local` to Git. The app needs MongoDB in Vercel because its local JSON fallback is not durable in a serverless deployment.

## Razorpay foundation

Razorpay has been selected as the payment provider. The included Node server creates INR orders server-side and verifies the `X-Razorpay-Signature` header before accepting a webhook.

1. Copy `.env.example` to `.env.local`.
2. Add **test** credentials from the Razorpay dashboard and create a long random `SERVICECRM_ADMIN_TOKEN`.
3. Run `npm run dev`, then open `http://localhost:4173`.
4. Configure Razorpay to send its webhook to `/api/payments/razorpay/webhook` only after the CRM has a deployed HTTPS URL.

Never put a Razorpay secret in the browser, frontend JavaScript, Git, or chat. This layer intentionally does not activate a real payment until the CRM database, user authorization, and payment records are connected.
