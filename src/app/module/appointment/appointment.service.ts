import { addMinutes, isBefore, isSameDay, subHours } from "date-fns";
import httpStatus from "http-status";
import {
	AppointmentStatus,
	DoctorVerificationStatus,
	PaymentStatus,
	Role,
	ScheduleStatus,
} from "../../../generated/prisma/enums";
import type { AppointmentWhereInput } from "../../../generated/prisma/models";
import config from "../../config";
import type { IQuery } from "../../interfaces/global.interface";
import { getBkashIdToken } from "../../lib/bkash";
import {
	safeDestroyCloudinaryAsset,
	uploadBufferToCloudinary,
} from "../../lib/cloudinary";
import { sendEmailSafely } from "../../lib/email";
import { formatDisplayDate, generateInvoicePdfBuffer } from "../../lib/pdf";
import { prisma } from "../../lib/prisma";
import { emitToScheduleRoom, emitToUser } from "../../lib/socket";
import type { RequestUser } from "../../middleware/checkAuth";
import { AppError } from "../../utils/AppError";
import type {
	IAppointmentPayload,
	IPaymentAppointmentPayload,
	IUpdateAppointmentPayload,
} from "./appointment.interface";

const CALLBACK_PATH = "/appointment/book-appointment/payment/callback";

export const buildBkashCallbackUrl = (): string => {
	const configured = (config.bkash_callback_url || "").trim().replace(/\/+$/, "");
	if (configured.endsWith(CALLBACK_PATH)) {
		return configured;
	}
	if (configured && !configured.includes("/payment/bkash/callback")) {
		return `${configured}${CALLBACK_PATH}`;
	}
	const baseAppUrl = (config.app_url || config.bak_url || "")
		.trim()
		.replace(/\/+$/, "");
	return `${baseAppUrl}/api/v1${CALLBACK_PATH}`;
};

const parsePagination = (query: IQuery) => {
	const rawLimit = query.limit ? Number(query.limit) : 10;
	const rawPage = query.page ? Number(query.page) : 1;
	const limit =
		Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 100) : 10;
	const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;
	return { page, limit, skip: (page - 1) * limit };
};

const createBkashCheckout = async (params: {
	amount: string;
	payerReference: string;
	merchantInvoiceNumber: string;
}) => {
	let idToken: string | null = null;
	try {
		idToken = await getBkashIdToken();
	} catch {
		throw new AppError(
			httpStatus.BAD_GATEWAY,
			"Unable to connect to the bKash payment gateway",
		);
	}
	if (!idToken) {
		throw new AppError(httpStatus.BAD_GATEWAY, "Failed to get bKash id token");
	}

	let response: Response;
	try {
		response = await fetch(`${config.bkash_base_url}/tokenized/checkout/create`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Accept: "application/json",
				Authorization: idToken,
				"x-app-key": config.bkash_app_key,
			},
			body: JSON.stringify({
				mode: "0011",
				payerReference: params.payerReference,
				callbackURL: buildBkashCallbackUrl(),
				merchantAssociationInfo: "MI05MID54RF09123456One",
				amount: params.amount,
				currency: "BDT",
				intent: "sale",
				merchantInvoiceNumber: params.merchantInvoiceNumber,
			}),
		});
	} catch {
		throw new AppError(
			httpStatus.BAD_GATEWAY,
			"Unable to connect to the bKash payment gateway",
		);
	}

	if (!response.ok) {
		throw new AppError(httpStatus.BAD_REQUEST, "Failed to create bKash payment");
	}

	const result = await response.json();
	if (result.statusCode !== "0000" || !result.paymentID || !result.bkashURL) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			`Failed to create bKash payment: ${result.statusMessage ?? "Unknown error"}`,
		);
	}
	return result;
};

const sanitizeAppointmentMeetingLink = <
	T extends { status: AppointmentStatus; schedule: { meetingLink: string | null } },
>(
	appointment: T,
): T => {
	if (
		appointment.status === AppointmentStatus.PENDING ||
		appointment.status === AppointmentStatus.CANCELLED
	) {
		return {
			...appointment,
			schedule: {
				...appointment.schedule,
				meetingLink: null,
			},
		};
	}
	return appointment;
};

