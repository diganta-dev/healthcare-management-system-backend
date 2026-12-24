import bcrypt from "bcryptjs";
import type { TokenPayload } from "google-auth-library";
import httpStatus from "http-status";
import type { JwtPayload, SignOptions } from "jsonwebtoken";
import {
	AuthProvider,
	Role,
	UserStatus,
} from "../../../generated/prisma/enums";
import config from "../../config";
import { sendEmailSafely } from "../../lib/email";
import { googleClient } from "../../lib/googleAuth";
import { prisma } from "../../lib/prisma";
import redisClient from "../../lib/redis";
import { AppError } from "../../utils/AppError";
import { jwtUtils } from "../../utils/jwt";
import {
	generateOtp,
	normalizeEmail,
	storeHashedOtp,
	verifyHashedOtp,
} from "../../utils/otp";
import type {
	IForgotPasswordPayload,
	ILoginUserPayload,
	IRegisterPatientPayload,
	IRequestUser,
	IResetPasswordPayload,
	IVerifyRegistrationEmailPayload,
} from "./auth.interface";

const OTP_TTL_SECONDS = 5 * 60;

const registerPatient = async (payload: IRegisterPatientPayload) => {
	const { name, password, patient: patientData } = payload;
	const email = normalizeEmail(payload.email);

	const isUserExists = await prisma.user.findUnique({
		where: { email },
	});

	if (isUserExists) {
		throw new AppError(
			httpStatus.CONFLICT,
			"User with this email already exists",
		);
	}

	const hashedPassword = await bcrypt.hash(
		password,
		Number(config.bcrypt_salt_rounds) || 10,
	);
	const otp = generateOtp();
	const key = `register-verify-otp:${email}`;
	await storeHashedOtp(key, otp, OTP_TTL_SECONDS);

	const redisPayloadUserData = {
		name,
		email,
		password: hashedPassword,
		patient: patientData,
	};
	await redisClient.set(
		`register-user:${email}`,
		JSON.stringify(redisPayloadUserData),
		{
			expiration: {
				type: "EX",
				value: OTP_TTL_SECONDS,
			},
		},
	);

	if (config.node_env === "development") {
		console.log(`OTP for ${email}: ${otp}`);
	}

	await sendEmailSafely({
		to: email,
		subject: "Registration verification",
		template: "user-registration-otp.ejs",
		data: {
			name,
			otp,
		},
	});
};

const verifyRegistrationEmail = async (
	payload: IVerifyRegistrationEmailPayload,
) => {
	const email = normalizeEmail(payload.email);
	const { otp } = payload;
	const user = await prisma.user.findUnique({
		where: { email },
	});

	if (user) {
		if (user.emailVerified) {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				"User email is already verified",
			);
		}
		if (user.status === UserStatus.BLOCKED) {
			throw new AppError(httpStatus.FORBIDDEN, "User is blocked");
		}
		if (user.isDeleted || user.status === UserStatus.DELETED) {
			throw new AppError(httpStatus.BAD_REQUEST, "User is deleted");
		}
		throw new AppError(
			httpStatus.CONFLICT,
			"User with this email already exists",
		);
	}

	const otpResult = await verifyHashedOtp(
		`register-verify-otp:${email}`,
		otp,
		OTP_TTL_SECONDS,
	);
	if (otpResult === "LOCKED") {
		throw new AppError(
			httpStatus.TOO_MANY_REQUESTS,
			"Too many invalid OTP attempts. Please request a new OTP.",
		);
	}
	if (otpResult === "EXPIRED") {
		throw new AppError(httpStatus.BAD_REQUEST, "Invalid or expired OTP");
	}
	if (otpResult === "INVALID") {
		throw new AppError(httpStatus.BAD_REQUEST, "Invalid OTP");
	}

	const redisUserData = await redisClient.get(`register-user:${email}`);
	if (!redisUserData) {
		throw new AppError(
			httpStatus.NOT_FOUND,
			"User registration data not found or expired",
		);
	}

	const userData: IRegisterPatientPayload = JSON.parse(redisUserData);

	const createdUser = await prisma.user.create({
		data: {
			name: userData.name,
			email: userData.email,
			password: userData.password,
			role: Role.PATIENT,
			status: UserStatus.ACTIVE,
			emailVerified: true,
			patient: {
				create: {
					name: userData.name,
					email: userData.email,
					...(userData.patient?.contactNumber && {
						contactNumber: userData.patient.contactNumber,
					}),
				},
			},
		},
		omit: { password: true },
		include: { patient: true },
	});

	await redisClient.del(`register-user:${email}`);

	await sendEmailSafely({
		to: email,
		subject: `Welcome to ${config.app_name || "PH Healthcare System"}`,
		template: "welcome-email.ejs",
		data: {
			name: createdUser.name,
			appName: config.app_name || "PH Healthcare System",
		},
	});

	const { patient, ...users } = createdUser;
	const jwtPayload = {
		userId: users.id,
		name: users.name,
		email: users.email,
		role: users.role,
	};

	const accessToken = jwtUtils.createToken(
		jwtPayload,
		config.jwt_access_secret,
		config.jwt_access_expires_in as SignOptions["expiresIn"],
	);

	const refreshToken = jwtUtils.createToken(
		jwtPayload,
		config.jwt_refresh_secret,
		config.jwt_refresh_expires_in as SignOptions["expiresIn"],
	);

	return {
		user: users,
		patient,
		accessToken,
		refreshToken,
	};
};

