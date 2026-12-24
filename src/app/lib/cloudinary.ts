import {
	v2 as Cloudinary,
	type UploadApiOptions,
	type UploadApiResponse,
} from "cloudinary";
import httpStatus from "http-status";
import config from "../config";
import { AppError } from "../utils/AppError";

Cloudinary.config({
	cloud_name: config.cloudinary_cloud_name,
	api_key: config.cloudinary_api_key,
	api_secret: config.cloudinary_api_secret,
});

export const cloudinaryConfig = Cloudinary;

export const uploadBufferToCloudinary = (
	buffer: Buffer,
	options: UploadApiOptions = {},
): Promise<UploadApiResponse> =>
	new Promise<UploadApiResponse>((resolve, reject) => {
		cloudinaryConfig.uploader
			.upload_stream(options, (error, result) => {
				if (error) {
					return reject(error);
				}
				if (!result) {
					return reject(
						new AppError(
							httpStatus.INTERNAL_SERVER_ERROR,
							"Upload failed: no result returned",
						),
					);
				}
				resolve(result);
			})
			.end(buffer);
	});

export const safeDestroyCloudinaryAsset = async (
	publicId?: string | null,
	resourceType: "image" | "raw" | "video" = "image",
): Promise<void> => {
	if (!publicId) {
		return;
	}
	try {
		await cloudinaryConfig.uploader.destroy(publicId, {
			resource_type: resourceType,
		});
	} catch (error) {
		console.error(
			`Failed to delete Cloudinary asset (${publicId}, ${resourceType}):`,
			error,
		);
	}
};
