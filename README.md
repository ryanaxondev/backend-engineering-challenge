# Backend Engineering Challenge — 90-Minute Assessment

> **STRICT TIME LIMIT: 90 MINUTES MAXIMUM.** Your 90 minutes include reading this brief, setup, implementation, automated tests, and handover notes. Stop when the limit is reached, even if the solution is incomplete. Submit your current work with honest limitations; **do not continue beyond 90 minutes**. There is no bonus for extra time.

A focused, deliberately demanding backend exercise evaluating **tenant authorization, transactional consistency, race conditions, and idempotent API writes**. It is designed to assess engineering judgment when using modern development tools, including AI coding assistants — **not memorization of syntax**.

This repository is a **starter**, not a solution. Two functions in [`src/quotes.js`](src/quotes.js) deliberately return `501 NOT_IMPLEMENTED`.

## Your deliverables

Within **90 minutes maximum**, submit:

1. Working implementations of `getQuote` and `createQuote` in `src/quotes.js` (you may refactor supporting files if justified).
2. Passing existing acceptance tests, to the extent you can achieve within the timebox.
3. **At least two additional meaningful automated tests**, preferably one about authorization / validation and one about concurrency / failure handling.
4. A brief `IMPLEMENTATION_NOTES.md` (aim for **150–250 words**) covering your concurrency approach, authorization decisions, idempotency strategy, tests, known limitations, and how AI tools were used.
5. A GitHub Pull Request into this repository's `main` branch. Report actual time spent; if unfinished, submit a partial implementation rather than extending the clock.

**AI tools are explicitly allowed**, including ChatGPT, Cursor, Claude Code, and Codex. You must still understand and be able to explain and adapt your submitted code during a short follow-up review. We value a correct, testable smaller solution more than an impressive but unexplained rewrite.

**Provided environment:** Node.js 22+, JavaScript ES modules, PostgreSQL 16, built-in `node:test`, and the `pg` driver. No frontend, external AI API, production authentication, queues, Docker deployment, or application redesign is required.

## Scenario and fixtures

Two supplier companies share one PostgreSQL database and one backend. Users may submit price quotes for RFQ references. Each company has a quota for successful quote submissions. Users cannot access other companies' private quotes, exceed the company's quota, or create duplicates when requests are retried.

| Demo identity (`x-user-id`) | Company membership | Role |
| --- | --- | --- |
| `alice` | Alpha | `submitter` |
| `bob` | Beta | `submitter` |
| `charlie` | Alpha and Beta | `submitter` in both |
| `viewer` | Alpha | `viewer` (read-only) |

Companies are `company-alpha` and `company-beta`. Both begin with **quota limit = 2, used = 1, remaining = 1**, and one seeded quote each.

### Authentication is intentionally simulated

The HTTP header **`x-user-id` is a trusted identity fixture for this exercise only**. In a real product, an arbitrary client-controlled identity header would be insecure. **Do not implement login, JWT verification, or an identity provider.** Verify that the named demo user exists and check current memberships and roles in the **database on every request**. Never trust a user ID, role, or ownership claim in the JSON body.

## Required behavior (authoritative contract)

### A. Read a quote

`GET /api/quotes/:id?companyId=company-alpha`

- The requester must be a **known demo user**.
- `companyId` identifies the **explicitly selected company context**; it is required.
- Check that the requester **currently belongs** to that company. Both `viewer` and `submitter` may read that company's quotes.
- Retrieve the quote only if its `company_id` equals the selected `companyId`. A user with membership in both companies **must not** use Beta context to read an Alpha quote.
- The backend, not a UI control, must enforce this. Use parameterized SQL.
- Return the JSON quote shape below. `amountMinor` is a JSON **number**, not a string, even though PostgreSQL `BIGINT` is read as a string by the default `pg` driver.

Status contract:

| Situation | HTTP status |
| --- | --- |
| Known member reads a quote within the selected company | `200` |
| Missing / unknown demo user | `401` |
| Authenticated user is not a member of selected company | `403` |
| Required company context missing | `400` |
| Quote absent **from a company the user is authorized to access** | `404` |

