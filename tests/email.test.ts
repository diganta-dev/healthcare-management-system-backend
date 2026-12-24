import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runAppointmentReminders } from "../src/app/lib/cron";
import { renderEmailTemplate, sendEmailSafely } from "../src/app/lib/email";
import { transporter } from "../src/app/lib/nodemailer";
import { prisma } from "../src/app/lib/prisma";
import redisClient from "../src/app/lib/redis";

describe("Task 2: Email Notifications & Templates", () => {
	it("renders all 9 EJS templates cleanly with zero literal markdown backticks", async () => {
		const templates: Array<{ name: string; data: Record<string, unknown> }> = [
			{
				name: "appointment-confirmation.ejs",
				data: {
					patientName: "Alice",
					doctorName: "Smith",
					serialNumber: 3,
					appointmentTime: "2026-12-24 15:40",
					meetingLink: "https://meet.google.com/abc-defg-hij",
				},
			},
			{
				name: "appointment-cancelled.ejs",
				data: {
					patientName: "Alice",
					doctorName: "Smith",
					appointmentId: "appt-123",
					appointmentTime: "2026-12-24 15:40",
					isRefunded: true,
					refundAmount: "500.00",
					refundTrxId: "REF12345",
				},
			},
			{
				name: "appointment-reminder.ejs",
				data: {
					patientName: "Alice",
					doctorName: "Smith",
					specialization: "Cardiology",
					serialNumber: 2,
					appointmentTime: "2026-12-24 16:00",
					meetingLink: "https://meet.google.com/xyz-uvwx-yz1",
				},
			},
			{
				name: "doctor-approved.ejs",
				data: {
					user: { name: "Dr. Bob", email: "bob@test.com", password: "Temp@123" },
					doctor: { specialization: "Neurology", licenseNumber: "DMC-999" },
				},
			},
			{
				name: "doctor-rejected.ejs",
				data: {
					user: { name: "Dr. Bob" },
					doctor: { specialization: "Neurology", licenseNumber: "DMC-999" },
					reason: "License mismatch",
				},
			},
			{
				name: "forget-password.ejs",
				data: {
					name: "Alice",
					otp: "123456",
					expiresIn: "5 minutes",
				},
			},
			{
				name: "reset-password-success.ejs",
				data: { name: "Alice" },
			},
			{
				name: "user-registration-otp.ejs",
				data: { name: "Alice", otp: "654321" },
			},
			{
				name: "welcome-email.ejs",
				data: { name: "Alice" },
			},
		];

		for (const t of templates) {
			const html = await renderEmailTemplate(t.name, t.data);
			assert.ok(html.length > 50, `${t.name} rendered too short`);
			assert.ok(!html.includes("```"), `${t.name} contains literal backticks`);
			assert.ok(
				!html.includes("Your Application Team"),
				`${t.name} still has placeholder team name`,
			);
		}
	});

	it("sendEmailSafely catches SMTP failures instead of throwing", async () => {
		const origSendMail = transporter.sendMail.bind(transporter);
		(transporter as unknown as { sendMail: unknown }).sendMail = async () => {
			throw new Error("SMTP connection refused");
		};
		try {
			const result = await sendEmailSafely({
				to: "test@example.com",
				subject: "Test",
				template: "welcome-email.ejs",
				data: { name: "Alice" },
			});
			assert.equal(result.sent, false);
			assert.match(result.error ?? "", /SMTP connection refused/);
		} finally {
			(transporter as unknown as { sendMail: unknown }).sendMail = origSendMail;
		}
	});

	it("runAppointmentReminders sends reminder once and deduplicates via Redis", async () => {
		const origFindMany = prisma.appointment.findMany;
		const origSendMail = transporter.sendMail.bind(transporter);
		const store = new Map<string, string>();
		const sentEmails: string[] = [];

		const origIsOpenDesc = Object.getOwnPropertyDescriptor(
			Object.getPrototypeOf(redisClient),
			"isOpen",
		);
		const origGet = redisClient.get;
		const origSet = redisClient.set;

		Object.defineProperty(redisClient, "isOpen", {
			get: () => true,
			configurable: true,
		});
		(redisClient as unknown as { get: unknown }).get = async (k: string) =>
			store.get(k) ?? null;
		(redisClient as unknown as { set: unknown }).set = async (
			k: string,
			v: string,
		) => {
			store.set(k, v);
			return "OK";
		};
		(transporter as unknown as { sendMail: unknown }).sendMail = async (opts: {
			to: string;
		}) => {
			sentEmails.push(opts.to);
			return { messageId: "msg-1" };
		};
		(prisma.appointment as unknown as { findMany: unknown }).findMany =
			async () => [
				{
					id: "appt-r1",
					serialNumber: 1,
					joiningTime: new Date("2026-12-24T10:30:00Z"),
					patient: { name: "Alice", email: "alice@example.com" },
					doctor: { name: "Dr. Smith", specialization: "ENT" },
					schedule: { meetingLink: "https://meet.google.com/aaa-bbbb-ccc" },
				},
			];

		try {
			const first = await runAppointmentReminders(
				new Date("2026-12-24T10:00:00Z"),
			);
			const second = await runAppointmentReminders(
				new Date("2026-12-24T10:00:00Z"),
			);
			assert.equal(first, 1);
			assert.equal(second, 0);
			assert.deepEqual(sentEmails, ["alice@example.com"]);
		} finally {
			(prisma.appointment as unknown as { findMany: unknown }).findMany =
				origFindMany;
			(transporter as unknown as { sendMail: unknown }).sendMail = origSendMail;
			(redisClient as unknown as { get: unknown }).get = origGet;
			(redisClient as unknown as { set: unknown }).set = origSet;
			if (origIsOpenDesc) {
				Object.defineProperty(redisClient, "isOpen", origIsOpenDesc);
			} else {
				delete (redisClient as unknown as { isOpen?: boolean }).isOpen;
			}
		}
	});
});
