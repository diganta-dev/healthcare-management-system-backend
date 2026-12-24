import {
	addDays,
	differenceInMinutes,
	isAfter,
	isSameDay,
	startOfDay,
} from "date-fns";
import httpStatus from "http-status";
import {
	DoctorVerificationStatus,
	Role,
	ScheduleStatus,
} from "../../../generated/prisma/enums";
import type { scheduleWhereInput } from "../../../generated/prisma/models";
import type { IQuery } from "../../interfaces/global.interface";
import { prisma } from "../../lib/prisma";
import type { RequestUser } from "../../middleware/checkAuth";
import { AppError } from "../../utils/AppError";
import type {
	ICreateSchedulePayload,
	IUpdateSchedulePayload,
} from "./schedule.interface";

const MINUTES_ALLOCATED_PER_SLOT = 20;

const isAdminRole = (role: Role) =>
	role === Role.ADMIN || role === Role.SUPER_ADMIN;

const parsePagination = (query: IQuery) => {
	const rawLimit = query.limit ? Number(query.limit) : 10;
	const rawPage = query.page ? Number(query.page) : 1;
	const limit =
		Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 100) : 10;
	const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;
	return { page, limit, skip: (page - 1) * limit };
};

const validateTimeWindow = (startDateTime: Date, endDateTime: Date): number => {
	if (!isSameDay(startDateTime, endDateTime)) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Start date time and end date time must be on the same day",
		);
	}
	if (!isAfter(endDateTime, startDateTime)) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Start date time must be before end date time",
		);
	}
	const durationInMinutes = differenceInMinutes(endDateTime, startDateTime);
	const totalSlots = Math.floor(durationInMinutes / MINUTES_ALLOCATED_PER_SLOT);
	if (totalSlots < 1) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			`Schedule duration must be at least ${MINUTES_ALLOCATED_PER_SLOT} minutes`,
		);
	}
	return totalSlots;
};

const doctorPublicSelect = {
	id: true,
	userId: true,
	name: true,
	email: true,
	specialization: true,
	contactNumber: true,
} as const;

const createSchedule = async (
	payload: ICreateSchedulePayload,
	user: RequestUser,
) => {
	let doctor = null;
	if (isAdminRole(user.role)) {
		if (!payload.doctorId) {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				"doctorId is required when an admin creates a schedule",
			);
		}
		doctor = await prisma.doctor.findUnique({
			where: { id: payload.doctorId },
		});
	} else {
		doctor = await prisma.doctor.findUnique({
			where: { userId: user.userId },
		});
	}

	if (!doctor || doctor.isDeleted) {
		throw new AppError(httpStatus.NOT_FOUND, "Doctor not found");
	}
	if (doctor.verificationStatus !== DoctorVerificationStatus.APPROVED) {
		throw new AppError(
			httpStatus.FORBIDDEN,
			"Only approved doctors can create schedules",
		);
	}
	if (!isAfter(payload.startDateTime, new Date())) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Schedule start time must be in the future",
		);
	}

	const totalSlots = validateTimeWindow(
		payload.startDateTime,
		payload.endDateTime,
	);
	const startOfTheDay = startOfDay(payload.startDateTime);
	const startOfTheNextDay = addDays(startOfTheDay, 1);

	const existingScheduleOnSameDate = await prisma.schedule.findFirst({
		where: {
			doctorId: doctor.id,
			isDeleted: false,
			startDateTime: {
				gte: startOfTheDay,
				lt: startOfTheNextDay,
			},
		},
	});

	if (existingScheduleOnSameDate) {
		throw new AppError(
			httpStatus.CONFLICT,
			"Schedule already exists for the selected date",
		);
	}

	return prisma.schedule.create({
		data: {
			startDateTime: payload.startDateTime,
			endDateTime: payload.endDateTime,
			meetingLink: payload.meetingLink,
			doctorId: doctor.id,
			totalSlots,
			availableSlots: totalSlots,
		},
		include: {
			doctor: { select: doctorPublicSelect },
		},
	});
};

