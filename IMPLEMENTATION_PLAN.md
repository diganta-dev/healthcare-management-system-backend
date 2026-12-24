# Implementation Plan & Verification Tracker

> Goal: Implement the remaining features requested in the conversation step by step — fixing blocking bugs in touched flows first, keeping every task analyzed against actual source code, and verifying every single task with `tsc`, Biome, and executable Node checks (`node:test`) before moving to the next task.
>
> **Environment Constraint:** This machine has Node.js `v25.6.1` and npm `11.9.0`, with **no** local PostgreSQL, Redis, Docker, or live `.env` credentials (SMTP/Cloudinary/bKash). Therefore, runtime verification uses `tsc`, Biome, real EJS/PDF/Multer/Express/Socket.IO tests, and unit/service tests with mocked Prisma/Redis/fetch/transporter. Live end-to-end DB/Redis/bKash/SMTP testing remains pending until real credentials/services are configured.

---

## Status Legend
- `[ ]` Pending
- `[~]` In Progress
- `[x]` Completed & Verified

---

## Task Checklist

| # | Task | Status | Verification Method |
| - | --- | --- | --- |
| 1 | Core infrastructure fixes (`app.ts`, `config`, `prisma`, `redis`, `jwt`, `seed`, `checkAuth`, `validateRequest`, `globalErrorHandler`, `bkash`) | `[~]` | `tsc` + `node:test` middleware/auth/config/jwt/bkash tests |
| 2 | Email notifications completion & template fixes (fix broken EJS templates, `sendEmailSafely`, cancellation/refund email, reminder email + cron job) | `[ ]` | `tsc` + render all 9 EJS templates + verify zero backticks & variables |
| 3 | Image/file upload hardening + Medical Record upload (`multer.ts` limits/MIME filters, `user.service.ts`, `doctor.service.ts`, `POST /appointment/:appointmentId/record`) | `[ ]` | `tsc` + Multer filter/size tests + service tests with mocked Cloudinary/Prisma |
| 4 | Downloadable PDF Invoices & Receipts (`src/app/lib/pdf.ts`, safe bKash date parser, confirmation email invoice fix, `GET /api/v1/payment/:paymentId/invoice`) | `[ ]` | `tsc` + real PDFKit buffer verification (`%PDF-`, paid & refunded) + route/ownership test |
| 5 | Domain bug fixes across `auth`, `doctor`, `schedule`, `appointment`, `payment`, `analytics`, `prescription` (including uniform pagination `meta` for frontend TanStack Query readiness) | `[ ]` | `tsc` + service unit tests with mocked Prisma/Redis/fetch |
| 6 | Real-time updates with Socket.IO (`src/app/lib/socket.ts`, `src/server.ts`, emit events on appointment/payment/schedule/prescription/record/doctor changes) | `[ ]` | `tsc` + live ephemeral `http.Server` + `socket.io-client` / raw Engine.IO handshake & event test |
| 7 | Final regression check, Biome lint, full `tsc` build, update `PROJECT_ANALYSIS.md` & frontend TanStack Query guide | `[ ]` | Full test suite + `npm run build` + `npm run lint:check` |

---

## Task 1 — Analysis: Core Infrastructure Fixes

