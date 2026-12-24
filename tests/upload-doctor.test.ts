import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Request } from "express";
import {
	ALLOWED_DOCUMENT_EXTENSIONS,
	ALLOWED_DOCUMENT_MIME_TYPES,
	ALLOWED_IMAGE_EXTENSIONS,
	ALLOWED_IMAGE_MIME_TYPES,
	createFileFilter,
	MAX_DOCUMENT_SIZE_BYTES,
	MAX_IMAGE_SIZE_BYTES,
} from "../src/app/lib/multer";
import { cloudinaryConfig } from "../src/app/lib/cloudinary";
import { prisma } from "../src/app/lib/prisma";
import { DoctorService } from "../src/app/module/doctor/doctor.service";
import { UserService } from "../src/app/module/user/user.service";
import { AppError } from "../src/app/utils/AppError";
import {
	generateOtp,
	hashOtp,
	normalizeEmail,
	timingSafeOtpMatch,
} from "../src/app/utils/otp";

function runFilter(
	filter: ReturnType<typeof createFileFilter>,
	file: { originalname: string; mimetype: string },
): Promise<Error | null> {
	return new Promise((resolve) => {
		filter({} as Request, file as Express.Multer.File, (err?: Error) => {
			resolve(err ?? null);
		});
	});
}

