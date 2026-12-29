# KhmerPay Payment API (FastAPI + Bakong KHQR + Stripe)

A production-structured **FastAPI Payment Service** backed by **PostgreSQL** that integrates **Bakong KHQR** (built from scratch), **Stripe Checkout** (all 4 UI modes + HMAC-verified webhooks), and our **Spring Boot Microservices** (**IAM** `:9000` & **Order Service** `:9292`).

---

## Architecture Overview

```text
Next.js Storefront (:3000)
 ├──► Spring IAM Service (:9000)        OAuth2 + PKCE login → RS256 JWT + Refresh Token
 ├──► Spring Product Service (:8082)    Skincare product catalog & prices (MongoDB)
 ├──► Spring Customer Service (:8084)   Customer profile for checkout (MongoDB)
 ├──► Spring Order Service (:9292)      Creates PENDING orders & holds authoritative total (MongoDB)
 └──► FastAPI Payment Service (:8000)   PostgreSQL (:5433) + Bakong KHQR + Stripe
        ├──► IAM (:9000/oauth2/jwks)              Verifies RS256 JWT signature, issuer, audience & expiry
        ├──► Order (GET :9292/api/orders/{id})    Reads authoritative order total (never trusts browser)
        ├──► NBC Bakong Open API                  All 10 endpoints, 401 auto-renew, 100 req/day quota guard
        ├──► Stripe API & Webhooks                elements / form / embedded_page / hosted_page + HMAC check
        └──► Order (PATCH :9292/api/orders/{id}/pay)  Marks order PAID upon verified payment confirmation
```

---

## Key Features

### Part 1 — Bakong KHQR Integration
- **From-Scratch KHQR Builder (`app/services/khqr_builder.py`):** Hand-written EMVCo **TLV** encoder/decoder, **CRC-16/CCITT-FALSE** (`0x1021`, init `0xFFFF`), and **MD5** digest with zero third-party KHQR libraries.
- **Payable Dynamic KHQR:** Encodes receiver Bakong account (Tag `29`/`30`), exact amount (Tag `54`), currency (Tag `53`: `840` USD / `116` KHR), bill number (Tag `62`), and creation/expiry timestamps (Tag `99`), plus scannable PNG generation via `qrcode[pil]`.
- **All 10 NBC Bakong Open APIs (`app/clients/bakong_client.py`):** Async `httpx.AsyncClient` with timeout, Bearer token injection, concurrency-safe **401 token auto-renewal + single retry** (`/v1/renew_token`), Cambodia-day (UTC+7) **100 req/day quota counter**, per-payment poll cooldown, and batch pending sync via `/v1/check_transaction_by_md5_list`.
- **Strict Verification (`app/services/payment_service.py`):** Verifies receiver account (`toAccountId`), currency, and exact amount against the stored PostgreSQL record before marking any payment `PAID`.

