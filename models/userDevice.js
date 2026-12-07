import database from "infra/database.js";

async function upsert({
  userId,
  hardwareUuid,
  os,
  cpu,
  ramBytes,
  gpu,
  pindoramaVersion,
  tablet,
  monitor,
}) {
  // Fingerprint estável é (user_id, hardware_uuid) — o mesmo computador
  // sempre cai na mesma linha, independente de upgrade de SO/RAM/GPU.
  // Os registros de hardware não podem ser pausados ou apagados pelo usuário
  // e permanecem salvos no banco (anonimizados caso a conta seja excluída).
  const results = await database.query({
    text: `
      INSERT INTO user_devices
        (user_id, hardware_uuid, os, cpu, ram_bytes, gpu, pindorama_version, tablet, monitor)
      VALUES
        ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      ON CONFLICT (user_id, hardware_uuid) DO UPDATE
      SET
        os = EXCLUDED.os,
        cpu = EXCLUDED.cpu,
        ram_bytes = EXCLUDED.ram_bytes,
        gpu = EXCLUDED.gpu,
        pindorama_version = EXCLUDED.pindorama_version,
        tablet = EXCLUDED.tablet,
        monitor = EXCLUDED.monitor,
        upload_paused = false,
        last_seen_at = NOW()
      RETURNING *
    ;`,
    values: [
      userId,
      hardwareUuid,
      os,
      cpu,
      ramBytes,
      gpu,
      pindoramaVersion,
      tablet,
      monitor,
    ],
  });
  return results.rows[0];
}

/*
 * Telemetria agregada do parque inteiro, para o painel.
 *
 * Uma query só, com UNION ALL por dimensão, em vez de seis idas ao banco. Cada
 * linha vem etiquetada com a dimensão a que pertence, e quem chama separa —
 * agrupar aqui evita seis round-trips para montar um card.
 *
 * `ram_bytes` vira faixa de GB arredondada: 16.0 e 15.9 GB são a mesma
 * configuração para quem lê, e contá-las separado espalharia a moda em duas
 * linhas quase iguais.
 */
const STATS_DIMENSIONS = ["os", "cpu", "gpu", "ram", "tablet", "monitor"];

async function stats({ limit } = {}) {
  const safeLimit = Number.isInteger(Number.parseInt(limit, 10))
    ? Math.min(Math.max(Number.parseInt(limit, 10), 1), 20)
    : 5;

  const [results, totalResult] = await Promise.all([
    database.query({
      text: `
        SELECT 'os' AS dimension, os AS value, count(*)::int AS count
          FROM user_devices WHERE os IS NOT NULL AND os <> '' GROUP BY os
        UNION ALL
        SELECT 'cpu', cpu, count(*)::int
          FROM user_devices WHERE cpu IS NOT NULL AND cpu <> '' GROUP BY cpu
        UNION ALL
        SELECT 'gpu', gpu, count(*)::int
          FROM user_devices WHERE gpu IS NOT NULL AND gpu <> '' GROUP BY gpu
        UNION ALL
        SELECT 'ram',
               round(ram_bytes / 1073741824.0)::text || ' GB',
               count(*)::int
          FROM user_devices WHERE ram_bytes IS NOT NULL AND ram_bytes > 0
          GROUP BY round(ram_bytes / 1073741824.0)
        UNION ALL
        SELECT 'tablet', tablet, count(*)::int
          FROM user_devices WHERE tablet IS NOT NULL AND tablet <> '' GROUP BY tablet
        UNION ALL
        SELECT 'monitor', monitor, count(*)::int
          FROM user_devices WHERE monitor IS NOT NULL AND monitor <> '' GROUP BY monitor
        ORDER BY count DESC, value ASC
        ;`,
    }),
    database.query({
      text: `SELECT count(*)::int AS total FROM user_devices`,
    }),
  ]);
  const total = totalResult.rows[0].total;

  const dimensions = {};
  for (const dimension of STATS_DIMENSIONS) {
    dimensions[dimension] = [];
  }

  for (const row of results.rows) {
    const bucket = dimensions[row.dimension];
    if (bucket && bucket.length < safeLimit) {
      bucket.push({ value: row.value, count: row.count });
    }
  }

  return { total, limit: safeLimit, dimensions };
}

const userDevice = {
  stats,
  upsert,
};

export default userDevice;
