<div align="center">

# 🧾 SplitRoom

**An offline-first, chat-speed group expense ledger built for real trips and flaky mobile networks.**

[![Live Demo](https://img.shields.io/badge/Live_Demo-splitroomapp.vercel.app-0f172a?style=for-the-badge&logo=vercel)](https://splitroomapp.vercel.app)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React_+_Vite_8-PWA-61DAFB?style=for-the-badge&logo=react&logoColor=0f172a)](https://vite.dev/)
[![Express 5](https://img.shields.io/badge/Express_5-Serverless_API-000000?style=for-the-badge&logo=express&logoColor=white)](https://expressjs.com/)
[![PostgreSQL](https://img.shields.io/badge/Neon-PostgreSQL-00E599?style=for-the-badge&logo=postgresql&logoColor=0f172a)](https://neon.tech/)
[![Tests](https://img.shields.io/badge/Vitest-54%2F54_Passing-6E9F18?style=for-the-badge&logo=vitest&logoColor=white)](#automated-test-coverage)
[![License: MIT](https://img.shields.io/badge/License-MIT-f59e0b?style=for-the-badge)](./LICENSE)

[Try Live App](https://splitroomapp.vercel.app) · [Explore Demo Room (`GOA26X`)](https://splitroomapp.vercel.app) · [Architecture](#system-architecture) · [Security Model](#security--data-integrity) · [Local Setup](#local-development)

</div>

---

<p align="center">
  <img src="docs/screenshots/settlement-modal.png" alt="Minimum-Transfer Settlement Modal and PDF Export" width="48%" />
  <img src="docs/screenshots/mobile-offline.png" alt="Offline-First Mobile PWA Mode" width="48%" />
</p>

<p align="center">
  <img src="docs/screenshots/room-workspace.png" alt="SplitRoom Chat-Speed Expense Ledger and Settlement View" width="100%" />
</p>

> **Instant Demo (No Signup Required):** Open **[splitroomapp.vercel.app](https://splitroomapp.vercel.app)** and click **"Explore demo room (GOA26X)"** to test natural-language parsing, live ledger recalculation, offline simulation, and PDF settlement exports immediately.

---

## 🎯 The Problem

Splitting expenses on a group trip breaks down for three practical reasons:

1. **Account fatigue kills adoption:** Traditional splitters force every friend on the trip to download an app, register an account, verify emails, and accept invites before a single bill can be logged.
2. **Forms are too slow on the move:** Nobody wants to fill six dropdowns at a petrol pump or highway dhaba—so expenses get dumped into WhatsApp as messy text messages and reconciled days later.
3. **Trips happen offline:** Highways, hills, and remote stays have patchy mobile data. Standard cloud-only apps either freeze, lose entries, or create duplicate bills when the user taps "Save" twice on a weak connection.

**SplitRoom** solves this by treating the expense ledger like a group chat: type **`Sai paid 800 petrol -Priya`**, review the generated split card, and confirm—even in Offline Mode.

---

## ⚡ How SplitRoom Differs from Traditional Splitters

| Capability | Typical Expense Apps | SplitRoom |
| :--- | :--- | :--- |
| **Joining a Trip** | Mandatory signup & password for every member | **6-character room code + 1-tap profile claim** (only the Host needs an account for cloud trip management) |
| **Adding Expenses** | Multi-field forms & manual checkboxes | **Natural-language chat parser** (`450 dinner`, `800 fuel -Kiran`, `Kiran gave 2000 to Aarav`) with live draft review |
| **Poor Connectivity** | Fails or duplicates requests on retry | **Offline-first PWA** with Workbox caching, local Outbox queue, and `clientUuid` idempotency deduplication |
| **Switched Browser / Lost Device** | Requires password reset flows | **Returning-user auto-resume** on the same browser + **Host 1-click Claim Reset** with instant JWT revocation |
| **Settlement Clarity** | Long web of pairwise debts | **Minimum-transfer settlement engine** + one-click printable **PDF ledger export** |

---

## ✨ Core Features

* **💬 Chat-Speed Natural-Language Parsing:** Converts plain messages into structured expense drafts—supporting default equal splits, member exclusions (`-Priya`), payer overrides, direct transfers (`Kiran gave 2000 to Aarav`), and plain chat notes.
* **📴 True Offline-First PWA:** Pre-caches the entire app shell via `vite-plugin-pwa` (Workbox). Once a room has been opened online, members can close the browser, enable Airplane Mode, log expenses into a persistent Outbox, and automatically flush changes with zero duplicates when signal returns.
* **👻 Ghost Members & Controlled Re-Entry:** Hosts can pre-add friends by name before anyone joins. Friends claim their slot with one tap on first visit, auto-resume on subsequent visits, and can be safely reset by the Host (`claimVersion` invalidation) if they switch phones or browsers.
* **🧮 Exact Split Conservation & Minimum Settlements:** Prevents floating-point penny drift during uneven splits (e.g., splitting ₹800 across 3 people distributes remainders deterministically) and minimizes the total number of settlement transfers needed to clear the group.
* **🛡️ Duplicate Guard & Optimistic Concurrency:** Warns users before recording suspiciously similar recent bills and rejects stale concurrent edits with `409 Conflict` version checks so two friends editing the same bill never silently overwrite each other.
* **🔒 Room Locking & PDF Export:** Hosts can lock a trip when it ends—blocking new expenses and joins while still permitting final settlement payments and full PDF report downloads.

---

## 🏗️ System Architecture

SplitRoom is structured as a **TypeScript Monorepo** (`/client`, `/server`, `/shared`) deployed on zero-cost, scale-to-zero serverless infrastructure with a same-origin API proxy to eliminate cross-origin preflight latency and mobile ISP routing friction.

```mermaid
flowchart LR
    subgraph Client ["Client — React 19 + Vite 8 PWA"]
        UI["Chat Parser & Ledger UI"]
        SW["Workbox Service Worker (App Shell Cache)"]
        LS["localStorage Snapshot + Offline Outbox"]
        UI <--> LS
        UI <--> SW
    end

    subgraph Edge ["Vercel Edge Network (splitroomapp.vercel.app)"]
        Proxy["Same-Origin Rewrite (/api/* -> API)"]
    end

    subgraph API ["Vercel Serverless Functions (Express 5 + Zod)"]
        Auth["Dual JWT Auth (Host Bearer + X-Room-Token)"]
        Logic["ACID Service Layer & Concurrency Guards"]
        Auth --> Logic
    end

    subgraph DB ["Neon Serverless PostgreSQL"]
        PG[("Normalized Relational Schema")]
    end

    UI -- "HTTPS /api/*" --> Proxy
    Proxy -- "Forwarded Request" --> Auth
    Logic -- "Parameterized SQL (pg)" --> PG
```

### Engineering Trade-Offs (Intentional Design Decisions)

* **Scale-to-Zero over Keep-Alive Hacks:** Rather than using artificial external cron pingers (which waste database compute and mask infrastructure behavior), the backend runs on Vercel Fluid Compute with Neon auto-suspend. The client absorbs cold starts and network drops transparently through local snapshots and an idempotent Outbox.
* **In-Memory Rate Limiting:** `express-rate-limit` protects auth and mutation routes per serverless instance. In a high-traffic multi-region production deployment, swapping the store to a distributed Redis backend (e.g., Upstash) requires a single middleware configuration change.
* **Client-Side Quarantine Recovery:** If `localStorage` JSON is ever corrupted by a browser crash, `storage.ts` automatically quarantines the corrupt key instead of crashing the React tree and falls back cleanly.

---

## 🛠️ Tech Stack & Why Each Tool Was Chosen

| Layer | Technology | Purpose in SplitRoom |
| :--- | :--- | :--- |
| **Monorepo & Types** | **TypeScript 5.9** (`/shared`) | Single source of truth for Room, Participant, Expense, and Settlement contracts shared across frontend and backend. |
| **Frontend & PWA** | **React, Vite 8, `vite-plugin-pwa` (Workbox)** | Fast responsive UI with automatic Service Worker precaching so closed tabs reopen cleanly in Airplane Mode. |
| **Backend API** | **Node.js, Express 5, Zod** | Clean REST API with strict runtime schema validation for request params, payloads, and environment config (`env.ts`). |
| **Database** | **Neon Serverless PostgreSQL (`pg`)** | ACID transactions, foreign-key integrity, parameterized queries, and zero-cost auto-scaling storage. |
| **Security & Auth** | **JWT, `bcryptjs`, Helmet, CORS, Rate Limiting** | Dual-token authorization (Host accounts vs. room-scoped guest tokens), hardened HTTP headers, and brute-force protection. |
| **Testing** | **Vitest, Supertest** | End-to-end API security & database integration tests alongside deterministic unit tests for parsing, math, and storage. |
| **Deployment** | **Vercel (Frontend + Serverless Express)** | Automated GitHub CI/CD with same-origin `/api` proxy rewrites and ~1–2s serverless cold starts. |

---

## 🔐 Security & Data Integrity

Every critical security control is verified by automated integration tests against PostgreSQL:

* **Dual-Token RBAC & Room Isolation:** Host endpoints enforce signed `Bearer` JWTs; room endpoints enforce room-scoped `X-Room-Token` JWTs and block cross-room IDOR attempts (`403 Forbidden`) on edits, deletes, and reads.
* **Atomic Ghost Claims & Instant Revocation:** Claiming an already-claimed or host profile is rejected atomically (`409 Conflict`). When a Host triggers **Reset Claim**, the server increments `claimVersion`, immediately invalidating the previous device's JWT (`403`) on its next request.
* **Idempotent Offline Sync:** Every expense and note carries a client-generated `clientUuid`. Replaying an offline Outbox request after a dropped connection deduplicates cleanly at the database layer without inserting duplicate rows.
* **Server-Enforced Conservation & Permissions:** The API independently validates that split amounts sum to the exact expense total (`400 Bad Request` on mismatch), binds chat note authors strictly to the verified token participant (never trusting client-supplied author IDs), and restricts expense deletion to the room host, creator, or payer.
* **Hardened Transport & Storage:** Parameterized SQL queries throughout, `helmet()` + `vercel.json` security headers, 64 KB JSON body limits, and strict origin CORS.

---

## 🧪 Automated Test Coverage

The monorepo includes **54 automated tests** (33 frontend unit tests + 21 backend integration & unit tests):

* **Server (`server/src/app.test.ts` & `settlement.service.test.ts` — 21 tests):** Database health, ghost-claim race protection, `claimVersion` JWT revocation, cross-room IDOR blocking, authorization boundaries, split conservation math, duplicate display name prevention, `clientUuid` idempotency, optimistic version conflict (`409`), incremental deletion sync, and locked-room enforcement.
* **Client (`client/src/utils/*.test.ts` — 33 tests):** Natural-language expense parser edge cases, minimum-transfer settlement math, INR currency formatting, duplicate expense detection, corrupted `localStorage` quarantine recovery, and PDF report export formatting.

---

## 📁 Project Structure

```text
splitroom/
├── shared/                     # Shared TypeScript domain types (Room, Expense, Splits)
├── client/                     # React + Vite 8 + Workbox PWA frontend
│   ├── src/
│   │   ├── features/landing/   # Trip creation, Host Auth, Join & Auto-Resume flow
│   │   ├── features/room/      # Chat workspace, Draft cards, Ledger, Settlements, Header
│   │   └── utils/              # Parser, Settlement engine, Outbox sync, Storage recovery, API client
│   ├── vercel.json             # Same-origin /api proxy rewrite & security headers
│   └── vite.config.ts          # Vite + Workbox PWA configuration
└── server/                     # Express 5 + PostgreSQL serverless-compatible backend
    └── src/
        ├── config/             # Zod-validated environment configuration
        ├── db/                 # Connection pool, transactions, migrations, demo seed
        ├── middleware/         # Dual JWT auth, Zod validation, rate limiters, error handler
        ├── repositories/       # Parameterized PostgreSQL queries
        ├── routes/             # Auth & Room REST endpoints
        └── services/           # Business logic & settlement calculations
```

---

## 🚀 Local Development

### Prerequisites
* **Node.js 20+** and **npm**
* A **PostgreSQL** database (local or free [Neon](https://neon.tech) instance)

### 1. Clone the Repository
```bash
git clone [https://github.com/AnjiIndugu/splitroom.git](https://github.com/AnjiIndugu/splitroom.git)
cd splitroom
```

### 2. Configure & Start the Backend (`/server`)
Create `server/.env` with your local or Neon credentials:

```env
NODE_ENV=development
PORT=3001
DATABASE_URL=postgresql://user:password@host/dbname?sslmode=require
JWT_SECRET=replace-with-a-random-secret-at-least-32-characters-long
CLIENT_ORIGIN=http://localhost:5173
```

Install dependencies, run migrations, seed the `GOA26X` demo room, and start the API:

```bash
cd server
npm install
npm run db:migrate
npm run db:seed
npm run dev
```

### 3. Configure & Start the Frontend (`/client`)
Create `client/.env`:

```env
VITE_API_URL=http://localhost:3001/api
```

In a new terminal:

```bash
cd client
npm install
npm run dev
```

Open **`http://localhost:5173`**.

### 4. Run the Full Test Suite
```bash
# Backend integration + unit tests (21 tests)
cd server && npm test

# Frontend unit tests (33 tests)
cd ../client && npm test
```

---

## 📄 License

Distributed under the **MIT License**. See [`LICENSE`](./LICENSE) for details.

---

<div align="center">
  Built by <a href="https://github.com/AnjiIndugu"><strong>Anji Indugu</strong></a>
</div>