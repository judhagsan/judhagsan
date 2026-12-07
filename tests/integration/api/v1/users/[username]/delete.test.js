import orchestrator from "tests/orchestrator.js";
import database from "infra/database.js";
import user from "models/user.js";
import userDevice from "models/userDevice.js";
import session from "models/session.js";
import webserver from "infra/webserver.js";

beforeAll(async () => {
  await orchestrator.waitForAllServices();
  await orchestrator.clearDatabase();
  await orchestrator.runPendingMigrations();
});

describe("DELETE /api/v1/users/[username]", () => {
  describe("Anonymous user", () => {
    test("Cannot delete any user", async () => {
      const targetUser = await orchestrator.createUser({
        username: "anonymouscannotdelete",
      });
      await orchestrator.activateUser(targetUser);

      const response = await fetch(
        `${webserver.origin}/api/v1/users/${targetUser.username}`,
        { method: "DELETE" },
      );

      expect(response.status).toBe(403);

      const responseBody = await response.json();
      expect(responseBody).toEqual({
        name: "ForbiddenError",
        message: "Você não possui permissão para executar esta ação.",
        action: 'Verifique se o seu usuário possui a feature "delete:user"',
        status_code: 403,
      });

      const stillExists = await user.findOneByUsername(targetUser.username);
      expect(stillExists.id).toBe(targetUser.id);
    });
  });

  describe("Default user", () => {
    test("Can self-delete and gets session cookie cleared", async () => {
      const ownUser = await orchestrator.createUser({
        username: "selfdeleteuser",
      });
      await orchestrator.activateUser(ownUser);
      const ownSession = await orchestrator.createSession(ownUser);

      const response = await fetch(
        `${webserver.origin}/api/v1/users/${ownUser.username}`,
        {
          method: "DELETE",
          headers: { Cookie: `session_id=${ownSession.token}` },
        },
      );

      expect(response.status).toBe(204);

      const setCookie = response.headers.get("set-cookie");
      expect(setCookie).toContain("session_id=invalid");

      await expect(user.findOneByUsername(ownUser.username)).rejects.toThrow(
        "O username informado não foi encontrado no sistema.",
      );

      await expect(
        session.findOneValidByToken(ownSession.token),
      ).rejects.toThrow("Usuário não possui sessão ativa.");
    });

    test("Keeps hardware permanently anonymized after account deletion", async () => {
      const user1 = await orchestrator.createUser({
        username: "permhwuser1",
      });
      await orchestrator.activateUser(user1);
      const session1 = await orchestrator.createSession(user1);

      const user2 = await orchestrator.createUser({
        username: "permhwuser2",
      });
      await orchestrator.activateUser(user2);
      const session2 = await orchestrator.createSession(user2);

      const d1 = await userDevice.upsert({
        userId: user1.id,
        hardwareUuid: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
        os: "Windows 11",
        cpu: "AMD Ryzen 7",
        ramBytes: 32 * 1024 * 1024 * 1024,
        gpu: "NVIDIA GeForce RTX 4070",
        tablet: "Wacom Intuos",
        monitor: "Dell U2723QE",
        pindoramaVersion: "0.6.2",
      });
      const d2 = await userDevice.upsert({
        userId: user2.id,
        hardwareUuid: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
        os: "Linux",
        cpu: "Intel Core i5",
        ramBytes: 16 * 1024 * 1024 * 1024,
        gpu: "NVIDIA GeForce RTX 3060",
        pindoramaVersion: "0.6.2",
      });

      const r1 = await fetch(
        `${webserver.origin}/api/v1/users/${user1.username}`,
        {
          method: "DELETE",
          headers: { Cookie: `session_id=${session1.token}` },
        },
      );
      expect(r1.status).toBe(204);

      const r2 = await fetch(
        `${webserver.origin}/api/v1/users/${user2.username}`,
        {
          method: "DELETE",
          headers: { Cookie: `session_id=${session2.token}` },
        },
      );
      expect(r2.status).toBe(204);

      const persisted = await database.query({
        text: `
          SELECT id, user_id, hardware_uuid, os, cpu, ram_bytes, gpu, tablet, monitor, pindorama_version
          FROM user_devices
          WHERE id = ANY($1::uuid[])
          ORDER BY os ASC
        ;`,
        values: [[d1.id, d2.id]],
      });

      expect(persisted.rows).toHaveLength(2);
      for (const row of persisted.rows) {
        expect(row.user_id).toBeNull();
        expect(row.hardware_uuid).toBeNull();
      }
      expect(persisted.rows[0].os).toBe("Linux");
      expect(persisted.rows[1].os).toBe("Windows 11");
      expect(persisted.rows[1].tablet).toBe("Wacom Intuos");
    });

    test("Cannot delete another user", async () => {
      const ownUser = await orchestrator.createUser({
        username: "cannotdeleteothers",
      });
      await orchestrator.activateUser(ownUser);
      const ownSession = await orchestrator.createSession(ownUser);

      const otherUser = await orchestrator.createUser({
        username: "victimuser",
      });
      await orchestrator.activateUser(otherUser);

      const response = await fetch(
        `${webserver.origin}/api/v1/users/${otherUser.username}`,
        {
          method: "DELETE",
          headers: { Cookie: `session_id=${ownSession.token}` },
        },
      );

      expect(response.status).toBe(403);

      const responseBody = await response.json();
      expect(responseBody).toEqual({
        name: "ForbiddenError",
        message: "Você não possui permissão para excluir outro usuário.",
        action:
          "Verifique se você possui a feature necessária para excluir outro usuário.",
        status_code: 403,
      });

      const stillExists = await user.findOneByUsername(otherUser.username);
      expect(stillExists.id).toBe(otherUser.id);
    });

    test("Returns 404 when target user does not exist", async () => {
      const ownUser = await orchestrator.createUser({
        username: "deletenonexistent",
      });
      await orchestrator.activateUser(ownUser);
      const ownSession = await orchestrator.createSession(ownUser);

      const response = await fetch(
        `${webserver.origin}/api/v1/users/ghostuser`,
        {
          method: "DELETE",
          headers: { Cookie: `session_id=${ownSession.token}` },
        },
      );

      expect(response.status).toBe(404);

      const responseBody = await response.json();
      expect(responseBody).toEqual({
        name: "NotFoundError",
        message: "O username informado não foi encontrado no sistema.",
        action: "Verifique se o username está digitado corretamente.",
        status_code: 404,
      });
    });
  });

  describe("Admin user (admin + delete:user:others)", () => {
    test("With `delete:user:others` without `admin` cannot delete another user", async () => {
      const privilegedUser = await orchestrator.createUser({
        username: "notadminwithdelete",
      });
      await orchestrator.activateUser(privilegedUser);
      await orchestrator.addFeaturesToUser(privilegedUser, [
        "delete:user:others",
      ]);
      const sessionObject = await orchestrator.createSession(privilegedUser);

      const target = await orchestrator.createUser({
        username: "targetofnotadmin",
      });
      await orchestrator.activateUser(target);

      const response = await fetch(
        `${webserver.origin}/api/v1/users/${target.username}`,
        {
          method: "DELETE",
          headers: { Cookie: `session_id=${sessionObject.token}` },
        },
      );

      expect(response.status).toBe(403);
    });

    test("Can delete another user", async () => {
      const adminUser = await orchestrator.createUser({
        username: "adminuser",
      });
      await orchestrator.activateUser(adminUser);
      await orchestrator.addFeaturesToUser(adminUser, [
        "admin",
        "delete:user:others",
      ]);
      const adminSession = await orchestrator.createSession(adminUser);

      const victim = await orchestrator.createUser({
        username: "victimoftheadmin",
      });
      await orchestrator.activateUser(victim);

      const response = await fetch(
        `${webserver.origin}/api/v1/users/${victim.username}`,
        {
          method: "DELETE",
          headers: { Cookie: `session_id=${adminSession.token}` },
        },
      );

      expect(response.status).toBe(204);

      await expect(user.findOneByUsername(victim.username)).rejects.toThrow(
        "O username informado não foi encontrado no sistema.",
      );

      const adminStillExists = await user.findOneByUsername(adminUser.username);
      expect(adminStillExists.id).toBe(adminUser.id);
    });
  });
});
