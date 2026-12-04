# Backend Engineering Challenge

A small, practical assessment of **API authorization, data integrity under concurrency, and idempotent writes**.

This repository is a **starter**, not a finished solution. Two functions in `src/quotes.js` deliberately return `501 NOT_IMPLEMENTED`. Your task is to implement them while keeping the API contract below.

## Timebox and expectations

- **Suggested effort:** 90–120 minutes. Prioritize correctness over completeness or polishing.
- **Stack:** Node.js 22+, JavaScript (ES modules), PostgreSQL 16, built-in Node.js test runner. A small dependency (`pg`) is provided.
- **No frontend, authentication provider, external API, or deployment is required.**
- You may use AI development tools. Be prepared to **explain, modify, and defend** the submitted code in a follow-up review.
- This is a fictional exercise: no real customer data or reusable product features are requested.

## Scenario

Two supplier companies share one backend. Their users can submit price quotes against RFQ references. Each company has a limited number of submissions available. The system must prevent cross-company data access, overspending the available quota, and duplicate submissions caused by retries.

The included fixtures contain:

| User | Memberships | Allowed to submit? |
| --- | --- | --- |
| `alice` | Alpha | Yes |
| `bob` | Beta | Yes |
| `charlie` | Alpha and Beta | Yes, for the explicitly selected company |
| `viewer` | Alpha | No (read-only) |

Both companies start with a quota limit of **2**, an already-used count of **1**, and one seeded quote. Each therefore has **one remaining submission**.

### Authentication simplification (important)

Requests identify the demo user through the **`x-user-id` HTTP header**. This is a trusted **test fixture only**, not a secure production authentication design. Do not spend the assessment implementing login, JWT verification, or an identity provider. Your responsibility is to enforce **authorization** using the server-side memberships and company context.

## Tasks

Implement both functions in [`src/quotes.js`](src/quotes.js):

### 1. `GET /api/quotes/:id?companyId=...`

- Require a known, authenticated demo user (`x-user-id`).
- A user may view a quote only when they are a member of the explicitly selected company **and** the quote belongs to that company.
- Being a member of two companies must not silently bypass the selected company context.
- Return `200` with the quote on success, `401` for missing/unknown demo identity, `403` for missing company membership, or `404` when a quote does not exist **within an authorized company context**. Do not return another company's quote.

Example successful response:

```json
{
  "id": "11111111-1111-4111-8111-111111111111",
  "companyId": "company-alpha",
  "rfqId": "rfq-seed-alpha",
  "amountMinor": 5000
}
```

### 2. `POST /api/quotes`

- Use `x-user-id` to identify the demo user and `Idempotency-Key` to identify the logical request.
- Accept the following JSON body:

```json
{
  "companyId": "company-alpha",
  "rfqId": "rfq-new-101",
  "amountMinor": 1200
}
```

- Only users with the **`submitter`** membership role may create a quote for the specified company.
- Reject malformed input with `400`. `amountMinor` is a non-negative **safe JavaScript integer**, and `companyId` / `rfqId` must be nonempty strings. Do not use floating-point currency amounts.
- One successful new quote consumes **exactly one** available company quota unit.
- When the last unit is claimed by concurrent, distinct requests, **exactly one** request must succeed; the other must receive `409`. Do not rely on an in-memory process lock.
- Quote insertion and quota consumption must stay consistent even if a database operation fails.
- The first successful submission returns `201` and a quote in the response shape shown above.
- Repeating the **same request** with the **same idempotency key** returns `200` and the **same quote**, without another quota charge — including when the quota is now exhausted.
- Reusing an idempotency key for the same company with a **different request payload** returns `409`.
- A new submission with no remaining quota returns `409`.
- Return `403` for forbidden company submission and `401` for unknown demo identity.

The existing schema includes `quota_accounts`, `quotes`, `company_memberships`, and a uniqueness constraint on `(company_id, idempotency_key)`. You may improve the schema if needed, but explain the change and preserve the behavior above.

