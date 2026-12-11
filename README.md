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

Open `dist/index.html` in a browser. The prototype stores its demo data only in browser local storage. It is not yet a production backend: live authentication, email delivery, payment-provider keys, database persistence, and messaging provider approval must be added before commercial launch.

## Razorpay foundation

Razorpay has been selected as the payment provider. The included Node server creates INR orders server-side and verifies the `X-Razorpay-Signature` header before accepting a webhook.

1. Copy `.env.example` to `.env.local`.
2. Add **test** credentials from the Razorpay dashboard and create a long random `SERVICECRM_ADMIN_TOKEN`.
3. Run `npm run dev`, then open `http://localhost:4173`.
4. Configure Razorpay to send its webhook to `/api/payments/razorpay/webhook` only after the CRM has a deployed HTTPS URL.

Never put a Razorpay secret in the browser, frontend JavaScript, Git, or chat. This layer intentionally does not activate a real payment until the CRM database, user authorization, and payment records are connected.
