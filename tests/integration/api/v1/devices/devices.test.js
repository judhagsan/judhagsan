import orchestrator from "tests/orchestrator.js";
import database from "infra/database.js";
import webserver from "infra/webserver.js";

beforeAll(async () => {
  await orchestrator.waitForAllServices();
  await orchestrator.clearDatabase();
  await orchestrator.runPendingMigrations();
});

async function authenticatedFetch(path, options = {}, sessionToken) {
  return fetch(`${webserver.origin}${path}`, {
    ...options,
    headers: {
      ...(options.headers || {}),
      Cookie: `session_id=${sessionToken}`,
    },
  });
}

describe("POST /api/v1/devices", () => {
  test("Anonymous cannot upsert", async () => {
    const response = await fetch(`${webserver.origin}/api/v1/devices`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        os: "macOS 14.6",
        cpu: "Apple M2",
        gpu: "Apple M2 GPU",
        ram_bytes: 16000000000,
        pindorama_version: "0.0.5",
      }),
    });
    expect(response.status).toBe(403);
  });

  test("Authenticated upsert creates row and dedupes on re-upsert", async () => {
    const userObj = await orchestrator.createUser({ username: "deviceowner" });
    await orchestrator.activateUser(userObj);
    const session = await orchestrator.createSession(userObj);

    const payload = {
      hardware_uuid: "11111111-1111-1111-1111-111111111111",
      os: "macOS 14.6",
      cpu: "Apple M2 Pro",
      gpu: "Apple M2 Pro GPU",
      ram_bytes: 16000000000,
      pindorama_version: "0.0.5",
    };

    const r1 = await authenticatedFetch(
      "/api/v1/devices",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
      session.token,
    );
    expect(r1.status).toBe(200);
    const device1 = await r1.json();
    expect(device1.os).toBe("macOS 14.6");
    expect(Number(device1.ram_bytes)).toBe(16000000000);
    expect(device1.upload_paused).toBe(false);

    // Segundo upsert com mesmo hardware_uuid deduplica na mesma linha e
    // atualiza os dados normalmente.
    const r2 = await authenticatedFetch(
      "/api/v1/devices",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, pindorama_version: "0.0.6" }),
      },
      session.token,
    );
    expect(r2.status).toBe(200);
    const device2 = await r2.json();
    expect(device2.id).toBe(device1.id);
    expect(device2.pindorama_version).toBe("0.0.6");

    const dbRows = await database.query({
      text: `SELECT id FROM user_devices WHERE user_id = $1`,
      values: [userObj.id],
    });
    expect(dbRows.rows).toHaveLength(1);
  });

  test("Validates required fields", async () => {
    const userObj = await orchestrator.createUser({
      username: "devicemissing",
    });
    await orchestrator.activateUser(userObj);
    const session = await orchestrator.createSession(userObj);

    const response = await authenticatedFetch(
      "/api/v1/devices",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ os: "Linux" }),
      },
      session.token,
    );
    expect(response.status).toBe(400);
  });
});

describe("Blocked device listing, pause, and deletion", () => {
  test("GET /api/v1/devices returns 405", async () => {
    const userObj = await orchestrator.createUser({ username: "devicenolist" });
    await orchestrator.activateUser(userObj);
    const session = await orchestrator.createSession(userObj);

    const response = await authenticatedFetch(
      "/api/v1/devices",
      {},
      session.token,
    );
    expect(response.status).toBe(405);
  });

  test("PATCH and DELETE /api/v1/devices/[id] return 405 and keep device intact", async () => {
    const owner = await orchestrator.createUser({ username: "ownerperm" });
    await orchestrator.activateUser(owner);
    const ownerSession = await orchestrator.createSession(owner);

    const r1 = await authenticatedFetch(
      "/api/v1/devices",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          hardware_uuid: "44444444-4444-4444-4444-444444444444",
          os: "Windows 11",
          cpu: "Intel i9",
          gpu: "RTX 3080",
          ram_bytes: 64000000000,
          pindorama_version: "0.0.5",
        }),
      },
      ownerSession.token,
    );
    const device = await r1.json();

    const rPatch = await authenticatedFetch(
      `/api/v1/devices/${device.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ upload_paused: true }),
      },
      ownerSession.token,
    );
    expect(rPatch.status).toBe(405);

    const rDel = await authenticatedFetch(
      `/api/v1/devices/${device.id}`,
      { method: "DELETE" },
      ownerSession.token,
    );
    expect(rDel.status).toBe(405);

    const dbRows = await database.query({
      text: `SELECT id FROM user_devices WHERE id = $1`,
      values: [device.id],
    });
    expect(dbRows.rows).toHaveLength(1);
  });
});
