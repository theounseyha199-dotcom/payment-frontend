# KhmerPayShop — E-Commerce Storefront (Next.js 16 + Bakong KHQR + Stripe)

A responsive **Next.js 16 (App Router) + React 19 + Tailwind CSS v4** e-commerce storefront connected to our **Spring Boot Microservices** (**IAM** `:9000`, **Product** `:8082`, **Customer** `:8084`, **Order** `:9292`) and **FastAPI Payment Service** (`:8000`) supporting **Bakong KHQR** and all **4 Stripe Checkout UI modes**.

---

## Complete End-to-End Customer Flow

1. **Sign In with IAM (`/login` → `/auth/callback`):** Authenticates via OAuth2 Authorization Code + PKCE against Spring Boot **IAM Service (`:9000`)**, receives an RS256 access token + rotating refresh token, and loads (or auto-provisions) the shopper's profile from **Customer Service (`:8084`)**.
2. **Browse Products (`/` & `/products/[productId]`):** Fetches the live 8-item skincare catalog (including a **`$0.01`** *Daily Sunscreen Mini Sachet (KHQR Test)* for live bank-app demos) with product photography, dynamic category filters (`All`, `Testing`, `Sunscreen`, `Body Care`), SKU/name search, stock status, and detail highlights from **Product Service (`:8082`)**.
3. **Cart & Place Order (`/cart`):** Manages item quantities, displays the logged-in Customer profile & delivery address, and submits a `PENDING` order to Spring Boot **Order Service (`:9292`)**, locking the authoritative total server-side.
4. **Custom Payment Page (`/checkout/[orderId]`):** Loads the verified order from Order Service and lets the customer pay via:
   - **Bakong KHQR:** Dynamic KHQR standee card (USD or KHR) with live countdown timer, auto-polling that respects Bakong's 100 req/day quota, manual **"I've Paid — Check Status"** check, expired-QR regeneration, and cancel/retry.
   - **Stripe Checkout:** Defaults to **`elements`** (custom styled `PaymentElement` on our page) with an inline switcher for **`form`**, **`embedded_page`**, and **`hosted_page`**.
5. **Webhook Confirmation (`/payment/return`):** Waits for server-side webhook confirmation (`POST /api/payments/webhooks/stripe`) in PostgreSQL and Order Service — returning to the success URL alone never marks an order paid.
6. **Orders & Payment History (`/orders`):** Displays live orders from Spring Boot Order Service (`PENDING` → `PAID`) with product thumbnails alongside PostgreSQL payment transactions from `GET /api/payments`.
7. **Compare Stripe Modes (`/stripe-modes`):** Interactive side-by-side playground to test `embedded_page`, `form`, `elements`, and `hosted_page` directly.

---

## Security & Session Resilience

