# PH Healthcare System Backend — Project Analysis & Bug Audit

> **Status Update:** Core bugs, email templates/notifications, upload hardening, medical record upload, downloadable PDF invoices/receipts, domain bug fixes, and Socket.IO real-time updates have since been implemented and verified via static/unit/Socket.IO tests — see [IMPLEMENTATION_PLAN.md](./IMPLEMENTATION_PLAN.md) for current verified status. The sections below preserve the original baseline audit.
>
> **Scope & Verification Note:** This analysis is based on a static inspection of every source file, Prisma schema, migration, email template, configuration file, Postman collection, and documentation file in this repository. In this checkout, `node_modules/`, `.env`, and `src/generated/prisma/` are not present, so `tsc`, Biome lint/format, Prisma generation, and runtime tests were **not** executed.

---

## 1. Project Overview

A REST API backend for an online doctor-consultation platform (`project-ph-healthcare-system-backend`). Patients discover approved doctors, book same-day slots, pay upfront via bKash, receive PDF invoices by email, join online consultation links, and receive digital prescriptions as PDFs.

### Tech Stack

| Layer | Technology |
| --- | --- |
| Runtime / Framework | Node.js, Express `^5.2.1`, TypeScript `^7.0.2` (`nodenext` / `es2023`, `strict: true`) |
| Database / ORM | PostgreSQL (`pg` `^8.22.0`), Prisma `^7.9.1` (`@prisma/adapter-pg`, multi-file schema) |
| Cache / Ephemeral Store | Redis (`redis` `^6.2.1`) — OTPs, pending registrations, bKash tokens |
| Auth | JWT (`jsonwebtoken` `^9.0.3`), `bcryptjs` `^3.0.3`, `google-auth-library` `^11.0.0`, `cookie-parser` |
| Validation | Zod `^4.4.3` |
| Payments | bKash Tokenized Checkout API (`fetch`) |
| File Uploads / Storage | Multer `^2.2.0` (`memoryStorage`), Cloudinary `^2.10.0` |
| Email / PDFs | Nodemailer `^9.0.5` (Gmail service), EJS `^6.0.1`, PDFKit `^0.20.2` |
| Jobs / Tooling | `node-cron` `^4.6.0`, `date-fns` `^4.4.0`, Biome `2.5.7`, `tsx` `^4.23.1` |
| Deployment Target | Vercel (`vercel.json` -> `dist/src/server.js`) |

### Documentation Status Warning

`README.md` is **severely outdated**. It states that only `/auth` is implemented, that `globalErrorHandler` always returns HTTP 500, that there is no request validation, that `BCRYPT_SALT_ROUNDS` is unused, and that `npm run start` runs `tsx`. None of those statements match the current codebase: **8 feature modules** are implemented under `/api/v1`, Zod validation exists (partially), `BCRYPT_SALT_ROUNDS` is wired up, and `npm run start` runs `node dist/src/server.js`.

---

## 2. Architecture & Directory Structure

```text
├── prisma/
│   ├── schema/
│   │   ├── schema.prisma          # generator (prisma-client -> src/generated/prisma, cjs) + postgres datasource
│   │   ├── enums.prisma           # Role, UserStatus, Gender, AuthProvider, AppointmentStatus, PaymentStatus, DoctorVerificationStatus, ScheduleStatus
│   │   ├── user.prisma            # User -> 1:1 Patient?, 1:1 Doctor? (named `doctors`)
│   │   ├── patient.prisma         # Patient (UUIDv7) -> 1:N Appointment
│   │   ├── doctor.prisma          # Doctor -> 1:N schedule, 1:N Appointment
│   │   ├── schedule.prisma        # schedule -> 1:N Appointment
│   │   ├── appointment.prisma     # Appointment -> 1:1 Payment?
│   │   └── payment.prisma         # Payment
│   └── migrations/                # 8 migration folders
├── src/
│   ├── server.ts                  # Connects DB, Redis, Nodemailer; runs 3 seeds & cron; starts HTTP listener
│   ├── app.ts                     # CORS, JSON/urlencoded/cookie parsers, /api/v1 router, error & 404 handlers
│   └── app/
│       ├── config/index.ts        # Loads .env with dotenv override:true
│       ├── interfaces/            # IQuery
│       ├── lib/                   # prisma, redis, bkash, cloudinary, multer, nodemailer, googleAuth, cron
│       ├── middleware/            # checkAuth, validateRequest, validateQuery, globalErrorHandler, notFound
│       ├── router/index.ts        # Mounts 8 module routers under /api/v1
│       ├── templates/             # 7 EJS email templates
│       ├── utils/                 # AppError, catchAsync, jwt, randomPassword, seed, sendResponse
│       └── module/
│           ├── auth/              # Registration + OTP, login, Google OAuth, refresh, forgot/reset password, logout, /me
│           ├── user/              # Profile image upload (interface & validation files are empty)
│           ├── doctor/            # Apply + OTP, admin approve/reject & list, update profile, public doctor listing
│           ├── schedule/          # CRUD, publish, today's schedules
│           ├── appointment/       # Book, pay, cancel/refund, bKash callback, status transitions, listings
│           ├── payment/           # Single/my/all payment listings
│           ├── Prescription/      # Create PDF prescription + email, fetch single prescription (note capitalized folder & route file)
│           └── analytics/         # Patient, doctor, admin dashboards
├── biome.json
├── prisma.config.ts
├── tsconfig.json
├── vercel.json
├── .env.example
├── Healthcare-Backend.postman_collection.json
├── Project Requirements.md
└── README.md
```

