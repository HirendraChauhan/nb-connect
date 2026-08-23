export type RouteHandler = (
	request: Request,
	env: Record<string, unknown>,
) => Response | Promise<Response>;

type RoutePattern = string | RegExp;

interface Route {
	method: string;
	pattern: RoutePattern;
	handler: RouteHandler;
}

export class Router {
	private routes: Route[] = [];

	register(method: string, pattern: RoutePattern, handler: RouteHandler): void {
		this.routes.push({ method: method.toUpperCase(), pattern, handler });
	}

	get(pattern: RoutePattern, handler: RouteHandler): void {
		this.register("GET", pattern, handler);
	}

	post(pattern: RoutePattern, handler: RouteHandler): void {
		this.register("POST", pattern, handler);
	}

	put(pattern: RoutePattern, handler: RouteHandler): void {
		this.register("PUT", pattern, handler);
	}

	patch(pattern: RoutePattern, handler: RouteHandler): void {
		this.register("PATCH", pattern, handler);
	}

	delete(pattern: RoutePattern, handler: RouteHandler): void {
		this.register("DELETE", pattern, handler);
	}

	all(pattern: RoutePattern, handler: RouteHandler): void {
		this.register("*", pattern, handler);
	}

	async route(request: Request, env: Record<string, unknown>): Promise<Response> {
		const url = new URL(request.url);
		const method = request.method;

		for (const route of this.routes) {
			const methodMatch = route.method === "*" || route.method === method;

			if (!methodMatch) continue;

			const patternMatch = this.matchPattern(url.pathname, route.pattern);

			if (patternMatch) {
				return await route.handler(request, env);
			}
		}

		return new Response(JSON.stringify({ error: "Not Found" }), {
			status: 404,
			headers: { "Content-Type": "application/json" },
		});
	}

	private matchPattern(pathname: string, pattern: RoutePattern): boolean {
		if (pattern === "*") return true;

		if (typeof pattern === "string") {
			if (pattern === "*") return true;
			return pathname === pattern || pathname.startsWith(pattern.replace("*", ""));
		}

		if (pattern instanceof RegExp) {
			return pattern.test(pathname);
		}

		return false;
	}
}
