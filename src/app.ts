import cookieParser from "cookie-parser";
import cors from "cors";
import express, {
	type Application,
	type Request,
	type Response,
} from "express";
import httpStatus from "http-status";
import config from "./app/config";
import { globalErrorHandler } from "./app/middleware/globalErrorHandler";
import { notFound } from "./app/middleware/notFound";
import { router } from "./app/router";

export const getAllowedOrigins = (): string[] => {
	const configuredOrigins = (config.frontend_url || "")
		.split(",")
		.map((origin) => origin.trim())
		.filter(Boolean);
	const devOrigins =
		config.node_env !== "production"
			? ["http://localhost:3000", "http://127.0.0.1:3000"]
			: [];

	return Array.from(
		new Set([
			...configuredOrigins,
			"https://health-care-frontend-inky.vercel.app",
			...devOrigins,
		]),
	);
};

export const isAllowedOrigin = (origin?: string): boolean =>
	!origin || getAllowedOrigins().includes(origin);

const app: Application = express();

app.use(
	cors({
		origin: (origin, callback) => {
			if (isAllowedOrigin(origin)) {
				callback(null, true);
			} else {
				callback(new Error(`CORS: Origin '${origin}' is not allowed`));
			}
		},
		credentials: true,
	}),
);

// Enable URL-encoded form data parsing
app.use(express.urlencoded({ extended: true }));

// Middleware to parse JSON bodies
app.use(express.json());
app.use(cookieParser());

app.use("/api/v1", router);

// Basic route
app.get("/", async (_req: Request, res: Response) => {
	res.status(httpStatus.OK).json({
		success: true,
		message: "Welcome to PH Healthcare System Backend",
	});
});

app.use(notFound);
app.use(globalErrorHandler);

export default app;
