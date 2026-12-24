import type { Request, Response } from "express";
import httpStatus from "http-status";
import type { RequestUser } from "../../middleware/checkAuth";
import { catchAsync } from "../../utils/catchAsync";
import { sendResponse } from "../../utils/sendResponse";
import { PaymentService } from "./payment.service";

const getMyPayments = catchAsync(async (req: Request, res: Response) => {
	const user = req.user as RequestUser;
	const result = await PaymentService.getMyPayment(req.query, user);
	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Payments fetched successfully",
		meta: result.meta,
		data: result.data,
	});
});

const getMypayment = catchAsync(async (req: Request, res: Response) => {
	const user = req.user as RequestUser;
	const paymentId = req.params.paymentId as string;
	const payment = await PaymentService.getSinglePayment(paymentId, user);
	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Payment fetched successfully",
		data: payment,
	});
});

const getAllPayments = catchAsync(async (req: Request, res: Response) => {
	const result = await PaymentService.getAllPayments(req.query);
	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Payments fetched successfully",
		meta: result.meta,
		data: result.data,
	});
});

const getSinglePayment = catchAsync(async (req: Request, res: Response) => {
	const user = req.user as RequestUser;
	const paymentId = req.params.paymentId as string;
	const payment = await PaymentService.getSinglePayment(paymentId, user);
	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Payment fetched successfully",
		data: payment,
	});
});

const downloadInvoicePdf = catchAsync(async (req: Request, res: Response) => {
	const user = req.user as RequestUser;
	const paymentId = req.params.paymentId as string;
	const { buffer, filename } = await PaymentService.generateInvoiceForPayment(
		paymentId,
		user,
	);

	res.setHeader("Content-Type", "application/pdf");
	res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
	res.setHeader("Content-Length", buffer.length);
	res.status(httpStatus.OK).send(buffer);
});

export const PaymentController = {
	getMyPayments,
	getMypayment,
	getAllPayments,
	getSinglePayment,
	downloadInvoicePdf,
};
