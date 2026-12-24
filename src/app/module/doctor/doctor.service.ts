import bcrypt from "bcryptjs";
import { addDays, startOfDay } from "date-fns";
import httpStatus from "http-status";
import {
	DoctorVerificationStatus,
	Role,
	ScheduleStatus,
	UserStatus,
} from "../../../generated/prisma/enums";
import type { DoctorWhereInput } from "../../../generated/prisma/models";
import config from "../../config";
import {
	safeDestroyCloudinaryAsset,
	uploadBufferToCloudinary,
} from "../../lib/cloudinary";
import { sendEmailSafely } from "../../lib/email";
import { prisma } from "../../lib/prisma";
import { emitToRole, emitToUser } from "../../lib/socket";
import type { RequestUser } from "../../middleware/checkAuth";
import { AppError } from "../../utils/AppError";
import {
	generateOtp,
	normalizeEmail,
	storeHashedOtp,
	verifyHashedOtp,
} from "../../utils/otp";
import generateRandomPassword from "../../utils/randomPassword";
import type {
	IApproveDoctorPayload,
	IDoctorPayload,
	IGetAllDoctorsPayload,
	IPublicDoctorListPayload,
	IVerifyDoctorPayload,
} from "./doctor.interface";

const OTP_TTL_SECONDS = 5 * 60;

const applyDoctor = async (
	payload: IDoctorPayload,
	resume: Express.Multer.File,
	additionalFiles: Express.Multer.File[],
) => {
	const email = normalizeEmail(payload.user.email);

	const isUserExist = await prisma.user.findUnique({
		where: { email },
	});
	if (isUserExist) {
		throw new AppError(httpStatus.CONFLICT, "User Already Exists");
	}

	const existingLicense = await prisma.doctor.findUnique({
		where: { licenseNumber: payload.doctor.licenseNumber },
		select: { id: true },
	});
	if (existingLicense) {
		throw new AppError(
			httpStatus.CONFLICT,
			"A doctor with this license number already exists",
		);
	}

	const resumeResult = await uploadBufferToCloudinary(resume.buffer, {
		resource_type: "auto",
		folder: "ph-healthcare/doctor-resumes",
	});

	let additionalFilesResults: Awaited<
		ReturnType<typeof uploadBufferToCloudinary>
	>[] = [];
	try {
		additionalFilesResults = await Promise.all(
			additionalFiles.map((file) =>
				uploadBufferToCloudinary(file.buffer, {
					resource_type: "auto",
					folder: "ph-healthcare/doctor-documents",
				}),
			),
		);
	} catch (error) {
		await safeDestroyCloudinaryAsset(resumeResult.public_id, "raw");
		throw error;
	}

	const doctorPassword = generateRandomPassword(12);
	const hashedPassword = await bcrypt.hash(
		doctorPassword,
		Number(config.bcrypt_salt_rounds) || 10,
	);

	const doctorApplication = await (async () => {
		try {
			return await prisma.user.create({
				data: {
					name: payload.user.name,
					email,
					role: Role.DOCTOR,
					password: hashedPassword,
					needPasswordChange: true,
					doctors: {
						create: {
							name: payload.user.name,
							email,
							...payload.doctor,
							resume: resumeResult.secure_url,
							resumePublicId: resumeResult.public_id,
							additionalFiles: additionalFilesResults.map((file) => ({
								url: file.secure_url,
								publicId: file.public_id,
							})),
						},
					},
				},
				omit: { password: true },
				include: {
					doctors: true,
				},
			});
		} catch (error) {
			await safeDestroyCloudinaryAsset(resumeResult.public_id, "raw");
			await Promise.all(
				additionalFilesResults.map((file) =>
					safeDestroyCloudinaryAsset(file.public_id, "raw"),
				),
			);
			throw error;
		}
	})();

	const otp = generateOtp();
	const key = `doctor-verify-otp:${email}`;
	await storeHashedOtp(key, otp, OTP_TTL_SECONDS);

	if (config.node_env === "development") {
		console.log(`Doctor OTP for ${email}: ${otp}`);
	}

	await sendEmailSafely({
		to: email,
		subject: "Registration verification",
		template: "user-registration-otp.ejs",
		data: {
			name: payload.user.name,
			otp,
		},
	});

	return doctorApplication;
};

