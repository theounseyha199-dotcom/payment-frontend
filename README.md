# KhmerPayShop — Payment Service (FastAPI) & E-Commerce Platform

A full-stack e-commerce payment platform built with **FastAPI**, **PostgreSQL**, **Next.js 16 (React 19)**, **Bakong KHQR** (built from scratch), and **Stripe Checkout** (all 4 UI modes + verified webhooks), integrated with our existing **Spring Boot Microservices** (**IAM**, **Product**, **Customer**, and **Order**).

> **Repositories / Modules in This Project**
> - **[`payment-service/`](./payment-service)** — FastAPI Payment Service (`:8000`) + PostgreSQL (`:5433`) + Docker Compose + 23 unit/integration tests
> - **[`stripandbakong/`](./stripandbakong)** — Next.js E-Commerce Storefront & Custom Payment Page (`:3000`)

---

## Architecture

```mermaid
flowchart LR
    U["Customer Browser"] --> FE["Next.js Storefront (:3000) - stripandbakong"]
    FE -- "1. OAuth2 PKCE + Refresh Token" --> IAM["Spring IAM Service (:9000)"]
    FE -- "2. Catalog & Details" --> PROD["Spring Product Service (:8082)"]
    FE -- "3. Customer Profile" --> CUST["Spring Customer Service (:8084)"]
    FE -- "4. Create / View Orders" --> ORD["Spring Order Service (:9292)"]
    FE -- "5. Checkout Payment API (Bearer JWT)" --> PAY["FastAPI Payment Service (:8000) - payment-service"]

    PAY -- "Verify RS256 JWT (/oauth2/jwks)" --> IAM
    PAY -- "Read Authoritative Total & Mark PAID" --> ORD
    PAY -- "Store Payments" --> PG[("PostgreSQL (:5433) - payment_service")]
    PAY -- "All 10 Bakong Open APIs" --> BK["NBC Bakong Open API - api-bakong.nbc.gov.kh"]
    PAY -- "Checkout Sessions (2026-03-25.dahlia)" --> ST["Stripe API"]
    ST -- "POST /api/payments/webhooks/stripe (HMAC, No JWT)" --> PAY
```

---

## Implementation Coverage

### General Requirements
- **Single FastAPI Payment Service with Isolated Provider Clients:** Clean layered structure in [`payment-service/app/`](./payment-service/app) (`routers/`, `schemas/`, `services/`, `clients/`, `models/`), keeping [`bakong_client.py`](./payment-service/app/clients/bakong_client.py), [`stripe_client.py`](./payment-service/app/clients/stripe_client.py), and [`order_client.py`](./payment-service/app/clients/order_client.py) strictly separated.
- **Pydantic v2 Validation & Error Handling:** Typed request/response schemas for every endpoint with structured error payloads and proper HTTP status codes (`201`, `400`, `401`, `403`, `404`, `409`, `422`, `429`, `502`, `503`).
- **PostgreSQL Persistence:** Every payment is saved in `payments` with `order_id`, `amount`, `currency`, `method`, `status`, `transaction_ref`, Bakong KHQR fields, Stripe session/intent IDs, and timestamps ([`app/models/payment.py`](./payment-service/app/models/payment.py)).
- **Secret Hygiene:** `BAKONG_TOKEN`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and `IAM_WEB_CLIENT_SECRET` are loaded exclusively from environment variables, ignored by `.gitignore`, and never exposed to the browser.
- **Docker Compose & Templates:** Includes [`payment-service/docker-compose.yml`](./payment-service/docker-compose.yml), [`payment-service/.env.example`](./payment-service/.env.example), and [`stripandbakong/.env.example`](./stripandbakong/.env.example).

