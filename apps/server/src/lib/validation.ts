import { z } from 'zod';
import { HttpError } from './errors';

export function parseBody<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const res = schema.safeParse(value ?? {});
  if (!res.success) {
    const issue = res.error.issues[0];
    const path = issue?.path.join('.') || 'body';
    throw new HttpError(400, 'validation_error', `${path}: ${issue?.message ?? 'invalid input'}`, {
      issues: res.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  return res.data;
}

export const uuidParam = z.string().uuid();

export function parseUuid(value: unknown, code = 'not_found'): string {
  const res = uuidParam.safeParse(value);
  if (!res.success) throw new HttpError(404, code, 'Not found');
  return res.data;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export const emailSchema = z.string().trim().max(320).email();
export const nameSchema = z.string().trim().min(1).max(100);
export const passwordSchema = z.string().min(8).max(200);
