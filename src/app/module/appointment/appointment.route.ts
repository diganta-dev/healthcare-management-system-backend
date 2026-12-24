import { Router } from "express";
import { Role } from "../../../generated/prisma/enums";
import { uploadDocument } from "../../lib/multer";
import { auth } from "../../middleware/checkAuth";
import { validateQuery } from "../../middleware/validateQuery";
import { validateRequest } from "../../middleware/validateRequest";
import { AppointmentController } from "./appointment.controller";
import {
	AppointmentQueryValidationZodSchema,
	BookAppointmentValidationZodSchema,
	CancelAppointmentValidationZodSchema,
	PayAppointmentValidationZodSchema,
	UpdateAppointmentStatusValidationZodSchema,
} from "./appointment.validation";

const router = Router();

router.post(
	"/book-appointment",
	auth(Role.PATIENT),
	validateRequest(BookAppointmentValidationZodSchema),
	AppointmentController.bookAppointment,
);
router.post(
	"/pay-appointment",
	auth(Role.PATIENT),
	validateRequest(PayAppointmentValidationZodSchema),
	AppointmentController.payAppointment,
);
router.post(
	"/cancel-appointment",
	auth(Role.PATIENT),
	validateRequest(CancelAppointmentValidationZodSchema),
	AppointmentController.cancelAppointment,
);
router.get(
	"/book-appointment/payment/callback",
	AppointmentController.bookAppointmentPaymentCallback,
);
router.patch(
	"/update-appointment-status/:appointmentId",
	auth(Role.DOCTOR),
	validateRequest(UpdateAppointmentStatusValidationZodSchema),
	AppointmentController.updateAppointmentStatus,
);
router.post(
	"/:appointmentId/record",
	auth(Role.PATIENT, Role.DOCTOR),
	uploadDocument.single("record"),
	AppointmentController.uploadMedicalRecord,
);
router.get(
	"/my-appointments",
	auth(Role.PATIENT),
	validateQuery(AppointmentQueryValidationZodSchema),
	AppointmentController.getMyAppointments,
);
router.get(
	"/doctor-appointments",
	auth(Role.DOCTOR),
	validateQuery(AppointmentQueryValidationZodSchema),
	AppointmentController.getDoctorAppointments,
);
router.get(
	"/all-appointments",
	auth(Role.ADMIN, Role.SUPER_ADMIN),
	validateQuery(AppointmentQueryValidationZodSchema),
	AppointmentController.getAllAppointments,
);
router.get(
	"/:appointmentId",
	auth(Role.PATIENT, Role.DOCTOR, Role.ADMIN, Role.SUPER_ADMIN),
	AppointmentController.getAppointmentById,
);

export const AppointMentRoute = router;