A quote owned by another company must **not** be returned merely because its UUID is known. Do not expose private quote details in errors.

Sample `200` response:

```json
{
  "id": "11111111-1111-4111-8111-111111111111",
  "companyId": "company-alpha",
  "rfqId": "rfq-seed-alpha",
  "amountMinor": 5000
}
```

### B. Submit a quote

`POST /api/quotes`

Required headers:

- `x-user-id`: known demo identity
- `Idempotency-Key`: a nonempty string identifying one logical submission

Required JSON body:

```json
{
  "companyId": "company-alpha",
  "rfqId": "rfq-new-101",
  "amountMinor": 1200
}
```

**Input requirements:** `companyId` and `rfqId` must be strings containing at least one non-whitespace character. `amountMinor` must be a **non-negative, safe JavaScript integer** (`Number.isSafeInteger`, including zero). Reject invalid types, decimals, unsafe integers, or missing required values with `400`. Do not treat price as a floating-point major-currency amount. Extra client-supplied identity / authorization properties must **never** replace the trusted `x-user-id` or `Idempotency-Key` headers.

**Authorization requirements:** Only a user with a **current `submitter` membership** in the requested company may create a quote. A `viewer` may read quotes but cannot submit or replay a write. Revoke a membership, and the next request must respect that revocation — even if it is a replay of a previously successful request.

**Quota and transaction requirements:**

- One successful **new** quote consumes **exactly one** available unit from the **same company's** quota account.
- Quota reservation and quote insertion must be **atomic**. If inserting a quote fails, the used quota must **not** remain incremented.
- Two or more **distinct concurrent** submissions for the last available unit must produce **exactly one** `201`; all others receive `409`. No quota overspend, orphan charge, or extra quote is allowed.
- The solution must be valid with **multiple server instances**. An in-memory mutex, disabling a button, or an unprotected read-then-write is not sufficient. You may use a conditional `UPDATE`, a row lock, serializable transactions with appropriate retries, or another demonstrably safe database-backed approach.

**Idempotency requirements:**

- The logical request key is **(`companyId`, `Idempotency-Key`)**. It is company-scoped, not globally scoped.
- The **first** successful submission returns `201` with a newly created quote.
- An **identical replay** of a successfully completed request returns `200` with the **same quote ID** and **no new quota charge**, even if quota is now exhausted.
- The same key and company with a **changed** `rfqId` or `amountMinor` returns `409` (conflict), never a silently reused or new quote.
- Multiple **simultaneous identical requests using the same key** yield **one** `201` and `200` for the other successful replays; only **one** quote and **one** quota debit may exist.
- Reusing the same key in **another company** is independent and may create a different quote if authorized and quota is available.
- **Check current authorization before returning an idempotent replay**. A revoked user or `viewer` must not bypass access checks by reusing a successful key. A currently authorized submitter in the same company may replay an identical company-scoped request.

Status contract:

| Situation | HTTP status |
| --- | --- |
| New authorized quote, quota available | `201` |
| Identical authorized replay | `200` |
| Missing / unknown demo identity | `401` |
| Missing idempotency header / invalid JSON / invalid fields | `400` |
| No current `submitter` permission | `403` |
| Quota exhausted / changed payload with reused key | `409` |
| Unexpected database error | `500` with safe generic response; no partial quota debit |

The response on `201` and `200` uses the same quote shape as the GET example (with the new values). Errors follow the existing `{ "error": "...", "message": "..." }` convention. Do not return raw SQL errors or stack traces to clients.

**Important operation order:** Validate the request and verify its current authorization, check if an authorized idempotent replay already exists, then attempt a new quota-backed insertion if necessary. A successful replay must work even when no quota remains. The exact SQL / locking sequence is your design decision, but it must remain race-safe.

### C. Tests and explanation