const bookAppointment = async (
	payload: IAppointmentPayload,
	user: RequestUser,
) => {
	const patient = await prisma.patient.findUnique({
		where: { userId: user.userId },
	});
	if (!patient) {
		throw new AppError(httpStatus.NOT_FOUND, "Patient not found");
	}

	const schedule = await prisma.schedule.findUnique({
		where: { id: payload.scheduleId },
		include: { doctor: true },
	});
	if (!schedule || schedule.isDeleted) {
		throw new AppError(httpStatus.NOT_FOUND, "Schedule not found");
	}
	if (schedule.status !== ScheduleStatus.PUBLISHED) {
		throw new AppError(httpStatus.BAD_REQUEST, "Schedule is not published");
	}
	if (
		schedule.doctor.isDeleted ||
		schedule.doctor.verificationStatus !== DoctorVerificationStatus.APPROVED
	) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Doctor is not available for booking",
		);
	}

	const now = new Date();
	if (!isSameDay(now, schedule.startDateTime)) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"This is not Available Schedule for Today",
		);
	}
	if (!isBefore(now, schedule.startDateTime)) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"This Schedule is Already Started",
		);
	}
	if (schedule.availableSlots <= 0) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"No available slots for this schedule. Please choose another schedule.",
		);
	}
	if (
		!schedule.doctor.consultationFee ||
		Number(schedule.doctor.consultationFee) <= 0
	) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Consultation fee is not set for this schedule. Please contact the administrator.",
		);
	}

	const existingAppointment = await prisma.appointment.findFirst({
		where: {
			scheduleId: payload.scheduleId,
			patientId: patient.id,
		},
		include: { payment: true },
	});

	if (existingAppointment) {
		if (existingAppointment.status === AppointmentStatus.PENDING) {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				"You have already booked an appointment for this schedule and it is pending payment. Please complete the payment to confirm your appointment.",
			);
		}
		if (existingAppointment.status === AppointmentStatus.ONGOING) {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				"You have already booked an appointment for this schedule and it is ongoing.",
			);
		}
		if (existingAppointment.status === AppointmentStatus.CONFIRMED) {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				"You have already booked an appointment for this schedule and it is confirmed.",
			);
		}
		if (existingAppointment.status === AppointmentStatus.COMPLETED) {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				"You have already completed an appointment for this schedule.",
			);
		}
	}

	const amount = schedule.doctor.consultationFee.toString();

	// Create or reopen CANCELLED appointment before external bKash call
	const appointment = existingAppointment
		? await prisma.appointment.update({
				where: { id: existingAppointment.id },
				data: {
					status: AppointmentStatus.PENDING,
					serialNumber: null,
					joiningTime: null,
				},
			})
		: await prisma.appointment.create({
				data: {
					status: AppointmentStatus.PENDING,
					scheduleId: payload.scheduleId,
					patientId: patient.id,
					doctorId: schedule.doctorId,
				},
			});

	const bkashResult = await createBkashCheckout({
		amount,
		payerReference: user.email,
		merchantInvoiceNumber: appointment.id,
	});

	if (existingAppointment?.payment) {
		await prisma.payment.update({
			where: { appointmentId: appointment.id },
			data: {
				status: PaymentStatus.UNPAID,
				bkashPaymentId: bkashResult.paymentID,
				bkashTrxId: null,
				paidAt: null,
				refundTrxId: null,
				refundAmount: null,
				refundReason: null,
				refundedAt: null,
				amount: bkashResult.amount,
				payerReference: user.email,
				gatewayResponse: bkashResult,
			},
		});
	} else {
		await prisma.payment.create({
			data: {
				appointmentId: appointment.id,
				bkashPaymentId: bkashResult.paymentID,
				merchantInvoiceNumber: bkashResult.merchantInvoiceNumber,
				payerReference: user.email,
				amount: bkashResult.amount,
				gatewayResponse: bkashResult,
			},
		});
	}

	return {
		appointmentId: appointment.id,
		paymentURL: bkashResult.bkashURL,
	};
};

