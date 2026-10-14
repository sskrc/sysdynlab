import type { Model } from '@webvensim/model';

export type Role = 'owner' | 'editor' | 'viewer';

export interface User {
  id: string;
  email: string;
  name: string;
  color: string;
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
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
}

export interface AuthConfig {
  local: boolean;
  registration: boolean;
  oidc: { id: string; name: string }[];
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

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let code = `http_${res.status}`;
    let message = res.statusText;
    try {
      const data = await res.json();
      if (data?.error) {
        code = data.error.code ?? code;
        message = data.error.message ?? message;
      }
    } catch {
      /* not json */
    }
    throw new ApiError(res.status, code, message);
  }
  if (res.status === 204) return undefined as T;
  const ct = res.headers.get('content-type') ?? '';
  return (ct.includes('application/json') ? res.json() : res.text()) as Promise<T>;
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body: unknown = {}) => request<T>('POST', path, body),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, body),
  delete: <T>(path: string) => request<T>('DELETE', path),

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
  createApiToken: (name: string, expiresInDays?: number) =>
    api.post<{ token: string; info: ApiToken }>('/users/me/tokens', { name, expiresInDays }),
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

  collabToken: (projectId: string) => api.post<{ token: string; role: Role }>('/collab/token', { projectId }),
};