### Part 1 — Bakong KHQR Integration
- **From-Scratch KHQR Builder ([`khqr_builder.py`](./payment-service/app/services/khqr_builder.py)):** Custom EMVCo **TLV** encoder/decoder, **CRC-16/CCITT-FALSE** (`0x1021`, init `0xFFFF`), and **MD5** generator — zero third-party KHQR libraries.
- **Payable Dynamic KHQR:** Includes receiver Bakong account (Tag `29`/`30`), exact amount (Tag `54`), currency (Tag `53`: `840` USD / `116` KHR), bill number (Tag `62`), and creation/expiry timestamps (Tag `99`). Renders scannable PNG images via `qrcode[pil]`.
- **All 10 NBC Bakong Open APIs ([`bakong_client.py`](./payment-service/app/clients/bakong_client.py)):** Async `httpx.AsyncClient` with timeout and Bearer token header.
- **Automatic 401 Token Renewal:** Concurrency-safe lock automatically calls `/v1/renew_token` on `401` (or expired-token response) and retries the original request once.
- **Strict Payment Verification ([`payment_service.py`](./payment-service/app/services/payment_service.py)):** Checks by MD5 and verifies **receiver account** (`toAccountId`), **currency**, and **exact amount** before marking a payment `PAID`.
- **100 Requests/Day Quota Protection:** Tracks daily Bakong API usage in Cambodia time (UTC+7), enforces per-payment cooldown intervals between polls, and supports batch checking up to 50 payments in one call via `/v1/check_transaction_by_md5_list` (`POST /api/bakong/transactions/pending/sync`).

### Part 2 — Stripe Integration & Custom Payment Page
- **All 4 Stripe Checkout UI Modes** (Stripe API `2026-03-25.dahlia`): `hosted_page`, `embedded_page`, `form`, and `elements`.
- **Custom Payment Page ([`checkout/[orderId]/page.tsx`](./stripandbakong/app/checkout/%5BorderId%5D/page.tsx)):** Displays the verified order summary and lets shoppers choose **Bakong KHQR** (with QR standee, USD/KHR amount, live countdown, auto-update when paid, and fresh QR regeneration on expiry) or **Stripe** (defaulting to **`elements`** styled to match the site, plus switcher for `form`, `embedded_page`, and `hosted_page`).
- **Interactive Mode Comparison Page (`/stripe-modes`):** Test `embedded_page`, `form`, `elements`, and `hosted_page` side by side.
- **Signature-Verified Webhooks ([`stripe_service.py`](./payment-service/app/services/stripe_service.py)):** Only a valid `Stripe-Signature` webhook (`POST /api/payments/webhooks/stripe`) transitions a Stripe payment to `PAID`; returning to `/payment/return` alone never marks an order paid.

### Part 3 — E-Commerce Microservices Integration & Website
- **Existing Spring Boot Microservices Connected (Not Rebuilt):**
  - **IAM Service (`:9000`):** OAuth2 Authorization Code + PKCE sign-in with rotating refresh tokens; FastAPI verifies every Bearer JWT via `GET /oauth2/jwks` ([`app/auth.py`](./payment-service/app/auth.py)).
  - **Product Service (`:8082`):** Live catalog with prices, stock, highlights, category filtering, SKU search, and product photography.
  - **Customer Service (`:8084`):** Loads (or auto-provisions) the logged-in customer profile at cart & checkout.
  - **Order Service (`:9292`):** Saves `PENDING` orders and authoritative totals; FastAPI reads the total directly from Order Service (never from the browser) and calls `PATCH /api/orders/{orderId}/pay` once Bakong or Stripe confirms payment.
- **Error Handling & Idempotency:** Handles `FAILED`, `CANCELLED`, and `EXPIRED` payments with clean retry (`POST /api/payments/{id}/cancel` or new attempt) while strictly blocking double payment on `PAID` orders (`409 Conflict`).

---

## Specification Mapping

### A. All 10 Bakong Open APIs (`https://api-bakong.nbc.gov.kh`)

