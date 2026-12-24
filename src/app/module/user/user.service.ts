import httpStatus from "http-status";
import {
	safeDestroyCloudinaryAsset,
	uploadBufferToCloudinary,
} from "../../lib/cloudinary";
import { prisma } from "../../lib/prisma";
import { AppError } from "../../utils/AppError";

const uploadProfileImage = async (buffer: Buffer, userId: string) => {
	const currentUser = await prisma.user.findUnique({
		where: { id: userId },
		select: { imagePublicId: true, imageUrl: true },
	});
	if (!currentUser) {
		throw new AppError(httpStatus.NOT_FOUND, "User not found");
	}

	const cloudinaryResult = await uploadBufferToCloudinary(buffer, {
		resource_type: "image",
		folder: "ph-healthcare/profile-images",
	});

	try {
		const updatedUser = await prisma.user.update({
			where: { id: userId },
			data: {
				imageUrl: cloudinaryResult.secure_url,
				imagePublicId: cloudinaryResult.public_id,
			},
			omit: {
				password: true,
			},
		});
		if (currentUser.imagePublicId && currentUser.imageUrl) {
			await safeDestroyCloudinaryAsset(currentUser.imagePublicId, "image");
		}
		return updatedUser;
	} catch (error) {
		await safeDestroyCloudinaryAsset(cloudinaryResult.public_id, "image");
		throw error;
	}
};

export const UserService = {
	uploadProfileImage,
};
