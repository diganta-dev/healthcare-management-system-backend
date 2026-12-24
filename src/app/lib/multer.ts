import path from "node:path";
import type { Request } from "express";
import httpStatus from "http-status";
import multer, { type FileFilterCallback } from "multer";
import { AppError } from "../utils/AppError";

export const ALLOWED_IMAGE_MIME_TYPES = new Set([
	"image/jpeg",
	"image/png",
	"image/webp",
]);

export const ALLOWED_IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp"]);

export const ALLOWED_DOCUMENT_MIME_TYPES = new Set([
	"application/pdf",
	"image/jpeg",
	"image/png",
	"image/webp",
]);

export const ALLOWED_DOCUMENT_EXTENSIONS = new Set([
	".pdf",
	".jpg",
	".jpeg",
	".png",
	".webp",
]);

export const MAX_IMAGE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_DOCUMENT_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB

export const createFileFilter =
	(allowedMimeTypes: Set<string>, allowedExtensions: Set<string>, label: string) =>
	(_req: Request, file: Express.Multer.File, cb: FileFilterCallback) => {
		const ext = path.extname(file.originalname || "").toLowerCase();
		if (
			!allowedMimeTypes.has(file.mimetype) ||
			(ext && !allowedExtensions.has(ext))
		) {
			cb(
				new AppError(
					httpStatus.BAD_REQUEST,
					`Invalid file type for ${label}. Allowed types: ${Array.from(allowedExtensions).join(", ")}`,
				),
			);
			return;
		}
		cb(null, true);
	};

const storage = multer.memoryStorage();

export const uploadImage = multer({
	storage,
	limits: { fileSize: MAX_IMAGE_SIZE_BYTES },
	fileFilter: createFileFilter(
		ALLOWED_IMAGE_MIME_TYPES,
		ALLOWED_IMAGE_EXTENSIONS,
		"image upload",
	),
});

export const uploadDocument = multer({
	storage,
	limits: { fileSize: MAX_DOCUMENT_SIZE_BYTES },
	fileFilter: createFileFilter(
		ALLOWED_DOCUMENT_MIME_TYPES,
		ALLOWED_DOCUMENT_EXTENSIONS,
		"document upload",
	),
});

export const uploadDoctorApplicationFiles = multer({
	storage,
	limits: { fileSize: MAX_DOCUMENT_SIZE_BYTES },
	fileFilter: createFileFilter(
		ALLOWED_DOCUMENT_MIME_TYPES,
		ALLOWED_DOCUMENT_EXTENSIONS,
		"doctor application file",
	),
});

export const upload = uploadDocument;