| # | NBC Bakong Endpoint | FastAPI Endpoint | Purpose |
|---|---|---|---|
| 1 | `POST /v1/renew_token` | `POST /api/bakong/token/renew` | Renew Bearer token with registered developer email |
| 2 | `POST /v1/generate_deeplink_by_qr` | `POST /api/bakong/deeplink` | Create a mobile banking app deeplink from KHQR |
| 3 | `POST /v1/check_transaction_by_md5` | `POST /api/bakong/transactions/md5` | Check one payment by KHQR MD5 & verify account/currency/amount |
| 4 | `POST /v1/check_transaction_by_hash` | `POST /api/bakong/transactions/hash` | Check transaction by full Bakong hash |
| 5 | `POST /v1/check_transaction_by_short_hash` | `POST /api/bakong/transactions/short-hash` | Check transaction by 8-char short hash, amount & currency |
| 6 | `POST /v1/check_bakong_account` | `POST /api/bakong/account/check` | Verify that a Bakong account ID exists |
| 7 | `POST /v1/check_transaction_by_instruction_ref` | `POST /api/bakong/transactions/instruction-ref` | Check transaction by instruction reference |
| 8 | `POST /v1/check_transaction_by_external_ref` | `POST /api/bakong/transactions/external-ref` | Check transaction by external reference |
| 9 | `POST /v1/check_transaction_by_md5_list` | `POST /api/bakong/transactions/md5-list` | Batch check up to 50 KHQR MD5s in 1 request |
| 10 | `POST /v1/check_transaction_by_hash_list` | `POST /api/bakong/transactions/hash-list` | Batch check up to 50 full hashes in 1 request |
| + | *(Batch helper)* | `POST /api/bakong/transactions/pending/sync` | Auto-sync up to 50 `PENDING` DB payments in 1 MD5-list call |

---

### B. Comparison of the 4 Stripe Checkout UI Modes

All 4 modes are configured via `ui_mode` on Stripe Checkout Sessions using Stripe API **`2026-03-25.dahlia`**.

| `ui_mode` | Who Hosts the Page | Customization Level | React Component (`@stripe/react-stripe-js`) | When to Use |
|---|---|---|---|---|
| **`hosted_page`** | **Stripe** (full redirect to `checkout.stripe.com`) | **Low** — Logo, brand colors, and basic settings via Stripe Dashboard only | None (redirect browser to `checkout_url`) | Fastest launch with minimal frontend code when leaving your domain is acceptable |
| **`embedded_page`** | **Stripe inside your website** (full Stripe Checkout rendered in an iframe) | **Low–Medium** — Stripe controls the full checkout page layout inside your page frame | `EmbeddedCheckoutProvider` + `EmbeddedCheckout` | Keep shoppers on your domain with minimal code while letting Stripe own the entire checkout UI |
| **`form`** | **Hybrid** — Your page hosts layout & order summary; Stripe renders the pre-built payment form | **Medium** — Full control over surrounding page/summary plus Stripe `appearance` theming | `CheckoutFormProvider` + `CheckoutForm` | Keep your own order summary and branding without wiring individual input elements or submit handlers |
| **`elements`** *(Final Checkout Page)* | **Your website** (custom payment page using Stripe Elements for card/wallet inputs) | **High** — Complete control over layout, styling, custom Pay button, and unified multi-provider switchers (**Bakong KHQR + Stripe** together) | `CheckoutElementsProvider` + `PaymentElement` + `useCheckoutElements` | Production custom payment pages that match your design system and combine local Cambodian methods (Bakong KHQR) with Stripe |

#### Stripe Test Mode Cards

| Test Case | Card Number | Expiry / CVC | Expected Behavior |
|---|---|---|---|
| **Successful payment** | `4242 4242 4242 4242` | Any future date / any 3 digits | Redirects to `/payment/return`; verified webhook marks payment & order `PAID` |
| **Declined card** | `4000 0000 0000 0002` | Any future date / any 3 digits | Shows friendly decline error inline; `payment_intent.payment_failed` marks `FAILED`; shopper can retry |
| **3D Secure authentication** | `4000 0027 6000 3184` | Any future date / any 3 digits | Prompts 3DS test authentication modal; completing triggers verified webhook → `PAID` |

---

### C. Payment Service API (`http://localhost:8000/docs`)