const payAppointment = async (
	payload: IPaymentAppointmentPayload,
	user: RequestUser,
) => {
	const appointment = await prisma.appointment.findUnique({
		where: { id: payload.appointmentId },
		include: {
			patient: { select: { id: true, userId: true } },
			payment: true,
			schedule: {
				include: { doctor: true },
			},
		},
	});
	if (!appointment) {
		throw new AppError(httpStatus.NOT_FOUND, "Appointment not found");
	}
	if (appointment.patient.userId !== user.userId) {
		throw new AppError(
			httpStatus.FORBIDDEN,
			"You are not authorized to pay for this appointment",
		);
	}
	if (appointment.status !== AppointmentStatus.PENDING) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Appointment is not in pending status",
		);
	}
	if (
		appointment.payment?.status === PaymentStatus.PAID ||
		appointment.payment?.status === PaymentStatus.REFUNDED
	) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Payment for this appointment has already been processed",
		);
	}
	if (
		appointment.schedule.isDeleted ||
		appointment.schedule.status !== ScheduleStatus.PUBLISHED
	) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Schedule is no longer available for payment",
		);
	}
	if (!isBefore(new Date(), appointment.schedule.startDateTime)) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"This Schedule has already started",
		);
	}
	if (appointment.schedule.availableSlots <= 0) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"No available slots remain for this schedule",
		);
	}
	if (
		!appointment.schedule.doctor.consultationFee ||
		Number(appointment.schedule.doctor.consultationFee) <= 0
	) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Consultation fee is not set for this schedule. Please contact the administrator.",
		);
	}

	const amount = appointment.schedule.doctor.consultationFee.toString();
	const bkashResult = await createBkashCheckout({
		amount,
		payerReference: user.email,
		merchantInvoiceNumber: appointment.id,
	});

	if (appointment.payment) {
		await prisma.payment.update({
			where: { appointmentId: appointment.id },
			data: {
				status: PaymentStatus.UNPAID,
				bkashPaymentId: bkashResult.paymentID,
				merchantInvoiceNumber: bkashResult.merchantInvoiceNumber,
				amount: bkashResult.amount,
				gatewayResponse: bkashResult,
			},
		});
	} else {
		await prisma.payment.create({
			data: {
				appointmentId: appointment.id,
				bkashPaymentId: bkashResult.paymentID,
				merchantInvoiceNumber: bkashResult.merchantInvoiceNumber,
				payerReference: user.email,
				amount: bkashResult.amount,
				gatewayResponse: bkashResult,
			},
		});
	}

	return {
		appointmentId: appointment.id,
		paymentURL: bkashResult.bkashURL,
	};
};

