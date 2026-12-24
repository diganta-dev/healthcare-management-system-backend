import PDFDocument from "pdfkit";

export interface IInvoicePdfData {
	merchantInvoiceNumber: string;
	status: string;
	amount: string | number;
	currency: string;
	paymentGateway: string;
	bkashPaymentId?: string | null;
	bkashTrxId?: string | null;
	paidAt?: string | Date | null;
	refundTrxId?: string | null;
	refundAmount?: string | number | null;
	refundReason?: string | null;
	refundedAt?: string | Date | null;
	patientName: string;
	patientEmail?: string | null;
	doctorName: string;
	specialization?: string | null;
	serialNumber?: number | null;
	appointmentTime?: Date | string | null;
	meetingLink?: string | null;
}

export interface IPrescriptionPdfData {
	patientName: string;
	doctorName: string;
	specialization: string;
	date?: Date;
	findings: string;
	medicines: Array<{
		name: string;
		dosage: string;
		duration: string;
		instructions?: string;
	}>;
}

/**
 * Parses standard ISO dates as well as bKash timestamps like
 * "2024-01-01T12:00:00:000 GMT+0600".
 */
export const parseBkashDate = (
	raw?: string | Date | null,
): Date | null => {
	if (!raw) {
		return null;
	}
	if (raw instanceof Date) {
		return Number.isNaN(raw.getTime()) ? null : raw;
	}
	const direct = new Date(raw);
	if (!Number.isNaN(direct.getTime())) {
		return direct;
	}
	// bKash format: YYYY-MM-DDTHH:mm:ss:SSS GMT+0600 -> YYYY-MM-DDTHH:mm:ss.SSS+06:00
	const match = raw
		.trim()
		.match(
			/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}):(\d{3})\s*GMT([+-]\d{2})(\d{2})$/i,
		);
	if (match) {
		const iso = `${match[1]}.${match[2]}${match[3]}:${match[4]}`;
		const parsed = new Date(iso);
		return Number.isNaN(parsed.getTime()) ? null : parsed;
	}
	return null;
};

export const formatDisplayDate = (raw?: string | Date | null): string => {
	const parsed = parseBkashDate(raw);
	return parsed ? parsed.toLocaleString() : "N/A";
};

const renderPdfToBuffer = (
	build: (doc: PDFKit.PDFDocument) => void,
): Promise<Buffer> =>
	new Promise<Buffer>((resolve, reject) => {
		const pdfDocument = new PDFDocument({ margin: 50 });
		const chunks: Buffer[] = [];

		pdfDocument.on("data", (chunk: Buffer) => {
			chunks.push(chunk);
		});
		pdfDocument.on("error", (err: Error) => {
			reject(err);
		});
		pdfDocument.on("end", () => {
			resolve(Buffer.concat(chunks));
		});

		try {
			build(pdfDocument);
			pdfDocument.end();
		} catch (error) {
			reject(error);
		}
	});

export const generateInvoicePdfBuffer = (
	data: IInvoicePdfData,
): Promise<Buffer> =>
	renderPdfToBuffer((doc) => {
		const isRefunded = data.status === "REFUNDED";

		doc
			.fontSize(22)
			.font("Helvetica-Bold")
			.text(
				isRefunded ? "PAYMENT REFUND RECEIPT" : "APPOINTMENT INVOICE / RECEIPT",
				{ align: "center" },
			);
		doc
			.fontSize(11)
			.font("Helvetica")
			.fillColor("#4b5563")
			.text("PH Healthcare System", { align: "center" })
			.fillColor("#000000");

		doc.moveDown(2);

		doc.fontSize(13).font("Helvetica-Bold").text("Appointment Details");
		doc.moveDown(0.4);
		doc
			.fontSize(11)
			.font("Helvetica")
			.text(`Invoice Number: ${data.merchantInvoiceNumber}`)
			.text(`Patient Name: ${data.patientName}`)
			.text(`Doctor Name: Dr. ${data.doctorName}`);

		if (data.specialization) {
			doc.text(`Specialization: ${data.specialization}`);
		}
		if (data.serialNumber !== null && data.serialNumber !== undefined) {
			doc.text(`Serial Number: #${data.serialNumber}`);
		}
		if (data.appointmentTime) {
			doc.text(`Appointment Time: ${formatDisplayDate(data.appointmentTime)}`);
		}
		if (data.meetingLink) {
			doc.text(`Meeting Link: ${data.meetingLink}`);
		}

		doc.moveDown(1.5);

		doc.fontSize(13).font("Helvetica-Bold").text("Payment Summary");
		doc.moveDown(0.4);
		doc
			.fontSize(11)
			.font("Helvetica")
			.text(`Status: ${data.status}`)
			.text(`Amount: ${data.amount} ${data.currency}`)
			.text(`Payment Method: ${data.paymentGateway}`);

		if (data.bkashPaymentId) {
			doc.text(`Payment ID: ${data.bkashPaymentId}`);
		}
		if (data.bkashTrxId) {
			doc.text(`Transaction ID: ${data.bkashTrxId}`);
		}
		if (data.paidAt) {
			doc.text(`Payment Date: ${formatDisplayDate(data.paidAt)}`);
		}

		if (isRefunded) {
			doc.moveDown(1.2);
			doc.fontSize(13).font("Helvetica-Bold").text("Refund Details");
			doc.moveDown(0.4);
			doc.fontSize(11).font("Helvetica");
			if (data.refundTrxId) {
				doc.text(`Refund Transaction ID: ${data.refundTrxId}`);
			}
			if (data.refundAmount !== null && data.refundAmount !== undefined) {
				doc.text(`Refund Amount: ${data.refundAmount} ${data.currency}`);
			}
			if (data.refundReason) {
				doc.text(`Refund Reason: ${data.refundReason}`);
			}
			if (data.refundedAt) {
				doc.text(`Refunded At: ${formatDisplayDate(data.refundedAt)}`);
			}
		}

		doc.moveDown(2.5);
		doc
			.fontSize(10)
			.fillColor("#6b7280")
			.text("Thank you for using PH Healthcare System.", { align: "center" });
	});

export const generatePrescriptionPdfBuffer = (
	data: IPrescriptionPdfData,
): Promise<Buffer> =>
	renderPdfToBuffer((doc) => {
		doc.fontSize(20).font("Helvetica-Bold").text("PH Healthcare System", {
			align: "center",
		});
		doc.fontSize(14).font("Helvetica").text("Prescription", { align: "center" });
		doc.moveDown(2);

		doc
			.fontSize(12)
			.text(`Patient Name: ${data.patientName}`)
			.text(`Doctor Name: ${data.doctorName}`)
			.text(`Specialization: ${data.specialization}`)
			.text(`Date: ${(data.date ?? new Date()).toDateString()}`);
		doc.moveDown();

		doc.fontSize(14).font("Helvetica-Bold").text("Findings");
		doc.fontSize(12).font("Helvetica").text(data.findings);
		doc.moveDown();

		doc.fontSize(14).font("Helvetica-Bold").text("Medicines");
		doc.moveDown(0.5);

		data.medicines.forEach((medicine, i) => {
			doc.fontSize(12).font("Helvetica-Bold").text(`${i + 1}. ${medicine.name}`);
			doc.font("Helvetica").text(`   Dosage: ${medicine.dosage}`);
			doc.text(`   Duration: ${medicine.duration}`);
			if (medicine.instructions) {
				doc.text(`   Instructions: ${medicine.instructions}`);
			}
			doc.moveDown(0.5);
		});
	});
