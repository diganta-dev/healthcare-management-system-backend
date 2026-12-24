import assert from "node:assert/strict";
import http from "node:http";
import { after, before, describe, it } from "node:test";
import bcrypt from "bcryptjs";
import {
	AppointmentStatus,
	AuthProvider,
	DoctorVerificationStatus,
	PaymentStatus,
	Role,
	ScheduleStatus,
	UserStatus,
} from "../src/generated/prisma/enums";
import app from "../src/app";
import config from "../src/app/config";
import { cloudinaryConfig } from "../src/app/lib/cloudinary";
import { googleClient } from "../src/app/lib/googleAuth";
import { transporter } from "../src/app/lib/nodemailer";
import { prisma } from "../src/app/lib/prisma";
import redisClient from "../src/app/lib/redis";
import { jwtUtils } from "../src/app/utils/jwt";
import { hashOtp } from "../src/app/utils/otp";

const realFetch = globalThis.fetch.bind(globalThis);

const IDS = {
	patientUser: "11111111-1111-4111-8111-111111111111",
	patientProfile: "11111111-1111-4111-8111-111111111112",
	doctorUser: "22222222-2222-4222-8222-222222222221",
	doctorProfile: "22222222-2222-4222-8222-222222222222",
	adminUser: "33333333-3333-4333-8333-333333333331",
	superAdminUser: "44444444-4444-4444-8444-444444444441",
	schedule: "55555555-5555-4555-8555-555555555551",
	appointment: "66666666-6666-4666-8666-666666666661",
	payment: "77777777-7777-4777-8777-777777777771",
};

const futureStart = () => new Date(Date.now() + 2 * 60 * 60 * 1000);
const futureEnd = () => new Date(Date.now() + 5 * 60 * 60 * 1000);

