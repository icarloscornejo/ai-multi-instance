import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

// Starts an express app (or any http listener) on a free port and says where it is.
export async function listenOnFreePort(app: { listen(port: number): Server }): Promise<{ server: Server; baseUrl: string }> {
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  return { server, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}
