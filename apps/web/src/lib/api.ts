import type { Model } from '@sysdynlab/model';

export type Role = 'owner' | 'editor' | 'viewer';

export interface User {
  id: string;
  email: string;
  name: string;
  color: string;
  avatarUrl: string | null;
  locale: string | null;
  hasPassword: boolean;
  providers: string[];
  createdAt: string;
}

export interface ProjectSummary {
  id: string;
  name: string;
  description: string;
  role: Role;
  owner: { id: string; name: string; email: string };
  updatedAt: string;
  createdAt: string;
  memberCount: number;
}

export interface Member {
  userId: string;
  email: string;
  name: string;
  color: string;
  avatarUrl: string | null;
  role: Role;
  joinedAt: string;
}

export interface Invite {
  token: string;
  role: Role;
  createdAt: string;
  expiresAt: string;
}

export interface Snapshot {
  id: string;
  label: string;
  createdAt: string;
  createdBy: { id: string; name: string } | null;
}

export interface ApiToken {
  id: string;
  name: string;
  prefix: string;
  /** can read and simulate, but not change anything */
  readOnly: boolean;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
}

/** A notebook run requested by an AI assistant or script of this user (see apps/server/src/notebooks/runs.ts). */
export interface NotebookRunRequest {
  projectId: string;
  notebookId: string;
  cellIds: string[];
}

export interface NotebookRunResult {
  cellId: string;
  ran: boolean;
  ok: boolean;
  executionCount: number | null;
  outputs: unknown[];
}

export interface AuthConfig {
  local: boolean;
  registration: boolean;
  oidc: { id: string; name: string }[];
  /** the optional AI features through an AI-Router (null: not set up on this server) */
  ai?: { suggest: boolean } | null;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * The session's proof (cookie `sdl_csrf`), sent with every API request. The server ignores the
 * session cookie without it, so code that cannot read the page's cookies (Python in a notebook
 * runs in a Web Worker) cannot act as the signed-in user.
 */
export function sessionProof(): string {
  const m = /(?:^|;\s*)sdl_csrf=([^;]*)/.exec(document.cookie);
  return m ? decodeURIComponent(m[1]) : '';
}

async function send(method: string, path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { 'X-SDL-CSRF': sessionProof() };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw await apiError(res);
  return res;
}

