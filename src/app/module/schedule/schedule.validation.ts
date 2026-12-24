import { z } from "zod";

export const CreateScheduleValidationZodSchema = z.object({
	startDateTime: z.coerce.date("Invalid Start Date Time"),
	endDateTime: z.coerce.date("Invalid End Date Time"),
	meetingLink: z.url("Invalid Meeting Link").trim(),
	doctorId: z.string().uuid("doctorId must be a valid UUID").optional(),
});

export const UpdateScheduleValidationZodSchema = z.object({
	startDateTime: z.coerce.date("Invalid Start Date Time").optional(),
	endDateTime: z.coerce.date("Invalid End Date Time").optional(),
	meetingLink: z.url("Invalid Meeting Link").trim().optional(),
});

export const GetScheduleQueryValidationZodSchema = z.object({
	doctorId: z.string().trim().optional(),
	email: z.string().trim().optional(),
	status: z.enum(["DRAFT", "PUBLISHED"]).optional(),
	searchTerm: z.string().trim().max(100).optional(),
	isDeleted: z.enum(["true", "false"]).optional(),
	page: z
		.string()
		.regex(/^[1-9]\d*$/, "page must be a positive integer starting from 1")
		.optional(),
	limit: z
		.string()
		.regex(/^[1-9]\d*$/, "limit must be a positive integer")
		.refine((v) => Number(v) <= 100, "limit must not exceed 100")
		.optional(),
	sortBy: z
		.enum(["startDateTime", "endDateTime", "createdAt", "availableSlots"])
		.optional(),
	sortOrder: z.enum(["asc", "desc"]).optional(),
});
