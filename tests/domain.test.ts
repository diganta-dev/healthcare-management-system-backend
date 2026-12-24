import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	AppointmentStatus,
	DoctorVerificationStatus,
	PaymentStatus,
	Role,
	ScheduleStatus,
} from "../src/generated/prisma/enums";
import config from "../src/app/config";
import { cloudinaryConfig } from "../src/app/lib/cloudinary";
import { transporter } from "../src/app/lib/nodemailer";
import { prisma } from "../src/app/lib/prisma";
import redisClient from "../src/app/lib/redis";
import { AnalyticsServices } from "../src/app/module/analytics/analytics.service";
import {
	AppointmentService,
	buildBkashCallbackUrl,
} from "../src/app/module/appointment/appointment.service";
import { PrescriptionService } from "../src/app/module/Prescription/prescription.service";
import { ScheduleService } from "../src/app/module/schedule/schedule.service";
import { AppError } from "../src/app/utils/AppError";

describe("Task 5: Domain Bug Fixes & Medical Record Upload", () => {
	it("buildBkashCallbackUrl fixes both old broken path and base API URL", () => {
		const prevCb = config.bkash_callback_url;
		const prevApp = config.app_url;
		try {
			config.app_url = "http://localhost:5000";
			config.bkash_callback_url =
				"http://localhost:5000/api/v1/payment/bkash/callback";
			assert.equal(
				buildBkashCallbackUrl(),
				"http://localhost:5000/api/v1/appointment/book-appointment/payment/callback",
			);

			config.bkash_callback_url = "http://localhost:5000/api/v1/";
			assert.equal(
				buildBkashCallbackUrl(),
				"http://localhost:5000/api/v1/appointment/book-appointment/payment/callback",
			);
		} finally {
			config.bkash_callback_url = prevCb;
			config.app_url = prevApp;
		}
	});

	it("analytics computes admin revenue and doctor earnings without zeroing or double-subtracting refunds", async () => {
		const origDoctorCount = prisma.doctor.count;
		const origPatientCount = prisma.patient.count;
		const origApptCount = prisma.appointment.count;
		const origPayAgg = prisma.payment.aggregate;
		const origDoctorFind = prisma.doctor.findUnique;
		const origScheduleCount = prisma.schedule.count;

		(prisma.doctor as unknown as { count: unknown }).count = async () => 5;
		(prisma.patient as unknown as { count: unknown }).count = async () => 20;
		(prisma.appointment as unknown as { count: unknown }).count = async () => 10;
		(prisma.schedule as unknown as { count: unknown }).count = async () => 4;
		(prisma.doctor as unknown as { findUnique: unknown }).findUnique =
			async () => ({ id: "doc-1" });

		const seenStatuses: string[] = [];
		(prisma.payment as unknown as { aggregate: unknown }).aggregate = async (
			args: { where?: { status?: PaymentStatus } },
		) => {
			const status = args.where?.status ?? "";
			seenStatuses.push(status);
			if (status === PaymentStatus.PAID) {
				return { _sum: { amount: { toNumber: () => 1500 } } };
			}
			return {
				_sum: {
					refundAmount: { toNumber: () => 500 },
					amount: { toNumber: () => 500 },
				},
			};
		};

		try {
			const admin = await AnalyticsServices.getAdminAnalytics();
			assert.equal(admin.totalRevenue, 1500);
			assert.equal(admin.totalRefunded, 500);
			assert.ok(seenStatuses.includes(PaymentStatus.REFUNDED));

			const doctor = await AnalyticsServices.getDoctorAnalytics({
				userId: "u-doc-1",
				email: "doc@test.com",
				name: "Dr. A",
				role: Role.DOCTOR,
			});
			assert.equal(doctor.totalDoctorEarnings, 1500);
			assert.equal(doctor.totalDoctorRefunded, 500);
		} finally {
			(prisma.doctor as unknown as { count: unknown }).count = origDoctorCount;
			(prisma.patient as unknown as { count: unknown }).count = origPatientCount;
			(prisma.appointment as unknown as { count: unknown }).count =
				origApptCount;
			(prisma.payment as unknown as { aggregate: unknown }).aggregate =
				origPayAgg;
			(prisma.doctor as unknown as { findUnique: unknown }).findUnique =
				origDoctorFind;
			(prisma.schedule as unknown as { count: unknown }).count =
				origScheduleCount;
		}
	});

	it("schedule allows ADMIN getAllSchedules, blocks doctor IDOR, and allows same-day updateSchedule", async () => {
		const origFindMany = prisma.schedule.findMany;
		const origCount = prisma.schedule.count;
		const origFindUnique = prisma.schedule.findUnique;
		const origFindFirst = prisma.schedule.findFirst;
		const origUpdate = prisma.schedule.update;

		const start = new Date("2026-12-26T09:00:00Z");
		const end = new Date("2026-12-26T12:00:00Z");

		(prisma.schedule as unknown as { findMany: unknown }).findMany = async (
			args: { where?: unknown },
		) => {
			assert.ok(JSON.stringify(args.where).includes('"isDeleted":false'));
			return [{ id: "s1" }];
		};
		(prisma.schedule as unknown as { count: unknown }).count = async () => 1;
		(prisma.schedule as unknown as { findUnique: unknown }).findUnique =
			async () => ({
				id: "s1",
				doctorId: "doc-1",
				startDateTime: start,
				endDateTime: end,
				totalSlots: 9,
				availableSlots: 9,
				meetingLink: "https://meet.google.com/old",
				status: ScheduleStatus.DRAFT,
				isDeleted: false,
				doctor: { id: "doc-1", userId: "owner-user-id" },
			});
		(prisma.schedule as unknown as { findFirst: unknown }).findFirst = async (
			args: { where?: { id?: { not?: string } } },
		) => {
			assert.equal(args.where?.id?.not, "s1");
			return null;
		};
		(prisma.schedule as unknown as { update: unknown }).update = async (args: {
			data: Record<string, unknown>;
		}) => ({ id: "s1", ...args.data });

		try {
			const all = await ScheduleService.getAllSchedules({ page: "1", limit: "10" });
			assert.equal(all.meta.totalPages, 1);
			assert.equal(all.data.length, 1);

			// Another doctor cannot read s1
			await assert.rejects(
				() =>
					ScheduleService.getScheduleById("s1", {
						userId: "other-doc",
						email: "other@test.com",
						name: "Other",
						role: Role.DOCTOR,
					}),
				(err: unknown) => err instanceof AppError && err.statusCode === 403,
			);

			// Owner updating time on same date succeeds (self excluded)
			const updated = await ScheduleService.updateSchedule(
				"s1",
				{
					startDateTime: new Date("2026-12-26T10:00:00Z"),
					endDateTime: new Date("2026-12-26T12:00:00Z"),
				},
				{
					userId: "owner-user-id",
					email: "owner@test.com",
					name: "Owner",
					role: Role.DOCTOR,
				},
			);
			assert.equal(updated.totalSlots, 6);

			// Partial update resulting in start >= end must fail with 400
			await assert.rejects(
				() =>
					ScheduleService.updateSchedule(
						"s1",
						{ startDateTime: new Date("2026-12-26T13:00:00Z") },
						{
							userId: "owner-user-id",
							email: "owner@test.com",
							name: "Owner",
							role: Role.DOCTOR,
						},
					),
				(err: unknown) => err instanceof AppError && err.statusCode === 400,
			);
		} finally {
			(prisma.schedule as unknown as { findMany: unknown }).findMany =
				origFindMany;
			(prisma.schedule as unknown as { count: unknown }).count = origCount;
			(prisma.schedule as unknown as { findUnique: unknown }).findUnique =
				origFindUnique;
			(prisma.schedule as unknown as { findFirst: unknown }).findFirst =
				origFindFirst;
			(prisma.schedule as unknown as { update: unknown }).update = origUpdate;
		}
	});

	it("cancelAppointment does NOT increment slots or call bKash refund for unpaid PENDING appointment", async () => {
		const origFindUnique = prisma.appointment.findUnique;
		const origTx = prisma.$transaction;
		const origSendMail = transporter.sendMail.bind(transporter);

		let slotIncremented = false;
		let paymentStatusUpdated: PaymentStatus | undefined;

		(prisma.appointment as unknown as { findUnique: unknown }).findUnique =
			async () => ({
				id: "appt-pending",
				status: AppointmentStatus.PENDING,
				joiningTime: null,
				patient: {
					id: "p1",
					userId: "u-pat-1",
					name: "Alice",
					email: "alice@test.com",
				},
				doctor: { id: "d1", userId: "u-doc-1", name: "Smith" },
				schedule: {
					id: "sch-1",
					startDateTime: new Date(Date.now() + 4 * 3600 * 1000),
				},
				payment: {
					id: "pay-1",
					status: PaymentStatus.UNPAID,
					bkashPaymentId: "BPAY1",
					bkashTrxId: null,
					amount: { toString: () => "500" },
				},
			});
		(prisma as unknown as { $transaction: unknown }).$transaction = async (
			fn: (tx: unknown) => Promise<unknown>,
		) =>
			fn({
				appointment: {
					update: async () => ({
						id: "appt-pending",
						status: AppointmentStatus.CANCELLED,
					}),
				},
				schedule: {
					update: async () => {
						slotIncremented = true;
						return { availableSlots: 10 };
					},
				},
				payment: {
					update: async (args: { data: { status: PaymentStatus } }) => {
						paymentStatusUpdated = args.data.status;
						return { id: "pay-1", status: args.data.status };
					},
				},
			});
		(transporter as unknown as { sendMail: unknown }).sendMail = async () => ({
			messageId: "m1",
		});

		try {
			const res = await AppointmentService.cancelAppointment("appt-pending", {
				userId: "u-pat-1",
				email: "alice@test.com",
				name: "Alice",
				role: Role.PATIENT,
			});
			assert.equal(res.isRefunded, false);
			assert.equal(slotIncremented, false);
			assert.equal(paymentStatusUpdated, PaymentStatus.CANCELLED);
		} finally {
			(prisma.appointment as unknown as { findUnique: unknown }).findUnique =
				origFindUnique;
			(prisma as unknown as { $transaction: unknown }).$transaction = origTx;
			(transporter as unknown as { sendMail: unknown }).sendMail = origSendMail;
		}
	});

	it("payAppointment rejects non-owner patient with 403 and callback cancel cannot overwrite PAID payment", async () => {
		const origApptFind = prisma.appointment.findUnique;
		const origPayUpdateMany = prisma.payment.updateMany;

		(prisma.appointment as unknown as { findUnique: unknown }).findUnique =
			async () => ({
				id: "appt-1",
				status: AppointmentStatus.PENDING,
				patient: { id: "p1", userId: "real-owner" },
				payment: { status: PaymentStatus.UNPAID },
				schedule: {
					isDeleted: false,
					status: ScheduleStatus.PUBLISHED,
					startDateTime: new Date(Date.now() + 3600 * 1000),
					availableSlots: 3,
					doctor: {
						consultationFee: { toString: () => "500" },
						verificationStatus: DoctorVerificationStatus.APPROVED,
					},
				},
			});

		let sawGuard = false;
		(prisma.payment as unknown as { updateMany: unknown }).updateMany = async (
			args: { where?: { status?: { notIn?: PaymentStatus[] } } },
		) => {
			sawGuard =
				Boolean(args.where?.status?.notIn?.includes(PaymentStatus.PAID)) &&
				Boolean(args.where?.status?.notIn?.includes(PaymentStatus.REFUNDED));
			return { count: 0 };
		};

		try {
			await assert.rejects(
				() =>
					AppointmentService.payAppointment(
						{ appointmentId: "appt-1" },
						{
							userId: "attacker",
							email: "x@test.com",
							name: "Attacker",
							role: Role.PATIENT,
						},
					),
				(err: unknown) => err instanceof AppError && err.statusCode === 403,
			);

			await AppointmentService.bookAppointmentPaymentCallback({
				paymentID: "PAY-ALREADY-PAID",
				status: "cancel",
			});
			assert.equal(sawGuard, true);
		} finally {
			(prisma.appointment as unknown as { findUnique: unknown }).findUnique =
				origApptFind;
			(prisma.payment as unknown as { updateMany: unknown }).updateMany =
				origPayUpdateMany;
		}
	});

	it("uploadMedicalRecord saves record URL, forbids non-owners, and prescription hides doctor resume", async () => {
		const origApptFind = prisma.appointment.findUnique;
		const origApptUpdate = prisma.appointment.update;
		const origUploadStream = cloudinaryConfig.uploader.upload_stream;

		(prisma.appointment as unknown as { findUnique: unknown }).findUnique =
			async (args: { select?: Record<string, unknown> }) => {
				if (args.select?.doctor) {
					const doctorSelect = (args.select.doctor as { select: Record<string, unknown> }).select;
					assert.equal("resume" in doctorSelect, false);
					assert.equal("additionalFiles" in doctorSelect, false);
					return {
						id: "appt-1",
						prescriptionUrl: "https://res.cloudinary.com/rx.pdf",
						doctor: { userId: "u-doc-1", name: "Smith" },
						patient: { userId: "u-pat-1", name: "Alice" },
					};
				}
				return {
					id: "appt-1",
					recordPublicId: null,
					patient: { userId: "u-pat-1" },
					doctor: { userId: "u-doc-1" },
				};
			};
		(prisma.appointment as unknown as { update: unknown }).update = async (
			args: { data: Record<string, unknown> },
		) => ({ id: "appt-1", ...args.data });
		(cloudinaryConfig.uploader as unknown as { upload_stream: unknown })
			.upload_stream = (
			_opts: unknown,
			cb: (err: unknown, res: unknown) => void,
		) => ({
			end: () =>
				cb(null, {
					secure_url: "https://res.cloudinary.com/rec.pdf",
					public_id: "rec-1",
				}),
		});

		try {
			await assert.rejects(
				() =>
					AppointmentService.uploadMedicalRecord(
						"appt-1",
						{
							mimetype: "application/pdf",
							buffer: Buffer.from("%PDF-1.4"),
						} as Express.Multer.File,
						{
							userId: "intruder",
							email: "i@test.com",
							name: "Intruder",
							role: Role.PATIENT,
						},
					),
				(err: unknown) => err instanceof AppError && err.statusCode === 403,
			);

			const updated = await AppointmentService.uploadMedicalRecord(
				"appt-1",
				{
					mimetype: "application/pdf",
					buffer: Buffer.from("%PDF-1.4"),
				} as Express.Multer.File,
				{
					userId: "u-pat-1",
					email: "a@test.com",
					name: "Alice",
					role: Role.PATIENT,
				},
			);
			assert.equal(updated.recordUrl, "https://res.cloudinary.com/rec.pdf");

			const rx = await PrescriptionService.getSinglePrescription("appt-1", {
				userId: "u-pat-1",
				email: "a@test.com",
				name: "Alice",
				role: Role.PATIENT,
			});
			assert.equal(rx.prescriptionUrl, "https://res.cloudinary.com/rx.pdf");
		} finally {
			(prisma.appointment as unknown as { findUnique: unknown }).findUnique =
				origApptFind;
			(prisma.appointment as unknown as { update: unknown }).update =
				origApptUpdate;
			(cloudinaryConfig.uploader as unknown as { upload_stream: unknown })
				.upload_stream = origUploadStream;
			void redisClient;
		}
	});
});