const verifyDoctorEmail = async (payload: IVerifyDoctorPayload) => {
	const email = normalizeEmail(payload.email);
	const { otp } = payload;

	const existingDoctor = await prisma.user.findUnique({
		where: {
			email,
			role: Role.DOCTOR,
		},
	});
	if (
		!existingDoctor ||
		existingDoctor.isDeleted ||
		existingDoctor.status === UserStatus.DELETED
	) {
		throw new AppError(
			httpStatus.NOT_FOUND,
			"Doctor Application not found,Please apply Again",
		);
	}
	if (existingDoctor.status === UserStatus.BLOCKED) {
		throw new AppError(httpStatus.FORBIDDEN, "User is blocked");
	}
	if (existingDoctor.emailVerified) {
		throw new AppError(httpStatus.BAD_REQUEST, "Doctor Email Already Verified");
	}

	const key = `doctor-verify-otp:${email}`;
	const otpResult = await verifyHashedOtp(key, otp, OTP_TTL_SECONDS);
	if (otpResult === "LOCKED") {
		throw new AppError(
			httpStatus.TOO_MANY_REQUESTS,
			"Too many invalid OTP attempts. Please request a new OTP.",
		);
	}
	if (otpResult === "EXPIRED") {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"OTP expired ,Your Application window has been closed, Please apply again",
		);
	}
	if (otpResult === "INVALID") {
		throw new AppError(httpStatus.BAD_REQUEST, "Invalid OTP");
	}

	const verifiedDoctorEmail = await prisma.user.update({
		where: {
			id: existingDoctor.id,
		},
		data: {
			emailVerified: true,
		},
		omit: { password: true },
		include: {
			doctors: true,
		},
	});
	return verifiedDoctorEmail;
};

const aproveDoctorApplication = async (
	payload: IApproveDoctorPayload,
	reviewer: RequestUser,
) => {
	const { doctorId, verificationStatus, rejectionReason } = payload;
	const existingDoctor = await prisma.doctor.findUnique({
		where: { id: doctorId },
		include: { user: true },
	});
	if (!existingDoctor) {
		throw new AppError(httpStatus.NOT_FOUND, "Doctor not found");
	}
	if (
		existingDoctor.isDeleted ||
		existingDoctor.user.isDeleted ||
		existingDoctor.user.status === UserStatus.DELETED
	) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Doctor Application has been deleted",
		);
	}
	if (existingDoctor.user.status === UserStatus.BLOCKED) {
		throw new AppError(httpStatus.FORBIDDEN, "Doctor account is blocked");
	}
	if (existingDoctor.user.emailVerified === false) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Doctor Email is not verified, Please verify the email first",
		);
	}
	if (existingDoctor.verificationStatus !== DoctorVerificationStatus.PENDING) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			`Doctor Application has already been ${existingDoctor.verificationStatus.toLowerCase()}, cannot approve/reject again`,
		);
	}
	if (
		verificationStatus !== DoctorVerificationStatus.APPROVED &&
		verificationStatus !== DoctorVerificationStatus.REJECTED
	) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Verification status must be APPROVED or REJECTED",
		);
	}
	if (
		verificationStatus === DoctorVerificationStatus.REJECTED &&
		!rejectionReason
	) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Rejection reason is required when rejecting a doctor application",
		);
	}
	const isApproved = verificationStatus === DoctorVerificationStatus.APPROVED;
	const randomDoctorPassword = isApproved ? generateRandomPassword(10) : null;
	const hashedPassword = randomDoctorPassword
		? await bcrypt.hash(
				randomDoctorPassword,
				Number(config.bcrypt_salt_rounds) || 10,
			)
		: null;
	if (config.node_env === "development" && randomDoctorPassword) {
		console.log(
			`Generated password for doctor ${existingDoctor.user.email}: ${randomDoctorPassword}`,
		);
	}

	const updatedDoctor = await prisma.doctor.update({
		where: { id: doctorId },
		data: {
			verificationStatus,
			rejectionReason:
				verificationStatus === DoctorVerificationStatus.REJECTED
					? rejectionReason
					: null,
			reviewedBy: reviewer.userId,
			reviewedAt: new Date(),
			...(hashedPassword
				? { user: { update: { password: hashedPassword } } }
				: {}),
		},
	});

	await sendEmailSafely({
		to: existingDoctor.user.email,
		subject: `Doctor Application ${isApproved ? "Approved" : "Rejected"}`,
		template: isApproved ? "doctor-approved.ejs" : "doctor-rejected.ejs",
		data: {
			user: {
				name: existingDoctor.user.name,
				email: existingDoctor.user.email,
				password: randomDoctorPassword,
			},
			doctor: {
				specialization: existingDoctor.specialization,
				licenseNumber: existingDoctor.licenseNumber,
			},
			reason: rejectionReason || "Required documents could not be verified.",
		},
	});

	const verificationEvent = {
		doctorId: updatedDoctor.id,
		verificationStatus: updatedDoctor.verificationStatus,
		rejectionReason: updatedDoctor.rejectionReason,
	};
	emitToUser(
		existingDoctor.user.id,
		"doctor:verification-updated",
		verificationEvent,
	);
	emitToRole(Role.ADMIN, "doctor:verification-updated", verificationEvent);
	emitToRole(
		Role.SUPER_ADMIN,
		"doctor:verification-updated",
		verificationEvent,
	);

	return updatedDoctor;
};

