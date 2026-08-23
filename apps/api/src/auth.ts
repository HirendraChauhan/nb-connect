import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { bearer, haveIBeenPwned, twoFactor } from "better-auth/plugins";
import { passkey } from "@better-auth/passkey";
import { drizzle } from "drizzle-orm/d1";
import { Resend } from "resend";
import * as schema from "./db/schema";
import type { D1Database } from "@cloudflare/workers-types";

interface AuthEnv {
	BETTER_AUTH_SECRET?: string;
	BETTER_AUTH_URL?: string;
	FRONTEND_URL?: string;
	RESEND_API_KEY?: string;
}

export function initAuth(db: D1Database, env: AuthEnv = {}) {
	const drizzleDb = drizzle(db, { schema });

	const isDev = !env.BETTER_AUTH_URL || env.BETTER_AUTH_URL.includes("localhost");

	// Determine origin for passkey configuration
	const origin = env.FRONTEND_URL || "http://localhost:3001";
	const frontendUrl = env.FRONTEND_URL || "http://localhost:3000";
	const rpID = isDev ? "localhost" : new URL(origin).hostname;

	// Initialize Resend for email sending (optional - logs to console in dev)
	const resend = env.RESEND_API_KEY ? new Resend(env.RESEND_API_KEY) : null;

	const auth = betterAuth({
		database: drizzleAdapter(drizzleDb, {
			provider: "sqlite",
		}),
		appName: "Boost",
		secret: env.BETTER_AUTH_SECRET || "dev-secret-change-in-production",
		baseURL: env.BETTER_AUTH_URL || "http://localhost:8787",
		basePath: "/api/auth",
		trustedOrigins: [
			"http://localhost:3000",
			"http://localhost:3001",
			"http://localhost:8081", // Expo mobile web
			"http://localhost:8082", // Expo mobile web (alternate port)
			"http://localhost:8787",
			env.FRONTEND_URL || "",
		].filter(Boolean) as string[],
		emailAndPassword: {
			enabled: true,
			sendResetPassword: async ({ user, url }) => {
				// Replace API URL with frontend URL for the reset link
				const resetUrl = url.replace(
					env.BETTER_AUTH_URL || "http://localhost:8787",
					frontendUrl
				);

				if (!resend) {
					// In dev mode without Resend, log the URL to console
					console.log("=== PASSWORD RESET ===");
					console.log(`Email: ${user.email}`);
					console.log(`Reset URL: ${resetUrl}`);
					console.log("======================");
					return;
				}

				await resend.emails.send({
					from: "Boost <noreply@boost.app>",
					to: user.email,
					subject: "Reset your Boost password",
					html: `
						<!DOCTYPE html>
						<html>
						<head>
							<meta charset="utf-8">
							<title>Reset Your Password</title>
						</head>
						<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
							<h1 style="color: #1a1a1a;">Reset Your Password</h1>
							<p style="color: #4a4a4a; font-size: 16px; line-height: 1.5;">
								We received a request to reset your password. Click the button below to choose a new password:
							</p>
							<div style="margin: 30px 0;">
								<a href="${resetUrl}" style="background-color: #0070f3; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-weight: 500;">
									Reset Password
								</a>
							</div>
							<p style="color: #666; font-size: 14px;">
								This link will expire in 1 hour. If you didn't request this, you can safely ignore this email.
							</p>
							<hr style="border: none; border-top: 1px solid #eee; margin: 30px 0;">
							<p style="color: #999; font-size: 12px;">
								Boost - Secure Authentication
							</p>
						</body>
						</html>
					`,
				});
			},
		},
		plugins: [
			bearer(), // Enable Bearer token auth for mobile apps
			passkey({
				rpName: "Boost",
				rpID,
				origin,
			}),
			twoFactor(),
			haveIBeenPwned(),
		],
		advanced: {
			// Required for cross-origin cookie handling
			useSecureCookies: !isDev, // Only use secure cookies in production (requires HTTPS)
			defaultCookieAttributes: {
				sameSite: isDev ? "lax" : "none", // "lax" for dev, "none" for cross-origin prod
				secure: !isDev, // Must be true when sameSite is "none"
				path: "/",
			},
			// Disable CSRF check to allow native mobile apps without Origin header
			// This is safe because mobile apps use Bearer token auth, not cookies
			disableCSRFCheck: true,
		},
	});

	return auth;
}