/** The ApiError of a failed response (the server's `{ error: { code, message } }` when it sent one). */
export async function apiError(res: Response): Promise<ApiError> {
  let code = `http_${res.status}`;
  let message = res.statusText;
  try {
    const data = (await res.json()) as { error?: { code?: string; message?: string } } | null;
    if (data?.error) {
      code = data.error.code ?? code;
      message = data.error.message ?? message;
    }
  } catch {
    /* not json */
  }
  return new ApiError(res.status, code, message);
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await send(method, path, body);
  if (res.status === 204) return undefined as T;
  const ct = res.headers.get('content-type') ?? '';
  return (ct.includes('application/json') ? res.json() : res.text()) as Promise<T>;
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body: unknown = {}) => request<T>('POST', path, body),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, body),
  delete: <T>(path: string) => request<T>('DELETE', path),
  /** a file the server generates from `body` */
  postFile: (path: string, body: unknown) => send('POST', path, body).then((r) => r.blob()),

  authConfig: () => api.get<AuthConfig>('/auth/config'),
  me: () => api.get<{ user: User }>('/auth/me').then((r) => r.user),
  login: (email: string, password: string) => api.post<{ user: User }>('/auth/login', { email, password }),
  register: (email: string, password: string, name: string) =>
    api.post<{ user: User }>('/auth/register', { email, password, name }),
  logout: () => api.post<{ ok: true }>('/auth/logout'),
  updateMe: (patch: Partial<Pick<User, 'name' | 'locale' | 'color'>>) =>
    api.patch<{ user: User }>('/users/me', patch).then((r) => r.user),
  changePassword: (newPassword: string, currentPassword?: string) =>
    api.post<{ ok: true }>('/users/me/password', { newPassword, currentPassword }),

  apiTokens: () => api.get<{ tokens: ApiToken[] }>('/users/me/tokens').then((r) => r.tokens),
  createApiToken: (name: string, opts: { readOnly?: boolean; expiresInDays?: number } = {}) =>
    api.post<{ token: string; info: ApiToken }>('/users/me/tokens', { name, ...opts }),
  deleteApiToken: (id: string) => api.delete<{ ok: true }>(`/users/me/tokens/${id}`),

  projects: () => api.get<{ projects: ProjectSummary[] }>('/projects').then((r) => r.projects),
  project: (id: string) => api.get<{ project: ProjectSummary }>(`/projects/${id}`).then((r) => r.project),
  createProject: (data: { name: string; description?: string; model?: Model }) =>
    api.post<{ project: ProjectSummary }>('/projects', data).then((r) => r.project),
  updateProject: (id: string, patch: { name?: string; description?: string }) =>
    api.patch<{ project: ProjectSummary }>(`/projects/${id}`, patch).then((r) => r.project),
  deleteProject: (id: string) => api.delete<{ ok: true }>(`/projects/${id}`),
  duplicateProject: (id: string, name?: string) =>
    api.post<{ project: ProjectSummary }>(`/projects/${id}/duplicate`, { name }).then((r) => r.project),
  projectModel: (id: string) => api.get<Model>(`/projects/${id}/model`),

  members: (id: string) => api.get<{ members: Member[] }>(`/projects/${id}/members`).then((r) => r.members),
  addMember: (id: string, email: string, role: Role) =>
    api.post<{ member: Member }>(`/projects/${id}/members`, { email, role }).then((r) => r.member),
  updateMember: (id: string, userId: string, role: Role) =>
    api.patch<{ member: Member }>(`/projects/${id}/members/${userId}`, { role }).then((r) => r.member),
  removeMember: (id: string, userId: string) => api.delete<{ ok: true }>(`/projects/${id}/members/${userId}`),

  invites: (id: string) => api.get<{ invites: Invite[] }>(`/projects/${id}/invites`).then((r) => r.invites),
  createInvite: (id: string, role: Role) =>
    api.post<{ invite: Invite }>(`/projects/${id}/invites`, { role }).then((r) => r.invite),
  deleteInvite: (id: string, token: string) => api.delete<{ ok: true }>(`/projects/${id}/invites/${token}`),
  invitePreview: (token: string) =>
    api.get<{ projectId: string; projectName: string; role: Role; invitedBy: { name: string } | string | null; expiresAt: string }>(
      `/invites/${token}`,
    ),
  acceptInvite: (token: string) =>
    api.post<{ project: ProjectSummary }>(`/invites/${token}/accept`).then((r) => r.project),

  snapshots: (id: string) =>
    api.get<{ snapshots: Snapshot[] }>(`/projects/${id}/snapshots`).then((r) => r.snapshots),
  createSnapshot: (id: string, label: string) =>
    api.post<{ snapshot: Snapshot }>(`/projects/${id}/snapshots`, { label }).then((r) => r.snapshot),
  restoreSnapshot: (id: string, sid: string) => api.post<{ ok: true }>(`/projects/${id}/snapshots/${sid}/restore`),
  deleteSnapshot: (id: string, sid: string) => api.delete<{ ok: true }>(`/projects/${id}/snapshots/${sid}`),
  snapshotModel: (id: string, sid: string) => api.get<Model>(`/projects/${id}/snapshots/${sid}/model`),

  claimNotebookRun: (id: string) => api.post<NotebookRunRequest>(`/notebook-runs/${id}/claim`),
  notebookRunResult: (id: string, results: NotebookRunResult[]) => api.post<{ ok: true }>(`/notebook-runs/${id}/result`, { results }),
  collabToken: (projectId: string) => api.post<{ token: string; role: Role }>('/collab/token', { projectId }),
};