const getAllDoctors = async (query: IGetAllDoctorsPayload) => {
	const limit = query.limit ? Number(query.limit) : 10;
	const page = query.page ? Number(query.page) : 1;
	const skip = (page - 1) * limit;
	const sortBy = query.sortBy || "createdAt";
	const sortOrder = query.sortOrder === "asc" ? "asc" : "desc";

	const andConditions: DoctorWhereInput[] = [];

	// 1. Search term filter (searching across name, email, specialization, qualifications, address, contactNumber)
	if (query.searchTerm) {
		andConditions.push({
			OR: [
				{
					name: {
						contains: query.searchTerm,
						mode: "insensitive",
					},
				},
				{
					email: {
						contains: query.searchTerm,
						mode: "insensitive",
					},
				},
				{
					specialization: {
						contains: query.searchTerm,
						mode: "insensitive",
					},
				},
				{
					qualifications: {
						contains: query.searchTerm,
						mode: "insensitive",
					},
				},
				{
					address: {
						contains: query.searchTerm,
						mode: "insensitive",
					},
				},
				{
					contactNumber: {
						contains: query.searchTerm,
						mode: "insensitive",
					},
				},
			],
		});
	}

	// 2. Specific field filters
	if (query.specialization) {
		andConditions.push({
			specialization: {
				contains: query.specialization,
				mode: "insensitive",
			},
		});
	}

	if (query.address) {
		andConditions.push({
			address: {
				contains: query.address,
				mode: "insensitive",
			},
		});
	}

	if (query.qualifications) {
		andConditions.push({
			qualifications: {
				contains: query.qualifications,
				mode: "insensitive",
			},
		});
	}

	if (query.verificationStatus) {
		andConditions.push({
			verificationStatus: query.verificationStatus as DoctorVerificationStatus,
		});
	}

	if (query.experienceYears) {
		andConditions.push({
			experienceYears: {
				gte: Number(query.experienceYears),
			},
		});
	}

	if (query.minConsultationFee || query.maxConsultationFee) {
		const feeCondition: Record<string, number> = {};
		if (query.minConsultationFee) {
			feeCondition.gte = Number(query.minConsultationFee);
		}
		if (query.maxConsultationFee) {
			feeCondition.lte = Number(query.maxConsultationFee);
		}
		andConditions.push({
			consultationFee: feeCondition,
		});
	}

	// 3. Deleted status filter (default: non-deleted)
	if (query.isDeleted !== undefined) {
		andConditions.push({
			isDeleted: query.isDeleted === "true" || query.isDeleted === true,
		});
	} else {
		andConditions.push({
			isDeleted: false,
		});
	}

	const whereCondition: DoctorWhereInput = {
		AND: andConditions,
	};

	const doctors = await prisma.doctor.findMany({
		where: whereCondition,
		take: limit,
		skip: skip,
		orderBy: {
			[sortBy]: sortOrder,
		},
		include: {
			user: {
				omit: {
					password: true, // পাসওয়ার্ড বাদে বাকি সব তথ্য আসবে
				},
			},
		},
	});

	const totalDoctorCount = await prisma.doctor.count({
		where: whereCondition,
	});

	return {
		meta: {
			page,
			limit,
			total: totalDoctorCount,
			totalPages: Math.ceil(totalDoctorCount / limit),
		},
		data: doctors,
	};
};
const updateDoctorProfile = async (
	doctorUserId: string,
	payload: {
		user?: { name?: string; email?: string };
		doctor?: Partial<IDoctorPayload["doctor"]>;
	},
	profilePicture?: Express.Multer.File,
) => {
	const existingDoctor = await prisma.doctor.findUnique({
		where: {
			userId: doctorUserId,
		},
		include: {
			user: true,
		},
	});
	if (!existingDoctor) {
		throw new AppError(httpStatus.NOT_FOUND, "Doctor not found");
	}
	if (existingDoctor.isDeleted) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Doctor Profile has been deleted",
		);
	}

	const nextEmail = payload.user?.email
		? normalizeEmail(payload.user.email)
		: undefined;
	if (nextEmail && nextEmail !== existingDoctor.user.email) {
		const emailTaken = await prisma.user.findUnique({
			where: { email: nextEmail },
			select: { id: true },
		});
		if (emailTaken) {
			throw new AppError(httpStatus.CONFLICT, "Email is already in use");
		}
	}

	// Upload new profile picture BEFORE deleting the old one
	let imageUrl: string | undefined;
	let imagePublicId: string | undefined;
	const oldPublicId = existingDoctor.user.imagePublicId;

	if (profilePicture) {
		const uploadResult = await uploadBufferToCloudinary(profilePicture.buffer, {
			resource_type: "image",
			folder: "ph-healthcare/profile-images",
		});
		imageUrl = uploadResult.secure_url;
		imagePublicId = uploadResult.public_id;
	}

	let updatedDoctor: Awaited<ReturnType<typeof prisma.doctor.update>>;
	try {
		updatedDoctor = await prisma.$transaction(async (tx) => {
			const userUpdateData: {
				imageUrl?: string;
				imagePublicId?: string;
				name?: string;
				email?: string;
			} = {};
			if (imageUrl && imagePublicId) {
				userUpdateData.imageUrl = imageUrl;
				userUpdateData.imagePublicId = imagePublicId;
			}
			if (payload.user?.name !== undefined) {
				userUpdateData.name = payload.user.name;
			}
			if (nextEmail !== undefined) {
				userUpdateData.email = nextEmail;
			}
			if (Object.keys(userUpdateData).length > 0) {
				await tx.user.update({
					where: { id: existingDoctor.userId },
					data: userUpdateData,
				});
			}

			return tx.doctor.update({
				where: { id: existingDoctor.id },
				data: {
					name: payload.user?.name ?? existingDoctor.name,
					email: nextEmail ?? existingDoctor.email,
					address: payload.doctor?.address ?? existingDoctor.address,
					experienceYears:
						payload.doctor?.experienceYears ?? existingDoctor.experienceYears,
					licenseNumber:
						payload.doctor?.licenseNumber ?? existingDoctor.licenseNumber,
					qualifications:
						payload.doctor?.qualifications ?? existingDoctor.qualifications,
					specialization:
						payload.doctor?.specialization ?? existingDoctor.specialization,
					bio: payload.doctor?.bio ?? existingDoctor.bio,
					consultationFee:
						payload.doctor?.consultationFee ?? existingDoctor.consultationFee,
					contactNumber:
						payload.doctor?.contactNumber ?? existingDoctor.contactNumber,
				},
				include: {
					user: {
						omit: { password: true },
					},
				},
			});
		});
	} catch (error) {
		if (imagePublicId) {
			await safeDestroyCloudinaryAsset(imagePublicId, "image");
		}
		throw error;
	}

	if (imagePublicId && oldPublicId) {
		await safeDestroyCloudinaryAsset(oldPublicId, "image");
	}

	return updatedDoctor;
};
/**
 * Public listing of approved, active doctors with search, filter and pagination.
 * No authentication required.
 */