---

## 3. API Endpoint Map

Base path: `/api/v1` (plus `GET /` health check).

| Module | Method & Path | Allowed Roles | Validation Middleware | Notes |
| --- | --- | --- | --- | --- |
| Root | `GET /` | Public | — | Welcome JSON |
| Auth | `POST /auth/register` | Public | `validateRequest` | OTP stored in Redis (5m), emails user |
| Auth | `POST /auth/verify-email` | Public | `validateRequest` | Creates `User` + `Patient`, sends tokens & welcome email |
| Auth | `POST /auth/login` | Public | `validateRequest` | Issues access & refresh cookies + JSON |
| Auth | `GET /auth/me` | All 4 roles | — | Includes `patient` only (missing `doctors`) |
| Auth | `POST /auth/refresh-token` | Cookie | — | Reads `req.cookies.refreshToken` |
| Auth | `POST /auth/google` | Public | **Missing** | Patient Google ID token login |
| Auth | `POST /auth/forgot-password` | Public | `validateRequest` | Sends 6-digit OTP (5m TTL) |
| Auth | `POST /auth/reset-password` | Public | `validateRequest` | Verifies OTP & updates password |
| Auth | `POST /auth/logout` | Public | — | Clears cookies only (no token revocation) |
| User | `PATCH /user/profile-image` | All 4 roles | Multer `profileImage` | Leaks `password` hash in response |
| Doctor | `POST /doctor/apply-as-doctor` | Public | Multer + `validateRequest` | `resume` (1) + `additionalFiles` (up to 5) |
| Doctor | `POST /doctor/apply-as-doctor/verify-email` | Public | **Missing** | Verifies doctor email OTP |
| Doctor | `PATCH /doctor/approve-doctor` | `ADMIN`, `SUPER_ADMIN` | **Missing** | Approves/rejects, emails generated password |
| Doctor | `GET /doctor/all-doctors` | `ADMIN`, `SUPER_ADMIN` | **Missing** | Admin filtered list |
| Doctor | `PATCH /doctor/update-doctor-profile` | `DOCTOR` | Multer `profilePicture` + `validateRequest` | Field name differs from `/user/profile-image` |
| Doctor | `GET /doctor/public/doctors` | Public | `validateQuery` | Approved, active, non-deleted doctors |
| Doctor | `GET /doctor/public/doctors/available-today` | Public | `validateQuery` | Ignores some allowed filters |
| Doctor | `GET /doctor/public/doctors/:doctorId` | Public | **Missing** | Schema exists (`GetSinglePublicDoctorProfileZodSchema`) but unused |
| Schedule | `POST /schedule/create-schedule` | `DOCTOR`, `ADMIN` | `validateRequest` | Broken for `ADMIN` |
| Schedule | `GET /schedule/get-schedule` | `DOCTOR`, `ADMIN` | **Missing** | Broken for `ADMIN` |
| Schedule | `GET /schedule/get-all-schedules` | `ADMIN` | **Missing** | Always 404 for `ADMIN`! |
| Schedule | `GET /schedule/get-today-schedules` | `PATIENT`, `DOCTOR`, `ADMIN` | **Missing** | Leaks `meetingLink` |
| Schedule | `GET /schedule/get-schedule/:id` | `DOCTOR`, `ADMIN`, `DOCTOR` | — | Duplicate role; IDOR leak |
| Schedule | `PATCH /schedule/update-schedule/:id` | `DOCTOR`, `ADMIN` | `validateRequest` | Broken same-day check |
| Schedule | `DELETE /schedule/delete-schedule/:id` | `DOCTOR`, `ADMIN` | — | Soft delete; broken for `ADMIN` |
| Schedule | `PATCH /schedule/publish-schedule/:id` | `DOCTOR`, `ADMIN` | — | Broken for `ADMIN` |
| Appointment | `POST /appointment/book-appointment` | `PATIENT` | `validateRequest` | Creates `PENDING` + bKash payment |
| Appointment | `POST /appointment/pay-appointment` | `PATIENT` | **Missing** | Missing ownership check (IDOR) |
| Appointment | `POST /appointment/cancel-appointment` | `PATIENT` | **Missing** | Always fails (body object passed as string ID) |
| Appointment | `GET /appointment/book-appointment/payment/callback` | Public (bKash) | **Missing** | Multiple critical bugs |
| Appointment | `PATCH /appointment/update-appointment-status/:appointmentId` | `DOCTOR` | `validateRequest` | Redundant/buggy status update |
| Appointment | `GET /appointment/my-appointments` | `PATIENT` | **Missing** | Leaks `meetingLink` for unpaid appointments |
| Appointment | `GET /appointment/doctor-appointments` | `DOCTOR` | **Missing** | Paginated list |
| Appointment | `GET /appointment/all-appointments` | `ADMIN` | **Missing** | Excludes `SUPER_ADMIN` |
| Appointment | `GET /appointment/:appointmentId` | `PATIENT`, `DOCTOR`, `ADMIN` | — | Excludes `SUPER_ADMIN` |
| Payment | `GET /payment/my-payment/:paymentId` | `PATIENT`, `ADMIN`, `SUPER_ADMIN` | — | Calls wrong service; broken ownership check |
| Payment | `GET /payment/` | `ADMIN`, `SUPER_ADMIN` | **Missing** | Paginated list |
| Payment | `GET /payment/:paymentId` | All 4 roles | — | Broken ownership check for patient & doctor |
| Prescription | `POST /prescription/` | `DOCTOR` | `validateRequest` | Creates PDF, uploads to Cloudinary, emails patient |
| Prescription | `GET /prescription/:appointmentId` | All 4 roles | — | Returns full appointment + doctor + patient |
| Analytics | `GET /analytics/patient-analytics` | `PATIENT` | — | Counts + paid/refunded sums |
| Analytics | `GET /analytics/doctor-analytics` | `DOCTOR` | — | Double-subtracts refunds |
| Analytics | `GET /analytics/admin-analytics` | `ADMIN`, `SUPER_ADMIN` | — | Always returns `totalRevenue: 0` |