describe("All 47 Express HTTP Routes End-to-End (Mocked External I/O)", () => {
	let server: http.Server;
	let baseUrl: string;
	let tokens: Record<Role, string>;
	let refreshToken: string;
	const redisStore = new Map<string, string>();
	const originals: Array<() => void> = [];

	const save = <T extends object, K extends keyof T>(obj: T, key: K, mock: unknown) => {
		const prev = obj[key];
		(obj as Record<keyof T, unknown>)[key] = mock;
		originals.push(() => {
			(obj as Record<keyof T, unknown>)[key] = prev;
		});
	};

	const usersById: Record<string, Record<string, unknown>> = {};
	let hashedPwd: string;

	before(async () => {
		hashedPwd = await bcrypt.hash("Password@123", 4);

		save(config, "jwt_access_secret", "route-test-access-secret");
		save(config, "jwt_refresh_secret", "route-test-refresh-secret");
		save(config, "jwt_access_expires_in", "1h");
		save(config, "jwt_refresh_expires_in", "7d");
		save(config, "bcrypt_salt_rounds", "4");
		save(config, "node_env", "production");
		save(config, "frontend_url", "http://localhost:3000");
		save(config, "app_url", "http://localhost:5000");
		save(config, "bkash_base_url", "https://bkash.mock");
		save(config, "bkash_callback_url", "http://localhost:5000/api/v1");
		save(config, "SENDER_EMAIL_USER", "noreply@test.com");

		Object.assign(usersById, {
			[IDS.patientUser]: {
				id: IDS.patientUser,
				name: "Alice Patient",
				email: "patient@test.com",
				password: hashedPwd,
				googleId: null,
				provider: AuthProvider.CREDENTIAL,
				emailVerified: true,
				role: Role.PATIENT,
				status: UserStatus.ACTIVE,
				isDeleted: false,
				patient: { id: IDS.patientProfile, userId: IDS.patientUser, name: "Alice Patient", email: "patient@test.com" },
				doctors: null,
			},
			[IDS.doctorUser]: {
				id: IDS.doctorUser,
				name: "Dr. Smith",
				email: "doctor@test.com",
				password: hashedPwd,
				googleId: null,
				provider: AuthProvider.CREDENTIAL,
				emailVerified: true,
				role: Role.DOCTOR,
				status: UserStatus.ACTIVE,
				isDeleted: false,
				patient: null,
				doctors: { id: IDS.doctorProfile, userId: IDS.doctorUser, name: "Dr. Smith", email: "doctor@test.com" },
			},
			[IDS.adminUser]: {
				id: IDS.adminUser,
				name: "Admin User",
				email: "admin@test.com",
				password: hashedPwd,
				googleId: null,
				provider: AuthProvider.CREDENTIAL,
				emailVerified: true,
				role: Role.ADMIN,
				status: UserStatus.ACTIVE,
				isDeleted: false,
			},
			[IDS.superAdminUser]: {
				id: IDS.superAdminUser,
				name: "Super Admin",
				email: "super@test.com",
				password: hashedPwd,
				googleId: null,
				provider: AuthProvider.CREDENTIAL,
				emailVerified: true,
				role: Role.SUPER_ADMIN,
				status: UserStatus.ACTIVE,
				isDeleted: false,
			},
		});

		tokens = {
			[Role.PATIENT]: jwtUtils.createToken(
				{ userId: IDS.patientUser, email: "patient@test.com", name: "Alice Patient", role: Role.PATIENT },
				config.jwt_access_secret,
				"1h",
			),
			[Role.DOCTOR]: jwtUtils.createToken(
				{ userId: IDS.doctorUser, email: "doctor@test.com", name: "Dr. Smith", role: Role.DOCTOR },
				config.jwt_access_secret,
				"1h",
			),
			[Role.ADMIN]: jwtUtils.createToken(
				{ userId: IDS.adminUser, email: "admin@test.com", name: "Admin User", role: Role.ADMIN },
				config.jwt_access_secret,
				"1h",
			),
			[Role.SUPER_ADMIN]: jwtUtils.createToken(
				{ userId: IDS.superAdminUser, email: "super@test.com", name: "Super Admin", role: Role.SUPER_ADMIN },
				config.jwt_access_secret,
				"1h",
			),
		};
		refreshToken = jwtUtils.createToken(
			{ userId: IDS.patientUser, email: "patient@test.com", name: "Alice Patient", role: Role.PATIENT },
			config.jwt_refresh_secret,
			"7d",
		);

		// Mock Redis
		save(redisClient, "get", async (k: string) => redisStore.get(k) ?? null);
		save(redisClient, "set", async (k: string, v: string) => {
			redisStore.set(k, v);
			return "OK";
		});
		save(redisClient, "del", async (k: string) => (redisStore.delete(k) ? 1 : 0));
		save(redisClient, "ttl", async () => 3600);

		// Mock Nodemailer
		save(transporter, "sendMail", async () => ({ messageId: "mock-mail" }));

		// Mock Cloudinary
		save(cloudinaryConfig.uploader, "upload_stream", (_opts: unknown, cb: (e: unknown, r: unknown) => void) => ({
			end: () =>
				cb(null, {
					secure_url: "https://res.cloudinary.com/demo/file.pdf",
					public_id: "demo/file_1",
				}),
		}));
		save(cloudinaryConfig.uploader, "destroy", async () => ({ result: "ok" }));

		// Mock Google OAuth
		save(googleClient, "verifyIdToken", async () => ({
			getPayload: () => ({
				sub: "google-sub-1",
				email: "gpatient@test.com",
				email_verified: true,
				name: "Google Patient",
			}),
		}));

		// Mock external bKash fetch calls while forwarding local HTTP test requests
		save(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			if (url.startsWith("https://bkash.mock")) {
				if (url.includes("/token/grant") || url.includes("/token/refresh")) {
					return new Response(
						JSON.stringify({ statusCode: "0000", id_token: "bk-id-tok", refresh_token: "bk-ref-tok" }),
						{ status: 200, headers: { "Content-Type": "application/json" } },
					);
				}
				if (url.includes("/checkout/create")) {
					return new Response(
						JSON.stringify({
							statusCode: "0000",
							paymentID: "BPAY-MOCK-1",
							bkashURL: "https://bkash.mock/pay/BPAY-MOCK-1",
							merchantInvoiceNumber: IDS.appointment,
							amount: "500.00",
						}),
						{ status: 200, headers: { "Content-Type": "application/json" } },
					);
				}
				if (url.includes("/checkout/execute")) {
					return new Response(
						JSON.stringify({
							statusCode: "0000",
							paymentID: "BPAY-MOCK-1",
							trxID: "TRX-MOCK-1",
							merchantInvoiceNumber: IDS.appointment,
							amount: "500.00",
							paymentExecuteTime: "2026-12-24T12:00:00:000 GMT+0600",
						}),
						{ status: 200, headers: { "Content-Type": "application/json" } },
					);
				}
				if (url.includes("/payment/refund")) {
					return new Response(
						JSON.stringify({
							statusCode: "0000",
							refundTrxID: "REF-MOCK-1",
							completedTime: "2026-12-24T12:15:00:000 GMT+0600",
							amount: "500.00",
						}),
						{ status: 200, headers: { "Content-Type": "application/json" } },
					);
				}
			}
			return realFetch(input, init);
		});

		const baseDoctor = {
			id: IDS.doctorProfile,
			userId: IDS.doctorUser,
			name: "Dr. Smith",
			email: "doctor@test.com",
			specialization: "Cardiology",
			licenseNumber: "DMC-1234",
			qualifications: "MBBS, MD",
			experienceYears: 8,
			bio: "Heart specialist",
			consultationFee: { toString: () => "500.00" },
			contactNumber: "01711111111",
			address: "Dhaka",
			verificationStatus: DoctorVerificationStatus.APPROVED,
			rejectionReason: null,
			isDeleted: false,
			user: {
				id: IDS.doctorUser,
				name: "Dr. Smith",
				email: "doctor@test.com",
				emailVerified: true,
				status: UserStatus.ACTIVE,
				isDeleted: false,
				imageUrl: "",
				imagePublicId: "",
			},
			schedules: [],
		};

		const baseSchedule = {
			id: IDS.schedule,
			doctorId: IDS.doctorProfile,
			startDateTime: futureStart(),
			endDateTime: futureEnd(),
			totalSlots: 9,
			availableSlots: 8,
			meetingLink: "https://meet.google.com/abc-defg-hij",
			status: ScheduleStatus.PUBLISHED,
			isDeleted: false,
			doctor: baseDoctor,
			appointments: [],
		};

		const basePatient = {
			id: IDS.patientProfile,
			userId: IDS.patientUser,
			name: "Alice Patient",
			email: "patient@test.com",
			contactNumber: "01722222222",
		};

		let currentApptStatus: AppointmentStatus = AppointmentStatus.PENDING;
		let currentPaymentStatus: PaymentStatus = PaymentStatus.UNPAID;

		const makeAppt = () => ({
			id: IDS.appointment,
			status: currentApptStatus,
			serialNumber: currentApptStatus === AppointmentStatus.PENDING ? null : 1,
			joiningTime: currentApptStatus === AppointmentStatus.PENDING ? null : futureStart(),
			recordUrl: null,
			recordPublicId: null,
			prescriptionUrl: "https://res.cloudinary.com/demo/rx.pdf",
			prescriptionPublicId: "demo/rx",
			patientId: IDS.patientProfile,
			doctorId: IDS.doctorProfile,
			scheduleId: IDS.schedule,
			patient: basePatient,
			doctor: baseDoctor,
			schedule: baseSchedule,
			payment: makePayment(),
		});

		const makePayment = () => ({
			id: IDS.payment,
			status: currentPaymentStatus,
			amount: { toString: () => "500.00" },
			currency: "BDT",
			paymentGateway: "bkash",
			merchantInvoiceNumber: IDS.appointment,
			bkashPaymentId: "BPAY-MOCK-1",
			bkashTrxId: "TRX-MOCK-1",
			paidAt: "2026-12-24T12:00:00:000 GMT+0600",
			gatewayResponse: { raw: true },
			refundTrxId: null,
			refundAmount: null,
			refundReason: null,
			refundedAt: null,
			appointmentId: IDS.appointment,
			appointment: {
				id: IDS.appointment,
				serialNumber: 1,
				joiningTime: futureStart(),
				patient: basePatient,
				doctor: baseDoctor,
				schedule: baseSchedule,
			},
		});

		// Mock Prisma models
		save(prisma.user, "findUnique", async (args: { where: { id?: string; email?: string } }) => {
			if (args.where.id) return usersById[args.where.id] ?? null;
			if (args.where.email) {
				if (args.where.email === "unverified-doc@test.com") {
					return {
						id: "doc-new-u",
						email: "unverified-doc@test.com",
						role: Role.DOCTOR,
						emailVerified: false,
						status: UserStatus.ACTIVE,
						isDeleted: false,
					};
				}
				return Object.values(usersById).find((u) => u.email === args.where.email) ?? null;
			}
			return null;
		});
		save(prisma.user, "create", async (args: { data: Record<string, unknown> }) => ({
			id: "created-user-id",
			name: args.data.name,
			email: args.data.email,
			role: args.data.role,
			status: UserStatus.ACTIVE,
			emailVerified: true,
			patient: { id: "created-patient-id", name: args.data.name, email: args.data.email },
			doctors: { id: "created-doc-id", name: args.data.name, email: args.data.email },
		}));
		save(prisma.user, "update", async (args: { where: { id?: string; email?: string }; data: Record<string, unknown> }) => ({
			id: args.where.id ?? IDS.patientUser,
			name: "Updated Name",
			email: args.where.email ?? "patient@test.com",
			role: Role.PATIENT,
			...args.data,
		}));

		save(prisma.patient, "findUnique", async () => basePatient);
		save(prisma.patient, "count", async () => 12);

		save(prisma.doctor, "findUnique", async (args: { where: { id?: string; userId?: string; licenseNumber?: string } }) => {
			if (args.where.licenseNumber) return null;
			if (args.where.id === "pending-doc-id" || args.where.id === "99999999-9999-4999-8999-999999999999") {
				return {
					...baseDoctor,
					id: args.where.id,
					verificationStatus: DoctorVerificationStatus.PENDING,
				};
			}
			return baseDoctor;
		});
		save(prisma.doctor, "findFirst", async () => baseDoctor);
		save(prisma.doctor, "findMany", async () => [baseDoctor]);
		save(prisma.doctor, "count", async () => 1);
		save(prisma.doctor, "update", async (args: { data: Record<string, unknown> }) => ({
			...baseDoctor,
			...args.data,
		}));

		save(prisma.schedule, "findUnique", async () => ({
			...baseSchedule,
			status: ScheduleStatus.DRAFT,
			availableSlots: 9,
		}));
		save(prisma.schedule, "findFirst", async () => null);
		save(prisma.schedule, "findMany", async (args: { select?: Record<string, unknown> }) => {
			if (args.select) {
				assert.equal("meetingLink" in args.select, false);
				const { meetingLink: _hidden, ...rest } = baseSchedule;
				return [rest];
			}
			return [baseSchedule];
		});
		save(prisma.schedule, "count", async () => 1);
		save(prisma.schedule, "create", async (args: { data: Record<string, unknown> }) => ({
			...baseSchedule,
			...args.data,
		}));
		save(prisma.schedule, "update", async (args: { data: Record<string, unknown> }) => ({
			...baseSchedule,
			...args.data,
		}));

		save(prisma.appointment, "findUnique", async () => makeAppt());
		save(prisma.appointment, "findFirst", async () => null);
		save(prisma.appointment, "findMany", async (args: { include?: { payment?: { omit?: { gatewayResponse?: boolean } } } }) => {
			const appt = makeAppt();
			if (args.include?.payment?.omit?.gatewayResponse && appt.payment) {
				const { gatewayResponse: _hidden, ...safePayment } = appt.payment;
				return [{ ...appt, payment: safePayment }];
			}
			return [appt];
		});
		save(prisma.appointment, "count", async () => 1);
		save(prisma.appointment, "create", async (args: { data: Record<string, unknown> }) => ({
			...makeAppt(),
			...args.data,
		}));
		save(prisma.appointment, "update", async (args: { data: { status?: AppointmentStatus } }) => {
			if (args.data.status) currentApptStatus = args.data.status;
			return { ...makeAppt(), ...args.data };
		});

		save(prisma.payment, "findUnique", async () => makePayment());
		save(prisma.payment, "findFirst", async () => makePayment());
		save(prisma.payment, "findMany", async () => [makePayment()]);
		save(prisma.payment, "count", async () => 1);
		save(prisma.payment, "create", async (args: { data: Record<string, unknown> }) => ({
			...makePayment(),
			...args.data,
		}));
		save(prisma.payment, "update", async (args: { data: { status?: PaymentStatus } }) => {
			if (args.data.status) currentPaymentStatus = args.data.status;
			return { ...makePayment(), ...args.data };
		});
		save(prisma.payment, "updateMany", async () => ({ count: 1 }));
		save(prisma.payment, "aggregate", async (args: { where?: { status?: PaymentStatus } }) =>
			args.where?.status === PaymentStatus.PAID
				? { _sum: { amount: { toNumber: () => 2000 } } }
				: { _sum: { refundAmount: { toNumber: () => 500 }, amount: { toNumber: () => 500 } } },
		);

		save(prisma, "$transaction", async (fn: (tx: unknown) => Promise<unknown>) =>
			fn({
				user: { update: async (args: { data: unknown }) => args.data },
				doctor: { update: async (args: { data: Record<string, unknown> }) => ({ ...baseDoctor, ...args.data }) },
				schedule: {
					updateMany: async () => ({ count: 1 }),
					findUnique: async () => ({ ...baseSchedule, availableSlots: 7 }),
					update: async () => ({ ...baseSchedule, availableSlots: 8 }),
				},
				appointment: {
					findUnique: async () => makeAppt(),
					aggregate: async () => ({ _max: { serialNumber: 0 } }),
					update: async (args: { data: { status?: AppointmentStatus } }) => {
						if (args.data.status) currentApptStatus = args.data.status;
						return { ...makeAppt(), ...args.data };
					},
				},
				payment: {
					update: async (args: { data: { status?: PaymentStatus } }) => {
						if (args.data.status) currentPaymentStatus = args.data.status;
						return { ...makePayment(), ...args.data };
					},
					findUnique: async () => makePayment(),
				},
			}),
		);

		// Override schedule.findUnique dynamically where PUBLISHED is needed
		save(prisma.schedule, "findUnique", async (args: { where: { id: string } }) => ({
			...baseSchedule,
			id: args.where.id,
			status:
				args.where.id === "88888888-8888-4888-8888-888888888888"
					? ScheduleStatus.DRAFT
					: ScheduleStatus.PUBLISHED,
			availableSlots:
				args.where.id === "88888888-8888-4888-8888-888888888888" ? 9 : 8,
		}));

		server = http.createServer(app);
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const addr = server.address();
		assert.ok(addr && typeof addr === "object");
		baseUrl = `http://127.0.0.1:${addr.port}`;

		// expose mutators for sequential lifecycle tests
		(globalThis as Record<string, unknown>).__setTestState = (
			a: AppointmentStatus,
			p: PaymentStatus,
		) => {
			currentApptStatus = a;
			currentPaymentStatus = p;
		};
	});

	after(async () => {
		await new Promise<void>((resolve) => server.close(() => resolve()));
		while (originals.length) {
			originals.pop()?.();
		}
	});

	const req = async (
		method: string,
		path: string,
		opts: {
			role?: Role;
			body?: unknown;
			form?: FormData;
			cookie?: string;
			rawBody?: string;
			redirect?: RequestRedirect;
		} = {},
	) => {
		const headers: Record<string, string> = {};
		if (opts.role) {
			headers.Authorization = `Bearer ${tokens[opts.role]}`;
		}
		if (opts.cookie) {
			headers.Cookie = opts.cookie;
		}
		let body: BodyInit | undefined;
		if (opts.form) {
			body = opts.form;
		} else if (opts.rawBody !== undefined) {
			headers["Content-Type"] = "application/json";
			body = opts.rawBody;
		} else if (opts.body !== undefined) {
			headers["Content-Type"] = "application/json";
			body = JSON.stringify(opts.body);
		}
		return realFetch(`${baseUrl}${path}`, {
			method,
			headers,
			body,
			redirect: opts.redirect ?? "manual",
		});
	};

	const setState = (a: AppointmentStatus, p: PaymentStatus) => {
		(globalThis as { __setTestState: (a: AppointmentStatus, p: PaymentStatus) => void }).__setTestState(a, p);
	};

	it("Root, 404, and malformed JSON handling", async () => {
		const root = await req("GET", "/");
		assert.equal(root.status, 200);
		assert.equal(((await root.json()) as { success: boolean }).success, true);

		const nf = await req("GET", "/api/v1/does-not-exist");
		assert.equal(nf.status, 404);

		const badJson = await req("POST", "/api/v1/auth/login", { rawBody: "{bad" });
		assert.equal(badJson.status, 400);
	});

	it("All 9 Auth routes", async () => {
		// 1. register
		const regBad = await req("POST", "/api/v1/auth/register", { body: { name: "A" } });
		assert.equal(regBad.status, 400);

		const reg = await req("POST", "/api/v1/auth/register", {
			body: { name: "New User", email: "NewUser@Test.com", password: "Password@123" },
		});
		assert.equal(reg.status, 201);

		// 2. verify-email
		const regOtpKey = "register-verify-otp:newuser@test.com";
		redisStore.set(regOtpKey, hashOtp("123456"));
		redisStore.set(
			"register-user:newuser@test.com",
			JSON.stringify({ name: "New User", email: "newuser@test.com", password: hashedPwd }),
		);
		const verify = await req("POST", "/api/v1/auth/verify-email", {
			body: { email: "NewUser@Test.com", otp: "123456" },
		});
		assert.equal(verify.status, 201);

		// 3. login
		const login = await req("POST", "/api/v1/auth/login", {
			body: { email: "patient@test.com", password: "Password@123" },
		});
		assert.equal(login.status, 200);

		// 4. me (unauth -> 401, auth -> 200)
		assert.equal((await req("GET", "/api/v1/auth/me")).status, 401);
		const me = await req("GET", "/api/v1/auth/me", { role: Role.DOCTOR });
		assert.equal(me.status, 200);
		assert.ok(((await me.json()) as { data: { doctors: unknown } }).data.doctors);

		// 5. refresh-token (cookie + body fallback)
		assert.equal((await req("POST", "/api/v1/auth/refresh-token")).status, 401);
		const rt = await req("POST", "/api/v1/auth/refresh-token", {
			cookie: `refreshToken=${refreshToken}`,
		});
		assert.equal(rt.status, 200);
		const rtBody = await req("POST", "/api/v1/auth/refresh-token", {
			body: { refreshToken },
		});
		assert.equal(rtBody.status, 200);

		// 6. google
		assert.equal((await req("POST", "/api/v1/auth/google", { body: {} })).status, 400);
		const gg = await req("POST", "/api/v1/auth/google", { body: { idToken: "mock-google-token" } });
		assert.equal(gg.status, 200);

		// 7. forgot-password
		const fp = await req("POST", "/api/v1/auth/forgot-password", {
			body: { email: "PATIENT@test.com" },
		});
		assert.equal(fp.status, 200);

		// 8. reset-password
		redisStore.set("forgot-password-otp:patient@test.com", hashOtp("654321"));
		const rp = await req("POST", "/api/v1/auth/reset-password", {
			body: { email: "PATIENT@test.com", otp: "654321", newPassword: "NewPassword@456" },
		});
		assert.equal(rp.status, 200);

		// 9. logout
		const lo = await req("POST", "/api/v1/auth/logout");
		assert.equal(lo.status, 200);
	});

	it("User route (profile-image)", async () => {
		const fd = new FormData();
		fd.append("profileImage", new Blob([Buffer.from("png")], { type: "image/png" }), "avatar.png");
		const res = await req("PATCH", "/api/v1/user/profile-image", { role: Role.PATIENT, form: fd });
		assert.equal(res.status, 200);
		const json = (await res.json()) as { data: Record<string, unknown> };
		assert.equal("password" in json.data, false);
	});

	it("All 8 Doctor routes", async () => {
		// 1. apply-as-doctor
		const fd = new FormData();
		fd.append("resume", new Blob([Buffer.from("%PDF-1.4")], { type: "application/pdf" }), "resume.pdf");
		fd.append(
			"data",
			JSON.stringify({
				user: { name: "Dr. New", email: "newdoc@test.com" },
				doctor: {
					specialization: "ENT",
					licenseNumber: "DMC-9999",
					qualifications: "MBBS",
					experienceYears: 4,
					consultationFee: 600,
				},
			}),
		);
		const apply = await req("POST", "/api/v1/doctor/apply-as-doctor", { form: fd });
		assert.equal(apply.status, 200);

		// 2. apply-as-doctor/verify-email
		redisStore.set("doctor-verify-otp:unverified-doc@test.com", hashOtp("112233"));
		const dVerify = await req("POST", "/api/v1/doctor/apply-as-doctor/verify-email", {
			body: { email: "unverified-doc@test.com", otp: "112233" },
		});
		assert.equal(dVerify.status, 200);

		// 3. approve-doctor
		const approveBad = await req("PATCH", "/api/v1/doctor/approve-doctor", {
			role: Role.ADMIN,
			body: { doctorId: "not-uuid", verificationStatus: "PENDING" },
		});
		assert.equal(approveBad.status, 400);

		const approve = await req("PATCH", "/api/v1/doctor/approve-doctor", {
			role: Role.ADMIN,
			body: {
				doctorId: "99999999-9999-4999-8999-999999999999",
				verificationStatus: "APPROVED",
				rejectionReason: "",
			},
		});
		assert.equal(approve.status, 200);

		// 4. all-doctors
		const allDocs = await req("GET", "/api/v1/doctor/all-doctors?page=1&limit=10", { role: Role.ADMIN });
		assert.equal(allDocs.status, 200);
		assert.equal(((await allDocs.json()) as { meta: { page: number } }).meta.page, 1);

		// 5. update-doctor-profile
		const updFd = new FormData();
		updFd.append("data", JSON.stringify({ doctor: { bio: "Updated bio", consultationFee: 0 } }));
		const upd = await req("PATCH", "/api/v1/doctor/update-doctor-profile", {
			role: Role.DOCTOR,
			form: updFd,
		});
		assert.equal(upd.status, 200);

		// 6. public/doctors
		const pub = await req("GET", "/api/v1/doctor/public/doctors?page=1&limit=5");
		assert.equal(pub.status, 200);

		// 7. public/doctors/available-today
		const avail = await req("GET", "/api/v1/doctor/public/doctors/available-today?page=1&limit=5&address=Dhaka");
		assert.equal(avail.status, 200);

		// 8. public/doctors/:doctorId
		assert.equal((await req("GET", "/api/v1/doctor/public/doctors/not-a-uuid")).status, 400);
		const single = await req("GET", `/api/v1/doctor/public/doctors/${IDS.doctorProfile}`);
		assert.equal(single.status, 200);
	});

	it("All 8 Schedule routes", async () => {
		// 1. create-schedule (DOCTOR & ADMIN)
		const create = await req("POST", "/api/v1/schedule/create-schedule", {
			role: Role.DOCTOR,
			body: {
				startDateTime: futureStart().toISOString(),
				endDateTime: futureEnd().toISOString(),
				meetingLink: "https://meet.google.com/new-link",
			},
		});
		assert.equal(create.status, 201);

		// 2. get-schedule (DOCTOR & ADMIN)
		const mySch = await req("GET", "/api/v1/schedule/get-schedule?page=1&limit=5", { role: Role.DOCTOR });
		assert.equal(mySch.status, 200);
		const mySchJson = (await mySch.json()) as { meta: { totalPages: number } };
		assert.equal(mySchJson.meta.totalPages, 1);

		// 3. get-all-schedules (ADMIN & SUPER_ADMIN)
		const allSch = await req("GET", "/api/v1/schedule/get-all-schedules?page=1&limit=5", {
			role: Role.SUPER_ADMIN,
		});
		assert.equal(allSch.status, 200);

		// 4. get-today-schedules (PATIENT — must NOT leak meetingLink)
		const today = await req("GET", `/api/v1/schedule/get-today-schedules?doctorId=${IDS.doctorProfile}`, {
			role: Role.PATIENT,
		});
		assert.equal(today.status, 200);
		const todayJson = (await today.json()) as { data: Array<Record<string, unknown>> };
		assert.equal("meetingLink" in todayJson.data[0], false);

		// 5. get-schedule/:id
		const byId = await req("GET", `/api/v1/schedule/get-schedule/${IDS.schedule}`, { role: Role.DOCTOR });
		assert.equal(byId.status, 200);

		// 6. update-schedule/:id
		const upd = await req("PATCH", `/api/v1/schedule/update-schedule/${IDS.schedule}`, {
			role: Role.ADMIN,
			body: { meetingLink: "https://meet.google.com/updated-link" },
		});
		assert.equal(upd.status, 200);

		// 7. publish-schedule/:id (use DRAFT schedule id)
		const pub = await req("PATCH", "/api/v1/schedule/publish-schedule/88888888-8888-4888-8888-888888888888", {
			role: Role.ADMIN,
		});
		assert.equal(pub.status, 200);

		// 8. delete-schedule/:id (use DRAFT schedule id)
		const del = await req("DELETE", "/api/v1/schedule/delete-schedule/88888888-8888-4888-8888-888888888888", {
			role: Role.DOCTOR,
		});
		assert.equal(del.status, 200);
	});

	it("All 10 Appointment routes", async () => {
		setState(AppointmentStatus.PENDING, PaymentStatus.UNPAID);

		// 1. book-appointment
		const book = await req("POST", "/api/v1/appointment/book-appointment", {
			role: Role.PATIENT,
			body: { scheduleId: IDS.schedule },
		});
		assert.equal(book.status, 200);

		// 2. pay-appointment
		const pay = await req("POST", "/api/v1/appointment/pay-appointment", {
			role: Role.PATIENT,
			body: { appointmentId: IDS.appointment },
		});
		assert.equal(pay.status, 200);

		// 3. callback (success -> 302 redirect)
		const cb = await req("GET", "/api/v1/appointment/book-appointment/payment/callback?paymentID=BPAY-MOCK-1&status=success");
		assert.equal(cb.status, 302);
		assert.match(cb.headers.get("location") ?? "", /status=success/);

		// 4. update-appointment-status (CONFIRMED -> ONGOING -> COMPLETED)
		setState(AppointmentStatus.CONFIRMED, PaymentStatus.PAID);
		const ongoing = await req("PATCH", `/api/v1/appointment/update-appointment-status/${IDS.appointment}`, {
			role: Role.DOCTOR,
			body: { status: "ONGOING" },
		});
		assert.equal(ongoing.status, 200);

		const completed = await req("PATCH", `/api/v1/appointment/update-appointment-status/${IDS.appointment}`, {
			role: Role.DOCTOR,
			body: { status: "COMPLETED" },
		});
		assert.equal(completed.status, 200);

		// 5. upload medical record
		const recFd = new FormData();
		recFd.append("record", new Blob([Buffer.from("%PDF-1.4")], { type: "application/pdf" }), "lab.pdf");
		const rec = await req("POST", `/api/v1/appointment/${IDS.appointment}/record`, {
			role: Role.PATIENT,
			form: recFd,
		});
		assert.equal(rec.status, 200);

		// 6. my-appointments
		const myA = await req("GET", "/api/v1/appointment/my-appointments?page=1&limit=5", { role: Role.PATIENT });
		assert.equal(myA.status, 200);
		const myAJson = (await myA.json()) as {
			meta: unknown;
			data: Array<{ payment: Record<string, unknown> }>;
		};
		assert.ok(myAJson.meta);
		assert.equal("gatewayResponse" in myAJson.data[0].payment, false);

		// 7. doctor-appointments
		const docA = await req("GET", "/api/v1/appointment/doctor-appointments?page=1&limit=5", { role: Role.DOCTOR });
		assert.equal(docA.status, 200);

		// 8. all-appointments (SUPER_ADMIN allowed)
		const allA = await req("GET", "/api/v1/appointment/all-appointments?page=1&limit=5", { role: Role.SUPER_ADMIN });
		assert.equal(allA.status, 200);

		// 9. /:appointmentId
		const singleA = await req("GET", `/api/v1/appointment/${IDS.appointment}`, { role: Role.PATIENT });
		assert.equal(singleA.status, 200);

		// 10. cancel-appointment (CONFIRMED + PAID -> refund processed!)
		setState(AppointmentStatus.CONFIRMED, PaymentStatus.PAID);
		const cancel = await req("POST", "/api/v1/appointment/cancel-appointment", {
			role: Role.PATIENT,
			body: { appointmentId: IDS.appointment },
		});
		assert.equal(cancel.status, 200);
		assert.equal(((await cancel.json()) as { data: { isRefunded: boolean } }).data.isRefunded, true);
	});

	it("All 5 Payment routes (incl. binary PDF invoice download)", async () => {
		setState(AppointmentStatus.CONFIRMED, PaymentStatus.PAID);

		// 1. my-payments
		const myP = await req("GET", "/api/v1/payment/my-payments?page=1&limit=5", { role: Role.PATIENT });
		assert.equal(myP.status, 200);
		assert.ok(((await myP.json()) as { meta: unknown }).meta);

		// 2. my-payment/:paymentId
		const myOne = await req("GET", `/api/v1/payment/my-payment/${IDS.payment}`, { role: Role.PATIENT });
		assert.equal(myOne.status, 200);

		// 3. /:paymentId/invoice
		const inv = await req("GET", `/api/v1/payment/${IDS.payment}/invoice`, { role: Role.PATIENT });
		assert.equal(inv.status, 200);
		assert.equal(inv.headers.get("content-type"), "application/pdf");
		assert.match(inv.headers.get("content-disposition") ?? "", /attachment; filename="invoice-.*\.pdf"/);
		const pdfBytes = Buffer.from(await inv.arrayBuffer());
		assert.equal(pdfBytes.subarray(0, 5).toString("utf8"), "%PDF-");

		// 4. GET /
		const allP = await req("GET", "/api/v1/payment/?page=1&limit=5", { role: Role.ADMIN });
		assert.equal(allP.status, 200);

		// 5. /:paymentId
		const oneP = await req("GET", `/api/v1/payment/${IDS.payment}`, { role: Role.DOCTOR });
		assert.equal(oneP.status, 200);
	});

	it("All 2 Prescription routes and 3 Analytics routes", async () => {
		// Prescription create (on COMPLETED appointment with no prescriptionUrl yet)
		const origFindUnique = prisma.appointment.findUnique;
		(prisma.appointment as unknown as { findUnique: unknown }).findUnique = async () => ({
			id: IDS.appointment,
			status: AppointmentStatus.COMPLETED,
			prescriptionUrl: null,
			patient: { id: IDS.patientProfile, userId: IDS.patientUser, name: "Alice", email: "patient@test.com" },
			doctor: { id: IDS.doctorProfile, userId: IDS.doctorUser, name: "Dr. Smith" },
		});
		const createRx = await req("POST", "/api/v1/prescription/", {
			role: Role.DOCTOR,
			body: {
				appointmentId: IDS.appointment,
				findings: "Mild seasonal viral fever",
				medicines: [{ name: "Paracetamol", dosage: "500mg", duration: "5 days" }],
			},
		});
		assert.equal(createRx.status, 201);
		(prisma.appointment as unknown as { findUnique: unknown }).findUnique = origFindUnique;

		const getRx = await req("GET", `/api/v1/prescription/${IDS.appointment}`, { role: Role.PATIENT });
		assert.equal(getRx.status, 200);

		// Analytics
		const pa = await req("GET", "/api/v1/analytics/patient-analytics", { role: Role.PATIENT });
		assert.equal(pa.status, 200);
		const da = await req("GET", "/api/v1/analytics/doctor-analytics", { role: Role.DOCTOR });
		assert.equal(da.status, 200);
		const aa = await req("GET", "/api/v1/analytics/admin-analytics", { role: Role.ADMIN });
		assert.equal(aa.status, 200);
		const aaJson = (await aa.json()) as { data: { totalRevenue: number; totalRefunded: number } };
		assert.equal(aaJson.data.totalRevenue, 2000);
		assert.equal(aaJson.data.totalRefunded, 500);
	});
});
