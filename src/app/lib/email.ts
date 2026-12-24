import path from "node:path";
import ejs from "ejs";
import type { Attachment } from "nodemailer/lib/mailer";
import config from "../config";
import { transporter } from "./nodemailer";

export interface SendTemplateEmailOptions {
	to: string;
	subject: string;
	template: string;
	data: Record<string, unknown>;
	attachments?: Attachment[];
	text?: string;
}

export const renderEmailTemplate = async (
	templateName: string,
	data: Record<string, unknown>,
): Promise<string> => {
	const templatePath = path.join(
		process.cwd(),
		"src/app/templates",
		templateName,
	);
	return ejs.renderFile(templatePath, {
		appName: config.app_name || "PH Healthcare System",
		...data,
	});
};

export const sendEmailSafely = async (
	options: SendTemplateEmailOptions,
): Promise<{ sent: boolean; error?: string }> => {
	try {
		const html = await renderEmailTemplate(options.template, options.data);
		await transporter.sendMail({
			from: config.SENDER_EMAIL_USER,
			to: options.to,
			subject: options.subject,
			html,
			text: options.text,
			attachments: options.attachments,
		});
		return { sent: true };
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "Failed to send email";
		console.error(
			`Email delivery failed (${options.template} -> ${options.to}):`,
			message,
		);
		return { sent: false, error: message };
	}
};