| Method & Endpoint | Auth | Purpose |
|---|---|---|
| `POST /api/payments` | IAM Bearer JWT | Create a payment (`BAKONG` or `STRIPE`) using the authoritative total from Order Service |
| `GET /api/payments/{id}` | IAM Bearer JWT | Return payment status (`PENDING` → `PAID`, `FAILED`, `EXPIRED`, `CANCELLED`); refreshes Bakong & syncs Order Service |
| `GET /api/payments/{id}/qr` | IAM Bearer JWT | Return the scannable KHQR image (`image/png`) |
| `POST /api/payments/webhooks/stripe` | `Stripe-Signature` *(no JWT)* | Verify Stripe webhook signature, update PostgreSQL payment status & mark Order Service `PAID` |
| `POST /api/payments/{id}/cancel` | IAM Bearer JWT | Cancel a `PENDING` payment attempt for clean retries |
| `GET /api/payments` | Public | List stored payment history (`?order_id=`, `?method=`, `?status=`) |
| `GET /api/stripe/config` | Public | Return Stripe publishable key (`pk_test_...`) & supported UI modes |
| `GET /api/stripe/sessions/{session_id}/status` | Public | Check webhook-confirmed status on `/payment/return` |
| `POST /api/stripe/checkout-sessions` | Public | Create standalone Stripe session for the 4-mode comparison page |
| `POST /api/bakong/khqr` | Public | Generate standalone Dynamic KHQR & store in PostgreSQL |
| `GET /api/bakong/khqr/{md5}/image` | Public | Render KHQR PNG by 32-char MD5 |
| `POST /api/bakong/khqr/decode` | Public | Decode TLV fields & verify CRC-16 checksum |
| `GET /api/bakong/quota` | Public | Check daily Bakong Open API usage (100 req/day) |
| `GET /health` | Public | Service health check |

---

### D. Full End-to-End Flow

#### Summary Table

| Step | Customer Action | System Behavior |
|---|---|---|
| 1 | Logs in (`/login`) | IAM Service (`:9000`) authenticates via OAuth2 PKCE and returns an RS256 access token + rotating refresh token |
| 2 | Browses & adds products (`/`, `/products/[id]`) | Storefront loads live skincare products & prices from Product Service (`:8082`) |
| 3 | Places the order (`/cart`) | Loads profile from Customer Service (`:8084`) and creates a `PENDING` order in Order Service (`:9292`) with locked total |
| 4 | Opens checkout (`/checkout/[orderId]`) | Displays verified order summary, Bakong KHQR option, and Stripe payment methods (`elements` default + all 4 modes) |
| 5 | Chooses a method & pays | `POST /api/payments` verifies IAM JWT, reads order total from Order Service, and creates Dynamic KHQR or Stripe Checkout Session |
| 6 | Waits for confirmation | Bakong polls `GET /api/payments/{id}` (verifying receiver, currency & amount); Stripe waits for verified `POST /api/payments/webhooks/stripe` |
| 7 | Views paid order (`/orders`) | FastAPI calls `PATCH /api/orders/{orderId}/pay`; order updates to `Paid` and duplicate payments are blocked (`409`) |

---

#### End-to-End Sequence Diagram