const cancelAppointment = async (appointmentId: string, user: RequestUser) => {
	const appointment = await prisma.appointment.findUnique({
		where: { id: appointmentId },
		include: {
			patient: { select: { id: true, userId: true, name: true, email: true } },
			doctor: { select: { id: true, userId: true, name: true } },
			payment: true,
			schedule: true,
		},
	});

	if (!appointment || appointment.patient.userId !== user.userId) {
		throw new AppError(httpStatus.NOT_FOUND, "Appointment not found");
	}
	if (
		appointment.status === AppointmentStatus.ONGOING ||
		appointment.status === AppointmentStatus.COMPLETED
	) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Appointment cannot be cancelled as it is either ongoing or completed",
		);
	}
	if (appointment.status === AppointmentStatus.CANCELLED) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Appointment is already cancelled",
		);
	}

	const wasConfirmedPaid =
		appointment.status === AppointmentStatus.CONFIRMED &&
		appointment.payment?.status === PaymentStatus.PAID;

	const now = new Date();
	const cutOffTime = subHours(appointment.schedule.startDateTime, 1);
	const isEligibleForRefund = wasConfirmedPaid && isBefore(now, cutOffTime);

	let bkashRefundResult: Record<string, unknown> | null = null;
	if (isEligibleForRefund && appointment.payment) {
		const idToken = await getBkashIdToken();
		if (!idToken) {
			throw new AppError(
				httpStatus.BAD_GATEWAY,
				"Failed to get bKash id token",
			);
		}
		const refundResponse = await fetch(
			`${config.bkash_base_url}/tokenized/checkout/payment/refund`,
			{
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Accept: "application/json",
					Authorization: idToken,
					"x-app-key": config.bkash_app_key,
				},
				body: JSON.stringify({
					paymentID: appointment.payment.bkashPaymentId,
					amount: appointment.payment.amount.toString(),
					trxID: appointment.payment.bkashTrxId,
					sku: "Appointment Cancellation",
					reason: "Patient Cancelled The Appointment",
				}),
			},
		);

		if (!refundResponse.ok) {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				"Failed to refund bKash payment",
			);
		}

		const parsed = (await refundResponse.json()) as Record<string, unknown>;
		if (parsed.statusCode !== "0000") {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				`Failed to refund bKash payment: ${String(parsed.statusMessage ?? "Unknown error")}`,
			);
		}
		bkashRefundResult = parsed;
	}

	const txResult = await prisma.$transaction(async (tx) => {
		const updatedAppointment = await tx.appointment.update({
			where: { id: appointmentId },
			data: { status: AppointmentStatus.CANCELLED },
		});

		let updatedScheduleSlots: number | undefined;
		if (wasConfirmedPaid) {
			const updatedSchedule = await tx.schedule.update({
				where: { id: appointment.schedule.id },
				data: { availableSlots: { increment: 1 } },
				select: { availableSlots: true },
			});
			updatedScheduleSlots = updatedSchedule.availableSlots;
		}

		let updatedPayment = null;
		if (appointment.payment) {
			if (bkashRefundResult) {
				updatedPayment = await tx.payment.update({
					where: { appointmentId },
					data: {
						refundTrxId: bkashRefundResult.refundTrxID as string | undefined,
						refundedAt: bkashRefundResult.completedTime as string | undefined,
						refundAmount: bkashRefundResult.amount as string | undefined,
						refundReason: "Patient Cancelled The Appointment",
						status: PaymentStatus.REFUNDED,
						gatewayResponse: bkashRefundResult as object,
					},
					omit: { gatewayResponse: true },
				});
			} else if (!wasConfirmedPaid) {
				updatedPayment = await tx.payment.update({
					where: { appointmentId },
					data: { status: PaymentStatus.CANCELLED },
					omit: { gatewayResponse: true },
				});
			} else {
				updatedPayment = await tx.payment.findUnique({
					where: { appointmentId },
					omit: { gatewayResponse: true },
				});
			}
		}

		return { updatedAppointment, updatedPayment, updatedScheduleSlots };
	});

	await sendEmailSafely({
		to: appointment.patient.email,
		subject: "Appointment Cancelled",
		template: "appointment-cancelled.ejs",
		data: {
			patientName: appointment.patient.name,
			doctorName: appointment.doctor.name,
			appointmentId: appointment.id,
			appointmentTime: appointment.joiningTime
				? formatDisplayDate(appointment.joiningTime)
				: formatDisplayDate(appointment.schedule.startDateTime),
			isRefunded: Boolean(bkashRefundResult),
			refundAmount: bkashRefundResult?.amount ?? null,
			refundTrxId: bkashRefundResult?.refundTrxID ?? null,
		},
	});

	const cancelEvent = {
		appointmentId: appointment.id,
		status: AppointmentStatus.CANCELLED,
		isRefunded: Boolean(bkashRefundResult),
	};
	emitToUser(appointment.patient.userId, "appointment:cancelled", cancelEvent);
	emitToUser(appointment.doctor.userId, "appointment:cancelled", cancelEvent);

	if (wasConfirmedPaid && txResult.updatedScheduleSlots !== undefined) {
		emitToScheduleRoom(appointment.doctor.id, "schedule:slot-updated", {
			scheduleId: appointment.schedule.id,
			doctorId: appointment.doctor.id,
			availableSlots: txResult.updatedScheduleSlots,
		});
	}

	return {
		appointment: txResult.updatedAppointment,
		payment: txResult.updatedPayment,
		isRefunded: Boolean(bkashRefundResult),
	};
};

