import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PaymentStatus, Role } from "../src/generated/prisma/enums";
import {
	generateInvoicePdfBuffer,
	generatePrescriptionPdfBuffer,
	parseBkashDate,
} from "../src/app/lib/pdf";
import { prisma } from "../src/app/lib/prisma";
import { PaymentService } from "../src/app/module/payment/payment.service";
import { AppError } from "../src/app/utils/AppError";

describe("Task 4: Downloadable PDF Invoices & Payment Ownership", () => {
	it("parseBkashDate handles bKash timestamps, ISO strings, and invalid values", () => {
		const bkash = parseBkashDate("2026-12-24T12:30:45:123 GMT+0600");
		assert.ok(bkash instanceof Date);
		assert.equal(bkash.toISOString(), "2026-12-24T06:30:45.123Z");

		const iso = parseBkashDate("2026-12-24T10:00:00.000Z");
		assert.ok(iso instanceof Date);
		assert.equal(parseBkashDate("not-a-date"), null);
		assert.equal(parseBkashDate(null), null);
	});

	it("generates valid PDF buffers for paid invoices, refunded receipts, and prescriptions", async () => {
		const paidPdf = await generateInvoicePdfBuffer({
			merchantInvoiceNumber: "INV-001",
			status: "PAID",
			amount: "500.00",
			currency: "BDT",
			paymentGateway: "bkash",
			bkashPaymentId: "PAY123",
			bkashTrxId: "TRX456",
			paidAt: "2026-12-24T12:30:45:123 GMT+0600",
			patientName: "Alice",
			doctorName: "Smith",
			specialization: "Cardiology",
			serialNumber: 2,
			appointmentTime: new Date("2026-12-24T10:00:00Z"),
			meetingLink: "https://meet.google.com/abc-defg-hij",
		});
		assert.ok(paidPdf.length > 500);
		assert.equal(paidPdf.subarray(0, 5).toString("utf8"), "%PDF-");

		const refundedPdf = await generateInvoicePdfBuffer({
			merchantInvoiceNumber: "INV-002",
			status: "REFUNDED",
			amount: "500.00",
			currency: "BDT",
			paymentGateway: "bkash",
			refundTrxId: "REF789",
			refundAmount: "500.00",
			refundReason: "Patient cancelled",
			refundedAt: "2026-12-24T13:00:00:000 GMT+0600",
			patientName: "Alice",
			doctorName: "Smith",
		});
		assert.ok(refundedPdf.length > 500);
		assert.equal(refundedPdf.subarray(0, 5).toString("utf8"), "%PDF-");

		const rxPdf = await generatePrescriptionPdfBuffer({
			patientName: "Alice",
			doctorName: "Dr. Smith",
			specialization: "Cardiology",
			findings: "Mild fever and cough",
			medicines: [
				{
					name: "Paracetamol",
					dosage: "500mg",
					duration: "5 days",
					instructions: "After meal",
				},
			],
		});
		assert.ok(rxPdf.length > 500);
		assert.equal(rxPdf.subarray(0, 5).toString("utf8"), "%PDF-");
	});

	it("enforces patient/doctor userId ownership, hides gatewayResponse, and downloads invoice PDF", async () => {
		const origFindFirst = prisma.payment.findFirst;
		const makePayment = (status: PaymentStatus) => ({
			id: "pay-1",
			status,
			amount: { toString: () => "700.00" },
			currency: "BDT",
			paymentGateway: "bkash",
			merchantInvoiceNumber: "appt/1",
			bkashPaymentId: "BPAY1",
			bkashTrxId: "TRX1",
			paidAt: "2026-12-24T12:00:00:000 GMT+0600",
			gatewayResponse: { secret: "raw" },
			refundTrxId: null,
			refundAmount: null,
			refundReason: null,
			refundedAt: null,
			appointment: {
				serialNumber: 1,
				joiningTime: new Date("2026-12-24T10:00:00Z"),
				patient: {
					id: "patient-profile-id",
					userId: "user-patient-1",
					name: "Alice",
					email: "alice@test.com",
				},
				doctor: {
					id: "doctor-profile-id",
					userId: "user-doctor-1",
					name: "Smith",
					specialization: "GP",
				},
				schedule: {
					meetingLink: "https://meet.google.com/aaa-bbbb-ccc",
					startDateTime: new Date("2026-12-24T09:40:00Z"),
				},
			},
		});

		try {
			(prisma.payment as unknown as { findFirst: unknown }).findFirst =
				async () => makePayment(PaymentStatus.PAID);

			// Owning patient succeeds and gatewayResponse is stripped
			const patientView = await PaymentService.getSinglePayment("pay-1", {
				userId: "user-patient-1",
				email: "alice@test.com",
				name: "Alice",
				role: Role.PATIENT,
			});
			assert.equal("gatewayResponse" in patientView, false);

			// Owning doctor succeeds
			await PaymentService.getSinglePayment("pay-1", {
				userId: "user-doctor-1",
				email: "smith@test.com",
				name: "Smith",
				role: Role.DOCTOR,
			});

			// Non-owner gets AppError 403
			await assert.rejects(
				() =>
					PaymentService.getSinglePayment("pay-1", {
						userId: "other-user",
						email: "other@test.com",
						name: "Other",
						role: Role.PATIENT,
					}),
				(err: unknown) => err instanceof AppError && err.statusCode === 403,
			);

			// Paid invoice downloads cleanly with sanitized filename
			const inv = await PaymentService.generateInvoiceForPayment("pay-1", {
				userId: "user-patient-1",
				email: "alice@test.com",
				name: "Alice",
				role: Role.PATIENT,
			});
			assert.equal(inv.filename, "invoice-appt_1.pdf");
			assert.equal(inv.buffer.subarray(0, 5).toString("utf8"), "%PDF-");

			// Unpaid payment cannot download invoice
			(prisma.payment as unknown as { findFirst: unknown }).findFirst =
				async () => makePayment(PaymentStatus.UNPAID);
			await assert.rejects(
				() =>
					PaymentService.generateInvoiceForPayment("pay-1", {
						userId: "user-patient-1",
						email: "alice@test.com",
						name: "Alice",
						role: Role.PATIENT,
					}),
				(err: unknown) => err instanceof AppError && err.statusCode === 400,
			);
		} finally {
			(prisma.payment as unknown as { findFirst: unknown }).findFirst =
				origFindFirst;
		}
	});
});
