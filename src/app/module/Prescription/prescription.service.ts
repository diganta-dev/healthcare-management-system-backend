import httpStatus from "http-status";
import { AppointmentStatus, Role } from "../../../generated/prisma/enums";
import config from "../../config";
import {
	safeDestroyCloudinaryAsset,
	uploadBufferToCloudinary,
} from "../../lib/cloudinary";
import { transporter } from "../../lib/nodemailer";
import { generatePrescriptionPdfBuffer } from "../../lib/pdf";
import { prisma } from "../../lib/prisma";
import { emitToUser } from "../../lib/socket";
import type { RequestUser } from "../../middleware/checkAuth";
import { AppError } from "../../utils/AppError";
import type { IPrescriptionPayload } from "./prescription.interface";

const createPrescription = async (
	payload: IPrescriptionPayload,
	user: RequestUser,
) => {
	const doctor = await prisma.doctor.findUnique({
		where: { userId: user.userId },
	});

	if (!doctor) {
		throw new AppError(httpStatus.NOT_FOUND, "Doctor Profile Not Found");
	}

	const appointment = await prisma.appointment.findUnique({
		where: { id: payload.appointmentId, doctorId: doctor.id },
		include: { patient: true },
	});

	if (!appointment) {
		throw new AppError(httpStatus.NOT_FOUND, "Appointment Not Found");
	}

	if (appointment.status !== AppointmentStatus.COMPLETED) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Prescription Can Only Be Written For A Completed Appointment",
		);
	}

	if (appointment.prescriptionUrl) {
		throw new AppError(
			httpStatus.CONFLICT,
			"A Prescription Already Exists For This Appointment",
		);
	}

	const pdfBuffer = await generatePrescriptionPdfBuffer({
		patientName: appointment.patient.name,
		doctorName: doctor.name,
		specialization: doctor.specialization,
		findings: payload.findings,
		medicines: payload.medicines,
	});

	const uploadResult = await uploadBufferToCloudinary(pdfBuffer, {
		resource_type: "raw",
		format: "pdf",
		folder: "ph-healthcare/prescriptions",
	});

	let updatedAppointment: Awaited<ReturnType<typeof prisma.appointment.update>>;
	try {
		updatedAppointment = await prisma.appointment.update({
			where: { id: appointment.id },
			data: {
				prescriptionUrl: uploadResult.secure_url,
				prescriptionPublicId: uploadResult.public_id,
			},
		});
	} catch (error) {
		await safeDestroyCloudinaryAsset(uploadResult.public_id, "raw");
		throw error;
	}

	try {
		await transporter.sendMail({
			from: config.SENDER_EMAIL_USER,
			to: appointment.patient.email,
			subject: `Your Prescription - ${config.app_name || "PH Healthcare System"}`,
			text: "Please find your prescription attached.",
			attachments: [
				{
					filename: "prescription.pdf",
					content: pdfBuffer,
					contentType: "application/pdf",
				},
			],
		});
	} catch (error) {
		console.error(
			`Failed to send prescription email for appointment ${appointment.id}:`,
			error,
		);
	}

	const eventPayload = {
		appointmentId: appointment.id,
		prescriptionUrl: updatedAppointment.prescriptionUrl,
	};
	emitToUser(appointment.patient.userId, "prescription:created", eventPayload);
	emitToUser(doctor.userId, "prescription:created", eventPayload);

	return updatedAppointment;
};

const getSinglePrescription = async (
	appointmentId: string,
	user: RequestUser,
) => {
	const appointment = await prisma.appointment.findUnique({
		where: { id: appointmentId },
		select: {
			id: true,
			status: true,
			serialNumber: true,
			joiningTime: true,
			prescriptionUrl: true,
			recordUrl: true,
			createdAt: true,
			updatedAt: true,
			doctor: {
				select: {
					id: true,
					userId: true,
					name: true,
					specialization: true,
					qualifications: true,
				},
			},
			patient: {
				select: {
					id: true,
					userId: true,
					name: true,
					email: true,
					contactNumber: true,
				},
			},
		},
	});
	if (!appointment) {
		throw new AppError(httpStatus.NOT_FOUND, "Appointment not found");
	}
	if (user.role === Role.DOCTOR) {
		if (appointment.doctor.userId !== user.userId) {
			throw new AppError(
				httpStatus.FORBIDDEN,
				"You are not authorized to view this prescription",
			);
		}
	}
	if (user.role === Role.PATIENT) {
		if (appointment.patient.userId !== user.userId) {
			throw new AppError(
				httpStatus.FORBIDDEN,
				"You are not authorized to view this prescription",
			);
		}
	}
	if (!appointment.prescriptionUrl) {
		throw new AppError(
			httpStatus.NOT_FOUND,
			"No Prescription Has Been Created For This Appointment",
		);
	}
	return {
		appointment,
		prescriptionUrl: appointment.prescriptionUrl,
	};
};

export const PrescriptionService = {
	createPrescription,
	getSinglePrescription,
};