```mermaid
sequenceDiagram
    autonumber
    actor Customer
    participant Web as Next.js Storefront (:3000)
    participant IAM as Spring IAM (:9000)
    participant Prod as Spring Product (:8082)
    participant Cust as Spring Customer (:8084)
    participant Ord as Spring Order (:9292)
    participant Pay as FastAPI Payment (:8000)
    participant PG as PostgreSQL (:5433)
    participant Ext as Bakong API / Stripe

    Note over Customer,IAM: Step 1 — Sign In (OAuth2 PKCE + Rotating Refresh Token)
    Customer->>Web: Click Sign In (/login)
    Web->>IAM: Redirect /oauth2/authorize (PKCE code_challenge)
    Customer->>IAM: Enter credentials & approve
    IAM-->>Web: Redirect /auth/callback?code=...
    Web->>IAM: POST /oauth2/token (code + code_verifier + client_secret)
    IAM-->>Web: RS256 access_token (15m) + refresh_token (24h)
    Web->>IAM: GET /api/me
    Web->>Cust: GET/POST /api/customers (load or provision profile)

    Note over Customer,Prod: Step 2 — Browse Products & Add to Cart
    Customer->>Web: Open Shop (/) & Product Detail (/products/[id])
    Web->>Prod: GET /api/products (MongoDB istad_business)
    Prod-->>Web: Live products, prices, stock & details
    Customer->>Web: Add items to cart

    Note over Customer,Ord: Step 3 — Place Order
    Customer->>Web: Review Cart & Delivery Address (/cart)
    Web->>Ord: POST /api/orders (Bearer JWT, customerId, items)
    Ord-->>Web: 201 Created (orderId, total, status=PENDING in MongoDB istad_order)

    Note over Customer,Ext: Step 4 & 5 — Checkout & Start Payment (/checkout/[orderId])
    Web->>Ord: GET /api/orders/{orderId} (load verified order summary)
    Customer->>Web: Choose Bakong KHQR or Stripe (elements/form/embedded_page/hosted_page)
    Web->>Pay: POST /api/payments (Bearer JWT, order_id, method — NO amount sent!)
    Pay->>IAM: Verify RS256 JWT via GET /oauth2/jwks
    Pay->>Ord: GET /api/orders/{orderId} (read authoritative total & check not PAID)
    alt Order already PAID
        Pay-->>Web: 409 Conflict (blocks double payment)
    else Method = BAKONG
        Pay->>Pay: Build Dynamic KHQR from scratch (TLV + CRC-16 + MD5 + PNG)
        Pay->>PG: Save PENDING payment record
        Pay-->>Web: 201 Created (payment_id, khqr_string, qr_image_base64, expires_at)
    else Method = STRIPE
        Pay->>Ext: Create Checkout Session (ui_mode + authoritative total)
        Ext-->>Pay: session_id + client_secret (or checkout_url)
        Pay->>PG: Save PENDING payment record
        Pay-->>Web: 201 Created (payment_id, session_id, client_secret / checkout_url)
    end

    Note over Customer,Ext: Step 6 & 7 — Payment Confirmation & Order Sync
    alt Bakong KHQR Confirmation
        Customer->>Ext: Scan KHQR with ABA / ACLEDA / Bakong / Wing & pay
        Web->>Pay: Poll GET /api/payments/{id}?refresh=true (respecting 100/day quota)
        Pay->>Ext: POST /v1/check_transaction_by_md5 (auto-renews token on 401 once)
        Ext-->>Pay: Transaction details (toAccountId, currency, amount, hash)
        Pay->>Pay: Verify receiver account + currency + exact amount match DB
        Pay->>PG: Update payment status = PAID + transaction_ref
        Pay->>Ord: PATCH /api/orders/{orderId}/pay (mark order PAID)
        Pay-->>Web: status = PAID, order_synced = true
    else Stripe Webhook Confirmation
        Customer->>Ext: Submit card (PaymentElement / CheckoutForm / Embedded / Hosted)
        Ext-->>Web: Redirect /payment/return?session_id=cs_... (stays PENDING until webhook!)
        Ext->>Pay: POST /api/payments/webhooks/stripe (Stripe-Signature HMAC, no JWT)
        Pay->>Pay: Verify HMAC signature over raw request body
        Pay->>PG: Update payment status = PAID (or FAILED / EXPIRED)
        Pay->>Ord: PATCH /api/orders/{orderId}/pay (mark order PAID)
        Web->>Pay: Poll GET /api/stripe/sessions/{session_id}/status & GET /api/payments/{id}
        Pay-->>Web: webhook_confirmed = true, status = PAID
    end

    Customer->>Web: View Paid Receipt & Order History (/orders)
```

---

#### Step-by-Step Walkthrough

