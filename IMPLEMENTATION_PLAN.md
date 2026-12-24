# Implementation Plan & Verification Tracker

> Goal: Implement the remaining features requested in the conversation step by step — fixing blocking bugs in touched flows first, analyzing each task against real source code, and verifying every completed task with `tsc`, Biome, and executable Node tests (`node:test`) before moving forward.
>
> **Environment Constraint:** This machine has Node.js `v25.6.1` and npm `11.9.0`, with **no** local PostgreSQL, Redis, Docker, or live `.env` credentials (SMTP / Cloudinary / bKash). Therefore, runtime verification uses `tsc`, Biome, real EJS template rendering, real PDFKit buffer generation, real Multer filters, real ephemeral HTTP + Socket.IO client/server tests, and unit tests with mocked Prisma / Redis / Cloudinary / Nodemailer. Live end-to-end DB/Redis/bKash/SMTP testing must still be performed once credentials are configured.

---

## Status Legend
- `[x]` Completed & Verified
- `[ ]` Deferred / Pending external setup

---

## Task Checklist

| # | Task | Status | Verified Result |
| - | --- | --- | --- |
| 1 | Core infrastructure fixes (`app.ts`, `config`, `prisma`, `redis`, `nodemailer`, `jwt`, `seed`, `checkAuth`, `validateRequest`, `globalErrorHandler`, `bkash`) | `[x]` | `tsc` exit 0; `tests/core.test.ts` **3/3 pass** |
| 2 | Email notifications completion & template fixes (fix broken EJS templates, `sendEmailSafely`, `appointment-cancelled.ejs`, `appointment-reminder.ejs`, reminder cron + Cloudinary cleanup in unverified doctor cron) | `[x]` | `tsc` exit 0; `tests/email.test.ts` **3/3 pass** (all 9 templates render cleanly, zero literal backticks, reminder deduplicates via Redis) |
| 3 | Image/file upload hardening & OTP helper (`multer.ts` size/MIME filters, `cloudinary.ts` safe helpers, `otp.ts` SHA-256 + timing-safe compare + lockout, `user.service.ts`, `doctor.service.ts` + validation) | `[x]` | `tsc` exit 0; `tests/upload-doctor.test.ts` **4/4 pass** |
| 4 | Downloadable PDF Invoices & Receipts (`src/app/lib/pdf.ts`, `parseBkashDate`, `GET /api/v1/payment/:paymentId/invoice`, `GET /api/v1/payment/my-payments`, fixed ownership checks & hidden `gatewayResponse`) | `[x]` | `tsc` exit 0; `tests/pdf-payment.test.ts` **3/3 pass** (valid `%PDF-` buffers for paid invoice, refunded receipt, and prescription) |
| 5 | Domain bug fixes + Medical Record Upload (`auth`, `doctor`, `schedule`, `appointment` incl. `POST /api/v1/appointment/:appointmentId/record`, `analytics`, `prescription`, uniform `meta` pagination, `.env.example` callback URL) | `[x]` | `tsc` exit 0; `tests/domain.test.ts` **6/6 pass** |
| 6 | Real-time updates with Socket.IO (`src/app/lib/socket.ts`, `src/server.ts`, live emitters in `appointment`, `prescription`, `doctor`) | `[x]` | `tsc` exit 0; `tests/socket.test.ts` **1/1 pass** (ephemeral HTTP server + real `socket.io-client` auth rejection & event delivery) |
| 7 | Final regression check, Biome lint, `npm test` script wiring, frontend TanStack Query guide + all 47 HTTP routes check | `[x]` | `npm run build` exit 0; `npm test` **28/28 pass** (7 suites incl. all 47 HTTP routes in `tests/routes.test.ts`); `npm run lint:check` exit 0 (**0 errors, 3 warnings, 42 infos** across 64 files) |
| 8 | Live E2E verification with real PostgreSQL, Redis, Gmail SMTP, Cloudinary, and bKash Sandbox | `[ ]` | Blocked on local services & real `.env` credentials |
| 9 | Separate `Admin` profile model + Admin/Super Admin invite flow + `change-password` / `set-password` | `[ ]` | Deferred — requires Prisma schema migration against live PostgreSQL |