const getAllSchedules = async (query: IQuery) => {
	const { page, limit, skip } = parsePagination(query);

	const andConditions: scheduleWhereInput[] = [];
	if (query.isDeleted !== undefined) {
		andConditions.push({
			isDeleted: query.isDeleted === "true",
		});
	} else {
		andConditions.push({ isDeleted: false });
	}
	if (query.doctorId) {
		andConditions.push({ doctorId: query.doctorId });
	}
	if (query.email) {
		andConditions.push({
			doctor: { email: String(query.email).trim().toLowerCase() },
		});
	}
	if (query.status) {
		andConditions.push({ status: query.status as ScheduleStatus });
	}
	if (query.searchTerm) {
		andConditions.push({
			doctor: {
				OR: [
					{ name: { contains: query.searchTerm, mode: "insensitive" } },
					{ email: { contains: query.searchTerm, mode: "insensitive" } },
					{
						specialization: { contains: query.searchTerm, mode: "insensitive" },
					},
				],
			},
		});
	}

	const whereCondition: scheduleWhereInput = { AND: andConditions };
	const [schedules, total] = await Promise.all([
		prisma.schedule.findMany({
			where: whereCondition,
			take: limit,
			skip,
			orderBy: { startDateTime: "desc" },
			include: {
				appointments: {
					include: {
						patient: {
							select: { id: true, name: true, email: true, contactNumber: true },
						},
					},
				},
				doctor: { select: doctorPublicSelect },
			},
		}),
		prisma.schedule.count({ where: whereCondition }),
	]);

	return {
		data: schedules,
		meta: {
			page,
			limit,
			total,
			totalPages: Math.ceil(total / limit),
		},
	};
};

const getMySchedule = async (query: IQuery, user: RequestUser) => {
	if (isAdminRole(user.role)) {
		return getAllSchedules(query);
	}

	const doctor = await prisma.doctor.findUnique({
		where: { userId: user.userId },
	});
	if (!doctor) {
		throw new AppError(httpStatus.NOT_FOUND, "Doctor not found");
	}
	const { page, limit, skip } = parsePagination(query);

	const andConditions: scheduleWhereInput[] = [
		{ doctorId: doctor.id },
		{ isDeleted: false },
	];
	if (query.status) {
		andConditions.push({ status: query.status as ScheduleStatus });
	}

	const whereCondition: scheduleWhereInput = { AND: andConditions };
	const [schedules, total] = await Promise.all([
		prisma.schedule.findMany({
			where: whereCondition,
			take: limit,
			skip,
			orderBy: { startDateTime: "desc" },
			include: {
				appointments: {
					include: {
						patient: {
							select: { id: true, name: true, email: true, contactNumber: true },
						},
					},
				},
			},
		}),
		prisma.schedule.count({ where: whereCondition }),
	]);

	return {
		data: schedules,
		meta: {
			page,
			limit,
			total,
			totalPages: Math.ceil(total / limit),
		},
	};
};

const getScheduleById = async (scheduleId: string, user: RequestUser) => {
	const schedule = await prisma.schedule.findUnique({
		where: { id: scheduleId },
		include: {
			doctor: { select: doctorPublicSelect },
			appointments: {
				include: {
					patient: {
						select: { id: true, name: true, email: true, contactNumber: true },
					},
				},
			},
		},
	});
	if (!schedule || schedule.isDeleted) {
		throw new AppError(httpStatus.NOT_FOUND, "Schedule not found");
	}
	if (user.role === Role.DOCTOR && schedule.doctor.userId !== user.userId) {
		throw new AppError(
			httpStatus.FORBIDDEN,
			"You are not authorized to view this schedule",
		);
	}
	return schedule;
};

const getAuthorizedSchedule = async (scheduleId: string, user: RequestUser) => {
	const schedule = await prisma.schedule.findUnique({
		where: { id: scheduleId },
		include: {
			doctor: { select: { id: true, userId: true } },
		},
	});
	if (!schedule || schedule.isDeleted) {
		throw new AppError(httpStatus.NOT_FOUND, "Schedule not found");
	}
	if (
		!isAdminRole(user.role) &&
		schedule.doctor.userId !== user.userId
	) {
		throw new AppError(
			httpStatus.FORBIDDEN,
			"You are not authorized to modify this schedule",
		);
	}
	return schedule;
};

