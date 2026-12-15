<div align="center">

<h1>M A V I</h1>
<p><strong>Shared expenses, clear balances.</strong></p>
<p>Split a bill, see who owes whom, and record when everyone is settled.</p>

![React 19](https://img.shields.io/badge/React_19-161923?style=flat-square&logo=react&logoColor=E8C47C)
![TypeScript](https://img.shields.io/badge/TypeScript-161923?style=flat-square&logo=typescript&logoColor=E8C47C)
![Express 5](https://img.shields.io/badge/Express_5-161923?style=flat-square&logo=express&logoColor=E8C47C)
![MongoDB](https://img.shields.io/badge/MongoDB-161923?style=flat-square&logo=mongodb&logoColor=E8C47C)

[Dashboard walkthrough](#dashboard-walkthrough) · [Features](#features) · [Run locally](#local-development) · [API](#backend-api-high-level)

</div>

---

## MAVI at a glance

| Split together | See the balance | Settle up |
| :--- | :--- | :--- |
| Create a group and use one of six split methods, from equal shares to individual line items. | See what you owe, what others owe you, recent activity and settlement suggestions. | Log payments and keep a shared record. MAVI records settlements; it does not transfer money. |

| Plan ahead | Keep personal spending separate | Stay up to date |
| :--- | :--- | :--- |
| Set monthly category budgets and schedule recurring expenses or reminders. | Log private expenses without adding them to group balances. | Follow invitations, expense comments and settlement updates through in-app notifications. |

## Dashboard walkthrough

**Example:** You pay ₹2,400 for dinner and split it equally with two friends. Each share is ₹800.

| Dashboard metric | Before either friend pays | After both settlements are recorded |
| :--- | ---: | ---: |
| You are owed | ₹1,600 | ₹0 |
| You owe | ₹0 | ₹0 |
| Net group balance for you | +₹1,600 | ₹0 |

1. Create a group and add the ₹2,400 expense.
2. Choose **Equal** and include all three participants.
3. Open the dashboard to see the outstanding amount. Record an ₹800 settlement from each friend as they pay.

*Illustrative amounts for one group, not live account data.*

> **Under the hood:** MAVI stores money in integer minor units (paise for INR) and calculates balances from recorded expenses and settlements.

## Features

- **Authentication** — register and login with JWT + bcrypt (`Authorization: Bearer <token>`).
- **Groups** — create groups, invite members, accept/decline invitations, roles (owner / admin / member), promote/demote, ownership transfer, remove/leave, rename, and archive (groups archive instead of being deleted so history is preserved).
- **Expenses** — create, edit, and soft-void group expenses with six splitting methods:
  - **Equal** — split the amount equally among participants (largest-remainder rounding).
  - **Quantity** — split in proportion to a quantity per participant.
  - **Exact amount** — split by fixed rupee amounts that must sum to the total.
  - **Percentage** — split by percentages that must sum to 100%.
  - **Shares** — split in proportion to integer shares.
  - **Item-wise** — split multiple line items, each allocated to participants.
- **Expense comments** — a plain-text conversation (1–300 characters, no editing) on any group or personal expense. Every active group member can read and comment; the author or the group owner can delete, and admins have no moderation power. Group comments are permanent with the group, personal comments are private, and new comments notify the other active members with a deep link to the exact expense.
- **Balances** — derived (never stored) net / pairwise balances, outstanding totals, and settlement suggestions.
- **Settlements** — record a payer → receiver settlement with a note, plus cancellation (creator or owner), with notifications and balance re-derivation on every change.
- **Notifications** — in-app notifications for invitations, accepted/declined invites, role changes, expenses, expense comments, settlements, removals, leaves, ownership transfers, and archives; unread counts, read/unread filters, mark-one/mark-all read, pagination, and an activity view.
- **Personal expenses** — an isolated, per-user expense list independent of any group, with create/edit/soft-delete.
- **Recurring expenses** — automate personal or group bills (daily / weekly / monthly / yearly) using any of the six splitting methods; rules generate normal expenses on schedule (idempotent, missed occurrences skipped), support pause/resume and manual "Generate now", and are managed by the rule creator or the group owner.
- **Reminders** — personal or group reminders for one-time nudges, specific settlements, balance checks (fires only while you still owe/are owed), and recurring rules (repeats `offsetDays` before each occurrence); triggered reminders become `reminder` notifications with deep links (a unified `scheduler:run` cron processes recurring rules, then reminders, then budget alerts, with claim-before-delivery idempotency).
- **Budget planner** — one monthly limit per category, personal or per group; limits are the only stored data (spend, remaining, percent and status are derived on every read from your recorded expenses, classified into Food & Drinks / Travel / Shopping / Bills / Entertainment / Others). The planner flags a category at 75% (approaching), 90% (near limit) and above 100% (over budget) and can send a one-time `budget_alert` notification per level with a deep link back to the exact month; group budgets are managed by the budget creator, the group creator or the group owner, while other members can see progress.
- **Dashboard** — net balance hero, outstanding summary, recent activity, recent settlements, and your groups overview.
- **Activity / history** — recent activity feed across your groups.

## Technology stack

- **Frontend** — React 19 + TypeScript + Vite, React Router 7, Axios.
- **Backend** — Node.js + Express 5 + TypeScript (ESM, NodeNext), Mongoose 9.
- **Database** — MongoDB (Atlas in development/production).
- **Auth** — JSON Web Tokens (`jsonwebtoken`) + password hashing (`bcryptjs`).
- **Architecture** — modular monolith: controller → service → model, self-contained modules, no circular dependencies.

## How a group expense reaches the dashboard

```mermaid
flowchart LR
    A["React expense form"] --> B["Express API"]
    B --> C["Split the amount in paise"]
    C --> D[("MongoDB expense")]
    D --> E["Derive balances from expenses and settlements"]
    E --> F["React dashboard"]
```

## Repository layout

```
.
├── backend/                 Node.js + Express + TypeScript (ESM)
│   ├── src/
│   │   ├── server.ts        app entry (Express app, CORS, request log, /api routes, error handling)
│   │   ├── config/          database connection + validated environment loader
│   │   ├── middleware/      error handler, not-found, request logger
│   │   ├── routes/          `/api` router composition
│   │   ├── modules/         auth · users · groups · expenses · splitting · balances ·
│   │   │                    settlements · notifications · comments · recurring ·
│   │   │                    reminders · budgets · health · common
│   │   └── utils/           shared helpers
│   └── scripts/             self-tests and live smoke scripts
└── frontend/                React 19 + Vite + TypeScript
    └── src/
        ├── features/        auth · users · groups · expenses · balances · settlements ·
        │                    notifications · dashboard · recurring · reminders · budgets
        ├── components/      app layout, shell, shared UI components
        ├── services/        axios instance + token helpers
        └── lib/             shared frontend utilities
```

## Backend API (high level)

Endpoints live under `/api`. Account-specific routes require authentication. The public health probe is mounted before the API rate limiter.

- `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`
- `GET/PATCH /api/users/me`
- `POST/GET /api/groups`, `GET/PATCH/DELETE /api/groups/:groupId`, group members (invite, respond, roles, remove, leave, transfer, archive)
- `POST/GET /api/groups/:groupId/expenses`, `PATCH/DELETE` expense detail
- `GET/POST /api/groups/:groupId/expenses/:expenseId/comments`, `DELETE /api/groups/:groupId/expenses/:expenseId/comments/:commentId`
- `POST/GET /api/expenses/personal`, `PATCH/DELETE` personal expense detail
- `GET/POST /api/expenses/personal/:expenseId/comments`, `DELETE /api/expenses/personal/:expenseId/comments/:commentId`
- `GET /api/groups/:groupId/balances`, `GET /api/balances/...` (net / pairwise / suggestions)
- `POST/GET /api/groups/:groupId/settlements`, `DELETE /api/settlements/:settlementId`
- `GET /api/notifications` (+ filters/pagination), `GET /api/notifications/unread-count`, `PATCH /api/notifications/:notificationId/read`, `PATCH /api/notifications/read-all`
- `GET /api/dashboard`
- `GET /api/analytics/spending`, `GET /api/reports/summary` — authenticated spending analytics and report summary
- `POST/GET /api/budgets/personal`, `GET /api/budgets/personal/summary`, `PATCH/DELETE /api/budgets/personal/:budgetId`, `POST /api/budgets/personal/:budgetId/pause|resume`
- `POST/GET /api/groups/:groupId/budgets`, `GET /api/groups/:groupId/budgets/summary`, `PATCH/DELETE /api/groups/:groupId/budgets/:budgetId`, `POST /api/groups/:groupId/budgets/:budgetId/pause|resume`
- `GET /api/health` — liveness/readiness probe

## Local development

Requirements: Node.js ≥ 20 (npm).

1. Backend setup:
   ```
   cd backend
   npm install
   copy .env.example .env      # then fill in the values (see Environment variables)
   npm run dev                 # tsx watch → http://localhost:5000
   ```
2. Frontend setup:
   ```
   cd frontend
   npm install
   npm run dev                 # Vite → http://localhost:5173
   ```
3. Open http://localhost:5173. The frontend calls the backend at `http://localhost:5000/api` by default. If the UI loads but requests fail, check `http://localhost:5000/api/health` first, then verify the API URL and server configuration.

## Environment variables

Backend (`backend/.env` — never commit this file; see `.env.example`):

| Variable           | Required | Description                                              |
| ------------------ | -------- | -------------------------------------------------------- |
| `PORT`             | no       | HTTP port (default `5000`)                              |
| `MONGODB_URI`      | yes      | MongoDB connection string, e.g. `mongodb+srv://...`      |
| `JWT_SECRET`       | yes      | JWT signing secret, at least 16 characters (strong random value) |
| `JWT_EXPIRES_IN`   | no       | Token lifetime, e.g. `15m`, `1h`, `7d` (default `7d`)    |
| `NODE_ENV`         | no       | `development`, `test`, or `production` (default `development`) |

Frontend (`VITE_API_URL`, set at **build time**):

| Variable        | Description                                                        |
| --------------- | ------------------------------------------------------------------- |
| `VITE_API_URL`  | Backend base URL for production builds. Defaults to `http://localhost:5000/api`, which is development-only. |

No secrets belong in frontend variables — `VITE_API_URL` contains only the (public) backend URL.

## Production build

```
# backend
cd backend
npm ci
npm run build        # tsc → dist/
npm start            # node dist/server.js   (set NODE_ENV=production)

# frontend
cd frontend
npm ci
VITE_API_URL=https://your-backend-host.example/api npm run build   # tsc -b && vite build → dist/
```

Deployment architecture: **Vercel** serves the static frontend `dist/` (SPA history fallback via `frontend/vercel.json`), **Railway** runs the Node/Express backend with `npm ci && npm run build && npm start`, and the existing **MongoDB Atlas** cluster is reused. The project’s build verification is recorded below. A successful frontend build does not verify that the deployed backend or Atlas connection is reachable.

## Testing / verification completed

The results below are from the project’s recorded test runs, not new tests run for this README edit.

- **E2E (T.1)** — live HTTP suite: **176/176 PASS** (auth, groups, all split methods, balances, settlements, notifications, personal expenses, dashboard, data-integrity invariants).
- **Security / edge cases (T.2)** — live HTTP suite: **470/470 PASS** in that suite.
- **UI polish (T.3)** — audit-driven polish; frontend build and lint clean (0 errors).
- **Production build (T.4)** — frontend + backend production builds pass; backend started from its compiled output with `NODE_ENV=production`; `/api/health` → HTTP 200 (database connected); production error responses sanitized; secret/bundle audit passed; live browser sweep of all major routes passed with 0 console errors.
- **Regression** — backend self-tests green (splitting 65, balances 89, settlements 50, notifications 36) and smoke suites green (settlements 48/48, notifications 51/51).
- **Expense comments (H.13)** — `scripts/comments-selftest.ts` **109/109** and `scripts/comments-smoke.ts` **88/88** (live HTTP), with `group-lifecycle` **117/117**, `budget-selftest` **199/199** and `notifications-selftest` **49/49** re-verified. All 30 backend test scripts are green.

See the [MAVI build roadmap](docs/MAVI_BUILD_ROADMAP.md) for the full build history and status.

## Security notes

- `.env` files are git-ignored; only `.env.example` (placeholders) is tracked. Never commit real secrets.
- Use a strong, unique `JWT_SECRET` in production (e.g., `openssl rand -base64 48`).
- Run the backend with `NODE_ENV=production` so internal error messages are not returned to clients.
- Authentication is bearer-token based; CORS currently allows `*` with bearer tokens only — acceptable for this auth model, but restrict the origin if/when cookies are introduced.
- The request logger records method/URL/status/duration only — no headers or bodies.
- Documented hardening opportunities (addressed in the roadmap, out of MVP scope): login rate-limiting/account lockout, and a production `CORS_ORIGIN` allow-list.
