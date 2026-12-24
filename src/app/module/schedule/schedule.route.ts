import { Router } from "express";
import { Role } from "../../../generated/prisma/enums";
import { auth } from "../../middleware/checkAuth";
import { validateQuery } from "../../middleware/validateQuery";
import { validateRequest } from "../../middleware/validateRequest";
import { ScheduleController } from "./schedule.controller";
import {
	CreateScheduleValidationZodSchema,
	GetScheduleQueryValidationZodSchema,
	UpdateScheduleValidationZodSchema,
} from "./schedule.validation";

const router = Router();

router.post(
	"/create-schedule",
	auth(Role.DOCTOR, Role.ADMIN, Role.SUPER_ADMIN),
	validateRequest(CreateScheduleValidationZodSchema),
	ScheduleController.createSchedule,
);
router.get(
	"/get-schedule",
	auth(Role.DOCTOR, Role.ADMIN, Role.SUPER_ADMIN),
	validateQuery(GetScheduleQueryValidationZodSchema),
	ScheduleController.getMySchedule,
);
router.get(
	"/get-all-schedules",
	auth(Role.ADMIN, Role.SUPER_ADMIN),
	validateQuery(GetScheduleQueryValidationZodSchema),
	ScheduleController.getAllSchedules,
);
router.get(
	"/get-today-schedules",
	auth(Role.PATIENT, Role.DOCTOR, Role.ADMIN, Role.SUPER_ADMIN),
	validateQuery(GetScheduleQueryValidationZodSchema),
	ScheduleController.getToDaySchedules,
);
router.get(
	"/get-schedule/:id",
	auth(Role.DOCTOR, Role.ADMIN, Role.SUPER_ADMIN),
	ScheduleController.getScheduleById,
);
router.patch(
	"/update-schedule/:id",
	auth(Role.DOCTOR, Role.ADMIN, Role.SUPER_ADMIN),
	validateRequest(UpdateScheduleValidationZodSchema),
	ScheduleController.updateSchedule,
);
router.delete(
	"/delete-schedule/:id",
	auth(Role.DOCTOR, Role.ADMIN, Role.SUPER_ADMIN),
	ScheduleController.deleteSchedule,
);
router.patch(
	"/publish-schedule/:id",
	auth(Role.DOCTOR, Role.ADMIN, Role.SUPER_ADMIN),
	ScheduleController.publishSchedule,
);

export const ScheduleRoutes = router;
