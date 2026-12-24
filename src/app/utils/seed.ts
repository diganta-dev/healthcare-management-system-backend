import bcrypt from "bcryptjs";
import { Role } from "../../generated/prisma/enums";
import config from "../config";
import { prisma } from "../lib/prisma";

const getSaltRounds = () => Number(config.bcrypt_salt_rounds) || 10;

export const seedSuperAdmin = async () => {
	try {
		const isSuperAdminExists = await prisma.user.findFirst({
			where: {
				role: Role.SUPER_ADMIN,
			},
		});

		if (isSuperAdminExists) {
			console.log("Super Admin already exists");
			return;
		}
		const name = config.super_admin_name;
		const email = config.super_admin_email?.trim().toLowerCase();
		const password = config.super_admin_password;
		if (!name || !email || !password) {
			throw new Error(
				"Super Admin credentials are not set in the environment variables",
			);
		}

		const hashedPassword = await bcrypt.hash(password, getSaltRounds());
		const superAdmin = await prisma.user.create({
			data: {
				name,
				email,
				password: hashedPassword,
				role: Role.SUPER_ADMIN,
				needPasswordChange: false,
				emailVerified: true,
			},
			select: { id: true, name: true, email: true, role: true },
		});

		console.log("Super Admin Created:", superAdmin);
	} catch (error) {
		console.error("Error Seeding Super Admin:", error);
	}
};

export const seedTesterAdmin = async () => {
	try {
		const email = config.tester_admin_email?.trim().toLowerCase();
		if (!email) {
			throw new Error("Tester Admin email is missing in environment variables");
		}
		const isTesterAdminExist = await prisma.user.findUnique({
			where: { email },
		});

		if (isTesterAdminExist) {
			console.log("Tester Admin Already Exists!");
			return;
		}

		const name = config.tester_admin_name;
		const password = config.tester_admin_password;

		if (!name || !password) {
			throw new Error(
				"Tester Admin Name, Email, Password Missing In Env File!",
			);
		}

		const hashedPassword = await bcrypt.hash(password, getSaltRounds());

		const testerAdmin = await prisma.user.create({
			data: {
				name,
				email,
				password: hashedPassword,
				role: Role.ADMIN,
				needPasswordChange: false,
				emailVerified: true,
			},
			select: { id: true, name: true, email: true, role: true },
		});

		console.log("Tester Admin Created:", testerAdmin);
	} catch (error) {
		console.error("Error Seeding Tester Admin:", error);
	}
};

export const seedTesterDoctor = async () => {
	try {
		const email = config.tester_doctor_email?.trim().toLowerCase();
		if (!email) {
			throw new Error(
				"Tester Doctor email is missing in environment variables",
			);
		}
		const isTesterDoctorExist = await prisma.user.findUnique({
			where: { email },
		});

		if (isTesterDoctorExist) {
			console.log("Tester Doctor Already Exists!");
			return;
		}

		const name = config.tester_doctor_name;
		const password = config.tester_doctor_password;

		if (!name || !password) {
			throw new Error(
				"Tester Doctor Name, Email, Password Missing In Env File!",
			);
		}

		const hashedPassword = await bcrypt.hash(password, getSaltRounds());

		const testerDoctor = await prisma.user.create({
			data: {
				name,
				email,
				password: hashedPassword,
				role: Role.DOCTOR,
				needPasswordChange: false,
				emailVerified: true,
				doctors: {
					create: {
						email,
						name,
						experienceYears: 5,
						licenseNumber: "DMC-123456",
						qualifications: "MBBS",
						specialization: "General Physician",
					},
				},
			},
			select: { id: true, name: true, email: true, role: true },
		});

		console.log("Tester Doctor Created:", testerDoctor);
	} catch (error) {
		console.error("Error Seeding Tester Doctor:", error);
	}
};