describe("Task 3: Uploads Hardening, OTP Helper & Doctor Profile Fixes", () => {
	it("image and document filters allow valid types and reject executables/mismatch", async () => {
		const imgFilter = createFileFilter(
			ALLOWED_IMAGE_MIME_TYPES,
			ALLOWED_IMAGE_EXTENSIONS,
			"image upload",
		);
		const docFilter = createFileFilter(
			ALLOWED_DOCUMENT_MIME_TYPES,
			ALLOWED_DOCUMENT_EXTENSIONS,
			"document upload",
		);

		assert.equal(
			await runFilter(imgFilter, {
				originalname: "avatar.png",
				mimetype: "image/png",
			}),
			null,
		);
		const badImg = await runFilter(imgFilter, {
			originalname: "shell.exe",
			mimetype: "application/x-msdownload",
		});
		assert.ok(badImg instanceof AppError);
		assert.equal(badImg.statusCode, 400);

		const pdfAsImg = await runFilter(imgFilter, {
			originalname: "report.pdf",
			mimetype: "application/pdf",
		});
		assert.ok(pdfAsImg instanceof AppError);

		assert.equal(
			await runFilter(docFilter, {
				originalname: "record.pdf",
				mimetype: "application/pdf",
			}),
			null,
		);
		const htmlDoc = await runFilter(docFilter, {
			originalname: "xss.html",
			mimetype: "text/html",
		});
		assert.ok(htmlDoc instanceof AppError);
		assert.equal(MAX_IMAGE_SIZE_BYTES, 5 * 1024 * 1024);
		assert.equal(MAX_DOCUMENT_SIZE_BYTES, 10 * 1024 * 1024);
	});

	it("OTP helper generates 6-digit codes, normalizes email, and verifies hashed OTP safely", () => {
		assert.equal(normalizeEmail("  Test@Example.COM "), "test@example.com");
		for (let i = 0; i < 20; i++) {
			const otp = generateOtp();
			assert.match(otp, /^\d{6}$/);
		}
		const stored = hashOtp("482910");
		assert.equal(timingSafeOtpMatch("482910", stored), true);
		assert.equal(timingSafeOtpMatch("482911", stored), false);
	});

	it("user.uploadProfileImage uses image resource_type, omits password, and destroys old asset after DB update", async () => {
		const calls: string[] = [];
		const origFindUnique = prisma.user.findUnique;
		const origUpdate = prisma.user.update;
		const origUploadStream = cloudinaryConfig.uploader.upload_stream;
		const origDestroy = cloudinaryConfig.uploader.destroy;

		(prisma.user as unknown as { findUnique: unknown }).findUnique =
			async () => ({
				imagePublicId: "old-pic",
				imageUrl: "https://res.cloudinary.com/old.png",
			});
		(cloudinaryConfig.uploader as unknown as { upload_stream: unknown })
			.upload_stream = (
			opts: { resource_type?: string },
			cb: (err: unknown, res: unknown) => void,
		) => {
			calls.push(`upload:${opts.resource_type}`);
			return {
				end: () =>
					cb(null, {
						secure_url: "https://res.cloudinary.com/new.png",
						public_id: "new-pic",
					}),
			};
		};
		(prisma.user as unknown as { update: unknown }).update = async (args: {
			omit?: { password?: boolean };
		}) => {
			assert.equal(args.omit?.password, true);
			calls.push("db-update");
			return {
				id: "u1",
				imageUrl: "https://res.cloudinary.com/new.png",
				imagePublicId: "new-pic",
			};
		};
		(cloudinaryConfig.uploader as unknown as { destroy: unknown }).destroy =
			async (id: string) => {
				calls.push(`destroy:${id}`);
				return { result: "ok" };
			};

		try {
			const updated = await UserService.uploadProfileImage(
				Buffer.from("fake-image"),
				"u1",
			);
			assert.equal(updated.imagePublicId, "new-pic");
			assert.deepEqual(calls, ["upload:image", "db-update", "destroy:old-pic"]);
		} finally {
			(prisma.user as unknown as { findUnique: unknown }).findUnique =
				origFindUnique;
			(prisma.user as unknown as { update: unknown }).update = origUpdate;
			(cloudinaryConfig.uploader as unknown as { upload_stream: unknown })
				.upload_stream = origUploadStream;
			(cloudinaryConfig.uploader as unknown as { destroy: unknown }).destroy =
				origDestroy;
		}
	});

	it("doctor.updateDoctorProfile preserves falsy 0 values, syncs user name, and deletes old photo only after commit", async () => {
		const calls: string[] = [];
		const origFindUnique = prisma.doctor.findUnique;
		const origTransaction = prisma.$transaction;
		const origUploadStream = cloudinaryConfig.uploader.upload_stream;
		const origDestroy = cloudinaryConfig.uploader.destroy;

		let savedDoctorData: Record<string, unknown> = {};
		let savedUserData: Record<string, unknown> = {};

		(prisma.doctor as unknown as { findUnique: unknown }).findUnique =
			async () => ({
				id: "d1",
				userId: "u1",
				name: "Old Name",
				email: "doc@test.com",
				address: "Old Addr",
				experienceYears: 5,
				licenseNumber: "LIC-1",
				qualifications: "MBBS",
				specialization: "GP",
				bio: "Old bio",
				consultationFee: 500,
				contactNumber: "01700000000",
				isDeleted: false,
				user: {
					email: "doc@test.com",
					imagePublicId: "old-doc-img",
				},
			});
		(cloudinaryConfig.uploader as unknown as { upload_stream: unknown })
			.upload_stream = (
			_opts: unknown,
			cb: (err: unknown, res: unknown) => void,
		) => {
			calls.push("upload");
			return {
				end: () =>
					cb(null, {
						secure_url: "https://res.cloudinary.com/new-doc.png",
						public_id: "new-doc-img",
					}),
			};
		};
		(cloudinaryConfig.uploader as unknown as { destroy: unknown }).destroy =
			async (id: string) => {
				calls.push(`destroy:${id}`);
				return { result: "ok" };
			};
		(prisma as unknown as { $transaction: unknown }).$transaction = async (
			fn: (tx: unknown) => Promise<unknown>,
		) => {
			calls.push("tx");
			return fn({
				user: {
					update: async (args: { data: Record<string, unknown> }) => {
						savedUserData = args.data;
					},
				},
				doctor: {
					update: async (args: { data: Record<string, unknown> }) => {
						savedDoctorData = args.data;
						return args.data;
					},
				},
			});
		};

		try {
			await DoctorService.updateDoctorProfile(
				"u1",
				{
					user: { name: "New Name" },
					doctor: { experienceYears: 0, consultationFee: 0, bio: "" },
				},
				{ buffer: Buffer.from("img") } as Express.Multer.File,
			);
			assert.deepEqual(calls, ["upload", "tx", "destroy:old-doc-img"]);
			assert.equal(savedUserData.name, "New Name");
			assert.equal(savedDoctorData.experienceYears, 0);
			assert.equal(savedDoctorData.consultationFee, 0);
			assert.equal(savedDoctorData.bio, "");
		} finally {
			(prisma.doctor as unknown as { findUnique: unknown }).findUnique =
				origFindUnique;
			(prisma as unknown as { $transaction: unknown }).$transaction =
				origTransaction;
			(cloudinaryConfig.uploader as unknown as { upload_stream: unknown })
				.upload_stream = origUploadStream;
			(cloudinaryConfig.uploader as unknown as { destroy: unknown }).destroy =
				origDestroy;
		}
	});
});