const getAllDoctorPublicList = async (query: IPublicDoctorListPayload) => {
	const limit = query.limit ? Number(query.limit) : 10;
	const page = query.page ? Number(query.page) : 1;
	const skip = (page - 1) * limit;
	const sortBy = query.sortBy || "createdAt";
	const sortOrder = query.sortOrder === "asc" ? "asc" : "desc";

	const andConditions: DoctorWhereInput[] = [
		// Only show approved doctors to the public
		{ verificationStatus: DoctorVerificationStatus.APPROVED },
		// Only non-deleted doctors
		{ isDeleted: false },
		// Only active user accounts
		{ user: { status: UserStatus.ACTIVE } },
	];

	// Free-text search across key fields
	if (query.searchTerm) {
		andConditions.push({
			OR: [
				{ name: { contains: query.searchTerm, mode: "insensitive" } },
				{ specialization: { contains: query.searchTerm, mode: "insensitive" } },
				{ qualifications: { contains: query.searchTerm, mode: "insensitive" } },
				{ address: { contains: query.searchTerm, mode: "insensitive" } },
			],
		});
	}

	if (query.specialization) {
		andConditions.push({
			specialization: { contains: query.specialization, mode: "insensitive" },
		});
	}

	if (query.address) {
		andConditions.push({
			address: { contains: query.address, mode: "insensitive" },
		});
	}

	if (query.qualifications) {
		andConditions.push({
			qualifications: { contains: query.qualifications, mode: "insensitive" },
		});
	}

	if (query.experienceYears) {
		andConditions.push({
			experienceYears: { gte: Number(query.experienceYears) },
		});
	}

	if (query.minConsultationFee || query.maxConsultationFee) {
		const feeCondition: Record<string, number> = {};
		if (query.minConsultationFee)
			feeCondition.gte = Number(query.minConsultationFee);
		if (query.maxConsultationFee)
			feeCondition.lte = Number(query.maxConsultationFee);
		andConditions.push({ consultationFee: feeCondition });
	}

	const whereCondition: DoctorWhereInput = { AND: andConditions };

	const [doctors, total] = await Promise.all([
		prisma.doctor.findMany({
			where: whereCondition,
			take: limit,
			skip,
			orderBy: { [sortBy]: sortOrder },
			select: {
				id: true,
				name: true,
				specialization: true,
				qualifications: true,
				experienceYears: true,
				consultationFee: true,
				address: true,
				bio: true,
				contactNumber: true,
				createdAt: true,
				user: {
					select: {
						imageUrl: true,
					},
				},
			},
		}),
		prisma.doctor.count({ where: whereCondition }),
	]);

	return {
		meta: {
			page,
			limit,
			total,
			totalPages: Math.ceil(total / limit),
		},
		data: doctors,
	};
};

