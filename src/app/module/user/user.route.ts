import { Router } from "express";
import { Role } from "../../../generated/prisma/enums";
import { uploadImage } from "../../lib/multer";
import { auth } from "../../middleware/checkAuth";
import { UserController } from "./user.controller";

const router = Router();

router.patch(
	"/profile-image",
	auth(Role.ADMIN, Role.DOCTOR, Role.PATIENT, Role.SUPER_ADMIN),
	uploadImage.single("profileImage"),
	UserController.uploadProfileImage,
);

export const UserRoute = router;
