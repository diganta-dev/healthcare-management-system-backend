import z from "zod";

const emailSchema = z
	.email("follow the email format")
	.transform((val) => val.trim().toLowerCase());

const passwordSchema = z
	.string()
	.min(8, "Password must be at least 8 characters")
	.max(64, "Password must be at most 64 characters")
	.regex(/[a-z]/, "Password must contain at least 1 lowercase letter")
	.regex(/[A-Z]/, "Password must contain at least 1 uppercase letter")
	.regex(/[0-9]/, "Password must contain at least 1 number")
	.regex(/[^A-Za-z0-9]/, "Password must contain at least 1 special character");

const PatientRegistrationZodSchema = z.object({
	name: z.string("Name must be a string").trim().min(3).max(100),
	email: emailSchema,
	password: passwordSchema,
	patient: z
		.object({
			contactNumber: z.string().trim().optional(),
		})
		.optional(),
});

const patientValidationZodSchema = z.object({
	email: emailSchema,
	otp: z.string().trim().length(6, "OTP must be 6 digits"),
});

const LoginZodSchema = z.object({
	email: emailSchema,
	password: passwordSchema,
});

const GoogleLoginZodSchema = z.object({
	idToken: z.string().trim().min(1, "Google ID token is required"),
});

const ForgotPasswordZodSchema = z.object({
	email: emailSchema,
});

const ResetPasswordZodSchema = z.object({
	email: emailSchema,
	newPassword: passwordSchema,
	otp: z.string().trim().length(6, "OTP must be 6 digits"),
});

export const UserValidation = {
	PatientRegistrationZodSchema,
	LoginZodSchema,
	GoogleLoginZodSchema,
	ForgotPasswordZodSchema,
	ResetPasswordZodSchema,
	patientValidationZodSchema,
};