---

## Key New & Updated Endpoints

| Feature | Method & Path | Access | Notes |
| --- | --- | --- | --- |
| Medical record upload | `POST /api/v1/appointment/:appointmentId/record` | `PATIENT` (owner), `DOCTOR` (owner) | Multipart field `record` (PDF/JPEG/PNG/WEBP, max 10 MB); uses existing `Appointment.recordUrl`/`recordPublicId` |
| Downloadable invoice / refund receipt | `GET /api/v1/payment/:paymentId/invoice` | `PATIENT` (owner), `DOCTOR` (owner), `ADMIN`, `SUPER_ADMIN` | Streams PDF (`Content-Type: application/pdf`, `Content-Disposition: attachment`); allowed for `PAID` & `REFUNDED` |
| Patient payment list | `GET /api/v1/payment/my-payments` | `PATIENT` | Wires previously dead `PaymentService.getMyPayment` with standard `meta` |

---

## Real-Time Socket.IO Events

Connect with JWT via `auth: { token }`, `Authorization: Bearer <token>`, or `accessToken` cookie:
- Subscribe to live doctor slot updates: `socket.emit("schedule:subscribe", doctorId)` (and `schedule:unsubscribe`).
- Server-emitted events:
  - `schedule:slot-updated` (`schedule:<doctorId>` room) — `{ scheduleId, doctorId, availableSlots }`
  - `appointment:confirmed` (patient + doctor user rooms) — `{ appointmentId, status, serialNumber, joiningTime }`
  - `appointment:cancelled` (patient + doctor user rooms) — `{ appointmentId, status, isRefunded }`
  - `appointment:status-updated` (patient + doctor user rooms) — `{ appointmentId, status }`
  - `appointment:record-uploaded` (patient + doctor user rooms) — `{ appointmentId, recordUrl }`
  - `prescription:created` (patient + doctor user rooms) — `{ appointmentId, prescriptionUrl }`
  - `doctor:verification-updated` (doctor + `ADMIN`/`SUPER_ADMIN` role rooms) — `{ doctorId, verificationStatus, rejectionReason }`

---

## Frontend TanStack Query Integration Guide

TanStack Query is a **frontend** library (React/Next.js) and is not installed in this backend repo. The backend is now standardized for it:
- Operational 4xx errors return real HTTP status codes and messages in production (`globalErrorHandler.ts`).
- Paginated endpoints (`doctor`, `schedule`, `appointment`, `payment`) return `{ success, statusCode, message, data, meta: { page, limit, total, totalPages } }`.
- Recommended query keys and Socket.IO invalidation mapping:
  - `["doctors", params]` / `["doctors", "available-today", params]` → invalidate on `schedule:slot-updated` or `doctor:verification-updated`
  - `["appointments", "me", params]` / `["appointments", "doctor", params]` → invalidate on `appointment:confirmed`, `appointment:cancelled`, `appointment:status-updated`, `appointment:record-uploaded`, `prescription:created`
  - `["payments", "me", params]` → invalidate on `appointment:confirmed`, `appointment:cancelled`
  - `["analytics", role]` → invalidate on `appointment:confirmed`, `appointment:cancelled`, `appointment:status-updated`

---

## Known Notes / Trade-offs

- **Schedule duration check:** `validateTimeWindow` enforces `startDateTime < endDateTime`, same day, future start time, and at least 20 minutes (1 slot). If you want the strict 3–8 hour range from `Project Requirements.md §6.1`, tighten `durationInMinutes >= 180 && durationInMinutes <= 480` in `src/app/module/schedule/schedule.service.ts`.
- **OTP in `applyDoctor` / `registerPatient`:** Now hashed with SHA-256 in Redis, compared via `crypto.timingSafeEqual`, and locked after 5 failed attempts. Consider adding HTTP rate limiting on auth/OTP routes before public launch.
- **Vercel serverless:** `vercel.json` targets `dist/src/server.js`; Socket.IO WebSockets and `node-cron` require a persistent Node server (e.g., Railway, Render, Fly.io, VPS) rather than serverless functions. Also note `src/app/templates/*.ejs` must be deployed alongside `dist/`.
