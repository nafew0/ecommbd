import {MigrationInterface, QueryRunner} from "typeorm";

/**
 * Phase 31, marketing integrations and product feeds: the outbox of TikTok and GA4 events
 * (`bd_marketing_event`, built like `bd_meta_event`), the product feeds' status
 * (`bd_marketing_feed`), and four hidden order fields saved at checkout (TikTok's cookie and click
 * ID, Google Analytics' client and session IDs). Add-only: the generator also dropped Vendure's
 * `customFields__fix_relational_custom_fields__` columns on `asset` and `asset_translation` (as in
 * the reports and media-library migrations); those lines were removed, and the columns stay, unused
 * and nullable, so this release stays backward-compatible.
 */
export class Marketing1795705573291 implements MigrationInterface {

   public async up(queryRunner: QueryRunner): Promise<any> {
        await queryRunner.query(`CREATE TABLE "bd_marketing_event" ("createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "platform" character varying(10) NOT NULL, "target" character varying(40) NOT NULL, "eventName" character varying(30) NOT NULL, "eventId" character varying(80) NOT NULL, "source" character varying(10) NOT NULL, "orderId" integer, "status" character varying(10) NOT NULL, "eventTime" TIMESTAMP(6) NOT NULL, "payload" jsonb NOT NULL, "clientIp" character varying(64), "userAgent" character varying(400), "attempts" integer NOT NULL DEFAULT '0', "nextAttemptAt" TIMESTAMP(6), "sentAt" TIMESTAMP(6), "response" jsonb, "error" character varying(500), "id" SERIAL NOT NULL, CONSTRAINT "UQ_184ca29a87e06b05be5a454b965" UNIQUE ("platform", "target", "eventId"), CONSTRAINT "PK_2be9736aeaba27eb5fc2b897497" PRIMARY KEY ("id"))`, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_bda1ca11cf02d01b4aa4b74dd7" ON "bd_marketing_event" ("eventName") `, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_aefaadc3d6bde82d66a2870caa" ON "bd_marketing_event" ("orderId") `, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_750df1451127b660416a9d9258" ON "bd_marketing_event" ("status") `, undefined);
        await queryRunner.query(`CREATE INDEX "IDX_4f152cea5b06b6f2b98c82baf9" ON "bd_marketing_event" ("platform", "target", "status", "nextAttemptAt") `, undefined);
        await queryRunner.query(`CREATE TABLE "bd_marketing_feed" ("createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), "kind" character varying(10) NOT NULL, "builtAt" TIMESTAMP(6), "itemCount" integer NOT NULL DEFAULT '0', "excludedCount" integer NOT NULL DEFAULT '0', "excluded" jsonb, "bytes" integer NOT NULL DEFAULT '0', "buildMs" integer NOT NULL DEFAULT '0', "error" character varying(500), "errorAt" TIMESTAMP(6), "dirtyAt" TIMESTAMP(6), "buildingSince" TIMESTAMP(6), "id" SERIAL NOT NULL, CONSTRAINT "PK_6bc9ffe5fbd34d5e416e476996f" PRIMARY KEY ("id"))`, undefined);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_d8216292739117f9c7607464ec" ON "bd_marketing_feed" ("kind") `, undefined);
        await queryRunner.query(`ALTER TABLE "order" ADD "customFieldsTiktokttp" character varying(64)`, undefined);
        await queryRunner.query(`ALTER TABLE "order" ADD "customFieldsTiktokttclid" character varying(1000)`, undefined);
        await queryRunner.query(`ALTER TABLE "order" ADD "customFieldsGaclientid" character varying(50)`, undefined);
        await queryRunner.query(`ALTER TABLE "order" ADD "customFieldsGasessionid" character varying(20)`, undefined);
   }

   public async down(queryRunner: QueryRunner): Promise<any> {
        await queryRunner.query(`ALTER TABLE "order" DROP COLUMN "customFieldsGasessionid"`, undefined);
        await queryRunner.query(`ALTER TABLE "order" DROP COLUMN "customFieldsGaclientid"`, undefined);
        await queryRunner.query(`ALTER TABLE "order" DROP COLUMN "customFieldsTiktokttclid"`, undefined);
        await queryRunner.query(`ALTER TABLE "order" DROP COLUMN "customFieldsTiktokttp"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_d8216292739117f9c7607464ec"`, undefined);
        await queryRunner.query(`DROP TABLE "bd_marketing_feed"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_4f152cea5b06b6f2b98c82baf9"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_750df1451127b660416a9d9258"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_aefaadc3d6bde82d66a2870caa"`, undefined);
        await queryRunner.query(`DROP INDEX "public"."IDX_bda1ca11cf02d01b4aa4b74dd7"`, undefined);
        await queryRunner.query(`DROP TABLE "bd_marketing_event"`, undefined);
   }

}