1. **Sign In & Automatic Token Refresh (`/login` → `/auth/callback`)**
   - The browser generates a PKCE `code_verifier` / `code_challenge` and redirects to Spring Boot **IAM (`:9000/oauth2/authorize`)**.
   - On callback, Next.js BFF (`POST /api/auth/exchange`) exchanges the code server-side using the confidential client secret (`ecommerce-web`), returning a 15-minute RS256 `accessToken` and 24-hour rotating `refreshToken`.
   - Whenever a token is within 30 seconds of expiry or any API returns `401`, [`lib/session-manager.ts`](./stripandbakong/lib/session-manager.ts) runs a single-flight `POST /api/auth/refresh` and retries the request automatically without interrupting checkout.

2. **Browse Products & Add to Cart (`/` → `/products/[productId]`)**
   - Next.js BFF (`GET /api/products`, `GET /api/products/[productId]`) queries Spring Boot **Product Service (`:8082`)** backed by MongoDB `istad_business.products`, enriching each item with its product photography in `public/products/`.
   - Shoppers filter by category (`All`, `Testing`, `Sunscreen`, `Body Care`), search by name or SKU, view stock & highlights, and add items (including the **`$0.01`** *Daily Sunscreen Mini Sachet (KHQR Test)* for live bank-app demos) to the cart.

3. **Cart, Customer Profile & Place Order (`/cart`)**
   - Loads the authenticated shopper's contact details from Spring Boot **Customer Service (`:8084`)** (MongoDB `istad_customer.customers`), automatically provisioning a profile on first login if needed.
   - Clicking **Place Order & Checkout** calls `POST /api/orders` → Spring Boot **Order Service (`:9292`)**, persisting a `PENDING` order and its authoritative total in MongoDB `istad_order.orders`.

4. **Custom Payment Page (`/checkout/[orderId]`)**
   - Loads the authoritative order directly from Order Service (`GET /api/orders/{orderId}`) and displays the order summary, customer shipping details, and unified payment selector:
     - **Bakong KHQR:** Choose `USD` or `KHR`; renders the KHQR standee with live 5-minute countdown timer, QR image, and manual/auto status check.
     - **Stripe:** Defaults to **`elements`** (`PaymentElement` styled to match the storefront) with instant switching to **`form`** (`CheckoutForm`), **`embedded_page`** (`EmbeddedCheckout`), or **`hosted_page`** (redirect).

5. **Create Payment Without Trusting Client Prices (`POST /api/payments`)**
   - The frontend sends **only** `order_id`, `method` (`BAKONG` or `STRIPE`), and display options (`currency` / `ui_mode`) — **never an amount**.
   - FastAPI verifies the IAM Bearer JWT via `/oauth2/jwks`, reads the real total from Order Service (`GET :9292/api/orders/{orderId}`), verifies the order is not already `PAID` (otherwise returns `409 Conflict`), creates either the from-scratch Dynamic KHQR or Stripe Checkout Session, and stores a `PENDING` row in PostgreSQL `payment_service.payments`.

6. **Confirmation (Bakong API Verification & Stripe Webhooks)**
   - **Bakong KHQR:** `GET /api/payments/{id}?refresh=true` polls Bakong `/v1/check_transaction_by_md5` (respecting the cooldown interval and 100 req/day quota, and auto-renewing the Bakong token once on `401`). Only when **receiver account**, **currency**, and **exact amount** all match the stored payment does FastAPI mark PostgreSQL `PAID`.
   - **Stripe:** Returning to `/payment/return` only polls server state — it **never** marks an order paid. Payment transitions to `PAID`, `FAILED`, or `EXPIRED` exclusively when Stripe delivers a `Stripe-Signature`-verified webhook to `POST /api/payments/webhooks/stripe`.

7. **Order Sync, Paid Receipt & Error/Retry Handling (`/orders`)**
   - Once confirmed, FastAPI updates Spring Boot Order Service (`PATCH :9292/api/orders/{orderId}/pay`) so the order status becomes **`PAID`** in MongoDB `istad_order.orders`.
   - The customer sees the confirmed receipt and can review all orders + PostgreSQL payment records on `/orders`.

#### Payment Status Lifecycle & Double-Payment Protection