// biome-ignore lint/suspicious/noExplicitAny: Express query map
const bookAppointmentPaymentCallback = async (query: Record<string, any>) => {
	const paymentId = query.paymentID as string | undefined;
	const status = query.status as string | undefined;

	if (!paymentId) {
		throw new AppError(httpStatus.BAD_REQUEST, "Payment Id Missing");
	}
	if (!status) {
		throw new AppError(httpStatus.BAD_REQUEST, "Payment Status is Missing");
	}

	if (status === "failure") {
		await prisma.payment.updateMany({
			where: {
				bkashPaymentId: paymentId,
				status: { notIn: [PaymentStatus.PAID, PaymentStatus.REFUNDED] },
			},
			data: { status: PaymentStatus.FAILED },
		});
		return {
			redirectUrl: `${config.frontend_url}/dashboard/my-appointments?status=failure`,
		};
	}

	if (status === "cancel") {
		await prisma.payment.updateMany({
			where: {
				bkashPaymentId: paymentId,
				status: { notIn: [PaymentStatus.PAID, PaymentStatus.REFUNDED] },
			},
			data: { status: PaymentStatus.CANCELLED },
		});
		return {
			redirectUrl: `${config.frontend_url}/dashboard/my-appointments?status=cancel`,
		};
	}

	if (status !== "success") {
		return {
			redirectUrl: `${config.frontend_url}/dashboard/my-appointments?error=payment_failed`,
		};
	}

	// Idempotency check BEFORE calling bKash execute again
	const existingPayment = await prisma.payment.findUnique({
		where: { bkashPaymentId: paymentId },
		include: {
			appointment: {
				include: {
					schedule: true,
					patient: true,
					doctor: true,
				},
			},
		},
	});
	if (!existingPayment) {
		throw new AppError(httpStatus.NOT_FOUND, "Payment record not found");
	}
	if (
		existingPayment.status === PaymentStatus.PAID &&
		existingPayment.appointment.status === AppointmentStatus.CONFIRMED
	) {
		return {
			redirectUrl: `${config.frontend_url}/dashboard/my-appointments?status=success`,
		};
	}

	// Execute bKash payment OUTSIDE DB transaction
	const idToken = await getBkashIdToken();
	if (!idToken) {
		throw new AppError(httpStatus.BAD_GATEWAY, "Failed to get bKash id token");
	}
	const executeResponse = await fetch(
		`${config.bkash_base_url}/tokenized/checkout/execute`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Accept: "application/json",
				Authorization: idToken,
				"x-app-key": config.bkash_app_key,
			},
			body: JSON.stringify({ paymentID: paymentId }),
		},
	);
	if (!executeResponse.ok) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Failed to execute bKash payment",
		);
	}
	const executeResult = await executeResponse.json();

	if (executeResult.statusCode && executeResult.statusCode !== "0000") {
		await prisma.payment.updateMany({
			where: {
				bkashPaymentId: paymentId,
				status: { notIn: [PaymentStatus.PAID, PaymentStatus.REFUNDED] },
			},
			data: {
				status: PaymentStatus.FAILED,
				gatewayResponse: executeResult,
			},
		});
		const encodedMessage = encodeURIComponent(
			String(executeResult.statusMessage ?? "Payment failed"),
		);
		return {
			redirectUrl: `${config.frontend_url}/dashboard/my-appointments?status=failure&message=${encodedMessage}`,
		};
	}

	const committed = await prisma.$transaction(async (tx) => {
		const appointment = await tx.appointment.findUnique({
			where: { id: executeResult.merchantInvoiceNumber },
			include: { schedule: true, patient: true, doctor: true },
		});
		if (!appointment) {
			throw new AppError(httpStatus.NOT_FOUND, "Appointment not found");
		}
		if (appointment.status === AppointmentStatus.CONFIRMED) {
			return {
				alreadyConfirmed: true as const,
				appointment,
				serialNumber: appointment.serialNumber ?? 1,
				joiningTime: appointment.joiningTime ?? appointment.schedule.startDateTime,
				availableSlots: appointment.schedule.availableSlots,
			};
		}

		// Atomic slot decrement to prevent overselling
		const slotUpdate = await tx.schedule.updateMany({
			where: {
				id: appointment.schedule.id,
				availableSlots: { gt: 0 },
			},
			data: { availableSlots: { decrement: 1 } },
		});
		if (slotUpdate.count === 0) {
			throw new AppError(
				httpStatus.CONFLICT,
				"No available slots left for this schedule",
			);
		}

		const updatedSchedule = await tx.schedule.findUnique({
			where: { id: appointment.schedule.id },
			select: { availableSlots: true },
		});

		// Monotonic serial number so cancellations never cause collisions
		const maxAgg = await tx.appointment.aggregate({
			where: { scheduleId: appointment.schedule.id },
			_max: { serialNumber: true },
		});
		const serialNumber = (maxAgg._max.serialNumber ?? 0) + 1;
		const joiningTime = addMinutes(
			appointment.schedule.startDateTime,
			(serialNumber - 1) * 20,
		);

		await tx.appointment.update({
			where: { id: appointment.id },
			data: {
				status: AppointmentStatus.CONFIRMED,
				joiningTime,
				serialNumber,
			},
		});

		await tx.payment.update({
			where: {
				appointmentId: appointment.id,
				bkashPaymentId: paymentId,
			},
			data: {
				status: PaymentStatus.PAID,
				bkashTrxId: executeResult.trxID,
				paidAt: executeResult.paymentExecuteTime,
				gatewayResponse: executeResult,
			},
		});

		return {
			alreadyConfirmed: false as const,
			appointment,
			serialNumber,
			joiningTime,
			availableSlots:
				updatedSchedule?.availableSlots ??
				Math.max(0, appointment.schedule.availableSlots - 1),
		};
	});

	if (!committed.alreadyConfirmed) {
		const pdfBuffer = await generateInvoicePdfBuffer({
			merchantInvoiceNumber: committed.appointment.id,
			status: PaymentStatus.PAID,
			amount: executeResult.amount,
			currency: "BDT",
			paymentGateway: "bkash",
			bkashPaymentId: paymentId,
			bkashTrxId: executeResult.trxID,
			paidAt: executeResult.paymentExecuteTime,
			patientName: committed.appointment.patient.name,
			patientEmail: committed.appointment.patient.email,
			doctorName: committed.appointment.doctor.name,
			specialization: committed.appointment.doctor.specialization,
			serialNumber: committed.serialNumber,
			appointmentTime: committed.joiningTime,
			meetingLink: committed.appointment.schedule.meetingLink,
		});

		await sendEmailSafely({
			to: committed.appointment.patient.email,
			subject: "Appointment Confirmation",
			template: "appointment-confirmation.ejs",
			data: {
				patientName: committed.appointment.patient.name,
				doctorName: committed.appointment.doctor.name,
				serialNumber: committed.serialNumber,
				appointmentTime: formatDisplayDate(committed.joiningTime),
				meetingLink: committed.appointment.schedule.meetingLink,
			},
			attachments: [
				{
					filename: "invoice.pdf",
					content: pdfBuffer,
					contentType: "application/pdf",
				},
			],
		});

		const confirmEvent = {
			appointmentId: committed.appointment.id,
			status: AppointmentStatus.CONFIRMED,
			serialNumber: committed.serialNumber,
			joiningTime: committed.joiningTime,
		};
		emitToUser(
			committed.appointment.patient.userId,
			"appointment:confirmed",
			confirmEvent,
		);
		emitToUser(
			committed.appointment.doctor.userId,
			"appointment:confirmed",
			confirmEvent,
		);
		emitToScheduleRoom(committed.appointment.doctor.id, "schedule:slot-updated", {
			scheduleId: committed.appointment.schedule.id,
			doctorId: committed.appointment.doctor.id,
			availableSlots: committed.availableSlots,
		});
	}

	return {
		redirectUrl: `${config.frontend_url}/dashboard/my-appointments?status=success`,
	};
};

