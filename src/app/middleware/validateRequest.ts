import type { NextFunction, Request, Response } from "express";
import httpStatus from "http-status";
import type { ZodTypeAny } from "zod";
import { AppError } from "../utils/AppError";
import { catchAsync } from "../utils/catchAsync";

export const validateRequest = (zodSchema: ZodTypeAny) => {
	return catchAsync(async (req: Request, _res: Response, next: NextFunction) => {
		let payload = req.body ?? {};

		if (typeof req.body?.data === "string") {
			try {
				payload = JSON.parse(req.body.data);
			} catch {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					"Invalid JSON format in data field",
				);
			}
		}

		const result = await zodSchema.safeParseAsync(payload);
		if (!result.success) {
			const errorMessages = result.error.issues
				.map((issue) => issue.message)
				.join(", ");
			throw new AppError(httpStatus.BAD_REQUEST, errorMessages);
		}
		req.body = result.data;
		next();
	});
};