/**
 * Returns approved doctors who have at least one published schedule today
 * with available slots remaining. No authentication required.
 */
const getAvailableDoctorToday = async (query: IPublicDoctorListPayload) => {
	const limit = query.limit ? Number(query.limit) : 10;
	const page = query.page ? Number(query.page) : 1;
	const skip = (page - 1) * limit;
	const sortBy = query.sortBy || "createdAt";
	const sortOrder = query.sortOrder === "asc" ? "asc" : "desc";

	const now = new Date();
	const startOfToday = startOfDay(now);
	const startOfTomorrow = addDays(startOfToday, 1);

	const andConditions: DoctorWhereInput[] = [
		{ verificationStatus: DoctorVerificationStatus.APPROVED },
		{ isDeleted: false },
		{ user: { status: UserStatus.ACTIVE } },
		// Must have at least one published, non-deleted schedule today with open slots
		{
			schedules: {
				some: {
					isDeleted: false,
					status: ScheduleStatus.PUBLISHED,
					availableSlots: { gt: 0 },
					startDateTime: {
						gte: startOfToday,
						lt: startOfTomorrow,
						gt: now,
					},
				},
			},
		},
	];

	// Optional filters
	if (query.searchTerm) {
		andConditions.push({
			OR: [
				{ name: { contains: query.searchTerm, mode: "insensitive" } },
				{ specialization: { contains: query.searchTerm, mode: "insensitive" } },
				{ qualifications: { contains: query.searchTerm, mode: "insensitive" } },
				{ address: { contains: query.searchTerm, mode: "insensitive" } },
			],
		});
	}

	if (query.specialization) {
		andConditions.push({
			specialization: { contains: query.specialization, mode: "insensitive" },
		});
	}

	if (query.address) {
		andConditions.push({
			address: { contains: query.address, mode: "insensitive" },
		});
	}

	if (query.qualifications) {
		andConditions.push({
			qualifications: { contains: query.qualifications, mode: "insensitive" },
		});
	}

	if (query.experienceYears) {
		andConditions.push({
			experienceYears: { gte: Number(query.experienceYears) },
		});
	}

	if (query.minConsultationFee || query.maxConsultationFee) {
		const feeCondition: Record<string, number> = {};
		if (query.minConsultationFee)
			feeCondition.gte = Number(query.minConsultationFee);
		if (query.maxConsultationFee)
			feeCondition.lte = Number(query.maxConsultationFee);
		andConditions.push({ consultationFee: feeCondition });
	}

	const whereCondition: DoctorWhereInput = { AND: andConditions };

	const [doctors, total] = await Promise.all([
		prisma.doctor.findMany({
			where: whereCondition,
			take: limit,
			skip,
			orderBy: { [sortBy]: sortOrder },
			select: {
				id: true,
				name: true,
				specialization: true,
				qualifications: true,
				experienceYears: true,
				consultationFee: true,
				address: true,
				bio: true,
				contactNumber: true,
				createdAt: true,
				user: {
					select: { imageUrl: true },
				},
				// Include today's available schedules so the frontend can show time slots
				schedules: {
					where: {
						isDeleted: false,
						status: ScheduleStatus.PUBLISHED,
						availableSlots: { gt: 0 },
						startDateTime: {
							gte: startOfToday,
							lt: startOfTomorrow,
							gt: now,
						},
					},
					select: {
						id: true,
						startDateTime: true,
						endDateTime: true,
						availableSlots: true,
						totalSlots: true,
					},
				},
			},
		}),
		prisma.doctor.count({ where: whereCondition }),
	]);

	return {
		meta: {
			page,
			limit,
			total,
			totalPages: Math.ceil(total / limit),
		},
		data: doctors,
	};
};