const updateAppointmentStatus = async (
	user: RequestUser,
	payload: IUpdateAppointmentPayload,
	appointmentId: string,
) => {
	const doctor = await prisma.doctor.findUnique({
		where: { userId: user.userId },
	});
	if (!doctor) {
		throw new AppError(httpStatus.NOT_FOUND, "Doctor not found");
	}

	const appointment = await prisma.appointment.findUnique({
		where: { id: appointmentId, doctorId: doctor.id },
		include: { patient: { select: { userId: true } } },
	});
	if (!appointment) {
		throw new AppError(httpStatus.NOT_FOUND, "Appointment not found");
	}
	if (appointment.status === AppointmentStatus.COMPLETED) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Appointment is already completed",
		);
	}
	if (appointment.status === AppointmentStatus.CANCELLED) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Appointment is cancelled, you cannot update it",
		);
	}
	if (appointment.status === AppointmentStatus.PENDING) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Appointment is pending payment and cannot be started yet",
		);
	}

	let nextStatus: AppointmentStatus;
	if (appointment.status === AppointmentStatus.CONFIRMED) {
		if (payload.status !== AppointmentStatus.ONGOING) {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				"Confirmed appointment can only transition to ONGOING",
			);
		}
		nextStatus = AppointmentStatus.ONGOING;
	} else if (appointment.status === AppointmentStatus.ONGOING) {
		if (payload.status !== AppointmentStatus.COMPLETED) {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				"Ongoing appointment can only transition to COMPLETED",
			);
		}
		nextStatus = AppointmentStatus.COMPLETED;
	} else {
		throw new AppError(httpStatus.BAD_REQUEST, "Invalid status transition");
	}

	const updatedAppointment = await prisma.appointment.update({
		where: { id: appointmentId },
		data: { status: nextStatus },
	});

	const statusEvent = {
		appointmentId: updatedAppointment.id,
		status: updatedAppointment.status,
	};
	emitToUser(
		appointment.patient.userId,
		"appointment:status-updated",
		statusEvent,
	);
	emitToUser(doctor.userId, "appointment:status-updated", statusEvent);

	return updatedAppointment;
};