const loginUser = async (payload: ILoginUserPayload) => {
	const { password } = payload;
	const email = payload.email.trim().toLowerCase();

	const user = await prisma.user.findUnique({
		where: { email },
	});

	if (!user) {
		throw new AppError(httpStatus.NOT_FOUND, "User not found");
	}

	if (user.status === UserStatus.BLOCKED) {
		throw new AppError(httpStatus.FORBIDDEN, "User is blocked");
	}

	if (user.isDeleted || user.status === UserStatus.DELETED) {
		throw new AppError(httpStatus.BAD_REQUEST, "User is deleted");
	}
	if (user.password === null && user.googleId !== null) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"User is registered with Google. Please login with Google.",
		);
	}

	const isPasswordMatched = await bcrypt.compare(
		password,
		user.password as string,
	);

	if (!isPasswordMatched) {
		throw new AppError(httpStatus.UNAUTHORIZED, "Invalid credentials");
	}

	const jwtPayload = {
		userId: user.id,
		name: user.name,
		email: user.email,
		role: user.role,
	};

	const accessToken = jwtUtils.createToken(
		jwtPayload,
		config.jwt_access_secret,
		config.jwt_access_expires_in as SignOptions["expiresIn"],
	);

	const refreshToken = jwtUtils.createToken(
		jwtPayload,
		config.jwt_refresh_secret,
		config.jwt_refresh_expires_in as SignOptions["expiresIn"],
	);

	return {
		accessToken,
		refreshToken,
	};
};
const googleLogin = async (token: string) => {
	let googleIdTokenPayload: TokenPayload | undefined | null = null;

	// 1. Verify Google ID Token
	try {
		const ticket = await googleClient.verifyIdToken({
			idToken: token,
			audience: config.google_client_id,
		});

		googleIdTokenPayload = ticket.getPayload();
	} catch (error) {
		console.log("Google ID Token verification failed:", error);
		throw new AppError(
			httpStatus.UNAUTHORIZED,
			"Invalid or expired Google token",
		);
	}

	// 2. Validate Google payload
	if (!googleIdTokenPayload) {
		throw new AppError(
			httpStatus.UNAUTHORIZED,
			"Invalid or expired Google ID token",
		);
	}

	if (!googleIdTokenPayload.email) {
		throw new AppError(httpStatus.BAD_REQUEST, "Google email not found");
	}
	if (!googleIdTokenPayload.email_verified) {
		throw new AppError(
			httpStatus.UNAUTHORIZED,
			"Google email address is not verified",
		);
	}
	if (!googleIdTokenPayload.name) {
		throw new AppError(httpStatus.BAD_REQUEST, "Google user name not found");
	}

	const normalizedEmail = normalizeEmail(googleIdTokenPayload.email);

	let user = await prisma.user.findUnique({
		where: { email: normalizedEmail },
	});

	if (user) {
		if (user.role !== Role.PATIENT) {
			throw new AppError(
				httpStatus.FORBIDDEN,
				"Google login is only available for patient accounts",
			);
		}
		if (user.isDeleted || user.status === UserStatus.DELETED) {
			throw new AppError(httpStatus.BAD_REQUEST, "User is deleted");
		}
		if (user.status === UserStatus.BLOCKED) {
			throw new AppError(httpStatus.FORBIDDEN, "User is blocked");
		}
		if (user.googleId && user.googleId !== googleIdTokenPayload.sub) {
			throw new AppError(
				httpStatus.CONFLICT,
				"Email is linked to a different Google account",
			);
		}
		if (!user.googleId) {
			if (!user.emailVerified) {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					"User email is not verified",
				);
			}
			user = await prisma.user.update({
				where: { id: user.id },
				data: {
					googleId: googleIdTokenPayload.sub,
					provider: AuthProvider.GOOGLE,
				},
			});
		}
	} else {
		user = await prisma.user.create({
			data: {
				name: googleIdTokenPayload.name,
				email: normalizedEmail,
				googleId: googleIdTokenPayload.sub,
				role: Role.PATIENT,
				emailVerified: true,
				provider: AuthProvider.GOOGLE,
				patient: {
					create: {
						name: googleIdTokenPayload.name,
						email: normalizedEmail,
					},
				},
			},
		});

		await sendEmailSafely({
			to: user.email,
			subject: `Welcome to ${config.app_name || "PH Healthcare System"}`,
			template: "welcome-email.ejs",
			data: {
				name: user.name,
				appName: config.app_name || "PH Healthcare System",
			},
		});
	}

	// 8. Make sure user exists
	if (!user) {
		throw new AppError(httpStatus.NOT_FOUND, "User not found");
	}

	// 9. Check blocked user
	if (user.status === UserStatus.BLOCKED) {
		throw new AppError(httpStatus.FORBIDDEN, "User is blocked");
	}

	// 10. Check deleted user
	if (user.isDeleted || user.status === UserStatus.DELETED) {
		throw new AppError(httpStatus.BAD_REQUEST, "User is deleted");
	}

	// 11. Create JWT payload
	const jwtPayload = {
		userId: user.id,
		name: user.name,
		email: user.email,
		role: user.role,
	};

	// 12. Create access token
	const accessToken = jwtUtils.createToken(
		jwtPayload,
		config.jwt_access_secret,
		config.jwt_access_expires_in as SignOptions["expiresIn"],
	);

	// 13. Create refresh token
	const refreshToken = jwtUtils.createToken(
		jwtPayload,
		config.jwt_refresh_secret,
		config.jwt_refresh_expires_in as SignOptions["expiresIn"],
	);

	// 14. Return tokens
	return {
		accessToken,
		refreshToken,
	};
};

