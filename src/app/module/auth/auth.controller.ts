import type { Request, Response } from "express";
import httpStatus from "http-status";
import { catchAsync } from "../../utils/catchAsync";
import { sendResponse } from "../../utils/sendResponse";
import type { IGoogleLoginPayload, IRequestUser } from "./auth.interface";
import { AuthService } from "./auth.service";
import { AppError } from "../../utils/AppError";
import config from "../../config";

const registerPatient = catchAsync(async (req: Request, res: Response) => {
	const payload = req.body;
	await AuthService.registerPatient(payload);

	// res.cookie("accessToken", accessToken, {
	// 	httpOnly: true,
	// 	secure: false,
	// 	sameSite: "none",
	// 	maxAge: 1000 * 60 * 60 * 24, // 24 hour or 1 day
	// });
	// res.cookie("refreshToken", refreshToken, {
	// 	httpOnly: true,
	// 	secure: false,
	// 	sameSite: "none",
	// 	maxAge: 1000 * 60 * 60 * 24 * 7, // 7 days
	// });

	sendResponse(res, {
		statusCode: httpStatus.CREATED,
		success: true,
		message:
			"Verification email sent successfully, please check your email inbox or spam folder",
		data: null,
	});
});
const verifyRegistrationEmail = catchAsync(
	async (req: Request, res: Response) => {
		const payload = req.body;
		const result = await AuthService.verifyRegistrationEmail(payload);
		const { accessToken, refreshToken, user, patient } = result;

		res.cookie("accessToken", accessToken, {
			httpOnly: true,
			secure: config.node_env === "production" ? true : false,
			sameSite: config.node_env === "production" ? "none" : "lax",
			maxAge: 1000 * 60 * 60 * 24, // 24 hour or 1 day
		});
		res.cookie("refreshToken", refreshToken, {
			httpOnly: true,
			secure: config.node_env === "production" ? true : false,
			sameSite: config.node_env === "production" ? "none" : "lax",
			maxAge: 1000 * 60 * 60 * 24 * 7, // 7 days
		});

		sendResponse(res, {
			statusCode: httpStatus.CREATED,
			success: true,
			message: "Email verified successfully",
			data: {
				accessToken,
				refreshToken,
				user,
				patient,
			},
		});
	},
);

const loginUser = catchAsync(async (req: Request, res: Response) => {
	const payload = req.body;
	const result = await AuthService.loginUser(payload);
	const { accessToken, refreshToken } = result;

	res.cookie("accessToken", accessToken, {
		httpOnly: true,
		secure: config.node_env === "production" ? true : false,
		sameSite: config.node_env === "production" ? "none" : "lax",
		maxAge: 1000 * 60 * 60 * 24, // 24 hour or 1 day
	});
	res.cookie("refreshToken", refreshToken, {
		httpOnly: true,
		secure: config.node_env === "production" ? true : false,
		sameSite: config.node_env === "production" ? "none" : "lax",
		maxAge: 1000 * 60 * 60 * 24 * 7, // 7 days
	});

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "User logged in successfully",
		data: {
			accessToken,
			refreshToken,
		},
	});
});
const googleLogin = catchAsync(async (req: Request, res: Response) => {
	const payload = req.body;
	const result = await AuthService.googleLogin(payload.idToken);
	const { accessToken, refreshToken } = result;

	res.cookie("accessToken", accessToken, {
		httpOnly: true,
		secure: config.node_env === "production" ? true : false,
		sameSite: config.node_env === "production" ? "none" : "lax",
		maxAge: 1000 * 60 * 60 * 24, // 24 hour or 1 day
	});
	res.cookie("refreshToken", refreshToken, {
		httpOnly: true,
		secure: config.node_env === "production" ? true : false,
		sameSite: config.node_env === "production" ? "none" : "lax",
		maxAge: 1000 * 60 * 60 * 24 * 7, // 7 days
	});

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "User logged in successfully",
		data: {
			accessToken,
			refreshToken,
		},
	});
});

const getMe = catchAsync(async (req: Request, res: Response) => {
	const user = req.user as unknown as IRequestUser;

	if (!user) {
		throw new AppError(
			httpStatus.UNAUTHORIZED,
			"User information is missing in the request",
		);
	}

	const result = await AuthService.getMe(user);
	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "User profile fetched successfully",
		data: result,
	});
});

const refreshToken = catchAsync(async (req: Request, res: Response) => {
	const incomingRefreshToken =
		req.cookies?.refreshToken ||
		(typeof req.body?.refreshToken === "string"
			? req.body.refreshToken.trim()
			: "");
	if (!incomingRefreshToken) {
		throw new AppError(httpStatus.UNAUTHORIZED, "Refresh token is missing");
	}
	const result = await AuthService.refreshToken(incomingRefreshToken);
	const { accessToken, refreshToken: newRefreshToken } = result;

	res.cookie("accessToken", accessToken, {
		httpOnly: true,
		secure: config.node_env === "production" ? true : false,
		sameSite: config.node_env === "production" ? "none" : "lax",
		maxAge: 1000 * 60 * 60 * 24, // 24 hour or 1 day
	});
	res.cookie("refreshToken", newRefreshToken, {
		httpOnly: true,
		secure: config.node_env === "production" ? true : false,
		sameSite: config.node_env === "production" ? "none" : "lax",
		maxAge: 1000 * 60 * 60 * 24 * 7, // 7 days
	});

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "New tokens generated successfully",
		data: {
			accessToken,
			refreshToken: newRefreshToken,
		},
	});
});
const forgotPassword = catchAsync(async (req: Request, res: Response) => {
	const payload = req.body;
	await AuthService.forgotPassword(payload);
	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: `OTP sent to ${payload.email} successfully , please check your email inbox or spam folder`,
		data: null,
	});
});
const resetPassword = catchAsync(async (req: Request, res: Response) => {
	const payload = req.body;
	await AuthService.resetPassword(payload);
	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Password reset successfully",
		data: null,
	});
});
const logout = catchAsync(async (req: Request, res: Response) => {
	res.clearCookie("accessToken", { httpOnly: true, secure: config.node_env === "production", sameSite: config.node_env === "production" ? "none" : "lax" });
	res.clearCookie("refreshToken", { httpOnly: true, secure: config.node_env === "production", sameSite: config.node_env === "production" ? "none" : "lax" });
	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Logged out successfully",
		data: null,
	});
});

export const AuthController = {
	registerPatient,
	verifyRegistrationEmail,
	loginUser,
	getMe,
	refreshToken,
	googleLogin,
	forgotPassword,
	resetPassword,
	logout,
};