```mermaid
stateDiagram-v2
    [*] --> PENDING : POST /api/payments (JWT verified, total from Order Service)
    PENDING --> PAID : Bakong MD5 verified (account + currency + amount) OR Stripe HMAC webhook
    PENDING --> FAILED : Stripe payment_intent.payment_failed
    PENDING --> EXPIRED : QR countdown or Stripe session expired
    PENDING --> CANCELLED : Customer clicks New QR or cancels (POST /api/payments/{id}/cancel)
    FAILED --> PENDING : Customer retries with new attempt
    EXPIRED --> PENDING : Customer generates new QR or Stripe session
    CANCELLED --> PENDING : Customer starts new payment attempt
    PAID --> [*] : Order marked PAID - further POST /api/payments returns 409 Conflict
```

---

## Project Structure

```text
.
├── README.md                          # Project overview, specs, setup & examples (this file)
├── payment-service/                   # FastAPI Payment Service (:8000) + PostgreSQL (:5433)
│   ├── app/
│   │   ├── main.py                    # FastAPI app, Swagger UX tags, /health, GET /api/payments
│   │   ├── auth.py                    # RS256 JWT verification via IAM JWKS
│   │   ├── config.py                  # pydantic-settings env config
│   │   ├── database.py                # SQLAlchemy async/sync PostgreSQL session
│   │   ├── models/payment.py          # Payment table schema & enums
│   │   ├── schemas/                   # Pydantic v2 models (unified, bakong, stripe, payment)
│   │   ├── clients/                   # Isolated clients (bakong_client, stripe_client, order_client)
│   │   ├── services/                  # khqr_builder (TLV/CRC-16/MD5), payment_service, stripe_service
│   │   └── routers/                   # api_payments.py, stripe.py, bakong.py
│   ├── tests/                         # 23 pytest unit & integration tests
│   ├── docker-compose.yml
│   ├── Dockerfile
│   ├── requirements.txt
│   └── .env.example
└── stripandbakong/                    # Next.js 16 Storefront (:3000)
    ├── app/
    │   ├── page.tsx                   # Product catalog, search & dynamic category filters
    │   ├── products/[productId]/      # Product detail page
    │   ├── cart/                      # Cart, Customer profile & Place Order
    │   ├── checkout/[orderId]/        # Custom payment page (Bakong KHQR + 4 Stripe UI modes)
    │   ├── payment/return/            # Webhook-verified Stripe return page
    │   ├── orders/                    # Order & Payment history
    │   ├── stripe-modes/              # Interactive 4-mode Stripe comparison page
    │   ├── login/ & auth/callback/    # IAM OAuth2 PKCE login + callback
    │   └── api/                       # Next.js BFF API routes (auth, products, orders, payments)
    ├── components/                    # Navbar, BakongPaymentPanel, Stripe{Elements,Form,Embedded,Hosted}Panel
    ├── lib/                           # api.ts, session-manager.ts, friendly-messages.ts, store.tsx, products.ts
    ├── public/products/               # Skincare product images
    └── .env.example
```

---

## Setup & Running

### 1. Environment Variables

**FastAPI Payment Service (`payment-service/.env`):**
```bash
cd payment-service
cp .env.example .env
```
Configure `BAKONG_TOKEN`, `BAKONG_EMAIL`, `BAKONG_DEFAULT_ACCOUNT_ID`, `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY`, and `STRIPE_WEBHOOK_SECRET` in `payment-service/.env`.

**Next.js Storefront (`stripandbakong/.env.local`):**
```bash
cd stripandbakong
cp .env.example .env.local
npm install
```

### 2. Start Services Step by Step

1. **Infrastructure Databases (Docker):**
   ```bash
   docker start ite-postgres mongodb consul-server
   ```
2. **Spring Boot Microservices** *(start IAM first and wait until ready)*:
   - **IAM Service (`:9000`)**
   - **Product / Business Service (`:8082`)**
   - **Customer Service (`:8084`)**
   - **Order Service (`:9292`)**
3. **FastAPI Payment Service + PostgreSQL (`:8000`):**
   ```bash
   cd payment-service
   docker compose up --build
   ```