const getMe = async (user: IRequestUser) => {
	const isUserExists = await prisma.user.findUnique({
		where: {
			id: user.userId,
		},
		include: {
			patient: true,
			doctors: true,
		},
		omit: {
			password: true,
		},
	});

	if (!isUserExists) {
		throw new AppError(httpStatus.NOT_FOUND, "User not found");
	}

	return isUserExists;
};

const refreshToken = async (token: string) => {
	const verifiedRefreshToken = jwtUtils.verifyToken(
		token,
		config.jwt_refresh_secret,
	);

	if (!verifiedRefreshToken.success || !verifiedRefreshToken.data) {
		throw new AppError(
			httpStatus.UNAUTHORIZED,
			config.node_env === "development"
				? verifiedRefreshToken.error || "Invalid refresh token"
				: "Invalid refresh token",
		);
	}

	const data = verifiedRefreshToken.data as JwtPayload;

	const user = await prisma.user.findUnique({
		where: { id: data.userId },
	});

	if (!user || user.isDeleted || user.status !== UserStatus.ACTIVE) {
		throw new AppError(
			httpStatus.UNAUTHORIZED,
			"User is inactive or not found",
		);
	}

	const jwtPayload = {
		userId: user.id,
		name: user.name,
		email: user.email,
		role: user.role,
	};

	const accessToken = jwtUtils.createToken(
		jwtPayload,
		config.jwt_access_secret,
		config.jwt_access_expires_in as SignOptions["expiresIn"],
	);

	const refreshToken = jwtUtils.createToken(
		jwtPayload,
		config.jwt_refresh_secret,
		config.jwt_refresh_expires_in as SignOptions["expiresIn"],
	);

	return {
		accessToken,
		refreshToken,
	};
};
const forgotPassword = async (payload: IForgotPasswordPayload) => {
	const email = normalizeEmail(payload.email);
	const isUserExists = await prisma.user.findUnique({
		where: { email },
	});
	if (!isUserExists) {
		throw new AppError(httpStatus.NOT_FOUND, "User not found");
	}
	if (!isUserExists.emailVerified) {
		throw new AppError(httpStatus.BAD_REQUEST, "User Not Verified");
	}
	if (isUserExists.password === null) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"User is registered with Google. Please login with Google.",
		);
	}
	if (isUserExists.status === UserStatus.BLOCKED) {
		throw new AppError(httpStatus.FORBIDDEN, "User is blocked");
	}
	if (isUserExists.isDeleted || isUserExists.status === UserStatus.DELETED) {
		throw new AppError(httpStatus.BAD_REQUEST, "User is deleted");
	}

	const otp = generateOtp();
	const key = `forgot-password-otp:${isUserExists.email}`;
	await storeHashedOtp(key, otp, OTP_TTL_SECONDS);

	await sendEmailSafely({
		to: isUserExists.email,
		subject: "Password Reset OTP",
		template: "forget-password.ejs",
		data: {
			name: isUserExists.name,
			email: isUserExists.email,
			otp,
			appName: config.app_name || "PH Healthcare System",
			expiresIn: "5 minutes",
		},
	});
};