const updateSchedule = async (
	scheduleId: string,
	payload: IUpdateSchedulePayload,
	user: RequestUser,
) => {
	const schedule = await getAuthorizedSchedule(scheduleId, user);

	const isBooked = schedule.availableSlots !== schedule.totalSlots;
	const isChangingTime =
		payload.startDateTime !== undefined || payload.endDateTime !== undefined;

	if (isBooked && isChangingTime) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Cannot change time range after appointments have been booked",
		);
	}

	const nextStart = payload.startDateTime ?? schedule.startDateTime;
	const nextEnd = payload.endDateTime ?? schedule.endDateTime;
	const nextMeetingLink = payload.meetingLink ?? schedule.meetingLink;

	let totalSlots = schedule.totalSlots;
	let availableSlots = schedule.availableSlots;

	if (isChangingTime) {
		totalSlots = validateTimeWindow(nextStart, nextEnd);
		availableSlots = totalSlots;

		const startOfTheDay = startOfDay(nextStart);
		const startOfTheNextDay = addDays(startOfTheDay, 1);

		const existingScheduleOnSameDate = await prisma.schedule.findFirst({
			where: {
				id: { not: schedule.id },
				doctorId: schedule.doctorId,
				isDeleted: false,
				startDateTime: {
					gte: startOfTheDay,
					lt: startOfTheNextDay,
				},
			},
		});

		if (existingScheduleOnSameDate) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Schedule already exists for the selected date",
			);
		}
	}

	return prisma.schedule.update({
		where: { id: schedule.id },
		data: {
			meetingLink: nextMeetingLink,
			startDateTime: nextStart,
			endDateTime: nextEnd,
			totalSlots,
			availableSlots,
		},
		include: {
			doctor: {
				select: { name: true, email: true, contactNumber: true },
			},
		},
	});
};

const publishSchedule = async (scheduleId: string, user: RequestUser) => {
	const schedule = await getAuthorizedSchedule(scheduleId, user);
	if (schedule.status === ScheduleStatus.PUBLISHED) {
		throw new AppError(httpStatus.BAD_REQUEST, "Schedule is already published");
	}
	return prisma.schedule.update({
		where: { id: schedule.id },
		data: { status: ScheduleStatus.PUBLISHED },
		include: {
			doctor: {
				select: { name: true, email: true, contactNumber: true },
			},
		},
	});
};

const deleteSchedule = async (scheduleId: string, user: RequestUser) => {
	const schedule = await getAuthorizedSchedule(scheduleId, user);
	if (
		schedule.status === ScheduleStatus.PUBLISHED &&
		schedule.availableSlots !== schedule.totalSlots
	) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Cannot delete a published schedule after appointments have been booked",
		);
	}
	return prisma.schedule.update({
		where: { id: schedule.id },
		data: {
			isDeleted: true,
			deletedAt: new Date(),
		},
		include: {
			doctor: {
				select: { name: true, email: true, contactNumber: true },
			},
		},
	});
};

const ALLOWED_TODAY_SORT_FIELDS = new Set([
	"startDateTime",
	"endDateTime",
	"createdAt",
	"availableSlots",
]);

const getToDaySchedules = async (query: IQuery) => {
	if (!query.doctorId) {
		throw new AppError(httpStatus.BAD_REQUEST, "Doctor Id is required");
	}
	const doctor = await prisma.doctor.findFirst({
		where: {
			OR: [{ id: query.doctorId }, { userId: query.doctorId }],
		},
	});
	if (!doctor) {
		throw new AppError(httpStatus.NOT_FOUND, "Doctor not found");
	}
	const { page, limit, skip } = parsePagination(query);
	const sortOrder = query.sortOrder === "asc" ? "asc" : "desc";
	const sortBy =
		query.sortBy && ALLOWED_TODAY_SORT_FIELDS.has(query.sortBy)
			? query.sortBy
			: "startDateTime";

	const now = new Date();
	const startOfToday = startOfDay(now);
	const endOfToday = addDays(startOfToday, 1);

	const whereCondition: scheduleWhereInput = {
		AND: [
			{ doctorId: doctor.id },
			{ isDeleted: false },
			{ status: ScheduleStatus.PUBLISHED },
			{
				startDateTime: {
					gte: startOfToday,
					lt: endOfToday,
					gt: now,
				},
			},
			{ availableSlots: { gt: 0 } },
		],
	};

	const [schedules, total] = await Promise.all([
		prisma.schedule.findMany({
			where: whereCondition,
			take: limit,
			skip,
			orderBy: { [sortBy]: sortOrder },
			select: {
				id: true,
				doctorId: true,
				startDateTime: true,
				endDateTime: true,
				totalSlots: true,
				availableSlots: true,
				status: true,
				createdAt: true,
				updatedAt: true,
			},
		}),
		prisma.schedule.count({ where: whereCondition }),
	]);

	return {
		data: schedules,
		meta: {
			page,
			limit,
			total,
			totalPages: Math.ceil(total / limit),
		},
	};
};

export const ScheduleService = {
	createSchedule,
	getMySchedule,
	getAllSchedules,
	getScheduleById,
	updateSchedule,
	publishSchedule,
	deleteSchedule,
	getToDaySchedules,
};