/**
 * Returns a single doctor's full public profile including today's available schedules.
 * No authentication required. Only approved, active, non-deleted doctors are accessible.
 */
const getSinglePublicDoctorProfile = async (doctorId: string) => {
	const now = new Date();
	const startOfToday = startOfDay(now);
	const startOfTomorrow = addDays(startOfToday, 1);

	const doctor = await prisma.doctor.findUnique({
		where: { id: doctorId },
		select: {
			id: true,
			name: true,
			email: true,
			specialization: true,
			qualifications: true,
			experienceYears: true,
			consultationFee: true,
			address: true,
			bio: true,
			contactNumber: true,
			verificationStatus: true,
			isDeleted: true,
			createdAt: true,
			user: {
				select: {
					imageUrl: true,
					status: true,
				},
			},
			// Today's available schedules
			schedules: {
				where: {
					isDeleted: false,
					status: ScheduleStatus.PUBLISHED,
					availableSlots: { gt: 0 },
					startDateTime: {
						gte: startOfToday,
						lt: startOfTomorrow,
						gt: now,
					},
				},
				select: {
					id: true,
					startDateTime: true,
					endDateTime: true,
					availableSlots: true,
					totalSlots: true,
				},
				orderBy: { startDateTime: "asc" },
			},
		},
	});

	if (!doctor) {
		throw new AppError(httpStatus.NOT_FOUND, "Doctor not found");
	}
	if (doctor.isDeleted) {
		throw new AppError(httpStatus.NOT_FOUND, "Doctor not found");
	}
	if (doctor.verificationStatus !== DoctorVerificationStatus.APPROVED) {
		throw new AppError(
			httpStatus.NOT_FOUND,
			"Doctor profile is not publicly available",
		);
	}
	if (doctor.user.status !== UserStatus.ACTIVE) {
		throw new AppError(httpStatus.NOT_FOUND, "Doctor account is not active");
	}

	return doctor;
};

export const DoctorService = {
	applyDoctor,
	verifyDoctorEmail,
	aproveDoctorApplication,
	getAllDoctors,
	updateDoctorProfile,
	getAllDoctorPublicList,
	getAvailableDoctorToday,
	getSinglePublicDoctorProfile,
};
