import {MigrationInterface, QueryRunner} from "typeorm";

/**
 * Phase 29, the media library: a picture's description (alt text) in Bangla and English. Add-only:
 * the generator also dropped Vendure's `customFields__fix_relational_custom_fields__` columns on
 * `asset` and `asset_translation` (no longer needed now that Asset has plain custom fields); they
 * are kept, unused and nullable, so this release stays backward-compatible.
 */
export class MediaLibrary1795657707539 implements MigrationInterface {

   public async up(queryRunner: QueryRunner): Promise<any> {
        await queryRunner.query(`ALTER TABLE "asset" ADD "customFieldsAltbn" character varying(255)`, undefined);
        await queryRunner.query(`ALTER TABLE "asset" ADD "customFieldsAlten" character varying(255)`, undefined);
   }

   public async down(queryRunner: QueryRunner): Promise<any> {
        await queryRunner.query(`ALTER TABLE "asset" DROP COLUMN "customFieldsAlten"`, undefined);
        await queryRunner.query(`ALTER TABLE "asset" DROP COLUMN "customFieldsAltbn"`, undefined);
   }

}