- Use the supplied acceptance suite as the **minimum observable contract**, not as the only behavior to handle. It covers authorization changes, cross-company boundaries, payload validation, concurrent duplicate and distinct requests, and database failure rollback.
- Add **two meaningful tests of your own** (not simply a second health-check test); explain what failures they protect against.
- Document which database operation enforces concurrency safety and where the transaction starts/commits/rolls back.
- Explain your idempotency equality decision and why an unauthorized user cannot replay a past write.
- Short, clear code is encouraged. You may reorganize the starter, but preserve public API behavior and local test commands.

## Setup and local checks

Prerequisites: Node.js **22+**, npm, and Docker Compose or a local PostgreSQL 16 server.

```bash
npm install

docker compose up -d

cp .env.example .env
npm run db:reset
npm run dev
```

The API listens at `http://localhost:3000` unless `PORT` is overridden.

In another terminal:

```bash
npm run check
npm run test:smoke       # Expected PASS on untouched starter
npm run test:acceptance  # Expected FAIL until you implement src/quotes.js
npm test                 # Run both suites after implementation
```

**Database safety:** `npm run db:reset` and the acceptance suite **erase/reseed** data pointed to by `DATABASE_URL`. Use a disposable database ONLY. Do not connect this project to a production or shared database. The suite uses database-level failure injection for one rollback scenario; it restores its test trigger afterward.

Manual calls:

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

See [`db/seed.sql`](db/seed.sql) and [`tests/acceptance.test.js`](tests/acceptance.test.js) for fixtures and testable behavior.

## Submission: Fork and Pull Request

1. Fork `ryanaxondev/backend-engineering-challenge` into your GitHub account.
2. Create a working branch in your fork, e.g. `submission/your-handle`.
3. Implement and test within the **90-minute maximum total timebox**. Do not extend the clock to make tests pass. Prioritize correctness and tell us what remains.
4. Add `IMPLEMENTATION_NOTES.md` (150–250 words recommended).
5. Open a **Pull Request from your fork to this repository's `main` branch**. Fill out the supplied PR template, including actual elapsed time, test commands/results, AI-tool usage, and known limitations.
6. Leave the PR open for review. **Do not merge it yourself.** Do not include secrets or real customer data.

A concise follow-up discussion may include explaining or adjusting **one small scenario**. We do not request unpaid production work.

## Evaluation (100 points)

| Dimension | Weight | What we look for |
| --- | ---: | --- |
| Tenant separation and live role authorization | 25 | No cross-company leak; revoked/read-only users rejected |
| Race-safe quota + transaction rollback | 25 | Correct under parallel requests and forced insert failure |
| Correct concurrent idempotency | 20 | Replay before quota check; safe same-key races; changed payload conflict |
| Test quality and coverage | 15 | Meaningful added tests; tests demonstrate invariants |
| Maintainability and safety | 10 | Clear SQL/transactions, connection release, small focused code |
| Engineering explanation and ownership | 5 | Clear limits, trade-offs, and AI-use disclosure |

**Non-negotiable:** A cross-company data leak, permission bypass, or quota overspend is a serious correctness failure regardless of the total score.

## Repository map

```text
src/
  app.js                       HTTP routing / error responses
  db.js                        PostgreSQL connection pool
  errors.js                    HttpError class
  index.js                     Local server
  quotes.js                    YOUR IMPLEMENTATION (two functions)
db/
  schema.sql                   Tables, constraints, indexes
  seed.sql                     Disposable test data
scripts/
  reset-db.js                  Prepare a disposable database
tests/
  smoke.test.js                Passing starter health test
  acceptance.test.js           Intentionally failing until implementation
.github/
  workflows/checks.yml         CI: smoke on main, acceptance on PRs
  pull_request_template.md     Submission checklist
```

### Fairness and scope

Everyone receives the same public baseline and the same **90-minute maximum**. We evaluate outcomes and reasoning, not typing speed or memorized syntax. The task is intentionally challenging; **partial work submitted on time with precise notes is preferable to overtime**. The starter's demo identity header is *not* production authentication. Any reasonable PostgreSQL solution is welcome if it satisfies the contract and is explainable.
