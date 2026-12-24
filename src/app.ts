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

export const getAllowedOrigins = (): string[] =>
	[config.frontend_url, "https://health-care-frontend-inky.vercel.app"].filter(
		Boolean,
	) as string[];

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