const uploadMedicalRecord = async (
	appointmentId: string,
	file: Express.Multer.File,
	user: RequestUser,
) => {
	const appointment = await prisma.appointment.findUnique({
		where: { id: appointmentId },
		include: {
			patient: { select: { userId: true } },
			doctor: { select: { userId: true } },
		},
	});
	if (!appointment) {
		throw new AppError(httpStatus.NOT_FOUND, "Appointment not found");
	}
	if (
		user.role === Role.PATIENT &&
		appointment.patient.userId !== user.userId
	) {
		throw new AppError(
			httpStatus.FORBIDDEN,
			"You are not authorized to upload a record for this appointment",
		);
	}
	if (user.role === Role.DOCTOR && appointment.doctor.userId !== user.userId) {
		throw new AppError(
			httpStatus.FORBIDDEN,
			"You are not authorized to upload a record for this appointment",
		);
	}

	const isPdf = file.mimetype === "application/pdf";
	const uploadResult = await uploadBufferToCloudinary(file.buffer, {
		resource_type: isPdf ? "raw" : "image",
		folder: "ph-healthcare/medical-records",
	});

	const oldPublicId = appointment.recordPublicId;
	let updated: Awaited<ReturnType<typeof prisma.appointment.update>>;
	try {
		updated = await prisma.appointment.update({
			where: { id: appointment.id },
			data: {
				recordUrl: uploadResult.secure_url,
				recordPublicId: uploadResult.public_id,
			},
		});
	} catch (error) {
		await safeDestroyCloudinaryAsset(
			uploadResult.public_id,
			isPdf ? "raw" : "image",
		);
		throw error;
	}

	if (oldPublicId) {
		await safeDestroyCloudinaryAsset(
			oldPublicId,
			oldPublicId.endsWith(".pdf") ? "raw" : "image",
		);
	}

	const recordEvent = {
		appointmentId: updated.id,
		recordUrl: updated.recordUrl,
	};
	emitToUser(
		appointment.patient.userId,
		"appointment:record-uploaded",
		recordEvent,
	);
	emitToUser(
		appointment.doctor.userId,
		"appointment:record-uploaded",
		recordEvent,
	);

	return updated;
};

const getMyAppointments = async (user: RequestUser, query: IQuery) => {
	const { page, limit, skip } = parsePagination(query);

	const patient = await prisma.patient.findUnique({
		where: { userId: user.userId },
	});
	if (!patient) {
		throw new AppError(httpStatus.NOT_FOUND, "Patient not found");
	}
	const andConditions: AppointmentWhereInput[] = [{ patientId: patient.id }];
	if (query.status) {
		andConditions.push({ status: query.status as AppointmentStatus });
	}
	const whereCondition: AppointmentWhereInput = { AND: andConditions };

	const [appointments, total] = await Promise.all([
		prisma.appointment.findMany({
			where: whereCondition,
			take: limit,
			skip,
			orderBy: { createdAt: "desc" },
			include: {
				schedule: true,
				doctor: {
					select: {
						name: true,
						email: true,
						consultationFee: true,
						specialization: true,
					},
				},
				payment: {
					omit: { gatewayResponse: true },
				},
			},
		}),
		prisma.appointment.count({ where: whereCondition }),
	]);

	return {
		data: appointments.map(sanitizeAppointmentMeetingLink),
		meta: {
			page,
			limit,
			total,
			totalPages: Math.ceil(total / limit),
		},
	};
};

