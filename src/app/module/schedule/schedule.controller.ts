import type { RequestUser } from "../../middleware/checkAuth";
import { catchAsync } from "../../utils/catchAsync";
import { sendResponse } from "../../utils/sendResponse";
import { ScheduleService } from "./schedule.service";

const createSchedule = catchAsync(async (req, res) => {
	const user = req.user as RequestUser;
	const schedule = await ScheduleService.createSchedule(req.body, user);
	sendResponse(res, {
		statusCode: 201,
		success: true,
		message: "Schedule created successfully",
		data: schedule,
	});
});

const getMySchedule = catchAsync(async (req, res) => {
	const user = req.user as RequestUser;
	const result = await ScheduleService.getMySchedule(req.query, user);
	sendResponse(res, {
		statusCode: 200,
		success: true,
		message: "Schedules retrieved successfully",
		meta: result.meta,
		data: result.data,
	});
});

const getScheduleById = catchAsync(async (req, res) => {
	const { id } = req.params as { id: string };
	const user = req.user as RequestUser;
	const schedule = await ScheduleService.getScheduleById(id, user);
	sendResponse(res, {
		statusCode: 200,
		success: true,
		message: "Schedule retrieved successfully",
		data: schedule,
	});
});

const getAllSchedules = catchAsync(async (req, res) => {
	const result = await ScheduleService.getAllSchedules(req.query);
	sendResponse(res, {
		statusCode: 200,
		success: true,
		message: "Schedules retrieved successfully",
		meta: result.meta,
		data: result.data,
	});
});

const getToDaySchedules = catchAsync(async (req, res) => {
	const result = await ScheduleService.getToDaySchedules(req.query);
	sendResponse(res, {
		statusCode: 200,
		success: true,
		message: "Today's schedules retrieved successfully",
		meta: result.meta,
		data: result.data,
	});
});

const updateSchedule = catchAsync(async (req, res) => {
	const { id } = req.params as { id: string };
	const user = req.user as RequestUser;
	const updatedSchedule = await ScheduleService.updateSchedule(
		id,
		req.body,
		user,
	);
	sendResponse(res, {
		statusCode: 200,
		success: true,
		message: "Schedule updated successfully",
		data: updatedSchedule,
	});
});

const publishSchedule = catchAsync(async (req, res) => {
	const { id } = req.params as { id: string };
	const user = req.user as RequestUser;
	const publishedSchedule = await ScheduleService.publishSchedule(id, user);
	sendResponse(res, {
		statusCode: 200,
		success: true,
		message: "Schedule published successfully",
		data: publishedSchedule,
	});
});

const deleteSchedule = catchAsync(async (req, res) => {
	const { id } = req.params as { id: string };
	const user = req.user as RequestUser;
	const deletedSchedule = await ScheduleService.deleteSchedule(id, user);
	sendResponse(res, {
		statusCode: 200,
		success: true,
		message: "Schedule deleted successfully",
		data: deletedSchedule,
	});
});

export const ScheduleController = {
	createSchedule,
	getMySchedule,
	getScheduleById,
	getAllSchedules,
	getToDaySchedules,
	updateSchedule,
	deleteSchedule,
	publishSchedule,
};
