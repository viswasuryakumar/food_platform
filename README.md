# CampusCrave

CampusCrave is a full-stack campus food ordering platform built around a production-minded microservice architecture. Customers can discover restaurants, create an order, complete a retry-safe payment, and follow authenticated status updates in real time. Restaurant administrators manage their own menus and advance orders through a controlled workflow.

![CampusCrave product preview](frontend/public/campuscrave-hero.jpg)

## Why this project stands out

- Six independently deployable backend services behind one API gateway
- Authenticated WebSocket updates with reconnect and backoff behavior
- Server-authoritative menu pricing to prevent client-side price tampering
- Idempotent payments and database constraints that prevent duplicate charges
- Explicit order state transitions with a complete status audit trail
- Role-based access control, Zod validation, security headers, and rate limiting
- Health and readiness checks for every deployed service
- Stripe test-mode checkout with server-side verification of every payment
- Live delivery map: road routing, weather-adjusted ETA, and courier positions over WebSockets
- Real restaurants imported from OpenStreetMap, with a geospatial "nearby" query
- 202 automated API and unit tests, plus a deployment-blocking CI workflow
- Responsive React interface with smart order drafting and an AI assistant
- Installable PWA with offline shell support and mobile safe-area navigation

## Architecture

```mermaid
flowchart LR
    UI[React + Vite] --> GW[API Gateway]
    GW --> US[User Service]
    GW --> RS[Restaurant Service]
    GW --> OS[Order Service]
    GW --> PS[Payment Service]
    GW --> NS[Notification Service]
    GW --> AI[AI Agent]
    OS --> NS
    PS --> OS
    US --> DB[(MongoDB)]
    RS --> DB
    OS --> DB
    PS --> DB
    NS -. WebSocket .-> UI
```

The gateway is the browser's only backend entry point. It verifies sessions, applies request limits, forwards HTTP traffic, and proxies WebSocket upgrades. Internal service mutations require a separate shared token.

## Live demo accounts

The landing page has one-click demo sign-in, so visitors don't need to register:

| Role | Email | Password |
| --- | --- | --- |
| Customer | `demo@campuscrave.app` | `CampusCrave2026!` |
| Restaurant admin | `admin.demo@campuscrave.app` | `CampusCrave2026!` |

Create or reset them with `npm run seed:demo` (also undoes any profile edits visitors made). The demo admin can see and advance every order, which is the point of the demo. Hide the panel with `VITE_DEMO_ENABLED=false` at build time.

## Product flow

1. Create an account or sign in.
2. Search restaurants by name or cuisine.
3. Select menu items or describe an order with Smart Order.
4. Review the server-calculated total and place the order.
5. Pay with Stripe (test mode) or the built-in simulated processor. Retries never charge twice.
6. Follow live status updates, watch the courier on the map, and review the order timeline.

Restaurant administrators have a separate dashboard for restaurant, menu, and order management.

## Technology

| Area | Stack |
| --- | --- |
| Frontend | React 19, Vite, Redux Toolkit, Tailwind CSS |
| API | Node.js, Express, API Gateway pattern |
| Data | MongoDB, Mongoose |
| Real time | WebSockets |
| Payments | Stripe (PaymentIntents, test mode) |
| Maps and data | Leaflet, OpenStreetMap, OSRM, Open-Meteo, TheMealDB, Open Food Facts |
| AI | FastAPI, LangChain, LangGraph, OpenRouter/OpenAI-compatible API |
| Quality | Jest, Supertest, ESLint, GitHub Actions |
| Delivery | Docker, Docker Compose, Nginx, Docker Hub |

## Local development

### Requirements

- Node.js 20+
- Python 3.12+
- MongoDB connection string

### Setup

```bash
git clone https://github.com/viswasuryakumar/food_platform.git
cd food_platform
copy .env.example .env
npm run setup
npm run dev
```

On macOS or Linux, use `cp .env.example .env` instead of `copy`.

The application runs at:

- Frontend: `http://localhost:5173`
- API gateway: `http://localhost:3000`
- Gateway health: `http://localhost:3000/health`
- Dependency readiness: `http://localhost:3000/health/services`

## Environment

Copy `.env.example` to `.env` and set `MONGO_URI`. The setup script generates strong values for blank `JWT_SECRET` and `INTERNAL_SERVICE_TOKEN` fields and writes the service-specific environment files.

To enable the AI assistant, set `OPENROUTER_API_KEY` and optionally change `OPENROUTER_MODEL`. The rest of the ordering flow works without an AI key.

### Stripe (optional)

