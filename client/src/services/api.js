/** Same-origin API client. Keeps the CSRF token in memory only. */
let csrfToken = null;

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request(method, url, body) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET' && csrfToken) headers['X-CSRF-Token'] = csrfToken;

  let res;
  try {
    res = await fetch(url, { method, headers, credentials: 'same-origin', body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Cannot reach the server. Check your connection and try again.');
  }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(res.status, data?.error?.code ?? 'ERROR', data?.error?.message ?? 'Something went wrong.');
  }
  return data;
}

export async function getHealth() {
  return request('GET', '/health');
}

export async function getStatus() {
  const data = await request('GET', '/api/auth/status');
  if (data.csrfToken) csrfToken = data.csrfToken;
  return data;
}

async function authenticate(path, username, password) {
  const data = await request('POST', path, { username, password });
  csrfToken = data.csrfToken;
  return data.user;
}

export const login = (u, p) => authenticate('/api/auth/login', u, p);
export const setup = (u, p) => authenticate('/api/auth/setup', u, p);

export async function logout() {
  await request('POST', '/api/auth/logout');
  csrfToken = null;
}
