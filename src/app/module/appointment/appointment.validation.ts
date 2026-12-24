import z from "zod";

export const UpdateAppointmentStatusValidationZodSchema = z.object({
	status: z.enum(["ONGOING", "COMPLETED"]),
});

export const BookAppointmentValidationZodSchema = z.object({
	scheduleId: z.string().trim().min(1, "Schedule ID is required"),
});

export const PayAppointmentValidationZodSchema = z.object({
	appointmentId: z.string().trim().min(1, "Appointment ID is required"),
});

export const CancelAppointmentValidationZodSchema = z.object({
	appointmentId: z.string().trim().min(1, "Appointment ID is required"),
});

export const AppointmentQueryValidationZodSchema = z.object({
	status: z
		.enum(["PENDING", "CONFIRMED", "CANCELLED", "ONGOING", "COMPLETED"])
		.optional(),
	doctorId: z.string().trim().optional(),
	patientId: z.string().trim().optional(),
	doctorEmail: z.string().trim().optional(),
	patientEmail: z.string().trim().optional(),
	page: z
		.string()
		.regex(/^[1-9]\d*$/, "page must be a positive integer starting from 1")
		.optional(),
	limit: z
		.string()
		.regex(/^[1-9]\d*$/, "limit must be a positive integer")
		.refine((v) => Number(v) <= 100, "limit must not exceed 100")
		.optional(),
});
