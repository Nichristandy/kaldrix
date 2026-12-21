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

export async function listComics(params = {}) {
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') query.set(k, v);
  return request('GET', `/api/comics?${query}`);
}

/**
 * Upload with real progress (fetch cannot report upload progress, XHR can).
 * Resolves with the created comic; rejects with ApiError.
 */
export function uploadComic(file, { onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/comics');
    xhr.setRequestHeader('Accept', 'application/json');
    if (csrfToken) xhr.setRequestHeader('X-CSRF-Token', csrfToken);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onload = () => {
      let data = null;
      try { data = JSON.parse(xhr.responseText); } catch { /* non-JSON error page */ }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(data.comic);
      reject(new ApiError(xhr.status, data?.error?.code ?? 'ERROR', data?.error?.message ?? 'Upload failed.'));
    };
    xhr.onerror = () => reject(new ApiError(0, 'NETWORK', 'The upload was interrupted. Check your connection and try again.'));
    xhr.onabort = () => reject(new ApiError(0, 'ABORTED', 'Upload cancelled.'));
    signal?.addEventListener('abort', () => xhr.abort());
    const form = new FormData();
    form.append('file', file);
    xhr.send(form);
  });
}

/** Re-run processing (retry a failed comic, or rebuild the cache) from the original. */
export async function rebuildCache(id) {
  const data = await request('POST', `/api/comics/${id}/rebuild-cache`);
  return data.comic;
}

export async function getComic(id) {
  const data = await request('GET', `/api/comics/${id}`);
  return data.comic;
}

/** Fetch one optimized page as a Blob (the reader owns and revokes the object URL). */
export async function fetchPageBlob(id, pageNumber, { version, signal } = {}) {
  let res;
  try {
    res = await fetch(`/api/comics/${id}/pages/${pageNumber}?v=${version ?? ''}`, { credentials: 'same-origin', signal });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new ApiError(0, 'NETWORK', 'Cannot reach the server. Check your connection and try again.');
  }
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new ApiError(res.status, data?.error?.code ?? 'ERROR', data?.error?.message ?? 'The page could not be loaded.');
  }
  return res.blob();
}

/** Save the current page. `keepalive` lets the request finish while the page is closing. */
export async function saveProgress(id, currentPage, { keepalive = false } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (csrfToken) headers['X-CSRF-Token'] = csrfToken;
  const res = await fetch(`/api/comics/${id}/progress`, {
    method: 'PUT', headers, credentials: 'same-origin', keepalive, body: JSON.stringify({ currentPage }),
  });
  if (!res.ok) throw new ApiError(res.status, 'PROGRESS', 'Progress could not be saved.');
  return res.json();
}
