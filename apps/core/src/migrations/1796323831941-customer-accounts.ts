import {MigrationInterface, QueryRunner} from "typeorm";

/**
 * Phase 32, customer accounts: sign-in and confirmation codes (`bd_login_code`, an HMAC only),
 * the privacy requests shown to the merchant (`bd_privacy_request`), and two customer fields for
 * the recycled-number rule (when earlier orders were hidden, and what was moved aside). Add-only:
 * the generator also dropped Vendure's `customFields__fix_relational_custom_fields__` columns on
 * `asset` and `asset_translation` (as in the earlier migrations); those lines were removed.
 */
export class CustomerAccounts1796323831941 implements MigrationInterface {

   public async up(queryRunner: QueryRunner): Promise<any> {
        await queryRunner.query(`CREATE TABLE "bd_login_code" ("createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "phone" character varying(20) NOT NULL, "purpose" character varying(16) NOT NULL, "customerId" integer, "codeHash" character varying(64) NOT NULL, "expiresAt" TIMESTAMP NOT NULL, "attempts" integer NOT NULL DEFAULT '0', "usedAt" TIMESTAMP, "id" SERIAL NOT NULL, CONSTRAINT "PK_90a273967e5a337c011fabea47d" PRIMARY KEY ("id"))`, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_8bdef5bd0b933ebf35c13ecc3e" ON "bd_login_code" ("phone", "createdAt") `, undefined);
        await queryRunner.query(`CREATE TABLE "bd_privacy_request" ("createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "customerId" integer NOT NULL, "kind" character varying(16) NOT NULL, "requestedBy" character varying(16) NOT NULL, "staffName" character varying(120), "summary" jsonb NOT NULL DEFAULT '{}', "id" SERIAL NOT NULL, CONSTRAINT "PK_4c58647a08334a3e2cb5339b9c0" PRIMARY KEY ("id"))`, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_ee2baf7a700fe854b5e8f781a5" ON "bd_privacy_request" ("createdAt") `, undefined);
        await queryRunner.query(`ALTER TABLE "customer" ADD "customFieldsHistoryhiddenbefore" TIMESTAMP(6)`, undefined);
        await queryRunner.query(`ALTER TABLE "customer" ADD "customFieldsHistorygate" text`, undefined);
   }

   public async down(queryRunner: QueryRunner): Promise<any> {
        await queryRunner.query(`ALTER TABLE "customer" DROP COLUMN "customFieldsHistorygate"`, undefined);
        await queryRunner.query(`ALTER TABLE "customer" DROP COLUMN "customFieldsHistoryhiddenbefore"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_ee2baf7a700fe854b5e8f781a5"`, undefined);
        await queryRunner.query(`DROP TABLE "bd_privacy_request"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_8bdef5bd0b933ebf35c13ecc3e"`, undefined);
        await queryRunner.query(`DROP TABLE "bd_login_code"`, undefined);
   }

}