**Files inspected:**
- `src/app.ts` (L12 unused `AuthRoutes`; L54-55 `globalErrorHandler` registered before `notFound`)
- `src/app/middleware/validateRequest.ts` (L13, L22 throw plain `Error` instead of `AppError(400)`)
- `src/app/middleware/globalErrorHandler.ts` (L61-68 mask even operational `AppError` & handled Prisma errors outside `development`; also doesn't handle Multer errors cleanly)
- `src/app/middleware/checkAuth.ts` (L62-77 queries by `{ id, email, name, role }` so name edits invalidate JWTs; misses `isDeleted` and `status === "DELETED"`; checks role from token instead of fresh DB role)
- `src/app/lib/redis.ts` (ignores `config.redis_url`; missing `redisClient.on("error", ...)`)
- `src/app/lib/prisma.ts` (`` `${process.env.DATABASE_URL}` `` turns missing env var into `"undefined"`)
- `src/app/lib/nodemailer.ts` (reads `process.env` directly instead of `config`)
- `src/app/lib/bkash.ts` (L63 recursive call without guard; L75 missing `refresh_token` type check; grant path misses `statusCode !== "0000"`)
- `src/app/utils/jwt.ts` (L6 `expiresIn: SignOptions` should be `SignOptions["expiresIn"]`)
- `src/app/utils/seed.ts` (L122 uses `config.tester_admin_password` instead of `config.tester_doctor_password`; L46/97/160 blindly call `prisma.user.delete` in `catch`; logs full user objects incl. password hashes)

**Fixes planned:**
- Reverse `notFound` and `globalErrorHandler` in `src/app.ts`, remove unused `AuthRoutes` import.
- Throw `AppError(httpStatus.BAD_REQUEST, ...)` in `validateRequest.ts`.
- Keep operational error messages (`AppError`, handled Prisma errors, Multer errors) visible in all environments in `globalErrorHandler.ts`, hiding stack/raw error details outside `development`.
- Fix `checkAuth.ts` to query by `id`, reject missing/`isDeleted`/`status !== ACTIVE` users, and verify `requiredRoles` against the DB user's current `role`.
- Support `config.redis_url` (when set) + `"error"` listener in `redis.ts`.
- Read `config.database_url` with explicit missing-value error in `prisma.ts`? (Keep lazy-safe for `tsc` / module imports, warn/fail only if actually unset at connection time or throw clear error when non-test!) Wait: check `config/index.ts` reads `DATABASE_URL` safely. Use `config.database_url || ""` only or throw if missing when `DATABASE_URL` is undefined — actually in unit tests importing services directly, throwing at module import time breaks mocking, so guard cleanly inside `prisma.ts` using `process.env.DATABASE_URL ?? ""` without `"undefined"` literal.
- Use `config.SMTP_USER` / `config.SMTP_PASSWORD` in `nodemailer.ts`.
- Fix `bkash.ts` recursion guard, `refresh_token` validation, and `statusCode === "0000"` check in `token/grant`.
- Fix `jwt.ts` `expiresIn: SignOptions["expiresIn"]`.
- Fix `seed.ts` `tester_doctor_password`, remove destructive `prisma.user.delete` in `catch` blocks, and omit `password` from logs.

**Result:** _Pending_

---

## Task 2 — Analysis: Email Notifications Completion

**Files inspected:**
- `src/app/templates/appointment-confirmation.ejs` (literal ```` ``` ```` fences around `<body>...</body>`)
- `src/app/templates/forget-password.ejs` (literal ```` ```ejs ```` and ```` ``` ```` fences)
- `src/app/templates/user-registration-otp.ejs` (placeholder `"Your Application Team"` / `"© Your Application"`)
- `src/app/lib/cron.ts` (schedule `*/10 * * * *` vs log `"every 1 hours"`; deletes DB users without deleting Cloudinary assets)
- Missing templates/flows: cancellation + refund email, upcoming appointment reminder email (30 min before start time)

**Fixes planned:**
- Clean up all 3 existing EJS templates (remove literal backticks, use `<%= appName || "PH Healthcare System" %>` safely with fallback so existing callers never crash).
- Create `src/app/lib/email.ts` with `renderAndSendEmail(...)` and `sendEmailSafely(...)` (logs failure cleanly instead of rolling back committed DB/payment writes, returns `{ sent: boolean; error?: string }`).
- Create `src/app/templates/appointment-cancelled.ejs` (handles both refunded and non-refunded cancellations cleanly).
- Create `src/app/templates/appointment-reminder.ejs` (reminds patient of upcoming confirmed appointment with serial number, time, and meeting link).
- Add `startAppointmentReminderCron()` in `src/app/lib/cron.ts` (runs every 5 minutes, finds `CONFIRMED` appointments starting in the next 30–35 minutes, uses Redis key `reminder:appointment:<id>` with 24h TTL to prevent duplicate sends, gracefully skips if Redis/SMTP unavailable).
- Fix `deleteUnverifiedDoctor()` in `src/app/lib/cron.ts` to clean up Cloudinary assets (`imagePublicId`, `resumePublicId`, `additionalFiles`) before deleting unverified doctor users and fix log message.

**Result:** _Pending_

---

## Task 3 — Analysis: Image / File Upload Hardening & Medical Record Upload

**Files inspected:**
- `src/app/lib/multer.ts` (`memoryStorage()` with zero `limits` and zero `fileFilter`)
- `src/app/module/user/user.service.ts` (`resource_type: "auto"`, returns full `User` incl. `password`, deletes old Cloudinary asset outside `try/catch`)
- `src/app/module/user/user.route.ts` (`upload.single("profileImage")`)
- `src/app/module/doctor/doctor.service.ts` (`applyDoctor` returns `password` hash, logs OTP unconditionally, uses `Math.random()`, no Cloudinary cleanup on failure; `updateDoctorProfile` deletes old image BEFORE new upload, uses `||` instead of `??`, desyncs `User.name`/`User.email`)
- `src/app/module/doctor/doctor.route.ts` (`upload.fields(...)`, `upload.single("profilePicture")`)
- `prisma/schema/appointment.prisma` (already has `recordUrl String?` and `recordPublicId String?`)

**Fixes planned:**
- Update `src/app/lib/multer.ts` with strict helpers:
  - `uploadImage`: max 5 MB, allows `image/jpeg`, `image/png`, `image/webp`
  - `uploadDocument`: max 10 MB, allows `application/pdf`, `image/jpeg`, `image/png`, `image/webp`
  - `uploadDoctorApplicationFiles`: max 10 MB per file, allows `application/pdf`, `image/jpeg`, `image/png`, `image/webp`
  - Keep `upload` export (safe default 10 MB + document/image filter) for backward compatibility.
- Create shared Cloudinary helper `src/app/lib/cloudinary.ts` (`uploadBufferToCloudinary`, `safeDestroyCloudinaryAsset`).
- Fix `user.service.ts` (`resource_type: "image"`, `omit: { password: true }`, delete old image AFTER DB update with `safeDestroyCloudinaryAsset`). Fix `user.controller.ts` status `200 OK` on `PATCH`.
- Fix `doctor.service.ts`:
  - `applyDoctor`: normalize email, check licenseNumber uniqueness before uploading, use `generateRandomPassword`, omit `password` from return, gate OTP log to `development`, clean up Cloudinary uploads on DB failure, send email via `sendEmailSafely`.
  - `updateDoctorProfile`: upload new image BEFORE deleting old one (destroy old after DB commit via `safeDestroyCloudinaryAsset`), use `??` instead of `||`, sync `user.name`/`user.email` in the transaction (checking email conflict if changed).
- Add **Medical Record Upload** (`POST /api/v1/appointment/:appointmentId/record` — allowed for `PATIENT` owner and `DOCTOR` owner, uses `uploadDocument.single("record")`): uploads PDF/image to Cloudinary, stores `recordUrl` + `recordPublicId` on `Appointment`, deletes old record safely after commit, emits real-time event `appointment:record-uploaded`.

**Result:** _Pending_

---

## Task 4 — Analysis: Downloadable PDF Invoices & Receipts

**Files inspected:**
- `src/app/module/appointment/appointment.service.ts` (L536-623 generates PDF inline with no `error` listener; `new Date(paymentExecuteTime)` breaks on bKash non-ISO timestamp; PDF is never downloadable from any API)
- `src/app/module/payment/payment.route.ts`, `payment.controller.ts`, `payment.service.ts` (no invoice endpoint; `getMypayment` calls wrong service; ownership checks compare profile ID vs `user.userId`)

**Fixes planned:**
- Create `src/app/lib/pdf.ts`:
  - `parseBkashDate(raw?: string | null): Date | null` — safely parses bKash timestamps like `"2024-01-01T12:00:00:000 GMT+0600"` as well as standard ISO dates.
  - `generateInvoicePdfBuffer(data)` — builds a clean Invoice / Refund Receipt PDF (supports `PAID`, `REFUNDED`, and other states cleanly), attaches `pdfDocument.on("error", reject)`.
  - `generatePrescriptionPdfBuffer(data)` — clean reusable helper with `error` listener.
- Reuse `generateInvoicePdfBuffer` in `bookAppointmentPaymentCallback` AND add `GET /api/v1/payment/:paymentId/invoice` (protected for `PATIENT`, `DOCTOR`, `ADMIN`, `SUPER_ADMIN` with strict ownership check via `patient.userId` / `doctor.userId`). Streams PDF with:
  - `Content-Type: application/pdf`
  - `Content-Disposition: attachment; filename="invoice-<merchantInvoiceNumber>.pdf"`
  - `Content-Length: <buffer.length>`
  - Only allows downloading invoices for `PAID` or `REFUNDED` payments (returns `400 AppError` for `UNPAID`/`FAILED`/`CANCELLED`).

**Result:** _Pending_

---

## Task 5 — Analysis: Domain Bug Fixes & TanStack Query Backend Readiness

**Files inspected & planned fixes:**
- `auth.validation.ts` & `auth.service.ts`: shared password regex (register/login/reset consistent), normalize email across all auth flows, `crypto.randomInt(100000, 1000000)` + hashed/timing-safe OTP helper + attempt lockout (max 5 attempts) + reject existing unverified user with `409`, `googleLogin` checks `email_verified === true` and rejects non-`PATIENT` email collisions cleanly with `403`, allow password reset whenever `user.password !== null`, `/auth/me` includes `doctors: true`, validate `POST /auth/google`.
- `doctor.route.ts` & `doctor.service.ts`: attach `GetSinglePublicDoctorProfileZodSchema` and Zod schemas to `verify-email`, `approve-doctor`, `all-doctors`; fix `getAvailableDoctorToday` (`startDateTime > now` + apply `address`/`qualifications`/`experienceYears` filters); validate `page >= 1`, `1 <= limit <= 100`, allowlisted `sortBy`; prevent `aproveDoctorApplication` from targeting `PENDING` or blocked/deleted users; allow `SUPER_ADMIN` consistently.
- `schedule.route.ts` & `schedule.service.ts`: fix `updateSchedule` self-conflict (`id: { not: schedule.id }`), validate merged `(startDateTime, endDateTime)`, reject equal/past/short schedules (`< 20 min`? Wait — enforce `start < end`, future date, `duration >= 20`, wait check Project Requirements §6.1 says 3–8h: enforce 3–8h? Note in existing tests/Postman people might pass 2h/4h, let's check Postman first before deciding! — Actually check `appointment.service.ts` slots math uses 20 min, we should check Postman `scheduleStartTime`/`EndTime`!), require approved doctor on create, fix `ADMIN`/`SUPER_ADMIN` support across all schedule routes, fix `getScheduleById` IDOR, remove `meetingLink` leak from `getToDaySchedules`, filter `isDeleted: false` in `getAllSchedules`, remove duplicate `Role.DOCTOR`, fix `tatalPages` -> `totalPages` and put pagination in `meta`.
- `appointment.route.ts`, `appointment.controller.ts`, `appointment.service.ts`: fix `cancelAppointment` (`req.body.appointmentId` + Zod validation), only increment `availableSlots` and refund when `CONFIRMED`+`PAID`, verify bKash refund `statusCode === "0000"`, move all bKash HTTP calls + PDF + email OUTSIDE `prisma.$transaction`, fix `BKASH_CALLBACK_URL` construction (`.env.example` + code), add callback idempotency + `availableSlots > 0` atomic guard + monotonic `serialNumber` (`max + 1`), prevent cancelling/failing an already-`PAID` payment via callback query replay, fix `payAppointment` IDOR & guards, fix `bookAppointment` re-booking a `CANCELLED` appointment (update/reopen instead of P2002 crash), fix confirmation email `null` `serialNumber`/`appointmentTime`, fix `updateAppointmentStatus` unconditional write, hide `meetingLink` for unpaid/cancelled appointments in `getMyAppointments`, add `SUPER_ADMIN`, standardize pagination `meta`.
- `payment.route.ts`, `payment.controller.ts`, `payment.service.ts`: add `GET /api/v1/payment/my-payments` (wires dead `getMyPayment`!) while keeping `GET /api/v1/payment/my-payment/:paymentId` fixed, fix `getSinglePayment` ownership checks (`patient.userId` & `doctor.userId`), throw `AppError` instead of `Error`, omit raw `gatewayResponse` for non-admin users, standardize pagination `meta`.
- `analytics.service.ts`: fix `getAdminAnalytics` `totalRefundResult` (`PaymentStatus.REFUNDED`, `_sum.refundAmount`) and remove double-subtraction in both `getAdminAnalytics` and `getDoctorAnalytics`.
- `prescription.service.ts`: narrow `include` in `getSinglePrescription` so patients don't receive doctor's `resume`/`additionalFiles`/`reviewedBy`/`rejectionReason`, clean up Cloudinary PDF if DB update fails, use `sendEmailSafely`.

**Result:** _Pending_

---

## Task 6 — Analysis: Real-Time Updates (Socket.IO)

**Package needed:** `socket.io` (includes TypeScript types).
**Planned architecture:**
- `src/app/lib/socket.ts`:
  - `initSocketServer(httpServer)` attaches Socket.IO with the same CORS allowlist as `src/app.ts`
  - Authenticates connections using JWT from `handshake.auth.token`, `Authorization: Bearer ...`, or `accessToken` cookie; rejects invalid/blocked/deleted users cleanly
  - Joins each socket to `user:<userId>`, `role:<role>`, and optional `doctor:<doctorId>` / `patient:<patientId>` rooms
  - Clients can also subscribe/unsubscribe to public `schedule:<doctorId>` rooms (`schedule:subscribe` / `schedule:unsubscribe`) for live slot updates
  - Exports `emitToUser`, `emitToRole`, `emitToScheduleRoom`, `emitRealtimeEvent` (safe no-op if Socket.IO isn't initialized, e.g., serverless/unit tests)
- `src/server.ts`: wrap `app` in `http.createServer(app)`, initialize Socket.IO, call `httpServer.listen(PORT)`, and call `startAppointmentReminderCron()`.
- Events emitted:
  - `schedule:slot-updated` (after payment confirmation & cancellation of confirmed appointment)
  - `appointment:confirmed` (patient + doctor)
  - `appointment:cancelled` (patient + doctor)
  - `appointment:status-updated` (patient + doctor)
  - `appointment:record-uploaded` (patient + doctor)
  - `prescription:created` (patient + doctor)
  - `doctor:verification-updated` (doctor + admin/super_admin)

**Result:** _Pending_

---

## Task 7 — Out of Scope / Frontend Notes

- **TanStack Query:** Frontend-only library (React/Next.js). This repo is backend-only, so TanStack Query itself is **not** installed here. After Task 5, all APIs will expose consistent `meta` pagination and accurate HTTP status codes/messages ready for TanStack Query on the frontend.
- **Admin / Super Admin Invite Flow (separate `Admin` profile model + `change-password` / `set-password`):** Deferred from this pass because creating a separate `Admin` model requires a Prisma migration against a live PostgreSQL instance (not available on this machine). Documented in `PROJECT_ANALYSIS.md`.
