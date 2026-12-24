import type { NextFunction, Request, Response } from "express";
import httpStatus from "http-status";
import multer from "multer";
import { Prisma } from "../../generated/prisma/client";
import config from "../config";
import { AppError } from "../utils/AppError";

export const globalErrorHandler = async (
	// biome-ignore lint/suspicious/noExplicitAny: Express error handler accepts unknown thrown values
	err: any,
	_req: Request,
	res: Response,
	_next: NextFunction,
) => {
	let statusCode: number = httpStatus.INTERNAL_SERVER_ERROR;
	let errorMessage = err?.message || "Internal Server Error";
	let errorName = err?.name || "Internal Server Error";
	let isOperational = err instanceof AppError;

	if (err instanceof Prisma.PrismaClientValidationError) {
		isOperational = true;
		statusCode = httpStatus.BAD_REQUEST;
		errorName = "ValidationError";
		errorMessage = "You have provided incorrect field type or missing fields";
	} else if (err instanceof Prisma.PrismaClientKnownRequestError) {
		if (err.code === "P2002") {
			isOperational = true;
			statusCode = httpStatus.CONFLICT;
			errorName = "DuplicateKeyError";
			errorMessage = "Duplicate Key Error";
		} else if (err.code === "P2003") {
			isOperational = true;
			statusCode = httpStatus.BAD_REQUEST;
			errorName = "ForeignKeyError";
			errorMessage = "Foreign key constraint failed";
		} else if (err.code === "P2025") {
			isOperational = true;
			statusCode = httpStatus.NOT_FOUND;
			errorName = "NotFoundError";
			errorMessage =
				"An operation failed because it depends on one or more records that were required but not found.";
		}
	} else if (err instanceof Prisma.PrismaClientInitializationError) {
		if (err.errorCode === "P1000") {
			statusCode = httpStatus.UNAUTHORIZED;
			errorMessage =
				"Authentication failed against database server. Please Check Your Credentials";
		} else if (err.errorCode === "P1001") {
			statusCode = httpStatus.SERVICE_UNAVAILABLE;
			errorMessage = "Can't reach database server";
		}
	} else if (err instanceof Prisma.PrismaClientUnknownRequestError) {
		statusCode = httpStatus.INTERNAL_SERVER_ERROR;
		errorMessage = "Error occurred during query execution";
	} else if (err instanceof multer.MulterError) {
		isOperational = true;
		statusCode = httpStatus.BAD_REQUEST;
		errorName = "UploadError";
		errorMessage =
			err.code === "LIMIT_FILE_SIZE"
				? "Uploaded file exceeds the allowed size limit"
				: err.message;
	} else if (err instanceof SyntaxError && "body" in err) {
		isOperational = true;
		statusCode = httpStatus.BAD_REQUEST;
		errorName = "InvalidJsonError";
		errorMessage = "Invalid JSON payload";
	} else if (err instanceof AppError) {
		errorMessage = err.message;
		statusCode = err.statusCode;
		errorName = err.name || "AppError";
	}

	if (!isOperational) {
		console.error("🔥 UNEXPECTED Error:", err);
	}

	const isDev = config.node_env === "development";

	res.status(statusCode).json({
		success: false,
		statusCode: statusCode || httpStatus.INTERNAL_SERVER_ERROR,
		name: isDev || isOperational ? errorName : "Internal Server Error",
		message: isDev || isOperational ? errorMessage : "Internal Server Error",
		error: isDev ? err : undefined,
		stack: isDev ? err?.stack : undefined,
	});
};