---

## 4. Database Schema Summary

- **`User` (`users`)**: `id` (UUID), `name`, `email` (unique), `password?`, `googleId?` (unique), `provider`, `emailVerified`, `role`, `status`, `needPasswordChange`, `imageUrl?`, `imagePublicId?`, `isDeleted`, `deletedAt?`. Relations: `patient Patient?`, `doctors Doctor?`.
- **`Patient` (`patients`)**: `id` (UUIDv7), `name`, `email` (unique), `contactNumber?`, `address?`, `isDeleted`, `deletedAt?`, `userId` (unique FK -> `users`).
- **`Doctor` (`doctors`)**: `id` (UUID), `name`, `email` (unique), `address?`, `specialization`, `licenseNumber` (unique), `qualifications`, `experienceYears`, `bio?`, `consultationFee?` (`Decimal(10,2)`), `contactNumber?`, `verificationStatus`, `rejectionReason?`, `reviewedBy?`, `reviewedAt?`, `resume?`, `resumePublicId?`, `additionalFiles?` (`Json`), `isDeleted`, `deletedAt?`, `userId` (unique FK -> `users`).
- **`schedule` (`schedules`)**: `id` (UUID), `startDateTime`, `endDateTime`, `totalSlots`, `availableSlots`, `meetingLink?`, `status` (`DRAFT`/`PUBLISHED`), `isDeleted`, `deletedAt?`, `doctorId` (FK -> `doctors`). Unique: `[doctorId, startDateTime, endDateTime]`.
- **`Appointment` (`appointments`)**: `id` (UUID), `status`, `joiningTime?`, `serialNumber?`, `recordUrl?`, `recordPublicId?`, `prescriptionUrl?`, `prescriptionPublicId?`, `patientId`, `doctorId`, `scheduleId`. Uniques: `[patientId, doctorId, scheduleId]` and `[scheduleId, serialNumber, joiningTime]`.
- **`Payment` (`payments`)**: `id` (UUID), `status`, `amount` (`Decimal(10,2)`), `currency` (`"BDT"`), `paymentGateway` (`"bkash"`), `merchantInvoiceNumber` (unique), `bkashPaymentId?` (unique), `bkashTrxId?`, `payerReference?`, `paidAt?` (`String?`), `gatewayResponse?` (`Json`), `refundTrxId?`, `refundAmount?`, `refundReason?`, `refundedAt?` (`String?`), `appointmentId` (unique FK -> `appointments`).

---

## 5. Environment Variables & Integrations

From `.env.example` and `src/app/config/index.ts`:

- **App / Server:** `NODE_ENV`, `PORT`, `APP_NAME`, `APP_URL` (exposed as `config.bak_url`), `FRONTEND_URL`
- **Database:** `DATABASE_URL`
- **Auth:** `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `JWT_ACCESS_EXPIRES_IN`, `JWT_REFRESH_EXPIRES_IN`, `BCRYPT_SALT_ROUNDS`, `GOOGLE_CLIENT_ID`
- **Seed Accounts:** `SUPER_ADMIN_{NAME,EMAIL,PASSWORD}`, `TESTER_ADMIN_{NAME,EMAIL,PASSWORD}`, `TESTER_DOCTOR_{NAME,EMAIL,PASSWORD}`
- **Redis:** `REDIS_URL` (unused in `redis.ts` — see bug below), `REDIS_USERNAME`, `REDIS_PASSWORD`, `REDIS_HOST`, `REDIS_PORT`
- **SMTP:** `SMTP_USER`, `SMTP_PASSWORD`, `SENDER_EMAIL_USER`
- **Cloudinary:** `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`
- **bKash:** `BKASH_BASE_URL`, `BKASH_APP_KEY`, `BKASH_APP_SECRET`, `BKASH_USERNAME`, `BKASH_PASSWORD`, `BKASH_CALLBACK_URL`

---

## 6. Bug, Security & Code Quality Audit

### Critical Bugs (Broken Features / Security Vulnerabilities / Financial Bugs)

| ID | File & Line | Bug / Error | Impact & Root Cause | Fix |
| --- | --- | --- | --- | --- |
| C-01 | `src/app/module/appointment/appointment.controller.ts:34-39`, `appointment.service.ts:297` | `cancelAppointment` receives `req.body` object instead of `appointmentId: string` | Confirmed by Postman (`{"appointmentId": "..."}`): passing an object into `where: { id: appointmentId }` throws `PrismaClientValidationError` on every call. | Validate with Zod and pass `req.body.appointmentId`. |
| C-02 | `src/app/module/appointment/appointment.service.ts:343, 351-401` | `cancelAppointment` unconditionally increments `availableSlots`, refunds unpaid appointments, and ignores bKash refund `statusCode` | `bookAppointment` does not decrement `availableSlots` (only callback does), so cancelling a `PENDING` appointment inflates `availableSlots` above `totalSlots`. It also sends `trxID: null` to bKash refund API (failing and rolling back cancellation), and never checks `bkashRefundPaymentResult.statusCode === "0000"`. Also calls `prisma.payment.findUnique` (L403) instead of `tx.payment.findUnique`. | Only increment `availableSlots` and refund when `appointment.status === CONFIRMED` and `payment.status === PAID`. Validate `statusCode === "0000"` and perform bKash HTTP calls outside `$transaction`. |
| C-03 | `src/app/module/appointment/appointment.service.ts:151, 255`, `.env.example:61` | Wrong bKash `callbackURL` construction | `.env.example` sets `BKASH_CALLBACK_URL=http://localhost:5000/api/v1/payment/bkash/callback`, and code appends `/appointment/book-appointment/payment/callback`, producing a 404 double-path URL. | Use `${config.bak_url}/api/v1/appointment/book-appointment/payment/callback` or store only the base API URL in `BKASH_CALLBACK_URL`. |
| C-04 | `src/app/module/appointment/appointment.service.ts:414-662` | bKash payment callback lacks idempotency, state guards, and safe transaction boundaries | (a) Anyone with a `paymentID` can hit `?paymentID=X&status=cancel` or `status=failure` and overwrite a `PAID` payment. (b) No check for `availableSlots <= 0` (overselling). (c) Calling bKash execute, PDF generation, and `sendMail` inside `prisma.$transaction` can roll back DB updates **after** bKash captures payment (or hit 5s timeout). (d) Cancelling an earlier appointment + decrement/increment causes `serialNumber = (totalSlots - availableSlots) + 1` to collide on `unique_serial_number_per_schedule`. | Execute bKash outside the transaction, guard against already-`PAID`/processed payments, atomically decrement `availableSlots` where `gt: 0`, compute `serialNumber` monotonically (`max(serialNumber) + 1`), and generate/send PDF+email after commit. |
| C-05 | `src/app/module/appointment/appointment.service.ts:201-294` | `payAppointment` IDOR & missing guards | Never verifies the requesting patient owns the appointment; any patient can overwrite another patient's `bkashPaymentId` and initiate payment. Also ignores schedule publish/start/deleted/slot status. | Require `appointment.patient.userId === user.userId`, check `schedule` eligibility and `availableSlots > 0`, and check existing `payment.status`. |
| C-06 | `src/app/module/payment/payment.controller.ts:8-19`, `payment.service.ts:130-138` | `getMypayment` calls wrong service; `getSinglePayment` ownership checks always fail | Controller calls `getSinglePayment` instead of `getMyPayment` (leaving `getMyPayment` dead code). In `getSinglePayment`, `patient.id !== user.userId` compares `Patient.id` to `User.id`, and `doctorId !== user.userId` compares `Doctor.id` to `User.id`. Patients and doctors are always denied access to their own payments. | Fix `getMypayment` route/controller, select `patient.userId` and `doctor.userId`, and compare against `user.userId`. |
| C-07 | `src/app/module/analytics/analytics.service.ts:55-76` | Admin `totalRevenue` is **always `0`** | `totalRefundResult` queries `status: PaymentStatus.PAID` (copy-paste error) instead of `PaymentStatus.REFUNDED`, so `totalRevenue = paidSum - paidSum = 0`. | Query `PaymentStatus.REFUNDED` (using `_sum.refundAmount`) for `totalRefunded`, and do not subtract it from `PAID` revenue. |
| C-08 | `src/app/module/analytics/analytics.service.ts:199-225` | Doctor analytics double-subtracts refunds | Refunded payments have `status: REFUNDED`, so the `PAID` aggregate already excludes them. Subtracting `totalDoctorRefunded` from `PAID` makes earnings too low or **negative**. (Same double-subtraction will affect admin analytics once C-07 is fixed.) | Remove the subtraction (or sum `PAID + REFUNDED` before subtracting `refundAmount`). |
| C-09 | `src/app/module/schedule/schedule.service.ts:309-325` | `updateSchedule` always throws `409 Conflict` for same-day updates | The duplicate-date query does not exclude `id: { not: schedule.id }`, so any update keeping the same date matches itself and fails. | Add `id: { not: schedule.id }` to the `where` clause. |
| C-10 | `src/app/module/schedule/schedule.service.ts:24, 88, 145, 248, 360, 410` | All `ADMIN` schedule routes always return `404 Doctor not found` | Routes allow `Role.ADMIN` (and `/get-all-schedules` is `ADMIN`-only), yet all service methods call `prisma.doctor.findUnique({ where: { userId: user.userId } })` and throw if not found. | Branch by `user.role` (skip doctor lookup for `ADMIN`/`SUPER_ADMIN`; accept explicit `doctorId` when creating on behalf of a doctor). |
| C-11 | `src/app/utils/seed.ts:122` | `seedTesterDoctor` uses `config.tester_admin_password` | Copy-paste error ignores `config.tester_doctor_password` completely. | Change to `config.tester_doctor_password`. |
| C-12 | `src/app/module/user/user.service.ts:38`, `src/app/module/doctor/doctor.service.ts:161` | Password hashes leaked in API responses | `uploadProfileImage` (`prisma.user.update`) and `applyDoctor` (`prisma.user.create`) omit `omit: { password: true }`, returning bcrypt password hashes to clients. | Add `omit: { password: true }` (or explicit `select`) to both queries. |
| C-13 | `src/app/module/schedule/schedule.service.ts:221-241, 463-532`, `appointment.service.ts:763-779` | Unauthorized `meetingLink` and PII exposure | `getScheduleById` has no ownership check (IDOR: any doctor can read any other doctor's `meetingLink` and patient list). `getToDaySchedules` returns `meetingLink` to any patient. `getMyAppointments` returns `meetingLink` for `PENDING` (unpaid) and `CANCELLED` appointments. | Enforce ownership in `getScheduleById`; exclude `meetingLink` from `getToDaySchedules` and from unpaid/cancelled appointments in `getMyAppointments`. |
| C-14 | `src/app/module/doctor/doctor.service.ts:100, 143` & `src/app/lib/multer.ts:3-4` | Insecure uploads, unconditional OTP log, weak password RNG | `multer.memoryStorage()` has no `limits` (OOM DoS) or `fileFilter` (arbitrary file upload). `applyDoctor` logs OTP unconditionally in production and uses `Math.random()` instead of `generateRandomPassword`. | Add Multer size limits + MIME allowlist (and `resource_type: "image"` for profile images); gate OTP logging to dev; use `crypto`. |
| C-15 | `src/app/lib/redis.ts:4-11` | Ignores `REDIS_URL` and lacks error handler | `.env.example` and `server.ts` support `REDIS_URL`, but `redis.ts` only passes host/port/username/password. Missing `redisClient.on("error", ...)` can crash Node on connection errors. Also lacks TLS config for `rediss://`. | Pass `{ url: config.redis_url }` when set and attach an `"error"` listener. |

### High Severity Bugs

| ID | File & Line | Bug / Error | Impact & Root Cause | Fix |
| --- | --- | --- | --- | --- |
| H-01 | `src/app/module/appointment/appointment.service.ts:613-614` | Confirmation email shows `null` serial number & time | `ejs.renderFile` reads `appointment.serialNumber` and `appointment.joiningTime` from the pre-update query result instead of the newly computed `serailNumber` and `joiningTime`. | Pass the updated appointment record's values (or local variables). |
| H-02 | `src/app/module/appointment/appointment.service.ts:714-734` | `updateAppointmentStatus` writes `ONGOING` unconditionally | Always runs `prisma.appointment.update({ status: ONGOING })` before checking `if (appointment.status === ONGOING)` — even when the request is invalid (throwing 400 after writing) or transitioning `ONGOING -> COMPLETED` (2 writes). | Use `if (appointment.status === CONFIRMED) { ... update to ONGOING } else if (appointment.status === ONGOING) { ... update to COMPLETED }`. |
| H-03 | `src/app/module/appointment/appointment.service.ts:62-91`, `prisma/schema/appointment.prisma:20` | Patients can never re-book after cancelling | `@@unique([patientId, doctorId, scheduleId])` blocks creating a new row when a `CANCELLED` row exists, throwing P2002 Duplicate Key Error. | Re-open/update the cancelled row or drop the unconditional unique constraint in favor of a partial unique index (`WHERE status != 'CANCELLED'`). |
| H-04 | `src/app/module/doctor/doctor.service.ts:545-560` | `updateDoctorProfile` uses `||` instead of `??` & desyncs `User` | Falsy values (`0`, `""`) are ignored, so `experienceYears: 0` or `consultationFee: 0` cannot be saved. Updating `name`/`email` only updates `Doctor`, leaving `User.name` and `User.email` out of sync. | Use `??` for updates and sync `user.name`/`user.email` inside the transaction (with email uniqueness + re-verification). |
| H-05 | `src/app/module/doctor/doctor.service.ts:495-497` | Old profile picture deleted before new upload succeeds | If Cloudinary upload or DB transaction fails, the doctor permanently loses their existing profile image. | Upload first, update DB in transaction, then delete the old asset in a `try/catch`. |
| H-06 | `src/app/module/schedule/schedule.service.ts:32-44, 282-304` | Schedule time validation gaps | `createSchedule` allows `startDateTime === endDateTime`, past dates, durations `< 20 min` (`totalSlots: 0`), and unapproved doctors. `updateSchedule` only checks `isAfter`/`isSameDay` when **both** timestamps are supplied — partial updates bypass validation and can produce negative `totalSlots`. | Validate the merged `(start, end)` pair in `updateSchedule`; enforce `start < end`, future date, `duration >= 180 && <= 480` min (per requirements), and `APPROVED` doctor status. |
| H-07 | `src/app/middleware/checkAuth.ts:62-77` | Soft-deleted users can still authenticate; `name` change breaks JWTs | Checks `user.status === "BLOCKED"`, ignoring `user.isDeleted` and `user.status === "DELETED"`. Also queries `findUnique({ where: { id, email, name, role } })`, invalidating active sessions when a user updates their `name`. | Look up by `id` only, verify `isDeleted === false` and `status === ACTIVE`, and check the fresh DB `role` instead of only the token claim. |
| H-08 | `src/app/middleware/validateRequest.ts:13, 22`, `payment.service.ts:18, 127, 131, 136` | Operational errors thrown as plain `Error` (HTTP 500) | Validation failures and payment auth/not-found errors return `500 Internal Server Error` and trigger unexpected error logs. | Throw `new AppError(httpStatus.BAD_REQUEST / NOT_FOUND / FORBIDDEN, ...)`. |
| H-09 | `src/app/middleware/globalErrorHandler.ts:61-68` | Production hides operational `AppError` messages | Whenever `NODE_ENV !== "development"`, even `400`/`401`/`403`/`404` `AppError` responses return `name: "Internal Server Error"` and `message: "Internal Server Error"`. | Return `errorMessage` and `errorName` for operational `AppError` and handled Prisma errors in all environments; hide only unexpected 500 details. |
| H-10 | `src/app/module/auth/auth.service.ts:96, 505, 560`, `doctor.service.ts:38, 165` | Email normalization mismatch | `registerPatient` and `loginUser` call `.trim().toLowerCase()`, while `verifyRegistrationEmail`, `forgotPassword`, `resetPassword`, `applyDoctor`, and `verifyDoctorEmail` do not — mixed-case emails fail Redis OTP lookup. | Normalize email (`trim().toLowerCase()`) in a shared helper or Zod schema. |
| H-11 | `src/app/module/auth/auth.validation.ts:6-15, 28-35` | Registration/login password regex mismatch | Registration doesn't require `[a-z]` and caps length at 20; login requires `[a-z]` and has no max. A user registering with `PASSWORD1!` can never log in. | Reuse one shared password schema across register, login, and reset. |
| H-12 | `src/app/module/auth/auth.service.ts:264-380` | `googleLogin` security & non-patient collision bugs | Does not check `googleIdTokenPayload.email_verified === true` (account takeover risk). If an existing `DOCTOR`/`ADMIN`/`SUPER_ADMIN` uses Google login with the same email, lookup misses and `create` fails with P2002. Linking Google sets `provider: GOOGLE`, locking credential users out of `forgotPassword`/`resetPassword`. | Require `email_verified === true`; look up by `email` first and reject non-`PATIENT` roles cleanly with `403`; allow password reset whenever `user.password !== null`. |
| H-13 | `src/app/utils/seed.ts:46, 97, 160` | Seed `catch` blocks blindly call `prisma.user.delete` | On missing env vars or DB errors, deleting a non-existent user throws P2025 (masking the real error) — or can delete a pre-existing user on role mismatch. Also logs full created user objects (including password hashes). | Remove destructive `delete` in `catch` blocks and omit `password` from logs. |
| H-14 | `src/app/templates/appointment-confirmation.ejs:10, 263`, `forget-password.ejs:1, 111` | Literal Markdown triple backticks inside EJS HTML templates | Rendered emails output ```` ``` ```` / ```` ```ejs ```` as visible text. | Remove the backtick fence lines. |
| H-15 | `src/app/lib/bkash.ts:75, 113-118, 63` | bKash token helper missing validations & recursion guard | Refresh path stores `refresh_token` without validating it's a string; grant path doesn't check `statusCode === "0000"`; failed refresh recursively calls `getBkashIdToken()` without a retry guard. | Validate `statusCode === "0000"` and string fields; refactor recursion into a direct fallback grant. |
| H-16 | `src/server.ts` + `vercel.json` | Serverless deployment mismatch | `vercel.json` routes traffic to `dist/src/server.js`, yet `server.ts` runs blocking startup logic (`redisClient.connect`, `transporter.verify`, 3 seeds, `node-cron`, `app.listen()`) and does not export `app`. `node-cron` does not work on serverless Vercel. | Split local listener vs serverless handler, export `app`, and move cron jobs to Vercel Cron or an external scheduler. |
| H-17 | `src/app/module/Prescription/prescription.service.ts:125-145`, `doctor.service.ts:276-306`, `auth.service.ts:159-175` | Email sent after DB commit without rollback/retry handling | If `transporter.sendMail` fails: prescription is stuck returning `409 Conflict` on retry; approved doctor has an unknown random password; verified patient gets `500` with no tokens and deleted Redis keys. | Wrap email delivery with error handling/logging (or outbox/retry queue) so committed actions still return success with a warning, or allow resending. |

### Medium Severity Bugs

| ID | File & Line | Bug / Error | Fix |
| --- | --- | --- | --- |
| M-01 | `src/app/module/auth/auth.service.ts:48, 528`, `doctor.service.ts:132` | No OTP rate limiting, attempt lockout, or hashed/timing-safe comparison; `randomInt(100000, 999999)` excludes `999999` | Use `crypto.randomInt(100000, 1000000)`, store hashed OTPs with attempt counter (e.g., max 5 attempts) and resend cooldown, compare via `crypto.timingSafeEqual`. |
| M-02 | `src/app/module/auth/auth.service.ts:433-444` | `/auth/me` includes `patient: true` only; doctors don't receive their `doctors` profile | Include `doctors: true` (or conditionally include based on role). |
| M-03 | `src/app/module/auth/auth.service.ts:98-115` | `verifyRegistrationEmail` doesn't reject existing unverified users, falling through to P2002 | Throw `409 Conflict` if `user` already exists in DB. |
| M-04 | `src/app/module/doctor/doctor.service.ts:703-715 vs 838-845` | `getAvailableDoctorToday` checks `endDateTime > now` while `getSinglePublicDoctorProfile` checks `startDateTime > now` | Align both to `startDateTime > now` (matches Requirements §7.1). |
| M-05 | `src/app/module/doctor/doctor.service.ts:680-740` | `getAvailableDoctorToday` ignores `address`, `qualifications`, and `experienceYears` filters despite validating them | Apply all filter fields supported by `GetPublicDoctorListZodSchema`. |
| M-06 | `src/app/module/doctor/doctor.route.ts:26-41, 61-65`, `schedule.route.ts`, `appointment.route.ts`, `payment.route.ts`, `auth.route.ts:31` | Missing `validateRequest` / `validateQuery` on multiple routes; unvalidated `sortBy` passed to Prisma `orderBy`; regex `/^\d+$/` allows `page=0` / `limit=0` (`Infinity`/`NaN`/negative `skip`) | Attach Zod schemas (including `GetSinglePublicDoctorProfileZodSchema`), allowlist `sortBy`, enforce `page >= 1` and `1 <= limit <= 100`. |
| M-07 | `src/app/module/schedule/schedule.service.ts:144-218` | `getAllSchedules` does not filter `isDeleted: false` | Add `{ isDeleted: false }` unless explicitly queried. |
| M-08 | `src/app/module/doctor/doctor.service.ts:227-266` | `aproveDoctorApplication` doesn't reject `verificationStatus: "PENDING"` or blocked/deleted doctor user accounts | Restrict allowed target statuses to `APPROVED`/`REJECTED` via Zod and verify `user.status === ACTIVE && !user.isDeleted`. |
| M-09 | `src/app/module/doctor/doctor.service.ts:165-208` | Unverified doctor OTP expiry message tells user to re-apply, but DB row blocks re-application for up to ~1 hour (until cron runs) | Allow re-applying / resending OTP for unverified expired applications, or clean up on expiry. |
| M-10 | `src/app/module/appointment/appointment.service.ts:470-480, 588` | `statusMessage` in redirect URL is not `encodeURIComponent`-encoded; `new Date(paymentExecuteTime)` may produce `Invalid Date` for bKash's non-ISO timestamp format | Encode query params with `encodeURIComponent` / `URLSearchParams` and parse bKash timestamps safely. |
| M-11 | `src/app/module/appointment/appointment.service.ts:535-545`, `prescription.service.ts:56-60` | `pdfReadyPromise` never attaches an `error` listener on `pdfDocument` (can hang forever on PDFKit error); default Helvetica font cannot render Unicode/Bengali names | Attach `pdfDocument.on("error", reject)` and embed a Unicode font if non-Latin names are expected. |
| M-12 | `src/app/lib/cron.ts:6-32` | Cron deletes unverified doctor DB rows without deleting uploaded Cloudinary files; log says `"every 1 hours"` while schedule is `*/10 * * * *` | Fetch matching docs and delete Cloudinary assets first; fix log message. |
| M-13 | `src/app/module/appointment/appointment.route.ts:49, 54`, `schedule.route.ts` | `Role.SUPER_ADMIN` cannot access `/schedule/*`, `/appointment/all-appointments`, or `/appointment/:appointmentId` | Add `Role.SUPER_ADMIN` wherever `Role.ADMIN` is permitted. |
| M-14 | `src/app/utils/jwt.ts:6` | `expiresIn: SignOptions` is mistyped (forces `as SignOptions` casts everywhere) | Change to `expiresIn: SignOptions["expiresIn"]`. |
| M-15 | `src/app/module/auth/auth.service.ts` & `doctor.service.ts` | `startOfDay` / `isSameDay` rely on server local timezone (UTC in cloud vs UTC+6 in Bangladesh) | Normalize business dates using an explicit timezone (e.g., `Asia/Dhaka`). |
| M-16 | `src/app/module/doctor/doctor.service.ts:45-100`, `prescription.service.ts:102-125` | Orphaned Cloudinary uploads if DB `create`/`update` fails (e.g., duplicate `licenseNumber`) | Validate uniqueness before uploading, and destroy uploaded assets in `catch` if DB write fails. |

### Low Severity / Code Quality Issues

- **`src/app.ts:12, 54-55`:** Unused import `AuthRoutes`; `globalErrorHandler` is registered before `notFound` (reverse of standard Express order).
- **`src/app/config/index.ts:4, 10`:** Uses `override: true` (can override platform env vars if `.env` exists); no startup env validation; typo `bak_url`.
- **`src/app/lib/prisma.ts:5`:** `` `${process.env.DATABASE_URL}` `` silently turns `undefined` into `"undefined"`.
- **`src/app/lib/nodemailer.ts:6-7`:** Reads `process.env` directly instead of `config`.
- **`src/app/module/schedule/schedule.controller.ts:29, 53`, `schedule.service.ts:140, 217`:** Typo `tatalPages`; inconsistent pagination shape (`meta` vs nested inside `data` across `schedule`, `appointment`, `payment`).
- **`src/app/module/schedule/schedule.route.ts:36`:** Duplicate `Role.DOCTOR` in `auth(Role.DOCTOR, Role.ADMIN, Role.DOCTOR)`.
- **`src/app/module/doctor/doctor.controller.ts:19`:** Dead check `if (!additionalFiles)` (always truthy because `additionalFiles` defaults to `[]`).
- **`src/app/module/doctor/doctor.service.ts:210` & `prescription.interface.ts:1`:** Typos `aproveDoctorApplication`, `IMedicene`, `serailNumber`, `allreadyBookedSlots`.
- **`src/app/module/appointment/appointment.controller.ts:42`:** Trailing/misleading message `"Appointment Cancelled Successfully and Refund "`.
- **`src/app/module/appointment/appointment.service.ts:686`:** Misleading message `"you can only update it to confirmed"` (status schema only allows `ONGOING` / `COMPLETED`).
- **`src/app/module/user/user.controller.ts:15`:** Returns `201 Created` for a `PATCH` endpoint; `user.interface.ts` and `user.validation.ts` are empty.
- **`src/app/module/payment/payment.controller.ts:24`:** Unused variable `user`.
- **`src/app/module/auth/auth.interface.ts:1`, `doctor.route.ts:12`, `appointment.service.ts:6`:** Import enums from `generated/prisma/browser` instead of `generated/prisma/enums`.
- **`src/app/module/Prescription/Prescription.route.ts`:** Capitalized folder and route filename (inconsistent with all other modules; risky on case-sensitive Linux/Vercel if imports drift).
- **`src/app/templates/user-registration-otp.ejs`:** Placeholder branding `"Your Application Team"` / `"© Your Application"`.
- **`biome.json:12, 34`:** Typo `"!src/genrated"` (should be `"!src/generated"`).
- **`package.json`:** `"build": "tsc"` does not run `prisma generate`; `"test"` is a placeholder (`exit 1`) with zero automated tests.
- **`prisma/schema/`:** Lowercase `model schedule`, plural 1:1 `User.doctors`, `Payment.paidAt` / `refundedAt` stored as `String?`, unused `Gender` / `PaymentStatus.COMPLETED` / extra `AuthProvider` values.
- **`README.md`:** Heavily outdated relative to current code.

---

## 7. Requirements Gaps (`Project Requirements.md` vs Current Code)

1. **No Admin / Super Admin management module:** Cannot create Admins/Super Admins (with org email + personal email welcome flow), or block/unblock Admins, Super Admins, Doctors, or Patients.
2. **No Change Password endpoint** (logged-in users) and **no Set Password endpoint** (Google-only patients).
3. **`needPasswordChange` is never enforced** anywhere after first login.
4. **No Patient profile update/medical-info fields** or patient management endpoints.
5. **Schedule rules partially missing:** 3–8 hour min/max duration not enforced; published schedule date locking not enforced; approved-doctor check missing; requirements allow editing `meetingLink` after booking while code locks all updates once booked.
6. **Abandoned `PENDING` appointments never expire:** No cleanup job releases/removes unpaid `PENDING` bookings (which permanently block re-booking that schedule).
7. **Booking lifecycle differs from spec:** Spec creates appointment only *after* payment with status `booked`; code creates `PENDING` before payment and transitions to `CONFIRMED`.
8. **Doctor/Admin logout doesn't revoke refresh tokens** (stateless JWTs remain valid until expiry).

---

## 8. Recommended Fix Priority

1. **Immediate (Production Blockers & Security):** C-01 (cancel body/ID mismatch), C-02 (cancel/refund/slots logic), C-03 (bKash callback URL), C-04 (callback idempotency, serial collision, txn boundary), C-05 (`payAppointment` IDOR), C-06 (payment ownership + wrong controller), C-12 (password hash leaks), C-13 (`meetingLink` leaks / schedule IDOR), C-14 (Multer limits + OTP log).
2. **High (Broken Core Features & Data Integrity):** C-07 & C-08 (analytics revenue/refund math), C-09 (`updateSchedule` self-conflict), C-10 (Admin schedule routes), C-11 (`seedTesterDoctor` password), C-15 (`REDIS_URL` & error listener), H-01 to H-17.
3. **Medium (Reliability & Consistency):** M-01 through M-16 (OTP hardening, timezone handling, Zod validation on all routes, `SUPER_ADMIN` access, Cloudinary cleanup).
4. **Cleanup & Hardening:** Fix `biome.json`, add `prisma generate` to build, split Vercel serverless entry point, update `README.md`, add automated integration tests, and implement missing requirements from `Project Requirements.md`.
