import httpStatus from "http-status";
import type { RequestUser } from "../../middleware/checkAuth";
import { AppError } from "../../utils/AppError";
import { catchAsync } from "../../utils/catchAsync";
import { sendResponse } from "../../utils/sendResponse";
import { AppointmentService } from "./appointment.service";

const bookAppointment = catchAsync(async (req, res) => {
	const appointmentData = await AppointmentService.bookAppointment(
		req.body,
		req.user as RequestUser,
	);
	sendResponse(res, {
		success: true,
		statusCode: httpStatus.OK,
		message: "Appointment Payment Initiated Successfully",
		data: appointmentData,
	});
});

const payAppointment = catchAsync(async (req, res) => {
	const appointmentData = await AppointmentService.payAppointment(
		req.body,
		req.user as RequestUser,
	);
	sendResponse(res, {
		success: true,
		statusCode: httpStatus.OK,
		message: "Appointment Payment Initiated Successfully",
		data: appointmentData,
	});
});

const cancelAppointment = catchAsync(async (req, res) => {
	const { appointmentId } = req.body as { appointmentId: string };
	const result = await AppointmentService.cancelAppointment(
		appointmentId,
		req.user as RequestUser,
	);
	sendResponse(res, {
		success: true,
		statusCode: httpStatus.OK,
		message: result.isRefunded
			? "Appointment cancelled successfully and refund processed"
			: "Appointment cancelled successfully",
		data: result,
	});
});

const bookAppointmentPaymentCallback = catchAsync(async (req, res) => {
	const appointmentData =
		await AppointmentService.bookAppointmentPaymentCallback(req.query);
	res.redirect(appointmentData.redirectUrl);
});

const updateAppointmentStatus = catchAsync(async (req, res) => {
	const appointmentId = req.params.appointmentId as string;
	const appointmentData = await AppointmentService.updateAppointmentStatus(
		req.user as RequestUser,
		req.body,
		appointmentId,
	);
	sendResponse(res, {
		success: true,
		statusCode: httpStatus.OK,
		message: "Appointment Status Updated Successfully",
		data: appointmentData,
	});
});

const uploadMedicalRecord = catchAsync(async (req, res) => {
	if (!req.file) {
		throw new AppError(httpStatus.BAD_REQUEST, "Medical record file is required");
	}
	const appointmentId = req.params.appointmentId as string;
	const result = await AppointmentService.uploadMedicalRecord(
		appointmentId,
		req.file,
		req.user as RequestUser,
	);
	sendResponse(res, {
		success: true,
		statusCode: httpStatus.OK,
		message: "Medical record uploaded successfully",
		data: result,
	});
});

const getMyAppointments = catchAsync(async (req, res) => {
	const result = await AppointmentService.getMyAppointments(
		req.user as RequestUser,
		req.query,
	);
	sendResponse(res, {
		success: true,
		statusCode: httpStatus.OK,
		message: "Appointments fetched successfully",
		meta: result.meta,
		data: result.data,
	});
});

const getDoctorAppointments = catchAsync(async (req, res) => {
	const result = await AppointmentService.getDoctorAppointments(
		req.user as RequestUser,
		req.query,
	);
	sendResponse(res, {
		success: true,
		statusCode: httpStatus.OK,
		message: "Appointments fetched successfully",
		meta: result.meta,
		data: result.data,
	});
});

const getAllAppointments = catchAsync(async (req, res) => {
	const result = await AppointmentService.getAllAppointments(req.query);
	sendResponse(res, {
		success: true,
		statusCode: httpStatus.OK,
		message: "Appointments fetched successfully",
		meta: result.meta,
		data: result.data,
	});
});

const getAppointmentById = catchAsync(async (req, res) => {
	const appointmentId = req.params.appointmentId as string;
	const appointment = await AppointmentService.getSingleAppointment(
		req.user as RequestUser,
		appointmentId,
	);
	sendResponse(res, {
		success: true,
		statusCode: httpStatus.OK,
		message: "Appointment fetched successfully",
		data: appointment,
	});
});

export const AppointmentController = {
	bookAppointment,
	payAppointment,
	bookAppointmentPaymentCallback,
	cancelAppointment,
	updateAppointmentStatus,
	uploadMedicalRecord,
	getMyAppointments,
	getDoctorAppointments,
	getAllAppointments,
	getAppointmentById,
};
