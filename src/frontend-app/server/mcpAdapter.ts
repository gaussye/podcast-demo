import type { NextFunction, Request, Response } from 'express';

// The same shape as app.ts's internal `RouteHandler` type. Kept as a separate, structurally
// compatible type here (rather than importing from app.ts) to avoid a circular import between
// app.ts and mcpServer.ts.
export type ExpressLikeHandler = (
  request: Request,
  response: Response,
  next: NextFunction,
) => Promise<void>;

export interface HandlerInvocationResult {
  status: number;
  body: unknown;
}

// Invokes an existing Express route handler in-process, without a real HTTP socket, by
// fabricating the minimal request/response surface the handler actually touches
// (`body`, `params`, `header()`, `protocol`/`get('host')` for the one fallback-URL case, and
// `status()/json()` on the response). This lets the MCP tool layer reuse the exact same
// validation, idempotency, prompt-injection defenses, and audit logging as the browser
// (`/api/*`) and M365 Copilot Agent (`/api/agent/*`) REST routes, instead of a third
// reimplementation that could drift from the other two.
export function invokeExpressHandler(
  handler: ExpressLikeHandler,
  options: { body?: unknown; params?: Record<string, string> } = {},
): Promise<HandlerInvocationResult> {
  return new Promise((resolve, reject) => {
    let statusCode = 200;
    let settled = false;

    const fakeRequest = {
      body: options.body ?? {},
      params: options.params ?? {},
      protocol: 'https',
      get(name: string) {
        return name.toLowerCase() === 'host' ? 'mcp-internal.invalid' : undefined;
      },
      header() {
        return undefined;
      },
    } as unknown as Request;

    const fakeResponse = {
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(payload: unknown) {
        if (!settled) {
          settled = true;
          resolve({ status: statusCode, body: payload });
        }
      },
    } as unknown as Response;

    const next: NextFunction = ((error?: unknown) => {
      if (settled) {
        return;
      }
      settled = true;
      if (error) {
        reject(error);
      } else {
        resolve({ status: statusCode, body: undefined });
      }
    }) as NextFunction;

    handler(fakeRequest, fakeResponse, next).catch((error: unknown) => {
      if (!settled) {
        settled = true;
        reject(error);
      }
    });
  });
}