### Part 2 — Stripe Integration (All 4 UI Modes & Verified Webhooks)
- **Isolated Stripe Client (`app/clients/stripe_client.py`):** Supports `hosted_page`, `embedded_page`, `form`, and `elements` using Stripe API `2026-03-25.dahlia`. Secret keys (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`) stay strictly server-side.
- **Webhook-Only Confirmation (`app/services/stripe_service.py`):** Verifies `Stripe-Signature` over the raw HTTP body. Returning to `/payment/return` never marks an order paid — only a verified webhook transitions PostgreSQL and Order Service to `PAID`.

### Part 3 — E-Commerce Microservices Integration
- **RS256 JWT Authentication (`app/auth.py`):** Validates IAM access tokens via JWKS (`GET /oauth2/jwks`), rejecting missing, expired, wrong-issuer, wrong-audience, or OIDC ID tokens.
- **Authoritative Order Total & Double-Payment Guard (`app/routers/api_payments.py`):** Reads the total directly from Spring Boot Order Service (`:9292`), blocks paying an already-paid order (`409 Conflict`), and allows clean retries after `FAILED`, `EXPIRED`, or `CANCELLED` attempts.
- **PostgreSQL Persistence (`app/models/payment.py`):** Stores `order_id`, `amount`, `currency`, `method`, `status`, `transaction_ref`, Bakong KHQR metadata, Stripe session/intent IDs, and timestamps.

---

## Project Structure

```text
payment-service/
├── app/
│   ├── main.py                  # FastAPI entrypoint, Swagger UX tags, CORS, /health, GET /api/payments
│   ├── auth.py                  # IAM RS256 JWKS JWT verification
│   ├── config.py                # pydantic-settings environment configuration
│   ├── database.py              # Async/sync SQLAlchemy engine & PostgreSQL session
│   ├── models/
│   │   └── payment.py           # PostgreSQL `payments` table & status/method enums
│   ├── schemas/
│   │   ├── payment.py           # Shared payment & error Pydantic v2 schemas
│   │   ├── unified.py           # Checkout payment request/response schemas (/api/payments/*)
│   │   ├── bakong.py            # Bakong KHQR & 10 Open API schemas
│   │   └── stripe.py            # Stripe Checkout Session, config & webhook schemas
│   ├── clients/
│   │   ├── bakong_client.py     # Isolated async Bakong client (10 APIs + 401 renew + quota)
│   │   ├── stripe_client.py     # Isolated Stripe SDK client (4 UI modes + HMAC verify)
│   │   └── order_client.py      # Spring Boot Order Service HTTP client (read total + mark PAID)
│   ├── services/
│   │   ├── khqr_builder.py      # From-scratch TLV, CRC-16, MD5 & QR PNG generator
│   │   ├── payment_service.py   # Bakong payment lifecycle, strict verification & batch sync
│   │   └── stripe_service.py    # Stripe checkout session & webhook state transitions
│   └── routers/
│       ├── api_payments.py      # Checkout Payments (/api/payments/*) & Stripe Webhook
│       ├── stripe.py            # Stripe Checkout Helpers (/api/stripe/*)
│       └── bakong.py            # Bakong KHQR Tools & Open API proxies (/api/bakong/*)
├── tests/
│   ├── test_khqr_builder.py
│   ├── test_bakong_client.py
│   ├── test_payment_service_and_api.py
│   ├── test_stripe.py
│   └── test_part3_unified_api.py
├── docker-compose.yml
├── Dockerfile
├── requirements.txt
├── pytest.ini
└── .env.example
```

---

## Setup & Running

### 1. Create `.env` from Template
```bash
cp .env.example .env
```

Fill in your credentials in `.env` (**never commit `.env` to GitHub**):
- **Bakong:** `BAKONG_BASE_URL` (`https://api-bakong.nbc.gov.kh`), `BAKONG_TOKEN`, `BAKONG_EMAIL`, `BAKONG_DEFAULT_ACCOUNT_ID`, `BAKONG_DEFAULT_MERCHANT_NAME`
- **Stripe:** `STRIPE_SECRET_KEY` (`sk_test_...`), `STRIPE_PUBLISHABLE_KEY` (`pk_test_...`), `STRIPE_WEBHOOK_SECRET` (`whsec_...`)
- **Microservices:** `IAM_ISSUER`, `IAM_JWKS_URL`, `IAM_TOKEN_URL`, `IAM_SERVICE_CLIENT_ID`, `IAM_SERVICE_CLIENT_SECRET`, `ORDER_SERVICE_BASE_URL`

### 2. Run with Docker Compose (Recommended)
```bash
docker compose up --build
```
- **API Base URL:** `http://localhost:8000`
- **Interactive Swagger Docs:** `http://localhost:8000/docs`
- **PostgreSQL:** `localhost:5433` (database `payment_service`, user `postgres`, password `postgres`)

### 3. Or Run Locally with Python `.venv`
```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```
*(Ensure PostgreSQL is running and `DATABASE_URL` in `.env` points to `localhost:5433`.)*

### 4. Forward Stripe Webhooks Locally (Stripe CLI)
```bash
stripe listen \
  --events checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed,checkout.session.expired,payment_intent.succeeded,payment_intent.payment_failed,payment_intent.canceled \
  --forward-to http://localhost:8000/api/payments/webhooks/stripe
```
Copy the printed `whsec_...` signing secret into `.env` (`STRIPE_WEBHOOK_SECRET`) and restart the API container (`docker compose restart api`).

---

## API Reference (`http://localhost:8000/docs`)

### Checkout Payments *(Main Storefront API — IAM JWT Required)*
| Method & Path | Summary |
|---|---|
| `POST /api/payments` | Start a payment (`BAKONG` or `STRIPE`) using the authoritative total from Order Service |
| `GET /api/payments/{payment_id}` | Check payment status (`PENDING`, `PAID`, `FAILED`, `EXPIRED`, `CANCELLED`); refreshes Bakong & syncs Order Service |
| `GET /api/payments/{payment_id}/qr` | Download scannable Bakong KHQR image (`image/png`) |
| `POST /api/payments/{payment_id}/cancel` | Cancel a `PENDING` payment attempt so the customer can try again |

### Stripe Checkout Helpers
| Method & Path | Summary |
|---|---|
| `GET /api/stripe/config` | Get public Stripe publishable key (`pk_test_...`) & supported UI modes (never exposes secret keys) |
| `GET /api/stripe/sessions/{session_id}/status` | Check webhook-confirmed payment status on `/payment/return` |
| `POST /api/stripe/checkout-sessions` | Create standalone Stripe Checkout Session (`elements`, `form`, `embedded_page`, `hosted_page`) |

### Payment History
| Method & Path | Summary |
|---|---|
| `GET /api/payments` | List stored PostgreSQL payment transactions (`?order_id=`, `?method=`, `?status=`, `?limit=`, `?offset=`) |

### Webhooks *(Server Only — Do Not Call From Frontend)*
| Method & Path | Summary |
|---|---|
| `POST /api/payments/webhooks/stripe` | Receive Stripe events, verify `Stripe-Signature` HMAC, mark payment & Order Service `PAID` |

### Bakong KHQR Tools
| Method & Path | Summary |
|---|---|
| `POST /api/bakong/khqr` | Generate standalone Dynamic KHQR and store payment in PostgreSQL |
| `GET /api/bakong/khqr/{md5}/image` | Get KHQR PNG image by 32-char MD5 |
| `POST /api/bakong/khqr/decode` | Decode TLV fields and verify CRC-16/CCITT-FALSE checksum |
| `GET /api/bakong/quota` | Check daily Bakong Open API request quota (100 req/day) |

### Bakong Open API *(Admin & Debug — All 10 NBC Endpoints)*
| # | NBC Bakong Open API | Service Endpoint |
|---|---|---|
| 1 | `POST /v1/renew_token` | `POST /api/bakong/token/renew` |
| 2 | `POST /v1/generate_deeplink_by_qr` | `POST /api/bakong/deeplink` |
| 3 | `POST /v1/check_transaction_by_md5` | `POST /api/bakong/transactions/md5` |
| 4 | `POST /v1/check_transaction_by_hash` | `POST /api/bakong/transactions/hash` |
| 5 | `POST /v1/check_transaction_by_short_hash` | `POST /api/bakong/transactions/short-hash` |
| 6 | `POST /v1/check_bakong_account` | `POST /api/bakong/account/check` |
| 7 | `POST /v1/check_transaction_by_instruction_ref` | `POST /api/bakong/transactions/instruction-ref` |
| 8 | `POST /v1/check_transaction_by_external_ref` | `POST /api/bakong/transactions/external-ref` |
| 9 | `POST /v1/check_transaction_by_md5_list` | `POST /api/bakong/transactions/md5-list` |
| 10 | `POST /v1/check_transaction_by_hash_list` | `POST /api/bakong/transactions/hash-list` |
| — | Batch sync all `PENDING` rows via `/v1/check_transaction_by_md5_list` | `POST /api/bakong/transactions/pending/sync` |

### System Health
| Method & Path | Summary |
|---|---|
| `GET /health` | Service liveness check |

---

## Example Requests

### 1. Start a Bakong KHQR Checkout Payment (JWT Required, Total From Order Service)
```bash
curl -X POST http://localhost:8000/api/payments \
  -H "Authorization: Bearer <IAM_ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "order_id": "<order-uuid-from-order-service>",
    "method": "BAKONG",
    "currency": "USD"
  }'
```

### 2. Start a Stripe Checkout Payment (`elements`, `form`, `embedded_page`, or `hosted_page`)
```bash
curl -X POST http://localhost:8000/api/payments \
  -H "Authorization: Bearer <IAM_ACCESS_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{
    "order_id": "<order-uuid-from-order-service>",
    "method": "STRIPE",
    "ui_mode": "elements",
    "customer_email": "customer@example.com"
  }'
```

### 3. Check Payment Status & Download KHQR PNG
```bash
# Check status (polls Bakong if pending & syncs Order Service when PAID)
curl -H "Authorization: Bearer <IAM_ACCESS_TOKEN>" \
  "http://localhost:8000/api/payments/<payment-uuid>?refresh=true"

# Download KHQR PNG image
curl -H "Authorization: Bearer <IAM_ACCESS_TOKEN>" \
  "http://localhost:8000/api/payments/<payment-uuid>/qr" -o khqr.png
```

### 4. Standalone Bakong KHQR, Decode & Batch Sync
```bash
# Generate standalone Dynamic KHQR ($0.01 USD)
curl -X POST http://localhost:8000/api/bakong/khqr \
  -H "Content-Type: application/json" \
  -d '{
    "order_id": "ORD-TEST-001",
    "amount": "0.01",
    "currency": "USD",
    "bill_number": "INV-001",
    "expires_in_minutes": 15
  }'

# Decode & verify KHQR CRC-16 checksum
curl -X POST http://localhost:8000/api/bakong/khqr/decode \
  -H "Content-Type: application/json" \
  -d '{"qr": "<khqr_string>"}'

# Sync all pending Bakong payments in 1 API call (conserves 100 req/day quota)
curl -X POST http://localhost:8000/api/bakong/transactions/pending/sync

# Check daily quota & list payment history
curl http://localhost:8000/api/bakong/quota
curl "http://localhost:8000/api/payments?method=bakong_khqr"
```

---

## Comparison of the 4 Stripe Checkout UI Modes

| UI Mode (`ui_mode`) | Who Hosts the Page | Customization Level | React Components (`@stripe/react-stripe-js`) | When to Use |
|---|---|---|---|---|
| **`hosted_page`** | **Stripe** (full redirect to `checkout.stripe.com`) | **Low** — logo, colors & basic branding via Stripe Dashboard | None (redirect to `checkout_url`) | Fastest launch with minimal frontend code when leaving your domain is acceptable |
| **`embedded_page`** | **Stripe inside your website** (full Stripe Checkout rendered in an iframe) | **Low–Medium** — Stripe owns the checkout layout inside your page frame | `EmbeddedCheckoutProvider` + `EmbeddedCheckout` | Keep shoppers on your domain with minimal frontend code while Stripe manages the full checkout UI |
| **`form`** | **Hybrid** — your website owns the page & order summary; Stripe renders the pre-built payment form | **Medium** — custom surrounding layout/summary plus Stripe `appearance` theming | `CheckoutFormProvider` + `CheckoutForm` | Keep your own order summary and page layout without wiring individual form fields or submit logic |
| **`elements`** | **Your website** (custom checkout page with Stripe Elements inputs) | **High** — full control over layout, custom Pay button, unified multi-provider selector (e.g., **Bakong KHQR + Stripe**), and full `appearance` styling | `CheckoutElementsProvider` + `PaymentElement` + `useCheckoutElements` | Production custom payment pages combining local Cambodian rails (Bakong KHQR) with Stripe in one cohesive UI |

### Stripe Test Mode Cards
| Scenario | Card Number | Expiry / CVC | Expected Behavior |
|---|---|---|---|
| **Successful card** | `4242 4242 4242 4242` | Any future date / any 3 digits | Redirects to `/payment/return`; verified webhook marks payment & order `PAID` |
| **Declined card** | `4000 0000 0000 0002` | Any future date / any 3 digits | Shows inline decline error; `payment_intent.payment_failed` marks `FAILED`; customer can retry |
| **3D Secure auth required** | `4000 0027 6000 3184` | Any future date / any 3 digits | Opens 3DS authentication modal; completing marks payment & order `PAID` via webhook |

---

## Databases Used Across the Platform

| Data | Database Engine | Host : Port | Database Name |
|---|---|---|---|
| **Payments** | PostgreSQL (`payment-service-db`) | `localhost:5433` | `payment_service` (`payments` table) |
| **Orders** | MongoDB (`mongodb`) | `localhost:2026` | `istad_order` (`orders` collection) |
| **Products & Businesses** | MongoDB (`mongodb`) | `localhost:2026` | `istad_business` (`products`, `businesses`) |
| **Customers** | MongoDB (`mongodb`) | `localhost:2026` | `istad_customer` (`customers`) |
| **IAM Users, Roles & OAuth2 Clients** | PostgreSQL (`ite-postgres`) | `localhost:9543` | `db_oauth2` |

---

## Running Tests

```bash
.venv/bin/python -m pytest -v
```
Runs **23 unit & integration tests** covering from-scratch KHQR TLV/CRC-16/MD5 generation & decoding, all 10 Bakong Open API client calls, 401 token auto-renewal with single retry, strict receiver/currency/amount verification, daily quota & MD5-list batching, all 4 Stripe UI modes, Stripe HMAC webhook verification, JWT enforcement, authoritative Order Service totals, double-payment prevention (`409`), and retry/expiry flows.
