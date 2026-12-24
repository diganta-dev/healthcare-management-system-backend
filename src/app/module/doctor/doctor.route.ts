import { Router } from "express";
import { Role } from "../../../generated/prisma/enums";
import {
	uploadDoctorApplicationFiles,
	uploadImage,
} from "../../lib/multer";
import { auth } from "../../middleware/checkAuth";
import { validateQuery } from "../../middleware/validateQuery";
import { validateRequest } from "../../middleware/validateRequest";
import { DoctorController } from "./doctor.controller";
import {
	ApplyDoctorZodSchema,
	ApproveDoctorZodSchema,
	GetAllDoctorsQueryZodSchema,
	GetPublicDoctorListZodSchema,
	UpdateDoctorProfileZodSchema,
	VerifyDoctorEmailZodSchema,
} from "./doctor.validation";

const router = Router();

// ── Public routes ───────────────────────────────────────────────────────────────
router.post(
	"/apply-as-doctor",
	uploadDoctorApplicationFiles.fields([
		{ name: "resume", maxCount: 1 },
		{ name: "additionalFiles", maxCount: 5 },
	]),
	validateRequest(ApplyDoctorZodSchema),
	DoctorController.applyDoctor,
);
router.post(
	"/apply-as-doctor/verify-email",
	validateRequest(VerifyDoctorEmailZodSchema),
	DoctorController.verifyDoctorEmail,
);

// ── Auth-protected routes ───────────────────────────────────────────────────────
router.patch(
	"/approve-doctor",
	auth(Role.ADMIN, Role.SUPER_ADMIN),
	validateRequest(ApproveDoctorZodSchema),
	DoctorController.aproveDoctorApplication,
);
router.get(
	"/all-doctors",
	auth(Role.ADMIN, Role.SUPER_ADMIN),
	validateQuery(GetAllDoctorsQueryZodSchema),
	DoctorController.getAllDoctors,
);
router.patch(
	"/update-doctor-profile",
	auth(Role.DOCTOR),
	uploadImage.single("profilePicture"),
	validateRequest(UpdateDoctorProfileZodSchema),
	DoctorController.updateDoctorProfile,
);

// ── Public routes (no authentication required) ─────────────────────────────────
router.get(
	"/public/doctors",
	validateQuery(GetPublicDoctorListZodSchema),
	DoctorController.getAllDoctorPublicList,
);

router.get(
	"/public/doctors/available-today",
	validateQuery(GetPublicDoctorListZodSchema),
	DoctorController.getAvailableDoctorToday,
);

router.get(
	"/public/doctors/:doctorId",
	DoctorController.getSinglePublicDoctorProfile,
);

export const DoctorRoute = router;
