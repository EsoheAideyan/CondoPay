/**
 * Thin API client — all HTTP calls to the Express backend go through here.
 *
 * VITE_* vars are baked in at build time by Vite (see .env).
 */

const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:4000';

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    /** Server request id — matches the API log line for this request */
    public requestId?: string
  ) {
    super(message);
  }
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
  token?: string | null
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string>),
  };

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...options,
      headers,
    });
  } catch {
    throw new ApiError(
      import.meta.env.DEV
        ? `Cannot reach the API at ${API_URL}. Start it with: npm run dev:api`
        : "We couldn't reach the CondoPay server. Please try again shortly :)",
      0
    );
  }

  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    const body = data as { error?: string; requestId?: string };
    const requestId =
      body.requestId ?? res.headers.get('X-Request-Id') ?? undefined;
    let message = body.error ?? res.statusText;

    // Unexpected server errors: append a short reference the user can quote
    // when reporting the problem (searchable in the API logs).
    // 4xx messages are already actionable, so they're left as-is.
    if (res.status >= 500 && requestId) {
      message = `${message} (ref: ${requestId.slice(0, 8)})`;
    }

    throw new ApiError(message, res.status, requestId);
  }

  return data as T;
}