const getDoctorAppointments = async (user: RequestUser, query: IQuery) => {
	const { page, limit, skip } = parsePagination(query);
	const doctor = await prisma.doctor.findUnique({
		where: { userId: user.userId },
	});
	if (!doctor) {
		throw new AppError(httpStatus.NOT_FOUND, "Doctor not found");
	}
	const andConditions: AppointmentWhereInput[] = [{ doctorId: doctor.id }];
	if (query.status) {
		andConditions.push({ status: query.status as AppointmentStatus });
	}
	const whereCondition: AppointmentWhereInput = { AND: andConditions };

	const [appointments, total] = await Promise.all([
		prisma.appointment.findMany({
			where: whereCondition,
			take: limit,
			skip,
			orderBy: { createdAt: "desc" },
			include: {
				schedule: true,
				patient: {
					select: { name: true, email: true, id: true, contactNumber: true },
				},
				payment: {
					omit: { gatewayResponse: true },
				},
			},
		}),
		prisma.appointment.count({ where: whereCondition }),
	]);

	return {
		data: appointments,
		meta: {
			page,
			limit,
			total,
			totalPages: Math.ceil(total / limit),
		},
	};
};

const getAllAppointments = async (query: IQuery) => {
	const { page, limit, skip } = parsePagination(query);
	const andConditions: AppointmentWhereInput[] = [];
	if (query.status) {
		andConditions.push({ status: query.status as AppointmentStatus });
	}
	if (query.doctorId) {
		andConditions.push({ doctorId: query.doctorId });
	}
	if (query.patientId) {
		andConditions.push({ patientId: query.patientId });
	}
	if (query.doctorEmail) {
		andConditions.push({ doctor: { email: query.doctorEmail } });
	}
	if (query.patientEmail) {
		andConditions.push({ patient: { email: query.patientEmail } });
	}
	const whereCondition: AppointmentWhereInput =
		andConditions.length > 0 ? { AND: andConditions } : {};

	const [appointments, total] = await Promise.all([
		prisma.appointment.findMany({
			where: whereCondition,
			take: limit,
			skip,
			orderBy: { createdAt: "desc" },
			include: {
				schedule: true,
				doctor: {
					select: { name: true, email: true, id: true, specialization: true },
				},
				patient: {
					select: { name: true, email: true, id: true, contactNumber: true },
				},
				payment: true,
			},
		}),
		prisma.appointment.count({ where: whereCondition }),
	]);

	return {
		data: appointments,
		meta: {
			page,
			limit,
			total,
			totalPages: Math.ceil(total / limit),
		},
	};
};

const getSingleAppointment = async (
	user: RequestUser,
	appointmentId: string,
) => {
	const appointment = await prisma.appointment.findUnique({
		where: { id: appointmentId },
		include: {
			schedule: true,
			doctor: {
				select: { name: true, email: true, userId: true, specialization: true },
			},
			patient: {
				select: { name: true, email: true, userId: true, contactNumber: true },
			},
			payment: true,
		},
	});
	if (!appointment) {
		throw new AppError(httpStatus.NOT_FOUND, "Appointment not found");
	}
	if (
		user.role === Role.PATIENT &&
		appointment.patient.userId !== user.userId
	) {
		throw new AppError(
			httpStatus.FORBIDDEN,
			"You are not the owner of this appointment",
		);
	}
	if (
		user.role === Role.DOCTOR &&
		appointment.doctor.userId !== user.userId
	) {
		throw new AppError(
			httpStatus.FORBIDDEN,
			"You are not the owner of this appointment",
		);
	}

	const isAdmin = user.role === Role.ADMIN || user.role === Role.SUPER_ADMIN;
	if (!isAdmin) {
		const sanitized =
			user.role === Role.PATIENT
				? sanitizeAppointmentMeetingLink(appointment)
				: appointment;
		if (sanitized.payment) {
			const { gatewayResponse: _hidden, ...safePayment } = sanitized.payment;
			return { ...sanitized, payment: safePayment };
		}
		return sanitized;
	}
	return appointment;
};

export const AppointmentService = {
	bookAppointment,
	payAppointment,
	bookAppointmentPaymentCallback,
	cancelAppointment,
	updateAppointmentStatus,
	uploadMedicalRecord,
	getMyAppointments,
	getDoctorAppointments,
	getAllAppointments,
	getSingleAppointment,
};
