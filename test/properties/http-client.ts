/**
 * One listening server and one kept-alive connection per suite.
 *
 * `request(app.getHttpServer())` starts a listener for each request and opens a new connection, so
 * a large `PBT_RUNS` leaves thousands of sockets in TIME_WAIT and runs out of local ports
 * (`EADDRNOTAVAIL` on macOS). Here the app listens once and every request reuses one connection.
 */
import { Agent, type Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';

export interface HttpClient {
  get(path: string): request.Test;
  post(path: string): request.Test;
  /** Drops the kept-alive connection and closes the app. */
  close(): Promise<void>;
}

/** Starts `app` listening on a free local port (initializing it if needed) and returns a client for it. */
export async function listenOnce(app: INestApplication): Promise<HttpClient> {
  await app.listen(0, '127.0.0.1');
  const server = app.getHttpServer() as Server;
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  return {
    get: (path) => request(server).get(path).agent(agent),
    post: (path) => request(server).post(path).agent(agent),
    close: async () => {
      agent.destroy();
      await app.close();
    },
  };
}