const resetPassword = async (payload: IResetPasswordPayload) => {
	const email = normalizeEmail(payload.email);
	const { newPassword, otp } = payload;
	const isUserExists = await prisma.user.findUnique({
		where: { email },
	});
	if (!isUserExists) {
		throw new AppError(httpStatus.NOT_FOUND, "User not found");
	}
	if (!isUserExists.emailVerified) {
		throw new AppError(httpStatus.BAD_REQUEST, "User Not Verified");
	}
	if (isUserExists.password === null) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"User is registered with Google. Please login with Google.",
		);
	}
	if (isUserExists.status === UserStatus.BLOCKED) {
		throw new AppError(httpStatus.FORBIDDEN, "User is blocked");
	}
	if (isUserExists.isDeleted || isUserExists.status === UserStatus.DELETED) {
		throw new AppError(httpStatus.BAD_REQUEST, "User is deleted");
	}

	const key = `forgot-password-otp:${isUserExists.email}`;
	const otpResult = await verifyHashedOtp(key, otp, OTP_TTL_SECONDS);
	if (otpResult === "LOCKED") {
		throw new AppError(
			httpStatus.TOO_MANY_REQUESTS,
			"Too many invalid OTP attempts. Please request a new OTP.",
		);
	}
	if (otpResult === "EXPIRED") {
		throw new AppError(httpStatus.BAD_REQUEST, "Invalid or expired OTP");
	}
	if (otpResult === "INVALID") {
		throw new AppError(httpStatus.BAD_REQUEST, "OTP does not match");
	}

	const hashedPassword = await bcrypt.hash(
		newPassword,
		Number(config.bcrypt_salt_rounds) || 10,
	);
	await prisma.user.update({
		where: { email: isUserExists.email },
		data: {
			password: hashedPassword,
			needPasswordChange: false,
		},
	});

	await sendEmailSafely({
		to: isUserExists.email,
		subject: "Password Reset Successful",
		template: "reset-password-success.ejs",
		data: {
			name: isUserExists.name,
			appName: config.app_name || "PH Healthcare System",
		},
	});
};

export const AuthService = {
	registerPatient,
	verifyRegistrationEmail,
	loginUser,
	getMe,
	refreshToken,
	googleLogin,
	forgotPassword,
	resetPassword,
};