4. **Stripe Webhook Forwarding (Stripe CLI):**
   ```bash
   stripe listen \
     --events checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed,checkout.session.expired,payment_intent.succeeded,payment_intent.payment_failed,payment_intent.canceled \
     --forward-to http://localhost:8000/api/payments/webhooks/stripe
   ```
   *(Paste the printed `whsec_...` into `payment-service/.env` → `STRIPE_WEBHOOK_SECRET` and run `docker compose restart api`.)*
5. **Next.js Storefront (`:3000`):**
   ```bash
   cd stripandbakong
   npm run dev
   ```

**Service URLs:**
- Storefront: `http://localhost:3000`
- Payment API Swagger UI: `http://localhost:8000/docs`
- IAM Console: `http://localhost:9000`

---

## Example Requests

### 1. Create a Bakong KHQR Payment (Section C — JWT Required, Total Read From Order Service)
```bash
curl -X POST http://localhost:8000/api/payments \
  -H "Authorization: Bearer <IAM_ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "order_id": "<ORDER_UUID>",
    "method": "BAKONG",
    "currency": "USD"
  }'
```

### 2. Create a Stripe Payment (`elements`, `form`, `embedded_page`, or `hosted_page`)
```bash
curl -X POST http://localhost:8000/api/payments \
  -H "Authorization: Bearer <IAM_ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "order_id": "<ORDER_UUID>",
    "method": "STRIPE",
    "ui_mode": "elements",
    "customer_email": "customer@example.com"
  }'
```

### 3. Check Payment Status & Download KHQR PNG
```bash
# Check status (polls Bakong if pending & marks Order Service PAID when verified)
curl -H "Authorization: Bearer <IAM_ACCESS_TOKEN>" \
  "http://localhost:8000/api/payments/<PAYMENT_UUID>?refresh=true"

# Download KHQR PNG image
curl -H "Authorization: Bearer <IAM_ACCESS_TOKEN>" \
  "http://localhost:8000/api/payments/<PAYMENT_UUID>/qr" -o khqr.png
```

### 4. Standalone KHQR Generation, Local CRC-16 Decode & Batch Pending Sync
```bash
# Generate a payable $0.01 Dynamic KHQR
curl -X POST http://localhost:8000/api/bakong/khqr \
  -H "Content-Type: application/json" \
  -d '{
    "order_id": "ORD-TEST-001",
    "amount": "0.01",
    "currency": "USD",
    "bill_number": "INV-001",
    "expires_in_minutes": 15
  }'

# Decode TLV & validate CRC-16 checksum
curl -X POST http://localhost:8000/api/bakong/khqr/decode \
  -H "Content-Type: application/json" \
  -d '{"qr": "<KHQR_STRING>"}'

# Sync up to 50 pending Bakong payments in 1 API request
curl -X POST http://localhost:8000/api/bakong/transactions/pending/sync

# Check daily Bakong quota (100 req/day) & list stored payments
curl http://localhost:8000/api/bakong/quota
curl "http://localhost:8000/api/payments?method=bakong_khqr"
```

---

## Databases

| Data | Engine | Host : Port | Database |
|---|---|---|---|
| **Payments** | PostgreSQL (`payment-service-db`) | `localhost:5433` | `payment_service` |
| **Orders** | MongoDB (`mongodb`) | `localhost:2026` | `istad_order` |
| **Products & Businesses** | MongoDB (`mongodb`) | `localhost:2026` | `istad_business` |
| **Customers** | MongoDB (`mongodb`) | `localhost:2026` | `istad_customer` |
| **IAM Users, Roles & OAuth2** | PostgreSQL (`ite-postgres`) | `localhost:9543` | `db_oauth2` |

---

## Verification & Tests

```bash
# FastAPI Payment Service (23 unit & integration tests)
cd payment-service && .venv/bin/python -m pytest -v

# Next.js Storefront (TypeScript + ESLint)
cd stripandbakong && npx tsc --noEmit && npm run lint
```