Without Stripe keys the checkout uses a simulated processor. To use Stripe, add your **test** keys from the [Stripe dashboard](https://dashboard.stripe.com/test/apikeys) to `services/payment-service/.env` and restart:

```
STRIPE_SECRET_KEY=sk_test_...
STRIPE_PUBLISHABLE_KEY=pk_test_...
```

Pay with card `4242 4242 4242 4242`, any future expiry and any CVC. Card details go from the browser straight to Stripe. The payment service then fetches the PaymentIntent from Stripe and checks that it succeeded, belongs to the order and user, and matches the order total before marking the order paid. Live keys are refused.

## Real data and live tracking

Customers choose where they are ordering from (an address, a city, their device location, or by asking the AI assistant, e.g. "show restaurants in Austin, Texas"), and the restaurants page lists what is nearby, nearest first, 10 per page.

Restaurants are loaded **on demand**. The first time anyone browses an area, the restaurant service fetches every named restaurant, fast-food place and café within about 2.5 miles from OpenStreetMap in the background, while the page shows a loading notice and refreshes itself. That usually takes 10–60 seconds. Later searches there are served straight from MongoDB, and each area is refreshed after 30 days. Preloading the whole country isn't practical: the US alone has over a million listings, more than a free MongoDB tier holds, and the public Overpass API doesn't allow bulk downloads.

To preload an area ahead of a demo:

```bash
npm run import:osm -- --lat 41.88 --lng -87.63 --radius 3000 --limit 300
npm run import:osm -- --varied --limit 20      # a varied sample near campus
```

Set `AUTO_IMPORT_AREAS=false` in `services/restaurant-service/.env` to turn on-demand loading off. The importer is idempotent; running it again updates restaurants in place.

| What | Source | Real? |
| --- | --- | --- |
| Restaurant name, cuisine, address, coordinates, hours | OpenStreetMap (Overpass API) | Yes |
| Dishes and photos | TheMealDB, matched by cuisine | Sample dishes, not the restaurant's own menu |
| Prices | Generated per cuisine | No. No free source publishes menu prices |
| Delivery route and distance | OSRM (OpenStreetMap roads) | Yes |
| Weather adjustment to the ETA | Open-Meteo | Yes |
| Nutrition estimate per dish | Open Food Facts | Closest product match, shown as approximate |
| Courier position | Simulated along the real route | No. There is no driver app |

Routing, weather and nutrition are soft dependencies: if one is unreachable the order still goes through, with a straight-line route, an unadjusted ETA, or no nutrition data.

The courier's position is a pure function of the stored route and the clock. The order service pushes positions over the WebSocket, the browser animates between them, and a restarted service resumes in-flight deliveries from the same data.

Map data © OpenStreetMap contributors. Campus coordinates and drop-off points live in `frontend/src/lib/campus.js`.

Never commit `.env` files or real credentials.

## Testing

```bash
npm test
cd frontend
npm run lint
npm run build
```

The root test command runs all five Node service suites. CI runs those suites independently, lints and builds the frontend, and smoke-tests the gateway before deployment is allowed.

## Deployment

### Free: one container on Hugging Face Spaces

`deploy/huggingface/Dockerfile` packages the whole platform into one image: all six services and the AI agent run as separate processes under a small supervisor (`deploy/start.js`) that restarts any that crash, and the gateway also serves the built frontend, so the app has one public URL. A free Hugging Face **Docker Space** (16 GB RAM, no credit card) runs it, with MongoDB Atlas's free tier as the database. The Space sleeps after 48 hours without visitors and wakes on the next visit.

One-time setup:

1. Create a Space at huggingface.co/new-space: SDK **Docker**, template **Blank**, hardware **CPU basic (free)**, visibility **Public**.
2. In the Space's **Settings → Variables and secrets**, add these secrets: `MONGO_URI`, `JWT_SECRET`, `INTERNAL_SERVICE_TOKEN`, `OPENROUTER_API_KEY` (optional: `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY`).
3. Create a Hugging Face access token with **write** permission.
4. In this GitHub repository's **Settings → Secrets and variables → Actions**, add `HF_TOKEN` (the token) and `HF_SPACE` (`<username>/<space-name>`).
5. Run **Actions → Deploy to Hugging Face Space → Run workflow**. After that, every push to `main` that passes CI deploys automatically.

To test the image locally: `docker build -f deploy/huggingface/Dockerfile -t campuscrave .` then `docker run -p 7860:7860 --env-file <file with the secrets above> campuscrave`, and open http://localhost:7860.

### Self-hosted: Docker Compose

The repository also includes per-service Docker images and a manual GitHub Actions workflow (`deploy.yml`) for a Docker Compose host such as a DigitalOcean droplet.

Required GitHub Actions secrets:

| Secret | Purpose |
| --- | --- |
| `DOCKER_USERNAME` | Docker Hub namespace |
| `DOCKER_TOKEN` | Docker Hub access token |
| `VITE_API_URL` | Public HTTPS URL of the API gateway |
| `DROPLET_HOST` | Deployment server hostname or IP |
| `DROPLET_USER` | SSH user |
| `DROPLET_SSH_KEY` | Private deployment key |

The server also needs a root `.env` containing `DOCKER_USERNAME` and service `.env` files generated from production values. A push to `main` runs CI, publishes only changed images, then updates the Compose deployment.

For a public portfolio deployment, place a TLS reverse proxy in front of ports `5173` and `3000`, use a dedicated least-privilege MongoDB user, restrict inbound service ports, and configure `CORS_ORIGIN` to the exact frontend URL.

## Team

Team 4 — Mitochondria

- Viswa Surya Kumar Suvvada
- Girith Choudary
- Anil Kumar Bandaru
- Harsha Vardhan Badithaboina
- Sanjushree Golla

## License

This repository currently uses the ISC license declared in `package.json`.
