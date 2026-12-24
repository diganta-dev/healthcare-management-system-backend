import httpStatus from "http-status";
import { PaymentStatus, Role } from "../../../generated/prisma/enums";
import type { PaymentWhereInput } from "../../../generated/prisma/models";
import type { IQuery } from "../../interfaces/global.interface";
import { generateInvoicePdfBuffer } from "../../lib/pdf";
import { prisma } from "../../lib/prisma";
import type { RequestUser } from "../../middleware/checkAuth";
import { AppError } from "../../utils/AppError";

const sanitizeFilename = (raw: string): string =>
	raw.replace(/[^a-zA-Z0-9_-]/g, "_");

const parsePagination = (query: IQuery) => {
	const rawLimit = query.limit ? Number(query.limit) : 10;
	const rawPage = query.page ? Number(query.page) : 1;
	const limit =
		Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 100) : 10;
	const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;
	return { page, limit, skip: (page - 1) * limit };
};

const getMyPayment = async (query: IQuery, user: RequestUser) => {
	const { page, limit, skip } = parsePagination(query);

	const patient = await prisma.patient.findUnique({
		where: {
			userId: user.userId,
		},
	});
	if (!patient) {
		throw new AppError(httpStatus.NOT_FOUND, "Patient not found");
	}
	const andConditions: PaymentWhereInput[] = [
		{
			appointment: {
				patientId: patient.id,
			},
		},
	];
	if (query.status) {
		andConditions.push({
			status: query.status as PaymentStatus,
		});
	}

	const [payments, total] = await Promise.all([
		prisma.payment.findMany({
			where: { AND: andConditions },
			skip,
			take: limit,
			orderBy: { createdAt: "desc" },
			omit: { gatewayResponse: true },
			include: {
				appointment: {
					include: {
						doctor: {
							select: {
								id: true,
								name: true,
								email: true,
								specialization: true,
							},
						},
					},
				},
			},
		}),
		prisma.payment.count({ where: { AND: andConditions } }),
	]);

	return {
		meta: {
			page,
			limit,
			total,
			totalPages: Math.ceil(total / limit),
		},
		data: payments,
	};
};

const getAllPayments = async (query: IQuery) => {
	const { page, limit, skip } = parsePagination(query);

	const andConditions: PaymentWhereInput[] = [];
	if (query.email) {
		andConditions.push({
			appointment: {
				patient: {
					email: String(query.email).trim().toLowerCase(),
				},
			},
		});
	}
	if (query.status) {
		andConditions.push({
			status: query.status as PaymentStatus,
		});
	}

	const whereCondition: PaymentWhereInput =
		andConditions.length > 0 ? { AND: andConditions } : {};

	const [payments, total] = await Promise.all([
		prisma.payment.findMany({
			where: whereCondition,
			skip,
			take: limit,
			orderBy: { createdAt: "desc" },
			include: {
				appointment: {
					include: {
						patient: {
							select: { id: true, name: true, email: true },
						},
						doctor: {
							select: {
								id: true,
								name: true,
								email: true,
								specialization: true,
							},
						},
					},
				},
			},
		}),
		prisma.payment.count({ where: whereCondition }),
	]);

	return {
		meta: {
			page,
			limit,
			total,
			totalPages: Math.ceil(total / limit),
		},
		data: payments,
	};
};

const findAuthorizedPayment = async (paymentId: string, user: RequestUser) => {
	const payment = await prisma.payment.findFirst({
		where: { id: paymentId },
		include: {
			appointment: {
				include: {
					patient: {
						select: { id: true, userId: true, name: true, email: true },
					},
					doctor: {
						select: {
							id: true,
							userId: true,
							name: true,
							specialization: true,
						},
					},
					schedule: {
						select: {
							meetingLink: true,
							startDateTime: true,
						},
					},
				},
			},
		},
	});

	if (!payment) {
		throw new AppError(httpStatus.NOT_FOUND, "Payment not found");
	}
	if (user.role === Role.PATIENT) {
		if (payment.appointment.patient.userId !== user.userId) {
			throw new AppError(
				httpStatus.FORBIDDEN,
				"You are not authorized to view this payment",
			);
		}
	}
	if (user.role === Role.DOCTOR) {
		if (payment.appointment.doctor.userId !== user.userId) {
			throw new AppError(
				httpStatus.FORBIDDEN,
				"You are not authorized to view this payment",
			);
		}
	}

	return payment;
};

const getSinglePayment = async (paymentId: string, user: RequestUser) => {
	const payment = await findAuthorizedPayment(paymentId, user);
	const isAdmin = user.role === Role.ADMIN || user.role === Role.SUPER_ADMIN;
	if (!isAdmin) {
		const { gatewayResponse: _hidden, ...safePayment } = payment;
		return safePayment;
	}
	return payment;
};

const generateInvoiceForPayment = async (
	paymentId: string,
	user: RequestUser,
) => {
	const payment = await findAuthorizedPayment(paymentId, user);

	if (
		payment.status !== PaymentStatus.PAID &&
		payment.status !== PaymentStatus.REFUNDED
	) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Invoice is only available for paid or refunded payments",
		);
	}

	const isPaid = payment.status === PaymentStatus.PAID;
	const buffer = await generateInvoicePdfBuffer({
		merchantInvoiceNumber: payment.merchantInvoiceNumber,
		status: payment.status,
		amount: payment.amount.toString(),
		currency: payment.currency,
		paymentGateway: payment.paymentGateway,
		bkashPaymentId: payment.bkashPaymentId,
		bkashTrxId: payment.bkashTrxId,
		paidAt: payment.paidAt,
		refundTrxId: payment.refundTrxId,
		refundAmount: payment.refundAmount?.toString() ?? null,
		refundReason: payment.refundReason,
		refundedAt: payment.refundedAt,
		patientName: payment.appointment.patient.name,
		patientEmail: payment.appointment.patient.email,
		doctorName: payment.appointment.doctor.name,
		specialization: payment.appointment.doctor.specialization,
		serialNumber: payment.appointment.serialNumber,
		appointmentTime:
			payment.appointment.joiningTime ??
			payment.appointment.schedule.startDateTime,
		meetingLink: isPaid ? payment.appointment.schedule.meetingLink : null,
	});

	const prefix = payment.status === PaymentStatus.REFUNDED ? "receipt" : "invoice";
	const filename = `${prefix}-${sanitizeFilename(payment.merchantInvoiceNumber)}.pdf`;

	return { buffer, filename };
};

export const PaymentService = {
	getMyPayment,
	getAllPayments,
	getSinglePayment,
	generateInvoiceForPayment,
};
