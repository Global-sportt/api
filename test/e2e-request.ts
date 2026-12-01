import request from 'supertest';
import { E2E_ORIGIN } from './e2e-fixtures';

export function withBearer(
  requestBuilder: request.Test,
  token: string,
): request.Test {
  return requestBuilder
    .set('Authorization', `Bearer ${token}`)
    .set('Origin', E2E_ORIGIN);
}

export async function loginWithPassword(
  httpServer: Parameters<typeof request>[0],
  email: string,
  password: string,
  nextIp: () => string,
): Promise<string> {
  const response = await request(httpServer)
    .post('/api/v1/auth/login')
    .set('Origin', E2E_ORIGIN)
    .set('X-Forwarded-For', nextIp())
    .send({ email, password })
    .expect(200);

  return response.body.accessToken as string;
}