### 3. Tests and explanation

- Make the supplied **acceptance tests** pass; they intentionally fail with the starter implementation.
- Add at least **one meaningful edge-case test** of your own.
- Include a short `IMPLEMENTATION_NOTES.md` describing your design choices, how to run your solution, and any known limitations.
- You do not need to implement event queues, outbound notifications, a frontend, or production authentication.

## Run locally

Requirements: **Node.js 22+**, npm, and **Docker Compose** (or an equivalent local PostgreSQL 16 instance).

```bash
# 1. Install dependencies
npm install

# 2. Start the local database
docker compose up -d

# 3. Prepare the development/test database
cp .env.example .env
npm run db:reset

# 4. Start the API
npm run dev
```

The API listens at `http://localhost:3000` unless `PORT` is overridden.

Open another terminal:

```bash
# The starter health check should pass immediately:
npm run test:smoke

# These tests are EXPECTED TO FAIL until you implement src/quotes.js:
npm run test:acceptance

# After implementation, run both suites:
npm test
```

**Important:** `npm run db:reset` and the acceptance suite **erase and reseed** the database specified by `DATABASE_URL`. Use a disposable local database only. The test runner resets fixtures between cases; do not run the suite against a real database.

## Manual API examples

```bash
curl -i http://localhost:3000/health

curl -i 'http://localhost:3000/api/quotes/11111111-1111-4111-8111-111111111111?companyId=company-alpha' \
  -H 'x-user-id: alice'

curl -i http://localhost:3000/api/quotes \
  -X POST \
  -H 'content-type: application/json' \
  -H 'x-user-id: alice' \
  -H 'Idempotency-Key: demo-key-1' \
  -d '{"companyId":"company-alpha","rfqId":"rfq-101","amountMinor":1200}'
```

For quick reference, see [`db/seed.sql`](db/seed.sql) for fixture IDs and [`tests/acceptance.test.js`](tests/acceptance.test.js) for publicly documented behavior.

## How to submit on GitHub

1. **Fork** this public repository to your own GitHub account.
2. Clone your fork and create a feature branch, such as `submission/your-handle`.
3. Implement the challenge and add `IMPLEMENTATION_NOTES.md`.
4. Push your branch to your fork.
5. Open a **Pull Request (PR)** from your fork's branch **into this repository's `main` branch**. (GitHub calls this a *Pull Request*, not a *Merge Request*.)
6. Include a short PR description: approach, how to test, trade-offs, time spent, and any AI tools used.

**Do not include secrets or real company data.** Please leave the PR open for review; do not merge it yourself. Maintainers may discuss small scenario variations during a follow-up code review.

## Evaluation criteria

| Area | Weight |
| --- | ---: |
| Tenant-safe authorization | 25% |
| Correct concurrent quota handling | 25% |
| Idempotent writes | 15% |
| Readable, maintainable code | 15% |
| Useful automated tests | 15% |
| Clear engineering explanation | 5% |

**Critical requirements:** A submission that exposes another company's quote or permits quota overspending cannot pass solely on code style or test quantity.

## Repository map

```text
src/
  app.js                 Minimal HTTP routing and error handling
  db.js                  PostgreSQL connection pool
  errors.js              HTTP error type
  index.js               Local server entry point
  quotes.js              YOUR IMPLEMENTATION GOES HERE
db/
  schema.sql             Database structure
  seed.sql               Disposable test fixtures
scripts/
  reset-db.js            Recreate fixtures in the selected database
tests/
  smoke.test.js          Passing starter check
  acceptance.test.js     Contract tests (red until implementation)
.github/workflows/
  checks.yml             Smoke on main; acceptance tests on PRs
```

## Notes on fairness and scope

This exercise evaluates **fundamental backend reasoning**, not expertise in a particular framework. The starter uses plain JavaScript to keep setup minimal. Alternative correct PostgreSQL concurrency patterns are welcome as long as they remain safe and are supported by tests. A partial solution with documented trade-offs is better than an unexplained, oversized implementation.
