import type { ZodError } from 'zod';

/** Application error with a stable machine-readable code for clients. */
export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const validationError = (message: string, details?: unknown) =>
  new AppError(400, 'validation_error', message, details);

export const unauthenticated = (message = 'Authentication required') =>
  new AppError(401, 'unauthenticated', message);

export const forbidden = (message = 'Insufficient permissions') =>
  new AppError(403, 'forbidden', message);

export const notFound = (entity = 'Resource') =>
  new AppError(404, 'not_found', `${entity} not found`);

export const conflict = (message: string) => new AppError(409, 'conflict', message);

export const unprocessable = (message: string, details?: unknown) =>
  new AppError(422, 'unprocessable', message, details);

export const notImplemented = (message: string, details?: unknown) =>
  new AppError(501, 'not_implemented', message, details);

export function zodIssues(error: ZodError): { path: string; message: string }[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join('.') || '(root)',
    message: issue.message,
  }));
}

export function toValidationError(error: ZodError, message = 'Request validation failed'): AppError {
  return validationError(message, { issues: zodIssues(error) });
}
