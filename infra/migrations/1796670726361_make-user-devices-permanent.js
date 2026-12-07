/**
 * @type {import('node-pg-migrate').ColumnDefinitions | undefined}
 */
exports.shorthands = undefined;

/**
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 * @param run {() => void | undefined}
 * @returns {Promise<void> | void}
 */
exports.up = (pgm) => {
  // Torna os registros de hardware permanentes no banco, mesmo após a exclusão
  // da conta do usuário. Para respeitar a LGPD (Art. 12 e Art. 18, VI), ao
  // excluir a conta removemos tanto o vínculo com o usuário (`user_id = NULL`)
  // quanto o identificador único da máquina (`hardware_uuid = NULL`), mantendo
  // apenas as especificações técnicas anonimizadas para estatísticas.
  pgm.sql(`
    ALTER TABLE user_devices
      DROP CONSTRAINT IF EXISTS user_devices_user_id_fkey;

    ALTER TABLE user_devices
      ALTER COLUMN user_id DROP NOT NULL,
      ALTER COLUMN hardware_uuid DROP NOT NULL;

    UPDATE user_devices
    SET upload_paused = false
    WHERE upload_paused = true;

    ALTER TABLE user_devices
      ADD CONSTRAINT user_devices_user_id_fkey
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
      ADD CONSTRAINT user_devices_identity_consistency_check
        CHECK (
          (user_id IS NOT NULL AND hardware_uuid IS NOT NULL)
          OR (user_id IS NULL AND hardware_uuid IS NULL)
        );

    CREATE OR REPLACE FUNCTION anonymize_user_devices_on_user_delete()
    RETURNS TRIGGER AS $$
    BEGIN
      UPDATE user_devices
      SET
        user_id = NULL,
        hardware_uuid = NULL,
        upload_paused = false
      WHERE user_id = OLD.id;
      RETURN OLD;
    END;
    $$ LANGUAGE plpgsql;

    DROP TRIGGER IF EXISTS trg_anonymize_user_devices_on_user_delete ON users;
    CREATE TRIGGER trg_anonymize_user_devices_on_user_delete
    BEFORE DELETE ON users
    FOR EACH ROW
    EXECUTE FUNCTION anonymize_user_devices_on_user_delete();
  `);
};

exports.down = false;
