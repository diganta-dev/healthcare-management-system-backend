import cron from "node-cron";
import {
	AppointmentStatus,
	DoctorVerificationStatus,
	Role,
} from "../../generated/prisma/enums";
import { safeDestroyCloudinaryAsset } from "./cloudinary";
import { sendEmailSafely } from "./email";
import { prisma } from "./prisma";
import redisClient from "./redis";

const REMINDER_WINDOW_MIN_MINUTES = 25;
const REMINDER_WINDOW_MAX_MINUTES = 35;
const REMINDER_KEY_TTL_SECONDS = 60 * 60 * 24;

interface AdditionalFileMeta {
	url?: string;
	publicId?: string;
}

export const deleteUnverifiedDoctor = async () => {
	cron.schedule("*/10 * * * *", async () => {
		try {
			const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
			const staleUsers = await prisma.user.findMany({
				where: {
					role: Role.DOCTOR,
					emailVerified: false,
					createdAt: {
						lt: oneHourAgo,
					},
					doctors: {
						verificationStatus: DoctorVerificationStatus.PENDING,
					},
				},
				select: {
					id: true,
					imagePublicId: true,
					doctors: {
						select: {
							resumePublicId: true,
							additionalFiles: true,
						},
					},
				},
			});

			for (const staleUser of staleUsers) {
				await safeDestroyCloudinaryAsset(staleUser.imagePublicId, "image");
				await safeDestroyCloudinaryAsset(
					staleUser.doctors?.resumePublicId,
					"raw",
				);
				const files = staleUser.doctors?.additionalFiles;
				if (Array.isArray(files)) {
					for (const item of files) {
						const meta = item as AdditionalFileMeta;
						if (meta?.publicId) {
							await safeDestroyCloudinaryAsset(meta.publicId, "raw");
						}
					}
				}
			}

			if (staleUsers.length > 0) {
				const deleteDoctors = await prisma.user.deleteMany({
					where: {
						id: {
							in: staleUsers.map((u) => u.id),
						},
					},
				});
				console.log(
					`Cron: Deleted ${deleteDoctors.count} unverified doctor applications older than 1 hour`,
				);
			}
		} catch (error) {
			console.error("Error deleting unverified doctors:", error);
		}
	});
	console.log("Unverified doctor cleanup cron scheduled (every 10 minutes)");
};

export const runAppointmentReminders = async (
	now = new Date(),
): Promise<number> => {
	if (!redisClient.isOpen) {
		return 0;
	}
	const windowStart = new Date(
		now.getTime() + REMINDER_WINDOW_MIN_MINUTES * 60 * 1000,
	);
	const windowEnd = new Date(
		now.getTime() + REMINDER_WINDOW_MAX_MINUTES * 60 * 1000,
	);

	const upcomingAppointments = await prisma.appointment.findMany({
		where: {
			status: AppointmentStatus.CONFIRMED,
			joiningTime: {
				gte: windowStart,
				lte: windowEnd,
			},
		},
		select: {
			id: true,
			serialNumber: true,
			joiningTime: true,
			patient: {
				select: { name: true, email: true },
			},
			doctor: {
				select: { name: true, specialization: true },
			},
			schedule: {
				select: { meetingLink: true },
			},
		},
	});

	let sentCount = 0;
	for (const appointment of upcomingAppointments) {
		const dedupKey = `reminder:appointment:${appointment.id}`;
		const alreadySent = await redisClient.get(dedupKey);
		if (alreadySent) {
			continue;
		}

		const result = await sendEmailSafely({
			to: appointment.patient.email,
			subject: "Reminder: Upcoming Consultation in ~30 Minutes",
			template: "appointment-reminder.ejs",
			data: {
				patientName: appointment.patient.name,
				doctorName: appointment.doctor.name,
				specialization: appointment.doctor.specialization,
				serialNumber: appointment.serialNumber,
				appointmentTime: appointment.joiningTime
					? appointment.joiningTime.toLocaleString()
					: "Scheduled soon",
				meetingLink: appointment.schedule.meetingLink,
			},
		});

		if (result.sent) {
			await redisClient.set(dedupKey, "1", {
				expiration: {
					type: "EX",
					value: REMINDER_KEY_TTL_SECONDS,
				},
			});
			sentCount += 1;
		}
	}

	return sentCount;
};

export const startAppointmentReminderCron = async () => {
	cron.schedule("*/5 * * * *", async () => {
		try {
			const sentCount = await runAppointmentReminders();
			if (sentCount > 0) {
				console.log(`Cron: Sent ${sentCount} appointment reminder emails`);
			}
		} catch (error) {
			console.error("Error running appointment reminder cron:", error);
		}
	});
	console.log("Appointment reminder cron scheduled (every 5 minutes)");
};