- **No Secrets in Browser:** `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `BAKONG_TOKEN`, and `IAM_WEB_CLIENT_SECRET` never reach client JavaScript; Stripe's publishable key (`pk_test_...`) is fetched safely from `GET /api/stripe/config`.
- **Automatic Token Refresh (`lib/session-manager.ts` & `app/api/auth/refresh/route.ts`):** Proactively rotates expiring IAM tokens in the background and intercepts HTTP `401` responses with single-flight refresh + automatic request retry.
- **Authoritative Totals & Double-Payment Protection:** The website never sends a payment amount to `POST /api/payments`. FastAPI reads the total from Order Service, rejects duplicate payments on `PAID` orders (`409 Conflict`), and allows retrying after `FAILED`, `CANCELLED`, or `EXPIRED` attempts.

---

## Project Structure

```text
stripandbakong/
├── app/
│   ├── page.tsx                            # Shop catalog grid, search & dynamic category filters
│   ├── products/[productId]/page.tsx       # Product detail page with hero image & quantity picker
│   ├── cart/page.tsx                       # Shopping cart, Customer profile & Place Order
│   ├── checkout/[orderId]/page.tsx         # Custom payment page (Bakong KHQR + 4 Stripe UI modes)
│   ├── payment/return/page.tsx             # Stripe return page awaiting verified webhook
│   ├── orders/page.tsx                     # Live Spring Boot orders & PostgreSQL transactions
│   ├── stripe-modes/page.tsx               # Interactive comparison of all 4 Stripe UI modes
│   ├── login/page.tsx                      # IAM OAuth2 + PKCE sign-in page
│   ├── auth/callback/page.tsx              # OAuth2 PKCE callback handler
│   └── api/                                # Next.js BFF API routes (proxies to backend services)
│       ├── auth/
│       │   ├── exchange/route.ts           # POST /api/auth/exchange (PKCE code → tokens + customer)
│       │   ├── me/route.ts                 # GET  /api/auth/me (IAM profile + customer)
│       │   └── refresh/route.ts            # POST /api/auth/refresh (rotating refresh token)
│       ├── products/
│       │   ├── route.ts                    # GET  /api/products (Product Service + image mapping)
│       │   └── [productId]/route.ts        # GET  /api/products/[productId]
│       ├── orders/
│       │   ├── route.ts                    # GET/POST /api/orders (Order Service)
│       │   └── [orderId]/route.ts          # GET /api/orders/[orderId]
│       └── payments/
│           ├── route.ts                    # POST /api/payments (FastAPI Checkout Payments)
│           └── [paymentId]/
│               ├── route.ts                # GET  /api/payments/[paymentId]
│               ├── qr/route.ts             # GET  /api/payments/[paymentId]/qr (PNG stream)
│               └── cancel/route.ts         # POST /api/payments/[paymentId]/cancel
├── components/
│   ├── Navbar.tsx                          # Top navigation, cart/order counters & user menu
│   ├── BakongPaymentPanel.tsx              # Dynamic KHQR standee, countdown & Bakong polling
│   ├── StripeElementsPanel.tsx             # ui_mode: "elements" (PaymentElement)
│   ├── StripeFormPanel.tsx                 # ui_mode: "form" (CheckoutForm)
│   ├── StripeEmbeddedPanel.tsx             # ui_mode: "embedded_page" (EmbeddedCheckout)
│   └── StripeHostedPanel.tsx               # ui_mode: "hosted_page" (Redirect)
├── lib/
│   ├── api.ts                              # Typed BFF & Payment API client with 401 auto-retry
│   ├── session-manager.ts                  # Single-flight IAM refresh-token rotation
│   ├── iam-auth.ts                         # PKCE verifier/challenge & IAM authorization URL builder
│   ├── server-services.ts                  # Server-side microservice URLs & customer auto-sync
│   ├── products.ts                         # Product image resolver & USD/KHR currency formatters
│   ├── store.tsx                           # React Context for auth, cart, orders & products
│   ├── stripe.ts                           # Cached Stripe.js loader
│   └── types.ts                            # Shared TypeScript interfaces
├── public/products/                        # 8 skincare product images served via next/image
└── .env.example
```

---

## Setup & Running

### 1. Configure Environment
```bash
cp .env.example .env.local
npm install
```
Default local service URLs in `.env.local`:
- `NEXT_PUBLIC_PAYMENT_API_URL=http://localhost:8000`
- `NEXT_PUBLIC_IAM_URL=http://localhost:9000`
- `IAM_SERVICE_URL=http://localhost:9000`
- `PRODUCT_SERVICE_URL=http://localhost:8082`
- `CUSTOMER_SERVICE_URL=http://localhost:8084`
- `ORDER_SERVICE_URL=http://localhost:9292`
- `PAYMENT_SERVICE_URL=http://localhost:8000`

### 2. Start Required Backend Services (One by One)
1. **Databases & Consul:**
   ```bash
   docker start ite-postgres mongodb consul-server
   ```
2. **Spring Boot Microservices** (separate terminals — start IAM first and wait until ready):
   - IAM (`:9000`)
   - Product / Business (`:8082`)
   - Customer (`:8084`)
   - Order (`:9292`)
3. **FastAPI Payment Service (`:8000`):**
   ```bash
   cd ../payment-service && docker compose up -d
   ```
4. **Stripe Webhook Listener:**
   ```bash
   stripe listen \
     --events checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed,checkout.session.expired,payment_intent.succeeded,payment_intent.payment_failed,payment_intent.canceled \
     --forward-to http://localhost:8000/api/payments/webhooks/stripe
   ```

### 3. Run the Storefront
```bash
npm run dev
```
Open **http://localhost:3000** (Payment API Swagger Docs: **http://localhost:8000/docs**).

---

## Comparison of the 4 Stripe Checkout UI Modes

| UI Mode (`ui_mode`) | Who Hosts the Page | Customization Level | React Component | When to Use |
|---|---|---|---|---|
| **`hosted_page`** | **Stripe** (`checkout.stripe.com`) | **Low** (Stripe Dashboard logo & colors) | Redirect to `checkout_url` | Fastest launch with minimal UI code when off-site redirect is acceptable |
| **`embedded_page`** | **Stripe** (iframe inside your site) | **Low–Medium** (Stripe owns full checkout layout) | `EmbeddedCheckout` | Keep shoppers on your domain while letting Stripe manage the checkout page |
| **`form`** | **Hybrid** (your layout + Stripe form block) | **Medium** (your summary + Stripe appearance theme) | `CheckoutForm` | Keep your own order summary and branding with a ready-made payment form |
| **`elements`** | **Your website** (Stripe Elements inputs) | **High** (full layout, styling, multi-provider switcher) | `PaymentElement` | Custom payment pages combining **Bakong KHQR** and **Stripe** on one page |

### Stripe Test Cards
- **Success:** `4242 4242 4242 4242` (any future expiry, any 3-digit CVC)
- **Declined:** `4000 0000 0000 0002`
- **3D Secure Auth Required:** `4000 0027 6000 3184`

---

## Quality Checks

```bash
npx tsc --noEmit   # TypeScript typecheck
npm run lint       # ESLint check
npm run build      # Production Next.js build
```
